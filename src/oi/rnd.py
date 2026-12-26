"""
oi/rnd.py
---------
Breeden-Litzenberger implied risk-neutral probability distribution (RND)
extraction from live option-chain prices/IVs.

Approach:
1. Select liquid OTM implied volatilities across strikes (PE IV for K < F,
   CE IV for K > F, average at/near F) to avoid deep-ITM bid-ask noise.
2. Smooth the IV smile on a uniform strike grid using a regularized spline
   (with monotone-preserving PCHIP fallback for sparse chains) so numerical
   second derivatives don't explode on quote noise.
3. Re-price calls C(K) from the smoothed smile and extract the risk-neutral
   density via the Breeden-Litzenberger butterfly identity:
       q(K) = exp(r * T) * d²C / dK²
4. Clip small numerical negatives (reporting ``rawNegativeMassPct`` as a
   no-arbitrage quality metric), normalize to unit area, and compute moments
   (mean, std, skewness, excess kurtosis), percentiles, P(S_T > S_0), and
   bimodal peak detection.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np
from scipy.interpolate import PchipInterpolator, UnivariateSpline
from scipy.special import ndtr

from oi.pricing import ANNUAL_RISK_FREE_RATE

__all__ = ["compute_implied_distribution"]

_TRAPEZOID = getattr(np, "trapezoid", None) or np.trapz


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


def _bs_call_forward(forward: np.ndarray | float, strikes: np.ndarray, t_years: float, sigma: np.ndarray, disc: float) -> np.ndarray:
    """Discounted Black-76 call price for arrays of strikes and volatilities."""
    vol_sqrt_t = np.maximum(sigma, 1e-4) * math.sqrt(max(t_years, 1e-8))
    d1 = (np.log(forward / strikes) + 0.5 * vol_sqrt_t * vol_sqrt_t) / vol_sqrt_t
    d2 = d1 - vol_sqrt_t
    return disc * (forward * ndtr(d1) - strikes * ndtr(d2))


def _select_otm_ivs(
    chain_rows: Sequence[Mapping[str, Any]],
    forward: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Extract sorted (strikes, decimal_iv) using liquid OTM legs."""
    buckets: dict[float, list[float]] = {}
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0:
            continue
        ce_iv = _num(row.get("ceIV"))
        pe_iv = _num(row.get("peIV"))
        # Normalize percentage IVs (e.g. 14.5) to decimals (0.145)
        if ce_iv is not None and ce_iv > 1.5:
            ce_iv /= 100.0
        if pe_iv is not None and pe_iv > 1.5:
            pe_iv /= 100.0
        ce_ok = ce_iv is not None and 0.01 <= ce_iv <= 2.5
        pe_ok = pe_iv is not None and 0.01 <= pe_iv <= 2.5

        chosen: float | None = None
        if abs(k - forward) <= forward * 0.0025:
            vals = [v for v, ok in ((ce_iv, ce_ok), (pe_iv, pe_ok)) if ok]
            chosen = sum(vals) / len(vals) if vals else None
        elif k < forward:
            chosen = pe_iv if pe_ok else (ce_iv if ce_ok else None)
        else:
            chosen = ce_iv if ce_ok else (pe_iv if pe_ok else None)

        if chosen is not None:
            buckets.setdefault(k, []).append(chosen)

    if not buckets:
        return np.array([], dtype=float), np.array([], dtype=float)
    strikes = np.array(sorted(buckets.keys()), dtype=float)
    ivs = np.array([sum(buckets[k]) / len(buckets[k]) for k in strikes], dtype=float)
    return strikes, ivs


def _smooth_iv_curve(strikes: np.ndarray, ivs: np.ndarray, grid: np.ndarray) -> tuple[np.ndarray, str]:
    """Fit a smooth IV curve over ``grid`` with gentle clamping at the wings."""
    n = len(strikes)
    # Try regularized cubic smoothing spline first when we have enough strikes.
    if n >= 7:
        try:
            # Smoothness scaled to small IV variance so quote jitter is removed
            # without flattening genuine smile curvature.
            s_val = float(n) * (0.004 ** 2)
            spline = UnivariateSpline(strikes, ivs, k=3, s=s_val)
            fitted = spline(grid)
            if np.all(np.isfinite(fitted)) and float(np.min(fitted)) > 0.01:
                lo = max(0.01, float(np.min(ivs)) * 0.65)
                hi = min(2.5, float(np.max(ivs)) * 1.45)
                return np.clip(fitted, lo, hi), "spline"
        except Exception:
            pass

    # Monotone-preserving cubic interpolation + light 3-point binomial smooth.
    interp = PchipInterpolator(strikes, ivs, extrapolate=True)
    fitted = interp(grid)
    lo = max(0.01, float(np.min(ivs)) * 0.70)
    hi = min(2.5, float(np.max(ivs)) * 1.40)
    fitted = np.clip(fitted, lo, hi)
    if len(fitted) >= 5:
        padded = np.pad(fitted, 1, mode="edge")
        fitted = 0.25 * padded[:-2] + 0.5 * padded[1:-1] + 0.25 * padded[2:]
    return fitted, "pchip"


