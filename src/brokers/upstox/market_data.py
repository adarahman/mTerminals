"""Broker-neutral market-data adapter for Upstox."""
import logging
from datetime import date, datetime, timedelta, timezone
from math import isfinite
from typing import Optional
from zoneinfo import ZoneInfo

from market.depth import extract_quote_depth
from market.providers.nse_bse import _public_futures_quote, resolve_exchange_for_symbol

logger = logging.getLogger(__name__)


def _safe_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _derive_quote_change_and_pct(ltp, close, change, pct):
    """Derive PrevClose and % change from net_change when Upstox echoes LTP in ohlc.close."""
    if change is None and ltp is not None and close is not None:
        change = round(ltp - close, 2)
    if change is not None and ltp is not None and (close is None or close == ltp):
        inferred = round(ltp - change, 4)
        if inferred > 0:
            close = inferred
    if pct is None and change is not None and close:
        pct = round((change / close) * 100, 2)
    return close, change, pct


def _upstox_instrument_key(value) -> str | None:
    """Return an opaque Upstox key without accepting another broker's token."""
    normalized = str(value or "")
    if "|" in normalized and normalized.startswith(("NSE_", "BSE_", "MCX_")):
        return normalized
    return None


def _resolve_quote_batch(symbol_token_pairs):
    """Resolve opaque inputs to Upstox keys and fetch one indexed quote batch."""
    from brokers.upstox.client import get_quotes, index_instrument_key

    resolved = []
    for tradingsymbol, original_token in symbol_token_pairs:
        instrument_key = (
            _upstox_instrument_key(original_token)
            or index_instrument_key(tradingsymbol)
        )
        if instrument_key:
            resolved.append((tradingsymbol, original_token, instrument_key))

    if not resolved:
        return [], {}

    quotes = get_quotes([instrument_key for _, _, instrument_key in resolved])
    by_key = {}
    for response_key, quote in quotes.items():
        by_key[str(response_key)] = quote
        instrument_token = quote.get("instrument_token")
        if instrument_token:
            by_key[str(instrument_token)] = quote
    return resolved, by_key


