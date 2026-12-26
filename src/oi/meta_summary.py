"""
oi/meta_summary.py
------------------
Distills 30+ quantitative option-chain metrics into a single calm
**Primary Hypothesis** plus a **Goodhart / Crowded-Signal Trap** warning,
fighting information-overload paralysis while keeping deep metrics accessible.
"""

from __future__ import annotations

from typing import Any, Mapping

__all__ = ["compute_meta_hypothesis"]


def _num(value: Any, default: float | None = None) -> float | None:
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed == parsed else default


def compute_meta_hypothesis(
    *,
    atm_iv: float | None = None,
    hv30: float | None = None,
    pcr_contrarian: str = "",
    gex_summary: Mapping[str, Any] | None = None,
    vix_straddle: Mapping[str, Any] | None = None,
    round_number_anchors: Mapping[str, Any] | None = None,
    expiry_stt_risk: Mapping[str, Any] | None = None,
    margin_cascade: Mapping[str, Any] | None = None,
    implied_distribution: Mapping[str, Any] | None = None,
    flow_toxicity: Mapping[str, Any] | None = None,
    surface_pca: Mapping[str, Any] | None = None,
    dispersion: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Return one primary hypothesis, alert count, and crowded-trap indicator."""
    gs = gex_summary if isinstance(gex_summary, Mapping) else {}
    vs = vix_straddle if isinstance(vix_straddle, Mapping) else {}
    rna = round_number_anchors if isinstance(round_number_anchors, Mapping) else {}
    stt = expiry_stt_risk if isinstance(expiry_stt_risk, Mapping) else {}
    mc = margin_cascade if isinstance(margin_cascade, Mapping) else {}
    rnd = implied_distribution if isinstance(implied_distribution, Mapping) else {}
    tox = flow_toxicity if isinstance(flow_toxicity, Mapping) else {}
    pca = surface_pca if isinstance(surface_pca, Mapping) else {}
    disp = dispersion if isinstance(dispersion, Mapping) else {}

    # Count crowded retail-consensus signals (Goodhart / squeeze risk).
    crowding_cues: list[str] = []
    pcr_c = str(pcr_contrarian or "").strip().lower()
    if pcr_c and pcr_c not in {"normal", "neutral", "balanced"}:
        crowding_cues.append(f"Extreme PCR ({pcr_contrarian})")
    if rna.get("inMagnetZone"):
        crowding_cues.append(f"Round magnet ({rna.get('nearestRoundStrike')})")
    if gs.get("pinActive"):
        crowding_cues.append(f"Gamma pin ({gs.get('pinStrike')})")
    crowded_trap = len(crowding_cues) >= 2

    # Track active high-priority alerts for the collapsed Quant Lab badge.
    alerts: list[str] = []
    if stt.get("lastHourActive") or stt.get("liquidationWave"):
        alerts.append("0DTE STT")
    if mc.get("active"):
        alerts.append("Margin Cascade")
    if rnd.get("isBimodal"):
        alerts.append("Bimodal RND")
    if tox.get("toxicityRegime") == "High Toxicity":
        alerts.append("High VPIN")
    if pca.get("regimeShift"):
        alerts.append(f"PCA {pca.get('dominantFactor') or 'Shift'}")

    iv_val = _num(atm_iv)
    hv_val = _num(hv30)
    iv_vs_hv = (iv_val - hv_val) if (iv_val is not None and hv_val is not None and iv_val > 0 and hv_val > 0) else None
    ratio_vix = _num(vs.get("ivToVixRatio"))

    if mc.get("active") or tox.get("toxicityRegime") == "High Toxicity":
        hypothesis = "Squeeze / Toxicity Risk"
        tone = "bear"
        rationale = "Forced unwinding or high-toxicity flow dominates — favor defined risk and widen stops."
    elif rnd.get("isBimodal") or (ratio_vix is not None and ratio_vix >= 1.25):
        hypothesis = "Event / Bimodal Move"
        tone = "warn"
        rationale = "Chain prices jump/event risk beyond 30d VIX — avoid unhedged short gamma."
    elif stt.get("lastHourActive") or (gs.get("pinActive") and rna.get("inMagnetZone")):
        hypothesis = "0DTE Pin / Decay"
        tone = "warn"
        rationale = "Expiry-day pin/STT dynamics dominate — watch ITM legs and late-hour unwinds."
    elif disp.get("regime") == "Stocks Rich (Dispersion Pin)" or (iv_vs_hv is not None and iv_vs_hv >= 2.0):
        hypothesis = "Vol Rich (Defined-Risk Short Vol)"
        tone = "bull"
        rationale = "Implied volatility sits rich vs realized/constituents — short-premium spreads hold edge."
    elif (ratio_vix is not None and ratio_vix <= 0.75) or (iv_vs_hv is not None and iv_vs_hv <= -2.0):
        hypothesis = "Vol Cheap (Long Convexity)"
        tone = "info"
        rationale = "Options look cheap vs realized/30d VIX — debit spreads or long convexity favored."
    else:
        hypothesis = "Balanced / No Strong Vol Edge"
        tone = "neutral"
        rationale = "No extreme volatility or flow dislocation — trade price structure and key levels."

    return {
        "available": True,
        "hypothesis": hypothesis,
        "tone": tone,
        "rationale": rationale,
        "crowdedTrap": crowded_trap,
        "crowdingCues": crowding_cues,
        "alertCount": len(alerts),
        "alerts": alerts,
    }
