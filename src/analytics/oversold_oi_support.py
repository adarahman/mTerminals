"""Bounded oversold + OI-support confirmation for the Decision Engine."""

from __future__ import annotations

from collections import defaultdict, deque
from datetime import datetime
from math import isfinite
import os
import sqlite3
from zoneinfo import ZoneInfo

import pandas as pd

RSI_PERIOD = 14
RSI_OVERSOLD = 30.0
_IST = ZoneInfo("Asia/Kolkata")
# Retain a full trading session so multi-hour range analysis can reuse this
# canonical minute series without creating a second spot-history store.
_minute_closes: dict[str, deque[tuple[int, float]]] = defaultdict(lambda: deque(maxlen=480))
_last_provider: dict[str, str] = {}
_hydrated_symbols: set[str] = set()
_PROVIDER_SWITCH_RESET_PCT = 2.5


def _minute(timestamp: str) -> int | None:
    try:
        return int(datetime.fromisoformat(str(timestamp).replace("Z", "+00:00")).timestamp() // 60)
    except (TypeError, ValueError):
        return None


def update_spot_rsi(symbol: str, spot: float, timestamp: str, provider: str = "") -> float | None:
    """Update one close per minute and return a 14-period RSI when ready.

    If ``provider`` changes and the incoming spot jumps more than
    ``_PROVIDER_SWITCH_RESET_PCT`` from the prior broker's last close, reset
    the minute series so a broker mismatch cannot poison momentum or create a
    fake intraday reversal clamp.
    """
    if not symbol or not isfinite(spot) or spot <= 0:
        return None
    bucket = _minute(timestamp)
    if bucket is None:
        return None
    series = _minute_closes[symbol]
    norm_provider = str(provider or "").strip().upper()
    prev_provider = _last_provider.get(symbol, "")
    if (
        norm_provider
        and prev_provider
        and norm_provider != prev_provider
        and series
    ):
        prev_spot = series[-1][1]
        if prev_spot > 0 and abs(spot - prev_spot) / prev_spot * 100.0 > _PROVIDER_SWITCH_RESET_PCT:
            series.clear()
    if norm_provider:
        _last_provider[symbol] = norm_provider
    if series and bucket < series[-1][0]:
        series.clear()
    if series and bucket == series[-1][0]:
        series[-1] = (bucket, spot)
    else:
        series.append((bucket, spot))
    if len(series) < RSI_PERIOD + 1:
        return None
    closes = [value for _, value in list(series)[-(RSI_PERIOD + 1):]]
    changes = [right - left for left, right in zip(closes, closes[1:])]
    gains = sum(max(change, 0.0) for change in changes) / RSI_PERIOD
    losses = sum(max(-change, 0.0) for change in changes) / RSI_PERIOD
    if losses == 0:
        return 100.0
    if gains == 0:
        return 0.0
    return round(100.0 - (100.0 / (1.0 + gains / losses)), 2)


def evaluate_oversold_oi_support(*, rsi: float | None, spot: float, pe_wall: float,
                                 master: pd.DataFrame | None, fut_signal: str,
                                 strike_step: float) -> dict:
    """Return one auditable state; never infer writing from OI change alone."""
    base = {"state": "unavailable", "score": 0.0, "rsi": rsi, "evidence": []}
    if rsi is None:
        base["detail"] = "Waiting for 15 one-minute spot closes"
        return base

    support_holding = pe_wall > 0 and spot >= pe_wall
    wall_broken = pe_wall > 0 and spot < pe_wall
    pe_signal = ""
    if master is not None and not master.empty and "strike" in master.columns:
        candidates = master.copy()
        candidates["_distance"] = (pd.to_numeric(candidates["strike"], errors="coerce") - pe_wall).abs()
        row = candidates.loc[candidates["_distance"].idxmin()]
        if float(row["_distance"]) <= max(float(strike_step), 1.0):
            pe_signal = str(row.get("pe_signal", ""))

    pe_writing = "writing" in pe_signal.lower()
    put_buying = "buying" in pe_signal.lower()
    short_covering = "short covering" in str(fut_signal).lower()
    evidence = []
    if pe_writing: evidence.append("PE writing near support")
    if short_covering: evidence.append("Futures short covering")
    if support_holding: evidence.append("PE wall holding")

    result = {**base, "evidence": evidence, "peSignal": pe_signal}
    if rsi <= RSI_OVERSOLD and (wall_broken or put_buying):
        result.update(state="invalidated", detail=(
            "PE wall broken" if wall_broken else "Put buying detected near PE support"
        ))
    elif rsi <= RSI_OVERSOLD and support_holding and (pe_writing or short_covering):
        result.update(state="confirmed", score=1.0, detail="Oversold price confirmed by OI support")
    elif rsi <= RSI_OVERSOLD:
        result.update(state="unconfirmed", detail="Oversold, but OI support is not confirmed")
    else:
        result.update(state="unconfirmed", detail="RSI is not oversold")
    return result


def seed_spot_closes(symbol: str, closes: list[tuple[int, float]]) -> int:
    """Merge ordered 1-minute (minute_bucket, price) closes into memory."""
    if not symbol or not closes:
        return 0
    existing = dict(_minute_closes[symbol])
    added = 0
    for minute, price in closes:
        try:
            m = int(minute)
            p = float(price)
        except (TypeError, ValueError):
            continue
        if not isfinite(p) or p <= 0:
            continue
        # Later snapshots in the same minute win — hydration feeds
        # ascending rows, so overwrite keeps each minute's latest price
        # (closest to a true close) rather than its earliest tick.
        if m not in existing:
            added += 1
        existing[m] = p
    ordered = sorted(existing.items(), key=lambda item: item[0])[-480:]
    _minute_closes[symbol] = deque(ordered, maxlen=480)
    return added


def hydrate_spot_history_from_db(
    symbol: str,
    *,
    db_path: str | None = None,
    reference_timestamp: str | None = None,
) -> int:
    """Warm `_minute_closes[symbol]` once from today's persisted snapshots."""
    if not symbol or symbol in _hydrated_symbols:
        return 0
    _hydrated_symbols.add(symbol)
    if not db_path or not os.path.isfile(db_path):
        return 0
    target_day = None
    if reference_timestamp:
        try:
            dt = datetime.fromisoformat(str(reference_timestamp).replace("Z", "+00:00"))
            target_day = (dt.astimezone(_IST) if dt.tzinfo else dt.replace(tzinfo=_IST)).date()
        except ValueError:
            target_day = None
    if target_day is None:
        target_day = datetime.now(_IST).date()

    closes: list[tuple[int, float]] = []
    try:
        with sqlite3.connect(db_path) as conn:
            rows = conn.execute(
                "SELECT snapshot_time, spot FROM decision_snapshots "
                "WHERE symbol = ? AND spot > 0 "
                "ORDER BY snapshot_time DESC LIMIT 1200",
                (symbol,),
            ).fetchall()
    except sqlite3.Error:
        return 0

    for snapshot_time, spot in reversed(rows):
        try:
            dt = datetime.fromisoformat(str(snapshot_time).replace("Z", "+00:00"))
            row_day = (dt.astimezone(_IST) if dt.tzinfo else dt.replace(tzinfo=_IST)).date()
        except ValueError:
            continue
        if row_day != target_day:
            continue
        minute = int(dt.timestamp() // 60)
        closes.append((minute, float(spot)))

    return seed_spot_closes(symbol, closes)


def reset_spot_rsi_history() -> None:
    """Test/session reset hook."""
    _minute_closes.clear()
    _last_provider.clear()
    _hydrated_symbols.clear()


def recent_spot_closes(
    symbol: str,
    max_points: int = 20,
) -> list[tuple[int, float]]:
    """
    Read-only access to the existing minute-level spot history.

    The history is owned by this module; callers must not maintain a
    second rolling price series. Results are returned as a new list so
    callers cannot mutate the underlying deque.
    """
    if not symbol or max_points <= 0:
        return []

    series = _minute_closes.get(symbol)
    if not series:
        return []

    return list(series)[-max_points:]


def recent_momentum_pct(symbol: str, lookback_minutes: int = 5) -> float | None:
    """% change in spot over the last `lookback_minutes` one-minute closes
    already retained for RSI (see update_spot_rsi) — reused rather than
    tracking a second rolling spot series. This is deliberately a NEAR-TERM
    read (default 5 min), unlike EngineResult.spot_chg_pct which is the
    whole session's change from the day's open and is therefore close to
    zero (and so barely a guard at all) for most of the trading day.

    Returns None until at least lookback_minutes+1 closes exist for this
    symbol — same "wait for enough history, don't compute over a noisy
    partial window" posture as update_spot_rsi.
    """
    series = _minute_closes.get(symbol)
    if not series or len(series) < lookback_minutes + 1:
        return None
    closes = list(series)[-(lookback_minutes + 1):]
    start_price = closes[0][1]
    end_price = closes[-1][1]
    if start_price <= 0:
        return None
    return round((end_price - start_price) / start_price * 100, 4)


def intraday_extreme_moves(symbol: str, min_points: int = 6) -> dict[str, float] | None:
    """Measure the current close relative to today's recorded high and low."""
    series = _minute_closes.get(symbol)
    if not series or len(series) < min_points:
        return None
    prices = [price for _, price in series if isfinite(price) and price > 0]
    if len(prices) < min_points:
        return None
    low = min(prices)
    high = max(prices)
    current = prices[-1]
    if low <= 0 or high <= 0:
        return None
    return {
        "sessionLow": low,
        "sessionHigh": high,
        "rallyFromLowPct": round((current - low) / low * 100.0, 4),
        "dropFromHighPct": round((current - high) / high * 100.0, 4),
    }


def has_sustained_close_above(
    symbol: str, level: float, consecutive_minutes: int = 2,
) -> bool:
    """Return whether consecutive one-minute closes held above a level."""
    if not symbol or consecutive_minutes < 2:
        return False
    try:
        threshold = float(level)
    except (TypeError, ValueError):
        return False
    if not isfinite(threshold) or threshold <= 0:
        return False

    series = _minute_closes.get(symbol)
    if not series or len(series) < consecutive_minutes:
        return False
    closes = list(series)[-consecutive_minutes:]
    return (
        all(
            closes[index + 1][0] - closes[index][0] == 1
            for index in range(len(closes) - 1)
        )
        and all(price > threshold for _, price in closes)
    )
