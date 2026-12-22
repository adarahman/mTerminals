"""Unit tests for decision/signal_builder.py's sub-signal scorers.

These lock in the PCR nomenclature the module docstring calls out as a
previously-fixed bug (LOW PCR = bearish, HIGH PCR = bullish) — a
regression here would be exactly the kind of silent flip that's easy to
reintroduce without a test.
"""

import pandas as pd

from decision.signal_builder import (
    score_pcr, score_engine_bias, score_futures, score_oi_velocity, detect_traps,
)
from decision.types import T, DecisionResult
from oi.pricing import DEFAULT_BASE_IV


def test_high_pcr_is_bullish():
    assert score_pcr(T.PCR_BULL_EXTREME) > 0
    assert score_pcr(T.PCR_BULL) > 0


def test_low_pcr_is_bearish():
    assert score_pcr(T.PCR_BEAR_EXTREME) < 0
    assert score_pcr(T.PCR_BEAR) < 0


def test_pcr_extreme_scores_are_stronger_than_moderate():
    assert score_pcr(T.PCR_BULL_EXTREME) > score_pcr(T.PCR_BULL)
    assert score_pcr(T.PCR_BEAR_EXTREME) < score_pcr(T.PCR_BEAR)


def test_neutral_pcr_band_is_small_and_signed_correctly():
    # Just above 1.0 (mild put-writer dominance) should be mildly bullish,
    # just below 1.0 mildly bearish, and both small relative to the
    # extreme-band scores above.
    assert 0 < score_pcr(1.05) < score_pcr(T.PCR_BULL)
    assert score_pcr(T.PCR_BEAR) < score_pcr(0.95) < 0


def test_engine_bias_direction():
    assert score_engine_bias("Strong Bullish") == 1.0
    assert score_engine_bias("Bullish") > 0
    assert score_engine_bias("Strong Bearish") == -1.0
    assert score_engine_bias("Bearish") < 0
    assert score_engine_bias("Neutral") == 0.0


def test_futures_signal_direction():
    assert score_futures("Long Buildup", basis=0) > 0
    assert score_futures("Long Build-up", basis=0) == score_futures("Long Buildup", basis=0)
    assert score_futures("Short Covering", basis=0) > 0
    assert score_futures("Short Buildup", basis=0) < 0
    assert score_futures("Short Build-up", basis=0) == score_futures("Short Buildup", basis=0)
    assert score_futures("Long Unwinding", basis=0) < 0


def test_futures_regime_contributes_to_decision_engine():
    from types import SimpleNamespace
    from decision.decision_engine import DecisionEngine

    result = DecisionEngine().evaluate(
        SimpleNamespace(
            symbol="NIFTY",
            spot=26100,
            atm=26100,
            strike_step=50,
            lot_size=65,
            dte=2,
            expiry="2026-12-08",
            total_pcr=1.1,
            oi_chg_pcr=1.1,
            ce_wall=26200,
            pe_wall=26000,
            max_pain=26100,
            max_pain_dist=0,
            india_vix=14.0,
            base_iv=0.14,
            iv_rank=35.0,
            basis=120.0,
            bias="Bullish",
            fut_signal="Long Build-up",
            fut_oi=1_000_000,
            ce_premium=100.0,
            pe_premium=100.0,
            atm_theta=-10.0,
            vel_df=None,
            vol_oi_ratios={},
            smart_money_top=None,
            trade_grade="A",
            trap_warn="None",
            wing_premiums=None,
            capital_metrics=None,
        ),
        {},
    ).to_dict()
    futures = next(c for c in result["contributors"] if c["key"] == "futures")
    assert futures["available"] is True
    assert futures["score"] == 0.9
    assert futures["weightedContribution"] > 0


def test_futures_basis_nudge_is_bounded():
    # A large positive basis nudges the score up but must not push it
    # past +1.0.
    score = score_futures("Long Buildup", basis=500)
    assert score <= 1.0


