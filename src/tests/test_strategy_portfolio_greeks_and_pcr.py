"""Tests for multi-leg strategy portfolio Greeks and contrarian PCR warnings."""

from __future__ import annotations

from types import SimpleNamespace

from application.dashboard.serializer import export_dashboard_json
from application.payload_builders.strategies import (
    align_strategies_with_auto_strategy,
    build_strategies,
    compute_strategy_greeks,
)
from decision.engine import build_engine_result
from decision.signal_builder import score_pcr, verdict_pcr
from decision.types import DecisionResult, T


def test_compute_strategy_greeks_short_straddle_is_theta_positive_vega_negative():
    legs = [
        {"type": "CE", "strike": 24500, "action": "SELL", "lots": 1, "ltp": 145.0},
        {"type": "PE", "strike": 24500, "action": "SELL", "lots": 1, "ltp": 135.0},
    ]
    pg = compute_strategy_greeks(
        legs,
        spot=24500.0,
        dte=5,
        base_iv=0.14,
        lot_size=75,
        symbol="NIFTY",
    )
    assert pg is not None
    assert abs(pg["netDelta"]) < 0.20
    assert pg["netTheta"] > 0
    assert pg["lotTheta"] > 0
    assert pg["netVega"] < 0
    assert pg["lotVega"] < 0
    assert pg["riskProfile"] == "Theta+ / Vega−"


def test_build_strategies_and_align_attach_and_refresh_portfolio_greeks():
    greeks_rows = [
        {"strike": 24400, "cDelta": 0.62, "cGamma": 0.0008, "cTheta": -14.0, "cVega": 11.0,
         "pDelta": -0.38, "pGamma": 0.0008, "pTheta": -12.0, "pVega": 11.0},
        {"strike": 24500, "cDelta": 0.51, "cGamma": 0.0010, "cTheta": -16.0, "cVega": 12.0,
         "pDelta": -0.49, "pGamma": 0.0010, "pTheta": -14.0, "pVega": 12.0},
        {"strike": 24600, "cDelta": 0.40, "cGamma": 0.0009, "cTheta": -13.0, "cVega": 11.0,
         "pDelta": -0.60, "pGamma": 0.0009, "pTheta": -11.0, "pVega": 11.0},
    ]
    chain = [
        {"strike": 24400, "ceLTP": 210.0, "peLTP": 75.0},
        {"strike": 24500, "ceLTP": 145.0, "peLTP": 115.0},
        {"strike": 24600, "ceLTP": 90.0, "peLTP": 170.0},
    ]
    strategies = build_strategies(
        {"bias": "Bullish", "iv_rank": 35, "atm": 24500, "strike_step": 100, "lot_size": 75, "spot": 24500.0, "dte": 5},
        None,
        chain_rows=chain,
        greeks_rows=greeks_rows,
    )
    bull_call = next(s for s in strategies if s["name"] == "Bull Call Spread")
    assert bull_call["portfolioGreeks"] is not None
    # BUY 24500 CE (0.51) + SELL 24600 CE (0.40) => netDelta = 0.11
    assert bull_call["portfolioGreeks"]["netDelta"] == 0.11

    auto_strategy = {
        "name": "Bull Call Spread",
        "legs": [
            {"strike": 24400, "type": "CE", "action": "BUY", "ltp": 210.0},
            {"strike": 24600, "type": "CE", "action": "SELL", "ltp": 90.0},
        ],
        "netPremium": -120.0,
    }
    align_strategies_with_auto_strategy(
        strategies,
        auto_strategy,
        greeks_context={"greeks_rows": greeks_rows, "lot_size": 75, "spot": 24500.0, "dte": 5},
    )
    # BUY 24400 CE (0.62) + SELL 24600 CE (0.40) => netDelta = 0.22
    assert bull_call["portfolioGreeks"]["netDelta"] == 0.22


def test_verdict_pcr_emits_contrarian_warnings_at_extremes_without_changing_score():
    assert score_pcr(1.75) == 1.0
    assert score_pcr(0.45) == -1.0

    out_high = DecisionResult()
    verdict_pcr(T.PCR_CONTRARIAN_HIGH + 0.05, 1.5, out_high)
    assert "Overbought" in out_high.verdicts["pcrContrarian"]
    assert any(sig.signal_id == "pcr:contrarian-high" for sig in out_high.active_signals)

    out_low = DecisionResult()
    verdict_pcr(T.PCR_CONTRARIAN_LOW - 0.05, 0.5, out_low)
    assert "Oversold" in out_low.verdicts["pcrContrarian"]
    assert any(sig.signal_id == "pcr:contrarian-low" for sig in out_low.active_signals)

    out_mid = DecisionResult()
    verdict_pcr(1.10, 1.1, out_mid)
    assert out_mid.verdicts["pcrContrarian"] == "Normal"
    assert not any(sig.signal_id.startswith("pcr:contrarian") for sig in out_mid.active_signals)


def test_serializer_exports_portfolio_greeks_and_contrarian_pcr(tmp_path):
    import pandas as pd

    spot = 24500.0
    df = pd.DataFrame(
        [
            {
                "StrikePrice": 24400, "Expiry": "04-Jul-2026",
                "CE_OI": 1000, "PE_OI": 2000, "CE_ChgOI": 50, "PE_ChgOI": 200,
                "CE_Volume": 4000, "PE_Volume": 5000, "CE_LTP": 210.0, "PE_LTP": 70.0,
                "CE_IV": 14.0, "PE_IV": 14.8, "CE_Change": 3.0, "PE_Change": -2.0, "Spot": spot,
            },
            {
                "StrikePrice": 24500, "Expiry": "04-Jul-2026",
                "CE_OI": 1000, "PE_OI": 2000, "CE_ChgOI": 100, "PE_ChgOI": 300,
                "CE_Volume": 7000, "PE_Volume": 8000, "CE_LTP": 145.0, "PE_LTP": 115.0,
                "CE_IV": 13.8, "PE_IV": 14.2, "CE_Change": 4.0, "PE_Change": -3.0, "Spot": spot,
            },
            {
                "StrikePrice": 24600, "Expiry": "04-Jul-2026",
                "CE_OI": 1000, "PE_OI": 2000, "CE_ChgOI": 100, "PE_ChgOI": 150,
                "CE_Volume": 5000, "PE_Volume": 3000, "CE_LTP": 90.0, "PE_LTP": 165.0,
                "CE_IV": 14.0, "PE_IV": 14.5, "CE_Change": -1.0, "PE_Change": 2.0, "Spot": spot,
            },
        ]
    )
    df_idx = pd.DataFrame([{"Symbol": "NIFTY", "Change": 40.0, "% Change": 0.16}])
    df_fut = pd.DataFrame([{"Contract": "NIFTY-JUL", "LTP": 24530.0, "OI": 100000, "Change": 42.0, "PctChange": 0.17}])

    er = build_engine_result(
        df, df, df_idx, df_fut, None,
        symbol="NIFTY", expiry="04-Jul-2026", dte=5, lot_size=75, india_vix=14.0,
    )
    payload = export_dashboard_json(
        df, er.master, er.to_ctx_dict(), "NIFTY", "04-Jul-2026", 5,
        engine_result=er, out_path=str(tmp_path / "dash.json"),
    )
    assert payload["totalPCR"] == 2.0
    assert payload["pcrContrarian"] == "Overbought"
    assert payload["strategies"]
    assert all(s.get("portfolioGreeks") is not None for s in payload["strategies"])
