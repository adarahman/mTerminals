"""
oi/quant_signals.py
-------------------
Specialized quantitative option-chain signals built strictly from data
already present in the live dashboard snapshot (no extra network calls):

1. ``compute_vix_straddle_comparison`` — India VIX (30-day implied move) vs.
   live ATM straddle pricing & Brenner-Subrahmanyam implied IV.
2. ``compute_round_number_anchoring`` — Psychological/round-number strike
   clustering ratio (round OI vs. adjacent non-round OI) and magnet proximity.
3. ``compute_expiry_stt_risk`` — 0DTE last-hour (14:30–15:30 IST) STT
   exercise-trap indicator and deep-ITM unwinding wave detection.
4. ``compute_margin_cascade_signal`` — Synchronized multi-strike OTM short-
   covering / unwinding paired with an IV/VIX spike (proxy for NSE SPAN +
   peak-margin liquidation cascades without requiring raw SPAN risk arrays).
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Mapping, Sequence
from zoneinfo import ZoneInfo

from execution.charges import NSE_OPTIONS_CHARGE_RATES
from market.instruments.strike_intervals import STRIKE_INTERVALS

__all__ = [
    "compute_vix_straddle_comparison",
    "compute_round_number_anchoring",
    "compute_expiry_stt_risk",
    "compute_margin_cascade_signal",
    "compute_physical_settlement_risk",
]

_IST = ZoneInfo("Asia/Kolkata")
_SQRT_2_OVER_PI = math.sqrt(2.0 / math.pi)
_SQRT_252 = math.sqrt(252.0)


def _num(value: Any, default: float | None = None) -> float | None:
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if math.isnan(parsed) or math.isinf(parsed):
        return default
    return parsed


def _strike_label(value: float) -> int | float:
    return int(round(value)) if abs(value - round(value)) < 1e-6 else round(value, 2)


# ---------------------------------------------------------------------------
# 1. India VIX vs. Live ATM Straddle Pricing
# ---------------------------------------------------------------------------

def compute_vix_straddle_comparison(
    *,
    spot: float,
    straddle: float,
    india_vix: float,
    dte: float,
    atm_iv: float | None = None,
) -> dict[str, Any] | None:
    """Compare live ATM straddle implied move against 30-day India VIX.

    Uses the Brenner-Subrahmanyam ATM straddle approximation:
        straddle / S ≈ sqrt(2 / π) * σ * sqrt(T)
    so the straddle's annualized implied volatility is:
        σ_straddle ≈ (straddle / S) / (sqrt(2 / π) * sqrt(T))

    Also compares the straddle percentage move directly to VIX scaled to the
    same calendar horizon (``VIX * sqrt(T)``) and reports India VIX's implied
    1-trading-day move (``VIX / sqrt(252)``).
    """
    spot_val = _num(spot, 0.0) or 0.0
    vix_val = _num(india_vix, 0.0) or 0.0
    straddle_val = _num(straddle, 0.0) or 0.0
    if spot_val <= 0.0 or vix_val <= 0.0 or straddle_val <= 0.0:
        return None

    # Use a 0.25-day floor (~1.5 trading hours) to avoid T -> 0 blowup on 0DTE.
    dte_raw = max(_num(dte, 0.0) or 0.0, 0.0)
    dte_used = max(dte_raw, 0.25)
    t_years = dte_used / 365.0
    sqrt_t = math.sqrt(t_years)

    vix_decimal = vix_val / 100.0
    vix_daily_pct = vix_val / _SQRT_252
    vix_horizon_pct = (vix_decimal * sqrt_t) * 100.0

    # Straddle % move and implied annualized vol (Brenner-Subrahmanyam).
    straddle_pct = (straddle_val / spot_val) * 100.0
    straddle_implied_iv = ((straddle_val / spot_val) / (_SQRT_2_OVER_PI * sqrt_t)) * 100.0
    # 1σ-equivalent move from VIX uses exact BS ATM straddle factor sqrt(2/π)
    # so straddle vs VIX is apples-to-apples rather than mixing 1σ and MAD.
    vix_expected_straddle_pct = vix_horizon_pct * _SQRT_2_OVER_PI
    straddle_vs_vix_pct = (
        ((straddle_pct - vix_expected_straddle_pct) / vix_expected_straddle_pct) * 100.0
        if vix_expected_straddle_pct > 0.0
        else 0.0
    )
    iv_to_vix_ratio = straddle_implied_iv / vix_val

    if iv_to_vix_ratio >= 1.15:
        regime = "Rich vs VIX"
        note = (
            "Near-term straddle prices larger volatility than 30d India VIX "
            "(event premium or 0DTE gamma bid)."
        )
    elif iv_to_vix_ratio <= 0.85:
        regime = "Cheap vs VIX"
        note = (
            "Near-term straddle prices smaller move than 30d India VIX "
            "(quiet near-term tape or term-structure contango)."
        )
    else:
        regime = "Aligned"
        note = "Near-term straddle pricing is broadly aligned with 30d India VIX."

    atm_iv_val = _num(atm_iv)
    atm_iv_vs_vix = round(atm_iv_val - vix_val, 2) if atm_iv_val and atm_iv_val > 0 else None

    return {
        "available": True,
        "vix": round(vix_val, 2),
        "vixDailyPct": round(vix_daily_pct, 2),
        "vixHorizonPct": round(vix_horizon_pct, 2),
        "vixExpectedStraddlePct": round(vix_expected_straddle_pct, 2),
        "straddle": round(straddle_val, 2),
        "straddlePct": round(straddle_pct, 2),
        "straddleImpliedIv": round(straddle_implied_iv, 2),
        "ivToVixRatio": round(iv_to_vix_ratio, 2),
        "straddleVsVixPct": round(straddle_vs_vix_pct, 1),
        "atmIvVsVix": atm_iv_vs_vix,
        "dteUsed": round(dte_used, 2),
        "regime": regime,
        "note": note,
    }


# ---------------------------------------------------------------------------
# 2. Behavioral & Psychological Strike Clustering (Round-Number Anchoring)
# ---------------------------------------------------------------------------

def _infer_strike_step(symbol: str, strikes: Sequence[float]) -> float:
    sym = (symbol or "").strip().upper()
    if sym in STRIKE_INTERVALS:
        return float(STRIKE_INTERVALS[sym])
    if len(strikes) >= 2:
        diffs = sorted(b - a for a, b in zip(strikes, strikes[1:]) if (b - a) > 0)
        if diffs:
            return float(diffs[0])
    return 50.0


def _round_tiers(symbol: str, step: float, spot: float) -> tuple[float, float]:
    """Return ``(minor_interval, major_interval)`` for psychological levels."""
    sym = (symbol or "").strip().upper()
    if sym in {"NIFTY", "FINNIFTY", "SENSEX50"}:
        return 500.0, 1000.0
    if sym in {"BANKNIFTY", "SENSEX", "BANKEX"}:
        return 1000.0, 5000.0
    if sym == "MIDCPNIFTY":
        return 250.0, 500.0
    # Dynamic fallback for individual F&O stocks / commodities.
    minor = max(step * 5.0, 1.0)
    major = max(step * 10.0, minor * 2.0)
    if spot >= 10000:
        major = max(major, 1000.0)
        minor = max(minor, 500.0)
    elif spot >= 1000:
        major = max(major, 100.0)
        minor = max(minor, 50.0)
    return minor, major


def compute_round_number_anchoring(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    symbol: str = "",
) -> dict[str, Any]:
    """Identify psychological round-number strikes and quantify OI clustering."""
    empty = {
        "available": False,
        "minorInterval": None,
        "majorInterval": None,
        "nearestRoundStrike": None,
        "nearestRoundTier": None,
        "distancePts": None,
        "distancePct": None,
        "inMagnetZone": False,
        "roundAbove": None,
        "roundBelow": None,
        "clusteringRatio": None,
        "roundOiSharePct": None,
        "flaggedStrikes": [],
    }
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return empty

    parsed: list[tuple[float, float, float, float]] = []
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0:
            continue
        ce_oi = max(_num(row.get("ceOI"), 0.0) or 0.0, 0.0)
        pe_oi = max(_num(row.get("peOI"), 0.0) or 0.0, 0.0)
        chg = abs(_num(row.get("ceChgOI"), 0.0) or 0.0) + abs(_num(row.get("peChgOI"), 0.0) or 0.0)
        parsed.append((k, ce_oi, pe_oi, chg))
    if not parsed:
        return empty

    parsed.sort(key=lambda item: item[0])
    strikes = [item[0] for item in parsed]
    step = _infer_strike_step(symbol, strikes)
    minor_iv, major_iv = _round_tiers(symbol, step, spot_val)

    def _tier_of(k: float) -> str | None:
        if major_iv > 0 and abs(k % major_iv) < 1e-6 or (major_iv > 0 and abs((k % major_iv) - major_iv) < 1e-6):
            return "major"
        if minor_iv > 0 and (abs(k % minor_iv) < 1e-6 or abs((k % minor_iv) - minor_iv) < 1e-6):
            return "minor"
        return None

    round_ois: list[float] = []
    other_ois: list[float] = []
    round_rows: list[dict[str, Any]] = []
    total_oi_all = 0.0
    total_oi_round = 0.0

    for k, ce_oi, pe_oi, chg in parsed:
        tot = ce_oi + pe_oi
        total_oi_all += tot
        tier = _tier_of(k)
        if tier is not None:
            round_ois.append(tot)
            total_oi_round += tot
            round_rows.append(
                {
                    "strike": _strike_label(k),
                    "tier": tier,
                    "ceOI": int(round(ce_oi)),
                    "peOI": int(round(pe_oi)),
                    "totalOI": int(round(tot)),
                    "absChgOI": int(round(chg)),
                    "distancePts": round(k - spot_val, 2),
                }
            )
        else:
            other_ois.append(tot)

    if not round_rows:
        return {
            **empty,
            "minorInterval": _strike_label(minor_iv),
            "majorInterval": _strike_label(major_iv),
        }

    nearest = min(round_rows, key=lambda r: abs(float(r["strike"]) - spot_val))
    nearest_k = float(nearest["strike"])
    dist_pts = round(nearest_k - spot_val, 2)
    dist_pct = round((abs(dist_pts) / spot_val) * 100.0, 2)
    magnet_thresh = max(step * 0.6, spot_val * 0.0025)
    in_magnet = abs(dist_pts) <= magnet_thresh

    above_cands = [float(r["strike"]) for r in round_rows if float(r["strike"]) >= spot_val]
    below_cands = [float(r["strike"]) for r in round_rows if float(r["strike"]) <= spot_val]
    round_above = _strike_label(min(above_cands)) if above_cands else None
    round_below = _strike_label(max(below_cands)) if below_cands else None

    avg_round = (sum(round_ois) / len(round_ois)) if round_ois else 0.0
    avg_other = (sum(other_ois) / len(other_ois)) if other_ois else 0.0
    clustering_ratio = round(avg_round / avg_other, 2) if avg_other > 0.0 else None
    round_oi_share_pct = round((total_oi_round / total_oi_all) * 100.0, 1) if total_oi_all > 0.0 else None

    flagged = sorted(round_rows, key=lambda r: r["totalOI"], reverse=True)[:5]

    return {
        "available": True,
        "minorInterval": _strike_label(minor_iv),
        "majorInterval": _strike_label(major_iv),
        "nearestRoundStrike": nearest["strike"],
        "nearestRoundTier": nearest["tier"],
        "distancePts": dist_pts,
        "distancePct": dist_pct,
        "inMagnetZone": in_magnet,
        "roundAbove": round_above,
        "roundBelow": round_below,
        "clusteringRatio": clustering_ratio,
        "roundOiSharePct": round_oi_share_pct,
        "flaggedStrikes": flagged,
    }


# ---------------------------------------------------------------------------
# 3. Expiry-Day 0DTE STT Trap & Deep-ITM Unwinding Wave
# ---------------------------------------------------------------------------

def compute_expiry_stt_risk(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    dte: float,
    lot_size: int = 1,
    now_ist: datetime | None = None,
) -> dict[str, Any]:
    """Detect expiry-day last-hour STT exercise risk and deep-ITM liquidation.

    On NSE index options, exercised ITM long contracts attract STT (Budget 2026
    revision: 0.15% in ``execution.charges.NSE_OPTIONS_CHARGE_RATES``), so the
    final hour of expiry (14:30–15:30 IST) often sees sharp unwinding waves in
    deep-ITM strikes.
    """
    dte_val = max(_num(dte, 0.0) or 0.0, 0.0)
    spot_val = _num(spot, 0.0) or 0.0
    stt_rate = float(NSE_OPTIONS_CHARGE_RATES.get("sttSellRate", 0.0015))
    clock = now_ist.astimezone(_IST) if (now_ist is not None and now_ist.tzinfo) else (
        now_ist.replace(tzinfo=_IST) if now_ist is not None else datetime.now(_IST)
    )
    minutes_ist = clock.hour * 60 + clock.minute
    is_expiry_day = dte_val <= 0.5
    # Market session final hour: 14:30 (870) to 15:35 (935) IST.
    in_last_hour = is_expiry_day and (870 <= minutes_ist <= 935)
    # Also activate if intraday fractional dte itself indicates <= ~65 min left.
    near_close_by_dte = 0.0 < dte_val <= 0.05
    last_hour_active = in_last_hour or near_close_by_dte

    deep_itm_ce_unwind = 0
    deep_itm_pe_unwind = 0
    deep_itm_ce_prev = 0.0
    deep_itm_pe_prev = 0.0
    unwind_strikes: list[dict[str, Any]] = []

    itm_threshold_pct = 0.01  # >= 1% ITM counts as "deep ITM" on 0DTE
    if spot_val > 0.0 and chain_rows:
        for row in chain_rows:
            k = _num(row.get("strike"))
            if k is None or k <= 0:
                continue
            ce_oi = max(_num(row.get("ceOI"), 0.0) or 0.0, 0.0)
            ce_chg = _num(row.get("ceChgOI"), 0.0) or 0.0
            pe_oi = max(_num(row.get("peOI"), 0.0) or 0.0, 0.0)
            pe_chg = _num(row.get("peChgOI"), 0.0) or 0.0

            # Deep-ITM Call: strike well below spot
            if k <= spot_val * (1.0 - itm_threshold_pct) and ce_oi >= 0:
                prev_ce = ce_oi - ce_chg
                if prev_ce > 0 and ce_chg < 0:
                    drop_pct = abs(ce_chg) / prev_ce * 100.0
                    deep_itm_ce_unwind += int(round(abs(ce_chg)))
                    deep_itm_ce_prev += prev_ce
                    if drop_pct >= 10.0:
                        unwind_strikes.append(
                            {
                                "strike": _strike_label(k),
                                "side": "CE",
                                "oiChg": int(round(ce_chg)),
                                "dropPct": round(drop_pct, 1),
                                "intrinsicEst": round(spot_val - k, 2),
                            }
                        )

            # Deep-ITM Put: strike well above spot
            if k >= spot_val * (1.0 + itm_threshold_pct) and pe_oi >= 0:
                prev_pe = pe_oi - pe_chg
                if prev_pe > 0 and pe_chg < 0:
                    drop_pct = abs(pe_chg) / prev_pe * 100.0
                    deep_itm_pe_unwind += int(round(abs(pe_chg)))
                    deep_itm_pe_prev += prev_pe
                    if drop_pct >= 10.0:
                        unwind_strikes.append(
                            {
                                "strike": _strike_label(k),
                                "side": "PE",
                                "oiChg": int(round(pe_chg)),
                                "dropPct": round(drop_pct, 1),
                                "intrinsicEst": round(k - spot_val, 2),
                            }
                        )

    ce_unwind_pct = round((deep_itm_ce_unwind / deep_itm_ce_prev) * 100.0, 1) if deep_itm_ce_prev > 0 else 0.0
    pe_unwind_pct = round((deep_itm_pe_unwind / deep_itm_pe_prev) * 100.0, 1) if deep_itm_pe_prev > 0 else 0.0
    liquidation_wave = is_expiry_day and (len(unwind_strikes) >= 2 or max(ce_unwind_pct, pe_unwind_pct) >= 15.0)

    # Per-lot STT estimate if a 1% ITM contract is left to exercise at settlement.
    est_stt_per_lot_1pct_itm = round(spot_val * itm_threshold_pct * max(int(lot_size or 1), 1) * stt_rate, 2) if spot_val > 0 else 0.0

    severity = "none"
    summary = "Not on expiry day."
    if last_hour_active and liquidation_wave:
        severity = "critical"
        summary = "0DTE final-hour STT trap active — deep-ITM liquidation wave detected. Square off long ITM legs before 15:30 IST."
    elif last_hour_active:
        severity = "high"
        summary = "0DTE final hour (14:30–15:30 IST) — close ITM long options to avoid exercise STT."
    elif is_expiry_day and liquidation_wave:
        severity = "watch"
        summary = "Expiry-day deep-ITM unwinding detected ahead of the final hour."
    elif is_expiry_day:
        severity = "low"
        summary = "0DTE active — monitor ITM legs before 14:30 IST to avoid exercise STT."

    unwind_strikes.sort(key=lambda item: item["dropPct"], reverse=True)

    return {
        "available": True,
        "isExpiryDay": is_expiry_day,
        "lastHourActive": last_hour_active,
        "liquidationWave": liquidation_wave,
        "severity": severity,
        "sttRatePct": round(stt_rate * 100.0, 3),
        "estSttPerLot1PctItm": est_stt_per_lot_1pct_itm,
        "deepItmCeUnwindOi": deep_itm_ce_unwind,
        "deepItmPeUnwindOi": deep_itm_pe_unwind,
        "deepItmCeUnwindPct": ce_unwind_pct,
        "deepItmPeUnwindPct": pe_unwind_pct,
        "unwindStrikes": unwind_strikes[:6],
        "summary": summary,
    }


# ---------------------------------------------------------------------------
# 4. Margin-Call Cascade Signature Detector
# ---------------------------------------------------------------------------

def compute_margin_cascade_signal(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    india_vix_chg_pct: float | None = None,
    min_unwind_strikes: int = 3,
    strike_drop_pct_threshold: float = 8.0,
    vix_spike_pct_threshold: float = 3.0,
) -> dict[str, Any]:
    """Detect synchronized multi-strike OTM unwinding paired with a VIX spike.

    Acts as an exchange-agnostic proxy for NSE SPAN + peak-margin liquidation
    cascades (where leveraged short option sellers cut OTM risk simultaneously).
    """
    spot_val = _num(spot, 0.0) or 0.0
    vix_chg = _num(india_vix_chg_pct, 0.0) or 0.0
    vix_spiking = vix_chg >= vix_spike_pct_threshold

    ce_hits: list[dict[str, Any]] = []
    pe_hits: list[dict[str, Any]] = []
    ce_unwind_total = 0.0
    ce_prev_total = 0.0
    pe_unwind_total = 0.0
    pe_prev_total = 0.0

    if spot_val > 0.0 and chain_rows:
        for row in chain_rows:
            k = _num(row.get("strike"))
            if k is None or k <= 0:
                continue

            # OTM Calls: strikes above spot
            if k > spot_val:
                ce_oi = max(_num(row.get("ceOI"), 0.0) or 0.0, 0.0)
                ce_chg = _num(row.get("ceChgOI"), 0.0) or 0.0
                prev_ce = ce_oi - ce_chg
                if prev_ce > 0 and ce_chg < 0:
                    drop_pct = (abs(ce_chg) / prev_ce) * 100.0
                    ce_unwind_total += abs(ce_chg)
                    ce_prev_total += prev_ce
                    if drop_pct >= strike_drop_pct_threshold:
                        ce_hits.append(
                            {
                                "strike": _strike_label(k),
                                "side": "CE",
                                "oiChg": int(round(ce_chg)),
                                "dropPct": round(drop_pct, 1),
                            }
                        )

            # OTM Puts: strikes below spot
            if k < spot_val:
                pe_oi = max(_num(row.get("peOI"), 0.0) or 0.0, 0.0)
                pe_chg = _num(row.get("peChgOI"), 0.0) or 0.0
                prev_pe = pe_oi - pe_chg
                if prev_pe > 0 and pe_chg < 0:
                    drop_pct = (abs(pe_chg) / prev_pe) * 100.0
                    pe_unwind_total += abs(pe_chg)
                    pe_prev_total += prev_pe
                    if drop_pct >= strike_drop_pct_threshold:
                        pe_hits.append(
                            {
                                "strike": _strike_label(k),
                                "side": "PE",
                                "oiChg": int(round(pe_chg)),
                                "dropPct": round(drop_pct, 1),
                            }
                        )

    ce_unwind_pct = round((ce_unwind_total / ce_prev_total) * 100.0, 1) if ce_prev_total > 0 else 0.0
    pe_unwind_pct = round((pe_unwind_total / pe_prev_total) * 100.0, 1) if pe_prev_total > 0 else 0.0
    ce_cascade = len(ce_hits) >= min_unwind_strikes
    pe_cascade = len(pe_hits) >= min_unwind_strikes

    if ce_cascade and pe_cascade:
        side = "BOTH"
    elif ce_cascade:
        side = "CE"
    elif pe_cascade:
        side = "PE"
    else:
        side = "NONE"

    unwinding_strikes = sorted(ce_hits + pe_hits, key=lambda x: x["dropPct"], reverse=True)[:8]
    active = side != "NONE" and vix_spiking
    watch = side != "NONE" and not vix_spiking

    if active and side == "BOTH":
        severity = "high"
        summary = (
            f"Margin cascade alert — simultaneous OTM CE ({len(ce_hits)}) & PE ({len(pe_hits)}) "
            f"unwinding with VIX {vix_chg:+.1f}%."
        )
    elif active:
        cnt = len(ce_hits) if side == "CE" else len(pe_hits)
        severity = "elevated"
        summary = (
            f"Potential {side} short-cover / margin squeeze — {cnt} OTM {side} strikes "
            f"unwinding with VIX {vix_chg:+.1f}%."
        )
    elif watch:
        cnt = len(ce_hits) if side == "CE" else (len(pe_hits) if side == "PE" else len(ce_hits) + len(pe_hits))
        severity = "watch"
        summary = (
            f"Multi-strike OTM unwinding ({side}: {cnt} strikes), "
            f"no VIX spike confirmation ({vix_chg:+.1f}%)."
        )
    else:
        severity = "normal"
        summary = "No synchronized OTM margin-cascade unwinding detected."

    return {
        "available": True,
        "active": active,
        "watch": watch,
        "severity": severity,
        "side": side,
        "vixChgPct": round(vix_chg, 2),
        "vixSpiking": vix_spiking,
        "ceUnwindCount": len(ce_hits),
        "peUnwindCount": len(pe_hits),
        "ceUnwindOi": int(round(ce_unwind_total)),
        "peUnwindOi": int(round(pe_unwind_total)),
        "ceUnwindPct": ce_unwind_pct,
        "peUnwindPct": pe_unwind_pct,
        "unwindingStrikes": unwinding_strikes,
        "summary": summary,
    }


# ---------------------------------------------------------------------------
# 5. NSE Single-Stock Physical Settlement Expiry-Week Alert
# ---------------------------------------------------------------------------

_INDEX_SYMBOLS = frozenset({
    "NIFTY", "NIFTY50", "NIFTY 50",
    "BANKNIFTY", "NIFTYBANK", "NIFTY BANK",
    "FINNIFTY", "NIFTY FIN SERVICE",
    "MIDCPNIFTY", "NIFTY MIDCAP SELECT",
    "NIFTYNXT50", "NIFTY NEXT 50",
    "SENSEX", "BANKEX", "SENSEX50",
})


def compute_physical_settlement_risk(
    *,
    symbol: str,
    dte: float,
) -> dict[str, Any]:
    """Flag single-stock NSE F&O contracts entering physical settlement week."""
    sym = (symbol or "").strip().upper()
    dte_val = max(_num(dte, 0.0) or 0.0, 0.0)
    is_stock_fno = bool(sym) and sym not in _INDEX_SYMBOLS and sym not in STRIKE_INTERVALS

    if not is_stock_fno:
        return {
            "available": True,
            "isStockFno": False,
            "active": False,
            "severity": "none",
            "dte": round(dte_val, 2),
            "summary": "Cash-settled index contract (no physical delivery).",
        }

    if dte_val <= 1.0:
        severity, active = "critical", True
        summary = f"Physical settlement imminent for {sym} ({dte_val:.1f}d left) — square off ITM stock options or hold full delivery margin."
    elif dte_val <= 2.0:
        severity, active = "high", True
        summary = f"Physical settlement high-risk window for {sym} ({dte_val:.1f}d left) — expect delivery-margin unwinding."
    elif dte_val <= 4.0:
        severity, active = "watch", True
        summary = f"Monthly physical-settlement week for {sym} ({dte_val:.1f}d left) — monitor ITM delivery margin."
    else:
        severity, active = "none", False
        summary = f"Outside {sym} physical-settlement week ({dte_val:.1f}d to expiry)."

    return {
        "available": True,
        "isStockFno": True,
        "active": active,
        "severity": severity,
        "dte": round(dte_val, 2),
        "summary": summary,
    }
