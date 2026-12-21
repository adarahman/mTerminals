"""Market-history HTTP endpoints, isolated from live-feed orchestration."""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

import asyncio
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from aiohttp import web

RANGES = {
    "1m": {"interval": "ONE_MINUTE", "days": 5, "bucket_ms": 60 * 1000},
    "3m": {"interval": "THREE_MINUTE", "days": 5, "bucket_ms": 3 * 60 * 1000},
    "5m": {"interval": "FIVE_MINUTE", "days": 7, "bucket_ms": 5 * 60 * 1000},
    "15m": {"interval": "FIFTEEN_MINUTE", "days": 30, "bucket_ms": 15 * 60 * 1000},
    "30m": {"interval": "THIRTY_MINUTE", "days": 30, "bucket_ms": 30 * 60 * 1000, "offset_ms": 15 * 60 * 1000},
    "1h": {"interval": "ONE_HOUR", "days": 90, "bucket_ms": 3600 * 1000, "offset_ms": 45 * 60 * 1000},
    "2h": {"interval": "ONE_HOUR", "days": 90, "bucket_ms": 2 * 3600 * 1000, "offset_ms": 105 * 60 * 1000},
    "4h": {"interval": "ONE_HOUR", "days": 120, "bucket_ms": 4 * 3600 * 1000},
    "1d": {"interval": "ONE_DAY", "days": 730},
    "all": {"interval": "ONE_DAY", "days": 2000},
}


