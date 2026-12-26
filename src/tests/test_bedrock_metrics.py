"""Unit tests for oi.bedrock_metrics (rough vol, VPIN, margin-relief wings, tick friction)."""

import pytest

from oi.bedrock_metrics import (
    FlowToxicityTracker,
    compute_corporate_action_adjustment,
    compute_rough_vol_hurst,
    compute_tick_friction_scan,
    detect_margin_relief_wings,
)


def test_rough_vol_hurst_power_law():
    # Exact power law: skew = c * tau^(-0.4) -> alpha=-0.4, H=0.1
    term = [
        {"dte": 2, "wingSkew25d": 10.0 * ((2 / 365.0) ** -0.4)},
        {"dte": 9, "wingSkew25d": 10.0 * ((9 / 365.0) ** -0.4)},
        {"dte": 30, "wingSkew25d": 10.0 * ((30 / 365.0) ** -0.4)},
    ]
    res = compute_rough_vol_hurst(term)
    assert res["available"] is True
    assert res["skewPowerLawExp"] == pytest.approx(-0.4, abs=0.01)
    assert res["hurstProxy"] == pytest.approx(0.1, abs=0.01)
    assert "Rough" in res["regime"]


def test_flow_toxicity_vpin_and_kyles_lambda():
    tracker = FlowToxicityTracker(bucket_volume=1000.0, window_buckets=5)
    rows0 = [{"strike": 24000, "ceAggBuyVol": 0, "ceAggSellVol": 0, "peAggBuyVol": 0, "peAggSellVol": 0}]
    assert tracker.update_and_score("NIFTY", "2026-12-29", 24000.0, rows0)["toxicityRegime"] == "Warming Up"

    # Strongly one-sided flow (900 buy / 100 sell -> VPIN = 0.80)
    rows1 = [{"strike": 24000, "ceAggBuyVol": 900, "ceAggSellVol": 100, "peAggBuyVol": 0, "peAggSellVol": 0}]
    res = tracker.update_and_score("NIFTY", "2026-12-29", 24020.0, rows1)
    assert res["available"] is True
    assert res["bucketsReady"] == 1
    assert res["vpin"] == pytest.approx(0.8, abs=0.01)
    assert res["toxicityRegime"] == "High Toxicity"
    assert res["kylesLambda"] == pytest.approx(25.0, abs=0.01)


def test_detect_margin_relief_wings():
    rows = [
        {"strike": 22500, "peLTP": 4.5, "peOI": 12000, "peChgOI": 3000},  # deep OTM cheap wing +33% OI
        {"strike": 24000, "ceOI": 50000, "peOI": 50000, "ceChgOI": 4000, "peChgOI": 3000},  # near-ATM writing
    ]
    res = detect_margin_relief_wings(rows, spot=24000.0)
    assert res["available"] is True
    assert res["active"] is True
    assert res["wingCount"] == 1
    assert res["wings"][0]["strike"] == 22500.0


def test_tick_friction_scan():
    rows = [
        {"strike": 23000, "peLTP": 0.25, "peBid": 0.20, "peAsk": 0.30, "ceLTP": 1000.0, "ceBid": 999.0, "ceAsk": 1001.0},
        {"strike": 24000, "ceLTP": 150.0, "ceBid": 149.95, "ceAsk": 150.05, "peLTP": 145.0, "peBid": 144.95, "peAsk": 145.05},
    ]
    res = compute_tick_friction_scan(rows, tick_size=0.05, high_friction_pct=5.0)
    assert res["available"] is True
    assert res["highFrictionCount"] == 1
    assert res["tickBoundCount"] == 3  # 0.20/0.30 (2 ticks), 149.95/150.05 (2), 144.95/145.05 (2)
    assert res["worstLegs"][0]["strike"] == 23000.0


def test_corporate_action_adjustment_nse_rules():
    # Extraordinary dividend (>= 2%): 50 on 1000 -> AF = 0.95
    div = compute_corporate_action_adjustment(
        strike=1000.0, lot_size=100, base_price=1000.0, dividend=50.0
    )
    assert div["applicable"] is True
    assert div["actionType"] == "extraordinary_dividend"
    assert div["adjustmentFactor"] == pytest.approx(0.95, abs=1e-6)
    assert div["adjustedStrike"] == 950.0
    assert div["adjustedLotSize"] == 105

    # Ordinary dividend (< 2%): no adjustment
    ord_div = compute_corporate_action_adjustment(
        strike=1000.0, lot_size=100, base_price=1000.0, dividend=10.0
    )
    assert ord_div["applicable"] is False
    assert ord_div["adjustedStrike"] == 1000.0

    # Bonus 1:1 -> AF = 0.5
    bonus = compute_corporate_action_adjustment(
        strike=1000.0, lot_size=100, bonus_ratio=(1, 1)
    )
    assert bonus["applicable"] is True
    assert bonus["adjustedStrike"] == 500.0
    assert bonus["adjustedLotSize"] == 200

    # Split FV 10 -> 2 -> AF = 0.2
    split = compute_corporate_action_adjustment(
        strike=1000.0, lot_size=100, split_face_values=(10.0, 2.0)
    )
    assert split["applicable"] is True
    assert split["adjustedStrike"] == 200.0
    assert split["adjustedLotSize"] == 500
