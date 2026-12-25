"""Tests for shared option-chain quality, parity, and broker-switch spot guards."""

from __future__ import annotations

from types import SimpleNamespace

import pandas as pd

from analytics.oversold_oi_support import (
    intraday_extreme_moves,
    reset_spot_rsi_history,
    update_spot_rsi,
)
from decision.decision_engine import DecisionEngine
from oi.chain_metrics import (
    _build_greeks_table,
    _summarize_gex,
    assess_chain_quality,
    compute_expected_move,
    compute_iv_percentile,
    detect_unusual_vol_oi,
)


def _make_engine_result(df_clean, *, spot: float, symbol: str = "PNB", provider: str = "NSE_BSE"):
    if df_clean is not None:
        df_clean.attrs["data_provider"] = provider
    return SimpleNamespace(
        symbol=symbol,
        expiry="29-Dec-2026",
        dte=4,
        spot=spot,
        atm=142.0,
        strike_step=2,
        lot_size=8000,
        india_vix=12.7,
        base_iv=25.0,
        iv_rank=35.0,
        total_pcr=1.5,
        oi_chg_pcr=1.2,
        max_pain=143.0,
        max_pain_dist=0.5,
        ce_wall=150.0,
        pe_wall=135.0,
        basis=0.5,
        bias="Bullish",
        fut_signal="Long Buildup",
        fut_oi=100000.0,
        fut_ltp=spot + 0.5,
        fut_vwap=spot,
        spot_chg_pct=0.5,
        ce_premium=1.6,
        pe_premium=1.47,
        atm_theta=-0.2,
        vel_df=None,
        vol_oi_ratios={},
        smart_money_top=None,
        capital_metrics=None,
        master=None,
        df_clean=df_clean,
        market_regime={"regime": "Long Buildup", "confidence": 60},
    )


def test_assess_chain_quality_flags_sparse_chain_and_skips_empty():
    assert assess_chain_quality(None, 142.49)["healthy"] is True
    assert assess_chain_quality(pd.DataFrame(), 142.49)["checked"] is False

    sparse = pd.DataFrame([
        {"StrikePrice": 150, "CE_LTP": 0.19, "PE_LTP": 8.0, "CE_OI": 1317, "PE_OI": 560},
    ])
    res = assess_chain_quality(sparse, 142.49)
    assert res["checked"] is True
    assert res["healthy"] is False
    assert res["min_strikes_ok"] is False
    assert "sparse_chain:1_strikes" in res["issues"]


def test_assess_chain_quality_flags_spot_parity_mismatch_and_accepts_healthy():
    bad_rows = pd.DataFrame([
        {"StrikePrice": 115, "CE_LTP": 27.30, "PE_LTP": 0.01, "CE_OI": 6, "PE_OI": 56, "CE_Volume": 10, "PE_Volume": 10},
        {"StrikePrice": 120, "CE_LTP": 22.70, "PE_LTP": 0.02, "CE_OI": 19, "PE_OI": 200, "CE_Volume": 10, "PE_Volume": 10},
        {"StrikePrice": 125, "CE_LTP": 18.80, "PE_LTP": 0.02, "CE_OI": 33, "PE_OI": 186, "CE_Volume": 10, "PE_Volume": 10},
        {"StrikePrice": 130, "CE_LTP": 12.69, "PE_LTP": 0.11, "CE_OI": 81, "PE_OI": 500, "CE_Volume": 10, "PE_Volume": 10},
        {"StrikePrice": 140, "CE_LTP": 2.80, "PE_LTP": 0.67, "CE_OI": 265, "PE_OI": 378, "CE_Volume": 10, "PE_Volume": 10},
    ])
    bad = assess_chain_quality(bad_rows, 119.74)
    assert bad["healthy"] is False
    assert bad["parity_ok"] is False
    assert bad["parity_spot"] is not None and 141.0 <= bad["parity_spot"] <= 144.0
    assert any(issue.startswith("spot_parity_mismatch:") for issue in bad["issues"])

    good = assess_chain_quality(bad_rows, 142.49)
    assert good["healthy"] is True
    assert good["parity_ok"] is True
    assert good["issues"] == []


def test_decision_engine_degrades_sparse_and_parity_broken_chains():
    reset_spot_rsi_history()
    engine = DecisionEngine()
    ctx = {"_decision_timestamp": "2026-12-25T18:10:44+05:30", "_state_version": "v1"}

    sparse = pd.DataFrame([
        {"StrikePrice": 150, "CE_LTP": 0.19, "PE_LTP": 8.0, "CE_OI": 1317, "PE_OI": 560},
    ])
    out_sparse = engine.evaluate(_make_engine_result(sparse, spot=142.49), ctx)
    assert out_sparse.degraded is True
    assert "chain_quality" in out_sparse.missing_inputs
    assert out_sparse.confidence <= 35
    assert out_sparse.action_type == "WAIT"
    assert any(sig.signal_id == "data:chain-quality" for sig in out_sparse.active_signals)

    bad_parity = pd.DataFrame([
        {"StrikePrice": 115, "CE_LTP": 27.30, "PE_LTP": 0.01, "CE_OI": 6, "PE_OI": 56},
        {"StrikePrice": 120, "CE_LTP": 22.70, "PE_LTP": 0.02, "CE_OI": 19, "PE_OI": 200},
        {"StrikePrice": 125, "CE_LTP": 18.80, "PE_LTP": 0.02, "CE_OI": 33, "PE_OI": 186},
        {"StrikePrice": 130, "CE_LTP": 12.69, "PE_LTP": 0.11, "CE_OI": 81, "PE_OI": 500},
        {"StrikePrice": 140, "CE_LTP": 2.80, "PE_LTP": 0.67, "CE_OI": 265, "PE_OI": 378},
    ])
    out_parity = engine.evaluate(_make_engine_result(bad_parity, spot=119.74, provider="PAYTM"), ctx)
    assert out_parity.degraded is True
    assert out_parity._debug["chain_quality"]["parity_ok"] is False
    # The corrupted 119.74 spot must NOT enter minute-close history (142.49 stays intact).
    extremes = intraday_extreme_moves("PNB", min_points=1)
    assert extremes is not None
    assert extremes["sessionLow"] == 142.49
    assert extremes["sessionHigh"] == 142.49


