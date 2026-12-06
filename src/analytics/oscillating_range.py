"""Detect a persistent, two-sided intraday range from minute spot closes.

This is descriptive context only. It does not predict a breakout or alter
the Decision Engine's direction, confidence, action, or strategy selection.
"""

from __future__ import annotations

from datetime import datetime
from math import isfinite
from typing import Any
from zoneinfo import ZoneInfo

from analytics.oversold_oi_support import recent_spot_closes

_WINDOW_MINUTES = 240
_MIN_HISTORY_MINUTES = 60
_MIN_SAMPLES = 20
_MIN_REVERSALS = 3
_REVERSAL_PCT = 0.06
_MAX_RANGE_PCT = 1.00
_MAX_DRIFT_TO_RANGE = 0.40
_IST = ZoneInfo("Asia/Kolkata")


def _to_minute_timestamp(raw_timestamp: float) -> float:
    """Normalize seconds/ms/minute timestamps to minute resolution."""
    if raw_timestamp >= 1_000_000_000_000:
        return raw_timestamp / 60_000.0
    if raw_timestamp >= 1_000_000_000:
        return raw_timestamp / 60.0
    return raw_timestamp


def _session_day(minute_ts: float):
    """Return local IST calendar date for epoch minutes, else None."""
    if minute_ts < 10_000_000:
        return None
    return datetime.fromtimestamp(minute_ts * 60.0, _IST).date()


def _confirmed_reversals(prices: list[float], threshold_pct: float) -> int:
    """Count confirmed direction changes using a percentage zigzag filter."""
    if len(prices) < 3:
        return 0

    direction = 0
    extreme = prices[0]
    reversals = 0
    threshold = threshold_pct / 100.0

    for price in prices[1:]:
        if direction == 0:
            if price >= extreme * (1 + threshold):
                direction, extreme = 1, price
            elif price <= extreme * (1 - threshold):
                direction, extreme = -1, price
        elif direction > 0:
            if price > extreme:
                extreme = price
            elif price <= extreme * (1 - threshold):
                reversals += 1
                direction, extreme = -1, price
        else:
            if price < extreme:
                extreme = price
            elif price >= extreme * (1 + threshold):
                reversals += 1
                direction, extreme = 1, price

    return reversals


def analyze_oscillating_range(
    symbol: str,
    *,
    price_closes: list[tuple[float, float]] | None = None,
) -> dict[str, Any]:
    """Summarize whether price has repeatedly reversed inside a tight range."""
    observations = (
        price_closes
        if price_closes is not None
        else recent_spot_closes(symbol, max_points=480)
    )
    deduped: dict[int, float] = {}
    for timestamp, price in observations:
        try:
            ts_num, price_num = float(timestamp), float(price)
        except (TypeError, ValueError):
            continue
        if isfinite(ts_num) and isfinite(price_num) and price_num > 0:
            minute_ts = int(_to_minute_timestamp(ts_num))
            deduped[minute_ts] = price_num

    valid = sorted(deduped.items(), key=lambda item: item[0])

    # Group into the latest trading session without wiping same-day restarts
    # or mid-session stalls (a >60m gap during live trading is not overnight).
    session: list[tuple[int, float]] = []
    for minute_ts, price in valid:
        if session:
            prev_ts = session[-1][0]
            prev_day = _session_day(prev_ts)
            cur_day = _session_day(minute_ts)
            if prev_day is not None and cur_day is not None:
                if cur_day != prev_day:
                    session = []
            elif minute_ts - prev_ts > 360:
                session = []
        session.append((minute_ts, price))

    if session:
        latest_minute = session[-1][0]
        session = [point for point in session if latest_minute - point[0] <= _WINDOW_MINUTES]

    prices = [price for _, price in session]
    duration = round(session[-1][0] - session[0][0]) if len(session) > 1 else 0
    result: dict[str, Any] = {
        "status": "Insufficient history",
        "description": "Collecting intraday price history; range behavior is not established yet.",
        "durationMinutes": duration,
        "sampleCount": len(session),
        "reversalCount": 0,
        "lower": None,
        "upper": None,
        "center": None,
        "rangePoints": None,
        "rangePct": None,
    }

    if len(prices) < _MIN_SAMPLES or duration < _MIN_HISTORY_MINUTES:
        return result

    low, high = min(prices), max(prices)
    center = (low + high) / 2
    width = high - low
    range_pct = (width / center * 100) if center else 0.0
    reversals = _confirmed_reversals(prices, _REVERSAL_PCT)
    half = len(prices) // 2
    first_half_mean = sum(prices[:half]) / half
    second_half_mean = sum(prices[half:]) / (len(prices) - half)
    drift_to_range = abs(second_half_mean - first_half_mean) / width if width else 0.0
    oscillating = (
        reversals >= _MIN_REVERSALS
        and range_pct <= _MAX_RANGE_PCT
        and drift_to_range <= _MAX_DRIFT_TO_RANGE
    )

    result.update({
        "status": "Oscillating range" if oscillating else "No established range",
        "description": (
            "Repeated reversals are staying within a confined band; direction has not established."
            if oscillating
            else "Price has not shown enough confined, alternating reversals to classify as an oscillating range."
        ),
        "durationMinutes": duration,
        "sampleCount": len(session),
        "reversalCount": reversals,
        "lower": round(low, 2),
        "upper": round(high, 2),
        "center": round(center, 2),
        "rangePoints": round(width, 2),
        "rangePct": round(range_pct, 3),
    })
    return result