# ── detect_traps() ───────────────────────────────────────────────────────
# bear_trap_pcr_min's default used to be a hardcoded 0.80 that happened to
# match T.PCR_BEAR — now it's T.PCR_BEAR directly. These tests pin the
# trap to the canonical threshold itself (not a copy of its value), so a
# future change to T.PCR_BEAR moves the trap boundary with it instead of
# silently diverging again.

def _pe_wall_writing_vel_df(pe_wall):
    # Matches oi_analysis.get_oi_velocity()'s REAL output schema (window/
    # strike/ceNow/ceDOI/peNow/peDOI/...) — the fixture previously used
    # Strike/CE_OI_Delta/PE_OI_Delta/CE_OI/PE_OI, which is what the old
    # (buggy) detect_traps() code read, not what get_oi_velocity() ever
    # actually produces. That let this test pass without ever exercising
    # the real column-mismatch bug fixed in signal_builder.py.
    return pd.DataFrame([
        {"window": 5, "strike": pe_wall, "ceDOI": 0, "peDOI": 1_000_000,
         "ceNow": 1, "peNow": 1_000_000, "peLTPChangePct": -2.0},
    ])


def test_bear_trap_fires_below_t_pcr_bear():
    result = detect_traps(
        spot=24170, atm=24100, ce_wall=24500, pe_wall=24090, strike_step=50,
        total_pcr=T.PCR_BEAR - 0.05, base_iv=DEFAULT_BASE_IV, india_vix=15.0,
        vel_df=_pe_wall_writing_vel_df(24090),
    )
    assert result["trap_str"] == "BEAR_TRAP"


def test_bear_trap_does_not_fire_above_t_pcr_bear():
    result = detect_traps(
        spot=24170, atm=24100, ce_wall=24500, pe_wall=24090, strike_step=50,
        total_pcr=T.PCR_BEAR + 0.05, base_iv=DEFAULT_BASE_IV, india_vix=15.0,
        vel_df=_pe_wall_writing_vel_df(24090),
    )
    assert result["trap_str"] != "BEAR_TRAP"


def test_trade_grade_penalized_above_t_vix_normal():
    # Same setup, no walls near spot and no vel_df, so the only variable
    # affecting trade_grade is the VIX penalty — isolates the T.VIX_NORMAL
    # boundary from the trap-count contribution.
    kwargs = dict(spot=24170, atm=24100, ce_wall=24500, pe_wall=23800,
                  strike_step=50, total_pcr=1.0, base_iv=DEFAULT_BASE_IV,
                  vel_df=None)
    below = detect_traps(india_vix=T.VIX_NORMAL - 1, **kwargs)
    above = detect_traps(india_vix=T.VIX_NORMAL + 1, **kwargs)
    assert below["trap_str"] == "BALANCED" and above["trap_str"] == "BALANCED"
    assert below["trade_grade"] == "A"
    assert above["trade_grade"] == "B"


def test_trade_grade_penalized_further_above_24_vix():
    # Was unreachable before the vix_penalty branch order was fixed: any
    # VIX > 24 is also > T.VIX_NORMAL, so the old "> T.VIX_NORMAL" check
    # always won first and the harsher penalty never applied. Now the
    # higher threshold is checked first, so a VIX this high should grade
    # worse than one merely above T.VIX_NORMAL.
    kwargs = dict(spot=24170, atm=24100, ce_wall=24500, pe_wall=23800,
                  strike_step=50, total_pcr=1.0, base_iv=DEFAULT_BASE_IV,
                  vel_df=None)
    moderate = detect_traps(india_vix=T.VIX_NORMAL + 1, **kwargs)
    extreme = detect_traps(india_vix=25.0, **kwargs)
    assert moderate["trade_grade"] == "B"
    assert extreme["trade_grade"] == "C"


# ── score_oi_velocity() ──────────────────────────────────────────────────
# No coverage existed for this function before — it was silently returning
# 0.0 for every real vel_df (see signal_builder.py's fix docstring), so
# there was nothing here to catch it. These pin the real
# get_oi_velocity()-shaped schema (window/strike/ceNow/ceDOI/peNow/peDOI)
# so a future schema drift breaks a test instead of silently zeroing out
# the sub-score again.

