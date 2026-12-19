from analytics.commodity_option_analysis import analyze_commodity_option_chain


def _chain(call_oi, put_oi, futures_change):
    return {
        "future_change_pct": futures_change,
        "rows": [
            {"type": "CE", "strike": 6000, "oi": call_oi, "volume": 10},
            {"type": "PE", "strike": 6000, "oi": put_oi, "volume": 20},
            {"type": "CE", "strike": 6100, "oi": 50, "volume": 5},
            {"type": "PE", "strike": 5900, "oi": 75, "volume": 8},
        ],
    }


def test_commodity_analysis_is_bullish_when_positioning_and_futures_agree():
    result = analyze_commodity_option_chain(_chain(100, 150, 0.4))

    assert result["verdict"] == "BULLISH"
    assert result["put_call_oi_ratio"] == 1.5
    assert result["evidence_coverage"] == 56
    assert result["confidence"] > 0
    assert "engine_bias" in result["missing_inputs"]
    assert "oi_velocity" in result["missing_inputs"]
    contributors = {item["key"]: item for item in result["evidence_weights"]}
    assert contributors["pcr"]["baseWeight"] == 24.0
    assert contributors["pcr"]["weight"] == 44.4
    assert contributors["pcr"]["direction"] == "BULLISH"
    assert contributors["futures"]["baseWeight"] == 30.0
    assert contributors["futures"]["weight"] == 55.6
    assert contributors["futures"]["direction"] == "BULLISH"
    assert round(sum(item["weight"] for item in result["evidence_weights"]), 1) == 100.0
    assert contributors["engine_bias"]["available"] is False
    assert result["call_oi_wall"] == 6000
    assert result["put_oi_wall"] == 6000


def test_commodity_analysis_is_bearish_when_positioning_and_futures_agree():
    result = analyze_commodity_option_chain(_chain(150, 100, -0.4))

    assert result["verdict"] == "BEARISH"
    assert result["put_call_oi_ratio"] == 0.88


def test_commodity_analysis_waits_for_missing_inputs_and_marks_conflicts_neutral():
    missing = analyze_commodity_option_chain(_chain(100, 150, None))
    conflict = analyze_commodity_option_chain(_chain(100, 150, -0.4))

    assert missing["verdict"] == "WAIT"
    missing_factors = {item["key"]: item for item in missing["evidence_weights"]}
    assert missing_factors["pcr"]["direction"] == "BULLISH"
    assert missing_factors["futures"]["direction"] == "UNAVAILABLE"
    assert conflict["verdict"] == "NEUTRAL"
    conflict_factors = {item["key"]: item for item in conflict["evidence_weights"]}
    assert conflict_factors["pcr"]["direction"] == "BULLISH"
    assert conflict_factors["futures"]["direction"] == "BEARISH"
    assert conflict["confidence"] <= 40
    assert "current positioning" in conflict["scope"]


def test_analyze_option_chain_accepts_nested_call_put_rows_uniformly():
    from analytics.option_chain_analysis import analyze_option_chain

    flat = _chain(100, 150, 0.4)
    nested = {
        "future_change_pct": 0.4,
        "rows": [
            {"strike": 5900, "put": {"oi": 75, "volume": 8}},
            {"strike": 6000, "call": {"oi": 100, "volume": 10}, "put": {"oi": 150, "volume": 20}},
            {"strike": 6100, "call": {"oi": 50, "volume": 5}},
        ],
    }
    flat_res = analyze_option_chain(flat)
    nested_res = analyze_option_chain(nested)
    assert nested_res["verdict"] == flat_res["verdict"]
    assert nested_res["put_call_oi_ratio"] == flat_res["put_call_oi_ratio"]
    assert nested_res["call_oi_wall"] == flat_res["call_oi_wall"]
    assert nested_res["put_oi_wall"] == flat_res["put_oi_wall"]
    assert nested_res["visible_window_max_pain"] == flat_res["visible_window_max_pain"]


