"""
oi/bedrock_metrics.py
---------------------
Practical retail-feed proxies for the bedrock quant layer:

1. ``compute_rough_vol_hurst`` — log-log ATM/25Δ skew power-law exponent α and
   implied Hurst proxy (H ≈ α + 0.5) across multi-expiry ``ivTermStructure``.
2. ``FlowToxicityTracker`` — snapshot-approximated equal-volume-bucket VPIN
   and Kyle's Lambda (price impact per unit signed volume).
3. ``detect_margin_relief_wings`` — ultra-deep OTM cheap-premium OI spikes
   co-occurring with near-ATM writing (probable SPAN margin-relief hedges).
4. ``compute_tick_friction_scan`` — ₹0.05 tick-size floor and spread-in-ticks
   friction scan across listed strikes.
"""

from __future__ import annotations

import math
from collections import deque
from typing import Any, Mapping, Sequence

import numpy as np

__all__ = [
    "compute_rough_vol_hurst",
    "FlowToxicityTracker",
    "detect_margin_relief_wings",
    "compute_tick_friction_scan",
    "compute_corporate_action_adjustment",
]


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


# ---------------------------------------------------------------------------
# 1. Rough Volatility — ATM / 25Δ Skew Power Law (ψ(τ) ∝ τ^α, H ≈ α + 0.5)
# ---------------------------------------------------------------------------

def compute_rough_vol_hurst(
    iv_term_structure: Sequence[Mapping[str, Any]] | None,
) -> dict[str, Any]:
    """Estimate skew power-law exponent α and implied Hurst proxy H from term skew."""
    empty: dict[str, Any] = {
        "available": False,
        "reason": "need_at_least_2_expiries_with_skew",
        "skewBasis": None,
        "expiriesUsed": 0,
        "skewPowerLawExp": None,
        "hurstProxy": None,
        "regime": "Unavailable",
    }
    if not iv_term_structure:
        return empty

    pts_25d: list[tuple[float, float]] = []
    pts_atm: list[tuple[float, float]] = []
    for pt in iv_term_structure:
        dte = _num(pt.get("dte"))
        if dte is None or dte < 0.0:
            continue
        tau = max(dte, 0.25) / 365.0
        w25 = _num(pt.get("wingSkew25d"))
        if w25 is not None and abs(w25) > 0.05:
            pts_25d.append((tau, abs(w25)))
        ce_iv = _num(pt.get("atmCeIV"))
        pe_iv = _num(pt.get("atmPeIV"))
        if ce_iv is not None and pe_iv is not None and abs(pe_iv - ce_iv) > 0.05:
            pts_atm.append((tau, abs(pe_iv - ce_iv)))

    if len(pts_25d) >= 2:
        pts, basis = pts_25d, "wingSkew25d"
    elif len(pts_atm) >= 2:
        pts, basis = pts_atm, "atmSkew"
    else:
        return empty

    # Ensure at least two distinct maturities.
    xs = np.array([math.log(p[0]) for p in pts], dtype=float)
    ys = np.array([math.log(p[1]) for p in pts], dtype=float)
    x_var = float(np.var(xs))
    if x_var <= 1e-8:
        return empty

    x_mean = float(np.mean(xs))
    y_mean = float(np.mean(ys))
    alpha = float(np.sum((xs - x_mean) * (ys - y_mean)) / np.sum((xs - x_mean) ** 2))
    hurst = max(0.01, min(0.99, alpha + 0.5))

    if hurst <= 0.25:
        regime = "Rough (Steep 0DTE Skew)"
    elif hurst <= 0.40:
        regime = "Mildly Rough"
    else:
        regime = "Smooth / Classical"

    return {
        "available": True,
        "reason": None,
        "skewBasis": basis,
        "expiriesUsed": len(pts),
        "skewPowerLawExp": round(alpha, 3),
        "hurstProxy": round(hurst, 3),
        "regime": regime,
    }


# ---------------------------------------------------------------------------
# 2. Flow Toxicity — VPIN & Kyle's Lambda (Snapshot-Approximated)
# ---------------------------------------------------------------------------