def _vel_df(window=5, rows=None):
    # These fixtures model writing on additions and covering on reductions.
    rows = [dict(row) for row in (rows or [])]
    for row in rows:
        for side in ("ce", "pe"):
            doi = row.get(f"{side}DOI", 0)
            row.setdefault(f"{side}LTPChangePct", -2.0 if doi > 0 else 2.0)
    return pd.DataFrame(rows)


def test_oi_velocity_zero_on_empty_or_none():
    out = DecisionResult()
    assert score_oi_velocity(None, spot=24100, step=50, out=out) == 0.0
    assert score_oi_velocity(_vel_df(), spot=24100, step=50, out=out) == 0.0


def test_missing_or_flat_option_price_does_not_imply_writing():
    from decision.basic_scores import classify_oi_flow_direction
    from decision.signal_builder import has_oi_price_evidence

    for price_change in (None, float("nan"), 0.0, 0.1):
        assert classify_oi_flow_direction("CE", 200_000, price_change)[:2] == ("Unknown", 0.0)
        assert classify_oi_flow_direction("PE", -200_000, price_change)[:2] == ("Unknown", 0.0)
    rows = pd.DataFrame([{"window": 5, "strike": 24100, "ceNow": 1_000_000,
                          "ceDOI": 200_000, "peNow": 1_000_000, "peDOI": 0}])
    out = DecisionResult()
    assert not has_oi_price_evidence(rows)
    assert score_oi_velocity(rows, 24100, 50, out) == 0
    assert not out.active_signals
    assert "Unknown" in out.oi_annotations["24100"]["ce"]


def test_ce_writing_is_bearish():
    vel_df = _vel_df(rows=[
        {"window": 5, "strike": 24150, "ceNow": 1_000_000, "ceDOI": 200_000,
         "peNow": 500_000, "peDOI": 0},
    ])
    out = DecisionResult()
    score = score_oi_velocity(vel_df, spot=24100, step=50, out=out)
    assert score < 0


def test_pe_writing_is_bullish():
    vel_df = _vel_df(rows=[
        {"window": 5, "strike": 24050, "ceNow": 500_000, "ceDOI": 0,
         "peNow": 1_000_000, "peDOI": 200_000},
    ])
    out = DecisionResult()
    score = score_oi_velocity(vel_df, spot=24100, step=50, out=out)
    assert score > 0


def test_oi_velocity_caps_active_signals_without_dropping_score():
    rows = [
        {"window": 5, "strike": 24000 + offset * 50, "ceNow": 1_000_000, "ceDOI": 250_000,
         "peNow": 1_000_000, "peDOI": 250_000}
        for offset in range(-4, 5)
    ]
    out = DecisionResult()
    score_oi_velocity(_vel_df(rows=rows), spot=24000, step=50, out=out)
    assert len(out.oi_annotations) == 9
    assert len(out.active_signals) == 4
    assert sum(1 for sig in out.active_signals if ":ce:" in sig.signal_id) == 2
    assert sum(1 for sig in out.active_signals if ":pe:" in sig.signal_id) == 2


def test_window_filter_selects_only_matching_rows():
    # Same strike, opposite signals at the 5-min vs 15-min window — proves
    # the `window` param actually filters rather than averaging everything
    # in the DataFrame together (which is what happened before the fix,
    # since no window filtering existed at all).
    vel_df = _vel_df(rows=[
        {"window": 5,  "strike": 24150, "ceNow": 1_000_000, "ceDOI": 200_000,
         "peNow": 500_000, "peDOI": 0},
        {"window": 15, "strike": 24150, "ceNow": 1_000_000, "ceDOI": -200_000,
         "peNow": 500_000, "peDOI": 0},
    ])
    out = DecisionResult()
    score_5min  = score_oi_velocity(vel_df, spot=24100, step=50, out=out, window=5)
    score_15min = score_oi_velocity(vel_df, spot=24100, step=50, out=out, window=15)
    assert score_5min < 0
    assert score_15min > 0


