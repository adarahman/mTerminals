"""Unit tests for persistent daily IV/HV history, event calendar, risk meters, and advisories."""

from __future__ import annotations

import json
from datetime import date

from core.domain import DecisionResult
from decision.decision_engine import emit_quant_advisory_signals
from decision.signal_builder import build_pre_trade_checklist, verdict_iv
from oi.chain_metrics import _compute_iv_rank_hv30, compute_iv_percentile, detect_vol_oi_churn
from oi.event_calendar import get_upcoming_events
from oi.vol_history import (
    compute_realized_hv,
    load_daily_spot_closes,
    load_daily_vol_history,
    record_daily_vol_sample,
    reset_vol_history_cache,
)
from risk.risk_meters import _build_risk_meters


def _meter(meters, name):
    return next(m for m in meters if m["name"] == name)


def test_vol_history_drives_real_iv_rank_percentile_and_hv30(tmp_path):
    store_path = str(tmp_path / "daily_vol_history.json")
    reset_vol_history_cache()
    samples = [
        ("2026-12-01", 25000.0, 10.0),
        ("2026-12-02", 25150.0, 12.0),
        ("2026-12-03", 25020.0, 14.0),
        ("2026-12-04", 25280.0, 16.0),
        ("2026-12-05", 25100.0, 20.0),
        ("2026-12-08", 25280.4, 18.0),
    ]
    for day, spot, iv in samples:
        record_daily_vol_sample(
            "NIFTY",
            spot=spot,
            atm_iv=iv,
            trade_date=day,
            persist_path=store_path,
            force_save=True,
        )

    # Decimal IV updates today's row in-place rather than duplicating date.
    record_daily_vol_sample(
        "NIFTY",
        spot=25280.4,
        atm_iv=0.19,
        trade_date="2026-12-08",
        persist_path=store_path,
        force_save=True,
    )

    df = load_daily_vol_history("NIFTY", persist_path=store_path)
    assert len(df) == 6
    assert "StrikePrice" not in df.columns

    iv_rank, hv30 = _compute_iv_rank_hv30(df, 0.19, 25300)
    iv_pct = compute_iv_percentile(df, 25300)

    assert iv_rank == 90.0
    assert iv_pct == 80.0
    assert hv30 > 0.0
    reset_vol_history_cache()


def test_load_daily_spot_closes_and_realized_hv(tmp_path):
    bars = [{"c": 25000.0 + (i % 3) * 120.0 - (i % 2) * 80.0} for i in range(35)]
    (tmp_path / "NIFTY_EQ_CASH_1D_730.json").write_text(json.dumps(bars), encoding="utf-8")

    closes = load_daily_spot_closes("NIFTY", market_history_dir=str(tmp_path), tail=31)
    assert len(closes) == 31
    hv = compute_realized_hv(closes)
    assert hv is not None and hv > 0.0


def test_event_calendar_filters_symbol_and_lookahead(tmp_path):
    cal_path = tmp_path / "market_events.json"
    missing = get_upcoming_events("NIFTY", today=date(2026, 12, 27), calendar_path=str(cal_path))
    assert missing["available"] is False and missing["active"] is False

    events = [
        {"date": "2026-12-29", "symbol": "ALL", "label": "RBI MPC", "impact": "high"},
        {"date": "2026-12-28", "symbol": "INFY", "label": "INFY Earnings", "impact": "high"},
        {"date": "2027-01-15", "symbol": "ALL", "label": "Too Far", "impact": "high"},
    ]
    cal_path.write_text(json.dumps(events), encoding="utf-8")

    nifty = get_upcoming_events("NIFTY", today=date(2026, 12, 27), lookahead_days=3, calendar_path=str(cal_path))
    assert nifty["available"] is True and nifty["active"] is True
    assert nifty["nearestEvent"]["label"] == "RBI MPC"
    assert nifty["daysToEvent"] == 2
    assert len(nifty["events"]) == 1

    infy = get_upcoming_events("INFY", today=date(2026, 12, 27), lookahead_days=3, calendar_path=str(cal_path))
    assert infy["nearestEvent"]["label"] == "INFY Earnings"
    assert len(infy["events"]) == 2