def resample_ohlcv_bars(
    bars: list[dict[str, Any]],
    bucket_ms: int,
    offset_ms: int = 0,
) -> list[dict[str, Any]]:
    """Aggregate ordered or unordered OHLCV bars into fixed epoch buckets."""
    if bucket_ms <= 0 or not bars:
        return list(bars or [])
    buckets: dict[int, dict[str, Any]] = {}
    for bar in sorted(bars, key=lambda item: int(item.get("t") or 0)):
        try:
            t_ms = int(bar["t"])
            o = float(bar["o"])
            h = float(bar["h"])
            l = float(bar["l"])
            c = float(bar["c"])
        except (KeyError, TypeError, ValueError):
            continue
        if t_ms <= 0:
            continue
        raw_v = bar.get("v")
        try:
            v = float(raw_v) if raw_v is not None else None
        except (TypeError, ValueError):
            v = None
        bucket_t = ((t_ms - offset_ms) // bucket_ms) * bucket_ms + offset_ms
        cur = buckets.get(bucket_t)
        if cur is None:
            buckets[bucket_t] = {
                "t": bucket_t,
                "o": o,
                "h": h,
                "l": l,
                "c": c,
                "v": v,
            }
        else:
            cur["h"] = max(cur["h"], h)
            cur["l"] = min(cur["l"], l)
            cur["c"] = c
            if v is not None:
                cur["v"] = (cur["v"] or 0.0) + v
    return [buckets[key] for key in sorted(buckets)]


class MarketHistoryApi:
    """Serve chart history while owning its request de-duplication cache."""

    def __init__(
        self,
        state: Callable[[], dict[str, Any]],
        get_candle_data: Callable[..., Any],
        get_index_candles: Callable[..., Any],
        get_commodity_candles: Callable[..., Any] | None = None,
        public_history: Callable[..., Any] | None = None,
        benchmark_history: Callable[..., Any] | None = None,
        get_option_candles: Callable[..., Any] | None = None,
    ) -> None:
        self._state = state
        self._get_candle_data = get_candle_data
        self._get_index_candles = get_index_candles
        self._get_commodity_candles = (
            get_commodity_candles or self._get_smartapi_commodity_candles
        )
        self._public_history = public_history
        self._benchmark_history = benchmark_history
        self._get_option_candles = (
            get_option_candles or self._get_smartapi_option_candles
        )
        self._cache: dict[tuple[str, str, str, str], tuple[float, list[dict]]] = {}
        self._inflight: dict[tuple[str, str, str, str], asyncio.Future] = {}
        self._failures: dict[tuple[str, str, str, str], float] = {}
        self._futures_quote_cache = {}

    @staticmethod
    def _get_smartapi_commodity_candles(
        symbol, expiry, interval, fromdate, todate
    ):
        from brokers.smartapi.history import get_commodity_futures_candles

        return get_commodity_futures_candles(
            symbol, expiry, interval, fromdate, todate
        )

    @staticmethod
    def _get_smartapi_option_candles(
        symbol, expiry_ddmmmyyyy, strike, opt_type, interval, fromdate, todate, exchange
    ):
        from brokers.smartapi.history import get_option_candles

        return get_option_candles(
            symbol,
            expiry_ddmmmyyyy,
            strike,
            opt_type,
            interval,
            fromdate,
            todate,
            exchange=exchange,
        )

    async def spot_history(self, request):
        try:
            minutes = int(request.query.get("minutes", "15"))
        except (TypeError, ValueError):
            minutes = 15
        minutes = max(1, min(minutes, 24 * 60))
        state, symbol = self._state(), self._state()["symbol"]
        index = state["index_tokens"].get(symbol)
        if index is None:
            return web.json_response([])
        now = datetime.now()
        try:
            candles = await asyncio.to_thread(
                self._get_candle_data, index["exchange"], index["token"], "ONE_MINUTE",
                (now - timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M"),
                now.strftime("%Y-%m-%d %H:%M"),
            )
        except Exception as exc:
            logger.error(f"/api/spot-history failed for {symbol}: {exc}")
            return web.json_response([])
        rows = []
        for candle in candles or []:
            try:
                rows.append({
                    "t": int(datetime.fromisoformat(candle["time"]).timestamp() * 1000),
                    "p": candle["close"],
                })
            except (ValueError, TypeError, KeyError):
                continue
        return web.json_response(rows)

    async def _cached(
        self,
        symbol,
        range_key,
        config,
        instrument="INDEX",
        expiry="",
        strike=None,
        opt_type="",
    ):
        cache_instrument = (
            f"OPT:{strike}:{opt_type}" if instrument == "OPT" else instrument
        )
        key, now = (symbol, cache_instrument, expiry, range_key), time.monotonic()
        cached = self._cache.get(key)
        if cached is not None and now - cached[0] < 20:
            return cached[1]
        if now - self._failures.get(key, float("-inf")) < 60:
            return []
        if future := self._inflight.get(key):
            return await future
        future = asyncio.get_running_loop().create_future()
        self._inflight[key] = future
        try:
            now_dt = datetime.now()
            fromdate = (now_dt - timedelta(days=config["days"])).strftime("%Y-%m-%d %H:%M")
            todate = now_dt.strftime("%Y-%m-%d %H:%M")
            if instrument == "FUT":
                from brokers.smartapi.history import get_future_slot_candles

                candles = await asyncio.to_thread(
                    get_future_slot_candles, symbol, expiry, config["interval"], fromdate, todate
                )
            elif instrument == "MCX_FUT":
                candles = await asyncio.to_thread(
                    self._get_commodity_candles, symbol, expiry, config["interval"],
                    fromdate, todate,
                )
            elif instrument == "OPT":
                from brokers.smartapi.instruments import _COMMODITY_UNDERLYINGS
                from market.expiry.instrument_expiries import to_instrument_expiry

                expiry_code = to_instrument_expiry(expiry)
                exchange = (
                    "MCX" if symbol in _COMMODITY_UNDERLYINGS
                    else "BFO" if symbol in {"SENSEX", "BANKEX", "SENSEX50"}
                    else "NFO"
                )
                candles = await asyncio.to_thread(
                    self._get_option_candles,
                    symbol,
                    expiry_code,
                    strike,
                    opt_type,
                    config["interval"],
                    fromdate,
                    todate,
                    exchange,
                )
            else:
                candles = await asyncio.to_thread(
                    self._get_index_candles, symbol, config["interval"], fromdate, todate,
                )
            rows = []
            for candle in candles or []:
                try:
                    rows.append({
                        "t": int(datetime.fromisoformat(candle["timestamp"]).timestamp() * 1000),
                        "o": candle.get("open"), "h": candle.get("high"),
                        "l": candle.get("low"), "c": candle.get("close"),
                        "v": candle.get("volume"),
                    })
                except (ValueError, TypeError, KeyError):
                    continue
            if config.get("bucket_ms") and not (
                instrument == "MCX_FUT" and range_key == "1h"
            ):
                is_mcx_opt = instrument == "OPT" and symbol in _COMMODITY_UNDERLYINGS
                rows = resample_ohlcv_bars(
                    rows,
                    int(config["bucket_ms"]),
                    int(config.get("offset_ms") or 0)
                    if (instrument in {"EQ", "INDEX", "OPT", "FUT"} and not is_mcx_opt
                        and not (instrument == "FUT" and expiry.startswith("MCX:")))
                    else 0,
                )
            self._cache[key] = (now, rows)
            self._failures.pop(key, None)
            future.set_result(rows)
            return rows
        except Exception as exc:
            self._failures[key] = time.monotonic()
            future.set_exception(exc)
            raise
        finally:
            self._inflight.pop(key, None)

    async def history(self, request):
        if request.query.get("optionContracts") == "1":
            return await self.option_contracts(request)
        if request.query.get("futuresQuotes") == "1":
            return await self.futures_quotes(request)
        if request.query.get("spotQuote") == "1":
            return await self.spot_quote(request)
        if request.query.get("analysis") == "multi":
            return await self.multi_timeframe(request)
        state = self._state()
        range_key = request.query.get("range", "1d")
        config = RANGES.get(range_key, RANGES["1d"])
        symbol = (request.query.get("symbol") or state["symbol"]).strip().upper()
        instrument = (request.query.get("instrument") or "EQ").strip().upper()
        expiry = (request.query.get("expiry") or "").strip().upper()
        if instrument == "BENCHMARK":
            if self._benchmark_history is None:
                from server.commodity_prices_api import CommodityPricesApi

                fetch_benchmark = CommodityPricesApi().benchmark_history
            else:
                fetch_benchmark = self._benchmark_history
            rows = await fetch_benchmark(symbol, range_key)
            response = web.json_response(rows)
            response.headers["X-MTerminals-History-Source"] = "benchmark"
            response.headers["X-MTerminals-Instrument"] = instrument
            return response
        if instrument == "OPT":
            if not state["broker_services_enabled"]:
                return web.json_response([])
            raw_strike = request.query.get("strike")
            opt_type = (request.query.get("optType") or "").strip().upper()
            try:
                strike_num = float(raw_strike)
            except (TypeError, ValueError):
                return web.json_response([])
            strike = int(strike_num) if strike_num.is_integer() else strike_num
            if not expiry or opt_type not in {"CE", "PE"} or strike <= 0:
                return web.json_response([])
            try:
                rows = await self._cached(
                    symbol,
                    range_key,
                    config,
                    instrument="OPT",
                    expiry=expiry,
                    strike=strike,
                    opt_type=opt_type,
                )
            except Exception as exc:
                logger.error(
                    f"/api/history failed for OPT {symbol} {expiry} "
                    f"{strike}{opt_type} range={range_key}: {exc}"
                )
                return web.json_response([])
            response = web.json_response(rows)
            response.headers["X-MTerminals-History-Source"] = "smartapi"
            response.headers["X-MTerminals-Instrument"] = "OPT"
            return response
        if instrument == "FUT":
            if not state["broker_services_enabled"]:
                return web.json_response([])
            slot = (request.query.get("slot") or "NEAR").upper()
            if slot not in {"NEAR", "NEXT", "FAR"}:
                return web.json_response({"error": "Invalid futures slot"}, status=400)
            if request.query.get("commodity") == "1":
                slot = "MCX:" + slot
            try:
                rows = await self._cached(symbol, range_key, config, instrument="FUT", expiry=slot)
            except Exception:
                logger.exception("Futures history unavailable for %s %s", symbol, slot)
                return web.json_response([])
            response = web.json_response(rows)
            response.headers["X-MTerminals-History-Source"] = "smartapi"
            response.headers["X-MTerminals-Instrument"] = "FUT"
            return response
        if instrument == "MCX_FUT":
            if not state["broker_services_enabled"]:
                return web.json_response([])
            try:
                rows = await self._cached(
                    symbol, range_key, config, instrument=instrument, expiry=expiry
                )
            except Exception as exc:
                logger.error(
                    f"/api/history failed for MCX {symbol} expiry={expiry} "
                    f"range={range_key}: {exc}"
                )
                return web.json_response([])
            response = web.json_response(rows)
            response.headers["X-MTerminals-History-Source"] = "smartapi"
            response.headers["X-MTerminals-Instrument"] = instrument
            return response
        if instrument in {"EQ", "INDEX"} or not state["broker_services_enabled"]:
            if self._public_history is None:
                from brokers.public_history import fetch_public_history
            else:
                fetch_public_history = self._public_history
            interval = {
                "ONE_MINUTE": "1m", "THREE_MINUTE": "1m", "FIVE_MINUTE": "5m",
                "FIFTEEN_MINUTE": "15m", "THIRTY_MINUTE": "30m",
                "ONE_HOUR": "60m", "ONE_DAY": "1d",
            }[config["interval"]]
            rows = await asyncio.to_thread(
                fetch_public_history, symbol, interval, config["days"],
                instrument=instrument, expiry=expiry,
            )
            if config.get("bucket_ms") and not (
                instrument == "MCX_FUT" and range_key == "1h"
            ):
                rows = resample_ohlcv_bars(
                    rows,
                    int(config["bucket_ms"]),
                    int(config.get("offset_ms") or 0) if instrument in {"EQ", "INDEX"} else 0,
                )
            response = web.json_response(rows)
            response.headers["X-MTerminals-History-Source"] = "public-cache"
            response.headers["X-MTerminals-Instrument"] = instrument
            return response
        if symbol not in state["index_tokens"]:
            return web.json_response([])
        try:
            return web.json_response(await self._cached(symbol, range_key, config))
        except Exception as exc:
            logger.error(f"/api/history failed for {symbol} range={range_key}: {exc}")
            return web.json_response([])

    async def option_contracts(self, request):
        """Return available unexpired option expiries and ATM-centered strikes for a symbol."""
        import re
        from datetime import date, datetime
        from brokers.market_data_registry import market_data

        symbol = str(request.query.get("symbol") or self._state()["symbol"] or "").strip().upper()
        if not re.fullmatch(r"[A-Z0-9&._-]{1,40}", symbol):
            return web.json_response({"error": "Invalid symbol"}, status=400)
        requested_expiry = str(request.query.get("expiry") or "").strip().upper()
        if not self._state()["broker_services_enabled"]:
            return web.json_response({
                "symbol": symbol,
                "expiry": "",
                "expiries": [],
                "atm": None,
                "strikes": [],
            })

        def _parse_exp(raw: str):
            norm = str(raw or "").strip().upper()
            for fmt in ("%d%b%Y", "%d-%b-%Y", "%Y-%m-%d"):
                try:
                    return datetime.strptime(norm, fmt).date()
                except ValueError:
                    continue
            return None

        def _fetch():
            exchange = "BFO" if symbol in {"SENSEX", "BANKEX", "SENSEX50"} else "NFO"
            raw_expiries = list(market_data.list_expiries(symbol, exchange=exchange) or [])
            today = date.today()
            parsed_pairs = []
            seen_dates = set()
            for item in raw_expiries:
                d = _parse_exp(item)
                if d is None or d < today or d in seen_dates:
                    continue
                seen_dates.add(d)
                parsed_pairs.append((d, item))
            parsed_pairs.sort(key=lambda pair: pair[0])
            expiries = [d.strftime("%d-%b-%Y") for d, _ in parsed_pairs]
            if not parsed_pairs:
                return {"symbol": symbol, "expiry": "", "expiries": [], "atm": None, "strikes": []}

            req_date = _parse_exp(requested_expiry) if requested_expiry else None
            chosen_date, chosen_raw = next(
                ((d, raw) for d, raw in parsed_pairs if req_date is not None and d == req_date),
                parsed_pairs[0],
            )
            chosen_display = chosen_date.strftime("%d-%b-%Y")
            atm = None
            strikes: list[float | int] = []
            get_tokens = getattr(market_data, "get_atm_chain_tokens", None)
            if callable(get_tokens):
                try:
                    chain = get_tokens(symbol, chosen_raw, strikes_around_atm=15, exchange=exchange)
                    if isinstance(chain, dict):
                        raw_atm = chain.get("atm_strike")
                        if raw_atm is not None:
                            atm = int(raw_atm) if float(raw_atm).is_integer() else float(raw_atm)
                        strike_vals = set()
                        for row in chain.get("rows") or []:
                            val = row.get("strike")
                            if val is None:
                                continue
                            fval = float(val)
                            if fval > 0:
                                strike_vals.add(int(fval) if fval.is_integer() else round(fval, 2))
                        strikes = sorted(strike_vals)
                except Exception as exc:
                    logger.warning("option_contracts token lookup failed for %s %s: %s", symbol, chosen_display, exc)

            if not strikes:
                try:
                    from brokers.smartapi.client import _load_scrip_master, _scrip_indexes, _canonical_underlying

                    _load_scrip_master()
                    canon = _canonical_underlying(symbol) or symbol
                    raw_strikes = _scrip_indexes.get("strikes", {}).get((exchange, canon, chosen_raw), [])
                    strikes = sorted({
                        int(float(v)) if float(v).is_integer() else round(float(v), 2)
                        for v in raw_strikes
                        if float(v) > 0
                    })
                except Exception:
                    pass

            return {
                "symbol": symbol,
                "expiry": chosen_display,
                "expiries": expiries,
                "atm": atm,
                "strikes": strikes,
            }

        try:
            payload = await asyncio.to_thread(_fetch)
            return web.json_response(payload)
        except Exception as exc:
            logger.exception("option_contracts failed for %s", symbol)
            return web.json_response({"error": str(exc)}, status=500)

    async def futures_quotes(self, request):
        """Return distinct near/next/far contracts from the active provider."""
        import math
        import re
        from market.depth import extract_quote_depth
        from brokers.market_data_registry import get_active_provider, market_data

        symbol = str(request.query.get("symbol") or "").strip().upper()
        if not re.fullmatch(r"[A-Z0-9&._-]{1,40}", symbol):
            return web.json_response({"error": "Invalid symbol"}, status=400)
        commodity = request.query.get("commodity") == "1"
        provider = get_active_provider()
        key = (provider, symbol, commodity)
        cached = self._futures_quote_cache.get(key)
        if cached and time.monotonic() - cached[0] < 15:
            return web.json_response(cached[1])
        if not self._state()["broker_services_enabled"]:
            return web.json_response({"symbol": symbol, "contracts": {}})

        def fetch():
            contracts, seen = {}, set()
            for slot in ("NEAR", "NEXT", "FAR"):
                try:
                    quote = (market_data.get_commodity_futures_quote(symbol, which=slot)
                             if commodity else market_data.get_futures_quote(symbol, which=slot))
                    if not quote:
                        continue
                    identity = str(quote.get("Expiry") or quote.get("Contract") or "").strip()
                    # Some providers return the last available contract for missing slots.
                    if not identity or identity in seen:
                        continue
                    seen.add(identity)
                    def number(value):
                        try:
                            value = float(value)
                            return value if math.isfinite(value) else None
                        except (TypeError, ValueError):
                            return None
                    contracts[slot] = {
                        "contract": str(quote.get("Contract") or identity),
                        "expiry": str(quote.get("Expiry") or ""),
                        "ltp": number(quote.get("LTP")),
                        "change": number(quote.get("Change")),
                        "pctChange": number(quote.get("PctChange")),
                        "open": number(quote.get("Open")),
                        "high": number(quote.get("High")),
                        "low": number(quote.get("Low")),
                        "prevClose": number(quote.get("PrevClose")),
                        "lotSize": number(quote.get("LotSize")),
                        "spot": number(quote.get("Spot")),
                        "basis": number(quote.get("Basis")),
                        "oi": number(quote.get("OI")),
                        "volume": number(quote.get("Volume")),
                        "source": str(quote.get("FutSource") or provider),
                        "depth": extract_quote_depth({"depth": quote.get("Depth")})
                            if quote.get("Depth") else None,
                    }
                except Exception:
                    logger.exception("Futures quote unavailable for %s %s", symbol, slot)
            return {"symbol": symbol, "contracts": contracts}

        result = await asyncio.to_thread(fetch)
        self._futures_quote_cache[key] = (time.monotonic(), result)
        return web.json_response(result)

    async def spot_quote(self, request):
        """Return cash-market depth for the selected equity when supplied by its broker."""
        import re
        from market.depth import extract_quote_depth

        symbol = str(request.query.get("symbol") or "").strip().upper()
        if not re.fullmatch(r"[A-Z0-9&._-]{1,40}", symbol):
            return web.json_response({"error": "Invalid symbol"}, status=400)
        if not self._state()["broker_services_enabled"]:
            return web.json_response({"symbol": symbol, "depth": None})
        try:
            from brokers.market_data_registry import get_active_provider, market_data

            provider = get_active_provider()
            if provider == "SMARTAPI":
                from brokers.smartapi.client import get_equity_depth

                quote = await asyncio.to_thread(get_equity_depth, symbol)
            else:
                quote = await asyncio.to_thread(market_data.get_spot_quote, symbol)
            depth = extract_quote_depth(quote) if quote else None
            return web.json_response({
                "symbol": symbol, "source": provider,
                "ltp": (quote or {}).get("ltp"), "depth": depth,
            })
        except Exception:
            logger.exception("Spot depth unavailable for %s", symbol)
            return web.json_response({"symbol": symbol, "depth": None})

    async def multi_timeframe(self, request):
        """Analyze the selected chart instrument using the existing history routes."""
        from types import SimpleNamespace
        from analytics.multi_timeframe import analyze, calendar_bars

        query = dict(request.query)
        query.pop("analysis", None)

        async def load(period):
            try:
                response = await self.history(SimpleNamespace(query={**query, "range": period}))
                import json
                rows = json.loads(response.text)
                return rows if isinstance(rows, list) else [], response.headers.get(
                    "X-MTerminals-History-Source", "unavailable"
                )
            except Exception:
                logger.exception("Multi-timeframe history failed for %s", period)
                return [], "unavailable"

        (m1, s1), (m5, s5), (m15, s15), (m30, s30), (hour, sh), (daily, sd) = await asyncio.gather(
            load("1m"), load("5m"), load("15m"), load("30m"), load("1h"), load("1d")
        )
        instrument = str(query.get("instrument", "EQ")).upper()
        # Cash and index sessions start at 09:15 IST. MCX sessions start at 09:00.
        offset = (210 if instrument == "MCX_FUT" or query.get("commodity") == "1"
                  else 225) * 60 * 1000
        four_hour = resample_ohlcv_bars(hour, 4 * 3600 * 1000, offset)
        if instrument in {"EQ", "INDEX"}:
            try:
                if self._public_history is None:
                    from brokers.public_history import fetch_public_history
                else:
                    fetch_public_history = self._public_history
                long_daily = await asyncio.to_thread(
                    fetch_public_history, str(query.get("symbol") or self._state()["symbol"]),
                    "1d", 9000, instrument=instrument, expiry=""
                )
                if long_daily:
                    daily = long_daily
            except Exception:
                logger.exception("Long-term history unavailable")
        series = [
            ("1m", m1, s1), ("5m", m5, s5), ("15m", m15, s15), ("30m", m30, s30),
            ("1h", hour, sh), ("4h", four_hour, sh), ("1d", daily, sd),
        ]
        for period in ("1w", "1mo", "1y"):
            series.append((period, calendar_bars(daily, period), sd))
        return web.json_response({
            "symbol": query.get("symbol") or self._state()["symbol"],
            "instrument": instrument,
            "timeframes": [
                {"timeframe": period, "source": source, **analyze(rows)}
                for period, rows, source in series
            ],
            "views": {
                "Intraday": ["1m", "5m", "15m", "30m", "1h"],
                "Swing": ["1h", "4h", "1d"],
                "Positional": ["1d", "1w", "1mo"],
            },
            "note": "Latest candles may still be forming. Yearly signals require sufficient years of data.",
        })

    async def lot_sizes(self, _request):
        try:
            from brokers.smartapi.instruments import get_all_lot_sizes as _smartapi_lot_sizes
            from market.instruments.lot_sizes import get_all_lot_sizes

            return web.json_response(
                await asyncio.to_thread(get_all_lot_sizes, _smartapi_lot_sizes)
            )
        except Exception as exc:
            logger.error(f"/api/lot-sizes failed: {exc}")
            return web.json_response({"error": str(exc)}, status=500)


@web.middleware
async def no_cache_middleware(request, handler):
    response = await handler(request)
    if request.path == "/" or request.path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response
