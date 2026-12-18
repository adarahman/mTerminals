"""Detect a persistent, two-sided intraday range from minute spot closes.

This is descriptive context only. It does not predict a breakout or alter
the Decision Engine's direction, confidence, action, or strategy selection.
"""

from __future__ import annotations

from datetime import datetime, timezone
from math import isfinite
import os
import sqlite3
from typing import Any
from zoneinfo import ZoneInfo

from analytics.oversold_oi_support import recent_spot_closes
from infrastructure.paths import CACHE_DIR

_WINDOW_MINUTES = 240
_EARLY_WINDOW_MINUTES = 15
_EARLY_MIN_SAMPLES = 12
_MIN_HISTORY_MINUTES = 60
_MIN_SAMPLES = 20
_MIN_REVERSALS = 3
_REVERSAL_PCT = 0.06
_MAX_RANGE_PCT = 1.00
_MAX_DRIFT_TO_RANGE = 0.40
_TREND_DRIFT_TO_RANGE = 0.45
_TIGHT_COIL_PCT = 0.25
_SHORT_STALL_MIN_MINUTES = 25
_SHORT_STALL_MAX_RANGE_PCT = 0.35
_BAND_MATCH_IOU = 0.40
_BAND_EXIT_BUFFER_PCT = 0.15
_NEW_OCCASION_GAP_MINUTES = 30
_REPEATED_RANGE_ALERT_OCCASIONS = 3
_IST = ZoneInfo("Asia/Kolkata")
RANGE_HANG_DB_PATH = os.path.join(CACHE_DIR, "range_hang_history.db")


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


def _minute_to_iso(minute_ts: int) -> str:
    if minute_ts >= 10_000_000:
        return datetime.fromtimestamp(minute_ts * 60.0, tz=timezone.utc).astimezone(_IST).isoformat()
    return str(minute_ts)


def _interval_iou(l1: float, u1: float, l2: float, u2: float) -> float:
    overlap = max(0.0, min(u1, u2) - max(l1, l2))
    union = max(u1, u2) - min(l1, l2)
    if union <= 0:
        return 1.0 if l1 == l2 and u1 == u2 else 0.0
    return overlap / union


def _ensure_range_hang_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS range_hang_bands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            symbol TEXT NOT NULL,
            lower REAL NOT NULL,
            upper REAL NOT NULL,
            center REAL NOT NULL,
            occasion_count INTEGER NOT NULL DEFAULT 1,
            first_seen_ts INTEGER NOT NULL,
            last_seen_ts INTEGER NOT NULL,
            first_seen_iso TEXT NOT NULL,
            last_seen_iso TEXT NOT NULL,
            last_status TEXT NOT NULL,
            exited_since_last INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS range_hang_occasions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            band_id INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            lower REAL NOT NULL,
            upper REAL NOT NULL,
            started_ts INTEGER NOT NULL,
            ended_ts INTEGER NOT NULL,
            started_iso TEXT NOT NULL,
            ended_iso TEXT NOT NULL,
            duration_minutes INTEGER NOT NULL,
            reversal_count INTEGER NOT NULL,
            status TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_range_hang_bands_symbol ON range_hang_bands (symbol)"
    )