def test_risk_meters_use_spread_and_upcoming_events():
    meters = _build_risk_meters(
        atm_delta=0.5,
        atm_gamma=0.01,
        base_iv=0.16,
        atm_theta=-5.0,
        lot_size=65,
        dte=12,
        pcr=1.0,
        spread_pct=3.0,
        spread_widening=True,
        upcoming_event_active=True,
    )
    assert _meter(meters, "Liquidity Risk")["pct"] == 75
    assert _meter(meters, "Event Risk")["pct"] == 90


def test_advisory_signals_for_wall_migration_and_upcoming_event():
    out = DecisionResult()
    out.bias = "BULLISH"
    out.confidence = 70
    emit_quant_advisory_signals(
        out,
        {
            "oiMigration": {
                "available": True,
                "windowMinutes": 15,
                "call": {"direction": "UP", "fromStrike": 25300, "toStrike": 25500},
                "put": {"direction": "DOWN", "fromStrike": 25200, "toStrike": 25000},
            },
            "upcomingEvents": {
                "available": True,
                "active": True,
                "summary": "Upcoming event: RBI MPC tomorrow — elevated Vega risk",
            },
        },
    )
    assert out.bias == "BULLISH" and out.confidence == 70
    ids = {sig.signal_id for sig in out.active_signals}
    assert {"oi:wall-migration-call", "oi:wall-migration-put", "event:upcoming-vega-crush"}.issubset(ids)


def test_verdict_iv_includes_percentile_regimes():
    out_hi = DecisionResult()
    verdict_iv(0.20, 75.0, out_hi, iv_percentile=86.0)
    assert "High (>80%)" in out_hi.verdicts["ivPercentile"]

    out_lo = DecisionResult()
    verdict_iv(0.11, 20.0, out_lo, iv_percentile=12.0)
    assert "Compressed (<20%)" in out_lo.verdicts["ivPercentile"]


def test_pre_trade_checklist_bullish_alignment_and_short_covering_filter():
    aligned = build_pre_trade_checklist(
        bias="BULLISH",
        action_type="BUY_CE",
        price_action={"available": True, "state": "confirms", "keyLevelState": "above_resistance", "extendedMovePct": 0.42},
        coi_breakout={"available": True, "state": "BULLISH_COI_BREAKOUT"},
        market_regime={"regime": "Long Build-up"},
        iv_premium_context={"available": True, "ce": {"ivChange": 0.8}, "pe": {"ivChange": 0.4}},
    )
    assert aligned["passedCount"] == 4
    assert aligned["aligned"] is True
    assert aligned["required"] == 3

    covering_only = build_pre_trade_checklist(
        bias="BULLISH",
        action_type="BUY_CE",
        price_action={"available": True, "state": "confirms", "keyLevelState": "inside_key_levels"},
        coi_breakout={"available": True, "state": "NEUTRAL"},
        market_regime={"regime": "Short Covering"},
        iv_premium_context={"available": True, "ce": {"ivChange": -0.5}, "pe": {"ivChange": -0.3}},
    )
    by_key = {c["key"]: c for c in covering_only["checks"]}
    assert by_key["futures_confirmation"]["passed"] is False
    assert "not fresh OI expansion" in by_key["futures_confirmation"]["detail"]
    assert by_key["volatility_confirmation"]["passed"] is False
    assert covering_only["passedCount"] == 1
    assert covering_only["aligned"] is False


def test_pre_trade_checklist_seller_volatility_rule():
    res = build_pre_trade_checklist(
        bias="BEARISH",
        action_type="SELL_CE",
        price_action={"available": True, "state": "confirms", "keyLevelState": "inside_key_levels"},
        coi_breakout={"available": True, "state": "BEARISH_COI_BREAKOUT"},
        market_regime={"regime": "Short Build-up"},
        iv_percentile=84.0,
    )
    by_key = {c["key"]: c for c in res["checks"]}
    assert by_key["volatility_confirmation"]["passed"] is True
    assert res["passedCount"] == 4
    assert res["aligned"] is True