class UpstoxMarketData:
    """Adapter over brokers.upstox.client, implementing the same
    MarketData protocol SmartApiMarketData does.

    Format translation: every method here keeps accepting/returning
    expiries in SmartAPI's DDMMMYYYY convention (e.g. '31JUL2026'),
    matching the Protocol's documented contract and every existing call
    site (option_chain_json.py, server/app.py, ...) — even though
    upstox_client.py itself works in Upstox's native 'YYYY-MM-DD'
    format. _to_iso/_to_ddmmmyyyy below do that conversion at the
    boundary so callers never need to know which broker is behind
    `market_data`.

    Identifier translation: Upstox has no numeric "token" the way
    SmartAPI/Shoonya do — instrument_key (e.g. 'NSE_FO|12345') is the
    only identifier Upstox exposes. Rather than bolt on a fake numeric
    token, this adapter reuses the Protocol's existing 'token' field/
    positional slot to carry the instrument_key string instead. That's
    safe for every current call site: they treat 'token' as an opaque
    broker-supplied handle to pass back into get_batch_quotes[_by_token]
    or place_order, never as something to parse or compare numerically.

    KNOWN GAP — do not point the `market_data` singleton at this class
    in production without checking server/app.py's
    IndexQuoteFetcher.provider(): it calls
    market_data.get_batch_quotes_by_token() and passes the raw row
    straight into _map_smartapi_quote(), which parses AngelOne's own
    field names (ltp, netChange, ...). This adapter's
    get_batch_quotes_by_token() returns Upstox's raw v2/quotes row shape
    instead (last_price, net_change, ...), so that one call site would
    silently get None/garbage quotes until it's given an
    Upstox-equivalent mapper. Nothing else identified in this codebase's
    7 real market_data call sites (see this module's top-of-file scope
    note) has that same raw-shape assumption baked in.
    """

    # Upstox MCX quotes and daily candles report OI in underlying units;
    # the shared commodity chain displays OI in lots, like Angel One.
    commodity_previous_close_oi_unit = "units"

    @staticmethod
    def _to_iso(expiry_ddmmmyyyy: Optional[str]) -> Optional[str]:
        """'31JUL2026' or '31-Jul-2026' -> '2026-07-31'. None/empty passes
        through — some call sites resolve "current"/None expiry further
        downstream."""
        if not expiry_ddmmmyyyy:
            return expiry_ddmmmyyyy
        for fmt in ("%d%b%Y", "%d-%b-%Y", "%Y-%m-%d"):
            try:
                return datetime.strptime(expiry_ddmmmyyyy, fmt).strftime("%Y-%m-%d")
            except ValueError:
                continue
        raise ValueError(f"Unsupported expiry format: {expiry_ddmmmyyyy!r}")

    @staticmethod
    def _to_ddmmmyyyy(expiry_iso: Optional[str]) -> Optional[str]:
        """'2026-07-31' -> '31JUL2026' (upper-cased to match SmartAPI's
        ScripMaster convention, e.g. '31JUL2026' not '31Jul2026')."""
        if not expiry_iso:
            return expiry_iso
        for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d%b%Y"):
            try:
                return datetime.strptime(expiry_iso, fmt).strftime("%d%b%Y").upper()
            except ValueError:
                continue
        raise ValueError(f"Unsupported expiry format: {expiry_iso!r}")

    def list_expiries(self, underlying, exchange="NFO"):
        from brokers.upstox.client import list_expiries as _up_list_expiries

        return [
            self._to_ddmmmyyyy(e)
            for e in _up_list_expiries(underlying, exchange=exchange)
        ]

    def get_atm_chain(
        self, underlying, expiry_ddmmmyyyy, strikes_around_atm=10, exchange="NFO"
    ):
        from brokers.upstox.client import get_atm_chain as _up_get_atm_chain

        chain = _up_get_atm_chain(
            underlying,
            self._to_iso(expiry_ddmmmyyyy),
            strikes_around_atm,
            exchange=exchange,
        )
        if chain is None:
            return None
        chain = dict(chain)
        chain["expiry"] = (
            expiry_ddmmmyyyy  # hand back what the caller passed in, not the ISO form
        )
        return chain

    def find_option_token(
        self, underlying, expiry_ddmmmyyyy, strike, opt_type, exchange="NFO"
    ):
        from brokers.upstox.client import find_option_token as _up_find_option_token

        hit = _up_find_option_token(
            underlying,
            self._to_iso(expiry_ddmmmyyyy),
            strike,
            opt_type,
            exchange=exchange,
        )
        if hit is None:
            return None
        return {
            "tradingsymbol": hit.get("trading_symbol"),
            "token": hit.get("instrument_key"),
        }

    def get_batch_quotes(self, exchange, symbol_token_pairs, mode="FULL"):
        # Upstox requires its own instrument_key values. The incoming
        # symbol_token_pairs may contain SmartAPI/shared tokens, so never
        # pass those tokens directly to Upstox.
        del exchange, mode

        if not symbol_token_pairs:
            return {}
        resolved, by_key = _resolve_quote_batch(symbol_token_pairs)

        results = {}

        for tradingsymbol, _original_token, instrument_key in resolved:
            quote = by_key.get(str(instrument_key))

            if quote:
                results[tradingsymbol] = quote

        return results


    def get_batch_quotes_by_token(
        self,
        exchange,
        symbol_token_pairs,
        mode="FULL",
    ):
        # Preserve the caller's original token/key contract while resolving
        # each symbol to an Upstox-specific instrument_key internally.
        del exchange, mode

        if not symbol_token_pairs:
            return {}
        resolved, by_key = _resolve_quote_batch(symbol_token_pairs)

        results = {}

        for _tradingsymbol, original_token, instrument_key in resolved:
            quote = by_key.get(str(instrument_key))

            if quote:
                results[str(original_token)] = quote

        return results

    def get_spot_quote(self, underlying):
        from brokers.upstox.client import get_spot_quote as _up_get_spot_quote

        quote = _up_get_spot_quote(underlying)
        if not quote:
            return None
        ohlc = quote.get("ohlc") or {}
        return {
            "ltp": quote.get("last_price"),
            "open": ohlc.get("open") or quote.get("open"),
            "high": ohlc.get("high") or quote.get("high"),
            "low": ohlc.get("low") or quote.get("low"),
            "close": ohlc.get("close") or quote.get("close"),
        }

    def get_futures_quote(self, underlying, which="NEAR"):
        from brokers.upstox.client import _load_instrument_dump, _canonical_name as _up_canonical

        # Routed off the underlying (resolve_exchange_for_symbol), not the
        # exchange="NFO" default param broker_pipeline.fetch_futures_wide()'s
        # old Upstox branch keyed off — that always evaluated to "NSE" since
        # no real caller passes exchange="BFO"/"BSE", so SENSEX/BANKEX via
        # Upstox would have looked up futures against the wrong instrument
        # dump. Fixed here rather than carried forward.
        exchange_scope = resolve_exchange_for_symbol(underlying)
        data = _load_instrument_dump(exchange_scope)
        underlying_u = underlying.upper()
        name_u = _up_canonical(underlying, data) or underlying_u

        def _parse_expiry(row):
            raw = row.get("expiry")
            if raw in (None, "", 0):
                return None
            if isinstance(raw, (int, float)):
                try:
                    return datetime.fromtimestamp(raw / 1000, tz=timezone.utc).replace(tzinfo=None)
                except (OverflowError, OSError, ValueError):
                    return None
            for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d%b%Y"):
                try:
                    return datetime.strptime(str(raw), fmt)
                except ValueError:
                    continue
            return None

        cands = [
            row
            for row in data
            if row.get("instrument_type") == "FUT"
            and (row.get("name") or "").upper() == name_u
        ]
        cands = [(row, _parse_expiry(row)) for row in cands]
        cands = [(row, exp) for row, exp in cands if exp is not None]
        if not cands:
            # Unlike Kite/Shoonya/Breeze (always public) and Kotak (native,
            # with an explicit public fallback), this method used to return
            # None here with no recovery — any name-canonicalization miss
            # or instrument-dump gap silently starved the decision engine
            # of a futures reading for Upstox specifically. Fall back to
            # the shared NSE/BSE public quote, flagged via FutSource, same
            # as Kotak's adapter does.
            logger.warning(
                "[upstox_market_data] no native FUT contract for %s (resolved "
                "name=%r) — falling back to public NSE/BSE futures quote",
                underlying, name_u,
            )
            return _public_futures_quote(underlying, which=which)
        cands.sort(key=lambda pair: pair[1])
        today = datetime.combine(date.today(), datetime.min.time())
        live = [(row, exp) for row, exp in cands if exp >= today] or cands
        idx = {"NEAR": 0, "NEXT": 1, "FAR": 2}.get(which, 0)
        idx = min(idx, len(live) - 1)
        fut, exp = live[idx]

        try:
            quotes = self.get_batch_quotes(
                exchange_scope,
                [(fut.get("trading_symbol"), fut.get("instrument_key"))],
                mode="FULL",
            )
        except Exception as exc:
            logger.warning(
                "[upstox_market_data] FUT batch-quote lookup failed for %s (%s) — "
                "falling back to public NSE/BSE futures quote",
                underlying, exc,
            )
            return _public_futures_quote(underlying, which=which)
        q = quotes.get(fut.get("trading_symbol")) if quotes else None
        if not q:
            logger.warning(
                "[upstox_market_data] resolved FUT contract %s for %s but "
                "batch-quote lookup returned nothing — falling back to "
                "public NSE/BSE futures quote",
                fut.get("trading_symbol"), underlying,
            )
            return _public_futures_quote(underlying, which=which)

        try:
            spot_quote = self.get_spot_quote(underlying)
        except Exception as exc:
            logger.warning(
                "[upstox_market_data] spot quote lookup failed for %s (%s)",
                underlying, exc,
            )
            spot_quote = None
        spot = spot_quote["ltp"] if spot_quote else 0.0
        ltp = _safe_float(q.get("last_price"))
        prev_close = _safe_float(q.get("close"))
        change = q.get("net_change")
        pct = q.get("percent_change")
        if pct is None and prev_close and ltp:
            pct = round(((ltp - prev_close) / prev_close) * 100.0, 2)

        exp_raw = fut.get("expiry")
        if isinstance(exp_raw, (int, float)):
            exp_str = datetime.fromtimestamp(exp_raw / 1000, tz=timezone.utc).strftime("%d-%b-%Y")
        else:
            exp_str = str(exp_raw)

        return {
            "Contract": fut.get("trading_symbol"),
            "Underlying": underlying,
            "Expiry": exp_str,
            "LTP": ltp,
            "Change": change,
            "PctChange": pct,
            "Open": q.get("open"),
            "High": q.get("high"),
            "Low": q.get("low"),
            "PrevClose": prev_close,
            "Volume": q.get("volume"),
            "Turnover": None,
            "OI": q.get("oi"),
            "Spot": spot,
            "Basis": round(ltp - spot, 2) if spot and ltp else None,
            "Depth": extract_quote_depth(q),
            "FutSource": "UPSTOX",
        }

    @staticmethod
    def _commodity_rows(underlying, option_types=None):
        from brokers.upstox.client import _load_instrument_dump

        rows = _load_instrument_dump("MCX")
        symbol = str(underlying or "").strip().upper()
        # Upstox's `name` is the group, not the contract: GOLD, GOLDM,
        # GOLDPETAL, GOLDTEN and GOLDGUINEA all share name="GOLD". The
        # trading_symbol prefix is the only reliable discriminator, so
        # match "GOLD " exactly — never a bare substring, which would let
        # GOLDM/GOLDPETAL rows leak into GOLD's chain.
        prefix = f"{symbol} "
        accepted = set(option_types) if option_types else None
        return [
            row for row in rows
            if str(row.get("trading_symbol") or row.get("tradingsymbol") or "")
            .strip()
            .upper()
            .startswith(prefix)
            and (accepted is None or str(row.get("instrument_type") or "").upper() in accepted)
        ]

    @staticmethod
    def _commodity_expiry(row):
        from brokers.upstox.client import _row_expiry_date

        raw = _row_expiry_date(row)
        if not raw:
            return None
        for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d%b%Y"):
            try:
                return datetime.strptime(raw, fmt)
            except ValueError:
                continue
        return None

    def get_commodity_futures_quote(self, underlying, which="NEAR"):
        rows = [
            row for row in self._commodity_rows(underlying, {"FUT", "FUTCOM"})
            if row.get("instrument_key") and self._commodity_expiry(row)
        ]
        today = datetime.now().date()
        contracts = sorted(
            ((self._commodity_expiry(row), row) for row in rows),
            key=lambda pair: pair[0],
        )
        live = [(expiry, row) for expiry, row in contracts if expiry.date() >= today]
        contracts = live or contracts
        if not contracts:
            return None
        slot = {"NEAR": 0, "NEXT": 1, "FAR": 2}.get(str(which or "NEAR").upper(), 0)
        expiry, contract = contracts[min(slot, len(contracts) - 1)]
        symbol = contract.get("trading_symbol") or contract.get("tradingsymbol") or ""
        quotes = self.get_batch_quotes(
            "MCX", [(symbol, contract["instrument_key"])], mode="FULL"
        )
        quote = quotes.get(symbol) if quotes else None
        if not quote:
            return None
        ohlc = quote.get("ohlc") or {}
        ltp = _safe_float(quote.get("last_price"))
        close = _safe_float(ohlc.get("close", quote.get("close")))
        if ltp is None or ltp <= 0:
            return None
        change = _safe_float(quote.get("net_change", quote.get("change")))
        pct = _safe_float(quote.get("percent_change", quote.get("net_change_percentage")))
        close, change, pct = _derive_quote_change_and_pct(ltp, close, change, pct)
        return {
            "Contract": symbol,
            "Underlying": underlying.upper(),
            "Exchange": "MCX",
            "LotSize": _safe_float(contract.get("lot_size")),
            "Expiry": expiry.strftime("%d-%b-%Y"),
            "LTP": ltp,
            "Change": change,
            "PctChange": pct,
            "Open": _safe_float(ohlc.get("open", quote.get("open"))),
            "High": _safe_float(ohlc.get("high", quote.get("high"))),
            "Low": _safe_float(ohlc.get("low", quote.get("low"))),
            "PrevClose": close,
            "Volume": _safe_float(quote.get("volume", quote.get("volume_trade_for_the_day"))),
            "OI": _safe_float(quote.get("oi", quote.get("open_interest"))),
            "Depth": extract_quote_depth(quote),
            "FutSource": "UPSTOX",
        }

    def get_commodity_option_expiries(self, underlying):
        today = datetime.now().date()
        dates = {
            expiry.date()
            for row in self._commodity_rows(underlying, {"CE", "PE"})
            if (expiry := self._commodity_expiry(row)) is not None
            and expiry.date() >= today
        }
        return [
            self._to_ddmmmyyyy(day.strftime("%Y-%m-%d"))
            for day in sorted(dates)
        ]

    def get_commodity_option_previous_close_oi(self, token):
        from brokers.upstox.client import get_historical_candles

        timezone = ZoneInfo("Asia/Kolkata")
        today = datetime.now(timezone).date()
        from_date = (today - timedelta(days=14)).isoformat()
        to_date = (today - timedelta(days=1)).isoformat()
        candles = get_historical_candles(str(token), "days", 1, from_date, to_date)
        previous = []
        for candle in candles or []:
            if not isinstance(candle, (list, tuple)) or len(candle) < 7:
                continue
            try:
                timestamp = datetime.fromisoformat(
                    str(candle[0]).replace("Z", "+00:00")
                )
                if timestamp.tzinfo is not None:
                    timestamp = timestamp.astimezone(timezone)
                oi = float(candle[6])
            except (TypeError, ValueError):
                continue
            if timestamp.date() < today and isfinite(oi) and oi >= 0:
                previous.append((timestamp, oi))
        return max(previous, key=lambda item: item[0])[1] if previous else None

    def get_commodity_option_chain(
        self, underlying, expiry, strikes_around_atm=10, future_quote=None
    ):
        future = future_quote or self.get_commodity_futures_quote(underlying)
        if not future:
            return None
        expiry_iso = self._to_iso(expiry)
        rows = [
            row for row in self._commodity_rows(underlying, {"CE", "PE"})
            if self._commodity_expiry(row)
            and self._commodity_expiry(row).strftime("%Y-%m-%d") == expiry_iso
            and row.get("instrument_key")
        ]
        strikes = sorted({float(row.get("strike_price") or 0) for row in rows if row.get("strike_price") is not None})
        if not strikes:
            return None
        atm = min(strikes, key=lambda strike: abs(strike - future["LTP"]))
        atm_index = strikes.index(atm)
        visible = set(strikes[max(0, atm_index - strikes_around_atm): atm_index + strikes_around_atm + 1])
        rows = [row for row in rows if float(row.get("strike_price") or 0) in visible]
        pairs = [
            (row.get("trading_symbol") or row.get("tradingsymbol") or "", row["instrument_key"])
            for row in rows
        ]
        quotes = self.get_batch_quotes("MCX", pairs, mode="FULL")
        out = []
        for row, (symbol, key) in zip(rows, pairs):
            quote = quotes.get(symbol) or {}
            ohlc = quote.get("ohlc") or {}
            ltp = _safe_float(quote.get("last_price"))
            close = _safe_float(ohlc.get("close", quote.get("close")))
            change = _safe_float(quote.get("net_change", quote.get("change")))
            pct = _safe_float(quote.get("percent_change", quote.get("net_change_percentage")))
            _prev_close, change, pct = _derive_quote_change_and_pct(ltp, close, change, pct)
            oi = _safe_float(quote.get("oi", quote.get("open_interest")))
            lot_size = _safe_float(row.get("lot_size")) or _safe_float(future.get("LotSize"))
            if oi is not None and lot_size is not None and lot_size > 1:
                oi /= lot_size
            out.append({
                "strike": float(row.get("strike_price")),
                "type": row.get("instrument_type"),
                "token": key,
                "lot_size": lot_size,
                "ltp": ltp,
                "oi": oi,
                "volume": _safe_float(quote.get("volume", quote.get("volume_trade_for_the_day"))),
                "net_change": change,
                "pct_change": pct,
                "depth": extract_quote_depth(quote),
            })
        return {
            "underlying": underlying.upper(),
            "spot": future["LTP"],
            "lot_size": future.get("LotSize"),
            "future_change_pct": future.get("PctChange"),
            "atm_strike": atm,
            "expiry": self._to_ddmmmyyyy(expiry_iso),
            "rows": sorted(out, key=lambda row: (row["strike"], row["type"])),
        }

    def get_fno_underlyings(self, force_refresh=False):
        from brokers.upstox.client import INDEX_KEYS, _load_instrument_dump

        rows = []
        rows.extend(_load_instrument_dump("NSE", force_refresh=force_refresh))
        rows.extend(_load_instrument_dump("BSE", force_refresh=force_refresh))
        names = {
            (row.get("name") or "").strip().upper()
            for row in rows
            if row.get("instrument_type") in ("CE", "PE") and row.get("name")
        }
        index_names = set(INDEX_KEYS.keys())
        return {
            "indices": sorted(n for n in names if n in index_names),
            "stocks": sorted(n for n in names if n not in index_names),
        }

    def index_tokens(self):
        from brokers.upstox.client import INDEX_KEYS

        return {
            symbol: {"token": key, "exchange": key.split("_", 1)[0]}
            for symbol, key in INDEX_KEYS.items()
        }
