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
    assert result["evidence_coverage"] == 44
    assert result["confidence"] > 0
    assert "engine_bias" in result["missing_inputs"]
    assert "oi_velocity" in result["missing_inputs"]
    contributors = {item["key"]: item for item in result["evidence_weights"]}
    assert contributors["pcr"]["baseWeight"] == 20.0
    assert contributors["pcr"]["weight"] == 47.6
    assert contributors["pcr"]["direction"] == "BULLISH"
    assert contributors["futures"]["baseWeight"] == 22.0
    assert contributors["futures"]["weight"] == 52.4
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