class FlowToxicityTracker:
    """Equal-volume-bucket VPIN and Kyle's Lambda from snapshot agg-flow deltas."""

    def __init__(self, *, bucket_volume: float = 5000.0, window_buckets: int = 10, max_lambda_pts: int = 30) -> None:
        self._bucket_vol = max(100.0, float(bucket_volume))
        self._window = max(3, int(window_buckets))
        self._max_lambda_pts = max(5, int(max_lambda_pts))
        self._state: dict[tuple[str, str], dict[str, Any]] = {}

    def update_and_score(
        self,
        symbol: str,
        expiry: str,
        spot: float,
        chain_rows: Sequence[Mapping[str, Any]],
    ) -> dict[str, Any]:
        empty: dict[str, Any] = {
            "available": False,
            "vpin": None,
            "toxicityRegime": "Unavailable",
            "kylesLambda": None,
            "bucketsReady": 0,
            "basis": "snapshot_approx",
        }
        spot_val = _num(spot, 0.0) or 0.0
        if spot_val <= 0.0 or not chain_rows:
            return empty

        buy_tot = 0.0
        sell_tot = 0.0
        has_any = False
        for row in chain_rows:
            for pfx in ("ce", "pe"):
                b = _num(row.get(f"{pfx}AggBuyVol"))
                s = _num(row.get(f"{pfx}AggSellVol"))
                if b is not None or s is not None:
                    has_any = True
                    buy_tot += max(b or 0.0, 0.0)
                    sell_tot += max(s or 0.0, 0.0)
        if not has_any:
            return empty

        key = ((symbol or "").upper(), str(expiry or ""))
        st = self._state.get(key)
        if st is None:
            st = {
                "prev_buy": buy_tot,
                "prev_sell": sell_tot,
                "prev_spot": spot_val,
                "cur_buy": 0.0,
                "cur_sell": 0.0,
                "buckets": deque(maxlen=self._window),
                "lambda_pts": deque(maxlen=self._max_lambda_pts),
            }
            self._state[key] = st
            return {**empty, "available": True, "toxicityRegime": "Warming Up"}

        db = max(0.0, buy_tot - st["prev_buy"])
        ds = max(0.0, sell_tot - st["prev_sell"])
        # Handle counter reset (new session)
        if buy_tot < st["prev_buy"] or sell_tot < st["prev_sell"]:
            st["prev_buy"], st["prev_sell"], st["prev_spot"] = buy_tot, sell_tot, spot_val
            st["cur_buy"] = st["cur_sell"] = 0.0
            st["buckets"].clear()
            st["lambda_pts"].clear()
            return {**empty, "available": True, "toxicityRegime": "Reset"}

        dspot = spot_val - st["prev_spot"]
        st["prev_buy"], st["prev_sell"], st["prev_spot"] = buy_tot, sell_tot, spot_val

        # Fill equal-volume buckets proportionally when large snapshots arrive.
        rem_b, rem_s = db, ds
        while (rem_b + rem_s) > 0.0:
            rem_tot = rem_b + rem_s
            need = max(0.0, self._bucket_vol - (st["cur_buy"] + st["cur_sell"]))
            take = min(rem_tot, need)
            share_b = rem_b / rem_tot
            st["cur_buy"] += take * share_b
            st["cur_sell"] += take * (1.0 - share_b)
            rem_b -= take * share_b
            rem_s -= take * (1.0 - share_b)
            if (st["cur_buy"] + st["cur_sell"]) >= self._bucket_vol - 1e-6:
                imbalance = abs(st["cur_buy"] - st["cur_sell"]) / self._bucket_vol
                st["buckets"].append(imbalance)
                st["cur_buy"] = st["cur_sell"] = 0.0

        signed_vol = db - ds
        if abs(signed_vol) >= 1.0:
            st["lambda_pts"].append((abs(dspot), abs(signed_vol)))

        buckets_ready = len(st["buckets"])
        vpin = round(float(np.mean(list(st["buckets"]))), 3) if buckets_ready > 0 else None
        if vpin is None:
            # Partial-bucket live fallback so users see early toxicity immediately.
            cur_tot = st["cur_buy"] + st["cur_sell"]
            if cur_tot >= self._bucket_vol * 0.25:
                vpin = round(abs(st["cur_buy"] - st["cur_sell"]) / cur_tot, 3)

        if vpin is None:
            regime = "Warming Up"
        elif vpin >= 0.70:
            regime = "High Toxicity"
        elif vpin >= 0.45:
            regime = "Elevated"
        else:
            regime = "Normal"

        # Kyle's Lambda: spot pts moved per 1,000 units of net signed volume.
        if st["lambda_pts"]:
            num_sum = sum(p for p, _ in st["lambda_pts"])
            den_sum = sum(v for _, v in st["lambda_pts"])
            kyles = round((num_sum / den_sum) * 1000.0, 4) if den_sum > 0 else None
        else:
            kyles = None

        return {
            "available": True,
            "vpin": vpin,
            "toxicityRegime": regime,
            "kylesLambda": kyles,
            "bucketsReady": buckets_ready,
            "basis": "snapshot_approx",
        }


# ---------------------------------------------------------------------------
# 3. SPAN Margin-Relief Tail-Wing Buying Detector
# ---------------------------------------------------------------------------

