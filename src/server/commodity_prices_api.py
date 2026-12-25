"""Read-only live MCX futures quote endpoint."""

from collections import deque
import asyncio
from datetime import date, datetime, timedelta
import inspect
import json
import logging
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import time
import weakref
from zoneinfo import ZoneInfo
from urllib.parse import urlparse

import aiohttp
import pandas as pd
from aiohttp import web

from analytics.commodity_chain_analytics import build_commodity_chain_analytics
from analytics.commodity_greeks import attach_commodity_greeks
from analytics.commodity_option_analysis import analyze_commodity_option_chain
from analytics.option_chain_analysis import _expiry_dte
from application.selection_state import (
    COMMODITY_MARKET_OPEN_TIME,
    commodity_market_close_time,
    commodity_market_season,
    commodity_market_session_status,
)
from infrastructure.paths import CACHE_DIR
from oi.oi_analysis import classify_oi_velocity_signal, select_velocity_baseline

logger = logging.getLogger(__name__)

COMMODITY_SYMBOLS = (
    "ALUMINIUM",
    "COPPER",
    "CRUDEOIL",
    "GOLD",
    "GOLDM",
    "LEAD",
    "NATURALGAS",
    "SILVER",
    "SILVERM",
    "ZINC",
)
COMMODITY_NEWS_TERMS = {
    "ALUMINIUM": '("aluminium prices" OR "aluminum prices" OR aluminium market)',
    "COPPER": '("copper prices" OR copper market OR copper supply)',
    "CRUDEOIL": '("crude oil" OR "oil prices" OR petroleum market)',
    "GOLD": '(gold prices OR gold market OR bullion)',
    "GOLDM": '(gold prices OR gold market OR bullion)',
    "LEAD": '("lead metal" OR "lead prices" OR lead market)',
    "NATURALGAS": '("natural gas prices" OR "natural gas market")',
    "SILVER": '(silver prices OR silver market OR bullion)',
    "SILVERM": '(silver prices OR silver market OR bullion)',
    "ZINC": '(zinc prices OR zinc market OR zinc supply)',
}
CURRENCY_NEWS_TERMS = {
    "USDINR": '("USD/INR" OR "USD INR" OR "dollar rupee" OR "rupee dollar")',
    "EURINR": '("EUR/INR" OR "EUR INR" OR "euro rupee")',
    "GBPINR": '("GBP/INR" OR "GBP INR" OR "pound rupee")',
    "JPYINR": '("JPY/INR" OR "JPY INR" OR "yen rupee")',
}
INDEX_NEWS_TERMS = {
    "NIFTY": '("Nifty 50" OR "NIFTY" OR "NSE Nifty")',
    "NIFTY 50": '("Nifty 50" OR "NIFTY" OR "NSE Nifty")',
    "NIFTY50": '("Nifty 50" OR "NIFTY" OR "NSE Nifty")',
    "BANKNIFTY": '("Bank Nifty" OR "BANKNIFTY" OR "Nifty Bank")',
    "NIFTY BANK": '("Bank Nifty" OR "BANKNIFTY" OR "Nifty Bank")',
    "FINNIFTY": '("FINNIFTY" OR "Nifty Financial Services")',
    "NIFTY FIN SERVICE": '("FINNIFTY" OR "Nifty Financial Services")',
    "MIDCPNIFTY": '("MIDCPNIFTY" OR "Nifty Midcap Select")',
    "NIFTYNXT50": '("Nifty Next 50" OR "NIFTYNXT50")',
    "SENSEX": '("Sensex" OR "BSE Sensex")',
    "BANKEX": '("BANKEX" OR "BSE Bankex")',
    "INDIAVIX": '("India VIX" OR "VIX India")',
}
_NEWS_SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9 &._'-]{0,63}$")
_FX_INR_SYMBOL_RE = re.compile(r"^([A-Z]{3})INR$")


def build_news_query(symbol: str) -> str | None:
    normalized = re.sub(r"\s+", " ", str(symbol or "")).strip().upper()
    if not normalized or not _NEWS_SYMBOL_RE.match(normalized):
        return None
    if normalized in COMMODITY_NEWS_TERMS:
        return COMMODITY_NEWS_TERMS[normalized]
    if normalized in INDEX_NEWS_TERMS:
        return INDEX_NEWS_TERMS[normalized]
    if normalized in CURRENCY_NEWS_TERMS:
        return CURRENCY_NEWS_TERMS[normalized]
    fx_match = _FX_INR_SYMBOL_RE.match(normalized)
    if fx_match:
        base = fx_match.group(1)
        return f'("{base}/INR" OR "{base} INR" OR "{base} rupee")'
    return f'("{normalized} stock" OR "{normalized} share" OR "{normalized} NSE")'
GDELT_DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc"
YAHOO_CHART_API = "https://query1.finance.yahoo.com/v8/finance/chart"
TRADINGVIEW_CHART_WS_URL = "wss://data.tradingview.com/socket.io/websocket"
TRADINGVIEW_CFD_SCAN_API = "https://scanner.tradingview.com/cfd/scan"
BENCHMARK_TICKERS = {
    "WTI": "CL=F",
    "BRENT": "BZ=F",
    "NATGAS": "NG=F",
    "GOLD": "GC=F",
    "SILVER": "SI=F",
    "DOW": "^DJI",
    # E-mini Dow futures (YM) — trades ~23h Sun–Fri, stays live while the
    # DJI index itself is closed. Deliberately absent from
    # BENCHMARK_CFD_TICKERS: OANDA:US30USD is already DOW's CFD and the CFD
    # scanner maps ticker→name, so a duplicate would clobber it.
    "DJF": "YM=F",
    "SPX": "^GSPC",
    "NASDAQ": "^IXIC",
    "DAX": "^GDAXI",
    "FTSE": "^FTSE",
    "CAC": "^FCHI",
    "SX5E": "^STOXX50E",
    "NIKKEI": "^N225",
    "HSI": "^HSI",
    "DXY": "DX-Y.NYB",
    "USDINR": "USDINR=X",
    "EURINR": "EURINR=X",
    "GBPINR": "GBPINR=X",
    "JPYINR": "JPYINR=X",
    "AUDINR": "AUDINR=X",
    "CADINR": "CADINR=X",
    "CHFINR": "CHFINR=X",
    "SGDINR": "SGDINR=X",
}
BENCHMARK_CHART_TICKERS = {
    "WTI": "TVC:USOIL",
    "BRENT": "TVC:UKOIL",
    "NATGAS": "OANDA:NATGASUSD",
    "GOLD": "TVC:GOLD",
    "SILVER": "TVC:SILVER",
    "DOW": "TVC:DJI",
    # US30 CFD — tracks the E-mini Dow futures and trades ~23h, so it stays
    # live while both the DJI index and the literal CBOT:YM1! futures feed
    # are closed/delayed (the free TV quote session returns YM1! ~10min late).
    "DJF": "OANDA:US30USD",
    "SPX": "TVC:SPX",
    "NASDAQ": "TVC:IXIC",
    "DAX": "OANDA:DE30EUR",
    "FTSE": "TVC:UKX",
    "CAC": "TVC:CAC40",
    "SX5E": "TVC:SX5E",
    "NIKKEI": "TVC:NI225",
    "HSI": "TVC:HSI",
    "DXY": "TVC:DXY",
    "USDINR": "FX_IDC:USDINR",
    "EURINR": "FX_IDC:EURINR",
    "GBPINR": "FX_IDC:GBPINR",
    "JPYINR": "FX_IDC:JPYINR",
    "AUDINR": "FX_IDC:AUDINR",
    "CADINR": "FX_IDC:CADINR",
    "CHFINR": "FX_IDC:CHFINR",
    "SGDINR": "FX_IDC:SGDINR",
}
BENCHMARK_CFD_TICKERS = {
    "WTI": "FX:USOIL",
    "BRENT": "FX:UKOIL",
    "NATGAS": "OANDA:NATGASUSD",
    "GOLD": "TVC:GOLD",
    "SILVER": "TVC:SILVER",
    "DOW": "OANDA:US30USD",
    "SPX": "OANDA:SPX500USD",
    "NASDAQ": "TVC:IXIC",
    "DAX": "OANDA:DE30EUR",
    "FTSE": "TVC:UKX",
    "CAC": "TVC:CAC40",
    "SX5E": "TVC:SX5E",
    "NIKKEI": "TVC:NI225",
    "HSI": "TVC:HSI",
    "DXY": "TVC:DXY",
}
BENCHMARK_OILPRICEAPI_CODES = {
    "WTI": "WTI_USD",
    "BRENT": "BRENT_CRUDE_USD",
    "NATGAS": "NATURAL_GAS_USD",
}
BENCHMARK_HISTORY_RANGES = {
    "1m": ("1", 240, "1m", "1d"),
    "3m": ("3", 200, "1m", "2d"),
    "5m": ("5", 200, "5m", "5d"),
    "15m": ("15", 160, "15m", "1mo"),
    "30m": ("30", 160, "30m", "1mo"),
    "1h": ("60", 160, "60m", "3mo"),
    "2h": ("120", 160, "60m", "3mo"),
    "4h": ("240", 180, "60m", "6mo"),
    "1d": ("1D", 180, "1d", "1y"),
    "all": ("1D", 365, "1d", "5y"),
}
BENCHMARK_CACHE_SECONDS = 15
GOOGLE_NEWS_RSS_API = "https://news.google.com/rss/search"
EIA_CRUDE_STOCKS_API = "https://api.eia.gov/v2/seriesid/PET.WCESTUS1.W"
EIA_NATURAL_GAS_STORAGE_API = "https://api.eia.gov/v2/natural-gas/stor/wkly/data/"
EIA_CRUDE_RELEASE_CALENDAR = "https://www.eia.gov/petroleum/supply/weekly/includes/wpsr-calendar.json"
_INVENTORY_CACHE_PATHS = {
    "CRUDEOIL": Path(CACHE_DIR) / "crude_inventory_report.json",
    "NATURALGAS": Path(CACHE_DIR) / "natural_gas_inventory_report.json",
}
_COMMODITY_OI_HISTORY_PATH = Path(CACHE_DIR) / "commodity_oi_history.parquet"
_COMMODITY_OI_HISTORY_RETENTION_SECONDS = 35 * 60
_COMMODITY_OI_HISTORY_FLUSH_SECONDS = 60
_COMMODITY_QUOTE_METRICS_PATH = Path(CACHE_DIR) / "commodity_quote_metrics.parquet"
_COMMODITY_QUOTE_METRICS_RETENTION_SECONDS = 4 * 3600
_COMMODITY_API_INSTANCES = weakref.WeakSet()


def _metrics_registry():
    try:
        from server import runtime_state

        return getattr(runtime_state, "METRICS", None)
    except Exception:
        return None


def _write_parquet_atomic(target_path, records, dedup_subset=None):
    target_path = Path(target_path)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame(records)
    if dedup_subset:
        frame = frame.drop_duplicates(subset=list(dedup_subset), keep="last")
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=target_path.parent,
            prefix=f".{target_path.stem}_",
            suffix=".parquet",
            delete=False,
        ) as temp_file:
            temp_path = temp_file.name
        frame.to_parquet(temp_path, index=False)
        os.replace(temp_path, target_path)
    except Exception:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
        raise