def test_update_spot_rsi_resets_series_on_large_provider_switch_jump():
    reset_spot_rsi_history()
    for minute in range(6):
        update_spot_rsi("PNB", 142.49, f"2026-12-25T18:0{minute}:00+05:30", provider="KOTAK")
    assert intraday_extreme_moves("PNB") is not None

    # Switching provider with a >2.5% jump must clear stale prior-provider history.
    update_spot_rsi("PNB", 119.74, "2026-12-25T18:06:00+05:30", provider="PAYTM")
    assert intraday_extreme_moves("PNB") is None

    # Same-provider volatility must keep history intact.
    for minute in range(7, 13):
        px = 142.0 if minute % 2 == 0 else 135.0
        update_spot_rsi("PNB", px, f"2026-12-25T18:{minute:02d}:00+05:30", provider="PAYTM")
    assert intraday_extreme_moves("PNB") is not None


def test_compute_expected_move_prefers_straddle_and_falls_back_to_iv():
    em = compute_expected_move(
        spot=25000.0,
        atm=25000.0,
        ce_premium=110.0,
        pe_premium=90.0,
        atm_iv=0.14,
        dte=4.0,
    )
    assert em["basis"] == "straddle"
    assert em["move"] == 200.0
    assert em["lower"] == 24800.0
    assert em["upper"] == 25200.0
    assert em["movePct"] == 0.8
    assert em["iv1sd"] is not None and em["iv1sd"] > 0

    iv_only = compute_expected_move(
        spot=25000.0,
        atm=25000.0,
        ce_premium=0.0,
        pe_premium=0.0,
        atm_iv=14.0,
        dte=4.0,
    )
    assert iv_only["basis"] == "iv_1sd"
    assert iv_only["move"] == iv_only["iv1sd"]
    assert compute_expected_move(0.0, 0.0, 0.0, 0.0, 0.0, 0.0) is None


def test_compute_iv_percentile_handles_spikes_and_short_history():
    assert compute_iv_percentile(None, 25000.0) is None
    short = pd.DataFrame([{"StrikePrice": 25000, "CE_IV": v} for v in (12, 13, 14)])
    assert compute_iv_percentile(short, 25000.0) is None

    # One extreme spike (60%) depresses IV Rank, while IVP reflects that 4 of 5 prior samples were below 15%.
    hist = pd.DataFrame([{"StrikePrice": 25000, "CE_IV": v} for v in (10, 11, 12, 13, 60, 15)])
    assert compute_iv_percentile(hist, 25000.0) == 80.0

    # Works with decimal IVs too.
    hist_dec = pd.DataFrame([{"StrikePrice": 25000, "CE_IV": v} for v in (0.10, 0.12, 0.14, 0.16, 0.13)])
    assert compute_iv_percentile(hist_dec, 25000.0) == 50.0


def test_greeks_table_and_summary_include_vex_cex_and_expiry_pin():
    df = pd.DataFrame([
        {"StrikePrice": 24800, "CE_OI": 1000, "PE_OI": 5000, "CE_IV": 14.0, "PE_IV": 16.0},
        {"StrikePrice": 25000, "CE_OI": 8000, "PE_OI": 2000, "CE_IV": 13.5, "PE_IV": 14.0},
        {"StrikePrice": 25200, "CE_OI": 3000, "PE_OI": 500, "CE_IV": 13.8, "PE_IV": 14.5},
    ])
    tbl = _build_greeks_table(df, spot=25000.0, base_iv=0.14, dte=1, lot_size=75)
    assert {"netGEX", "netVEX", "netCEX"}.issubset(tbl.columns)

    summary_near = _summarize_gex(tbl, dte=1)
    assert summary_near["pin_strike"] == 25000.0
    assert summary_near["pin_active"] is True
    assert summary_near["total_vex"] != 0.0
    assert summary_near["total_cex"] != 0.0

    summary_far = _summarize_gex(tbl, dte=10)
    assert summary_far["pin_active"] is False


def test_detect_unusual_vol_oi_filters_small_volume_and_emits_signals():
    ratios = {
        "25000": {"ce": 3.5, "pe": 1.2, "ce_vol": 25000, "pe_vol": 5000},
        "25100": {"ce": 9.0, "pe": 0.5, "ce_vol": 200, "pe_vol": 100},   # too thin -> ignored
        "24900": {"ce": 0.8, "pe": 2.4, "ce_vol": 4000, "pe_vol": 12000},
    }
    hits = detect_unusual_vol_oi(ratios)
    assert [(h["strike"], h["type"]) for h in hits] == [(25000, "CE"), (24900, "PE")]

    reset_spot_rsi_history()
    engine = DecisionEngine()
    er = _make_engine_result(None, spot=142.49)
    er.vol_oi_ratios = ratios
    er.ce_premium = 0.10
    er.pe_premium = 0.10
    out = engine.evaluate(er, {"_decision_timestamp": "2026-12-25T18:10:00+05:30", "_state_version": "v1"})
    sig_ids = {sig.signal_id for sig in out.active_signals}
    assert "flow:unusual-vol-oi" in sig_ids
    assert "strategy:illiquid-leg" in sig_ids
    assert "Low-premium/illiquid leg(s):" in out.strategy_caution
    assert out.execute_recommended is False
