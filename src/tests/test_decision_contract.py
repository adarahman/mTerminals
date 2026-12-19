from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pandas as pd

from analytics.oversold_oi_support import reset_spot_rsi_history, update_spot_rsi
from decision.confidence import compute_confidence
from decision.decision_engine import (
    DecisionEngine,
    _expiry_short_covering_alert,
    _price_action_confirmation,
    _volume_price_confirmation,
)
from decision.signal_builder import score_capital_flow
from decision.types import ActiveSignal, DecisionResult


def _capital_metrics(net_flow, total_locked=10_000):
    return pd.DataFrame([{
        "strike": 24000,
        "ce_premium_locked": total_locked / 2,
        "pe_premium_locked": total_locked / 2,
        "ce_capital_flow": 0.0,
        "pe_capital_flow": net_flow,
        "ce_gamma_exposure": None,
        "pe_gamma_exposure": None,
        "net_delta_exposure": None,
        "ce_notional_exposure": 0.0,
        "pe_notional_exposure": 0.0,
        "ce_notional_exposure_spot": 0.0,
        "pe_notional_exposure_spot": 0.0,
        "ce_premium_turnover": 0.0,
        "pe_premium_turnover": 0.0,
    }])


def _engine_result(**overrides):
    values = dict(
        spot=24000, atm=24000, strike_step=50, lot_size=25, dte=3,
        expiry="2026-08-13", total_pcr=1.25, oi_chg_pcr=1.1,
        max_pain=24000, max_pain_dist=0, ce_wall=24200, pe_wall=23800,
        india_vix=15, base_iv=14, iv_rank=45, basis=12,
        bias="Bullish", fut_signal="Long Buildup", ce_premium=120,
        pe_premium=110, atm_theta=-8, vel_df=None, vol_oi_ratios={},
        smart_money_top=None, trade_grade="A", trap_warn="None",
        wing_premiums=None, fut_oi=1000,
    )
    values.update(overrides)
    return SimpleNamespace(**values)


def test_decision_contract_has_provenance_and_visible_evidence():
    result = DecisionEngine().evaluate(_engine_result(), {
        "_decision_timestamp": "2026-08-08T10:00:00+05:30",
        "_state_version": "NIFTY:2026-08-13:2026-08-08T10:00:00+05:30",
    }).to_dict()

    assert result["decisionTimestamp"] == "2026-08-08T10:00:00+05:30"
    assert result["stateVersion"].startswith("NIFTY:")
    assert result["evidenceCoverage"] == 77
    assert result["degraded"] is False
    assert set(result["missingInputs"]) == {
        "oi_velocity",
        "capital_flow",
    }
    assert len(result["contributors"]) == 7
    by_key = {item["key"]: item for item in result["contributors"]}
    assert by_key["capital_flow"]["available"] is False
    assert by_key["capital_flow"]["score"] is None
    assert by_key["capital_flow"]["baseWeight"] == 7.0
    assert by_key["capital_flow"]["weight"] == 0.0
    assert round(sum(c["weight"] for c in result["contributors"]), 1) == 100.0
    assert by_key["max_pain"]["available"] is True
    assert by_key["max_pain"]["weight"] == 0.0
    assert by_key["oversold_oi_support"]["state"] == "unavailable"
    assert by_key["oversold_oi_support"]["weight"] == 0.0
    assert result["tradeGrade"] == "A"
    assert result["importantLevels"]["atm"] == 24000

    # Canonical tradeability contract shared by desktop and mobile.
    assert result["tradeability"] in {"TRADEABLE", "CONDITIONAL", "NO_TRADE"}
    assert result["tradeabilityReason"]
    assert result["confirmationLevels"]["atm"] == 24000
    assert "aboveResistance" in result["confirmationLevels"]
    assert "belowSupport" in result["confirmationLevels"]

    # Canonical confidence contract shared by desktop and mobile.
    assert result["confidenceVersion"] == "v1"
    assert result["confidenceBasis"]["evidenceCoverage"] == 77
    assert result["confidenceBasis"]["criticalInputsMissing"] is False

    # Canonical market package comes from the backend decision layer.
    assert result["market"]["regime"] == "Indeterminate"
    assert result["market"]["regimeConfidence"] == 0

    # Short-horizon observation is separate from Decision Engine confidence.
    assert result["shortHorizon"]["horizon"] == "5-15m"
    assert result["shortHorizon"]["probability"] == 0
    assert result["shortHorizon"]["probabilityCalibrated"] is False
    assert result["shortHorizon"]["score"] == 0.0



