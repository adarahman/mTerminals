"""
oi/surface_checks.py
--------------------
Static no-arbitrage scans, sticky-strike vs. sticky-delta regime tracking,
and 4-leg box-spread implied risk-free financing rate estimation.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np

from oi.pricing import ANNUAL_RISK_FREE_RATE

__all__ = [
    "scan_static_arbitrage",
    "StickyRegimeTracker",
    "compute_box_spread_rate",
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


def _option_px(row: Mapping[str, Any], side: str) -> tuple[float | None, str]:
    bid = _num(row.get(f"{side}Bid"))
    ask = _num(row.get(f"{side}Ask"))
    if bid is not None and ask is not None and ask >= bid > 0.0:
        return 0.5 * (bid + ask), "mid"
    ltp = _num(row.get(f"{side}LTP"))
    if ltp is not None and ltp > 0.0:
        return ltp, "ltp"
    return None, "none"


def scan_static_arbitrage(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    iv_term_structure: Sequence[Mapping[str, Any]] | None = None,
    min_butterfly_violation: float = 0.50,
    min_calendar_var_drop: float = 1e-4,
) -> dict[str, Any]:
    """Scan option prices for discrete butterfly and calendar arbitrage."""
    by_strike: list[tuple[float, float | None, float | None]] = []
    for row in chain_rows or ():
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        ce_px, _ = _option_px(row, "ce")
        pe_px, _ = _option_px(row, "pe")
        by_strike.append((k, ce_px, pe_px))
    by_strike.sort(key=lambda item: item[0])

    butterfly_violations: list[dict[str, Any]] = []
    for idx_side, label in ((1, "CE"), (2, "PE")):
        pts = [(k, vals[idx_side - 1]) for k, *vals in by_strike if vals[idx_side - 1] is not None]
        for i in range(1, len(pts) - 1):
            k1, p1 = pts[i - 1]
            k2, p2 = pts[i]
            k3, p3 = pts[i + 1]
            if k3 <= k1 or k2 <= k1 or k3 <= k2:
                continue
            # Convexity condition for arbitrary strike spacing.
            w1 = (k3 - k2) / (k3 - k1)
            w3 = (k2 - k1) / (k3 - k1)
            fly_val = (w1 * p1) + (w3 * p3) - p2
            if fly_val < -min_butterfly_violation:
                butterfly_violations.append(
                    {
                        "side": label,
                        "strikes": [round(k1, 2), round(k2, 2), round(k3, 2)],
                        "centerStrike": round(k2, 2),
                        "butterflyValue": round(fly_val, 2),
                    }
                )

    butterfly_violations.sort(key=lambda item: item["butterflyValue"])

    calendar_violations: list[dict[str, Any]] = []
    term_pts = []
    for pt in iv_term_structure or ():
        dte = _num(pt.get("dte"))
        iv = _num(pt.get("atmIV"))
        if dte is None or iv is None or dte <= 0.0 or iv <= 0.0:
            continue
        iv_dec = iv / 100.0 if iv > 1.5 else iv
        total_var = (iv_dec * iv_dec) * (dte / 365.0)
        term_pts.append((dte, str(pt.get("expiry") or ""), iv_dec * 100.0, total_var))
    term_pts.sort(key=lambda item: item[0])

    for i in range(len(term_pts) - 1):
        d1, e1, iv1, v1 = term_pts[i]
        d2, e2, iv2, v2 = term_pts[i + 1]
        if d2 > d1 and v2 < (v1 - min_calendar_var_drop):
            calendar_violations.append(
                {
                    "nearExpiry": e1,
                    "farExpiry": e2,
                    "nearDte": round(d1, 2),
                    "farDte": round(d2, 2),
                    "nearIv": round(iv1, 2),
                    "farIv": round(iv2, 2),
                    "varianceDrop": round(v2 - v1, 6),
                }
            )

    total_flags = len(butterfly_violations) + len(calendar_violations)
    status = "Arbitrage Flag" if total_flags > 0 else "No Arbitrage"
    return {
        "available": len(by_strike) >= 3,
        "status": status,
        "butterflyCount": len(butterfly_violations),
        "calendarCount": len(calendar_violations),
        "butterflyViolations": butterfly_violations[:5],
        "calendarViolations": calendar_violations[:3],
    }


class StickyRegimeTracker:
    """Classify sticky-strike vs. sticky-delta IV shifts as spot moves."""

    def __init__(self, *, min_spot_move_pct: float = 0.001) -> None:
        self._min_spot_move_pct = min_spot_move_pct
        self._baseline: dict[tuple[str, str], dict[str, Any]] = {}

    def _extract_curve(self, chain_rows: Sequence[Mapping[str, Any]], spot: float) -> tuple[dict[float, float], list[tuple[float, float]]]:
        by_strike: dict[float, float] = {}
        by_moneyness: list[tuple[float, float]] = []
        for row in chain_rows:
            k = _num(row.get("strike"))
            if k is None or k <= 0.0:
                continue
            ce_iv = _num(row.get("ceIV"))
            pe_iv = _num(row.get("peIV"))
            vals = [v for v in (ce_iv, pe_iv) if v is not None and 0.5 <= v <= 200.0]
            if not vals:
                continue
            iv = sum(vals) / len(vals)
            by_strike[k] = iv
            by_moneyness.append((math.log(k / spot), iv))
        by_moneyness.sort(key=lambda item: item[0])
        return by_strike, by_moneyness

    def update_and_classify(
        self,
        symbol: str,
        expiry: str,
        spot: float,
        chain_rows: Sequence[Mapping[str, Any]],
    ) -> dict[str, Any]:
        spot_val = _num(spot, 0.0) or 0.0
        if spot_val <= 0.0 or not chain_rows:
            return {
                "available": False,
                "regime": "Unavailable",
                "stickyStrikeErr": None,
                "stickyDeltaErr": None,
                "spotMovePct": None,
                "strikesCompared": 0,
            }
        key = ((symbol or "").upper(), str(expiry or ""))
        curr_strike, curr_mny = self._extract_curve(chain_rows, spot_val)
        if len(curr_strike) < 3:
            return {
                "available": False,
                "regime": "Unavailable",
                "stickyStrikeErr": None,
                "stickyDeltaErr": None,
                "spotMovePct": None,
                "strikesCompared": len(curr_strike),
            }

        prev = self._baseline.get(key)
        if prev is None:
            self._baseline[key] = {"spot": spot_val, "strike": curr_strike, "mny": curr_mny}
            return {
                "available": True,
                "regime": "Warming Up",
                "stickyStrikeErr": None,
                "stickyDeltaErr": None,
                "spotMovePct": 0.0,
                "strikesCompared": 0,
            }

        move_pct = (spot_val - prev["spot"]) / prev["spot"]
        if abs(move_pct) < self._min_spot_move_pct:
            return {
                "available": True,
                "regime": prev.get("lastRegime", "Waiting for Spot Move"),
                "stickyStrikeErr": prev.get("lastStrikeErr"),
                "stickyDeltaErr": prev.get("lastDeltaErr"),
                "spotMovePct": round(move_pct * 100.0, 3),
                "strikesCompared": prev.get("lastCount", 0),
            }

        common_strikes = sorted(set(prev["strike"]) & set(curr_strike))
        if len(common_strikes) < 3:
            self._baseline[key] = {"spot": spot_val, "strike": curr_strike, "mny": curr_mny}
            return {
                "available": True,
                "regime": "Warming Up",
                "stickyStrikeErr": None,
                "stickyDeltaErr": None,
                "spotMovePct": round(move_pct * 100.0, 3),
                "strikesCompared": len(common_strikes),
            }

        ss_err = sum(abs(curr_strike[k] - prev["strike"][k]) for k in common_strikes) / len(common_strikes)

        prev_m_x = np.array([p[0] for p in prev["mny"]], dtype=float)
        prev_m_y = np.array([p[1] for p in prev["mny"]], dtype=float)
        sd_diffs = []
        for m, iv in curr_mny:
            if prev_m_x[0] <= m <= prev_m_x[-1]:
                interp_iv = float(np.interp(m, prev_m_x, prev_m_y))
                sd_diffs.append(abs(iv - interp_iv))
        if not sd_diffs:
            self._baseline[key] = {"spot": spot_val, "strike": curr_strike, "mny": curr_mny}
            return {
                "available": True,
                "regime": "Warming Up",
                "stickyStrikeErr": round(ss_err, 3),
                "stickyDeltaErr": None,
                "spotMovePct": round(move_pct * 100.0, 3),
                "strikesCompared": len(common_strikes),
            }
        sd_err = sum(sd_diffs) / len(sd_diffs)

        if ss_err < sd_err * 0.8:
            regime = "Sticky-Strike"
        elif sd_err < ss_err * 0.8:
            regime = "Sticky-Delta"
        else:
            regime = "Hybrid"

        self._baseline[key] = {
            "spot": spot_val,
            "strike": curr_strike,
            "mny": curr_mny,
            "lastRegime": regime,
            "lastStrikeErr": round(ss_err, 3),
            "lastDeltaErr": round(sd_err, 3),
            "lastCount": len(common_strikes),
        }
        return {
            "available": True,
            "regime": regime,
            "stickyStrikeErr": round(ss_err, 3),
            "stickyDeltaErr": round(sd_err, 3),
            "spotMovePct": round(move_pct * 100.0, 3),
            "strikesCompared": len(common_strikes),
        }


def compute_box_spread_rate(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    dte: float,
    risk_free_rate: float = ANNUAL_RISK_FREE_RATE,
    max_pairs: int = 8,
) -> dict[str, Any]:
    """Estimate implied annualized financing rate from 4-leg box spreads."""
    empty: dict[str, Any] = {
        "available": False,
        "impliedRatePct": None,
        "benchmarkRatePct": round(float(risk_free_rate) * 100.0, 2),
        "spreadBps": None,
        "pairsUsed": 0,
        "priceBasis": "unavailable",
    }
    spot_val = _num(spot, 0.0) or 0.0
    dte_val = max(_num(dte, 0.0) or 0.0, 0.0)
    if spot_val <= 0.0 or dte_val < 1.0 or not chain_rows:
        return empty
    t_years = dte_val / 365.0

    # Collect paired strikes near ATM (within ±4%).
    paired: list[tuple[float, float, float, str]] = []
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0 or abs(k - spot_val) > spot_val * 0.04:
            continue
        ce_px, ce_b = _option_px(row, "ce")
        pe_px, pe_b = _option_px(row, "pe")
        if ce_px is None or pe_px is None:
            continue
        basis = "mid" if (ce_b == "mid" and pe_b == "mid") else "ltp"
        paired.append((k, ce_px, pe_px, basis))
    if len(paired) < 2:
        return empty

    paired.sort(key=lambda item: abs(item[0] - spot_val))
    near = sorted(paired[: min(len(paired), 6)], key=lambda item: item[0])

    rates: list[float] = []
    bases: set[str] = set()
    for i in range(len(near)):
        for j in range(i + 1, len(near)):
            k1, c1, p1, b1 = near[i]
            k2, c2, p2, b2 = near[j]
            width = k2 - k1
            if width <= 0.0:
                continue
            box_price = (c1 - c2) + (p2 - p1)
            if box_price <= 0.0 or box_price >= width * 1.25:
                continue
            r_box = math.log(width / box_price) / t_years
            if -0.20 <= r_box <= 0.40 and math.isfinite(r_box):
                rates.append(r_box)
                bases.add("mid" if (b1 == "mid" and b2 == "mid") else "ltp")
            if len(rates) >= max_pairs:
                break
        if len(rates) >= max_pairs:
            break

    if not rates:
        return empty

    implied_r = float(np.median(rates))
    bench_r = float(risk_free_rate)
    return {
        "available": True,
        "impliedRatePct": round(implied_r * 100.0, 2),
        "benchmarkRatePct": round(bench_r * 100.0, 2),
        "spreadBps": int(round((implied_r - bench_r) * 10000.0)),
        "pairsUsed": len(rates),
        "priceBasis": next(iter(bases)) if len(bases) == 1 else "mixed",
    }
