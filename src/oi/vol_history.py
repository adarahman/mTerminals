"""Persistent daily ATM IV & spot history store for real IV Rank, IV Percentile, and HV30.

One lightweight JSON file (``runtime/cache/daily_vol_history.json``) stores at
most 252 daily entries per symbol (``{date, spot, atm_iv}``).  For HV30, if
the JSON store does not yet hold enough daily spot closes, we also read the
existing daily OHLCV cache under ``runtime/cache/market_history/``.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd

from infrastructure.paths import CACHE_DIR

__all__ = [
    "VOL_HISTORY_PATH",
    "MARKET_HISTORY_DIR",
    "record_daily_vol_sample",
    "load_daily_vol_history",
    "load_daily_spot_closes",
    "compute_realized_hv",
]

_IST = ZoneInfo("Asia/Kolkata")
_MAX_DAYS_PER_SYMBOL = 252
_MIN_SAVE_INTERVAL_SECONDS = 300.0  # throttle disk rewrites during live polling

VOL_HISTORY_PATH = os.path.join(CACHE_DIR, "daily_vol_history.json")
MARKET_HISTORY_DIR = os.path.join(CACHE_DIR, "market_history")

_LOCK = threading.Lock()
_CACHE: dict[str, dict] = {}
_LAST_SAVE_AT: dict[str, float] = {}


def _normalize_iv_pct(raw_iv: float | None) -> float | None:
    if raw_iv is None:
        return None
    try:
        val = float(raw_iv)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val <= 0.0:
        return None
    # Convert decimal IV (e.g. 0.1605) to percentage (16.05).
    return round(val * 100.0, 2) if val <= 2.0 else round(val, 2)


def _normalize_spot(raw_spot: float | None) -> float | None:
    if raw_spot is None:
        return None
    try:
        val = float(raw_spot)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val <= 0.0:
        return None
    return round(val, 2)


def _load_file(path: str) -> dict:
    if path in _CACHE:
        return _CACHE[path]
    data: dict = {}
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as handle:
                parsed = json.load(handle)
            if isinstance(parsed, dict):
                data = parsed
        except (OSError, ValueError, TypeError):
            data = {}
    _CACHE[path] = data
    return data


def _save_file(path: str, data: dict) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, sort_keys=True)
    os.replace(tmp, path)
    _LAST_SAVE_AT[path] = time.monotonic()


def record_daily_vol_sample(
    symbol: str,
    *,
    spot: float | None,
    atm_iv: float | None,
    trade_date: str | None = None,
    persist_path: str | None = None,
    force_save: bool = False,
) -> bool:
    """Upsert today's latest ATM IV (%) and spot for ``symbol``.

    Returns True if the in-memory store changed. Disk writes are throttled
    to avoid rewriting JSON on every 5s poll tick unless ``force_save=True``
    or a new trading date is recorded.
    """
    sym = str(symbol or "").strip().upper()
    if not sym:
        return False
    iv_pct = _normalize_iv_pct(atm_iv)
    spot_val = _normalize_spot(spot)
    if iv_pct is None and spot_val is None:
        return False
    day = str(trade_date or datetime.now(_IST).date().isoformat())
    path = persist_path or VOL_HISTORY_PATH

    with _LOCK:
        store = _load_file(path)
        entries = list(store.get(sym) or [])
        by_date = {
            str(item.get("date")): dict(item)
            for item in entries
            if isinstance(item, dict) and item.get("date")
        }
        is_new_day = day not in by_date
        existing = by_date.get(day, {"date": day})
        changed = is_new_day
        if iv_pct is not None and existing.get("atm_iv") != iv_pct:
            existing["atm_iv"] = iv_pct
            changed = True
        if spot_val is not None and existing.get("spot") != spot_val:
            existing["spot"] = spot_val
            changed = True
        if not changed:
            return False

        by_date[day] = existing
        ordered = [by_date[k] for k in sorted(by_date)][-_MAX_DAYS_PER_SYMBOL:]
        store[sym] = ordered
        _CACHE[path] = store

        last_saved = _LAST_SAVE_AT.get(path, 0.0)
        if force_save or is_new_day or (time.monotonic() - last_saved) >= _MIN_SAVE_INTERVAL_SECONDS:
            try:
                _save_file(path, store)
            except OSError:
                pass
        return True


def load_daily_vol_history(
    symbol: str,
    *,
    persist_path: str | None = None,
    window: int = _MAX_DAYS_PER_SYMBOL,
) -> pd.DataFrame:
    """Return daily ATM IV/spot history formatted for chain_metrics helpers."""
    sym = str(symbol or "").strip().upper()
    if not sym:
        return pd.DataFrame(columns=["date", "Spot", "CE_IV"])
    path = persist_path or VOL_HISTORY_PATH
    with _LOCK:
        store = _load_file(path)
        entries = list(store.get(sym) or [])
    if not entries:
        return pd.DataFrame(columns=["date", "Spot", "CE_IV"])
    rows = [
        {
            "date": item.get("date"),
            "Spot": item.get("spot"),
            "CE_IV": item.get("atm_iv"),
        }
        for item in entries[-max(1, int(window)):]
        if isinstance(item, dict)
    ]
    return pd.DataFrame(rows, columns=["date", "Spot", "CE_IV"])


def load_daily_spot_closes(
    symbol: str,
    *,
    market_history_dir: str | None = None,
    tail: int = 31,
) -> list[float]:
    """Load recent daily spot closing prices from cached ``*_EQ_CASH_1D_*.json`` files."""
    sym = str(symbol or "").strip().upper()
    if not sym:
        return []
    base_dir = market_history_dir or MARKET_HISTORY_DIR
    for suffix in ("1D_730", "1D_2000", "1D_9000"):
        candidate = os.path.join(base_dir, f"{sym}_EQ_CASH_{suffix}.json")
        if not os.path.exists(candidate):
            continue
        try:
            with open(candidate, encoding="utf-8") as handle:
                bars = json.load(handle)
        except (OSError, ValueError, TypeError):
            continue
        if not isinstance(bars, list):
            continue
        closes: list[float] = []
        for bar in bars[-max(2, int(tail)):]:
            if not isinstance(bar, dict):
                continue
            val = _normalize_spot(bar.get("c"))
            if val is not None:
                closes.append(val)
        if closes:
            return closes
    return []


def compute_realized_hv(closes: list[float] | None, *, window: int = 30) -> float | None:
    """Compute annualized close-to-close historical volatility (%) from daily closes."""
    if not closes:
        return None
    series = [float(c) for c in closes if c is not None and math.isfinite(float(c)) and float(c) > 0.0]
    series = series[-(window + 1):]
    if len(series) < 5:
        return None
    log_returns = [math.log(b / a) for a, b in zip(series, series[1:]) if a > 0.0 and b > 0.0]
    if len(log_returns) < 4:
        return None
    mean = sum(log_returns) / len(log_returns)
    variance = sum((r - mean) ** 2 for r in log_returns) / (len(log_returns) - 1)
    if variance < 0.0 or not math.isfinite(variance):
        return None
    return round(math.sqrt(variance) * math.sqrt(252.0) * 100.0, 2)


def reset_vol_history_cache() -> None:
    """Clear in-memory cache (used by tests when redirecting VOL_HISTORY_PATH)."""
    with _LOCK:
        _CACHE.clear()
        _LAST_SAVE_AT.clear()