def test_missing_required_input_degrades_and_disables_execution():
    result = DecisionEngine().evaluate(_engine_result(total_pcr=0), {}).to_dict()
    assert result["degraded"] is True
    assert "pcr" in result["missingInputs"]
    assert result["actionType"] == "WAIT"
    assert result["suggestedStrike"] is None
    assert result["executeRecommended"] is False
    assert "Required decision evidence" in result["strategyCaution"]
    assert result["tradeability"] == "NO_TRADE"
    assert "evidence" in result["tradeabilityReason"].lower()


def test_missing_futures_quote_is_not_scored_as_bearish_evidence():
    result = DecisionEngine().evaluate(
        _engine_result(fut_signal="Unknown", basis=0, fut_oi=0), {}
    ).to_dict()

    futures = next(
        contributor
        for contributor in result["contributors"]
        if contributor["key"] == "futures"
    )
    assert futures["available"] is False
    assert futures["score"] is None
    assert "futures" in result["missingInputs"]
    assert result["degraded"] is True
    assert result["bias"] == "BULLISH"


def test_flat_futures_oi_is_neutral_but_not_missing():
    result = DecisionEngine().evaluate(
        _engine_result(fut_signal="", fut_oi=1000), {}
    ).to_dict()
    futures = next(c for c in result["contributors"] if c["key"] == "futures")
    assert futures["available"] is True
    assert futures["score"] == 0.0
    assert "futures" not in result["missingInputs"]
    assert result["degraded"] is False


def test_capital_flow_score_is_normalized_and_ignores_small_flows():
    assert score_capital_flow(200, 10_000) == 0.0
    assert abs(score_capital_flow(600, 10_000) - 0.5) < 1e-12
    assert score_capital_flow(10_000, 10_000) == 1.0
    assert score_capital_flow(-10_000, 10_000) == -1.0
    assert score_capital_flow(10_000, 0) == 0.0


def test_capital_flow_contributes_seven_percent_without_being_required():
    engine = DecisionEngine()
    neutral = engine.evaluate(
        _engine_result(capital_metrics=_capital_metrics(200)), {}
    ).to_dict()
    bullish = engine.evaluate(
        _engine_result(capital_metrics=_capital_metrics(10_000)), {}
    ).to_dict()
    bearish = engine.evaluate(
        _engine_result(capital_metrics=_capital_metrics(-10_000)), {}
    ).to_dict()

    neutral_flow = next(c for c in neutral["contributors"] if c["key"] == "capital_flow")
    bullish_flow = next(c for c in bullish["contributors"] if c["key"] == "capital_flow")
    bearish_flow = next(c for c in bearish["contributors"] if c["key"] == "capital_flow")
    assert neutral_flow["available"] is True
    assert neutral_flow["score"] == 0.0
    assert bullish_flow["baseWeight"] == 7.0
    assert bullish_flow["weight"] == 8.7
    assert bullish_flow["score"] == 1.0
    assert bullish_flow["weightedContribution"] == 0.08642
    assert bearish_flow["score"] == -1.0
    assert bullish["confidenceBasis"]["composite"] > neutral["confidenceBasis"]["composite"]
    assert bearish["confidenceBasis"]["composite"] < neutral["confidenceBasis"]["composite"]
    assert bullish["degraded"] is False


