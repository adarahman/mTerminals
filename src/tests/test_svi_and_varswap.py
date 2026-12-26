"""Unit tests for oi.svi (SVI calibration and variance-swap strip detector)."""

import math

from oi.svi import detect_variance_swap_strip, fit_svi_smile


def test_fit_svi_smile_recovers_synthetic_svi_curve():
    spot = 24000.0
    dte = 14.0
    t = dte / 365.0
    a, b, rho, m, sigma = 0.0005, 0.012, -0.45, 0.01, 0.08
    rows = []
    for k in range(22500, 25600, 200):
        x = math.log(k / spot)
        w = a + b * (rho * (x - m) + math.sqrt((x - m) ** 2 + sigma ** 2))
        iv_pct = math.sqrt(w / t) * 100.0
        rows.append({"strike": float(k), "ceIV": iv_pct, "peIV": iv_pct})

    res = fit_svi_smile(rows, spot=spot, dte=dte, dividend_yield=0.0, risk_free_rate=0.0)
    assert res["available"] is True
    assert res["rmseIvPct"] < 0.25
    assert res["butterflySafe"] is True
    assert res["params"]["rho"] < 0.0


def test_detect_variance_swap_strip_active_and_inactive():
    uniform_rows = [
        {"strike": 23000, "peChgOI": 500, "ceChgOI": 0, "peVol": 1000, "ceVol": 0},
        {"strike": 23300, "peChgOI": 600, "ceChgOI": 0, "peVol": 1000, "ceVol": 0},
        {"strike": 23600, "peChgOI": 700, "ceChgOI": 0, "peVol": 1000, "ceVol": 0},
        {"strike": 24400, "ceChgOI": 500, "peChgOI": 0, "ceVol": 1000, "peVol": 0},
        {"strike": 24700, "ceChgOI": 400, "peChgOI": 0, "ceVol": 1000, "peVol": 0},
        {"strike": 25000, "ceChgOI": 300, "peChgOI": 0, "ceVol": 1000, "peVol": 0},
    ]
    active = detect_variance_swap_strip(uniform_rows, spot=24000.0)
    assert active["available"] is True
    assert active["active"] is True
    assert active["putBreadthPct"] == 100.0
    assert active["callBreadthPct"] == 100.0
    # 1/K² weighting gives lower-strike puts slightly larger weight share
    assert active["putWingSharePct"] > active["callWingSharePct"]

    spot_rows = [
        {"strike": 23000, "peChgOI": 0},
        {"strike": 23300, "peChgOI": 0},
        {"strike": 23600, "peChgOI": 500},
        {"strike": 24400, "ceChgOI": 0},
        {"strike": 24700, "ceChgOI": 0},
        {"strike": 25000, "ceChgOI": 0},
    ]
    quiet = detect_variance_swap_strip(spot_rows, spot=24000.0)
    assert quiet["active"] is False
