"""Reusable direction scores for option positioning and market bias."""

from __future__ import annotations

import math

from decision.types import T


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

    if total_ce <= 0 or (ce_buy <= 0 and pe_buy <= 0):
        return raw, {
            "rawPcr": round(raw, 4),
            "effectivePcr": round(raw, 4),
            "ceBuyOi": round(ce_buy, 2),
            "peBuyOi": round(pe_buy, 2),
            "ceWriteOi": round(ce_write, 2),
            "peWriteOi": round(pe_write, 2),
            "adjusted": False,
        }

    bullish_oi = max(0.0, total_pe - pe_buy) + ce_buy
    bearish_oi = max(0.0, total_ce - ce_buy) + pe_buy
    if bearish_oi <= 0:
        eff = max(raw, T.PCR_BULL_EXTREME) if bullish_oi > 0 else raw
    else:
        eff = bullish_oi / bearish_oi
    return eff, {
        "rawPcr": round(raw, 4),
        "effectivePcr": round(eff, 4),
        "ceBuyOi": round(ce_buy, 2),
        "peBuyOi": round(pe_buy, 2),
        "ceWriteOi": round(ce_write, 2),
        "peWriteOi": round(pe_write, 2),
        "adjusted": True,
    }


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