def test_evidence_coverage_and_oversold_reserve_avoid_zero_drag():
    reset_spot_rsi_history()
    vel_df = pd.DataFrame([{
        "window": 5, "strike": 24000,
        "ceNow": 1_000_000, "ceDOI": -100_000, "ceLTPChangePct": 2.0,
        "peNow": 1_000_000, "peDOI": 150_000, "peLTPChangePct": -2.0,
    }])
    start = datetime(2026, 8, 8, 9, 15, tzinfo=timezone.utc)
    for idx in range(15):
        update_spot_rsi(
            "NIFTY_UP",
            24_000 + idx * 10,
            (start + timedelta(minutes=idx)).isoformat(),
        )
    normal = DecisionEngine().evaluate(
        _engine_result(
            symbol="NIFTY_UP",
            dte=3,
            vel_df=vel_df,
            capital_metrics=_capital_metrics(10_000),
        ),
        {"_decision_timestamp": (start + timedelta(minutes=15)).isoformat()},
    ).to_dict()
    normal_by_key = {c["key"]: c for c in normal["contributors"]}
    assert normal["evidenceCoverage"] == 100
    assert normal_by_key["max_pain"]["weight"] == 0.0
    assert normal_by_key["oversold_oi_support"]["state"] == "unconfirmed"
    assert normal_by_key["oversold_oi_support"]["weight"] == 0.0
    assert round(sum(c["weight"] for c in normal["contributors"]), 1) == 100.0

    for idx in range(15):
        update_spot_rsi(
            "NIFTY_DOWN",
            24_000 - idx * 20,
            (start + timedelta(minutes=idx)).isoformat(),
        )
    master = pd.DataFrame([{"strike": 23650, "pe_signal": "Writing BuildUp"}])
    oversold = DecisionEngine().evaluate(
        _engine_result(
            symbol="NIFTY_DOWN",
            spot=23700,
            atm=23700,
            pe_wall=23650,
            dte=2,
            max_pain=24200,
            max_pain_dist=500,
            master=master,
            vel_df=vel_df,
            capital_metrics=_capital_metrics(10_000),
        ),
        {"_decision_timestamp": (start + timedelta(minutes=15)).isoformat()},
    ).to_dict()
    oversold_by_key = {c["key"]: c for c in oversold["contributors"]}
    assert oversold["evidenceCoverage"] == 100
    assert oversold_by_key["max_pain"]["weight"] == 3.7
    assert oversold_by_key["oversold_oi_support"]["state"] == "confirmed"
    assert oversold_by_key["oversold_oi_support"]["weight"] == 8.0
    assert round(sum(c["weight"] for c in oversold["contributors"]), 1) == 100.0


def test_directional_setup_fails_closed_below_execution_confidence():
    # Expiry-day decay can leave the weighted direction intact while reducing
    # confidence below the execution boundary. The headline must not continue
    # to recommend a directional order in that state.
    result = DecisionEngine().evaluate(_engine_result(dte=0), {}).to_dict()
    assert result["bias"] == "BULLISH"
    assert result["confidence"] < 40
    assert result["actionType"] == "WAIT"
    assert result["suggestedStrike"] is None
    assert "below execution threshold" in result["action"]
    assert result["executeRecommended"] is False
    assert result["tradeability"] == "NO_TRADE"
    assert f'Confidence {result["confidence"]}%' in result["tradeabilityReason"]
    assert "execution threshold" in result["tradeabilityReason"]


def test_falling_session_cannot_emit_moderate_bullish_trade():
    result = DecisionEngine().evaluate(
        _engine_result(spot_chg_pct=-0.50), {}
    ).to_dict()
    assert result["biasStrength"] == "WEAK"
    assert result["actionType"] == "WAIT"


def test_near_term_countertrend_move_clamps_bullish_call_even_mid_session():
    # spot_chg_pct=0 here (whole-session move silent, e.g. mid-day chop
    # relative to the open) — the ONLY thing available to catch this
    # countertrend case is the near-term rolling-closes read.
    reset_spot_rsi_history()
    symbol = "NIFTY_TEST_MOMENTUM_DOWN"
    start = datetime(2026, 8, 8, 9, 15, tzinfo=timezone.utc)
    for i, price in enumerate([24100, 24080, 24060, 24040, 24020, 23980]):
        update_spot_rsi(symbol, price, (start + timedelta(minutes=i)).isoformat())

    result = DecisionEngine().evaluate(
        _engine_result(symbol=symbol, spot_chg_pct=0.0,
                        total_pcr=1.5, bias="Strong Bullish",
                        fut_signal="Long Buildup", basis=50), {}
    ).to_dict()

    assert result["_debug"]["spot_move_session_pct"] == 0.0
    assert result["_debug"]["near_term_countertrend_clamp"] is True
    assert result["biasStrength"] == "WEAK"
    assert result["actionType"] == "WAIT"


