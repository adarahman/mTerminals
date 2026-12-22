"""Unauthenticated first-load OHLC bootstrap with a persistent local cache.

Yahoo's public chart feed is used only for cash/index candles. Futures are
deliberately rejected: continuous or guessed futures symbols can silently mix
expiries, which is worse than showing an empty chart.
"""

import json
import logging
import re
import time
from pathlib import Path
from urllib.parse import quote

import requests

from infrastructure.paths import CACHE_DIR

logger = logging.getLogger("mterminals.public_history")

_CACHE_DIR = Path(CACHE_DIR) / "market_history"
_SAFE = re.compile(r"[^A-Z0-9_.-]+")
_INDEX_TICKERS = {
    "NIFTY": "^NSEI",
    "BANKNIFTY": "^NSEBANK",
    "NIFTYNXT50": "^NSMIDCP",
    "SENSEX": "^BSESN",
    "FINNIFTY": "NIFTY_FIN_SERVICE.NS",
    "MIDCPNIFTY": "NIFTY_MID_SELECT.NS",
}
_INTERVAL_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600, "1d": 86400}
_IST_OFFSET_SECONDS = 5 * 3600 + 30 * 60
_NSE_HALF_HOUR_OFFSET_SECONDS = 15 * 60
_NSE_HOURLY_OFFSET_SECONDS = 45 * 60


