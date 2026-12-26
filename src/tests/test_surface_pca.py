"""Unit tests for oi.surface_pca (Level, Slope, Curvature PCA factors)."""

from oi.surface_pca import IvSurfacePcaTracker


def _curve_rows(spot, level, slope, curv):
    rows = []
    for k in range(22500, 25600, 250):
        m = (k - spot) / spot
        iv = level + slope * (m * 10.0) + curv * ((m * 10.0) ** 2)
        rows.append({"strike": float(k), "ceIV": iv, "peIV": iv})
    return rows


def test_surface_pca_detects_level_regime_shift():
    tracker = IvSurfacePcaTracker(max_history=30, min_pca_samples=6)
    for i in range(8):
        # Gentle normal noise around level 15%
        res = tracker.update("NIFTY", "2026-12-29", 24000.0, _curve_rows(24000.0, 15.0 + (i % 2) * 0.2, -3.0, 2.0))
    assert res["available"] is True
    assert res["pcaReady"] is True
    assert res["pc1VarPct"] is not None
    assert res["regimeShift"] is False

    # Sharp parallel IV spike -> Level shift flagged!
    shock = tracker.update("NIFTY", "2026-12-29", 24000.0, _curve_rows(24000.0, 23.0, -3.0, 2.0))
    assert shock["pcaReady"] is True
    assert shock["regimeShift"] is True
    assert shock["dominantFactor"] == "Level"
    assert abs(shock["zLevel"]) >= 2.0