def test_near_term_move_with_the_call_is_not_clamped():
    # Same magnitude of near-term move, but in the SAME direction as the
    # composite — must not be treated as countertrend evidence.
    reset_spot_rsi_history()
    symbol = "NIFTY_TEST_MOMENTUM_UP"
    start = datetime(2026, 8, 8, 9, 15, tzinfo=timezone.utc)
    for i, price in enumerate([23980, 24020, 24040, 24060, 24080, 24100]):
        update_spot_rsi(symbol, price, (start + timedelta(minutes=i)).isoformat())

    result = DecisionEngine().evaluate(
        _engine_result(symbol=symbol, spot_chg_pct=0.0,
                        total_pcr=1.5, bias="Strong Bullish",
                        fut_signal="Long Buildup", basis=50), {}
    ).to_dict()

    assert result["_debug"]["near_term_countertrend_clamp"] is False


def test_intraday_rally_off_session_low_clamps_bearish_bias_and_conflicts_pa():
    # Mirrors an early gap-down followed by a steady intraday rally where
    # whole-session spot_chg_pct vs prior close is still slightly negative
    # and 5m velocity stays just under 0.15%.
    reset_spot_rsi_history()
    symbol = "NIFTY_TEST_INTRADAY_RALLY"
    start = datetime(2026, 12, 17, 9, 55, tzinfo=timezone.utc)
    # Climb ~+0.55% over 16 minutes in steady <0.05%/min steps (5m < 0.15%).
    for i in range(16):
        price = 25460.0 + i * 9.3
        update_spot_rsi(symbol, price, (start + timedelta(minutes=i)).isoformat())

    result = DecisionEngine().evaluate(
        _engine_result(
            symbol=symbol,
            spot=25460.0 + 15 * 9.3,
            spot_chg_pct=-0.27,
            total_pcr=0.70,
            bias="Bearish",
            fut_signal="Short Buildup",
            basis=-40,
        ),
        {"_decision_timestamp": (start + timedelta(minutes=16)).isoformat()},
    ).to_dict()

    assert result["bias"] == "NEUTRAL"
    assert result["biasStrength"] == "WEAK"
    assert result["actionType"] == "WAIT"
    assert result["_debug"]["intraday_countertrend_clamp"] is True
    assert result["_debug"]["extended_countertrend_clamp"] is True
    assert result["_debug"]["price_action_confirmation"]["state"] == "conflicts"
    assert result["_debug"]["price_action_confirmation"]["direction"] == "BULLISH"


def test_sustained_15m_countertrend_move_clamps_when_5m_below_threshold():
    reset_spot_rsi_history()
    symbol = "NIFTY_TEST_15M_RALLY"
    start = datetime(2026, 12, 17, 14, 0, tzinfo=timezone.utc)
    # 15m move = +0.22% (>= 0.20%), 5m move = +0.10% (< 0.15%),
    # rally from low = +0.22% (< 0.35%).
    prices = [
        25600, 25602, 25604, 25607, 25610, 25613, 25617, 25621,
        25625, 25628, 25631, 25634, 25639, 25645, 25651, 25657,
    ]
    for i, price in enumerate(prices):
        update_spot_rsi(symbol, price, (start + timedelta(minutes=i)).isoformat())

    result = DecisionEngine().evaluate(
        _engine_result(
            symbol=symbol,
            spot=prices[-1],
            spot_chg_pct=-0.04,
            total_pcr=0.70,
            bias="Bearish",
            fut_signal="Short Buildup",
            basis=-40,
        ),
        {"_decision_timestamp": (start + timedelta(minutes=len(prices))).isoformat()},
    ).to_dict()

    assert result["_debug"]["near_term_countertrend_clamp"] is False
    assert result["_debug"]["extended_countertrend_clamp"] is True
    assert result["biasStrength"] == "WEAK"
    assert result["actionType"] == "WAIT"


