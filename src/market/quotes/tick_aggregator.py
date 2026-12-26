"""Canonical broker-neutral WebSocket tick aggregation pipeline.

Bridges normalized provider tick streams into the server's broadcast
coroutine. The server uses one asyncio loop and emits keyed chain deltas:
{"_keyed": True, "_key_field": "strike", "changed": [...]}.

  Dashboard.js:
    - updateDashboard() branches on msg.type === 'delta' -> applyDelta()
      patches _wsState using that same _keyed format, keyed on `strike`.
    - Chain rows are ONE ROW PER STRIKE combining ceLTP/peLTP/ceOI/peOI/etc.

SmartTickStream's underlying websocket-client loop runs in its own OS
thread (it's NOT asyncio-native), so TickAggregator can't just `await
broadcast(...)` directly — that coroutine must run on the server event
loop. This adapter uses asyncio.run_coroutine_threadsafe() to hop
from the provider socket thread back onto that loop safely.
"""

import time
import asyncio
import threading
from collections import deque
from logzero import logger

from market.depth import extract_quote_depth
from oi.microstructure import detect_cob_clusters


class TickAggregator:
    """
    token_meta:   dict {token: {"strike": int, "option_type": "CE"/"PE"}}
                  — build once from get_atm_chain()'s rows.
    loop:         the asyncio event loop broadcast() runs on — pass the
                  loop captured inside main().
    broadcast_fn: the server's `broadcast` coroutine function itself.
    flush_interval: seconds between merged-row broadcasts.
    """

    def __init__(self, token_meta, loop, broadcast_fn, flush_interval=0.25, tick_event=None):
        self.token_meta = token_meta
        self.loop = loop
        self.broadcast_fn = broadcast_fn
        self.flush_interval = flush_interval
        # Optional asyncio.Event, set (thread-safely, via
        # loop.call_soon_threadsafe — this runs on the flush thread, not
        # the event loop) after each successful flush. Lets a consumer
        # like the market engine loop wake early on real tick
        # activity instead of always waiting out its full poll interval —
        # see that file's MIN_TICK_RECOMPUTE_SECONDS for why a floor is
        # still needed on top of this (ticks arrive every flush_interval
        # during market hours, so "wake on every tick" alone would turn a
        # slow poll into a faster one, not remove polling).
        self.tick_event = tick_event
        self._buffer = {}          # strike -> partial row, accumulates ce_*/pe_*
        # Pending {"spot":.., "spotChange":.., "spotChgPct":..} from the
        # underlying INDEX token, if it's ticked since the last flush. Kept
        # separate from _buffer since a spot tick isn't a per-strike chain
        # row and has no "strike" to key on.
        self._spot_buffer = None
        # _session_open_oi: token -> OI baseline, FIXED for the trading
        # day (or until reset_session() runs). "Chng in OI" is measured
        # against the SESSION baseline, not the previous tick — this
        # replaces the old self._prev_oi, which recomputed the baseline
        # every tick and turned ceDOI/peDOI into a one-tick delta instead
        # of a true day-over-day change (wrong magnitude, occasional sign
        # flips depending on tick-to-tick noise). Seeded from NSE's own
        # changeinOpenInterest via seed_session_baseline(); falls back to
        # "first tick establishes it" in on_tick() if nothing seeded it
        # yet.
        self._session_open_oi = {}
        self._seeded_tokens = set()
        # Persistent per-token cache (survives across flushes, unlike
        # _buffer) — needed to compute real ceVolChg/peVolChg (volume
        # delta) per tick. Separate from _buffer because a leg that hasn't
        # ticked in a while still needs its last-known volume as the
        # baseline the next time it does. Volume delta is correctly a
        # tick-to-tick quantity (unlike OI change), so this one is fine
        # as-is.
        self._prev_vol = {}
        # Live snapshot-approximated microstructure state (per token).
        # Retail broker WS feeds are throttled snapshots rather than true
        # exchange tick-by-tick (TBT) streams, so aggressive buy/sell volume
        # below is a Lee-Ready quote/tick-rule approximation on Δvol.
        self._last_ltp = {}
        self._last_quote = {}   # token -> (bid_price, ask_price)
        self._agg_flow = {}     # token -> {"buy": int, "sell": int}
        self._quote_updates = 0
        self._churn_window_start = time.monotonic()
        self._recent_cob = deque(maxlen=10)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None

    def update_token_meta(self, new_token_meta):
        """Swaps in a new strike/token mapping (e.g. after a symbol switch)
        without tearing down the aggregator or its flush thread. Any
        buffered rows for the OLD symbol are dropped, since they'd be
        stale/meaningless once the chain being displayed has changed.

        _session_open_oi is intentionally NOT cleared here — a symbol/
        expiry switch mid-day isn't a new trading session, and the new
        token set has no baselines yet anyway (on_tick()'s bootstrap
        fallback + the next MarketEngineCycle seeding pass will fill them
        in). Call reset_session() explicitly for an actual new-day
        rollover instead."""
        with self._lock:
            self.token_meta = new_token_meta
            self._buffer.clear()
            self._spot_buffer = None
            self._prev_vol.clear()
            self._last_ltp.clear()
            self._last_quote.clear()
            self._agg_flow.clear()
            self._quote_updates = 0
            self._churn_window_start = time.monotonic()
            self._recent_cob.clear()

    def seed_session_baseline(self, baselines):
        """baselines: dict {token: baseline_oi}. Call once per market cycle
        cycle using OI figures derived from a source with correct
        day-over-day change (NSE's own changeinOpenInterest):
            baseline_oi = current_oi - nse_reported_chg_oi
        Only fills tokens that don't already have a baseline (setdefault),
        so it's safe to call repeatedly across cycles without clobbering
        deltas already accumulating against a good baseline — this just
        closes the gap for tokens that ticked before NSE data arrived."""
        with self._lock:
            for token, base_oi in baselines.items():
                if token not in self._seeded_tokens:
                    self._session_open_oi[token] = base_oi
                    self._seeded_tokens.add(token)
                    continue
                previous = self._session_open_oi.get(token)
                try:
                    changed = abs(float(base_oi) - float(previous)) > max(1.0, abs(float(base_oi)) * 0.001)
                except (TypeError, ValueError):
                    changed = False
                if changed:
                    self._session_open_oi[token] = base_oi

    def reset_session(self):
        """Call at actual trading-day rollover — NOT on ordinary
        symbol/expiry switches within the same day."""
        with self._lock:
            self._session_open_oi.clear()
            self._seeded_tokens.clear()
            self._last_ltp.clear()
            self._last_quote.clear()
            self._agg_flow.clear()
            self._quote_updates = 0
            self._churn_window_start = time.monotonic()
            self._recent_cob.clear()

    def on_tick(self, tick):
        """Pass directly: SmartTickStream(on_tick=aggregator.on_tick).

        Field names here are camelCase (ceOI, ceLTP, ceVol, ceDOI, ...) —
        confirmed as the actual wire schema chain-views.js and
        the server serializer's row.get("ceLTP") both read from. An earlier
        version of this file used snake_case (ce_oi, ce_ltp, ...) to match
        oi_analysis.py's internal Python schema, but that's a DIFFERENT,
        pre-transform schema that never reaches the client — that change
        was a mistake and broke ceVol/ceOI updates from SmartAPI entirely
        (they landed in fields nobody read). Keep this camelCase and
        aligned with chain-views.js's mapPayloadToRows() if the wire
        schema changes.
        """
        token = str(tick.get("token"))
        meta = self.token_meta.get(token)
        if not meta:
            return

        if meta.get("option_type") == "INDEX":
            # Underlying spot tick, not an option leg — no strike to key on,
            # so this doesn't belong in _buffer. Goes out as top-level
            # spot/spotChange/spotChgPct fields instead, matching the exact
            # shape the slower NSE/BSE analytics poll already
            # produces, so nothing on the client (_wsState.spot,
            # priceChart.addTick, etc.) needs to change.
            ltp = tick.get("last_traded_price")
            if ltp is None:
                return
            close = tick.get("closed_price")
            row = {"spot": ltp}
            if close not in (None, 0):
                row["spotChange"] = round(ltp - close, 2)
                row["spotChgPct"] = round((ltp - close) / close * 100, 2)
            with self._lock:
                self._spot_buffer = row
            return

        strike = meta["strike"]
        prefix = "ce" if meta["option_type"] == "CE" else "pe"
        new_oi = tick.get("open_interest")
        new_vol = tick.get("volume_trade_for_the_day")
        ltp = tick.get("last_traded_price")

        with self._lock:
            row = self._buffer.setdefault(strike, {"strike": strike})

            if new_oi is not None:
                row[f"{prefix}OI"] = new_oi
                baseline = self._session_open_oi.get(token)
                if baseline is None:
                    # No seeded baseline yet (feed started mid-stream
                    # before engine_loop()'s first seeding cycle ran, or
                    # this is a genuinely new token from a symbol switch).
                    # Bootstrap on this tick — DOI reads 0 here and
                    # correctly onward, which under-reports the true
                    # change until the next seeding cycle rather than
                    # showing noise or the wrong quantity entirely.
                    self._session_open_oi[token] = new_oi
                    baseline = new_oi
                delta_oi = new_oi - baseline
                row[f"{prefix}DOI"] = delta_oi   # OI delta vs SESSION baseline — matches chain-views.js's row.ceDOI/peDOI
                if token in self._seeded_tokens:
                    row[f"{prefix}ChgOI"] = delta_oi
            # else: leave ceOI/peOI untouched rather than writing None over
            # a previously-good value — a stray non-OI-carrying packet
            # shouldn't blank out the last known OI.

            if ltp is not None:
                row[f"{prefix}LTP"] = ltp

            depth = extract_quote_depth(tick, limit=5)
            bid_px = depth.get("bidPrice")
            ask_px = depth.get("askPrice")
            bid_qty = depth.get("bidQty")
            ask_qty = depth.get("askQty")
            tot_bid = depth.get("totalBidQty")
            tot_ask = depth.get("totalAskQty")
            if bid_px is not None:
                row[f"{prefix}Bid"] = bid_px
            if ask_px is not None:
                row[f"{prefix}Ask"] = ask_px
            if bid_qty is not None:
                row[f"{prefix}BidQty"] = bid_qty
            if ask_qty is not None:
                row[f"{prefix}AskQty"] = ask_qty
            if tot_bid is not None:
                row[f"{prefix}TotalBidQty"] = tot_bid
            if tot_ask is not None:
                row[f"{prefix}TotalAskQty"] = tot_ask
            if bid_px is not None and ask_px is not None and ask_px >= bid_px > 0:
                prev_q = self._last_quote.get(token)
                self._last_quote[token] = (bid_px, ask_px)
                if prev_q != (bid_px, ask_px):
                    self._quote_updates += 1

            prev_ltp = self._last_ltp.get(token)
            if new_vol is not None:
                prev_vol = self._prev_vol.get(token)
                row[f"{prefix}Vol"] = new_vol
                if prev_vol is not None:
                    dvol = new_vol - prev_vol
                    row[f"{prefix}VolChg"] = dvol  # matches chain-views.js's row.ceVolChg/peVolChg
                    if dvol > 0 and ltp is not None:
                        side = self._classify_aggressor(token, float(ltp), prev_ltp)
                        if side is not None:
                            bucket = self._agg_flow.setdefault(token, {"buy": 0, "sell": 0})
                            bucket[side] += int(dvol)
                            row[f"{prefix}AggBuyVol"] = bucket["buy"]
                            row[f"{prefix}AggSellVol"] = bucket["sell"]
                            row[f"{prefix}AggDelta"] = bucket["buy"] - bucket["sell"]
                            row[f"{prefix}AggBasis"] = "snapshot_approx_quote_rule"
                self._prev_vol[token] = new_vol

            if ltp is not None:
                self._last_ltp[token] = float(ltp)

            close = tick.get("closed_price")
            if close not in (None, 0) and ltp is not None:
                row[f"{prefix}Chg"] = round(ltp - close, 2)

    def _classify_aggressor(self, token: str, ltp: float, prev_ltp: float | None) -> str | None:
        """Lee-Ready step-1 quote rule with tick-rule fallback (snapshot approx)."""
        quote = self._last_quote.get(token)
        if quote is not None:
            bid_px, ask_px = quote
            if ask_px >= bid_px > 0:
                if ltp >= ask_px:
                    return "buy"
                if ltp <= bid_px:
                    return "sell"
                mid = (bid_px + ask_px) * 0.5
                if ltp > mid:
                    return "buy"
                if ltp < mid:
                    return "sell"
        if prev_ltp is not None:
            if ltp > prev_ltp:
                return "buy"
            if ltp < prev_ltp:
                return "sell"
        return None

    def get_recent_cob_prints(self) -> list[dict]:
        """Return recently detected heuristic multi-leg flush clusters."""
        with self._lock:
            return list(self._recent_cob)

    def get_quote_churn_per_min(self) -> float:
        """Approximate top-of-book quote-change rate per minute (snapshot approx)."""
        with self._lock:
            elapsed = max(time.monotonic() - self._churn_window_start, 1.0)
            rate = (self._quote_updates / elapsed) * 60.0
            if elapsed >= 60.0:
                self._quote_updates = 0
                self._churn_window_start = time.monotonic()
            return round(rate, 1)

    def start(self):
        self._thread = threading.Thread(target=self._flush_loop, daemon=True)
        self._thread.start()
        logger.info("[TickAggregator] Flush loop started")

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)

    def _flush_loop(self):
        # Runs on SmartTickStream's OS thread, NOT the asyncio loop.
        while not self._stop.is_set():
            time.sleep(self.flush_interval)
            with self._lock:
                if not self._buffer and not self._spot_buffer:
                    continue
                changed_rows = list(self._buffer.values())
                self._buffer.clear()
                spot_fields = self._spot_buffer
                self._spot_buffer = None

            payload = dict(spot_fields) if spot_fields else {}
            if changed_rows:
                payload["chain"] = {
                    "_keyed": True,
                    "_key_field": "strike",
                    "changed": changed_rows,
                }
                cob_prints = detect_cob_clusters(changed_rows)
                if cob_prints:
                    with self._lock:
                        self._recent_cob.extend(cob_prints)
                    payload["cobPrints"] = cob_prints

            message = {"type": "delta", "payload": payload}

            # Hop from this thread onto the server's event loop to
            # actually run the `broadcast()` coroutine. Fire-and-forget:
            # we don't block this thread waiting for the send to complete.
            try:
                asyncio.run_coroutine_threadsafe(
                    self.broadcast_fn(message), self.loop
                )
                if self.tick_event is not None:
                    self.loop.call_soon_threadsafe(self.tick_event.set)
            except Exception as e:
                logger.error(f"[TickAggregator] failed to schedule broadcast: {e}")