def _detect_modes(grid: np.ndarray, pdf: np.ndarray) -> tuple[list[dict[str, float]], bool]:
    """Find significant local maxima separated by a clear trough."""
    if len(pdf) < 5:
        return [], False
    global_max = float(np.max(pdf))
    if global_max <= 0.0:
        return [], False
    min_peak_height = global_max * 0.15
    raw_peaks: list[int] = []
    for i in range(1, len(pdf) - 1):
        if pdf[i] >= pdf[i - 1] and pdf[i] > pdf[i + 1] and pdf[i] >= min_peak_height:
            raw_peaks.append(i)

    # Merge peaks that are too close or lack a meaningful valley between them.
    kept: list[int] = []
    min_sep = max(3, len(pdf) // 16)
    for idx in raw_peaks:
        if not kept:
            kept.append(idx)
            continue
        prev = kept[-1]
        if (idx - prev) < min_sep:
            if pdf[idx] > pdf[prev]:
                kept[-1] = idx
            continue
        valley = float(np.min(pdf[prev : idx + 1]))
        smaller_peak = min(float(pdf[prev]), float(pdf[idx]))
        if valley <= smaller_peak * 0.85:
            kept.append(idx)
        elif pdf[idx] > pdf[prev]:
            kept[-1] = idx

    peaks = [
        {"strike": round(float(grid[i]), 2), "density": round(float(pdf[i]), 8)}
        for i in sorted(kept, key=lambda i: float(pdf[i]), reverse=True)[:4]
    ]
    return peaks, len(peaks) >= 2


def _weighted_quantile(grid: np.ndarray, cdf: np.ndarray, q: float) -> float:
    return float(np.interp(q, cdf, grid))


def compute_implied_distribution(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    dte: float,
    risk_free_rate: float = ANNUAL_RISK_FREE_RATE,
    dividend_yield: float = 0.0,
    synthetic_future: float | None = None,
    grid_points: int = 81,
    min_strikes: int = 5,
) -> dict[str, Any]:
    """Extract the Breeden-Litzenberger risk-neutral PDF from option chain IVs."""
    empty: dict[str, Any] = {
        "available": False,
        "reason": "insufficient_data",
        "method": "breeden_litzenberger",
        "smoother": None,
        "strikesUsed": 0,
        "forward": None,
        "dteUsed": None,
        "impliedMean": None,
        "impliedStd": None,
        "impliedSkewness": None,
        "impliedExcessKurtosis": None,
        "tailFatness": None,
        "bimodalityCoefficient": None,
        "isBimodal": False,
        "modes": [],
        "probAboveSpot": None,
        "probBelowSpot": None,
        "rawNegativeMassPct": None,
        "percentiles": None,
        "points": [],
    }
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return empty

    dte_used = max(_num(dte, 0.0) or 0.0, 0.25)
    t_years = dte_used / 365.0
    disc = math.exp(-float(risk_free_rate) * t_years)
    syn_val = _num(synthetic_future)
    forward = syn_val if (syn_val is not None and syn_val > 0.0) else (
        spot_val * math.exp((float(risk_free_rate) - float(dividend_yield)) * t_years)
    )

    strikes, ivs = _select_otm_ivs(chain_rows, forward)
    if len(strikes) < min_strikes:
        return {**empty, "reason": f"need_at_least_{min_strikes}_strikes", "strikesUsed": len(strikes)}

    # Build uniform strike grid spanning the quoted range.
    k_min = float(strikes[0])
    k_max = float(strikes[-1])
    if k_max <= k_min:
        return empty

    n_grid = max(41, int(grid_points))
    grid = np.linspace(k_min, k_max, n_grid)
    dk = float(grid[1] - grid[0])

    # Evaluate smoothed IV and Black-76 calls on padded grid for central 2nd diff.
    ext_grid = np.concatenate(([k_min - dk], grid, [k_max + dk]))
    smoothed_ext, smoother_name = _smooth_iv_curve(strikes, ivs, ext_grid)
    calls = _bs_call_forward(forward, ext_grid, t_years, smoothed_ext, disc)

    # Breeden-Litzenberger: q(K) = e^(rT) * d²C / dK²
    second_deriv = (calls[2:] - 2.0 * calls[1:-1] + calls[:-2]) / (dk * dk)
    raw_pdf = second_deriv / disc
    raw_pos_mass = float(_TRAPEZOID(np.maximum(raw_pdf, 0.0), grid))
    raw_neg_mass = float(_TRAPEZOID(np.maximum(-raw_pdf, 0.0), grid))
    raw_abs_mass = raw_pos_mass + raw_neg_mass
    if raw_pos_mass <= 1e-12 or not math.isfinite(raw_pos_mass):
        return {**empty, "reason": "degenerate_density", "strikesUsed": len(strikes)}

    pdf = np.maximum(raw_pdf, 0.0) / raw_pos_mass
    raw_neg_pct = round((raw_neg_mass / raw_abs_mass) * 100.0, 2) if raw_abs_mass > 0 else 0.0

    # Cumulative distribution (monotone 0 -> 1).
    dx = np.diff(grid)
    cdf = np.zeros_like(grid)
    cdf[1:] = np.cumsum(0.5 * (pdf[:-1] + pdf[1:]) * dx)
    if cdf[-1] > 0:
        cdf /= cdf[-1]

    # Moments of the implied distribution.
    mean = float(_TRAPEZOID(grid * pdf, grid))
    centered = grid - mean
    var = max(float(_TRAPEZOID((centered ** 2) * pdf, grid)), 0.0)
    std = math.sqrt(var)
    if std > 1e-9:
        skew = float(_TRAPEZOID((centered ** 3) * pdf, grid)) / (std ** 3)
        excess_kurt = (float(_TRAPEZOID((centered ** 4) * pdf, grid)) / (std ** 4)) - 3.0
    else:
        skew = 0.0
        excess_kurt = 0.0

    if excess_kurt >= 0.75:
        tail_fatness = "Fat Tails"
    elif excess_kurt <= -0.5:
        tail_fatness = "Thin Tails"
    else:
        tail_fatness = "Normal-like"

    raw_kurt = max(excess_kurt + 3.0, 1e-6)
    bimodality_coeff = min((skew * skew + 1.0) / raw_kurt, 1.0)

    modes, is_bimodal = _detect_modes(grid, pdf)

    # Probability of expiring below/above current spot.
    prob_below = float(np.interp(spot_val, grid, cdf, left=0.0, right=1.0)) * 100.0
    prob_above = 100.0 - prob_below

    percentiles = {
        "p10": round(_weighted_quantile(grid, cdf, 0.10), 2),
        "p25": round(_weighted_quantile(grid, cdf, 0.25), 2),
        "p50": round(_weighted_quantile(grid, cdf, 0.50), 2),
        "p75": round(_weighted_quantile(grid, cdf, 0.75), 2),
        "p90": round(_weighted_quantile(grid, cdf, 0.90), 2),
    }

    # Downsample slightly for crisp SVG + light WebSocket payload.
    smoothed_mid = smoothed_ext[1:-1] * 100.0
    step = max(1, len(grid) // 60)
    indices = list(range(0, len(grid), step))
    if indices[-1] != len(grid) - 1:
        indices.append(len(grid) - 1)
    points = [
        {
            "strike": round(float(grid[i]), 2),
            "density": round(float(pdf[i]), 8),
            "iv": round(float(smoothed_mid[i]), 2),
            "cdf": round(float(cdf[i]), 4),
        }
        for i in indices
    ]

    return {
        "available": True,
        "reason": None,
        "method": "breeden_litzenberger",
        "smoother": smoother_name,
        "strikesUsed": int(len(strikes)),
        "forward": round(forward, 2),
        "dteUsed": round(dte_used, 2),
        "impliedMean": round(mean, 2),
        "impliedStd": round(std, 2),
        "impliedSkewness": round(skew, 3),
        "impliedExcessKurtosis": round(excess_kurt, 3),
        "tailFatness": tail_fatness,
        "bimodalityCoefficient": round(bimodality_coeff, 3),
        "isBimodal": bool(is_bimodal),
        "modes": modes,
        "probAboveSpot": round(prob_above, 1),
        "probBelowSpot": round(prob_below, 1),
        "rawNegativeMassPct": raw_neg_pct,
        "percentiles": percentiles,
        "points": points,
    }