def test_unknown_window_returns_zero_not_all_rows():
    vel_df = _vel_df(rows=[
        {"window": 5, "strike": 24150, "ceNow": 1_000_000, "ceDOI": 200_000,
         "peNow": 500_000, "peDOI": 0},
    ])
    out = DecisionResult()
    assert score_oi_velocity(vel_df, spot=24100, step=50, out=out, window=30) == 0.0


def test_oi_velocity_distinguishes_buying_from_writing():
    buying_calls = _vel_df(rows=[
        {"window": 5, "strike": 24150, "ceNow": 1_000_000, "ceDOI": 200_000,
         "ceLTPChangePct": 8.5, "peNow": 500_000, "peDOI": 0},
    ])
    writing_calls = _vel_df(rows=[
        {"window": 5, "strike": 24150, "ceNow": 1_000_000, "ceDOI": 200_000,
         "ceLTPChangePct": -6.5, "peNow": 500_000, "peDOI": 0},
    ])
    buying_puts = _vel_df(rows=[
        {"window": 5, "strike": 24050, "ceNow": 500_000, "ceDOI": 0,
         "peNow": 1_000_000, "peDOI": 200_000, "peLTPChangePct": 9.0},
    ])
    out_buy_ce = DecisionResult()
    out_write_ce = DecisionResult()
    out_buy_pe = DecisionResult()
    assert score_oi_velocity(buying_calls, spot=24100, step=50, out=out_buy_ce) > 0
    assert score_oi_velocity(writing_calls, spot=24100, step=50, out=out_write_ce) < 0
    assert score_oi_velocity(buying_puts, spot=24100, step=50, out=out_buy_pe) < 0
    assert any("CE Buying" in sig.text for sig in out_buy_ce.active_signals)

    # Call buying at CE wall must not fire a false BULL_TRAP as if calls were written.
    trap = detect_traps(
        spot=24120, atm=24100, ce_wall=24150, pe_wall=23900,
        strike_step=50, total_pcr=1.1, base_iv=DEFAULT_BASE_IV + 0.05,
        india_vix=15.0, vel_df=buying_calls,
    )
    assert trap["trap_str"] != "BULL_TRAP"


def test_falling_price_with_rising_futures_oi_is_short_buildup():
    from analytics.market_regime import classify_market_regime

    result = classify_market_regime(-0.47, 0.60, has_oi_data=True)
    assert result["regime"] == "Short Build-up"


def test_falling_price_with_falling_futures_oi_is_long_unwinding():
    from analytics.market_regime import classify_market_regime

    result = classify_market_regime(-0.47, -0.60, has_oi_data=True)
    assert result["regime"] == "Long Unwinding"


def test_indeterminate_regime_description_does_not_repeat_change_values():
    from analytics.market_regime import classify_market_regime

    result = classify_market_regime(0.11, -0.049, has_oi_data=True)
    assert result["regime"] == "Indeterminate"
    assert result["description"] == "Price or futures OI movement is below its regime threshold."
    assert "+0.11%" not in result["description"]
    assert "-0.05%" not in result["description"]


def test_basis_cannot_create_futures_direction_without_regime():
    assert score_futures("", basis=200) == 0.0
    assert score_futures("Unknown", basis=-200) == 0.0


def test_spread_credit_deducts_hedge_premium():
    from decision.strategy_selection import suggest_strategy

    name, strategy = suggest_strategy(
        "BULLISH", "MODERATE", 24050, 50,
        ce_ltp=70, pe_ltp=44.85, lot_size=65,
        expiry="01-Sep-2026", dte=1, vix_tag="LOW", iv_rank=35,
        wing_ltp={"pe_buy": 22.35, "ce_buy": 10},
    )
    assert name == "Bull Put Spread"
    assert strategy["netPremium"] == 22.5
    assert strategy["maxProfit"] == 1462.5
    assert strategy["maxLoss"] == 1787.5


