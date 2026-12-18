from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from analytics.oversold_oi_support import (
    reset_spot_rsi_history,
    update_spot_rsi,
)
from backtest.short_horizon_recorder import (
    calibration_stats,
    load_short_horizon_observations,
    record_short_horizon_observation,
)


def _decision(timestamp):
    return {
        "decisionTimestamp": timestamp,
        "shortHorizon": {
            "horizon": "2-3m",
            "state": "PRESSURE_BUILDING",
            "direction": "UP",
            "probability": 55,
            "probabilityCalibrated": False,
            "score": 0.55,
            "price": {
                "velocityPctPerMin": 0.10,
                "accelerationPctPerMin2": 0.02,
            },
            "oi": {"score": 0.3},
            "futures": {"score": 0.2},
            "compression": {"active": True},
        },
    }


def _engine(spot=24000):
    return SimpleNamespace(
        symbol="NIFTY",
        spot=spot,
    )


def test_records_one_observation_per_symbol_minute(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    update_spot_rsi("NIFTY", 24000, start.isoformat())

    db = str(tmp_path / "decision.db")

    record_short_horizon_observation(
        _engine(),
        _decision(start.isoformat()),
        db,
    )

    record_short_horizon_observation(
        _engine(),
        _decision(
            (start + timedelta(seconds=30)).isoformat()
        ),
        db,
    )

    rows = load_short_horizon_observations(
        "NIFTY",
        db_path=db,
    )

    assert len(rows) == 1
    assert rows[0]["spot"] == 24000


def test_resolves_exact_one_two_three_minute_outcomes(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    prices = [24000, 24050, 23950, 24100]

    for offset, price in enumerate(prices):
        update_spot_rsi(
            "NIFTY",
            price,
            (start + timedelta(minutes=offset)).isoformat(),
        )

    db = str(tmp_path / "decision.db")

    record_short_horizon_observation(
        _engine(24000),
        _decision(start.isoformat()),
        db,
    )

    row = load_short_horizon_observations(
        "NIFTY",
        db_path=db,
    )[0]

    assert row["outcome_1m_spot"] == 24050
    assert row["outcome_2m_spot"] == 23950
    assert row["outcome_3m_spot"] == 24100

    assert row["outcome_1m_direction"] == "UP"
    assert row["outcome_2m_direction"] == "DOWN"
    assert row["outcome_3m_direction"] == "UP"

    assert row["hit_1m"] == 1
    assert row["hit_2m"] == 0
    assert row["hit_3m"] == 1

    assert row["resolved_1m"] == 1
    assert row["resolved_2m"] == 1
    assert row["resolved_3m"] == 1


def test_missing_exact_minute_remains_pending(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    update_spot_rsi("NIFTY", 24000, start.isoformat())

    update_spot_rsi(
        "NIFTY",
        24050,
        (start + timedelta(minutes=1)).isoformat(),
    )

    update_spot_rsi(
        "NIFTY",
        24100,
        (start + timedelta(minutes=3)).isoformat(),
    )

    db = str(tmp_path / "decision.db")

    record_short_horizon_observation(
        _engine(24000),
        _decision(start.isoformat()),
        db,
    )

    row = load_short_horizon_observations(
        "NIFTY",
        db_path=db,
    )[0]

    assert row["resolved_1m"] == 1
    assert row["resolved_2m"] == 0
    assert row["resolved_3m"] == 1
    assert row["outcome_2m_spot"] is None


def test_pending_observation_resolves_on_later_tick(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    update_spot_rsi(
        "NIFTY",
        24000,
        start.isoformat(),
    )

    update_spot_rsi(
        "NIFTY",
        24050,
        (start + timedelta(minutes=1)).isoformat(),
    )

    db = str(tmp_path / "decision.db")

    record_short_horizon_observation(
        _engine(24000),
        _decision(start.isoformat()),
        db,
    )

    update_spot_rsi(
        "NIFTY",
        24100,
        (start + timedelta(minutes=2)).isoformat(),
    )

    record_short_horizon_observation(
        _engine(24100),
        _decision(
            (start + timedelta(minutes=2)).isoformat()
        ),
        db,
    )

    row = load_short_horizon_observations(
        "NIFTY",
        db_path=db,
    )[0]

    assert row["resolved_2m"] == 1
    assert row["outcome_2m_spot"] == 24100


def test_calibration_stats_buckets_resolved_hits(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    # Four observations at consecutive minutes; prices chosen so every
    # +1m outcome resolves and the directional hits are deterministic.
    # UP predictions hit whenever the next minute is higher.
    db = str(tmp_path / "decision.db")

    plan = [
        # (obs offset min, obs spot, next spot, direction, score)
        (0, 24000, 24050, "UP", 0.80),    # hit  -> bucket 0.75+
        (1, 24050, 23950, "UP", 0.60),    # miss -> bucket 0.55-0.75
        (2, 23950, 24050, "DOWN", 0.40),  # miss -> bucket 0.35-0.55
        (3, 24050, 24000, "DOWN", 0.20),  # hit  -> below 0.35 never recorded? see below
    ]

    # Prices must exist at obs minute AND obs+1 for each row; use a
    # continuous price path covering minutes 0..4.
    path = {0: 24000, 1: 24050, 2: 23950, 3: 24050, 4: 24000}
    for minute, price in path.items():
        update_spot_rsi(
            "NIFTY", price,
            (start + timedelta(minutes=minute)).isoformat(),
        )

    for offset, spot, _next, direction, score in plan:
        decision = _decision((start + timedelta(minutes=offset)).isoformat())
        decision["shortHorizon"]["direction"] = direction
        decision["shortHorizon"]["score"] = score
        record_short_horizon_observation(_engine(spot), decision, db)

    stats = calibration_stats("NIFTY", db_path=db)

    horizon = stats["horizons"]["1m"]
    assert horizon["calls"] == 4
    assert horizon["hits"] == 2
    assert horizon["accuracy"] == 0.5

    buckets = {b["minScore"]: b for b in horizon["buckets"]}
    assert buckets[0.75]["calls"] == 1 and buckets[0.75]["hits"] == 1
    assert buckets[0.55]["calls"] == 1 and buckets[0.55]["hits"] == 0
    assert buckets[0.35]["calls"] == 1 and buckets[0.35]["hits"] == 0
    # score 0.20 sits in the lowest band
    assert buckets[0.0]["calls"] == 1 and buckets[0.0]["hits"] == 1

    # +3m resolves only for observations at minutes 0 and 1 (outcomes at
    # minutes 3 and 4); later observations stay pending for that horizon.
    assert stats["horizons"]["3m"]["calls"] == 2
    assert stats["horizons"]["3m"]["hits"] == 1


def test_calibration_stats_filters_by_symbol(tmp_path):
    reset_spot_rsi_history()

    start = (
        datetime.now(timezone.utc)
        .replace(second=0, microsecond=0)
        - timedelta(minutes=10)
    )

    update_spot_rsi("NIFTY", 24000, start.isoformat())
    update_spot_rsi(
        "NIFTY", 24050, (start + timedelta(minutes=1)).isoformat()
    )
    update_spot_rsi("BANKNIFTY", 51000, start.isoformat())
    update_spot_rsi(
        "BANKNIFTY", 51100, (start + timedelta(minutes=1)).isoformat()
    )

    db = str(tmp_path / "decision.db")

    record_short_horizon_observation(
        _engine(24000), _decision(start.isoformat()), db
    )
    bank_engine = SimpleNamespace(symbol="BANKNIFTY", spot=51000)
    record_short_horizon_observation(
        bank_engine, _decision(start.isoformat()), db
    )

    nifty = calibration_stats("NIFTY", db_path=db)
    assert nifty["horizons"]["1m"]["calls"] == 1

    all_stats = calibration_stats(db_path=db)
    assert all_stats["horizons"]["1m"]["calls"] == 2


def test_resolves_5m_10m_15m_horizons_and_migrates_legacy_db(tmp_path):
    import sqlite3
    from backtest.short_horizon_recorder import _schema_ready_for

    reset_spot_rsi_history()
    db = str(tmp_path / "legacy.db")
    with sqlite3.connect(db) as conn:
        conn.execute(
            """
            CREATE TABLE short_horizon_observations (
                observation_time TEXT NOT NULL,
                observation_minute INTEGER NOT NULL,
                symbol TEXT NOT NULL,
                spot REAL NOT NULL,
                direction TEXT NOT NULL,
                state TEXT NOT NULL,
                score REAL NOT NULL,
                move_likelihood INTEGER NOT NULL,
                velocity REAL NOT NULL,
                acceleration REAL NOT NULL,
                oi_score REAL NOT NULL,
                futures_score REAL NOT NULL,
                compression_active INTEGER NOT NULL,
                outcome_1m_spot REAL, outcome_1m_pct REAL, outcome_1m_direction TEXT, hit_1m INTEGER,
                outcome_2m_spot REAL, outcome_2m_pct REAL, outcome_2m_direction TEXT, hit_2m INTEGER,
                outcome_3m_spot REAL, outcome_3m_pct REAL, outcome_3m_direction TEXT, hit_3m INTEGER,
                resolved_1m INTEGER NOT NULL DEFAULT 0,
                resolved_2m INTEGER NOT NULL DEFAULT 0,
                resolved_3m INTEGER NOT NULL DEFAULT 0,
                prediction_json TEXT NOT NULL,
                UNIQUE(symbol, observation_minute)
            )
            """
        )
    _schema_ready_for.discard(db)

    start = (
        datetime.now(timezone.utc).replace(second=0, microsecond=0)
        - timedelta(minutes=20)
    )
    for offset in range(16):
        update_spot_rsi(
            "NIFTY",
            24000 + offset * 5,
            (start + timedelta(minutes=offset)).isoformat(),
        )

    record_short_horizon_observation(_engine(24000), _decision(start.isoformat()), db)
    stats = calibration_stats("NIFTY", db_path=db)
    for h in ("1m", "2m", "3m", "5m", "10m", "15m"):
        assert stats["horizons"][h]["calls"] == 1
        assert stats["horizons"][h]["hits"] == 1
