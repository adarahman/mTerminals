"""Tests for Put-Call Parity synthetic futures computation and payload wiring."""

from __future__ import annotations

import math

import pandas as pd

from oi.chain_metrics import compute_synthetic_future
from oi.pricing import ANNUAL_RISK_FREE_RATE, bs_call, bs_put


def test_synthetic_future_recovers_forward_from_put_call_parity():
    spot = 24_500.0
    dte = 7
    t_years = dte / 365.0
    r = ANNUAL_RISK_FREE_RATE
    q = 0.0123
    sigma = 0.14
    expected_forward = spot * math.exp((r - q) * t_years)

    rows = []
    for strike in (24_450, 24_500, 24_550):
        c = bs_call(spot, strike, t_years, r, sigma, q)
        p = bs_put(spot, strike, t_years, r, sigma, q)
        rows.append(
            {
                "StrikePrice": strike,
                "CE_LTP": c,
                "PE_LTP": p,
            }
        )
    df = pd.DataFrame(rows)

    res = compute_synthetic_future(
        df, spot=spot, atm_strike=24_500, dte=dte, risk_free_rate=r
    )
    assert res["price"] is not None
    assert abs(res["price"] - expected_forward) < 0.05
    assert abs(res["basis"] - (expected_forward - spot)) < 0.05
    assert res["strike"] == 24_500
    assert res["price_basis"] == "LTP"
    assert res["strikes_used"] == 3


def test_synthetic_future_prefers_mid_prices_and_resists_single_outlier():
    spot = 25_000.0
    # Two clean strikes imply 25040.0; one strike has stale LTPs vs clean mid-prices.
    df = pd.DataFrame(
        [
            {
                "StrikePrice": 24_950,
                "CE_LTP": 210.0,
                "PE_LTP": 120.0,
                "CE_BidPrice": 179.0,
                "CE_AskPrice": 181.0,
                "PE_BidPrice": 89.0,
                "PE_AskPrice": 91.0,
            },
            {
                "StrikePrice": 25_000,
                "CE_LTP": 160.0,
                "PE_LTP": 120.0,
                "CE_BidPrice": 149.0,
                "CE_AskPrice": 151.0,
                "PE_BidPrice": 109.0,
                "PE_AskPrice": 111.0,
            },
            {
                "StrikePrice": 25_050,
                "CE_LTP": 500.0,  # outlier LTP ignored because mid-price is valid
                "PE_LTP": 10.0,
                "CE_BidPrice": 124.0,
                "CE_AskPrice": 126.0,
                "PE_BidPrice": 134.0,
                "PE_AskPrice": 136.0,
            },
        ]
    )

    res = compute_synthetic_future(df, spot=spot, atm_strike=25_000, dte=0)
    assert res["price"] == 25_040.0
    assert res["basis"] == 40.0
    assert res["price_basis"] == "mid-price"
    assert res["strikes_used"] == 3


def test_synthetic_future_fails_closed_when_legs_missing():
    df_empty = pd.DataFrame()
    assert compute_synthetic_future(df_empty, spot=24_000.0)["price"] is None

    df_one_sided = pd.DataFrame(
        [{"StrikePrice": 24_000, "CE_LTP": 120.0, "PE_LTP": 0.0}]
    )
    res = compute_synthetic_future(df_one_sided, spot=24_000.0)
    assert res["price"] is None
    assert res["basis"] is None
    assert res["price_basis"] == "unavailable"
    assert res["strikes_used"] == 0


def test_build_engine_result_and_serializer_export_synthetic_future(tmp_path):
    from application.dashboard.serializer import export_dashboard_json
    from decision.engine import build_engine_result

    spot = 24_500.0
    df = pd.DataFrame(
        [
            {
                "StrikePrice": 24_450,
                "Expiry": "04-Jul-2026",
                "CE_OI": 1000,
                "PE_OI": 1200,
                "CE_ChgOI": 100,
                "PE_ChgOI": 150,
                "CE_Volume": 5000,
                "PE_Volume": 6000,
                "CE_LTP": 180.0,
                "PE_LTP": 100.0,
                "CE_IV": 14.0,
                "PE_IV": 14.5,
                "CE_Change": 5.0,
                "PE_Change": -4.0,
                "Spot": spot,
            },
            {
                "StrikePrice": 24_500,
                "Expiry": "04-Jul-2026",
                "CE_OI": 1500,
                "PE_OI": 1600,
                "CE_ChgOI": 200,
                "PE_ChgOI": 250,
                "CE_Volume": 7000,
                "PE_Volume": 8000,
                "CE_LTP": 145.0,
                "PE_LTP": 115.0,
                "CE_IV": 13.8,
                "PE_IV": 14.2,
                "CE_Change": 4.0,
                "PE_Change": -3.0,
                "Spot": spot,
            },
        ]
    )
    df_idx = pd.DataFrame([{"Symbol": "NIFTY", "Change": 50.0, "% Change": 0.2}])
    df_fut = pd.DataFrame([{"Contract": "NIFTY-JUL", "LTP": 24535.0, "OI": 100000, "Change": 52.0, "PctChange": 0.21}])

    er = build_engine_result(
        df,
        df,
        df_idx,
        df_fut,
        None,
        symbol="NIFTY",
        expiry="04-Jul-2026",
        dte=5,
        lot_size=75,
        india_vix=14.0,
    )
    assert er.synthetic_future is not None
    assert er.synthetic_basis is not None
    assert er.synthetic_future > spot

    payload = export_dashboard_json(
        df,
        er.master,
        er.to_ctx_dict(),
        "NIFTY",
        "04-Jul-2026",
        5,
        engine_result=er,
        out_path=str(tmp_path / "dash.json"),
        extra_chains={"11-Jul-2026": (df, er.master, er.to_ctx_dict(), 12)},
    )
    assert payload["syntheticFuture"] == er.synthetic_future
    assert payload["syntheticBasis"] == er.synthetic_basis
    assert payload["syntheticFutureDetails"]["priceBasis"] == "LTP"
    assert payload["chainMeta"]["11-Jul-2026"]["syntheticFuture"] == er.synthetic_future
