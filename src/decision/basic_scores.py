"""Reusable direction scores for option positioning and market bias."""

from __future__ import annotations

import math

from decision.types import T


def effective_pcr_from_legs(
    raw_pcr: float,
    total_ce: float,
    total_pe: float,
    ce_buy: float,
    pe_buy: float,
    *,
    ce_write: float = 0.0,
    pe_write: float = 0.0,
) -> tuple[float, dict]:
    """Reclassify today's CE/PE buying additions onto their true directional side."""
    if total_ce <= 0 or (ce_buy <= 0 and pe_buy <= 0):
        return raw_pcr, {
            "rawPcr": round(raw_pcr, 4),
            "effectivePcr": round(raw_pcr, 4),
            "ceBuyOi": round(ce_buy, 2),
            "peBuyOi": round(pe_buy, 2),
            "ceWriteOi": round(ce_write, 2),
            "peWriteOi": round(pe_write, 2),
            "adjusted": False,
        }

    bullish_oi = max(0.0, total_pe - pe_buy) + ce_buy
    bearish_oi = max(0.0, total_ce - ce_buy) + pe_buy
    if bearish_oi <= 0:
        eff = max(raw_pcr, T.PCR_BULL_EXTREME) if bullish_oi > 0 else raw_pcr
    else:
        eff = bullish_oi / bearish_oi
    return eff, {
        "rawPcr": round(raw_pcr, 4),
        "effectivePcr": round(eff, 4),
        "ceBuyOi": round(ce_buy, 2),
        "peBuyOi": round(pe_buy, 2),
        "ceWriteOi": round(ce_write, 2),
        "peWriteOi": round(pe_write, 2),
        "adjusted": True,
    }


def effective_pcr(total_pcr: float, master=None) -> tuple[float, dict]:
    """Adjust raw PCR so CE buying and PE buying count contrarily to writing.

    Raw ``PE_OI / CE_OI`` assumes all put OI is bullish PE writing and all
    call OI is bearish CE writing. When ``master`` classifies buildup legs:
    - CE ``Buying BuildUp`` adds to call OI (depressing raw PCR), yet is bullish.
    - PE ``Buying BuildUp`` adds to put OI (inflating raw PCR), yet is bearish.
    Reclassifying those buying additions onto their true directional side keeps
    CE/PE writing and CE/PE buying accounted consistently.
    """
    try:
        raw = float(total_pcr)
    except (TypeError, ValueError):
        raw = 0.0
    if not math.isfinite(raw) or raw <= 0:
        return 0.0, {"rawPcr": raw, "effectivePcr": raw, "adjusted": False}

    if master is None or getattr(master, "empty", True):
        return raw, {"rawPcr": round(raw, 4), "effectivePcr": round(raw, 4), "adjusted": False}

    cols = set(getattr(master, "columns", ()))
    if not {"ce_oi", "pe_oi", "ce_signal", "pe_signal"}.issubset(cols):
        return raw, {"rawPcr": round(raw, 4), "effectivePcr": round(raw, 4), "adjusted": False}

    has_ce_chg = "ce_oi_chg" in cols
    has_pe_chg = "pe_oi_chg" in cols
    total_ce = 0.0
    total_pe = 0.0
    ce_buy = 0.0
    pe_buy = 0.0
    ce_write = 0.0
    pe_write = 0.0

    for row in master.to_dict("records"):
        ce_oi = float(row.get("ce_oi") or 0.0)
        pe_oi = float(row.get("pe_oi") or 0.0)
        if ce_oi > 0:
            total_ce += ce_oi
        if pe_oi > 0:
            total_pe += pe_oi

        ce_sig = str(row.get("ce_signal") or "")
        pe_sig = str(row.get("pe_signal") or "")
        ce_chg = max(0.0, float(row.get("ce_oi_chg") or 0.0)) if has_ce_chg else max(0.0, ce_oi)
        pe_chg = max(0.0, float(row.get("pe_oi_chg") or 0.0)) if has_pe_chg else max(0.0, pe_oi)
        ce_leg_buy = min(max(0.0, ce_oi), ce_chg) if ce_oi > 0 else 0.0
        pe_leg_buy = min(max(0.0, pe_oi), pe_chg) if pe_oi > 0 else 0.0

        if "Buying" in ce_sig:
            ce_buy += ce_leg_buy
        elif "Writing" in ce_sig:
            ce_write += ce_leg_buy
        if "Buying" in pe_sig:
            pe_buy += pe_leg_buy
        elif "Writing" in pe_sig:
            pe_write += pe_leg_buy

    return effective_pcr_from_legs(
        raw, total_ce, total_pe, ce_buy, pe_buy,
        ce_write=ce_write, pe_write=pe_write,
    )


