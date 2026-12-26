"""
oi/svi.py
---------
Gatheral raw SVI (Stochastic Volatility Inspired) smile calibration and
1/K²-weighted OTM variance-swap replication strip footprint detection.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np
from scipy.optimize import minimize

from oi.pricing import ANNUAL_RISK_FREE_RATE

__all__ = ["fit_svi_smile", "detect_variance_swap_strip"]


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


def _raw_svi_w(k: np.ndarray, a: float, b: float, rho: float, m: float, sigma: float) -> np.ndarray:
    diff = k - m
    return a + b * (rho * diff + np.sqrt(diff * diff + sigma * sigma))


def _durrleman_min_g(k_grid: np.ndarray, a: float, b: float, rho: float, m: float, sigma: float) -> float:
    """Evaluate Gatheral's Durrleman butterfly function g(k) on ``k_grid``."""
    diff = k_grid - m
    r_term = np.sqrt(diff * diff + sigma * sigma)
    w = np.maximum(_raw_svi_w(k_grid, a, b, rho, m, sigma), 1e-10)
    wp = b * (rho + diff / r_term)
    wpp = b * (sigma * sigma) / np.maximum(r_term ** 3, 1e-12)
    g = (1.0 - (k_grid * wp) / (2.0 * w)) ** 2 - 0.25 * wp * wp * (1.0 / w + 0.25) + 0.5 * wpp
    return float(np.min(g))


def fit_svi_smile(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    dte: float,
    synthetic_future: float | None = None,
    risk_free_rate: float = ANNUAL_RISK_FREE_RATE,
    dividend_yield: float = 0.0,
    min_strikes: int = 6,
) -> dict[str, Any]:
    """Calibrate raw SVI total variance w(k) to liquid OTM option IVs."""
    empty: dict[str, Any] = {
        "available": False,
        "reason": "insufficient_strikes",
        "params": None,
        "rmseIvPct": None,
        "maxAbsErrIvPct": None,
        "butterflySafe": None,
        "minDurrlemanG": None,
        "strikesUsed": 0,
        "forward": None,
        "points": [],
    }
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return empty

    dte_used = max(_num(dte, 0.0) or 0.0, 0.25)
    t_years = dte_used / 365.0
    syn = _num(synthetic_future)
    forward = syn if (syn is not None and syn > 0.0) else (
        spot_val * math.exp((float(risk_free_rate) - float(dividend_yield)) * t_years)
    )

    buckets: dict[float, list[float]] = {}
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        ce_iv = _num(row.get("ceIV"))
        pe_iv = _num(row.get("peIV"))
        if ce_iv is not None and ce_iv > 1.5:
            ce_iv /= 100.0
        if pe_iv is not None and pe_iv > 1.5:
            pe_iv /= 100.0
        ce_ok = ce_iv is not None and 0.01 <= ce_iv <= 2.5
        pe_ok = pe_iv is not None and 0.01 <= pe_iv <= 2.5
        if abs(k - forward) <= forward * 0.0025:
            vals = [v for v, ok in ((ce_iv, ce_ok), (pe_iv, pe_ok)) if ok]
            chosen = sum(vals) / len(vals) if vals else None
        elif k < forward:
            chosen = pe_iv if pe_ok else (ce_iv if ce_ok else None)
        else:
            chosen = ce_iv if ce_ok else (pe_iv if pe_ok else None)
        if chosen is not None:
            buckets.setdefault(k, []).append(chosen)

    if len(buckets) < min_strikes:
        return {**empty, "strikesUsed": len(buckets)}

    strikes = np.array(sorted(buckets.keys()), dtype=float)
    ivs = np.array([sum(buckets[k]) / len(buckets[k]) for k in strikes], dtype=float)
    k_log = np.log(strikes / forward)
    w_obs = (ivs * ivs) * t_years

    # Scale variance by mean(w_obs) for well-conditioned optimization across DTEs.
    w_scale = max(float(np.mean(w_obs)), 1e-8)
    w_min = float(np.min(w_obs))
    k_span = max(float(np.max(k_log) - np.min(k_log)), 0.05)

    x0 = np.array([0.5 * w_min / w_scale, 0.25, -0.3, 0.0, max(0.05, 0.25 * k_span)], dtype=float)
    bounds = [
        (-2.0, 2.0),       # a_scaled
        (1e-5, 10.0),      # b_scaled
        (-0.99, 0.99),     # rho
        (-0.5, 0.5),       # m
        (0.005, 1.5),      # sigma
    ]

    def _loss(params: np.ndarray) -> float:
        a_s, b_s, rho, m, sigma = params
        a = a_s * w_scale
        b = b_s * w_scale
        w_fit = _raw_svi_w(k_log, a, b, rho, m, sigma)
        resid = (w_fit - w_obs) / w_scale
        mse = float(np.mean(resid * resid))
        # Enforce non-negative variance vertex: a + b*sigma*sqrt(1 - rho^2) >= 0.
        vertex = a + b * sigma * math.sqrt(max(0.0, 1.0 - rho * rho))
        pen = 0.0
        if vertex < 0.0:
            pen += 100.0 * ((vertex / w_scale) ** 2)
        if np.any(w_fit < 0.0):
            pen += 100.0 * float(np.mean((np.minimum(w_fit, 0.0) / w_scale) ** 2))
        return mse + pen

    try:
        opt = minimize(_loss, x0, method="L-BFGS-B", bounds=bounds, options={"maxiter": 200})
        a_s, b_s, rho, m, sigma = opt.x
    except Exception:
        return {**empty, "reason": "optimizer_failed", "strikesUsed": len(strikes)}

    a = float(a_s * w_scale)
    b = float(b_s * w_scale)
    rho = float(rho)
    m = float(m)
    sigma = float(sigma)

    w_fit = np.maximum(_raw_svi_w(k_log, a, b, rho, m, sigma), 1e-10)
    fit_ivs = np.sqrt(w_fit / t_years)
    iv_errs_pct = (fit_ivs - ivs) * 100.0
    rmse_pct = float(np.sqrt(np.mean(iv_errs_pct * iv_errs_pct)))
    max_err_pct = float(np.max(np.abs(iv_errs_pct)))

    g_grid = np.linspace(float(np.min(k_log)), float(np.max(k_log)), 61)
    min_g = _durrleman_min_g(g_grid, a, b, rho, m, sigma)
    butterfly_safe = bool(min_g >= -1e-4)

    points = [
        {
            "strike": round(float(strikes[i]), 2),
            "moneyness": round(float(k_log[i]), 4),
            "marketIv": round(float(ivs[i] * 100.0), 2),
            "fitIv": round(float(fit_ivs[i] * 100.0), 2),
        }
        for i in range(len(strikes))
    ]

    return {
        "available": True,
        "reason": None,
        "params": {
            "a": round(a, 6),
            "b": round(b, 6),
            "rho": round(rho, 4),
            "m": round(m, 4),
            "sigma": round(sigma, 4),
        },
        "rmseIvPct": round(rmse_pct, 3),
        "maxAbsErrIvPct": round(max_err_pct, 3),
        "butterflySafe": butterfly_safe,
        "minDurrlemanG": round(min_g, 4),
        "strikesUsed": int(len(strikes)),
        "forward": round(forward, 2),
        "points": points,
    }