def test_commodity_analysis_computes_engine_bias_when_prior_ltp_and_oi_exist():
    prev_rows = [
        {"type": "CE", "strike": 6000, "oi": 100, "ltp": 60.0},
        {"type": "PE", "strike": 6000, "oi": 100, "ltp": 40.0},
    ]
    chain = {
        "spot": 6000,
        "future_change_pct": 0.4,
        "rows": [
            {"type": "CE", "strike": 6000, "oi": 85, "ltp": 68.0, "volume": 100},
            {"type": "PE", "strike": 6000, "oi": 130, "ltp": 32.0, "volume": 120},
            {"type": "CE", "strike": 6100, "oi": 50, "ltp": 25.0, "volume": 20},
            {"type": "PE", "strike": 5900, "oi": 75, "ltp": 20.0, "volume": 20},
        ],
    }
    res = analyze_commodity_option_chain(
        chain, previous_rows=prev_rows, elapsed_seconds=320,
    )
    contributors = {item["key"]: item for item in res["evidence_weights"]}
    assert contributors["engine_bias"]["available"] is True
    assert contributors["engine_bias"]["direction"] == "BULLISH"
    assert res["evidence_coverage"] == 100
    assert round(sum(item["weight"] for item in res["evidence_weights"]), 1) == 100.0