class _CommodityParquetWriter:
    """Single background worker for bounded, coalesced Parquet snapshots.

    Async quote/option-chain handlers enqueue in-memory snapshots here without
    blocking the event loop. At most one pending snapshot per dataset kind is
    retained; newer snapshots replace older queued ones (bounded backpressure
    while preserving the latest state).
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._pending = {}
        self._order = deque()
        self._in_flight = set()
        self._worker = None
        self._writes = 0
        self._failures = 0
        self._coalesced = 0
        self._last_error = None
        self._last_error_at = None
        self._last_success_at = None

    def _ensure_worker_locked(self):
        if self._worker is not None and self._worker.is_alive():
            return
        self._worker = threading.Thread(
            target=self._run,
            name="commodity-parquet-writer",
            daemon=True,
        )
        self._worker.start()

    def enqueue(self, kind, target_path, records, dedup_subset=None, on_flushed=None):
        if not records:
            return False
        coalesced = False
        with self._cond:
            if kind in self._pending:
                self._coalesced += 1
                coalesced = True
            else:
                self._order.append(kind)
            self._pending[kind] = (
                Path(target_path),
                list(records),
                tuple(dedup_subset) if dedup_subset else None,
                on_flushed,
            )
            pending_count = len(self._pending)
            self._ensure_worker_locked()
            self._cond.notify_all()
        if coalesced:
            metrics = _metrics_registry()
            if metrics is not None and hasattr(metrics, "observe_commodity_parquet_coalesced"):
                metrics.observe_commodity_parquet_coalesced(pending=pending_count)
        return True

    def _run(self):
        while True:
            with self._cond:
                while not self._order:
                    self._cond.wait()
                kind = self._order.popleft()
                job = self._pending.pop(kind, None)
                if job is None:
                    continue
                self._in_flight.add(kind)
            target_path, records, dedup_subset, on_flushed = job
            error_text = None
            try:
                _write_parquet_atomic(target_path, records, dedup_subset=dedup_subset)
                if callable(on_flushed):
                    on_flushed()
            except Exception as error:
                error_text = str(error)
                logger.warning("Could not persist %s parquet (%s): %s", kind, target_path, error)
            now_iso = datetime.now().astimezone().isoformat()
            with self._cond:
                self._in_flight.discard(kind)
                self._writes += 1
                if error_text is None:
                    self._last_error = None
                    self._last_success_at = now_iso
                else:
                    self._failures += 1
                    self._last_error = error_text
                    self._last_error_at = now_iso
                pending_count = len(self._pending)
                self._cond.notify_all()
            metrics = _metrics_registry()
            if metrics is not None and hasattr(metrics, "observe_commodity_parquet_write"):
                metrics.observe_commodity_parquet_write(
                    success=(error_text is None),
                    error=error_text,
                    pending=pending_count,
                )

    def wait_idle(self, timeout=5.0):
        deadline = time.monotonic() + max(0.0, float(timeout))
        with self._cond:
            while self._order or self._in_flight:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(timeout=remaining)
            return True

    def status(self):
        with self._lock:
            last_error = self._last_error
            return {
                "status": "degraded" if last_error else "ok",
                "reason": f"Commodity Parquet persistence failed: {last_error}" if last_error else "",
                "pendingFlushes": len(self._pending) + len(self._in_flight),
                "writesTotal": self._writes,
                "failuresTotal": self._failures,
                "coalescedTotal": self._coalesced,
                "lastError": last_error,
                "lastErrorAt": self._last_error_at,
                "lastSuccessAt": self._last_success_at,
            }


_PARQUET_WRITER = _CommodityParquetWriter()


def get_commodity_persistence_status():
    return _PARQUET_WRITER.status()


def wait_commodity_persistence_idle(timeout=5.0):
    return _PARQUET_WRITER.wait_idle(timeout=timeout)


def _snapshot_commodity_oi_history_records():
    now_mono, now_wall = time.monotonic(), time.time()
    snapshots = {}
    for api in list(_COMMODITY_API_INSTANCES):
        for key, history in list(api._chain_history.items()):
            for timestamp, rows in list(history):
                wall_timestamp = now_wall - (now_mono - timestamp)
                snapshots[(key[0], key[1], round(wall_timestamp, 3))] = [dict(r) for r in rows]
    cutoff = now_wall - _COMMODITY_OI_HISTORY_RETENTION_SECONDS
    records = []
    for (symbol, expiry, timestamp), rows in snapshots.items():
        if timestamp < cutoff:
            continue
        for row in rows:
            records.append({
                "snapshot_time": timestamp,
                "symbol": symbol,
                "expiry": expiry,
                "strike": row.get("strike"),
                "type": row.get("type"),
                "oi": row.get("oi"),
                "ltp": row.get("ltp"),
            })
    return records, now_mono


def _mark_oi_history_flushed(flush_mono):
    for api in list(_COMMODITY_API_INSTANCES):
        api._last_chain_history_flush = flush_mono


def schedule_commodity_oi_history_flush():
    """Enqueue an in-memory OI history snapshot for off-loop Parquet persistence."""
    records, now_mono = _snapshot_commodity_oi_history_records()
    if not records:
        return False
    return _PARQUET_WRITER.enqueue(
        "oi_history",
        _COMMODITY_OI_HISTORY_PATH,
        records,
        on_flushed=lambda ts=now_mono: _mark_oi_history_flushed(ts),
    )


def flush_commodity_oi_history():
    """Persist recent commodity chain snapshots (waits for background writer completion)."""
    if schedule_commodity_oi_history_flush():
        _PARQUET_WRITER.wait_idle()


def _load_commodity_oi_history():
    histories = {}
    if not _COMMODITY_OI_HISTORY_PATH.is_file():
        return histories
    try:
        frame = pd.read_parquet(_COMMODITY_OI_HISTORY_PATH)
        cutoff = time.time() - _COMMODITY_OI_HISTORY_RETENTION_SECONDS
        frame = frame[pd.to_numeric(frame["snapshot_time"], errors="coerce") >= cutoff]
        now_wall, now_mono = time.time(), time.monotonic()
        for (symbol, expiry, timestamp), group in frame.groupby(
            ["symbol", "expiry", "snapshot_time"], sort=True,
        ):
            rows = group[["strike", "type", "oi", "ltp"]].to_dict("records")
            mono_timestamp = now_mono - max(0.0, now_wall - float(timestamp))
            histories.setdefault((symbol, expiry), deque(maxlen=400)).append(
                (mono_timestamp, rows)
            )
    except Exception as error:
        logger.warning("Could not load commodity OI history: %s", error)
    return histories


def _snapshot_commodity_quote_metrics_records():
    now_minute = int(time.time() // 60)
    cutoff = now_minute - _COMMODITY_QUOTE_METRICS_RETENTION_SECONDS // 60
    records = []
    for api in list(_COMMODITY_API_INSTANCES):
        for symbol, history in list(api._quote_metrics_history.items()):
            for minute, sample in list(history):
                if minute < cutoff:
                    continue
                records.append({
                    "minute": minute,
                    "symbol": symbol,
                    "price": sample.get("price"),
                    "oi": sample.get("oi"),
                    "volume": sample.get("volume"),
                })
    return records, time.monotonic()


def _mark_quote_metrics_flushed(flush_mono):
    for api in list(_COMMODITY_API_INSTANCES):
        api._last_quote_metrics_flush = flush_mono


def schedule_commodity_quote_metrics_flush():
    """Enqueue an in-memory quote-metrics snapshot for off-loop Parquet persistence."""
    records, now_mono = _snapshot_commodity_quote_metrics_records()
    if not records:
        return False
    return _PARQUET_WRITER.enqueue(
        "quote_metrics",
        _COMMODITY_QUOTE_METRICS_PATH,
        records,
        dedup_subset=("symbol", "minute"),
        on_flushed=lambda ts=now_mono: _mark_quote_metrics_flushed(ts),
    )


def flush_commodity_quote_metrics():
    """Persist recent minute-level MCX quote metrics (waits for background writer completion)."""
    if schedule_commodity_quote_metrics_flush():
        _PARQUET_WRITER.wait_idle()


def _load_commodity_quote_metrics():
    histories = {}
    if not _COMMODITY_QUOTE_METRICS_PATH.is_file():
        return histories
    try:
        frame = pd.read_parquet(_COMMODITY_QUOTE_METRICS_PATH)
        now_minute = int(time.time() // 60)
        cutoff = now_minute - _COMMODITY_QUOTE_METRICS_RETENTION_SECONDS // 60
        frame["minute"] = pd.to_numeric(frame["minute"], errors="coerce")
        frame = frame[frame["minute"].between(cutoff, now_minute)]
        for (symbol, minute), group in frame.groupby(["symbol", "minute"], sort=True):
            row = group.iloc[-1]
            sample = {}
            for key in ("price", "oi", "volume"):
                value = pd.to_numeric(row.get(key), errors="coerce")
                sample[key] = float(value) if pd.notna(value) else None
            histories.setdefault(symbol, deque(maxlen=480)).append(
                (int(minute), sample)
            )
    except Exception as error:
        logger.warning("Could not load commodity quote metrics: %s", error)
    return histories


def _load_inventory_report_cache(symbol):
    cache_path = _INVENTORY_CACHE_PATHS[symbol]
    try:
        result = json.loads(cache_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return None
    return result if isinstance(result, dict) and result.get("actual") is not None else None


def _save_inventory_report_cache(symbol, result):
    cache_path = _INVENTORY_CACHE_PATHS[symbol]
    temp_path = None
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=cache_path.parent,
            prefix=f".{symbol.lower()}_inventory_", suffix=".tmp", delete=False,
        ) as temp_file:
            json.dump(result, temp_file)
            temp_path = temp_file.name
        os.replace(temp_path, cache_path)
    except OSError as error:
        logger.warning("Could not save crude inventory cache: %s", error)
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass

class CommodityPricesApi:
    _HISTORY_WINDOW_SECONDS = 300
    _HISTORY_MAX_AGE_SECONDS = 1200
    # Quotes are polled ~1s apart — an LTP jump beyond this vs the last
    # accepted quote is a bad tick (decimal error, wrong-contract print,
    # feed glitch), never a real trade. Held quotes are served instead.
    _MCX_MAX_TICK_PCT = 5.0

    @staticmethod
    def supported_symbols():
        try:
            from brokers.smartapi.instruments import get_commodity_underlyings

            symbols = get_commodity_underlyings()
            if symbols:
                return sorted(set(symbols) | set(COMMODITY_SYMBOLS))
        except Exception as error:
            logger.warning("Could not load MCX commodity symbols: %s", error)
        return list(COMMODITY_SYMBOLS)

    async def symbols(self, _request):
        return web.json_response({"symbols": await asyncio.to_thread(self.supported_symbols)})

    def __init__(self, *, market_data=None, active_provider=None):
        self._has_custom_market_data = market_data is not None
        self._market_data = (
            market_data if market_data is not None else self._active_market_data
        )
        self._active_provider = (
            active_provider if active_provider is not None else self._get_active_provider
        )
        self._chain_history = _load_commodity_oi_history()
        self._last_chain_history_flush = time.monotonic()
        _COMMODITY_API_INSTANCES.add(self)
        self._quote_metrics_history = _load_commodity_quote_metrics()
        self._quote_history = {
            symbol: deque(
                (
                    (minute, float(sample["price"]))
                    for minute, sample in history
                    if sample.get("price") and float(sample["price"]) > 0
                ),
                maxlen=480,
            )
            for symbol, history in self._quote_metrics_history.items()
        }
        self._quote_warmup_tasks = set()
        self._quote_warmup_attempted = set()
        self._last_quote_metrics_flush = time.monotonic()
        self._previous_close_oi = {}
        self._previous_close_oi_retry_at = {}
        self._previous_close_oi_jobs = {}
        self._news_cache = {}
        self._inventory_cache = {}
        self._inventory_inflight = {}
        self._inventory_error_cache = {}
        self._inventory_consensus_cache = {}
        # GDELT DOC API allows roughly one request per 5s globally — not
        # per symbol. Without a shared throttle, switching symbols (or a
        # cold cache after restart) bursts requests and every one comes
        # back HTTP 429, leaving the news panel permanently empty.
        self._news_lock = asyncio.Lock()
        self._last_news_fetch = 0.0
        self._last_good_quotes = {}
        self._tick_candidates = {}
        self._commodity_greeks_cache = {}
        self._commodity_greeks_jobs = set()
        self._commodity_greeks_tasks = set()
        self._commodity_expiry_cache = {}
        self._latest_commodity_quotes = {}
        self._quote_inflight = {}
        self._alt_quote_metrics_history = {}
        self._decision_stability = {}
        self._benchmark_cache = None
        self._benchmark_history_cache = {}

    async def _cache_commodity_greeks(self, key, chain):
        """Enrich a chain off the event loop so decision/quote responses stay live."""
        try:
            enriched = await asyncio.to_thread(attach_commodity_greeks, chain)
            self._commodity_greeks_cache[key] = {
                "greeks": enriched.get("greeks") or [],
                "atm_iv": enriched.get("atm_iv"),
                "rows": [
                    {"strike": row.get("strike"), "type": row.get("type"), "iv": row.get("iv")}
                    for row in enriched.get("rows") or []
                    if row.get("iv") is not None
                ],
            }
        except Exception:
            logger.exception("[commodity] background Greeks calculation failed for %s", key)
        finally:
            self._commodity_greeks_jobs.discard(key)

    def _observe_quote(self, symbol, quote):
        """Keep one futures close per epoch minute for short-horizon and oscillation views."""
        try:
            price = float(quote.get("LTP"))
        except (AttributeError, TypeError, ValueError):
            return []
        if not math.isfinite(price) or price <= 0:
            return list(self._quote_history.get(symbol, ()))
        minute = int(time.time() // 60)
        history = self._quote_history.setdefault(symbol, deque(maxlen=480))
        if history and history[-1][0] == minute:
            history[-1] = (minute, price)
        else:
            history.append((minute, price))
        return list(history)

    async def _warmup_quote_history(self, symbol, expiry):
        """Backfill today's 1-minute MCX futures closes when starting mid-session."""
        key = (symbol, expiry)
        try:
            from brokers.smartapi.history import get_commodity_futures_candles

            ist = ZoneInfo("Asia/Kolkata")
            now_dt = datetime.now(ist)
            fromdate = now_dt.replace(hour=9, minute=0, second=0, microsecond=0).strftime(
                "%Y-%m-%d %H:%M"
            )
            todate = now_dt.strftime("%Y-%m-%d %H:%M")
            candles = await asyncio.to_thread(
                get_commodity_futures_candles,
                symbol,
                expiry,
                "ONE_MINUTE",
                fromdate,
                todate,
            )
            if not candles:
                return
            merged = dict(self._quote_history.get(symbol, ()))
            for candle in candles:
                try:
                    dt = datetime.fromisoformat(str(candle["timestamp"]).replace("Z", "+00:00"))
                    close = float(candle["close"])
                except (KeyError, TypeError, ValueError):
                    continue
                if not math.isfinite(close) or close <= 0:
                    continue
                minute = int(dt.timestamp() // 60)
                merged.setdefault(minute, close)
            ordered = sorted(merged.items(), key=lambda item: item[0])[-480:]
            self._quote_history[symbol] = deque(ordered, maxlen=480)
        except Exception as exc:
            logger.debug("[commodity] 1m oscillation warmup skipped for %s: %s", symbol, exc)
        finally:
            self._quote_warmup_tasks.discard(key)

    def _observe_quote_metrics(self, symbol, quote, *, history_key=None, store=None):
        """Return measured five-minute price, OI, and cumulative-volume changes."""
        try:
            price = float(quote.get("LTP"))
        except (AttributeError, TypeError, ValueError):
            return {"available": False}
        if not math.isfinite(price) or price <= 0:
            return {"available": False}

        # Wall-clock minute keys are persisted to Parquet and converted back
        # to recent history after a process restart.
        minute = int(time.time() // 60)
        storage_key = history_key or symbol
        target_store = store if store is not None else self._quote_metrics_history
        history = target_store.setdefault(storage_key, deque(maxlen=480))
        try:
            oi = float(quote.get("OI"))
            if not math.isfinite(oi) or oi < 0:
                oi = None
        except (TypeError, ValueError):
            oi = None
        try:
            volume = float(quote.get("Volume"))
            if not math.isfinite(volume) or volume < 0:
                volume = None
        except (TypeError, ValueError):
            volume = None

        sample = {"price": price, "oi": oi, "volume": volume}
        if history and history[-1][0] == minute:
            history[-1] = (minute, sample)
        else:
            history.append((minute, sample))
        now_mono = time.monotonic()
        if target_store is self._quote_metrics_history and now_mono - self._last_quote_metrics_flush >= _COMMODITY_OI_HISTORY_FLUSH_SECONDS:
            self._last_quote_metrics_flush = now_mono
            schedule_commodity_quote_metrics_flush()
        baseline = next(
            ((at, values) for at, values in reversed(history)
             if at <= minute - 5),
            None,
        )
        if baseline is None or minute - baseline[0] > 7:
            # Count the contiguous minute-run actually observed so the
            # dashboard shows a truthful countdown, not a hardcoded "1m".
            observed = 0
            expected = minute
            for at, _values in reversed(history):
                if at == expected:
                    observed += 1
                    expected -= 1
                elif at < expected:
                    break
            return {"available": False, "window_minutes": observed}

        old = baseline[1]
        result = {
            "available": True,
            "window_minutes": minute - baseline[0],
            "price_change": round(price - old["price"], 2),
            "price_change_pct": round((price / old["price"] - 1) * 100, 2),
            "oi_change": (
                round(oi - old["oi"], 2)
                if oi is not None and old["oi"] is not None else None
            ),
            "volume_change": (
                round(volume - old["volume"], 2)
                if volume is not None and old["volume"] is not None
                    and volume >= old["volume"] else None
            ),
        }
        return result

    _DECISION_STABILITY_POLLS = 3
    _DECISION_STABILITY_SECONDS = 25.0

    def _stabilize_commodity_analysis(self, symbol, expiry, analysis):
        """Require sustained confirmation before flipping verdict/strength across polls."""
        if not isinstance(analysis, dict):
            return analysis
        verdict = str(analysis.get("verdict") or "WAIT").upper()
        strength = str(analysis.get("bias_strength") or "WEAK").upper()
        confidence = int(analysis.get("confidence") or 0)
        key = (str(symbol or "").upper(), str(expiry or ""))
        now = time.monotonic()

        reason = analysis.get("reason")
        momentum_conflict = bool(analysis.get("momentum_conflict"))

        state = self._decision_stability.get(key)
        if state is None or verdict == "WAIT" or state["verdict"] == "WAIT":
            self._decision_stability[key] = {
                "verdict": verdict,
                "strength": strength,
                "confidence": confidence,
                "reason": reason,
                "momentum_conflict": momentum_conflict,
                "pending_pair": None,
                "pending_count": 0,
                "pending_since": now,
            }
            return analysis

        current_pair = (verdict, strength)
        committed_pair = (state["verdict"], state["strength"])
        if current_pair == committed_pair:
            state["confidence"] = confidence
            state["reason"] = reason
            state["momentum_conflict"] = momentum_conflict
            state["pending_pair"] = None
            state["pending_count"] = 0
            return analysis

        if state["pending_pair"] == current_pair:
            state["pending_count"] += 1
        else:
            state["pending_pair"] = current_pair
            state["pending_count"] = 1
            state["pending_since"] = now

        if (
            state["pending_count"] >= self._DECISION_STABILITY_POLLS
            and (now - state["pending_since"]) >= self._DECISION_STABILITY_SECONDS
        ):
            state["verdict"] = verdict
            state["strength"] = strength
            state["confidence"] = confidence
            state["reason"] = reason
            state["momentum_conflict"] = momentum_conflict
            state["pending_pair"] = None
            state["pending_count"] = 0
            return analysis

        held = dict(analysis)
        held["verdict"] = state["verdict"]
        held["bias_strength"] = state["strength"]
        if state.get("reason"):
            held["reason"] = state["reason"]
        held["momentum_conflict"] = bool(state.get("momentum_conflict"))
        if state["verdict"] == "NEUTRAL":
            held["confidence"] = min(confidence, 40)
        elif verdict == "NEUTRAL":
            held["confidence"] = state["confidence"]
        return held

    def _futures_oi_summary(self, symbol, recent_quote=None):
        """Derive session futures OI and % change from quote-metrics history."""
        latest_oi = None
        if isinstance(recent_quote, dict):
            try:
                val = float(recent_quote.get("OI"))
                if math.isfinite(val) and val >= 0:
                    latest_oi = val
            except (TypeError, ValueError):
                latest_oi = None
        history = self._quote_metrics_history.get(symbol) or ()
        oi_points = [
            float(sample["oi"])
            for _, sample in history
            if isinstance(sample, dict) and sample.get("oi") is not None
        ]
        if latest_oi is None and oi_points:
            latest_oi = oi_points[-1]
        if latest_oi is None:
            return None, None, None, False
        baseline_oi = oi_points[0] if oi_points else None
        if baseline_oi is None or baseline_oi <= 0 or len(oi_points) < 2:
            return latest_oi, 0.0, 0.0, False
        oi_chg = latest_oi - baseline_oi
        oi_chg_pct = (oi_chg / baseline_oi) * 100.0
        return latest_oi, round(oi_chg, 2), round(oi_chg_pct, 2), True

    def _observe_chain(self, symbol, expiry, chain):
        now = time.monotonic()
        key = (symbol, expiry)
        history = self._chain_history.setdefault(key, deque(maxlen=400))
        cutoff = now - self._HISTORY_WINDOW_SECONDS
        baseline = next(
            ((timestamp, rows) for timestamp, rows in reversed(history)
             if timestamp <= cutoff),
            None,
        )
        current_rows = [dict(row) for row in (chain.get("rows") or [])]
        history.append((now, current_rows))

        expired_keys = [
            history_key for history_key, snapshots in self._chain_history.items()
            if snapshots and now - snapshots[-1][0] > self._HISTORY_MAX_AGE_SECONDS
        ]
        for history_key in expired_keys:
            self._chain_history.pop(history_key, None)
        cutoff_history = now - _COMMODITY_OI_HISTORY_RETENTION_SECONDS
        for snapshots in self._chain_history.values():
            while snapshots and snapshots[0][0] < cutoff_history:
                snapshots.popleft()
        if now - self._last_chain_history_flush >= _COMMODITY_OI_HISTORY_FLUSH_SECONDS:
            self._last_chain_history_flush = now
            schedule_commodity_oi_history_flush()

        if baseline is None:
            return None, None
        elapsed = now - baseline[0]
        if elapsed > self._HISTORY_MAX_AGE_SECONDS / 2:
            return None, None
        return baseline[1], elapsed

    _OI_VELOCITY_WINDOWS = (5, 15, 30)

    @staticmethod
    def _chain_rows_by_key(rows):
        indexed = {}
        for row in rows or []:
            try:
                strike = float(row.get("strike"))
            except (TypeError, ValueError):
                continue
            side = str(row.get("type") or "").upper()
            if side not in ("CE", "PE"):
                continue

            def _num(key):
                try:
                    value = float(row.get(key))
                except (TypeError, ValueError):
                    return 0.0
                return value if math.isfinite(value) else 0.0

            indexed[(strike, side)] = {
                "oi": _num("oi"),
                "ltp": _num("ltp"),
                "volume": _num("volume"),
            }
        return indexed

    def _oi_velocity(self, symbol, expiry):
        """5/15/30-minute CE/PE OI deltas from the in-memory chain snapshots.

        Same windowed-velocity concept the equity engine computes off its
        parquet OI history (oi_analysis.get_oi_velocity), but sourced from
        _chain_history since MCX chains arrive over REST polling rather
        than the engine's snapshot recorder. Emits the identical payload
        shape ({window, rows:[{strike, ceDOI, peDOI, ...}]}) so the shared
        OI Flow / Velocity card consumes it unchanged.
        """
        blocks = [
            {"window": window, "rows": []}
            for window in self._OI_VELOCITY_WINDOWS
        ]
        history = self._chain_history.get((symbol, expiry))
        if not history or len(history) < 2:
            return blocks

        now = time.monotonic()
        current = self._chain_rows_by_key(history[-1][1])
        current_strikes = sorted({strike for strike, _ in current})

        for block in blocks:
            window = block["window"]
            target_age = window * 60
            baseline_rows, actual_age = select_velocity_baseline(
                ((now - timestamp, rows) for timestamp, rows in history),
                target_age,
            )
            if baseline_rows is None:
                continue

            baseline = self._chain_rows_by_key(baseline_rows)
            baseline_strikes = {strike for strike, _ in baseline}
            scale = target_age / actual_age if actual_age > 0 else 1.0

            for strike in current_strikes:
                if strike not in baseline_strikes:
                    continue
                ce = current.get((strike, "CE"), {})
                pe = current.get((strike, "PE"), {})
                ce_now = ce.get("oi", 0.0)
                pe_now = pe.get("oi", 0.0)
                if ce_now == 0 and pe_now == 0:
                    continue
                ce_doi = (
                    ce_now - baseline.get((strike, "CE"), {}).get("oi", 0.0)
                ) * scale
                pe_doi = (
                    pe_now - baseline.get((strike, "PE"), {}).get("oi", 0.0)
                ) * scale

                signal = classify_oi_velocity_signal(ce_doi, pe_doi)

                block["rows"].append(
                    {
                        "strike": int(strike)
                        if float(strike).is_integer()
                        else strike,
                        "ceNow": ce_now,
                        "ceDOI": round(ce_doi, 2),
                        "ceLTP": round(ce.get("ltp", 0.0), 1),
                        "peNow": pe_now,
                        "peDOI": round(pe_doi, 2),
                        "peLTP": round(pe.get("ltp", 0.0), 1),
                        "signal": signal,
                    }
                )
        return blocks

    def _attach_volume_changes(self, chain, symbol, expiry):
        """Attach a ~5-minute per-contract volume delta as ``volume_change``.

        Equity chains get ceVolChg/peVolChg from the snapshot-history
        serializer; MCX chains poll over REST, so we reuse _chain_history
        the same way _oi_velocity does. Rows keep the field absent until a
        baseline old enough exists, so consumers must treat it as optional.
        """
        history = self._chain_history.get((symbol, expiry))
        if not history or len(history) < 2:
            return
        now = time.monotonic()
        baseline_rows, _ = select_velocity_baseline(
            ((now - timestamp, rows) for timestamp, rows in history),
            300,  # 5 minutes, matching the equity snapshot window
        )
        if baseline_rows is None:
            return
        baseline = self._chain_rows_by_key(baseline_rows)
        current = self._chain_rows_by_key(history[-1][1])
        changes = {}
        for key, cur in current.items():
            old = baseline.get(key)
            if old is None:
                continue
            vol_now = cur.get("volume")
            vol_old = old.get("volume")
            if vol_now is None or vol_old is None:
                continue
            changes[key] = vol_now - vol_old
        for row in chain.get("rows") or []:
            try:
                strike = float(row.get("strike"))
            except (TypeError, ValueError):
                continue
            side = str(row.get("type") or "").upper()
            delta = changes.get((strike, side))
            if delta is not None:
                row["volume_change"] = round(delta, 2)

    def _schedule_previous_close_oi(
        self,
        provider,
        symbol,
        expiry,
        rows,
        provider_name=None,
        chain_lot_size=None,
    ):
        fetch_oi = getattr(provider, "get_commodity_option_previous_close_oi", None)
        if not callable(fetch_oi):
            return "unsupported"

        provider_key = str(provider_name or "").upper()
        today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
        job_key = (provider_key, symbol, expiry, today)
        if job_key in self._previous_close_oi_jobs:
            return "loading"

        self._previous_close_oi = {
            key: value for key, value in self._previous_close_oi.items()
            if key[3] == today
        }
        self._previous_close_oi_retry_at = {
            key: value for key, value in self._previous_close_oi_retry_at.items()
            if key[-1] == today
        }
        previous_oi_in_units = (
            getattr(provider, "commodity_previous_close_oi_unit", None) == "units"
        )
        try:
            default_lot = float(chain_lot_size) if chain_lot_size is not None else None
        except (TypeError, ValueError):
            default_lot = None
        if default_lot is not None and (not math.isfinite(default_lot) or default_lot <= 0):
            default_lot = None

        token_lot_sizes = {}
        for row in rows:
            tok = row.get("token")
            if tok is None:
                continue
            tok_str = str(tok)
            try:
                row_lot = (
                    float(row.get("lot_size"))
                    if row.get("lot_size") is not None
                    else default_lot
                )
            except (TypeError, ValueError):
                row_lot = default_lot
            if row_lot is None or not math.isfinite(row_lot) or row_lot <= 0:
                row_lot = default_lot
            token_lot_sizes[tok_str] = row_lot

        due = []
        now = time.monotonic()
        for token, lot_size in token_lot_sizes.items():
            baseline_key = (symbol, expiry, token, today)
            retry_key = (provider_key, symbol, expiry, token, today)
            if self._previous_close_oi.get(baseline_key) is not None:
                continue
            if self._previous_close_oi_retry_at.get(retry_key, 0) > now:
                continue
            due.append((token, lot_size, baseline_key, retry_key))
        if not due:
            return "ready" if any(
                self._previous_close_oi.get((symbol, expiry, token, today)) is not None
                for token in token_lot_sizes
            ) else "unavailable" if token_lot_sizes else "pending"

        async def load_baselines():
            consecutive_failures = 0
            last_error = None
            try:
                for index, (token, lot_size, baseline_key, retry_key) in enumerate(due):
                    try:
                        value = await asyncio.to_thread(fetch_oi, token)
                        if value is None:
                            raise ValueError("historical OI is unavailable")
                        value = float(value)
                        if not math.isfinite(value) or value < 0:
                            raise ValueError("historical OI is invalid")
                        if previous_oi_in_units and lot_size and lot_size > 1:
                            value = value / lot_size
                        self._previous_close_oi[baseline_key] = value
                        self._previous_close_oi_retry_at.pop(retry_key, None)
                        consecutive_failures = 0
                    except Exception as error:
                        consecutive_failures += 1
                        last_error = error
                        backoff = 1800 if consecutive_failures >= 3 else 300
                        self._previous_close_oi_retry_at[retry_key] = (
                            time.monotonic() + backoff
                        )
                        if consecutive_failures == 1:
                            logger.warning(
                                "Previous-close OI unavailable for MCX %s %s token %s: %s",
                                symbol, expiry, token, error,
                            )
                        if consecutive_failures >= 3:
                            until = time.monotonic() + 1800
                            for _rem_tok, _rem_lot, _rem_base, rem_retry in due[index + 1:]:
                                self._previous_close_oi_retry_at[rem_retry] = until
                            logger.warning(
                                "Skipping remaining %d MCX previous-close OI lookups for %s %s (%s) after 3 failures: %s",
                                len(due) - index - 1, symbol, expiry, provider_key or "unknown", last_error,
                            )
                            break
                    if index < len(due) - 1:
                        await asyncio.sleep(0.35)
            finally:
                self._previous_close_oi_jobs.pop(job_key, None)

        self._previous_close_oi_jobs[job_key] = asyncio.create_task(load_baselines())
        return "loading"

    def _attach_previous_close_oi(self, chain, symbol, expiry):
        today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
        rows = chain.get("rows") or []
        current_count = 0
        matched_count = 0
        for row in rows:
            token = row.pop("token", None)
            try:
                oi = float(row["oi"])
            except (KeyError, TypeError, ValueError):
                continue
            if not math.isfinite(oi) or oi < 0:
                continue
            current_count += 1
            baseline_key = (symbol, expiry, str(token), today)
            previous_oi = self._previous_close_oi.get(baseline_key)
            if previous_oi is None:
                continue
            oi_change = oi - previous_oi
            row["oi_change"] = oi_change
            matched_count += 1
            try:
                ltp = float(row.get("ltp"))
            except (TypeError, ValueError):
                ltp = None
            if ltp is not None and math.isfinite(ltp) and ltp > 0:
                row["capital_flow"] = oi_change * ltp

        chain["flow_baseline"] = "previous_close"
        chain["flow_baseline_status"] = (
            "ready" if matched_count == current_count and matched_count > 0
            else "partial" if matched_count > 0
            else "pending"
        )

    @staticmethod
    def _active_market_data():
        from brokers.market_data_registry import market_data

        return market_data

    @staticmethod
    def _get_active_provider():
        from brokers.market_data_registry import get_active_provider

        return get_active_provider()

    def _guard_against_bad_tick(self, symbol, which, quote):
        """Reject single-poll LTP spikes before they reach the dashboard.

        A bad MCX print (decimal error, wrong-contract tick, feed glitch)
        otherwise flashes through the top-bar price for one poll and
        writes a spike candle into the chart history. Quotes arrive ~1s
        apart, so a >5% jump vs the last accepted quote cannot be a real
        trade on its own — but a genuine gap must not be suppressed
        forever. A rejected level is held for up to 3 consecutive polls
        (~3s); if it persists it is accepted as real, otherwise the last
        good quote keeps being served so the top bar and chart never
        flash or spike on a bad print.
        """
        if not quote:
            return quote
        try:
            ltp = float(quote.get("LTP"))
        except (TypeError, ValueError):
            ltp = None
        key = (
            symbol,
            which,
            str(quote.get("FutSource") or self._active_provider()).upper(),
            str(quote.get("Contract") or ""),
        )
        last = self._last_good_quotes.get(key)
        if ltp is None or not math.isfinite(ltp) or ltp <= 0:
            return last if last is not None else quote
        # Stateless sanity vs previous close — catches absurd prints even
        # when no last-good baseline exists yet (first tick after start).
        try:
            prev_close = float(quote.get("PrevClose"))
        except (TypeError, ValueError):
            prev_close = None
        if (
            prev_close is not None
            and math.isfinite(prev_close)
            and prev_close > 0
            and (ltp > prev_close * 10 or ltp < prev_close / 10)
        ):
            return last if last is not None else quote
        if last is not None:
            try:
                last_ltp = float(last.get("LTP"))
            except (TypeError, ValueError):
                last_ltp = None
            if (
                last_ltp is not None
                and math.isfinite(last_ltp)
                and last_ltp > 0
                and abs(ltp - last_ltp) / last_ltp * 100.0
                > self._MCX_MAX_TICK_PCT
            ):
                candidate = self._tick_candidates.get(key)
                count = (candidate or {}).get("count", 0) + 1
                if count >= 3:
                    # The new level held for ~3 polls — a real gap, not
                    # a stray print. Accept it and re-baseline.
                    self._tick_candidates.pop(key, None)
                    self._last_good_quotes[key] = quote
                    return quote
                self._tick_candidates[key] = {"quote": quote, "count": count}
                return last
        self._tick_candidates.pop(key, None)
        self._last_good_quotes[key] = quote
        return quote

    @staticmethod
    def _commodity_session_meta(now=None):
        close_time = commodity_market_close_time(now)
        return {
            "marketSession": commodity_market_session_status(now),
            "sessionHours": {
                "open": COMMODITY_MARKET_OPEN_TIME.strftime("%H:%M"),
                "close": close_time.strftime("%H:%M"),
                "season": commodity_market_season(now),
                "timezone": "Asia/Kolkata",
            },
        }

    async def quote(self, request):
        symbol = request.query.get("symbol", "CRUDEOIL").strip().upper()
        if symbol not in self.supported_symbols():
            return web.json_response(
                {"error": "Unsupported commodity symbol."}, status=400
            )
        which = request.query.get("which", "NEAR").strip().upper()
        if which not in {"NEAR", "NEXT", "FAR"}:
            return web.json_response(
                {"error": "Futures slot must be NEAR, NEXT, or FAR."}, status=400
            )

        provider = self._market_data()
        get_quote = getattr(provider, "get_commodity_futures_quote", None)
        provider_name = self._active_provider()
        if not callable(get_quote):
            return web.json_response(
                {
                    "error": (
                        "The active market-data provider has no MCX futures "
                        "quote adapter configured."
                    ),
                    "provider": provider_name,
                },
                status=501,
            )

        inflight_key = (provider_name, symbol, which)
        entry = self._quote_inflight.get(inflight_key)
        if entry is None:
            future = asyncio.get_running_loop().create_future()
            entry = [future, 0]
            self._quote_inflight[inflight_key] = entry
            try:
                if which == "NEAR":
                    raw_quote = await asyncio.to_thread(get_quote, symbol)
                else:
                    raw_quote = await asyncio.to_thread(get_quote, symbol, which=which)
                guarded = self._guard_against_bad_tick(symbol, which, raw_quote)
                if guarded:
                    if which == "NEAR":
                        self._observe_quote(symbol, guarded)
                    self._latest_commodity_quotes[(symbol, which)] = (
                        time.monotonic(),
                        dict(guarded),
                    )
                    metrics_key = symbol if which == "NEAR" else f"{symbol}:{which}"
                    metrics_store = (
                        self._quote_metrics_history
                        if which == "NEAR"
                        else self._alt_quote_metrics_history
                    )
                    quote = {
                        **guarded,
                        "FiveMinute": self._observe_quote_metrics(
                            symbol,
                            guarded,
                            history_key=metrics_key,
                            store=metrics_store,
                        ),
                    }
                    if which == "NEAR":
                        try:
                            from server.paper_portfolio import publish_commodity_prices
                            await publish_commodity_prices(symbol, future_quote=guarded)
                        except Exception:
                            pass
                else:
                    quote = None
                if not future.done():
                    future.set_result(quote)
            except BaseException as exc:
                if not future.done():
                    if entry[1] > 0:
                        future.set_exception(exc)
                    else:
                        future.set_result(None)
                raise
            finally:
                if self._quote_inflight.get(inflight_key) is entry:
                    self._quote_inflight.pop(inflight_key, None)
        else:
            entry[1] += 1
            quote = await asyncio.shield(entry[0])
        session_meta = self._commodity_session_meta()
        if not quote:
            return web.json_response(
                {
                    "error": f"No live MCX quote available for {symbol}.",
                    "provider": provider_name,
                    "symbol": symbol,
                    **session_meta,
                },
                status=404,
            )
        return web.json_response(
            {
                "provider": provider_name,
                "symbol": symbol,
                "quote": dict(quote),
                **session_meta,
            }
        )

    @staticmethod
    def _resolve_commodity_futures_expiries(provider, symbol):
        custom = getattr(provider, "get_commodity_futures_expiries", None)
        if callable(custom):
            rows = custom(symbol) or []
            return [
                dict(item)
                for item in rows
                if isinstance(item, dict) and item.get("expiry")
            ]
        from brokers.smartapi.instruments import get_commodity_futures_contract

        contracts = []
        seen = set()
        for which in ("NEAR", "NEXT", "FAR"):
            row = get_commodity_futures_contract(symbol, which=which)
            if not isinstance(row, dict):
                continue
            raw_expiry = str(row.get("expiry") or "").strip().upper()
            if not raw_expiry:
                continue
            try:
                formatted = datetime.strptime(raw_expiry, "%d%b%Y").strftime("%d-%b-%Y")
            except ValueError:
                formatted = raw_expiry
            if raw_expiry in seen:
                continue
            seen.add(raw_expiry)
            contracts.append(
                {
                    "which": which,
                    "expiry": formatted,
                    "contract": str(row.get("symbol") or "").strip(),
                }
            )
        return contracts

    async def futures_expiries(self, request):
        symbol = request.query.get("symbol", "CRUDEOIL").strip().upper()
        if symbol not in self.supported_symbols():
            return web.json_response(
                {"error": "Unsupported commodity symbol."}, status=400
            )

        provider = self._market_data()
        provider_name = self._active_provider()

        contracts = await asyncio.to_thread(
            self._resolve_commodity_futures_expiries, provider, symbol
        )
        if not contracts:
            return web.json_response(
                {
                    "error": f"No live MCX futures expiries found for {symbol}.",
                    "provider": provider_name,
                    "symbol": symbol,
                },
                status=404,
            )
        return web.json_response(
            {
                "provider": provider_name,
                "symbol": symbol,
                "contracts": contracts,
            }
        )

    async def option_chain(self, request):
        symbol = request.query.get("symbol", "CRUDEOIL").strip().upper()
        if symbol not in self.supported_symbols():
            return web.json_response(
                {"error": "Unsupported commodity symbol."}, status=400
            )

        provider = self._market_data()
        get_expiries = getattr(provider, "get_commodity_option_expiries", None)
        get_chain = getattr(provider, "get_commodity_option_chain", None)
        provider_name = self._active_provider()
        if not callable(get_expiries) or not callable(get_chain):
            return web.json_response(
                {
                    "error": (
                        "The active market-data provider has no MCX option-chain "
                        "adapter configured."
                    ),
                    "provider": provider_name,
                },
                status=501,
            )

        now = time.monotonic()
        expiry_cache_key = (provider_name, symbol)
        expiry_cache = self._commodity_expiry_cache.get(expiry_cache_key)
        if expiry_cache and now - expiry_cache[0] < 300:
            expiries = expiry_cache[1]
        else:
            expiries = await asyncio.to_thread(get_expiries, symbol)
            self._commodity_expiry_cache[expiry_cache_key] = (time.monotonic(), expiries)
        if not expiries:
            return web.json_response(
                {
                    "error": f"No MCX option expiries found for {symbol}.",
                    "provider": provider_name,
                    "symbol": symbol,
                    **self._commodity_session_meta(),
                },
                status=404,
            )
        expiry = request.query.get("expiry", "").strip().upper() or expiries[0]
        if expiry not in expiries:
            return web.json_response(
                {"error": "Expiry is not available for this commodity."},
                status=400,
            )

        recent_quote = self._latest_commodity_quotes.get((symbol, "NEAR"))
        quote_is_fresh = recent_quote and time.monotonic() - recent_quote[0] <= 3
        try:
            supports_quote = "future_quote" in inspect.signature(get_chain).parameters
        except (TypeError, ValueError):
            supports_quote = False
        if quote_is_fresh and supports_quote:
            chain = await asyncio.to_thread(
                get_chain,
                symbol,
                expiry,
                strikes_around_atm=10,
                future_quote=recent_quote[1],
            )
        else:
            chain = await asyncio.to_thread(
                get_chain, symbol, expiry, strikes_around_atm=10
            )
        if not chain:
            return web.json_response(
                {
                    "error": f"No option-chain data available for {symbol}.",
                    "provider": provider_name,
                    "symbol": symbol,
                    "expiry": expiry,
                    **self._commodity_session_meta(),
                },
                status=404,
            )
        chain = {
            **chain,
            "rows": [dict(row) for row in (chain.get("rows") or [])],
        }
        chain["expiry"] = expiry
        chain["symbol"] = symbol
        try:
            from server.paper_portfolio import publish_commodity_prices
            await publish_commodity_prices(symbol, chain=chain)
        except Exception:
            pass
        spot_val = chain.get("spot")
        try:
            if spot_val is not None and math.isfinite(float(spot_val)) and float(spot_val) > 0:
                self._observe_quote(symbol, {"LTP": float(spot_val)})
        except (TypeError, ValueError):
            pass
        price_closes = [
            (float(minute), float(price))
            for minute, price in self._quote_history.get(symbol, ())
        ]
        if (
            not self._has_custom_market_data
            and len(price_closes) < 60
            and (symbol, expiry) not in self._quote_warmup_attempted
            and (symbol, expiry) not in self._quote_warmup_tasks
        ):
            self._quote_warmup_attempted.add((symbol, expiry))
            self._quote_warmup_tasks.add((symbol, expiry))
            warmup_task = asyncio.create_task(self._warmup_quote_history(symbol, expiry))
            self._commodity_greeks_tasks.add(warmup_task)
            warmup_task.add_done_callback(self._commodity_greeks_tasks.discard)
        previous_rows, elapsed = self._observe_chain(symbol, expiry, chain)
        baseline_status = self._schedule_previous_close_oi(
            provider,
            symbol,
            expiry,
            chain.get("rows") or [],
            provider_name=provider_name,
            chain_lot_size=chain.get("lot_size"),
        )
        self._attach_previous_close_oi(chain, symbol, expiry)
        # The decision only needs the normalized chain and futures fields.
        # Greeks require repeated IV inversion across every visible leg, so
        # let the first decision render while that optional enrichment runs.
        greeks_key = (symbol, expiry)
        cached_greeks = self._commodity_greeks_cache.get(greeks_key)
        if cached_greeks is not None:
            chain["greeks"] = cached_greeks["greeks"]
            chain["atm_iv"] = cached_greeks["atm_iv"]
            iv_by_leg = {
                (row["strike"], row["type"]): row["iv"]
                for row in cached_greeks["rows"]
            }
            for row in chain["rows"]:
                iv = iv_by_leg.get((row.get("strike"), row.get("type")))
                if iv is not None:
                    row["iv"] = iv
        else:
            chain["greeks"] = []
            chain["atm_iv"] = None
            if greeks_key not in self._commodity_greeks_jobs:
                self._commodity_greeks_jobs.add(greeks_key)
                task = asyncio.create_task(
                    self._cache_commodity_greeks(
                        greeks_key,
                        {**chain, "rows": [dict(row) for row in chain["rows"]]},
                    )
                )
                self._commodity_greeks_tasks.add(task)
                task.add_done_callback(self._commodity_greeks_tasks.discard)
        chain["oi_velocity"] = self._oi_velocity(symbol, expiry)
        self._attach_volume_changes(chain, symbol, expiry)
        if chain["flow_baseline_status"] == "pending":
            chain["flow_baseline_status"] = baseline_status
        recent_fut_quote = recent_quote[1] if (quote_is_fresh and isinstance(recent_quote, tuple)) else None
        fut_oi, fut_oi_chg, fut_oi_chg_pct, has_fut_oi = self._futures_oi_summary(
            symbol, recent_quote=recent_fut_quote
        )
        analysis = analyze_commodity_option_chain(
            chain,
            previous_rows=previous_rows,
            elapsed_seconds=elapsed,
            price_closes=price_closes,
            short_horizon_snapshots=list(self._chain_history.get((symbol, expiry), ())),
            short_horizon_now=time.monotonic(),
            fut_oi_chg_pct=fut_oi_chg_pct,
            has_fut_oi=has_fut_oi,
        )
        analysis = self._stabilize_commodity_analysis(symbol, expiry, analysis)
        iv_term_meta = {
            exp_key: {
                "dte": _expiry_dte(exp_key),
                "atmIV": cached_val.get("atm_iv"),
            }
            for (sym_key, exp_key), cached_val in self._commodity_greeks_cache.items()
            if sym_key == symbol
            and exp_key != expiry
            and exp_key in expiries
            and isinstance(cached_val, dict)
            and cached_val.get("atm_iv") is not None
        }
        chain_analytics = build_commodity_chain_analytics(
            chain,
            fut_oi=fut_oi,
            fut_oi_chg=fut_oi_chg,
            fut_oi_chg_pct=fut_oi_chg_pct,
            has_fut_oi=has_fut_oi,
            bias=analysis.get("verdict") or "NEUTRAL",
            bias_strength=analysis.get("bias_strength") or "WEAK",
            analysis=analysis,
            iv_term_meta=iv_term_meta,
        )
        chain.update(chain_analytics)
        if chain_analytics.get("active_signals"):
            analysis = {
                **analysis,
                "active_signals": chain_analytics["active_signals"],
            }
        return web.json_response(
            {
                "provider": provider_name,
                "symbol": symbol,
                "expiry": expiry,
                "expiries": expiries,
                "chain": chain,
                "analysis": analysis,
                **self._commodity_session_meta(),
            }
        )

    async def news(self, request):
        symbol = re.sub(r"\s+", " ", request.query.get("symbol", "CRUDEOIL")).strip().upper()
        query = build_news_query(symbol)
        if not query:
            return web.json_response(
                {"error": "Unsupported symbol."}, status=400
            )

        now = time.monotonic()
        cached = self._news_cache.get(symbol)
        if cached and now - cached[0] < 300:
            return web.json_response(cached[1])

        params = {
            "query": query,
            "mode": "artlist",
            "format": "json",
            "timespan": "1d",
            "sort": "datedesc",
            "maxrecords": "8",
        }
        timeout = aiohttp.ClientTimeout(total=10)
        try:
            async with self._news_lock:
                # Space ALL GDELT calls ≥6s apart — the limit is per-IP,
                # not per-symbol, so concurrent symbol fetches must queue.
                wait = 6.0 - (time.monotonic() - self._last_news_fetch)
                if wait > 0:
                    await asyncio.sleep(wait)
                self._last_news_fetch = time.monotonic()
                async with aiohttp.ClientSession(timeout=timeout) as session:
                    async with session.get(GDELT_DOC_API, params=params) as response:
                        if response.status != 200:
                            raise RuntimeError(
                                f"GDELT HTTP {response.status}"
                            )
                        payload = await response.json(content_type=None)
            items = self._normalize_news(payload)
            source_name = "GDELT"
        except Exception as gdelt_error:
            # GDELT aggressively rate-limits (HTTP 429 after ~12s, often
            # past the timeout) — fall back to Google News RSS so the
            # panel still fills instead of sitting empty.
            try:
                items, source_name = await self._fetch_google_news(symbol, query)
            except Exception as fallback_error:
                if cached:
                    stale = {**cached[1], "stale": True}
                    return web.json_response(stale)
                return web.json_response(
                    {
                        "symbol": symbol,
                        "source": "GDELT",
                        "items": [],
                        "error": (
                            "Market news is temporarily unavailable: "
                            f"{gdelt_error!r} / {fallback_error!r}"
                        ),
                    },
                    status=502,
                )
        result = {
            "symbol": symbol,
            "source": source_name,
            "updated_at": time.time(),
            "items": items,
        }
        self._news_cache[symbol] = (time.monotonic(), result)
        return web.json_response(result)

    async def benchmarks(self, request):
        """International crude benchmarks (WTI, Brent) for the top bar."""
        now = time.monotonic()
        cached = self._benchmark_cache
        if cached and now - cached[0] < BENCHMARK_CACHE_SECONDS:
            return web.json_response(cached[1])
        payload = await self._fetch_benchmarks()
        if payload is None:
            if cached:
                return web.json_response({**cached[1], "stale": True})
            return web.json_response(
                {"error": "Crude benchmark quotes are unavailable right now."},
                status=502,
            )
        self._benchmark_cache = (time.monotonic(), payload)
        return web.json_response(payload)

    async def _fetch_benchmarks(self):
        timeout = aiohttp.ClientTimeout(total=8)
        headers = {"User-Agent": "Mozilla/5.0 (mTerminals)"}
        oilpriceapi_key = os.getenv("OILPRICEAPI_API_KEY", "").strip()
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            # Prefer TradingView's free real-time chart feed (TVC:USOIL / TVC:UKOIL),
            # then TradingView CFD scanner, then Yahoo (~10m), then OilPriceAPI (~15m).
            by_name = dict(await self._fetch_tradingview_chart_benchmarks(session))
            if any(not by_name.get(name) for name in BENCHMARK_TICKERS):
                for name, quote in await self._fetch_tradingview_cfd_benchmarks(session):
                    if quote and not by_name.get(name):
                        by_name[name] = quote
            missing = [name for name in BENCHMARK_TICKERS if not by_name.get(name)]
            if missing:
                yahoo_results = await asyncio.gather(*[
                    self._fetch_yahoo_benchmark(session, name, BENCHMARK_TICKERS[name])
                    for name in missing
                ])
                for name, quote in yahoo_results:
                    if quote:
                        by_name[name] = quote
            still_missing = [name for name in BENCHMARK_TICKERS if not by_name.get(name)]
            if still_missing and oilpriceapi_key:
                oilprice_results = await self._fetch_oilpriceapi_benchmarks(session, oilpriceapi_key)
                for name, quote in oilprice_results:
                    if quote and not by_name.get(name):
                        by_name[name] = quote
        quotes = {name: by_name[name] for name in BENCHMARK_TICKERS if by_name.get(name)}
        if not quotes:
            return None
        return {"benchmarks": quotes, "updated_at": time.time()}

    @staticmethod
    def _build_tv_quote(price_raw, pct_raw, abs_raw, *, as_of, source, feed):
        try:
            price = float(price_raw)
            if not math.isfinite(price) or price <= 0:
                return None
        except (TypeError, ValueError):
            return None
        try:
            pct = float(pct_raw) if pct_raw is not None else None
            change_pct = round(pct, 2) if pct is not None and math.isfinite(pct) else None
        except (TypeError, ValueError):
            change_pct = None
        try:
            abs_chg = float(abs_raw) if abs_raw is not None else None
            decimals = 4 if price < 5 else 3 if price < 20 else 2
            change = round(abs_chg, decimals) if abs_chg is not None and math.isfinite(abs_chg) else None
        except (TypeError, ValueError):
            change = None
        return {
            "price": price,
            "change": change,
            "change_pct": change_pct,
            "as_of": as_of,
            "source": source,
            "feed": feed,
        }

    @classmethod
    async def _fetch_tradingview_chart_benchmarks(cls, session):
        """Fetch live chart quotes (TVC:USOIL, TVC:UKOIL) over TradingView's public WS."""
        def frame(method, params):
            body = json.dumps({"m": method, "p": params})
            return f"~m~{len(body)}~m~{body}"

        name_by_ticker = {ticker: name for name, ticker in BENCHMARK_CHART_TICKERS.items()}
        tickers = list(BENCHMARK_CHART_TICKERS.values())
        collected = {}
        try:
            async with session.ws_connect(
                TRADINGVIEW_CHART_WS_URL,
                headers={"Origin": "https://www.tradingview.com"},
            ) as ws:
                await ws.send_str(frame("set_auth_token", ["unauthorized_user_token"]))
                await ws.send_str(frame("quote_create_session", ["qs_mterminals"]))
                await ws.send_str(
                    frame("quote_set_fields", ["qs_mterminals", "lp", "ch", "chp", "lp_time", "update_mode"])
                )
                await ws.send_str(frame("quote_add_symbols", ["qs_mterminals", *tickers]))
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline and not all(
                    collected.get(ticker, {}).get("lp") is not None for ticker in tickers
                ):
                    msg = await ws.receive(timeout=max(0.1, deadline - time.monotonic()))
                    if msg.type != aiohttp.WSMsgType.TEXT:
                        break
                    for chunk in re.split(r"~m~\d+~m~", msg.data):
                        if not chunk or chunk.startswith("~h~"):
                            continue
                        try:
                            payload = json.loads(chunk)
                        except ValueError:
                            continue
                        if payload.get("m") != "qsd":
                            continue
                        params = payload.get("p") or []
                        entry = params[1] if len(params) > 1 and isinstance(params[1], dict) else {}
                        symbol = str(entry.get("n") or "").upper()
                        values = entry.get("v")
                        if symbol in name_by_ticker and isinstance(values, dict):
                            collected.setdefault(symbol, {}).update(values)
        except Exception as error:
            logger.warning("TradingView chart WebSocket benchmark request failed: %s", error)
            return [(name, None) for name in BENCHMARK_CHART_TICKERS]

        results = []
        now_iso = datetime.now(ZoneInfo("UTC")).isoformat()
        for name, ticker in BENCHMARK_CHART_TICKERS.items():
            values = collected.get(ticker) or {}
            lp_time = values.get("lp_time")
            try:
                as_of = (
                    datetime.fromtimestamp(float(lp_time), tz=ZoneInfo("UTC")).isoformat()
                    if lp_time is not None else now_iso
                )
            except (TypeError, ValueError, OSError):
                as_of = now_iso
            quote = cls._build_tv_quote(
                values.get("lp"),
                values.get("chp"),
                values.get("ch"),
                as_of=as_of,
                source=ticker,
                feed="TradingView Chart",
            )
            results.append((name, quote))
        return results

    @classmethod
    async def _fetch_tradingview_cfd_benchmarks(cls, session):
        """Fetch near-real-time CFD benchmark quotes (no exchange delay)."""
        name_by_ticker = {ticker: name for name, ticker in BENCHMARK_CFD_TICKERS.items()}
        payload_body = {
            "symbols": {"tickers": list(BENCHMARK_CFD_TICKERS.values())},
            "columns": ["name", "close", "change", "change_abs", "update_mode"],
        }
        try:
            async with session.post(TRADINGVIEW_CFD_SCAN_API, json=payload_body) as response:
                if response.status != 200:
                    logger.warning("TradingView CFD benchmark request returned HTTP %s", response.status)
                    return [(name, None) for name in BENCHMARK_CFD_TICKERS]
                payload = await response.json(content_type=None)
        except Exception as error:
            logger.warning("TradingView CFD benchmark request failed: %s", error)
            return [(name, None) for name in BENCHMARK_CFD_TICKERS]

        by_name = {}
        observed_at = datetime.now(ZoneInfo("UTC")).isoformat()
        for row in (payload.get("data") or []):
            if not isinstance(row, dict):
                continue
            name = name_by_ticker.get(str(row.get("s") or "").upper())
            values = row.get("d")
            if not name or not isinstance(values, list) or len(values) < 4:
                continue
            update_mode = str(values[4]).strip() if len(values) > 4 and values[4] else "streaming"
            quote = cls._build_tv_quote(
                values[1],
                values[2],
                values[3],
                as_of=observed_at,
                source=update_mode,
                feed="TradingView CFD",
            )
            if quote:
                by_name[name] = quote
        return [(name, by_name.get(name)) for name in BENCHMARK_CFD_TICKERS]

    @staticmethod
    async def _fetch_oilpriceapi_benchmarks(session, api_key):
        """Fetch latest international crude reference prices (not MCX ticks)."""
        try:
            async with session.get(
                "https://api.oilpriceapi.com/v1/prices/latest",
                params={"by_code": ",".join(BENCHMARK_OILPRICEAPI_CODES.values())},
                headers={"Authorization": f"Token {api_key}"},
            ) as response:
                if response.status != 200:
                    logger.warning("OilPriceAPI benchmark request returned HTTP %s", response.status)
                    return [(name, None) for name in BENCHMARK_OILPRICEAPI_CODES]
                payload = await response.json(content_type=None)
        except Exception as error:
            logger.warning("OilPriceAPI benchmark request failed: %s", error)
            return [(name, None) for name in BENCHMARK_OILPRICEAPI_CODES]

        data = payload.get("data") or {}
        records = data.get("prices") if isinstance(data, dict) else None
        if not isinstance(records, list):
            records = [data] if isinstance(data, dict) else []
        by_code = {str(row.get("code") or "").upper(): row for row in records if isinstance(row, dict)}
        results = []
        for name, code in BENCHMARK_OILPRICEAPI_CODES.items():
            row = by_code.get(code)
            try:
                price = float(row.get("price")) if row else None
                if price is None or not math.isfinite(price) or price <= 0:
                    raise ValueError("invalid price")
            except (TypeError, ValueError):
                results.append((name, None))
                continue
            results.append((name, {
                "price": price,
                "change": None,
                "change_pct": None,
                "as_of": row.get("observed_at") or row.get("created_at"),
                "source": row.get("source"),
                "feed": "OilPriceAPI",
            }))
        return results

    @staticmethod
    async def _fetch_yahoo_benchmark(session, name, ticker):
        try:
            async with session.get(
                f"{YAHOO_CHART_API}/{ticker}",
                params={"interval": "1d", "range": "5d"},
            ) as response:
                if response.status != 200:
                    return name, None
                payload = await response.json(content_type=None)
        except Exception:
            return name, None
        try:
            result = (payload.get("chart") or {}).get("result") or []
            if not result:
                return name, None
            meta = result[0].get("meta") or {}
            price = meta.get("regularMarketPrice")
            if price is None:
                closes = (
                    ((result[0].get("indicators") or {}).get("quote") or [{}])[0]
                    .get("close") or []
                )
                price = next((v for v in reversed(closes) if v is not None), None)
            price = float(price)
            if not math.isfinite(price) or price <= 0:
                return name, None
            previous = meta.get("chartPreviousClose") or meta.get("previousClose")
            previous = float(previous) if previous is not None else None
            change = round(price - previous, 4 if price < 5 else 3 if price < 20 else 2) if previous else None
            change_pct = (
                round(change / previous * 100, 2)
                if change is not None and previous else None
            )
            as_of = meta.get("regularMarketTime")
            return name, {
                "price": price,
                "change": change,
                "change_pct": change_pct,
                "as_of": (
                    datetime.fromtimestamp(as_of, tz=ZoneInfo("UTC")).isoformat()
                    if as_of else None
                ),
            }
        except Exception:
            return name, None

    async def benchmark_history(self, symbol: str, range_key: str = "1d") -> list[dict]:
        """Return OHLCV bars for commodity benchmarks using live TradingView bars first."""
        sym = (symbol or "").strip().upper()
        if sym not in BENCHMARK_CHART_TICKERS:
            return []
        spec = BENCHMARK_HISTORY_RANGES.get(range_key, BENCHMARK_HISTORY_RANGES["1d"])
        key = (sym, range_key)
        now = time.monotonic()
        cached = self._benchmark_history_cache.get(key)
        if cached and now - cached[0] < 15:
            return cached[1]
        tv_res, count, yahoo_interval, yahoo_range = spec
        timeout = aiohttp.ClientTimeout(total=8)
        headers = {"User-Agent": "Mozilla/5.0 (mTerminals)"}
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            bars = await self._fetch_tradingview_chart_history(
                session, BENCHMARK_CHART_TICKERS[sym], tv_res, count,
            )
            if not bars and sym in BENCHMARK_TICKERS:
                bars = await self._fetch_yahoo_benchmark_history(
                    session, BENCHMARK_TICKERS[sym], yahoo_interval, yahoo_range,
                )
                resample_ms = {"3m": 3 * 60 * 1000, "2h": 2 * 3600 * 1000, "4h": 4 * 3600 * 1000}.get(range_key)
                if bars and resample_ms:
                    from server.market_history_api import resample_ohlcv_bars

                    bars = resample_ohlcv_bars(bars, resample_ms)
        if bars:
            self._benchmark_history_cache[key] = (now, bars)
        return bars

    @staticmethod
    async def _fetch_tradingview_chart_history(session, tv_ticker: str, resolution: str, count: int) -> list[dict]:
        def frame(method, params):
            body = json.dumps({"m": method, "p": params})
            return f"~m~{len(body)}~m~{body}"

        bars = []
        try:
            async with session.ws_connect(
                TRADINGVIEW_CHART_WS_URL,
                headers={"Origin": "https://www.tradingview.com"},
            ) as ws:
                await ws.send_str(frame("set_auth_token", ["unauthorized_user_token"]))
                await ws.send_str(frame("chart_create_session", ["cs_hist", ""]))
                await ws.send_str(frame("resolve_symbol", ["cs_hist", "sym_1", "=" + json.dumps({"symbol": tv_ticker})]))
                await ws.send_str(frame("create_series", ["cs_hist", "s1", "s1", "sym_1", resolution, count, ""]))
                deadline = time.monotonic() + 4.0
                while time.monotonic() < deadline:
                    msg = await ws.receive(timeout=max(0.1, deadline - time.monotonic()))
                    if msg.type != aiohttp.WSMsgType.TEXT:
                        break
                    for chunk in re.split(r"~m~\d+~m~", msg.data):
                        if not chunk or chunk.startswith("~h~"):
                            continue
                        try:
                            payload = json.loads(chunk)
                        except ValueError:
                            continue
                        if payload.get("m") == "symbol_error":
                            return []
                        if payload.get("m") != "timescale_update":
                            continue
                        params = payload.get("p") or []
                        series = (params[1] if len(params) > 1 and isinstance(params[1], dict) else {}).get("s1", {})
                        for row in series.get("s") or []:
                            vals = row.get("v") if isinstance(row, dict) else None
                            if not isinstance(vals, list) or len(vals) < 5:
                                continue
                            try:
                                ts_ms = int(float(vals[0]) * 1000)
                                o, h, l, c = (float(vals[1]), float(vals[2]), float(vals[3]), float(vals[4]))
                                v = float(vals[5]) if len(vals) > 5 and vals[5] is not None else None
                            except (TypeError, ValueError):
                                continue
                            if all(math.isfinite(x) for x in (o, h, l, c)) and ts_ms > 0:
                                bars.append({
                                    "t": ts_ms, "o": o, "h": h, "l": l, "c": c,
                                    "v": v if (v is not None and math.isfinite(v)) else None,
                                })
                        if bars:
                            return sorted(bars, key=lambda item: item["t"])
        except Exception as error:
            logger.warning("TradingView chart history request failed for %s: %s", tv_ticker, error)
        return sorted(bars, key=lambda item: item["t"])

    @staticmethod
    async def _fetch_yahoo_benchmark_history(session, ticker: str, interval: str, yahoo_range: str) -> list[dict]:
        try:
            async with session.get(
                f"{YAHOO_CHART_API}/{ticker}",
                params={"interval": interval, "range": yahoo_range},
            ) as response:
                if response.status != 200:
                    return []
                payload = await response.json(content_type=None)
        except Exception:
            return []
        result = ((payload.get("chart") or {}).get("result") or [None])[0] or {}
        timestamps = result.get("timestamp") or []
        quote = ((result.get("indicators") or {}).get("quote") or [{}])[0]
        opens, highs = quote.get("open") or [], quote.get("high") or []
        lows, closes = quote.get("low") or [], quote.get("close") or []
        volumes = quote.get("volume") or []
        bars = []
        for idx, ts in enumerate(timestamps):
            if ts is None or idx >= len(opens) or idx >= len(highs) or idx >= len(lows) or idx >= len(closes):
                continue
            vals = (opens[idx], highs[idx], lows[idx], closes[idx])
            if any(v is None for v in vals):
                continue
            try:
                o, h, l, c = (float(v) for v in vals)
                vol = float(volumes[idx]) if idx < len(volumes) and volumes[idx] is not None else None
            except (TypeError, ValueError):
                continue
            if all(math.isfinite(x) for x in (o, h, l, c)):
                bars.append({
                    "t": int(ts) * 1000, "o": o, "h": h, "l": l, "c": c,
                    "v": vol if (vol is not None and math.isfinite(vol)) else None,
                })
        return sorted(bars, key=lambda item: item["t"])

    async def inventory(self, request):
        """Return latest EIA inventory change for crude oil or natural gas.

        Crude actual/previous values are in thousand barrels; natural gas
        actual/previous values are in Bcf. Crude forecast is optional.
        """
        symbol = request.query.get("symbol", "CRUDEOIL").strip().upper()
        if symbol not in _INVENTORY_CACHE_PATHS:
            return web.json_response({"error": "Inventory outlook is available for CRUDEOIL and NATURALGAS."}, status=400)
        now = time.monotonic()
        if symbol not in self._inventory_cache:
            cached_report = await asyncio.to_thread(_load_inventory_report_cache, symbol)
            if cached_report:
                updated_at = float(cached_report.get("updated_at") or 0.0)
                age = max(0.0, time.time() - updated_at) if updated_at > 0 else 1800.0
                self._inventory_cache[symbol] = (now - age, cached_report)
        # Missing-key and failed responses must not be cached long-term: a newly added
        # key should take effect on the next refresh without waiting 30 min.
        cached = self._inventory_cache.get(symbol)
        if (cached and cached[1].get("actual") is not None
                and now - cached[0] < 1800
                and (
                    symbol != "CRUDEOIL"
                    or "release_date" in cached[1]
                    or not os.getenv("EIA_API_KEY", "").strip()
                )):
            return web.json_response(cached[1])

        api_key = os.getenv("EIA_API_KEY", "").strip()
        if not api_key:
            return web.json_response({
                "symbol": symbol,
                "actual": None,
                "expected": None,
                "previous": None,
                "outlook": "Inventory report unavailable",
                "availability_note": (
                    "EIA key missing — configure EIA_API_KEY and restart."
                ),
            })

        err_entry = self._inventory_error_cache.get(symbol)
        if err_entry and err_entry[1] == api_key and now - err_entry[0] < 60:
            if cached and cached[1].get("actual") is not None:
                return web.json_response({**cached[1], "stale": True})
            return web.json_response(err_entry[2], status=200)

        inflight = self._inventory_inflight.get(symbol)
        if inflight is None:
            inflight = asyncio.create_task(self._fetch_inventory_report(symbol, api_key))
            self._inventory_inflight[symbol] = inflight
        try:
            payload = await inflight
        finally:
            if self._inventory_inflight.get(symbol) is inflight and inflight.done():
                self._inventory_inflight.pop(symbol, None)
        return web.json_response(payload, status=200)

    async def _fetch_inventory_report(self, symbol: str, api_key: str) -> dict:
        params = {
            "api_key": api_key,
            "frequency": "weekly",
            "data[0]": "value",
            "sort[0][column]": "period",
            "sort[0][direction]": "desc",
            "length": "3",
        }
        if symbol == "NATURALGAS":
            params["facets[series][]"] = "NW2_EPG0_SWO_R48_BCF"
            params["data[0]"] = "value"
        endpoint = EIA_NATURAL_GAS_STORAGE_API if symbol == "NATURALGAS" else EIA_CRUDE_STOCKS_API
        unit_label = "Bcf" if symbol == "NATURALGAS" else "thousand barrels"
        report_url = "https://www.eia.gov/naturalgas/storage/" if symbol == "NATURALGAS" else "https://www.eia.gov/petroleum/supply/weekly/"
        headers = {"User-Agent": "mTerminals/commodity-inventory"}
        cached = self._inventory_cache.get(symbol)
        try:
            timeout = aiohttp.ClientTimeout(total=10)
            async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
                async with session.get(endpoint, params=params) as response:
                    if response.status != 200:
                        # Keep the key out of logs while surfacing EIA's useful
                        # error message (for example an invalid/disabled key).
                        try:
                            error_payload = await response.json(content_type=None)
                            eia_error = error_payload.get("error")
                            if isinstance(eia_error, dict):
                                detail = eia_error.get("message") or eia_error.get("code")
                            elif isinstance(eia_error, str):
                                detail = eia_error
                            else:
                                detail = ""
                        except (ValueError, AttributeError):
                            detail = ""
                        safe_detail = str(detail or "").strip()
                        if api_key and api_key in safe_detail:
                            safe_detail = ""
                        raise RuntimeError(
                            f"EIA returned HTTP {response.status}"
                            + (f": {safe_detail}" if safe_detail else "")
                        )
                    payload = await response.json(content_type=None)
                rows = payload.get("response", {}).get("data", [])
                values = []
                for row in rows:
                    try:
                        value = float(row["value"])
                        if math.isfinite(value):
                            values.append((str(row.get("period") or ""), value))
                    except (KeyError, TypeError, ValueError):
                        continue
                if len(values) < 3:
                    raise RuntimeError(f"EIA did not return three weekly {symbol.lower()} inventory values")
                report_date, latest_level = values[0]
                previous_date, previous_level = values[1]
                _, prior_level = values[2]
                actual = latest_level - previous_level
                previous = previous_level - prior_level
                release_date = (
                    await self._fetch_crude_release_date(session, report_date)
                    if symbol == "CRUDEOIL" else None
                )
                expected, expected_source = (
                    await self._get_inventory_consensus(symbol, report_date, session)
                    if symbol == "CRUDEOIL" else (None, None)
                )
            delta = actual - previous
            if expected is None:
                outlook = f"{symbol} inventory report available · forecast unavailable"
                surprise = None
            else:
                surprise = actual - expected
                if surprise > 0:
                    outlook = "Stocks rose more than expected · crude may face pressure"
                elif surprise < 0:
                    outlook = "Stocks rose less than expected or fell · potentially supportive"
                else:
                    outlook = "Stocks matched expectations · mixed signal"
            result = {
                "symbol": symbol,
                "actual": actual,
                "expected": expected,
                "previous": previous,
                "actual_change": actual,
                "surprise": surprise,
                "week_over_week_change": delta,
                "report_date": report_date,
                "release_date": release_date,
                "previous_date": previous_date,
                "source": "U.S. Energy Information Administration",
                "source_url": report_url,
                "expected_source": expected_source,
                "updated_at": time.time(),
                "outlook": outlook,
                "availability_note": None,
                "unit": unit_label,
            }
            self._inventory_error_cache.pop(symbol, None)
            prev_cached = cached[1] if cached else None
            self._inventory_cache[symbol] = (time.monotonic(), result)
            same_content = (
                prev_cached
                and prev_cached.get("report_date") == report_date
                and prev_cached.get("actual") == actual
                and prev_cached.get("expected") == expected
                and prev_cached.get("previous") == previous
            )
            if not same_content:
                await asyncio.to_thread(_save_inventory_report_cache, symbol, result)
            return result
        except Exception as error:
            error_text = str(error).strip()
            if not error_text:
                error_text = f"{type(error).__name__} while requesting EIA"
            logger.warning("Crude inventory report unavailable: %s", error_text)
            if cached and cached[1].get("actual") is not None:
                return {**cached[1], "stale": True}
            reason = error_text
            if "401" in reason or "403" in reason:
                note = "EIA rejected the API key (HTTP 401/403). Verify the key is complete and restart the backend."
            elif isinstance(error, (aiohttp.ClientError, asyncio.TimeoutError, OSError)):
                note = f"Could not reach EIA ({type(error).__name__}). Check backend internet access and refresh."
            else:
                safe_reason = reason if len(reason) < 180 else f"{type(error).__name__}"
                note = f"EIA inventory request failed: {safe_reason}"
            err_payload = {
                "symbol": symbol,
                "actual": None,
                "expected": None,
                "previous": None,
                "outlook": "Inventory report unavailable",
                "error": note,
                "availability_note": note,
            }
            self._inventory_error_cache[symbol] = (time.monotonic(), api_key, err_payload)
            return err_payload

    @staticmethod
    async def _fetch_crude_release_date(session, report_date: str) -> str | None:
        """Match EIA's publication calendar to the crude inventory week."""
        try:
            async with session.get(EIA_CRUDE_RELEASE_CALENDAR) as response:
                if response.status != 200:
                    logger.warning(
                        "EIA crude release calendar returned HTTP %s",
                        response.status,
                    )
                    return None
                calendar = await response.json(content_type=None)
        except (
            aiohttp.ClientError,
            asyncio.TimeoutError,
            OSError,
            ValueError,
            TypeError,
        ) as error:
            logger.warning("EIA crude release calendar unavailable: %s", error)
            return None

        if not isinstance(calendar, list):
            logger.warning("EIA crude release calendar returned an invalid payload")
            return None
        for entry in calendar:
            if not isinstance(entry, dict) or entry.get("data_for_date") != report_date:
                continue
            release_date = entry.get("release_date")
            try:
                return date.fromisoformat(str(release_date)).isoformat()
            except (TypeError, ValueError):
                logger.warning(
                    "EIA crude release calendar has an invalid release date for %s",
                    report_date,
                )
                return None

        logger.warning(
            "EIA crude release calendar has no release date for report week %s",
            report_date,
        )
        return None

    async def _get_inventory_consensus(self, symbol: str, report_date: str, session=None):
        """Return cached or freshly fetched consensus for a report date."""
        key = (symbol, report_date)
        cached = self._inventory_consensus_cache.get(key)
        if cached and time.monotonic() - cached[0] < 3600:
            return cached[1], cached[2]
        expected, expected_source = await self._fetch_inventory_consensus(report_date, session=session)
        if expected is not None:
            self._inventory_consensus_cache[key] = (time.monotonic(), expected, expected_source)
        return expected, expected_source

    @staticmethod
    async def _fetch_inventory_consensus(report_date, session=None):
        """Fetch a dated market consensus; never substitute a guess."""
        api_key = os.getenv("TRADING_ECONOMICS_API_KEY", "").strip()
        if not api_key:
            return None, None
        try:
            end_date = date.fromisoformat(report_date) + timedelta(days=7)
            url = (
                "https://api.tradingeconomics.com/calendar/country/"
                "united%20states/event/crude%20oil%20stocks%20change/"
                f"{report_date}/{end_date.isoformat()}"
            )
            if session is not None:
                async with session.get(url, params={"c": api_key}, timeout=aiohttp.ClientTimeout(total=6)) as response:
                    if response.status != 200:
                        return None, None
                    payload = await response.json(content_type=None)
            else:
                timeout = aiohttp.ClientTimeout(total=6)
                async with aiohttp.ClientSession(timeout=timeout) as own_session:
                    async with own_session.get(url, params={"c": api_key}) as response:
                        if response.status != 200:
                            return None, None
                        payload = await response.json(content_type=None)
        except Exception:
            return None, None
        if not isinstance(payload, list):
            return None, None
        for event in payload:
            if not isinstance(event, dict):
                continue
            reference_date = str(event.get("ReferenceDate") or "")[:10]
            if reference_date and reference_date != report_date:
                continue
            raw = event.get("Forecast")
            if raw is None or not str(raw).strip():
                continue
            try:
                value_text = str(raw).strip().replace(",", "")
                multiplier = 1.0
                if value_text[-1:].upper() == "M":
                    multiplier = 1000.0  # millions -> thousand barrels
                    value_text = value_text[:-1]
                elif value_text[-1:].upper() == "K":
                    value_text = value_text[:-1]
                value = float(value_text) * multiplier
            except (TypeError, ValueError):
                continue
            if math.isfinite(value):
                return value, "Trading Economics consensus"
        return None, None

    @staticmethod
    async def _fetch_google_news(symbol, query):
        """Google News RSS fallback — returns (items, source_name)."""
        import re
        import xml.etree.ElementTree as ET
        from email.utils import parsedate_to_datetime
        import html as _html

        params = {
            "q": query,
            "hl": "en-IN",
            "gl": "IN",
            "ceid": "IN:en",
        }
        timeout = aiohttp.ClientTimeout(total=10)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(GOOGLE_NEWS_RSS_API, params=params) as response:
                if response.status != 200:
                    raise RuntimeError(f"Google News HTTP {response.status}")
                body = await response.text()
        root = ET.fromstring(body)
        items = []
        for item in root.iter("item"):
            title_el = item.find("title")
            link_el = item.find("link")
            pub_el = item.find("pubDate")
            src_el = item.find("source")
            title = (title_el.text or "").strip() if title_el is not None else ""
            # Google wraps matched terms in <b> and HTML-escapes entities.
            title = re.sub(r"</?b>", "", _html.unescape(title)).strip()
            url = (link_el.text or "").strip() if link_el is not None else ""
            parsed = urlparse(url)
            if not title or parsed.scheme not in {"http", "https"} or not parsed.netloc:
                continue
            published_at = None
            if pub_el is not None and pub_el.text:
                try:
                    published_at = parsedate_to_datetime(pub_el.text.strip()).isoformat()
                except (TypeError, ValueError):
                    pass
            items.append(
                {
                    "title": title,
                    "url": url,
                    "source": (src_el.text or "").strip() if src_el is not None else "Google News",
                    "published_at": published_at,
                }
            )
            if len(items) >= 8:
                break
        if not items:
            raise RuntimeError("Google News returned no items")
        return items, "Google News"

    @staticmethod
    def _normalize_news(payload):
        items = []
        seen = set()
        articles = payload.get("articles") or [] if isinstance(payload, dict) else []
        for article in articles:
            if not isinstance(article, dict):
                continue
            title = str(article.get("title") or "").strip()
            url = str(article.get("url") or "").strip()
            parsed = urlparse(url)
            if (
                not title
                or parsed.scheme not in {"http", "https"}
                or not parsed.netloc
            ):
                continue
            key = url
            if key in seen:
                continue
            seen.add(key)
            seen_date = str(article.get("seendate") or "")
            published_at = None
            try:
                published_at = time.strftime(
                    "%Y-%m-%dT%H:%M:%SZ",
                    time.strptime(seen_date, "%Y%m%dT%H%M%SZ"),
                )
            except ValueError:
                pass
            items.append(
                {
                    "title": title,
                    "url": url,
                    "source": str(article.get("domain") or "News source"),
                    "published_at": published_at,
                }
            )
        return items[:8]