def test_pin_risk_requires_expiry_proximity_so_grade_a_is_reachable():
    far_expiry = detect_traps(
        spot=24010, atm=24000, ce_wall=24300, pe_wall=23700, strike_step=50,
        total_pcr=1.0, base_iv=DEFAULT_BASE_IV, india_vix=15.0,
        vel_df=None, dte=3, max_pain=24000,
    )
    assert far_expiry["trap_str"] == "BALANCED"
    assert far_expiry["trade_grade"] == "A"

    expiry_day = detect_traps(
        spot=24010, atm=24000, ce_wall=24300, pe_wall=23700, strike_step=50,
        total_pcr=1.0, base_iv=DEFAULT_BASE_IV, india_vix=15.0,
        vel_df=None, dte=0.5, max_pain=24000,
    )
    assert expiry_day["trap_str"] == "PIN_RISK"
    assert expiry_day["trade_grade"] == "B"


def test_combined_view_does_not_label_two_sided_writing_as_bullish():
    from oi.oi_analysis import combined_view

    assert combined_view("Writing BuildUp", "Writing BuildUp", 5, 5) == "Range Bound"
    assert combined_view("Buying BuildUp", "Buying BuildUp", 5, 5) == "Mixed / Neutral"
    assert combined_view("Short Covering", "Short Covering", 5, 5) == "Mixed / Neutral"
    assert combined_view("Short Covering", "Writing BuildUp", 5, 5) == "Strong Bullish"
    assert combined_view("Writing BuildUp", "Short Covering", 5, 5) == "Strong Bearish"
    assert combined_view("Buying BuildUp", "Writing BuildUp", 5, 5) == "Strong Bullish"
    assert combined_view("Writing BuildUp", "Buying BuildUp", 5, 5) == "Strong Bearish"
    assert combined_view("Buying BuildUp", "Long Unwinding", 5, 5) == "Bullish"
    assert combined_view("Long Unwinding", "Buying BuildUp", 5, 5) == "Bearish"
    assert combined_view("Buying BuildUp", "Short Covering", 5, 5) == "Mixed / Neutral"


def test_effective_pcr_accounts_for_ce_and_pe_buying_contrarily():
    from decision.basic_scores import effective_pcr, score_pcr

    # Raw PCR = 80k / 120k = 0.67 (would look bearish), but 60k of CE OI is
    # CE Buying BuildUp (bullish) -> effective PCR = 140k / 60k = 2.33 (bullish).
    ce_buy_master = pd.DataFrame([
        {
            "strike": 24000, "ce_oi": 120_000, "pe_oi": 80_000,
            "ce_oi_chg": 60_000, "pe_oi_chg": 20_000,
            "ce_signal": "Buying BuildUp", "pe_signal": "Writing BuildUp",
        },
    ])
    eff_bull, meta_bull = effective_pcr(80_000 / 120_000, ce_buy_master)
    assert eff_bull > 1.4
    assert score_pcr(eff_bull) == 1.0
    assert meta_bull["adjusted"] is True

    # Raw PCR = 120k / 80k = 1.50 (would look bullish), but 60k of PE OI is
    # PE Buying BuildUp (bearish) -> effective PCR = 60k / 140k = 0.43 (bearish).
    pe_buy_master = pd.DataFrame([
        {
            "strike": 24000, "ce_oi": 80_000, "pe_oi": 120_000,
            "ce_oi_chg": 20_000, "pe_oi_chg": 60_000,
            "ce_signal": "Writing BuildUp", "pe_signal": "Buying BuildUp",
        },
    ])
    eff_bear, meta_bear = effective_pcr(120_000 / 80_000, pe_buy_master)
    assert eff_bear < 0.6
    assert score_pcr(eff_bear) == -1.0
    assert meta_bear["adjusted"] is True


