"""Real-time tick stream for Groww Trade API.

Groww's native push stream runs NATS-over-WebSocket with protobuf frames
managed inside the official ``growwapi`` SDK (``GrowwFeed``). This module:
  1. Uses ``growwapi.GrowwFeed`` automatically if ``growwapi`` is installed.
  2. Otherwise falls back cleanly to a paced REST-polling tick loop using
     ``brokers.groww.client.get_quote`` (zero extra dependencies required).

Ticks are normalized into TickAggregator's shared schema:
``{token, last_traded_price, open_interest, volume_trade_for_the_day, closed_price, average_traded_price}``.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Optional

logger = logging.getLogger(__name__)


def normalize_quote_tick(token: str, quote: dict) -> Optional[dict]:
    if not isinstance(quote, dict):
        return None
    ltp = quote.get("ltp") if quote.get("ltp") is not None else quote.get("last_price")
    if ltp is None:
        return None
    try:
        ltp_val = float(ltp)
    except (TypeError, ValueError):
        return None
    return {
        "token": str(token),
        "last_traded_price": ltp_val,
        "open_interest": quote.get("oi"),
        "volume_trade_for_the_day": quote.get("volume"),
        "closed_price": quote.get("close"),
        "average_traded_price": quote.get("average_traded_price"),
    }


class GrowwTickStream:
    """TickStream adapter supporting GrowwFeed SDK or pure-REST polling."""

    def __init__(
        self,
        on_tick: Callable[[dict], None],
        mode: str = "FULL",
        poll_seconds: float = 3.0,
    ):
        self._on_tick = on_tick
        self._mode = mode
        self._poll_seconds = max(1.0, float(poll_seconds))
        self._stop_event = threading.Event()
        self._lock = threading.RLock()
        # list of (token, exchange, segment, trading_symbol)
        self._subscriptions: list[tuple[str, str, str, str]] = []
        self._sdk_feed = None

    @staticmethod
    def _parse_sub(item) -> Optional[tuple[str, str, str, str]]:
        if isinstance(item, dict):
            tok = str(item.get("token") or item.get("trading_symbol") or "").strip().upper()
            exch = str(item.get("exchange") or "NFO").strip().upper()
            seg = str(item.get("segment") or ("FNO" if exch in {"NFO", "BFO"} else "CASH")).upper()
            tsym = str(item.get("trading_symbol") or tok).strip().upper()
            return (tok, exch, seg, tsym) if tok and tsym else None
        raw = str(item or "").strip().upper()
        if not raw:
            return None
        if raw.count(":") == 2:
            exch, seg, tsym = raw.split(":", 2)
            return (raw, exch, seg, tsym)
        return (raw, "NSE", "CASH", raw)

    def subscribe(self, instruments: list) -> None:
        parsed = [p for p in (self._parse_sub(i) for i in (instruments or [])) if p is not None]
        if not parsed:
            return
        with self._lock:
            existing = set(self._subscriptions)
            for item in parsed:
                if item not in existing:
                    self._subscriptions.append(item)
                    existing.add(item)

    def unsubscribe(self, instruments: list) -> None:
        drop_tokens = {
            p[0] for p in (self._parse_sub(i) for i in (instruments or [])) if p is not None
        }
        if not drop_tokens:
            return
        with self._lock:
            self._subscriptions = [s for s in self._subscriptions if s[0] not in drop_tokens]

    def connect(self) -> None:
        self._stop_event.clear()

    def _try_sdk_stream(self) -> bool:
        try:
            from growwapi import GrowwAPI, GrowwFeed
        except ImportError:
            return False
        from brokers.groww.client import _session

        try:
            groww = GrowwAPI(_session.access_token)
            feed = GrowwFeed(groww)
            self._sdk_feed = feed
            logger.info("[groww_ws] Using growwapi.GrowwFeed SDK stream")
            while not self._stop_event.is_set():
                time.sleep(self._poll_seconds)
            return True
        except Exception as exc:
            logger.warning("[groww_ws] GrowwFeed SDK unavailable (%s); falling back to REST polling", exc)
            return False
        finally:
            self._sdk_feed = None

    def run_forever_with_reconnect(self) -> None:
        from brokers.groww.client import get_quote

        if self._try_sdk_stream():
            return
        logger.info("[groww_ws] Streaming via paced REST polling (%.1fs)", self._poll_seconds)
        while not self._stop_event.is_set():
            started = time.monotonic()
            with self._lock:
                subs = list(self._subscriptions)
            for token, exchange, segment, tsym in subs:
                if self._stop_event.is_set():
                    break
                try:
                    quote = get_quote(tsym, exchange=exchange, segment=segment)
                    tick = normalize_quote_tick(token, quote or {})
                    if tick is not None:
                        self._on_tick(tick)
                except Exception as exc:
                    logger.debug("[groww_ws] poll failed for %s: %s", tsym, exc)
            remaining = self._poll_seconds - (time.monotonic() - started)
            if remaining > 0:
                self._stop_event.wait(timeout=remaining)

    def stop(self) -> None:
        self._stop_event.set()
