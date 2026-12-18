"""Tests for IV skew metrics (25D wing skew, smile slope) and term structure."""

from __future__ import annotations

import pandas as pd

from application.dashboard.serializer import export_dashboard_json
from decision.engine import build_engine_result
from oi.chain_metrics import compute_iv_skew_metrics


def test_compute_iv_skew_metrics_uses_25d_greeks_and_computes_smile():
    df = pd.DataFrame(
        [
            {"StrikePrice": 24_300, "CE_IV": 16.0, "PE_IV": 17.5},
            {"StrikePrice": 24_400, "CE_IV": 14.8, "PE_IV": 15.6},
            {"StrikePrice": 24_500, "CE_IV": 13.8, "PE_IV": 14.2},  # ATM
            {"StrikePrice": 24_600, "CE_IV": 13.9, "PE_IV": 14.3},
            {"StrikePrice": 24_700, "CE_IV": 14.5, "PE_IV": 15.0},
        ]
    )
    greeks = pd.DataFrame(
        [
            {"Strike": 24_300, "cDelta": 0.78, "pDelta": -0.24},
            {"Strike": 24_400, "cDelta": 0.65, "pDelta": -0.35},
            {"Strike": 24_500, "cDelta": 0.51, "pDelta": -0.49},
            {"Strike": 24_600, "cDelta": 0.36, "pDelta": -0.64},
            {"Strike": 24_700, "cDelta": 0.23, "pDelta": -0.77},
        ]
    )

    res = compute_iv_skew_metrics(df, greeks_table=greeks, spot=24_500.0, atm_strike=24_500.0)
    assert res["atm_ce_iv"] == 13.8
    assert res["atm_pe_iv"] == 14.2
    assert res["atm_iv_skew"] == 0.4
    assert res["otm_put_iv_25d"] == 17.5
    assert res["otm_call_iv_25d"] == 14.5
    assert res["wing_skew_25d"] == 3.0
    assert res["smile_slope"] == 2.0  # (17.5 + 14.5)/2 - (13.8 + 14.2)/2 = 16.0 - 14.0
    assert res["skew_regime"] == "Put Skew"


def test_compute_iv_skew_metrics_falls_back_when_deltas_absent():
    df = pd.DataFrame(
        [
            {"StrikePrice": 24_300, "CE_IV": 0.14, "PE_IV": 0.13},
            {"StrikePrice": 24_400, "CE_IV": 0.14, "PE_IV": 0.135},
            {"StrikePrice": 24_500, "CE_IV": 0.14, "PE_IV": 0.14},
            {"StrikePrice": 24_600, "CE_IV": 0.15, "PE_IV": 0.14},
            {"StrikePrice": 24_700, "CE_IV": 0.16, "PE_IV": 0.14},
        ]
    )
    res = compute_iv_skew_metrics(df, greeks_table=None, spot=24_500.0, atm_strike=24_500.0)
    assert res["otm_put_iv_25d"] == 13.0
    assert res["otm_call_iv_25d"] == 16.0
    assert res["wing_skew_25d"] == -3.0
    assert res["skew_regime"] == "Call Skew"


def test_engine_and_serializer_export_iv_skew_and_sorted_term_structure(tmp_path):
    spot = 24_500.0
    near_df = pd.DataFrame(
        [
            {
                "StrikePrice": 24_300, "Expiry": "04-Jul-2026",
                "CE_OI": 800, "PE_OI": 1800, "CE_ChgOI": 50, "PE_ChgOI": 200,
                "CE_Volume": 3000, "PE_Volume": 5000, "CE_LTP": 260.0, "PE_LTP": 65.0,
                "CE_IV": 14.5, "PE_IV": 16.5, "CE_Change": 2.0, "PE_Change": -2.0, "Spot": spot,
            },
            {
                "StrikePrice": 24_500, "Expiry": "04-Jul-2026",
                "CE_OI": 1500, "PE_OI": 1600, "CE_ChgOI": 200, "PE_ChgOI": 250,
                "CE_Volume": 7000, "PE_Volume": 8000, "CE_LTP": 145.0, "PE_LTP": 115.0,
                "CE_IV": 13.5, "PE_IV": 14.0, "CE_Change": 4.0, "PE_Change": -3.0, "Spot": spot,
            },
            {
                "StrikePrice": 24_700, "Expiry": "04-Jul-2026",
                "CE_OI": 1900, "PE_OI": 700, "CE_ChgOI": 220, "PE_ChgOI": 40,
                "CE_Volume": 6000, "PE_Volume": 2000, "CE_LTP": 60.0, "PE_LTP": 240.0,
                "CE_IV": 14.2, "PE_IV": 15.0, "CE_Change": -1.0, "PE_Change": 3.0, "Spot": spot,
            },
        ]
    )
    monthly_df = near_df.copy()
    monthly_df["Expiry"] = "30-Jul-2026"
    monthly_df["CE_IV"] = [15.5, 15.0, 15.2]
    monthly_df["PE_IV"] = [17.8, 15.4, 15.8]

    df_idx = pd.DataFrame([{"Symbol": "NIFTY", "Change": 50.0, "% Change": 0.2}])
    df_fut = pd.DataFrame([{"Contract": "NIFTY-JUL", "LTP": 24535.0, "OI": 100000, "Change": 52.0, "PctChange": 0.21}])

    er_near = build_engine_result(
        near_df, near_df, df_idx, df_fut, None,
        symbol="NIFTY", expiry="04-Jul-2026", dte=3, lot_size=75, india_vix=14.0,
    )
    er_monthly = build_engine_result(
        monthly_df, monthly_df, df_idx, None, None,
        symbol="NIFTY", expiry="30-Jul-2026", dte=29, lot_size=75, india_vix=14.0,
    )

    payload = export_dashboard_json(
        near_df,
        er_near.master,
        er_near.to_ctx_dict(),
        "NIFTY",
        "04-Jul-2026",
        3,
        engine_result=er_near,
        out_path=str(tmp_path / "dash.json"),
        extra_chains={"30-Jul-2026": (monthly_df, er_monthly.master, er_monthly.to_ctx_dict(), 29)},
    )
    assert payload["ivSkewMetrics"]["wingSkew25d"] is not None
    assert payload["ivSkewMetrics"]["skewRegime"] == "Put Skew"
    term = payload["ivTermStructure"]
    assert [p["expiry"] for p in term] == ["04-Jul-2026", "30-Jul-2026"]
    assert term[0]["dte"] == 3 and term[0]["isPrimary"] is True
    assert term[1]["dte"] == 29 and term[1]["atmIV"] == 15.2
    assert term[1]["wingSkew25d"] == 2.6