def _normalize_cash_rows(rows: list, interval: str) -> list:
    """Fold unaligned trailing quote bars into their canonical candle bucket."""
    if not rows:
        return []
    step = _INTERVAL_SECONDS[interval]
    buckets: dict[int, dict] = {}
    for row in sorted(rows, key=lambda item: int(item.get("t") or 0)):
        raw_t = row.get("t")
        if raw_t is None:
            continue
        ts_s = int(raw_t) // 1000
        if interval == "1d":
            key = (ts_s + _IST_OFFSET_SECONDS) // step
            bucket_ms = int(raw_t)
        elif interval in {"30m", "60m"}:
            offset = _NSE_HALF_HOUR_OFFSET_SECONDS if interval == "30m" else _NSE_HOURLY_OFFSET_SECONDS
            bucket_s = ((ts_s - offset) // step) * step + offset
            key = bucket_s
            bucket_ms = bucket_s * 1000
        else:
            bucket_s = (ts_s // step) * step
            key = bucket_s
            bucket_ms = bucket_s * 1000
        try:
            o = float(row["o"])
            h = float(row["h"])
            l = float(row["l"])
            c = float(row["c"])
        except (KeyError, TypeError, ValueError):
            continue
        raw_v = row.get("v")
        v = float(raw_v) if raw_v is not None else None
        existing = buckets.get(key)
        if existing is None:
            buckets[key] = {
                "t": bucket_ms,
                "o": o,
                "h": h,
                "l": l,
                "c": c,
                "v": v,
            }
        else:
            existing["h"] = max(existing["h"], h)
            existing["l"] = min(existing["l"], l)
            existing["c"] = c
            if v is not None:
                existing["v"] = (existing["v"] or 0.0) + v
    return [buckets[key] for key in sorted(buckets)]


def _ticker(symbol: str) -> str:
    symbol = (symbol or "").strip().upper()
    return _INDEX_TICKERS.get(symbol, f"{symbol}.NS")


_EQUITY_NAME_ALIASES = {
    "NATIONAL STOCK EXCHANGE OF INDIA": "NSE",
    "NATIONAL STOCK EXCHANGE OF INDIA LTD": "NSE",
    "NATIONAL STOCK EXCHANGE OF INDIA LIMITED": "NSE",
    "NATIONAL STOCK EXCHANGE": "NSE",
}


def _resolve_bse_code_to_symbol(code: str) -> str | None:
    if not re.fullmatch(r"5\d{5}", code):
        return None
    bse_file = Path(__file__).resolve().parents[2] / "BSE_symbols.txt"
    try:
        if bse_file.exists():
            with bse_file.open(encoding="utf-8", errors="ignore") as fh:
                next(fh, None)
                for line in fh:
                    parts = line.strip().split(",")
                    if len(parts) >= 5 and parts[0].strip().upper() == "BSE" and parts[1].strip() == code:
                        return parts[3].strip().upper() or parts[4].strip().upper() or None
    except OSError:
        pass
    return None


def _ticker_candidates(symbol: str, instrument: str) -> list[str]:
    symbol = (symbol or "").strip().upper()
    symbol = _EQUITY_NAME_ALIASES.get(symbol, symbol)
    if symbol in _INDEX_TICKERS:
        return [_INDEX_TICKERS[symbol]]
    if symbol.endswith((".NS", ".BO")):
        return [symbol]
    if instrument == "EQ":
        bse_sym = _resolve_bse_code_to_symbol(symbol)
        if bse_sym:
            return [f"{bse_sym}.BO", f"{bse_sym}.NS"]
        return [f"{symbol}.NS", f"{symbol}.BO"]
    return [f"{symbol}.NS"]


def _cache_path(symbol, instrument, expiry, interval, days, cache_dir=None):
    identity = "_".join((symbol, instrument, expiry or "CASH", interval, str(days)))
    name = _SAFE.sub("_", identity.upper()) + ".json"
    return Path(cache_dir or _CACHE_DIR) / name


def _read_cache(path: Path) -> list:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError, TypeError):
        return []


def _write_cache(path: Path, rows: list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def fetch_public_history(
    symbol: str,
    interval: str,
    days: int,
    *,
    instrument: str = "EQ",
    expiry: str = "",
    cache_dir=None,
) -> list:
    """Return cached+incremental OHLCV rows, oldest first.

    Cache identity includes instrument and exact expiry. Only EQ/INDEX is
    supported by this public source; FUT must come from an expiry-specific
    authorized feed or locally accumulated ticks.
    """
    symbol = (symbol or "").strip().upper()
    instrument = (instrument or "EQ").strip().upper()
    expiry = (expiry or "").strip().upper()
    if not symbol or instrument not in {"EQ", "INDEX"}:
        return []
    if interval not in _INTERVAL_SECONDS:
        raise ValueError(f"Unsupported public-history interval: {interval}")

    path = _cache_path(symbol, instrument, expiry, interval, days, cache_dir)
    now = int(time.time())
    requested_start = now - max(1, int(days)) * 86400
    retain_cutoff_ms = (requested_start - 2 * 86400) * 1000
    cached = [
        row for row in _normalize_cash_rows(_read_cache(path), interval)
        if int(row.get("t") or 0) >= retain_cutoff_ms
    ]
    step = _INTERVAL_SECONDS[interval]
    # Incremental reload: ask only for candles after the last cached bucket.
    period1 = max(requested_start, int(cached[-1]["t"] / 1000) + step) if cached else requested_start
    if period1 >= now:
        return cached

    candidates = _ticker_candidates(symbol, instrument)
    headers = {"User-Agent": "Mozilla/5.0 mTerminals/1.0", "Accept": "application/json"}
    last_exc = None
    for ticker in candidates:
        url = (
            "https://query1.finance.yahoo.com/v8/finance/chart/"
            f"{quote(ticker, safe='')}?period1={period1}&period2={now}&interval={interval}"
            "&includePrePost=false&events=div%2Csplits"
        )
        try:
            response = requests.get(url, timeout=12, headers=headers)
            response.raise_for_status()
            result = ((response.json().get("chart") or {}).get("result") or [None])[0]
            timestamps = (result or {}).get("timestamp") or []
            quote_rows = ((((result or {}).get("indicators") or {}).get("quote") or [{}])[0])
            opens, highs = quote_rows.get("open") or [], quote_rows.get("high") or []
            lows, closes = quote_rows.get("low") or [], quote_rows.get("close") or []
            volumes = quote_rows.get("volume") or []
            fresh = []
            for i, ts in enumerate(timestamps):
                values = [a[i] if i < len(a) else None for a in (opens, highs, lows, closes)]
                if ts is None or any(v is None for v in values):
                    continue
                fresh.append({
                    "t": int(ts) * 1000,
                    "o": float(values[0]), "h": float(values[1]),
                    "l": float(values[2]), "c": float(values[3]),
                    "v": float(volumes[i]) if i < len(volumes) and volumes[i] is not None else None,
                })
            if not fresh and ticker != candidates[-1]:
                continue
            rows = [
                row for row in _normalize_cash_rows([*cached, *fresh], interval)
                if int(row.get("t") or 0) >= retain_cutoff_ms
            ]
            if rows:
                _write_cache(path, rows)
            return rows
        except Exception as exc:
            last_exc = exc
            if ticker != candidates[-1]:
                continue
    if last_exc is not None:
        logger.warning("Public history fetch failed for %s: %s", symbol, last_exc)
    return cached