def detect_variance_swap_strip(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    min_otm_strikes: int = 3,
    min_breadth_pct: float = 65.0,
) -> dict[str, Any]:
    """Detect uniform 1/K²-weighted OTM wing buying (variance-swap replication footprint)."""
    empty: dict[str, Any] = {
        "available": False,
        "active": False,
        "basis": "oi_change_weighted",
        "putWingStrikes": 0,
        "callWingStrikes": 0,
        "putBreadthPct": 0.0,
        "callBreadthPct": 0.0,
        "weightedPutActivity": 0.0,
        "weightedCallActivity": 0.0,
        "putWingSharePct": None,
        "callWingSharePct": None,
        "summary": "Insufficient OTM strikes for variance-swap strip scan.",
    }
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return empty

    put_strikes = []
    call_strikes = []
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        # Normalized 1/K² weight: (S/K)² keeps values dimensionless and O(1).
        w = (spot_val / k) ** 2
        if k < spot_val * 0.995:
            oi_chg = _num(row.get("peChgOI"), 0.0) or 0.0
            vol = max(_num(row.get("peVol"), 0.0) or 0.0, 0.0)
            put_strikes.append((k, w, oi_chg, vol))
        elif k > spot_val * 1.005:
            oi_chg = _num(row.get("ceChgOI"), 0.0) or 0.0
            vol = max(_num(row.get("ceVol"), 0.0) or 0.0, 0.0)
            call_strikes.append((k, w, oi_chg, vol))

    if len(put_strikes) < min_otm_strikes or len(call_strikes) < min_otm_strikes:
        return {
            **empty,
            "putWingStrikes": len(put_strikes),
            "callWingStrikes": len(call_strikes),
        }

    # Prefer ΔOI buildup; fall back to volume breadth if ΔOI is all zero.
    has_oi_chg = any(x[2] != 0.0 for x in put_strikes) or any(x[2] != 0.0 for x in call_strikes)
    if has_oi_chg:
        basis = "oi_change_weighted"
        p_pos = [x for x in put_strikes if x[2] > 0.0]
        c_pos = [x for x in call_strikes if x[2] > 0.0]
        w_put = sum(x[1] * x[2] for x in p_pos)
        w_call = sum(x[1] * x[2] for x in c_pos)
    else:
        basis = "volume_weighted"
        p_pos = [x for x in put_strikes if x[3] > 0.0]
        c_pos = [x for x in call_strikes if x[3] > 0.0]
        w_put = sum(x[1] * x[3] for x in p_pos)
        w_call = sum(x[1] * x[3] for x in c_pos)

    put_breadth = (len(p_pos) / len(put_strikes)) * 100.0
    call_breadth = (len(c_pos) / len(call_strikes)) * 100.0
    total_w = w_put + w_call
    put_share = round((w_put / total_w) * 100.0, 1) if total_w > 0.0 else None
    call_share = round((w_call / total_w) * 100.0, 1) if total_w > 0.0 else None

    active = put_breadth >= min_breadth_pct and call_breadth >= min_breadth_pct and total_w > 0.0
    if active:
        summary = (
            f"Uniform OTM wing build (PE {put_breadth:.0f}% / CE {call_breadth:.0f}% breadth) — "
            f"consistent with 1/K² variance-swap replication."
        )
    else:
        summary = "No uniform cross-wing variance-swap strip footprint detected."

    return {
        "available": True,
        "active": active,
        "basis": basis,
        "putWingStrikes": len(put_strikes),
        "callWingStrikes": len(call_strikes),
        "putBreadthPct": round(put_breadth, 1),
        "callBreadthPct": round(call_breadth, 1),
        "weightedPutActivity": round(w_put, 1),
        "weightedCallActivity": round(w_call, 1),
        "putWingSharePct": put_share,
        "callWingSharePct": call_share,
        "summary": summary,
    }
