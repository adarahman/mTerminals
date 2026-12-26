"""
oi/surface_pca.py
-----------------
Rolling Principal Component Analysis (SVD) on standardized moneyness IV curves
to track structural surface factors:
- Level     (parallel IV shift)
- Slope     (skew tilt: call wing minus put wing)
- Curvature (smile convexity: wings minus ATM)
"""

from __future__ import annotations

import math
from collections import deque
from typing import Any, Mapping, Sequence

import numpy as np

__all__ = ["IvSurfacePcaTracker"]

_DEFAULT_GRID = np.array([-0.06, -0.045, -0.03, -0.015, 0.0, 0.015, 0.03, 0.045, 0.06], dtype=float)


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


class IvSurfacePcaTracker:
    """Maintain rolling IV curves and extract Level/Slope/Curvature PCA factors."""

    def __init__(self, *, max_history: int = 60, min_pca_samples: int = 6) -> None:
        self._max_history = max(10, int(max_history))
        self._min_pca_samples = max(4, int(min_pca_samples))
        self._history: dict[tuple[str, str], deque[np.ndarray]] = {}

    def _sample_curve(self, chain_rows: Sequence[Mapping[str, Any]], spot: float) -> np.ndarray | None:
        pts: list[tuple[float, float]] = []
        for row in chain_rows:
            k = _num(row.get("strike"))
            if k is None or k <= 0.0:
                continue
            ce_iv = _num(row.get("ceIV"))
            pe_iv = _num(row.get("peIV"))
            if ce_iv is not None and 0.0 < ce_iv <= 1.5:
                ce_iv *= 100.0
            if pe_iv is not None and 0.0 < pe_iv <= 1.5:
                pe_iv *= 100.0
            ce_ok = ce_iv is not None and 1.0 <= ce_iv <= 250.0
            pe_ok = pe_iv is not None and 1.0 <= pe_iv <= 250.0
            if k < spot * 0.9975:
                iv = pe_iv if pe_ok else (ce_iv if ce_ok else None)
            elif k > spot * 1.0025:
                iv = ce_iv if ce_ok else (pe_iv if pe_ok else None)
            else:
                vals = [v for v, ok in ((ce_iv, ce_ok), (pe_iv, pe_ok)) if ok]
                iv = sum(vals) / len(vals) if vals else None
            if iv is not None:
                pts.append((math.log(k / spot), float(iv)))
        if len(pts) < 4:
            return None
        pts.sort(key=lambda item: item[0])
        xs = np.array([p[0] for p in pts], dtype=float)
        ys = np.array([p[1] for p in pts], dtype=float)
        return np.interp(_DEFAULT_GRID, xs, ys)

    @staticmethod
    def _shape_factors(vec: np.ndarray) -> tuple[float, float, float]:
        level = float(np.mean(vec))
        slope = float(np.mean(vec[-3:]) - np.mean(vec[:3]))
        curvature = float(0.5 * (np.mean(vec[:2]) + np.mean(vec[-2:])) - vec[len(vec) // 2])
        return level, slope, curvature

    def update(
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
                "pcaReady": False,
                "samples": 0,
                "level": None,
                "slope": None,
                "curvature": None,
                "pc1VarPct": None,
                "pc2VarPct": None,
                "pc3VarPct": None,
                "zLevel": None,
                "zSlope": None,
                "zCurvature": None,
                "regimeShift": False,
                "dominantFactor": None,
            }

        vec = self._sample_curve(chain_rows, spot_val)
        if vec is None:
            return {
                "available": False,
                "pcaReady": False,
                "samples": 0,
                "level": None,
                "slope": None,
                "curvature": None,
                "pc1VarPct": None,
                "pc2VarPct": None,
                "pc3VarPct": None,
                "zLevel": None,
                "zSlope": None,
                "zCurvature": None,
                "regimeShift": False,
                "dominantFactor": None,
            }

        key = ((symbol or "").upper(), str(expiry or ""))
        buf = self._history.setdefault(key, deque(maxlen=self._max_history))
        buf.append(vec)
        level, slope, curvature = self._shape_factors(vec)

        n = len(buf)
        if n < self._min_pca_samples:
            return {
                "available": True,
                "pcaReady": False,
                "samples": n,
                "level": round(level, 2),
                "slope": round(slope, 2),
                "curvature": round(curvature, 2),
                "pc1VarPct": None,
                "pc2VarPct": None,
                "pc3VarPct": None,
                "zLevel": None,
                "zSlope": None,
                "zCurvature": None,
                "regimeShift": False,
                "dominantFactor": None,
            }

        mat = np.vstack(list(buf))
        centered = mat - np.mean(mat, axis=0, keepdims=True)
        _, singular_vals, _ = np.linalg.svd(centered, full_matrices=False)
        var = singular_vals * singular_vals
        total_var = float(np.sum(var))
        if total_var > 1e-12:
            pc1 = round(float(var[0] / total_var * 100.0), 1)
            pc2 = round(float(var[1] / total_var * 100.0), 1) if len(var) > 1 else 0.0
            pc3 = round(float(var[2] / total_var * 100.0), 1) if len(var) > 2 else 0.0
        else:
            pc1 = pc2 = pc3 = 0.0

        factors = np.array([self._shape_factors(row) for row in mat], dtype=float)
        means = np.mean(factors, axis=0)
        stds = np.std(factors, axis=0)
        curr = np.array([level, slope, curvature], dtype=float)
        z_scores = [
            round(float((curr[i] - means[i]) / stds[i]), 2) if stds[i] > 1e-6 else 0.0
            for i in range(3)
        ]
        names = ("Level", "Slope", "Curvature")
        dom_idx = max(range(3), key=lambda i: abs(z_scores[i]))
        regime_shift = abs(z_scores[dom_idx]) >= 2.0

        return {
            "available": True,
            "pcaReady": True,
            "samples": n,
            "level": round(level, 2),
            "slope": round(slope, 2),
            "curvature": round(curvature, 2),
            "pc1VarPct": pc1,
            "pc2VarPct": pc2,
            "pc3VarPct": pc3,
            "zLevel": z_scores[0],
            "zSlope": z_scores[1],
            "zCurvature": z_scores[2],
            "regimeShift": regime_shift,
            "dominantFactor": names[dom_idx] if regime_shift else None,
        }
