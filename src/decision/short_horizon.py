"""
Short-horizon move detector.

This module is an observation layer for the existing DecisionEngine.
It does NOT alter the existing composite decision, confidence, action,
strategy selection, or execution recommendation.

Horizon: 5–15 minutes (using 1-minute spot history + 5m OI velocity + VWAP/futures).

Price history is intentionally read from the existing minute-level spot
history maintained by analytics.oversold_oi_support; no second price-history
store is created here.
"""

from __future__ import annotations

from typing import Any

from analytics.oversold_oi_support import recent_spot_closes


def _clamp(value: float, low: float = -1.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _pct_change(current: float, previous: float) -> float:
    if previous == 0:
        return 0.0
    return ((current - previous) / previous) * 100.0


def _direction_from_score(score: float, threshold: float = 0.15) -> str:
    if score >= threshold:
        return "UP"
    if score <= -threshold:
        return "DOWN"
    return "NEUTRAL"


def detect_short_horizon(
    symbol: str,
    *,
    oi_score: float = 0.0,
    fut_score: float = 0.0,
    fut_ltp: float = 0.0,
    fut_vwap: float = 0.0,
    price_closes: list[tuple[float, float]] | None = None,
) -> dict[str, Any]:
    """
    Detect short-horizon directional pressure from existing temporal data.

    The returned probability is an evidence score, NOT a statistically
    calibrated probability. Calibration should only be introduced after
    backtest validation.
    """
    closes = (
        price_closes
        if price_closes is not None
        else recent_spot_closes(symbol, max_points=16)
    )

    base: dict[str, Any] = {
        "horizon": "5-15m",
        "state": "NEUTRAL",
        "direction": "NEUTRAL",
        "probability": 0,
        "probabilityCalibrated": False,
        "score": 0.0,
        "price": {
            "move1mPct": 0.0,
            "move2mPct": 0.0,
            "move3mPct": 0.0,
            "move5mPct": 0.0,
            "move15mPct": 0.0,
            "velocityPctPerMin": 0.0,
            "accelerationPctPerMin2": 0.0,
        },
        "oi": {
            "direction": _direction_from_score(float(oi_score)),
            "confirmed": abs(float(oi_score)) >= 0.15,
            "score": round(float(oi_score), 4),
        },
        "futures": {
            "direction": _direction_from_score(float(fut_score)),
            "confirmed": abs(float(fut_score)) >= 0.15,
            "score": round(float(fut_score), 4),
            "ltp": round(float(fut_ltp), 4) if fut_ltp else 0.0,
            "vwap": round(float(fut_vwap), 4) if fut_vwap else 0.0,
            "priceVsVwapPct": 0.0,
        },
        "compression": {
            "active": False,
            "expanding": False,
            "range3mPct": 0.0,
            "previousRange3mPct": 0.0,
        },
        "evidence": [],
    }

    # Four closes are the minimum required for 1m/2m/3m measurements.
    if len(closes) < 4:
        base["evidence"] = ["Insufficient 1-minute history"]
        return base

    prices = [float(price) for _, price in closes]
    latest = prices[-1]

    move1 = _pct_change(prices[-1], prices[-2])
    move2 = _pct_change(prices[-1], prices[-3])
    move3 = _pct_change(prices[-1], prices[-4])
    move5 = _pct_change(prices[-1], prices[-6]) if len(prices) >= 6 else move3
    move15 = _pct_change(prices[-1], prices[0]) if len(prices) >= 16 else (
        _pct_change(prices[-1], prices[0]) if len(prices) >= 6 else move3
    )

    velocity_now = move1
    velocity_prev = _pct_change(prices[-2], prices[-3])
    acceleration = velocity_now - velocity_prev

    # Robust smoothing for the score only: the impulse blends the median of
    # the last three 1-minute moves with the 5-minute trend when 6+ closes exist,
    # preventing isolated 1-minute pullback spikes from firing high-confidence
    # breakout calls. Reported velocity, acceleration, and evidence stay raw.
    oldest_move = _pct_change(prices[-3], prices[-4])
    smoothed_move1 = sorted([move1, velocity_prev, oldest_move])[1]

    base["price"] = {
        "move1mPct": round(move1, 4),
        "move2mPct": round(move2, 4),
        "move3mPct": round(move3, 4),
        "move5mPct": round(move5, 4),
        "move15mPct": round(move15, 4),
        "velocityPctPerMin": round(velocity_now, 4),
        "accelerationPctPerMin2": round(acceleration, 4),
    }

    # Normalised price impulse. When 5m history exists, blend 1m smoothed
    # impulse with 5m move (~0.20% over 5m) so choppy 1m spikes are damped.
    impulse_score = _clamp(smoothed_move1 / 0.10)
    if len(prices) >= 6:
        trend_5m_score = _clamp(move5 / 0.20)
        price_score = _clamp((impulse_score * 0.55) + (trend_5m_score * 0.45))
    else:
        price_score = impulse_score

    if move2 != 0 and move3 != 0:
        if (move1 > 0 and move2 > 0 and move3 > 0):
            price_score = _clamp(price_score + 0.15)
        elif (move1 < 0 and move2 < 0 and move3 < 0):
            price_score = _clamp(price_score - 0.15)

    # Acceleration is only directional when current velocity is already
    # meaningful. This prevents a near-zero price move followed by a large
    # return change from manufacturing directional pressure.
    if abs(velocity_now) >= 0.03 and acceleration != 0:
        same_direction = (
            (velocity_now > 0 and acceleration > 0)
            or (velocity_now < 0 and acceleration < 0)
        )
        if same_direction:
            price_score = _clamp(
                price_score + (0.20 if velocity_now > 0 else -0.20)
            )

    # Compression / expansion using the existing minute observations.
    recent = prices[-4:]
    current_range_pct = (
        ((max(recent) - min(recent)) / latest) * 100.0
        if latest
        else 0.0
    )

    compression_active = False
    expanding = False
    previous_range_pct = 0.0

    if len(prices) >= 7:
        previous = prices[-7:-4]
        previous_mid = sum(previous) / len(previous)
        if previous_mid:
            previous_range_pct = (
                (max(previous) - min(previous)) / previous_mid
            ) * 100.0

            compression_active = previous_range_pct <= 0.12
            expanding = current_range_pct > previous_range_pct * 1.35

    base["compression"] = {
        "active": compression_active,
        "expanding": expanding,
        "range3mPct": round(current_range_pct, 4),
        "previousRange3mPct": round(previous_range_pct, 4),
    }

    # Existing OI/futures scorers are confirmations, not a second decision
    # engine. They receive smaller influence than the actual price impulse.
    oi = _clamp(float(oi_score))
    futures = _clamp(float(fut_score))

    score = _clamp(
        (price_score * 0.70)
        + (oi * 0.20)
        + (futures * 0.10)
    )

    direction = _direction_from_score(score)

    evidence: list[str] = []

    if abs(move3) >= 0.10:
        evidence.append("3m price impulse detected")

    if abs(acceleration) >= 0.03:
        evidence.append(
            "Upside acceleration" if acceleration > 0
            else "Downside acceleration"
        )

    if oi >= 0.15:
        evidence.append("5m OI velocity confirms upside")
    elif oi <= -0.15:
        evidence.append("5m OI velocity confirms downside")

    if futures >= 0.15:
        evidence.append("Futures signal confirms upside")
    elif futures <= -0.15:
        evidence.append("Futures signal confirms downside")

    price_vs_vwap_pct = 0.0
    if fut_ltp and fut_vwap:
        price_vs_vwap_pct = ((float(fut_ltp) - float(fut_vwap)) / float(fut_vwap)) * 100.0
        base["futures"]["priceVsVwapPct"] = round(price_vs_vwap_pct, 4)

        if price_vs_vwap_pct >= 0.05:
            evidence.append("Futures trading above VWAP")
        elif price_vs_vwap_pct <= -0.05:
            evidence.append("Futures trading below VWAP")

    if compression_active and expanding:
        evidence.append("Compression followed by range expansion")

    abs_score = abs(score)

    if abs_score >= 0.75 and abs(acceleration) >= 0.03:
        state = "MOVE"
    elif abs_score >= 0.55 and compression_active and expanding:
        state = "BREAKOUT_TRIGGER"
    elif abs_score >= 0.35:
        state = "PRESSURE_BUILDING"
    else:
        state = "NEUTRAL"

    # This is deliberately an evidence-normalisation score rather than a
    # calibrated probability. Cap below 100 until historical validation exists.
    probability = min(95, round(abs_score * 100))

    base.update(
        {
            "state": state,
            "direction": direction,
            "probability": probability,
            "score": round(score, 4),
            "evidence": evidence or ["No strong short-horizon pressure"],
        }
    )

    return base


def detect_coi_breakout(
    *,
    vel_df: Any,
    spot: float,
    strike_step: float,
    fut_ltp: float = 0.0,
    fut_vwap: float = 0.0,
    near_term_move_pct: float | None = None,
    session_move_pct: float = 0.0,
) -> dict[str, Any]:
    """Detect 15-minute COI short-covering breakout confirmed by VWAP and price.

    Bullish trigger: Call OI unwinding (ceDOI < 0) + Put OI building (peDOI > 0)
    near ATM while price expands upward above VWAP (when VWAP is available).
    Bearish trigger: Put OI unwinding (peDOI < 0) + Call OI building (ceDOI > 0)
    near ATM while price expands downward below VWAP.
    """
    neutral = {
        "available": False,
        "windowMinutes": 15,
        "state": "NEUTRAL",
        "direction": "NEUTRAL",
        "ceDelta15m": 0.0,
        "peDelta15m": 0.0,
        "ceLtpChg15mPct": None,
        "peLtpChg15mPct": None,
        "premiumConfirmed": None,
        "vwapSide": None,
        "vwapConfirmed": None,
        "detail": "15m COI history unavailable",
    }
    if vel_df is None or getattr(vel_df, "empty", True):
        return neutral
    if not spot or spot <= 0 or not strike_step or strike_step <= 0:
        return neutral

    if "window" not in vel_df.columns:
        return neutral
    w15 = vel_df[vel_df["window"] == 15]
    if w15.empty:
        return neutral

    band = max(float(strike_step) * 3.0, float(spot) * 0.01)
    near = w15[(w15["strike"] - float(spot)).abs() <= band]
    if len(near) < 2:
        return {**neutral, "detail": "Insufficient near-ATM strikes in 15m COI window"}

    ce_doi = float(near["ceDOI"].sum())
    pe_doi = float(near["peDOI"].sum())

    def _avg_premium_chg(col: str, weight_col: str) -> float | None:
        if col not in near.columns:
            return None
        pairs = []
        for row in near.to_dict("records"):
            raw = row.get(col)
            if raw is None:
                continue
            try:
                val = float(raw)
            except (TypeError, ValueError):
                continue
            if not (val == val):  # NaN check
                continue
            w = 1.0
            if weight_col in near.columns:
                try:
                    wv = float(row.get(weight_col) or 0.0)
                    if wv > 0:
                        w = wv
                except (TypeError, ValueError):
                    pass
            pairs.append((val, w))
        if not pairs:
            return None
        total_w = sum(w for _, w in pairs)
        return round(sum(v * w for v, w in pairs) / total_w, 3) if total_w > 0 else None

    ce_ltp_chg = _avg_premium_chg("ceLTPChangePct", "ceNow")
    pe_ltp_chg = _avg_premium_chg("peLTPChangePct", "peNow")

    vwap_side = None
    if fut_ltp and fut_vwap and fut_ltp > 0 and fut_vwap > 0:
        if fut_ltp > fut_vwap:
            vwap_side = "ABOVE"
        elif fut_ltp < fut_vwap:
            vwap_side = "BELOW"
        else:
            vwap_side = "AT"

    move_pct = float(near_term_move_pct) if near_term_move_pct is not None else float(session_move_pct or 0.0)

    state = "NEUTRAL"
    direction = "NEUTRAL"
    vwap_confirmed: bool | None = None
    premium_confirmed: bool | None = None
    detail = "No 15m COI short-covering divergence near ATM"

    if ce_doi < 0 < pe_doi and move_pct >= 0.05:
        vwap_confirmed = (vwap_side == "ABOVE") if vwap_side is not None else None
        premium_confirmed = (ce_ltp_chg > 0) if ce_ltp_chg is not None else None
        if vwap_side in (None, "ABOVE") and premium_confirmed in (None, True):
            state = "BULLISH_COI_BREAKOUT"
            direction = "UP"
            prem_note = f" · CE LTP {ce_ltp_chg:+.2f}%" if ce_ltp_chg is not None else ""
            detail = (
                f"15m CE unwinding ({ce_doi:,.0f}) + PE build ({pe_doi:+,.0f})"
                + (" above VWAP" if vwap_side == "ABOVE" else "")
                + prem_note
            )
        elif premium_confirmed is False:
            detail = f"15m CE unwinding with non-rising premium ({ce_ltp_chg:+.2f}%) — long unwinding, not short covering"
    elif pe_doi < 0 < ce_doi and move_pct <= -0.05:
        vwap_confirmed = (vwap_side == "BELOW") if vwap_side is not None else None
        premium_confirmed = (pe_ltp_chg > 0) if pe_ltp_chg is not None else None
        if vwap_side in (None, "BELOW") and premium_confirmed in (None, True):
            state = "BEARISH_COI_BREAKOUT"
            direction = "DOWN"
            prem_note = f" · PE LTP {pe_ltp_chg:+.2f}%" if pe_ltp_chg is not None else ""
            detail = (
                f"15m PE unwinding ({pe_doi:,.0f}) + CE build ({ce_doi:+,.0f})"
                + (" below VWAP" if vwap_side == "BELOW" else "")
                + prem_note
            )
        elif premium_confirmed is False:
            detail = f"15m PE unwinding with non-rising premium ({pe_ltp_chg:+.2f}%) — long unwinding, not short covering"

    return {
        "available": True,
        "windowMinutes": 15,
        "state": state,
        "direction": direction,
        "ceDelta15m": round(ce_doi, 2),
        "peDelta15m": round(pe_doi, 2),
        "ceLtpChg15mPct": ce_ltp_chg,
        "peLtpChg15mPct": pe_ltp_chg,
        "premiumConfirmed": premium_confirmed,
        "vwapSide": vwap_side,
        "vwapConfirmed": vwap_confirmed,
        "detail": detail,
    }