def detect_margin_relief_wings(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    min_otm_pct: float = 0.04,
    max_premium_pct: float = 0.005,
    min_oi_chg_pct: float = 10.0,
) -> dict[str, Any]:
    """Flag ultra-deep OTM cheap-premium OI spikes alongside near-ATM writing."""
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return {
            "available": False,
            "active": False,
            "nearAtmWriting": False,
            "wingCount": 0,
            "wings": [],
            "summary": "No chain data for tail-wing margin-relief scan.",
        }

    prem_cap = max(15.0, spot_val * max_premium_pct)
    near_atm_oi_add = 0.0
    wings: list[dict[str, Any]] = []

    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        dist_pct = abs(k - spot_val) / spot_val
        ce_oi = max(_num(row.get("ceOI"), 0.0) or 0.0, 0.0)
        pe_oi = max(_num(row.get("peOI"), 0.0) or 0.0, 0.0)
        ce_chg = _num(row.get("ceChgOI"), 0.0) or 0.0
        pe_chg = _num(row.get("peChgOI"), 0.0) or 0.0

        if dist_pct <= 0.02:
            near_atm_oi_add += max(ce_chg, 0.0) + max(pe_chg, 0.0)
            continue

        if dist_pct < min_otm_pct:
            continue

        if k < spot_val:
            ltp = _num(row.get("peLTP"), 0.0) or 0.0
            prev_oi = pe_oi - pe_chg
            if 0.0 < ltp <= prem_cap and pe_chg > 0.0 and prev_oi > 0.0:
                pct = (pe_chg / prev_oi) * 100.0
                if pct >= min_oi_chg_pct:
                    wings.append(
                        {
                            "strike": round(k, 2),
                            "side": "PE",
                            "ltp": round(ltp, 2),
                            "oiChg": int(round(pe_chg)),
                            "oiChgPct": round(pct, 1),
                            "distPct": round(dist_pct * 100.0, 1),
                        }
                    )
        else:
            ltp = _num(row.get("ceLTP"), 0.0) or 0.0
            prev_oi = ce_oi - ce_chg
            if 0.0 < ltp <= prem_cap and ce_chg > 0.0 and prev_oi > 0.0:
                pct = (ce_chg / prev_oi) * 100.0
                if pct >= min_oi_chg_pct:
                    wings.append(
                        {
                            "strike": round(k, 2),
                            "side": "CE",
                            "ltp": round(ltp, 2),
                            "oiChg": int(round(ce_chg)),
                            "oiChgPct": round(pct, 1),
                            "distPct": round(dist_pct * 100.0, 1),
                        }
                    )

    wings.sort(key=lambda item: item["oiChgPct"], reverse=True)
    near_atm_writing = near_atm_oi_add > 0.0
    active = bool(wings and near_atm_writing)
    if active:
        top = wings[0]
        summary = (
            f"Probable SPAN margin-relief wing buying: {len(wings)} deep-OTM cheap leg(s) "
            f"(top {top['strike']:g} {top['side']} ₹{top['ltp']:.2f}, +{top['oiChgPct']:.0f}% OI) "
            f"alongside ATM writing."
        )
    elif wings:
        summary = f"{len(wings)} deep-OTM cheap leg(s) adding OI without matching ATM writing."
    else:
        summary = "No tail-wing margin-relief buying footprint detected."

    return {
        "available": True,
        "active": active,
        "nearAtmWriting": near_atm_writing,
        "wingCount": len(wings),
        "wings": wings[:5],
        "summary": summary,
    }


# ---------------------------------------------------------------------------
# 4. Tick-Size & Granularity Friction Scan (₹0.05 tick floor)
# ---------------------------------------------------------------------------