def _record_range_hang(
    *,
    symbol: str,
    latest_minute: int,
    latest_price: float,
    hanging_band: dict[str, Any] | None,
    db_path: str,
) -> dict[str, Any]:
    """Persist distinct range-hang occasions and report when occasions > 2."""
    default = {
        "detected": False,
        "recorded": False,
        "occasionCount": 0,
        "threshold": _REPEATED_RANGE_ALERT_OCCASIONS,
        "lower": None,
        "upper": None,
        "center": None,
        "firstSeen": None,
        "lastSeen": None,
        "activeNow": False,
    }
    if not symbol:
        return default

    parent = os.path.dirname(db_path)
    if parent:
        os.makedirs(parent, exist_ok=True)

    with sqlite3.connect(db_path) as conn:
        _ensure_range_hang_schema(conn)
        rows = conn.execute(
            """
            SELECT id, lower, upper, center, occasion_count,
                   first_seen_ts, last_seen_ts, first_seen_iso, last_seen_iso,
                   last_status, exited_since_last
            FROM range_hang_bands
            WHERE symbol = ?
            ORDER BY last_seen_ts DESC, id DESC
            """,
            (symbol,),
        ).fetchall()

        exit_buf = _BAND_EXIT_BUFFER_PCT / 100.0
        for row in rows:
            band_id, b_low, b_high, _, _, _, _, _, _, _, exited = row
            if exited == 0 and (
                latest_price < b_low * (1.0 - exit_buf)
                or latest_price > b_high * (1.0 + exit_buf)
            ):
                conn.execute(
                    "UPDATE range_hang_bands SET exited_since_last = 1 WHERE id = ?",
                    (band_id,),
                )

        if hanging_band is None:
            for row in rows:
                (
                    _band_id, b_low, b_high, b_center, count,
                    _fs_ts, _ls_ts, fs_iso, ls_iso, _status, _exited,
                ) = row
                if count >= _REPEATED_RANGE_ALERT_OCCASIONS and b_low <= latest_price <= b_high:
                    conn.commit()
                    return {
                        "detected": True,
                        "recorded": True,
                        "occasionCount": int(count),
                        "threshold": _REPEATED_RANGE_ALERT_OCCASIONS,
                        "lower": round(float(b_low), 2),
                        "upper": round(float(b_high), 2),
                        "center": round(float(b_center), 2),
                        "firstSeen": fs_iso,
                        "lastSeen": ls_iso,
                        "activeNow": False,
                    }
            conn.commit()
            return default

        cur_low = float(hanging_band["lower"])
        cur_high = float(hanging_band["upper"])
        cur_center = round((cur_low + cur_high) / 2.0, 2)
        cur_duration = int(hanging_band["durationMinutes"])
        cur_reversals = int(hanging_band["reversalCount"])
        cur_status = str(hanging_band["status"])
        now_iso = _minute_to_iso(latest_minute)

        best_row = None
        best_iou = 0.0
        for row in rows:
            iou = _interval_iou(cur_low, cur_high, float(row[1]), float(row[2]))
            if iou >= _BAND_MATCH_IOU and iou > best_iou:
                best_iou = iou
                best_row = row

        if best_row is None:
            cur = conn.execute(
                """
                INSERT INTO range_hang_bands (
                    symbol, lower, upper, center, occasion_count,
                    first_seen_ts, last_seen_ts, first_seen_iso, last_seen_iso,
                    last_status, exited_since_last
                ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 0)
                """,
                (
                    symbol, round(cur_low, 2), round(cur_high, 2), cur_center,
                    latest_minute, latest_minute, now_iso, now_iso, cur_status,
                ),
            )
            band_id = int(cur.lastrowid)
            conn.execute(
                """
                INSERT INTO range_hang_occasions (
                    band_id, symbol, lower, upper, started_ts, ended_ts,
                    started_iso, ended_iso, duration_minutes, reversal_count, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    band_id, symbol, round(cur_low, 2), round(cur_high, 2),
                    max(0, latest_minute - cur_duration), latest_minute,
                    _minute_to_iso(max(0, latest_minute - cur_duration)), now_iso,
                    cur_duration, cur_reversals, cur_status,
                ),
            )
            conn.commit()
            return {
                "detected": False,
                "recorded": True,
                "occasionCount": 1,
                "threshold": _REPEATED_RANGE_ALERT_OCCASIONS,
                "lower": round(cur_low, 2),
                "upper": round(cur_high, 2),
                "center": cur_center,
                "firstSeen": now_iso,
                "lastSeen": now_iso,
                "activeNow": True,
            }

        (
            band_id, b_low, b_high, _b_center, count,
            _fs_ts, ls_ts, fs_iso, _ls_iso, _last_status, exited_since_last,
        ) = best_row
        # Reload exited_since_last after any exit check above (it's 0 if inside band).
        gap = latest_minute - int(ls_ts)
        is_new_occasion = bool(exited_since_last) or gap >= _NEW_OCCASION_GAP_MINUTES or gap < 0

        if is_new_occasion:
            new_count = int(count) + 1
            new_low = round((float(b_low) * count + cur_low) / new_count, 2)
            new_high = round((float(b_high) * count + cur_high) / new_count, 2)
            new_center = round((new_low + new_high) / 2.0, 2)
            conn.execute(
                """
                UPDATE range_hang_bands
                SET lower = ?, upper = ?, center = ?, occasion_count = ?,
                    last_seen_ts = ?, last_seen_iso = ?, last_status = ?,
                    exited_since_last = 0
                WHERE id = ?
                """,
                (
                    new_low, new_high, new_center, new_count,
                    latest_minute, now_iso, cur_status, band_id,
                ),
            )
            conn.execute(
                """
                INSERT INTO range_hang_occasions (
                    band_id, symbol, lower, upper, started_ts, ended_ts,
                    started_iso, ended_iso, duration_minutes, reversal_count, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    band_id, symbol, round(cur_low, 2), round(cur_high, 2),
                    max(0, latest_minute - cur_duration), latest_minute,
                    _minute_to_iso(max(0, latest_minute - cur_duration)), now_iso,
                    cur_duration, cur_reversals, cur_status,
                ),
            )
        else:
            new_count = int(count)
            new_low = round(float(b_low), 2)
            new_high = round(float(b_high), 2)
            new_center = round((new_low + new_high) / 2.0, 2)
            conn.execute(
                """
                UPDATE range_hang_bands
                SET last_seen_ts = ?, last_seen_iso = ?, last_status = ?,
                    exited_since_last = 0
                WHERE id = ?
                """,
                (latest_minute, now_iso, cur_status, band_id),
            )
            latest_occ = conn.execute(
                "SELECT id FROM range_hang_occasions WHERE band_id = ? ORDER BY id DESC LIMIT 1",
                (band_id,),
            ).fetchone()
            if latest_occ is not None:
                conn.execute(
                    """
                    UPDATE range_hang_occasions
                    SET ended_ts = ?, ended_iso = ?, duration_minutes = MAX(duration_minutes, ?),
                        reversal_count = MAX(reversal_count, ?), status = ?
                    WHERE id = ?
                    """,
                    (latest_minute, now_iso, cur_duration, cur_reversals, cur_status, latest_occ[0]),
                )

        conn.commit()
        return {
            "detected": new_count >= _REPEATED_RANGE_ALERT_OCCASIONS,
            "recorded": True,
            "occasionCount": new_count,
            "threshold": _REPEATED_RANGE_ALERT_OCCASIONS,
            "lower": new_low,
            "upper": new_high,
            "center": new_center,
            "firstSeen": fs_iso,
            "lastSeen": now_iso,
            "activeNow": True,
        }