def test_commodity_chain_analytics_reuses_shared_advanced_option_chain_helpers():
    from datetime import datetime, timedelta
    from analytics.commodity_chain_analytics import build_commodity_chain_analytics

    future_exp = (datetime.now() + timedelta(days=15)).strftime("%d%b%Y").upper()
    far_exp = (datetime.now() + timedelta(days=45)).strftime("%d%b%Y").upper()
    chain = {
        "symbol": "CRUDEOIL",
        "expiry": future_exp,
        "spot": 6010.0,
        "atm_strike": 6000.0,
        "strike_step": 100,
        "lot_size": 100,
        "atm_iv": 32.0,
        "future_change_pct": 0.45,
        "rows": [
            {"type": "PE", "strike": 5800, "oi": 900, "volume": 120, "ltp": 35.0, "iv": 38.0, "net_change": -5.0, "oi_change": 80},
            {"type": "CE", "strike": 5800, "oi": 200, "volume": 30, "ltp": 245.0, "iv": 34.0, "net_change": 12.0, "oi_change": -10},
            {"type": "PE", "strike": 5900, "oi": 1000, "volume": 150, "ltp": 62.0, "iv": 35.5, "net_change": -6.0, "oi_change": 110},
            {"type": "CE", "strike": 5900, "oi": 300, "volume": 40, "ltp": 170.0, "iv": 32.8, "net_change": 10.0, "oi_change": -15},
            {"type": "PE", "strike": 6000, "oi": 1400, "volume": 200, "ltp": 105.0, "iv": 33.0, "net_change": -4.0, "oi_change": 150},
            {"type": "CE", "strike": 6000, "oi": 600, "volume": 90, "ltp": 120.0, "iv": 31.0, "net_change": 14.0, "oi_change": 40},
            {"type": "PE", "strike": 6100, "oi": 450, "volume": 60, "ltp": 168.0, "iv": 32.2, "net_change": -8.0, "oi_change": 20},
            {"type": "CE", "strike": 6100, "oi": 700, "volume": 110, "ltp": 76.0, "iv": 30.2, "net_change": 8.0, "oi_change": -30},
            {"type": "PE", "strike": 6200, "oi": 250, "volume": 25, "ltp": 240.0, "iv": 32.0, "net_change": -10.0, "oi_change": 5},
            {"type": "CE", "strike": 6200, "oi": 400, "volume": 85, "ltp": 42.0, "iv": 31.5, "net_change": 5.0, "oi_change": -20},
        ],
        "greeks": [
            {"strike": 5800, "cDelta": 0.78, "pDelta": -0.22, "cGamma": 0.001, "pGamma": 0.001, "cTheta": -4.0, "pTheta": -3.8, "cVega": 5.2, "pVega": 5.2, "ceIV": 34.0, "peIV": 38.0},
            {"strike": 5900, "cDelta": 0.65, "pDelta": -0.35, "cGamma": 0.002, "pGamma": 0.002, "cTheta": -5.1, "pTheta": -4.9, "cVega": 6.4, "pVega": 6.4, "ceIV": 32.8, "peIV": 35.5},
            {"strike": 6000, "cDelta": 0.52, "pDelta": -0.48, "cGamma": 0.003, "pGamma": 0.003, "cTheta": -6.0, "pTheta": -5.8, "cVega": 7.1, "pVega": 7.1, "ceIV": 31.0, "peIV": 33.0},
            {"strike": 6100, "cDelta": 0.36, "pDelta": -0.64, "cGamma": 0.002, "pGamma": 0.002, "cTheta": -5.0, "pTheta": -4.7, "cVega": 6.2, "pVega": 6.2, "ceIV": 30.2, "peIV": 32.2},
            {"strike": 6200, "cDelta": 0.24, "pDelta": -0.76, "cGamma": 0.001, "pGamma": 0.001, "cTheta": -3.9, "pTheta": -3.6, "cVega": 5.0, "pVega": 5.0, "ceIV": 31.5, "peIV": 32.0},
        ],
    }
    res = build_commodity_chain_analytics(
        chain,
        fut_oi=12000,
        fut_oi_chg=600,
        fut_oi_chg_pct=5.2,
        has_fut_oi=True,
        bias="BULLISH",
        bias_strength="STRONG",
        analysis={"verdict": "BULLISH", "put_call_oi_ratio": 1.82},
        iv_term_meta={far_exp: {"dte": 45, "atmIV": 29.5}},
    )

    assert res["synthetic_future"] is not None and res["synthetic_future"] > 6000
    assert res["synthetic_future_details"]["priceBasis"] == "LTP"
    assert res["iv_skew_metrics"]["atmIvSkew"] == 2.0
    assert res["iv_skew_metrics"]["wingSkew25d"] == 6.5
    assert res["iv_skew_metrics"]["skewRegime"] == "Put Skew"
    assert len(res["iv_term_structure"]) == 2
    assert res["iv_term_structure"][1]["expiry"] == far_exp
    assert res["pcr_contrarian"] == "Overbought"
    assert any(s.get("id") == "pcr:contrarian-high" for s in res["active_signals"])
    assert res["strategies"]
    assert all(
        isinstance(s.get("portfolioGreeks"), dict)
        and s["portfolioGreeks"].get("netDelta") is not None
        for s in res["strategies"]
    )


def test_commodity_analysis_distinguishes_long_buildup_from_short_covering():
    buildup = analyze_commodity_option_chain(
        _chain(100, 150, 0.5),
        fut_oi_chg_pct=1.2,
        has_fut_oi=True,
    )
    covering = analyze_commodity_option_chain(
        _chain(100, 150, 0.5),
        fut_oi_chg_pct=-1.2,
        has_fut_oi=True,
    )
    fut_buildup = next(c for c in buildup["evidence_weights"] if c["key"] == "futures")
    fut_covering = next(c for c in covering["evidence_weights"] if c["key"] == "futures")
    assert fut_buildup["score"] == 0.8
    assert fut_covering["score"] == 0.6