def compute_tick_friction_scan(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    tick_size: float = 0.05,
    high_friction_pct: float = 5.0,
) -> dict[str, Any]:
    """Measure tick-size floor cost and spread-in-ticks across listed options."""
    if not chain_rows or tick_size <= 0.0:
        return {
            "available": False,
            "tickSize": tick_size,
            "medianTickFloorPct": None,
            "highFrictionCount": 0,
            "tickBoundCount": 0,
            "worstLegs": [],
        }

    tick_floors: list[float] = []
    high_friction = 0
    tick_bound = 0
    worst: list[dict[str, Any]] = []

    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        for side, pfx in (("CE", "ce"), ("PE", "pe")):
            ltp = _num(row.get(f"{pfx}LTP"), 0.0) or 0.0
            bid = _num(row.get(f"{pfx}Bid"))
            ask = _num(row.get(f"{pfx}Ask"))
            ref_px = ltp if ltp > 0.0 else (0.5 * (bid + ask) if (bid and ask and ask >= bid > 0.0) else 0.0)
            if ref_px <= 0.0:
                continue

            floor_pct = (tick_size / ref_px) * 100.0
            tick_floors.append(floor_pct)
            spread_ticks = None
            spread_pct = None
            if bid is not None and ask is not None and ask >= bid > 0.0:
                mid = 0.5 * (bid + ask)
                spread_ticks = int(round((ask - bid) / tick_size))
                spread_pct = ((ask - bid) / mid) * 100.0 if mid > 0 else None
                if spread_ticks <= 2:
                    tick_bound += 1

            eff_cost = spread_pct if spread_pct is not None else floor_pct
            if eff_cost >= high_friction_pct:
                high_friction += 1
                worst.append(
                    {
                        "strike": round(k, 2),
                        "side": side,
                        "ltp": round(ref_px, 2),
                        "tickFloorPct": round(floor_pct, 1),
                        "spreadPct": round(spread_pct, 1) if spread_pct is not None else None,
                        "spreadTicks": spread_ticks,
                    }
                )

    if not tick_floors:
        return {
            "available": False,
            "tickSize": tick_size,
            "medianTickFloorPct": None,
            "highFrictionCount": 0,
            "tickBoundCount": 0,
            "worstLegs": [],
        }

    worst.sort(key=lambda item: (item["spreadPct"] if item["spreadPct"] is not None else item["tickFloorPct"]), reverse=True)
    return {
        "available": True,
        "tickSize": tick_size,
        "medianTickFloorPct": round(float(np.median(tick_floors)), 2),
        "highFrictionCount": high_friction,
        "tickBoundCount": tick_bound,
        "worstLegs": worst[:5],
    }


# ---------------------------------------------------------------------------
# 5. NSE Corporate Action Adjustment Factor Helper
# ---------------------------------------------------------------------------

def compute_corporate_action_adjustment(
    *,
    strike: float,
    lot_size: int,
    base_price: float | None = None,
    dividend: float | None = None,
    bonus_ratio: tuple[int, int] | None = None,
    split_face_values: tuple[float, float] | None = None,
) -> dict[str, Any]:
    """Compute NSE F&O strike and lot-size adjustments via Adjustment Factor (AF).

    - Extraordinary dividend (≥ 2% of ``base_price``): AF = (P - D) / P
    - Bonus ``(new_shares, held_shares)``: AF = held / (held + new)
    - Split ``(old_fv, new_fv)``: AF = new_fv / old_fv
    """
    strike_val = _num(strike, 0.0) or 0.0
    lot_val = max(int(lot_size or 1), 1)
    if strike_val <= 0.0:
        return {
            "applicable": False,
            "actionType": "none",
            "adjustmentFactor": 1.0,
            "adjustedStrike": strike_val,
            "adjustedLotSize": lot_val,
            "note": "Invalid strike price.",
        }

    af = 1.0
    action_type = "none"
    note = "No qualifying NSE adjustment."

    if split_face_values is not None:
        old_fv, new_fv = float(split_face_values[0]), float(split_face_values[1])
        if old_fv > 0.0 and 0.0 < new_fv < old_fv:
            af = new_fv / old_fv
            action_type = "split"
            note = f"Split {old_fv:g} -> {new_fv:g}; AF = {af:.6f}."
    elif bonus_ratio is not None:
        new_shares, held_shares = float(bonus_ratio[0]), float(bonus_ratio[1])
        if new_shares > 0.0 and held_shares > 0.0:
            af = held_shares / (held_shares + new_shares)
            action_type = "bonus"
            note = f"Bonus {new_shares:g}:{held_shares:g}; AF = {af:.6f}."
    elif dividend is not None and base_price is not None:
        p = float(base_price)
        d = float(dividend)
        if p > 0.0 and d > 0.0:
            if d >= 0.02 * p:
                af = (p - d) / p
                action_type = "extraordinary_dividend"
                note = f"Dividend ₹{d:.2f} is {d / p * 100.0:.2f}% of ₹{p:.2f} (≥2% NSE threshold); AF = {af:.6f}."
            else:
                note = f"Ordinary dividend ₹{d:.2f} ({d / p * 100.0:.2f}% < 2% NSE threshold); no strike adjustment."

    applicable = action_type != "none" and 0.0 < af < 1.0
    adj_strike = round(strike_val * af, 2) if applicable else strike_val
    adj_lot = int(round(lot_val / af)) if applicable else lot_val
    return {
        "applicable": applicable,
        "actionType": action_type,
        "adjustmentFactor": round(af, 6),
        "adjustedStrike": adj_strike,
        "adjustedLotSize": adj_lot,
        "note": note,
    }
