from __future__ import annotations

from analytics import oversold_oi_support as history
from decision.short_horizon import detect_short_horizon


def _seed(symbol: str, prices: list[float]) -> None:
    history.reset_spot_rsi_history()

    for minute, price in enumerate(prices):
        history._minute_closes[symbol].append((minute * 60, price))


def test_insufficient_history_is_neutral():
    symbol = "TEST"

    _seed(symbol, [100.0, 100.05, 100.10])

    result = detect_short_horizon(symbol)

    assert result["state"] == "NEUTRAL"
    assert result["direction"] == "NEUTRAL"
    assert result["probability"] == 0
    assert "Insufficient 1-minute history" in result["evidence"]


def test_accelerating_up_move_builds_upward_pressure():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.02,
            100.05,
            100.12,
            100.22,
        ],
    )

    result = detect_short_horizon(symbol)

    assert result["direction"] == "UP"
    assert result["score"] > 0
    assert result["price"]["accelerationPctPerMin2"] > 0
    assert result["state"] in {
        "PRESSURE_BUILDING",
        "BREAKOUT_TRIGGER",
        "MOVE",
    }


def test_accelerating_down_move_builds_downward_pressure():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            99.98,
            99.95,
            99.88,
            99.78,
        ],
    )

    result = detect_short_horizon(symbol)

    assert result["direction"] == "DOWN"
    assert result["score"] < 0
    assert result["price"]["accelerationPctPerMin2"] < 0
    assert result["state"] in {
        "PRESSURE_BUILDING",
        "BREAKOUT_TRIGGER",
        "MOVE",
    }


def test_oi_confirmation_is_exposed():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.02,
            100.05,
            100.12,
        ],
    )

    result = detect_short_horizon(
        symbol,
        oi_score=0.60,
    )

    assert result["oi"]["direction"] == "UP"
    assert result["oi"]["confirmed"] is True
    assert result["oi"]["score"] == 0.60
    assert result["direction"] == "UP"


def test_conflicting_oi_does_not_create_a_second_decision_engine():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.02,
            100.05,
            100.12,
        ],
    )

    result = detect_short_horizon(
        symbol,
        oi_score=-0.60,
    )

    assert result["oi"]["direction"] == "DOWN"
    assert result["oi"]["confirmed"] is True
    assert result["score"] < 1.0
    assert result["direction"] in {"UP", "NEUTRAL"}


def test_compression_then_expansion_is_detected():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.01,
            100.02,
            100.01,
            100.30,
            100.50,
            100.65,
        ],
    )

    result = detect_short_horizon(symbol)

    assert result["compression"]["previousRange3mPct"] > 0
    assert result["compression"]["expanding"] is True


def test_futures_confirmation_is_exposed():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.02,
            100.05,
            100.12,
        ],
    )

    result = detect_short_horizon(
        symbol,
        fut_score=0.50,
    )

    assert result["futures"]["direction"] == "UP"
    assert result["futures"]["confirmed"] is True


def test_probability_is_bounded_evidence_score():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.20,
            100.45,
            100.80,
        ],
    )

    result = detect_short_horizon(
        symbol,
        oi_score=1.0,
        fut_score=1.0,
    )

    assert 0 <= result["probability"] <= 95

def test_large_acceleration_with_negligible_velocity_does_not_create_direction():
    symbol = "TEST"

    _seed(
        symbol,
        [
            100.00,
            100.50,
            100.00,
            100.00,
        ],
    )

    result = detect_short_horizon(symbol)

    assert abs(result["price"]["velocityPctPerMin"]) < 0.03
    assert abs(result["price"]["accelerationPctPerMin2"]) > 0.03
    assert result["direction"] == "NEUTRAL"


def test_oscillating_range_detects_one_hour_confined_reversals_across_intraday_gap():
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from analytics.oscillating_range import analyze_oscillating_range

    ist = ZoneInfo("Asia/Kolkata")
    start = datetime(2026, 8, 8, 9, 15, tzinfo=ist)
    # 65-minute session with a mid-session 70-minute stall inside the same IST day
    morning = [24000.0 + (25.0 if i % 6 < 3 else -25.0) for i in range(25)]
    resumed = [24000.0 + (-25.0 if i % 6 < 3 else 25.0) for i in range(25)]
    closes = [
        (int((start + timedelta(minutes=i)).timestamp() // 60), price)
        for i, price in enumerate(morning)
    ] + [
        (int((start + timedelta(minutes=95 + i)).timestamp() // 60), price)
        for i, price in enumerate(resumed)
    ]

    result = analyze_oscillating_range("NIFTY", price_closes=closes)

    assert result["status"] == "Oscillating range"
    assert result["durationMinutes"] == 119
    assert result["reversalCount"] >= 3
    assert result["lower"] == 23975.0
    assert result["upper"] == 24025.0


def test_oscillating_range_separates_overnight_sessions():
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from analytics.oscillating_range import analyze_oscillating_range

    ist = ZoneInfo("Asia/Kolkata")
    day1 = datetime(2026, 8, 7, 14, 0, tzinfo=ist)
    day2 = datetime(2026, 8, 8, 9, 15, tzinfo=ist)
    closes = [
        (int((day1 + timedelta(minutes=i)).timestamp() // 60), 24000.0)
        for i in range(70)
    ] + [
        (int((day2 + timedelta(minutes=i)).timestamp() // 60), 24100.0)
        for i in range(10)
    ]

    result = analyze_oscillating_range("NIFTY", price_closes=closes)

    assert result["status"] == "Insufficient history"
    assert result["sampleCount"] == 10


def test_hydrate_spot_history_from_db_warms_minute_closes(tmp_path):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from types import SimpleNamespace
    from analytics.oscillating_range import analyze_oscillating_range
    from backtest import snapshot_logger

    db_path = str(tmp_path / "snapshots.db")
    history.reset_spot_rsi_history()
    ist = ZoneInfo("Asia/Kolkata")
    now_ist = datetime.now(ist).replace(second=0, microsecond=0)
    start = now_ist.replace(hour=9, minute=15)
    for i in range(65):
        ts = (start + timedelta(minutes=i)).isoformat()
        price = 24000.0 + (25.0 if i % 6 < 3 else -25.0)
        er = SimpleNamespace(
            symbol="NIFTY", expiry="2026-08-13", dte=3, spot=price, atm=24000,
            strike_step=50, lot_size=65, india_vix=15.0,
        )
        snapshot_logger.log_decision_snapshot(
            er,
            {
                "decisionTimestamp": ts,
                "bias": "NEUTRAL",
                "biasStrength": "WEAK",
                "confidence": 20,
                "conflictFlag": False,
                "actionType": "WAIT",
                "suggestedStrike": None,
                "executeRecommended": False,
                "strategyCaution": "",
            },
            db_path=db_path,
        )

    history.reset_spot_rsi_history()
    loaded = history.hydrate_spot_history_from_db(
        "NIFTY", db_path=db_path, reference_timestamp=(start + timedelta(minutes=65)).isoformat(),
    )
    assert loaded == 65
    osc = analyze_oscillating_range("NIFTY")
    assert osc["status"] == "Oscillating range"
    assert osc["durationMinutes"] == 64
