"""Detect a persistent, two-sided intraday range from minute spot closes.

This is descriptive context only. It does not predict a breakout or alter
the Decision Engine's direction, confidence, action, or strategy selection.
"""

from __future__ import annotations

from math import isfinite
from typing import Any

from analytics.oversold_oi_support import recent_spot_closes

_WINDOW_MINUTES = 240
_MIN_HISTORY_MINUTES = 60
_MIN_REVERSALS = 3
_REVERSAL_PCT = 0.06
_MAX_RANGE_PCT = 0.80
_MAX_DRIFT_TO_RANGE = 0.35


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
    valid = []
    for timestamp, price in observations:
        try:
            timestamp, price = float(timestamp), float(price)
        except (TypeError, ValueError):
            continue
        if isfinite(timestamp) and isfinite(price) and price > 0:
            valid.append((timestamp, price))

    # Do not mix separate sessions if the process stayed alive overnight.
    session = []
    for point in valid:
        if session and point[0] - session[-1][0] > 60:
            session = []
        session.append(point)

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

    if len(prices) < 30 or duration < _MIN_HISTORY_MINUTES:
        return result

    low, high = min(prices), max(prices)
    center = (low + high) / 2
    width = high - low
    range_pct = (width / center * 100) if center else 0.0
    reversals = _confirmed_reversals(prices, _REVERSAL_PCT)
    drift_to_range = abs(prices[-1] - prices[0]) / width if width else 0.0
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