def test_price_action_confirmation_aligns_momentum_and_key_level_breakout():
    result = _price_action_confirmation(
        session_move_pct=0.5,
        near_term_move_pct=0.2,
        spot=24210,
        resistance=24200,
        support=23800,
        bias_score=0.4,
        near_term_threshold=0.15,
    )

    assert result["state"] == "confirms"
    assert result["direction"] == "BULLISH"
    assert result["keyLevelState"] == "above_resistance"
    assert "breakout_above_resistance" in result["evidence"]
    assert result["confidenceAdjustment"] == 4
    assert result["weighted"] is False


def test_price_action_conflict_reduces_confidence_without_reversing_bias():
    result = _price_action_confirmation(
        session_move_pct=-0.5,
        near_term_move_pct=None,
        spot=24000,
        resistance=24200,
        support=23800,
        bias_score=0.3,
        near_term_threshold=0.15,
    )

    assert result["state"] == "conflicts"
    assert result["direction"] == "BEARISH"
    assert result["confidenceAdjustment"] == -5


def _near_atm_chain_rows(call_change, put_change):
    rows = []
    for strike in (23900, 24000, 24100):
        rows.append({
            "strike": strike,
            "ceVol": 1000,
            "ceLTP": 100 + call_change,
            "ceChg": call_change,
            "ceChgAvailable": True,
            "peVol": 1000,
            "peLTP": 100 + put_change,
            "peChg": put_change,
            "peChgAvailable": True,
        })
    return rows


def test_volume_price_confirmation_uses_option_price_and_volume_not_oi_ratio():
    result = _volume_price_confirmation(
        chain_rows=_near_atm_chain_rows(5, -5),
        spot=24000,
        strike_step=50,
        session_move_pct=0.5,
    )

    assert result["state"] == "confirms"
    assert result["direction"] == "BULLISH"
    assert result["matchedStrikes"] == 3
    assert result["callReturnPct"] == 5.0
    assert result["putReturnPct"] == -5.0
    assert result["confidenceAdjustment"] == 4
    assert result["weighted"] is False


def test_volume_price_conflict_and_unavailable_quote_changes_are_reported():
    conflict = _volume_price_confirmation(
        chain_rows=_near_atm_chain_rows(-5, 5),
        spot=24000,
        strike_step=50,
        session_move_pct=0.5,
    )
    assert conflict["state"] == "conflicts"
    assert conflict["confidenceAdjustment"] == -6

    rows = _near_atm_chain_rows(5, -5)
    for row in rows:
        row["ceChgAvailable"] = False
    unavailable = _volume_price_confirmation(
        chain_rows=rows,
        spot=24000,
        strike_step=50,
        session_move_pct=0.5,
    )
    assert unavailable["state"] == "unavailable"
    assert unavailable["available"] is False
    assert unavailable["confidenceAdjustment"] == 0


