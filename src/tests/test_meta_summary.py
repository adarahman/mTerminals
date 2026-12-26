"""Unit tests for oi.meta_summary and env-configurable RISK_FREE_RATE."""

import importlib

import pytest

import oi.pricing as pricing
from oi.meta_summary import compute_meta_hypothesis


def test_meta_hypothesis_crowded_trap_and_alert_priority():
    res = compute_meta_hypothesis(
        atm_iv=18.0,
        hv30=13.0,
        pcr_contrarian="Overbought",
        gex_summary={"pinActive": True, "pinStrike": 24000},
        round_number_anchors={"inMagnetZone": True, "nearestRoundStrike": 24000},
        margin_cascade={"active": True},
        implied_distribution={"isBimodal": True},
    )
    assert res["available"] is True
    assert res["hypothesis"] == "Squeeze / Toxicity Risk"
    assert res["crowdedTrap"] is True
    assert res["alertCount"] == 2
    assert "Margin Cascade" in res["alerts"]
    assert "Bimodal RND" in res["alerts"]


def test_meta_hypothesis_vol_rich_and_cheap_and_balanced():
    rich = compute_meta_hypothesis(atm_iv=18.0, hv30=13.0)
    assert rich["hypothesis"] == "Vol Rich (Defined-Risk Short Vol)"

    cheap = compute_meta_hypothesis(atm_iv=11.0, hv30=15.0)
    assert cheap["hypothesis"] == "Vol Cheap (Long Convexity)"

    balanced = compute_meta_hypothesis(atm_iv=14.0, hv30=14.2)
    assert balanced["hypothesis"] == "Balanced / No Strong Vol Edge"
    assert balanced["crowdedTrap"] is False
    assert balanced["alertCount"] == 0


def test_risk_free_rate_env_override(monkeypatch):
    monkeypatch.setenv("RISK_FREE_RATE", "6.25")
    assert pricing._load_risk_free_rate() == pytest.approx(0.0625, abs=1e-6)
    monkeypatch.setenv("RISK_FREE_RATE", "0.0675")
    assert pricing._load_risk_free_rate() == pytest.approx(0.0675, abs=1e-6)
    monkeypatch.setenv("RISK_FREE_RATE", "invalid")
    assert pricing._load_risk_free_rate() == pytest.approx(0.07, abs=1e-6)
    monkeypatch.delenv("RISK_FREE_RATE", raising=False)
    importlib.reload(pricing)