def test_decision_engine_does_not_dilute_active_oi_velocity_with_flat_strikes():
    from types import SimpleNamespace
    from decision.decision_engine import DecisionEngine

    rows = [{"window": 5, "strike": 24050, "ceNow": 1_000_000, "ceDOI": 0,
             "peNow": 1_000_000, "peDOI": 200_000, "peLTPChangePct": -2.0}]
    for offset in range(1, 20):
        rows.append({"window": 5, "strike": 24050 + offset * 50,
                     "ceNow": 1_000_000, "ceDOI": 0, "peNow": 1_000_000, "peDOI": 0})
    er = SimpleNamespace(
        spot=24050, atm=24050, strike_step=50, lot_size=65, dte=3,
        expiry="2026-08-13", total_pcr=1.0, oi_chg_pcr=1.0,
        max_pain=24050, max_pain_dist=0, ce_wall=24300, pe_wall=23800,
        india_vix=15, base_iv=0.14, iv_rank=45, basis=0,
        bias="Neutral", fut_signal="", ce_premium=120, pe_premium=110,
        atm_theta=-8, vel_df=pd.DataFrame(rows), vol_oi_ratios={},
        smart_money_top=None, trade_grade="A", trap_warn="None",
        wing_premiums=None, fut_oi=1000,
    )
    res = DecisionEngine().evaluate(er, {}).to_dict()
    oi_contrib = next(c for c in res["contributors"] if c["key"] == "oi_velocity")
    assert oi_contrib["score"] == 0.15


def test_engine_walls_respect_spot_side_when_otm_oi_exists():
    from decision.engine import build_engine_result

    df = pd.DataFrame([
        {"StrikePrice": 23900.0, "Expiry": "01-Dec-2026", "Spot": 24000.0,
         "CE_OI": 9000, "CE_ChgOI": 0, "CE_Volume": 10, "CE_LTP": 150.0, "CE_Change": 0.0, "CE_IV": 14.0,
         "PE_OI": 5000, "PE_ChgOI": 0, "PE_Volume": 10, "PE_LTP": 30.0, "PE_Change": 0.0, "PE_IV": 14.0},
        {"StrikePrice": 24000.0, "Expiry": "01-Dec-2026", "Spot": 24000.0,
         "CE_OI": 2000, "CE_ChgOI": 0, "CE_Volume": 10, "CE_LTP": 90.0, "CE_Change": 0.0, "CE_IV": 14.0,
         "PE_OI": 2000, "PE_ChgOI": 0, "PE_Volume": 10, "PE_LTP": 85.0, "PE_Change": 0.0, "PE_IV": 14.0},
        {"StrikePrice": 24100.0, "Expiry": "01-Dec-2026", "Spot": 24000.0,
         "CE_OI": 4000, "CE_ChgOI": 0, "CE_Volume": 10, "CE_LTP": 35.0, "CE_Change": 0.0, "CE_IV": 14.0,
         "PE_OI": 9000, "PE_ChgOI": 0, "PE_Volume": 10, "PE_LTP": 145.0, "PE_Change": 0.0, "PE_IV": 14.0},
    ])
    er = build_engine_result(df, df, None, None, None, "NIFTY", "01-Dec-2026", dte=3, lot_size=65)
    assert er.ce_wall == 24100.0
    assert er.pe_wall == 23900.0
    assert er.wing_premiums["ce_sell"] == 35.0
    assert er.wing_premiums["pe_sell"] == 30.0


def test_suggest_strategy_uses_short_otm_leg_premiums_when_provided():
    from decision.strategy_selection import suggest_strategy

    name, strategy = suggest_strategy(
        "BULLISH", "STRONG", 24000, 100,
        ce_ltp=120.0, pe_ltp=115.0, lot_size=65,
        expiry="01-Dec-2026", dte=3, vix_tag="NORMAL", iv_rank=45,
        wing_ltp={"pe_sell": 62.0, "ce_sell": 65.0, "pe_buy": 32.0, "ce_buy": 35.0},
    )
    assert name == "Bull Put Spread"
    assert strategy["legs"][0]["ltp"] == 62.0
    assert strategy["legs"][1]["ltp"] == 32.0
    assert strategy["netPremium"] == 30.0


