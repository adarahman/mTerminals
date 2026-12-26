"""
oi/dispersion.py
----------------
Index vs. heavyweight constituent IV dispersion analytics.

Compares an index's live ATM IV (e.g., NIFTY / BANKNIFTY) against the
free-float-weighted average ATM IV of its top constituent stocks (from
``analytics.index_contributors``) and estimates a weight-adjusted implied
correlation proxy:

    ρ_imp ≈ clip( (σ_index² - Σ w̃_i² σ_i²) / (σ̄_stock² - Σ w̃_i² σ_i²), 0, 1 )

where ``w̃_i = w_i / Σ w_j`` are normalized constituent weights across the
available basket slice.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

__all__ = ["compute_index_dispersion"]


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


def compute_index_dispersion(
    index_atm_iv: float | None,
    constituents: Sequence[Mapping[str, Any]] | None,
    *,
    min_constituents: int = 3,
    min_weight_coverage_pct: float = 20.0,
) -> dict[str, Any]:
    """Compute index-vs-constituent IV dispersion and implied correlation."""
    empty: dict[str, Any] = {
        "available": False,
        "reason": "insufficient_constituent_iv",
        "indexAtmIv": None,
        "weightedConstituentIv": None,
        "dispersionSpread": None,
        "ivRatio": None,
        "impliedCorrelation": None,
        "weightCoveragePct": 0.0,
        "constituentsUsed": 0,
        "regime": "Unavailable",
        "components": [],
        "summary": "Constituent option IV data unavailable for dispersion.",
    }
    idx_iv = _num(index_atm_iv)
    if idx_iv is None or idx_iv <= 0.0:
        return {**empty, "reason": "index_iv_unavailable"}
    if idx_iv <= 1.0:
        idx_iv *= 100.0
    if not constituents:
        return {**empty, "indexAtmIv": round(idx_iv, 2)}

    usable: list[tuple[str, float, float]] = []
    for item in constituents:
        if not isinstance(item, Mapping):
            continue
        sym = str(item.get("symbol") or "").strip().upper()
        w = _num(item.get("weightage"), 0.0) or 0.0
        iv = _num(item.get("atmIV"))
        if iv is None:
            iv = _num(item.get("atm_iv"))
        if not sym or w <= 0.0 or iv is None or iv <= 0.0:
            continue
        if iv <= 1.0:
            iv *= 100.0
        usable.append((sym, w, iv))

    if len(usable) < min_constituents:
        return {
            **empty,
            "indexAtmIv": round(idx_iv, 2),
            "constituentsUsed": len(usable),
            "reason": f"need_at_least_{min_constituents}_constituents",
        }

    total_w = sum(w for _, w, _ in usable)
    if total_w <= 0.0 or total_w < min_weight_coverage_pct:
        return {
            **empty,
            "indexAtmIv": round(idx_iv, 2),
            "weightCoveragePct": round(total_w, 1),
            "constituentsUsed": len(usable),
            "reason": "low_weight_coverage",
        }

    # Normalize weights over the sampled basket slice.
    normed = [(sym, w / total_w, w, iv) for sym, w, iv in usable]
    weighted_iv = sum(wn * iv for _, wn, _, iv in normed)
    spread = weighted_iv - idx_iv
    ratio = (idx_iv / weighted_iv) if weighted_iv > 0.0 else None

    # Implied correlation proxy using variance decomposition.
    idx_var = idx_iv * idx_iv
    avg_var = weighted_iv * weighted_iv
    idiosyncratic_term = sum((wn * wn) * (iv * iv) for _, wn, _, iv in normed)
    denom = avg_var - idiosyncratic_term
    if denom > 1e-6:
        raw_corr = (idx_var - idiosyncratic_term) / denom
        implied_corr = round(max(0.0, min(1.0, raw_corr)), 3)
    else:
        implied_corr = None

    if spread >= 4.0 or (ratio is not None and ratio <= 0.78):
        regime = "Stocks Rich (Dispersion Pin)"
        summary = (
            f"Weighted stock IV {weighted_iv:.1f}% sits {spread:+.1f}% above index IV "
            f"{idx_iv:.1f}% — dispersion desks tend to sell stock vol / buy index vol."
        )
    elif spread <= 1.0 or (ratio is not None and ratio >= 0.94):
        regime = "Index Rich (Macro Hedge Bid)"
        summary = (
            f"Index IV {idx_iv:.1f}% is compressed against or above stock IV "
            f"{weighted_iv:.1f}% — macro event/tail hedging dominates."
        )
    else:
        regime = "Normal Dispersion"
        summary = (
            f"Stock IV {weighted_iv:.1f}% vs index IV {idx_iv:.1f}% "
            f"(spread {spread:+.1f}%)."
        )

    components = [
        {"symbol": sym, "weightage": round(w_raw, 2), "atmIV": round(iv, 2)}
        for sym, _, w_raw, iv in sorted(normed, key=lambda x: x[2], reverse=True)
    ]

    return {
        "available": True,
        "reason": None,
        "indexAtmIv": round(idx_iv, 2),
        "weightedConstituentIv": round(weighted_iv, 2),
        "dispersionSpread": round(spread, 2),
        "ivRatio": round(ratio, 3) if ratio is not None else None,
        "impliedCorrelation": implied_corr,
        "weightCoveragePct": round(min(total_w, 100.0), 1),
        "constituentsUsed": len(usable),
        "regime": regime,
        "components": components,
        "summary": summary,
    }
