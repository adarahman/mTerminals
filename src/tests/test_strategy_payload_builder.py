from types import SimpleNamespace

from application.payload_builders.strategies import (
    align_strategies_with_auto_strategy,
    build_strategies,
)


def test_strategy_builder_resolves_live_leg_prices():
    engine_result = SimpleNamespace(
        strategies=[
            {
                "name": "Bull Call Spread",
                "rationale": "Defined-risk bullish trade",
                "legs": [
                    {"type": "CE", "strike": 25000, "action": "BUY", "ltp": 0},
                    {"type": "CE", "strike": 25200, "action": "SELL", "ltp": 0},
                ],
            }
        ]
    )
    chain = [
        {"strike": 25000, "ceLTP": 120.5, "peLTP": 90},
        {"strike": 25200, "ceLTP": 55.25, "peLTP": 150},
    ]

    strategies = build_strategies(
        {"bias": "Bullish", "iv_rank": 30, "atm": 25000},
        engine_result,
        chain,
    )

    assert strategies[0]["name"] == "Bull Call Spread"
    assert strategies[0]["legs"][0]["ltp"] == 120.5
    assert strategies[0]["legs"][1]["ltp"] == 55.25
    assert strategies[0]["grade"] == "A"


def test_align_strategies_with_auto_strategy_syncs_matching_legs():
    strategies = [
        {
            "name": "Bull Put Spread",
            "legs": [
                {"type": "PE", "strike": 25800, "action": "SELL", "lots": 1, "ltp": 105.6},
                {"type": "PE", "strike": 25600, "action": "BUY", "lots": 1, "ltp": 57.15},
            ],
            "netCredit": 48.45,
            "grade": "B",
        }
    ]
    auto_strategy = {
        "name": "Bull Put Spread",
        "legs": [
            {"strike": 25900, "type": "PE", "action": "SELL", "ltp": 139.85},
            {"strike": 25850, "type": "PE", "action": "BUY", "ltp": 123.35},
        ],
        "netPremium": 16.5,
        "maxProfit": 1072.5,
        "maxLoss": 2177.5,
        "expiry": "15-Dec-2026",
    }

    align_strategies_with_auto_strategy(strategies, auto_strategy)

    assert [(l["action"], l["strike"], l["type"]) for l in strategies[0]["legs"]] == [
        ("SELL", 25900, "PE"),
        ("BUY", 25850, "PE"),
    ]
    assert strategies[0]["netCredit"] == 16.5


def test_bear_call_and_bull_put_spreads_align_with_otm_wing_strikes():
    chain = [
        {"strike": 7600, "ceLTP": 280.0, "peLTP": 120.0},
        {"strike": 7650, "ceLTP": 250.0, "peLTP": 145.0},
        {"strike": 7700, "ceLTP": 220.0, "peLTP": 175.0},
        {"strike": 7750, "ceLTP": 196.8, "peLTP": 205.0},
        {"strike": 7800, "ceLTP": 174.4, "peLTP": 240.0},
    ]

    bear_strategies = build_strategies(
        {"bias": "Bearish", "iv_rank": 35, "atm": 7700, "strike_step": 50, "lot_size": 100},
        None,
        chain,
    )
    bear_call = next(s for s in bear_strategies if s["name"] == "Bear Call Spread")
    assert [(l["action"], l["strike"], l["type"]) for l in bear_call["legs"]] == [
        ("SELL", 7750, "CE"),
        ("BUY", 7800, "CE"),
    ]
    assert "sell 7750 CE" in bear_call["rationale"]
    assert "buy 7800 CE" in bear_call["rationale"]
    assert "sell 7700 CE" not in bear_call["rationale"]

    bull_strategies = build_strategies(
        {"bias": "Bullish", "iv_rank": 35, "atm": 7700, "strike_step": 50, "lot_size": 100},
        None,
        chain,
    )
    bull_put = next(s for s in bull_strategies if s["name"] == "Bull Put Spread")
    assert [(l["action"], l["strike"], l["type"]) for l in bull_put["legs"]] == [
        ("SELL", 7650, "PE"),
        ("BUY", 7600, "PE"),
    ]
    assert "sell 7650 PE" in bull_put["rationale"]
    assert "buy 7600 PE" in bull_put["rationale"]
