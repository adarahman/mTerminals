"""Unit tests for oi.quant_signals (Phase 1 quick-win signals)."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from oi.quant_signals import (
    compute_expiry_stt_risk,
    compute_margin_cascade_signal,
    compute_physical_settlement_risk,
    compute_round_number_anchoring,
    compute_vix_straddle_comparison,
)

_IST = ZoneInfo("Asia/Kolkata")


def test_vix_straddle_aligned_and_rich_and_cheap():
    # Brenner-Subrahmanyam ATM straddle for S=24000, VIX=15%, dte=7:
    # straddle = 24000 * 0.15 * sqrt(7/365) * sqrt(2/pi) ≈ 397.9
    aligned = compute_vix_straddle_comparison(
        spot=24000, straddle=398.0, india_vix=15.0, dte=7.0, atm_iv=15.1
    )
    assert aligned is not None
    assert aligned["available"] is True
    assert aligned["regime"] == "Aligned"
    assert 0.95 <= aligned["ivToVixRatio"] <= 1.05
    assert aligned["vixDailyPct"] == pytest.approx(15.0 / (252.0 ** 0.5), abs=0.02)

    rich = compute_vix_straddle_comparison(
        spot=24000, straddle=560.0, india_vix=15.0, dte=7.0
    )
    assert rich is not None
    assert rich["regime"] == "Rich vs VIX"
    assert rich["ivToVixRatio"] >= 1.15

    cheap = compute_vix_straddle_comparison(
        spot=24000, straddle=240.0, india_vix=15.0, dte=7.0
    )
    assert cheap is not None
    assert cheap["regime"] == "Cheap vs VIX"
    assert cheap["ivToVixRatio"] <= 0.85


def test_vix_straddle_handles_missing_inputs():
    assert compute_vix_straddle_comparison(spot=0, straddle=100, india_vix=15, dte=5) is None
    assert compute_vix_straddle_comparison(spot=24000, straddle=0, india_vix=15, dte=5) is None
    assert compute_vix_straddle_comparison(spot=24000, straddle=100, india_vix=0, dte=5) is None


def test_round_number_anchoring_nifty():
    rows = [
        {"strike": 23900, "ceOI": 1000, "peOI": 1000, "ceChgOI": 0, "peChgOI": 0},
        {"strike": 23950, "ceOI": 1000, "peOI": 1000, "ceChgOI": 0, "peChgOI": 0},
        {"strike": 24000, "ceOI": 8000, "peOI": 7000, "ceChgOI": 500, "peChgOI": 400},
        {"strike": 24050, "ceOI": 1200, "peOI": 800, "ceChgOI": 0, "peChgOI": 0},
        {"strike": 24500, "ceOI": 6000, "peOI": 4000, "ceChgOI": 200, "peChgOI": 100},
        {"strike": 24550, "ceOI": 1000, "peOI": 1000, "ceChgOI": 0, "peChgOI": 0},
    ]
    res = compute_round_number_anchoring(rows, spot=24020, symbol="NIFTY")
    assert res["available"] is True
    assert res["minorInterval"] == 500
    assert res["majorInterval"] == 1000
    assert res["nearestRoundStrike"] == 24000
    assert res["nearestRoundTier"] == "major"
    assert res["distancePts"] == -20.0
    assert res["inMagnetZone"] is True
    assert res["roundAbove"] == 24500
    assert res["roundBelow"] == 24000
    assert res["clusteringRatio"] > 5.0
    assert res["flaggedStrikes"][0]["strike"] == 24000


def test_expiry_stt_risk_last_hour_liquidation_wave():
    rows = [
        {"strike": 23500, "ceOI": 5000, "ceChgOI": -2000, "peOI": 1000, "peChgOI": 0},
        {"strike": 23600, "ceOI": 4000, "ceChgOI": -1500, "peOI": 1000, "peChgOI": 0},
        {"strike": 24000, "ceOI": 10000, "ceChgOI": 0, "peOI": 10000, "peChgOI": 0},
        {"strike": 24500, "ceOI": 1000, "ceChgOI": 0, "peOI": 6000, "peChgOI": -500},
    ]
    last_hr = datetime(2026, 12, 24, 15, 0, tzinfo=_IST)
    res = compute_expiry_stt_risk(rows, spot=24000, dte=0.04, lot_size=75, now_ist=last_hr)
    assert res["isExpiryDay"] is True
    assert res["lastHourActive"] is True
    assert res["liquidationWave"] is True
    assert res["severity"] == "critical"
    assert res["sttRatePct"] == pytest.approx(0.15, abs=0.001)
    assert res["deepItmCeUnwindOi"] == 3500

    # Non-expiry day stays quiet
    quiet = compute_expiry_stt_risk(rows, spot=24000, dte=4.0, lot_size=75, now_ist=last_hr)
    assert quiet["isExpiryDay"] is False
    assert quiet["severity"] == "none"


def test_margin_cascade_signal_active_and_watch():
    rows = [
        {"strike": 24100, "ceOI": 8000, "ceChgOI": -1200, "peOI": 1000, "peChgOI": 0},
        {"strike": 24200, "ceOI": 7000, "ceChgOI": -1000, "peOI": 1000, "peChgOI": 0},
        {"strike": 24300, "ceOI": 6000, "ceChgOI": -900, "peOI": 1000, "peChgOI": 0},
        {"strike": 23900, "ceOI": 1000, "ceChgOI": 0, "peOI": 9000, "peChgOI": 300},
    ]
    active = compute_margin_cascade_signal(rows, spot=24000, india_vix_chg_pct=4.5)
    assert active["active"] is True
    assert active["side"] == "CE"
    assert active["severity"] == "elevated"
    assert active["ceUnwindCount"] == 3

    watch = compute_margin_cascade_signal(rows, spot=24000, india_vix_chg_pct=0.5)
    assert watch["active"] is False
    assert watch["watch"] is True
    assert watch["severity"] == "watch"


def test_physical_settlement_risk_stock_vs_index():
    idx = compute_physical_settlement_risk(symbol="NIFTY", dte=0.5)
    assert idx["isStockFno"] is False
    assert idx["active"] is False

    stk_crit = compute_physical_settlement_risk(symbol="RELIANCE", dte=0.5)
    assert stk_crit["isStockFno"] is True
    assert stk_crit["active"] is True
    assert stk_crit["severity"] == "critical"

    stk_watch = compute_physical_settlement_risk(symbol="HDFCBANK", dte=3.5)
    assert stk_watch["active"] is True
    assert stk_watch["severity"] == "watch"

    stk_quiet = compute_physical_settlement_risk(symbol="INFY", dte=12.0)
    assert stk_quiet["active"] is False