def analyze_oscillating_range(
    symbol: str,
    *,
    price_closes: list[tuple[float, float]] | None = None,
    db_path: str | None = None,
    record: bool | None = None,
) -> dict[str, Any]:
    """Summarize whether price has repeatedly reversed inside a tight range."""
    observations = (
        price_closes
        if price_closes is not None
        else recent_spot_closes(symbol, max_points=480)
    )
    should_record = (price_closes is None or db_path is not None) if record is None else bool(record)
    resolved_db_path = db_path or RANGE_HANG_DB_PATH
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
        "reversalsPerHour": 0.0,
        "lower": None,
        "upper": None,
        "center": None,
        "rangePoints": None,
        "rangePct": None,
        "positionPct": None,
        "zone": None,
        "coiling": False,
        "recent60RangePoints": None,
    }

    if len(prices) < _EARLY_MIN_SAMPLES or duration < _EARLY_WINDOW_MINUTES:
        return result

    low, high = min(prices), max(prices)
    center = (low + high) / 2
    width = high - low
    range_pct = (width / center * 100) if center else 0.0
    latest_price = prices[-1]
    position_pct = round(((latest_price - low) / width) * 100.0, 1) if width > 0 else 50.0
    if position_pct >= 80.0:
        zone = "Upper edge"
    elif position_pct <= 20.0:
        zone = "Lower edge"
    else:
        zone = "Mid-band"
    reversals = _confirmed_reversals(prices, _REVERSAL_PCT)
    reversals_per_hour = round(reversals / (duration / 60.0), 2) if duration > 0 else 0.0

    # Early-session opening band (15m–59m): expose live bounds without calling a regime yet.
    if len(prices) < _MIN_SAMPLES or duration < _MIN_HISTORY_MINUTES:
        short_stall = (
            duration >= _SHORT_STALL_MIN_MINUTES
            and len(prices) >= _MIN_SAMPLES
            and range_pct <= _SHORT_STALL_MAX_RANGE_PCT
            and reversals >= 2
        )
        half = len(prices) // 2
        if short_stall and half > 0:
            first_m = sum(prices[:half]) / half
            second_m = sum(prices[half:]) / (len(prices) - half)
            drift_ratio = abs(second_m - first_m) / width if width else 0.0
            short_stall = drift_ratio <= _MAX_DRIFT_TO_RANGE
        hanging_band = (
            {
                "lower": round(low, 2),
                "upper": round(high, 2),
                "durationMinutes": duration,
                "reversalCount": reversals,
                "status": "Short stall",
            }
            if short_stall
            else None
        )
        repeated = (
            _record_range_hang(
                symbol=symbol,
                latest_minute=session[-1][0],
                latest_price=latest_price,
                hanging_band=hanging_band,
                db_path=resolved_db_path,
            )
            if should_record
            else None
        )
        result.update({
            "status": "Early range",
            "description": "Early intraday band established; waiting for 60m to classify regime.",
            "durationMinutes": duration,
            "sampleCount": len(session),
            "reversalCount": reversals,
            "reversalsPerHour": reversals_per_hour,
            "lower": round(low, 2),
            "upper": round(high, 2),
            "center": round(center, 2),
            "rangePoints": round(width, 2),
            "rangePct": round(range_pct, 3),
            "positionPct": position_pct,
            "zone": zone,
            **({"repeatedRange": repeated} if repeated is not None else {}),
        })
        return result

    half = len(prices) // 2
    first_half_mean = sum(prices[:half]) / half
    second_half_mean = sum(prices[half:]) / (len(prices) - half)
    mean_shift = second_half_mean - first_half_mean
    drift_to_range = abs(mean_shift) / width if width else 0.0

    latest_minute = session[-1][0]
    recent60 = [p for ts, p in session if latest_minute - ts <= 60]
    recent_width = (max(recent60) - min(recent60)) if len(recent60) >= 10 else None
    coiling = bool(
        recent_width is not None
        and width > 0
        and duration >= 90
        and (recent_width / width) <= 0.45
    )

    oscillating = (
        reversals >= _MIN_REVERSALS
        and range_pct <= _MAX_RANGE_PCT
        and drift_to_range <= _MAX_DRIFT_TO_RANGE
    )
    if oscillating:
        status = "Oscillating range"
        description = (
            f"Repeated reversals ({reversals_per_hour:.1f}/hr) inside a confined band; "
            f"spot is at {position_pct:.0f}% ({zone.lower()})."
        )
    elif drift_to_range >= _TREND_DRIFT_TO_RANGE and range_pct >= 0.20:
        status = "Trending Up" if mean_shift >= 0 else "Trending Down"
        direction_word = "higher" if mean_shift >= 0 else "lower"
        description = (
            f"Directional drift {direction_word} (drift/range {drift_to_range:.0%}); "
            f"spot is at {position_pct:.0f}% ({zone.lower()})."
        )
    elif range_pct <= _TIGHT_COIL_PCT:
        status = "Tight coil"
        description = (
            f"Price compressed into a narrow {width:.1f}-pt band ({range_pct:.2f}%); "
            "watch band edges for breakout expansion."
        )
    else:
        status = "No established range"
        description = "Price has not shown enough confined, alternating reversals to classify as an oscillating range."

    hanging_band = None
    if status in {"Oscillating range", "Tight coil"}:
        hanging_band = {
            "lower": round(low, 2),
            "upper": round(high, 2),
            "durationMinutes": duration,
            "reversalCount": reversals,
            "status": status,
        }
    elif coiling and recent60:
        coil_low, coil_high = min(recent60), max(recent60)
        coil_center = (coil_low + coil_high) / 2.0
        coil_pct = ((coil_high - coil_low) / coil_center * 100.0) if coil_center else 0.0
        if coil_pct <= _MAX_RANGE_PCT:
            hanging_band = {
                "lower": round(coil_low, 2),
                "upper": round(coil_high, 2),
                "durationMinutes": 60,
                "reversalCount": _confirmed_reversals(recent60, _REVERSAL_PCT),
                "status": "Tight coil",
            }
    if hanging_band is None:
        recent_stall = [(ts, p) for ts, p in session if latest_minute - ts <= 35]
        if len(recent_stall) >= _MIN_SAMPLES:
            stall_dur = recent_stall[-1][0] - recent_stall[0][0]
            stall_prices = [p for _, p in recent_stall]
            s_low, s_high = min(stall_prices), max(stall_prices)
            s_center = (s_low + s_high) / 2.0
            s_width = s_high - s_low
            s_pct = (s_width / s_center * 100.0) if s_center else 0.0
            s_rev = _confirmed_reversals(stall_prices, _REVERSAL_PCT)
            s_half = len(stall_prices) // 2
            s_drift = (
                abs(sum(stall_prices[s_half:]) / (len(stall_prices) - s_half) - sum(stall_prices[:s_half]) / s_half) / s_width
                if s_width and s_half > 0 else 0.0
            )
            if (
                stall_dur >= _SHORT_STALL_MIN_MINUTES
                and s_pct <= _SHORT_STALL_MAX_RANGE_PCT
                and s_rev >= 2
                and s_drift <= _MAX_DRIFT_TO_RANGE
            ):
                hanging_band = {
                    "lower": round(s_low, 2),
                    "upper": round(s_high, 2),
                    "durationMinutes": int(stall_dur),
                    "reversalCount": s_rev,
                    "status": "Short stall",
                }

    repeated = (
        _record_range_hang(
            symbol=symbol,
            latest_minute=latest_minute,
            latest_price=latest_price,
            hanging_band=hanging_band,
            db_path=resolved_db_path,
        )
        if should_record
        else None
    )

    result.update({
        "status": status,
        "description": description,
        "durationMinutes": duration,
        "sampleCount": len(session),
        "reversalCount": reversals,
        "reversalsPerHour": reversals_per_hour,
        "lower": round(low, 2),
        "upper": round(high, 2),
        "center": round(center, 2),
        "rangePoints": round(width, 2),
        "rangePct": round(range_pct, 3),
        "positionPct": position_pct,
        "zone": zone,
        "coiling": coiling,
        "recent60RangePoints": round(recent_width, 2) if recent_width is not None else None,
        **({"repeatedRange": repeated} if repeated is not None else {}),
    })
    return result