def test_commodity_analysis_reclassifies_ce_buying_in_effective_pcr_and_flow():
    prev_rows = [
        {"type": "CE", "strike": 6000, "oi": 100, "ltp": 50.0, "volume": 10},
        {"type": "PE", "strike": 6000, "oi": 90, "ltp": 55.0, "volume": 10},
    ]
    curr_chain = {
        "spot": 6010,
        "future_change_pct": 0.4,
        "rows": [
            {"type": "CE", "strike": 6000, "oi": 140, "ltp": 62.0, "volume": 40},
            {"type": "PE", "strike": 6000, "oi": 95, "ltp": 48.0, "volume": 15},
        ],
    }
    res = analyze_commodity_option_chain(curr_chain, previous_rows=prev_rows, elapsed_seconds=300)
    by_key = {item["key"]: item for item in res["evidence_weights"]}
    # CE OI rose +40 while CE LTP rose (+24%) -> CE Buying shifts bull vs raw PCR (< 1)
    assert by_key["pcr"]["score"] > 0
    assert by_key["oi_velocity"]["score"] > 0
    assert by_key["capital_flow"]["score"] > 0


def test_commodity_analysis_ignores_sub_noise_five_minute_jitter():
    # Bearish PCR + Bearish futures should remain stable BEARISH STRONG despite
    # tiny <0.5% price / <0.3% OI bid-ask jitter over the 5-minute window.
    prev_rows = [
        {"type": "CE", "strike": 7400, "oi": 500000, "ltp": 340.0, "volume": 100},
        {"type": "PE", "strike": 7400, "oi": 250000, "ltp": 320.0, "volume": 100},
    ]
    curr_chain = {
        "spot": 7405.0,
        "future_change_pct": -0.8,
        "rows": [
            {"type": "CE", "strike": 7400, "oi": 500500, "ltp": 340.8, "volume": 105},  # +0.24% ltp, +0.1% oi
            {"type": "PE", "strike": 7400, "oi": 249800, "ltp": 319.4, "volume": 102},  # -0.19% ltp, -0.08% oi
        ],
    }
    res = analyze_commodity_option_chain(
        curr_chain, previous_rows=prev_rows, elapsed_seconds=300,
    )
    assert res["verdict"] == "BEARISH"
    assert res["bias_strength"] == "STRONG"
    by_key = {item["key"]: item for item in res["evidence_weights"]}
    assert by_key["engine_bias"]["score"] == 0.0
    assert by_key["capital_flow"]["score"] == 0.0


def test_momentum_conflict_sets_strength_weak_when_forcing_neutral():
    # Strongly bearish positioning but sharp 5m upward move (>= +0.15%)
    res = analyze_commodity_option_chain(
        _chain(200, 100, -0.9),
        price_closes=[(100, 7400.0), (105, 7420.0)],
    )
    assert res["momentum_conflict"] is True
    assert res["verdict"] == "NEUTRAL"
    assert res["bias_strength"] == "WEAK"
    assert res["confidence"] <= 40


def test_minor_engine_bias_conflict_downgrades_to_bearish_weak_instead_of_neutral():
    # Strongly bearish futures (-0.8) + bearish PCR (CE OI >> PE OI) + mild bullish
    # engine_bias bounce over 5m: composite stays <= -0.25 so it must downgrade
    # conviction to BEARISH WEAK rather than jumping straight to NEUTRAL WEAK.
    prev_rows = [
        {"type": "CE", "strike": 7400, "oi": 2000, "ltp": 300.0, "volume": 100},
        {"type": "PE", "strike": 7400, "oi": 1000, "ltp": 300.0, "volume": 100},
    ]
    curr_chain = {
        "spot": 7400.0,
        "future_change_pct": -0.8,
        "rows": [
            {"type": "CE", "strike": 7400, "oi": 2020, "ltp": 306.0, "volume": 110},
            {"type": "PE", "strike": 7400, "oi": 980, "ltp": 294.0, "volume": 105},
        ],
    }
    res = analyze_commodity_option_chain(
        curr_chain, previous_rows=prev_rows, elapsed_seconds=300,
    )
    assert res["verdict"] == "BEARISH"
    assert res["bias_strength"] == "WEAK"
    assert "conflicts" in res["reason"].lower()