def test_detect_vol_oi_churn_flags_scalper_turnover():
    rows = [
        {"strike": 25300, "ceOI": 100000, "ceVol": 220000, "ceChgOI": 1200, "peOI": 80000, "peVol": 160000, "peChgOI": 25000},
        {"strike": 25400, "ceOI": 50000, "ceVol": 500, "ceChgOI": 100, "peOI": 50000, "peVol": 500, "peChgOI": 100},
    ]
    hits = detect_vol_oi_churn(rows)
    assert len(hits) == 1
    assert hits[0]["strike"] == 25300
    assert hits[0]["type"] == "CE"
    assert hits[0]["volOiRatio"] == 2.2


def test_build_greeks_table_normalizes_vex_cex_and_avoids_double_lot_size():
    import numpy as np
    import pandas as pd
    from oi.chain_metrics import _build_greeks_table
    from oi.pricing import ANNUAL_RISK_FREE_RATE, bs_charm, bs_vanna

    spot, base_iv, dte, lot_size = 25000.0, 0.16, 2, 65
    t = dte / 365.0
    raw_df = pd.DataFrame({
        "StrikePrice": [25200.0],
        "CE_OI": [1000.0],
        "PE_OI": [200.0],
        "CE_IV": [16.0],
        "PE_IV": [16.0],
    })
    master_df = pd.DataFrame({
        "strike": [25200.0],
        "ce_oi": [1000.0 * lot_size],
        "pe_oi": [200.0 * lot_size],
        "ce_iv": [16.0],
        "pe_iv": [16.0],
    })

    tbl_raw = _build_greeks_table(raw_df, spot, base_iv, dte, lot_size)
    tbl_master = _build_greeks_table(master_df, spot, base_iv, dte, lot_size, oi_includes_lot_size=True)

    # Identical exposure regardless of whether input OI is raw lots or lot-scaled qty.
    assert np.isclose(tbl_raw.loc[0, "netGEX"], tbl_master.loc[0, "netGEX"])
    assert np.isclose(tbl_raw.loc[0, "netVEX"], tbl_master.loc[0, "netVEX"])
    assert np.isclose(tbl_raw.loc[0, "netCEX"], tbl_master.loc[0, "netCEX"])

    # Verify VEX is per-1% IV (* 0.01) and CEX is per calendar day (/ 365).
    net_qty = (1000.0 - 200.0) * lot_size
    exp_vex = net_qty * bs_vanna(spot, 25200.0, t, ANNUAL_RISK_FREE_RATE, 0.16) * (spot / 1e9) * 0.01
    exp_cex = (
        1000.0 * lot_size * bs_charm(spot, 25200.0, t, ANNUAL_RISK_FREE_RATE, 0.16, "C")
        - 200.0 * lot_size * bs_charm(spot, 25200.0, t, ANNUAL_RISK_FREE_RATE, 0.16, "P")
    ) * (spot / 1e9) / 365.0
    assert np.isclose(tbl_master.loc[0, "netVEX"], exp_vex)
    assert np.isclose(tbl_master.loc[0, "netCEX"], exp_cex)


def test_fii_participant_divergence_and_retail_trap_advisories():
    out = DecisionResult()
    out.bias = "BULLISH"
    out.confidence = 65
    emit_quant_advisory_signals(
        out,
        {
            "fiiDiiSentiment": {
                "source_date": "2026-12-24",
                "fii_index_fut_net": -111257,
                "pro_index_fut_net": -24166,
                "fii_opt_index_put_net": 381409,
                "retail_opt_index_put_net": -646603,
            }
        },
    )
    assert out.bias == "BULLISH" and out.confidence == 65
    ids = {sig.signal_id for sig in out.active_signals}
    assert {"fii:participant-divergence", "fii:retail-trap-watch"}.issubset(ids)

    quiet = DecisionResult()
    quiet.bias = "BEARISH"
    emit_quant_advisory_signals(
        quiet,
        {
            "fiiDiiSentiment": {
                "source_date": "2026-12-24",
                "fii_index_fut_net": -111257,
                "pro_index_fut_net": -24166,
                "fii_opt_index_put_net": 50000,
                "retail_opt_index_put_net": -50000,
            }
        },
    )
    assert quiet.active_signals == []