def test_expiry_dte_years_preserves_intraday_zero_dte_fraction():
    from datetime import date
    from application.market_pipeline.option_chain import _expiry_dte_years

    today_dash = date.today().strftime("%d-%b-%Y")
    today_smart = date.today().strftime("%d%b%Y").upper()
    years = _expiry_dte_years(today_dash, today_smart)
    assert 0.0 < years < (1.0 / 365.0)


def test_oi_velocity_suppresses_low_volume_alerts():
    vel_df = _vel_df(rows=[
        {"window": 5, "strike": 24100, "ceNow": 200, "ceDOI": 60,
         "ceLTPChangePct": 5.0, "peNow": 0, "peDOI": 0},
    ])
    out_low = DecisionResult()
    score_oi_velocity(
        vel_df, spot=24100, step=50, out=out_low,
        vol_oi_ratios={"24100": {"ce": 1.045, "pe": 0.0, "ce_vol": 209, "pe_vol": 0}},
    )
    assert out_low.active_signals == []

    out_high = DecisionResult()
    score_oi_velocity(
        vel_df, spot=24100, step=50, out=out_high,
        vol_oi_ratios={"24100": {"ce": 1.2, "pe": 0.0, "ce_vol": 5000, "pe_vol": 0}},
    )
    assert any("CE Buying" in sig.text and "5,000" in sig.text for sig in out_high.active_signals)


def test_sustained_volume_tracker_detects_continuous_ce_buying():
    from decision.signal_builder import SustainedVolumeTracker, emit_sustained_volume_signals

    tracker = SustainedVolumeTracker(min_streak=3, min_delta=500, accel_mult=1.5)

    def snap(ts, vol, oi, ltp):
        return tracker.update_and_detect(
            symbol="NIFTY",
            expiry="24-DEC-2026",
            chain_rows=[{
                "strike": 24100,
                "ceVol": vol, "ceOI": oi, "ceLTP": ltp,
                "peVol": 0, "peOI": 0, "peLTP": 0,
            }],
            spot=24100,
            strike_step=50,
            now_ts=ts,
        )

    # Initial snapshot + tiny noise delta (209) must not alert.
    assert snap(100, 1000, 5000, 100.0) == []
    assert snap(110, 1209, 5100, 102.0) == []
    # Quiet baseline of 400 (below min_delta)
    assert snap(120, 1609, 5200, 103.0) == []
    # Duplicate poll (no new volume) keeps history intact without alerting
    assert snap(125, 1609, 5200, 103.0) == []
    # 3 consecutive surges of 1500 (>= 1.5x baseline) with LTP up and OI up
    assert snap(130, 3109, 5500, 105.0) == []
    assert snap(140, 4609, 5900, 108.0) == []
    events = snap(150, 6109, 6400, 111.0)
    assert len(events) == 1
    assert events[0]["side"] == "CE"
    assert events[0]["action"] == "Buying BuildUp"
    assert events[0]["streak"] == 3
    assert events[0]["burstVolume"] == 4500

    out = DecisionResult()
    emit_sustained_volume_signals(out, events)
    assert any(sig.signal_id == "sustained-vol:ce:24100:long-buildup" for sig in out.active_signals)
    # Volume rollover resets cleanly.
    assert snap(160, 100, 6500, 112.0) == []


def test_sustained_volume_tracker_prunes_inactive_contracts():
    from decision.signal_builder import SustainedVolumeTracker

    tracker = SustainedVolumeTracker(max_age_seconds=60)
    row = {"strike": 24100, "ceVol": 1000, "ceOI": 10000, "ceLTP": 100}
    tracker.update_and_detect(
        symbol="NIFTY", expiry="2026-12-31", chain_rows=[row],
        spot=24100, strike_step=50, now_ts=100,
    )
    assert tracker._last_snapshot

    # An empty later snapshot must still retire stale contracts.
    tracker.update_and_detect(
        symbol="BANKNIFTY", expiry="2026-12-31", chain_rows=[],
        spot=0, strike_step=50, now_ts=161,
    )
    assert tracker._last_snapshot == {}
    assert tracker._deltas == {}