def score_pcr(pcr: float) -> float:
    """
    PCR = PE_OI / CE_OI (or buy/write-adjusted effective PCR)
    HIGH → put writers / call buyers dominant → BULLISH (+)
    LOW  → call writers / put buyers dominant → BEARISH (-)
    """
    if pcr >= T.PCR_BULL_EXTREME:
        return 1.0
    if pcr >= T.PCR_BULL:
        return 0.65
    if pcr <= T.PCR_BEAR_EXTREME:
        return -1.0
    if pcr <= T.PCR_BEAR:
        return -0.65
    return (pcr - 1.0) / (T.PCR_NEUTRAL_HI - 1.0) * 0.35


def score_engine_bias(bias_str: str) -> float:
    bias = bias_str.lower()
    if "strong bull" in bias:
        return 1.0
    if "bull" in bias:
        return 0.60
    if "strong bear" in bias:
        return -1.0
    if "bear" in bias:
        return -0.60
    return 0.0


def atm_proximity_weight(strike: float, spot: float, strike_step: float) -> float:
    """Decay smoothly from 1.0 at spot down to 0.25 across nearby strikes."""
    if strike_step <= 0 or spot <= 0:
        return 1.0
    dist_steps = abs(strike - spot) / strike_step
    return max(0.25, 1.0 - 0.30 * dist_steps)


def score_atm_bias_basket(
    master,
    spot: float,
    strike_step: float,
    fallback_bias: str = "",
) -> float:
    """Average combined_view over an ATM +/- 2-step basket so single-strike flips stay smooth."""
    if master is None or getattr(master, "empty", True):
        return score_engine_bias(fallback_bias)
    cols = set(getattr(master, "columns", ()))
    if not {"strike", "combined_view"}.issubset(cols):
        return score_engine_bias(fallback_bias)
    band = strike_step * 2 if strike_step > 0 else 0.0
    weighted_sum = 0.0
    weight_total = 0.0
    for row in master.to_dict("records"):
        try:
            strike = float(row.get("strike"))
        except (TypeError, ValueError):
            continue
        if not math.isfinite(strike) or strike <= 0:
            continue
        if spot > 0 and band > 0 and abs(strike - spot) > band:
            continue
        weight = atm_proximity_weight(strike, spot, strike_step)
        weighted_sum += weight * score_engine_bias(str(row.get("combined_view") or ""))
        weight_total += weight
    if weight_total <= 0:
        return score_engine_bias(fallback_bias)
    return round(max(-1.0, min(1.0, weighted_sum / weight_total)), 4)


_LTP_DIRECTION_NOISE_PCT = 0.25


def classify_oi_flow_direction(
    side: str,
    oi_delta: float,
    ltp_chg_pct: float | None = None,
    *,
    signal_label: str = "",
) -> tuple[str, float, str, str]:
    """Return (action, directional_multiplier, implication, severity) from OI + price change.

    Buying BuildUp (OI up + LTP up) and Short Covering carry option-buyer/covering
    direction rather than blindly assuming every OI increase is institutional writing.
    """
    side_up = str(side or "").upper()
    if oi_delta == 0 or side_up not in {"CE", "PE"}:
        return "Unchanged", 0.0, "no net change", "info"

    sig = str(signal_label or "").lower()
    pct = None
    if ltp_chg_pct is not None:
        try:
            val = float(ltp_chg_pct)
            if math.isfinite(val):
                pct = val
        except (TypeError, ValueError):
            pct = None

    if not sig and (pct is None or abs(pct) <= _LTP_DIRECTION_NOISE_PCT):
        return "Unknown", 0.0, "price change unavailable or within noise", "info"

    if oi_delta > 0:
        is_buying = "buying" in sig or (
            not sig and pct is not None and pct > _LTP_DIRECTION_NOISE_PCT
        )
        if is_buying:
            if side_up == "CE":
                return "Buying", 0.65, "demand building", "ok"
            return "Buying", -0.65, "hedging demand", "warn"
        if side_up == "CE":
            return "Writing", -1.0, "resistance building", "warn"
        return "Writing", 1.0, "support building", "ok"

    # oi_delta < 0
    is_covering = "covering" in sig or (
        not sig and pct is not None and pct > _LTP_DIRECTION_NOISE_PCT
    )
    is_unwinding = "unwinding" in sig or (
        not sig and pct is not None and pct < -_LTP_DIRECTION_NOISE_PCT
    )
    if is_covering:
        if side_up == "CE":
            return "Short Covering", 0.75, "resistance covering", "ok"
        return "Short Covering", -0.75, "support covering", "warn"
    if is_unwinding:
        if side_up == "CE":
            return "Long Unwinding", -0.25, "call unwinding", "warn"
        return "Long Unwinding", 0.25, "put unwinding", "ok"
    if side_up == "CE":
        return "Unwinding", 0.50, "resistance weakening", "ok"
    return "Unwinding", -0.50, "support weakening", "warn"
