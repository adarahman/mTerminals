import sqlite3
from datetime import datetime, timedelta
from types import SimpleNamespace

import pandas as pd

from backtest import snapshot_logger
from oi import oi_analysis
from storage.caches import DirtyFrameStore
from backtest.replay import LtpHistory
from backtest.confirmation_validation import validate_confirmation_history


def test_velocity_history_prunes_stale_rows_during_initial_load(tmp_path, monkeypatch):
    path = tmp_path / "oi_velocity_history.parquet"
    now = pd.Timestamp.now()
    pd.DataFrame([
        {"Symbol": "NIFTY", "Expiry": "10-Aug-2026", "StrikePrice": 24000,
         "snapshot_time": now - timedelta(hours=8)},
        {"Symbol": "NIFTY", "Expiry": "10-Aug-2026", "StrikePrice": 24100,
         "snapshot_time": now - timedelta(minutes=5)},
    ]).to_parquet(path, index=False)
    monkeypatch.setattr(oi_analysis, "JSON_HISTORY_LOG_PATH", str(path))
    monkeypatch.setattr(oi_analysis, "_HISTORY_MEM", DirtyFrameStore())

    previous = oi_analysis.read_last_json_snapshot("NIFTY", log_path=str(path))

    assert previous["StrikePrice"].tolist() == [24100]
    assert len(oi_analysis._history_frame()) == 1
    assert oi_analysis._HISTORY_MEM.dirty is True


def test_decision_snapshot_log_prunes_rows_outside_retention(tmp_path, monkeypatch):
    path = str(tmp_path / "decision.db")
    snapshot_logger._ensure_schema(path)
    old_time = (datetime.now() - timedelta(days=60)).isoformat(timespec="seconds")
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO decision_snapshots "
            "(snapshot_time, symbol, decision_json) VALUES (?, ?, ?)",
            (old_time, "NIFTY", "{}"),
        )

    monkeypatch.setattr(snapshot_logger, "RETENTION_DAYS", 45)
    snapshot_logger._last_pruned_at.pop(path, None)
    engine = SimpleNamespace(
        symbol="NIFTY", expiry="10-Aug-2026", dte=1, spot=24000,
        atm=24000, strike_step=50, lot_size=75, india_vix=13,
    )
    snapshot_logger.log_decision_snapshot(
        engine,
        {"bias": "Bullish", "confidence": 50, "actionType": "BUY_CE"},
        db_path=path,
    )

    rows = snapshot_logger.load_decision_snapshots("NIFTY", db_path=path)
    assert len(rows) == 1
    assert rows[0]["snapshot_time"] != old_time


def test_option_price_history_is_durable_and_replay_readable(tmp_path):
    path = str(tmp_path / "market.db")
    frame = pd.DataFrame([{
        "StrikePrice": 24000,
        "CE_LTP": 125.0,
        "PE_LTP": 105.0,
        "CE_Volume": 1200,
        "PE_Volume": 1100,
        "CE_OI": 5000,
        "PE_OI": 6000,
    }])
    timestamp = "2026-12-01T10:00:00+05:30"
    snapshot_logger.log_option_price_snapshot(
        frame, symbol="NIFTY", expiry="2026-12-03", spot=24005,
        atm=24000, strike_step=50, snapshot_time=timestamp,
        decision_dict={"suggestedStrike": 24000}, db_path=path,
    )

    history = LtpHistory("NIFTY", log_path=path)
    fill = history.price_at("2026-12-03", 24000, "CE", pd.Timestamp(timestamp))
    assert fill == (pd.Timestamp(timestamp), 125.0)


def test_archived_history_can_measure_confirmation_forward_outcomes(tmp_path):
    path = str(tmp_path / "market.db")
    chain = pd.DataFrame([{
        "StrikePrice": 24000,
        "CE_LTP": 100.0,
        "PE_LTP": 100.0,
        "CE_Volume": 1000,
        "PE_Volume": 1000,
        "CE_OI": 5000,
        "PE_OI": 5000,
    }])
    for timestamp, spot, direction in (
        ("2026-12-01T10:00:00+05:30", 24000, "BULLISH"),
        ("2026-12-01T10:05:01+05:30", 24100, "BULLISH"),
    ):
        snapshot_logger.log_option_price_snapshot(
            chain, symbol="NIFTY", expiry="2026-12-03", spot=spot,
            atm=24000, strike_step=50, snapshot_time=timestamp,
            decision_dict={
                "priceActionConfirmation": {"state": "confirms", "direction": direction},
                "volumePriceConfirmation": {"state": "confirms", "direction": direction},
            }, db_path=path,
        )

    result = validate_confirmation_history(
        "NIFTY", horizon_minutes=5, db_path=path,
    )
    assert result["samples"] == 1
    assert result["factors"]["priceAction"]["confirms"]["directionalHitRate"] == 1.0
    assert result["factors"]["volumePrice"]["confirms"]["averageForwardSpotReturnPct"] > 0
    assert result["validationReadiness"] == "insufficient_history"
    assert result["minimumsForReview"]["sessions"] == 20