def test_expiry_short_covering_alert_requires_three_independent_confirmations():
    reset_spot_rsi_history()
    start = datetime(2026, 8, 13, 15, 7, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    update_spot_rsi("SENSEX", 84031, start.isoformat())
    update_spot_rsi("SENSEX", 84035, (start + timedelta(minutes=1)).isoformat())
    short_oi = pd.DataFrame([
        {
            "window": 3, "strike": strike, "actual_age_min": 3.0,
            "ceNow": 10_000 - index * 1_000, "ceDOI": -200,
            "ceLTPChangePct": 1.0,
            "peNow": 8_000 - index * 500, "peDOI": 200,
            "peLTPChangePct": -1.0,
        }
        for index, strike in enumerate((84000, 84100, 84200))
    ])

    alert = _expiry_short_covering_alert(
        dte=0,
        timestamp=(start + timedelta(minutes=1)).isoformat(),
        symbol="SENSEX",
        spot=84035,
        strike_step=100,
        short_oi_df=short_oi,
        market_regime={"regime": "Long Build-up"},
        volume_price={"state": "unavailable"},
    )

    assert alert is not None
    assert alert.severity == "warn"
    assert "3/4 confirmations" in alert.text
    assert "held above nearby CE OI wall" in alert.text


def test_expiry_short_covering_alert_is_suppressed_outside_expiry_close():
    alert = _expiry_short_covering_alert(
        dte=1,
        timestamp="2026-08-13T15:10:00+05:30",
        symbol="SENSEX",
        spot=84035,
        strike_step=100,
        short_oi_df=pd.DataFrame(),
        market_regime={},
        volume_price={},
    )
    assert alert is None


def test_expiry_short_covering_alert_needs_three_factors():
    alert = _expiry_short_covering_alert(
        dte=0,
        timestamp="2026-08-13T15:10:00+05:30",
        symbol="SENSEX_NO_PRICE",
        spot=84035,
        strike_step=100,
        short_oi_df=pd.DataFrame([
            {
                "window": 3, "strike": strike, "actual_age_min": 3.0,
                "ceNow": 10_000, "ceDOI": -200, "ceLTPChangePct": 1.0,
                "peNow": 8_000, "peDOI": 200, "peLTPChangePct": -1.0,
            }
            for strike in (84000, 84100, 84200)
        ]),
        market_regime={"regime": "Long Build-up"},
        volume_price={"state": "unavailable"},
    )
    assert alert is None


def test_decision_engine_adds_expiry_alert_to_active_signals(monkeypatch):
    from decision import decision_engine

    reset_spot_rsi_history()
    start = datetime(2026, 8, 13, 15, 7, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    update_spot_rsi("SENSEX", 84031, start.isoformat())
    short_oi = pd.DataFrame([
        {
            "window": 3, "strike": strike, "actual_age_min": 3.0,
            "ceNow": 10_000 - index * 1_000, "ceDOI": -200,
            "ceLTPChangePct": 1.0,
            "peNow": 8_000 - index * 500, "peDOI": 200,
            "peLTPChangePct": -1.0,
        }
        for index, strike in enumerate((84000, 84100, 84200))
    ])
    monkeypatch.setattr(decision_engine, "get_oi_velocity", lambda *_args, **_kwargs: short_oi)
    monkeypatch.setattr(decision_engine, "analyze_oscillating_range", lambda _symbol: {})

    result = DecisionEngine().evaluate(
        _engine_result(
            dte=0, expiry="2026-08-13", symbol="SENSEX", spot=84035,
            atm=84000, strike_step=100, ce_wall=84000, pe_wall=83900,
            master=pd.DataFrame(), market_regime={"regime": "Long Build-up"},
        ),
        {"_decision_timestamp": (start + timedelta(minutes=1)).isoformat()},
    ).to_dict()

    alert = next(
        signal for signal in result["activeSignals"]
        if signal["id"] == "expiry:short-covering-breakout"
    )
    assert "3/4 confirmations" in alert["text"]


def test_inactive_max_pain_does_not_degrade_decision():
    normal = DecisionEngine().evaluate(_engine_result(dte=3, max_pain=0), {}).to_dict()
    expiry = DecisionEngine().evaluate(_engine_result(dte=2, max_pain=0), {}).to_dict()
    assert "max_pain" not in normal["missingInputs"]
    assert normal["degraded"] is False
    assert "max_pain" in expiry["missingInputs"]
    assert expiry["degraded"] is True


def test_confirmation_cannot_override_missing_input_confidence_cap(monkeypatch):
    monkeypatch.setattr("decision.decision_engine.compute_confidence", lambda *a, **kw: 95)
    result = DecisionEngine().evaluate(_engine_result(total_pcr=0), {}).to_dict()
    assert result["degraded"] is True
    assert result["confidence"] <= 35
    assert result["confidenceBasis"]["confidenceCap"] == 35


def test_evidence_coverage_reduces_confidence():
    complete = compute_confidence(.6, False, "NORMAL", 4, 0, 4, .7, .3, .3,
                                  evidence_coverage=1.0)
    partial = compute_confidence(.6, False, "NORMAL", 4, 0, 4, .7, .3, .3,
                                 evidence_coverage=.5)
    degraded = compute_confidence(.6, False, "NORMAL", 4, 0, 4, .7, .3, .3,
                                  evidence_coverage=.8, critical_inputs_missing=True)
    assert partial < complete
    assert degraded <= 35


def test_smart_money_context_does_not_change_directional_confidence():
    without_context = compute_confidence(
        .6, False, "NORMAL", 4, 0, 4, .7, .3, 0.0,
    )
    with_context = compute_confidence(
        .6, False, "NORMAL", 4, 0, 4, .7, .3, 1.0,
    )

    assert with_context == without_context


def test_active_signals_have_identity_timestamp_priority_and_are_deduplicated():
    decision = DecisionResult(decision_timestamp="2026-08-08T10:00:00+05:30")
    decision.active_signals.extend([
        ActiveSignal("First rendering", "info", 20, "wall:ce"),
        ActiveSignal("Higher-severity rendering", "warn", 5, "wall:ce"),
        ActiveSignal("Different strike", "ok", 10, "oi-velocity:pe:24000:writing"),
    ])

    signals = decision.to_dict()["activeSignals"]

    assert len(signals) == 2
    assert signals[0] == {
        "id": "wall:ce",
        "text": "Higher-severity rendering",
        "severity": "warn",
        "priority": 5,
        "observedAt": "2026-08-08T10:00:00+05:30",
    }
    assert signals[1]["id"] == "oi-velocity:pe:24000:writing"


def test_decision_engine_emits_alert_when_price_hangs_in_range_over_two_occasions(monkeypatch):
    from decision import decision_engine

    reset_spot_rsi_history()
    monkeypatch.setattr(
        decision_engine,
        "analyze_oscillating_range",
        lambda _symbol: {
            "status": "Oscillating range",
            "lower": 25540.0,
            "upper": 25600.0,
            "repeatedRange": {
                "detected": True,
                "recorded": True,
                "occasionCount": 3,
                "threshold": 3,
                "lower": 25542.0,
                "upper": 25598.0,
                "activeNow": True,
            },
        },
    )
    result = DecisionEngine().evaluate(_engine_result(), {}).to_dict()
    alert = next(
        signal for signal in result["activeSignals"]
        if signal["id"].startswith("range-hang:")
    )
    assert alert["severity"] == "warn"
    assert "3 occasions" in alert["text"]
    assert "25,542" in alert["text"]


def test_atm_bias_basket_smooths_single_strike_boundary_flips():
    from decision.basic_scores import score_atm_bias_basket

    master = pd.DataFrame([
        {"strike": 23900, "combined_view": "Bullish"},
        {"strike": 23950, "combined_view": "Bullish"},
        {"strike": 24000, "combined_view": "Bearish"},
        {"strike": 24050, "combined_view": "Bullish"},
        {"strike": 24100, "combined_view": "Bullish"},
    ])
    basket_score = score_atm_bias_basket(master, spot=24000, strike_step=50, fallback_bias="Bearish")
    # Surrounding Bullish strikes dampen an isolated Bearish print at the exact ATM strike
    assert basket_score > 0.0
    assert -0.60 < basket_score < 0.60


def test_static_pcr_extreme_does_not_stack_extra_confidence_bonus():
    low_pcr = compute_confidence(0.5, False, "NORMAL", 3, 0, 4, pcr_score=0.2, oi_score=0.0)
    high_pcr = compute_confidence(0.5, False, "NORMAL", 3, 0, 4, pcr_score=0.9, oi_score=0.0)
    assert low_pcr == high_pcr


def test_directional_capital_flow_accounts_for_buying_buildup():
    from oi.capital_metrics import compute_chain_metrics

    df = pd.DataFrame([{
        "strike": 24000,
        "ce_premium_locked": 5_000.0,
        "pe_premium_locked": 5_000.0,
        "ce_capital_flow": 5_000.0,
        "pe_capital_flow": 0.0,
        "ce_signal": "Buying BuildUp",
        "pe_signal": "Neutral",
        "ce_gamma_exposure": None,
        "pe_gamma_exposure": None,
        "net_delta_exposure": None,
        "ce_notional_exposure": 0.0,
        "pe_notional_exposure": 0.0,
        "ce_notional_exposure_spot": 0.0,
        "pe_notional_exposure_spot": 0.0,
        "ce_premium_turnover": 0.0,
        "pe_premium_turnover": 0.0,
    }])
    summary = compute_chain_metrics(df, spot=24000)
    assert summary["net_capital_flow"] == -5_000.0
    assert summary["directional_capital_flow"] > 0

    res = DecisionEngine().evaluate(
        _engine_result(capital_metrics=df), {}
    ).to_dict()
    cf = next(c for c in res["contributors"] if c["key"] == "capital_flow")
    assert cf["score"] > 0
