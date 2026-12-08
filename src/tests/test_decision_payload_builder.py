from types import SimpleNamespace

import application.payload_builders.decision as decision_builder
from backtest import snapshot_logger
import pandas as pd


def test_build_decision_returns_degraded_contract_on_engine_failure(monkeypatch):
    class BrokenDecisionEngine:
        def evaluate(self, engine_result, context):
            raise RuntimeError("unavailable")

    monkeypatch.setattr(decision_builder, "DecisionEngine", BrokenDecisionEngine)

    payload = decision_builder.build_decision(
        SimpleNamespace(), {}, "2026-08-24T10:00:00", "NIFTY", "2026-08-27"
    )

    assert payload["degraded"] is True
    assert payload["stateVersion"] == "NIFTY:2026-08-27:2026-08-24T10:00:00"
    assert payload["missingInputs"] == ["decision_engine"]
    assert payload["activeSignals"] == [{"text": "unavailable", "severity": "warn"}]


def test_build_decision_archives_aligned_chain_and_decision(tmp_path, monkeypatch):
    decision_db = str(tmp_path / "decisions.db")
    market_db = str(tmp_path / "market.db")
    monkeypatch.setattr(snapshot_logger, "DB_PATH", decision_db)
    monkeypatch.setattr(snapshot_logger, "MARKET_HISTORY_DB_PATH", market_db)
    snapshot_logger._schema_ready_for.discard(decision_db)
    snapshot_logger._market_schema_ready_for.discard(market_db)
    snapshot_logger._last_pruned_at.pop(decision_db, None)
    snapshot_logger._market_last_pruned_at.pop(market_db, None)
    log_decision = snapshot_logger.log_decision_snapshot
    log_market = snapshot_logger.log_option_price_snapshot
    monkeypatch.setattr(
        snapshot_logger,
        "log_decision_snapshot",
        lambda engine_result, saved_decision: log_decision(
            engine_result, saved_decision, db_path=decision_db,
        ),
    )
    monkeypatch.setattr(
        snapshot_logger,
        "log_option_price_snapshot",
        lambda frame, **kwargs: log_market(frame, **kwargs, db_path=market_db),
    )

    decision = {
        "decisionTimestamp": "2026-12-01T10:00:00+05:30",
        "bias": "BULLISH",
        "confidence": 70,
        "suggestedStrike": 24000,
        "actionType": "BUY_CE",
        "executeRecommended": False,
    }

    class CompleteDecisionEngine:
        def evaluate(self, engine_result, context):
            return SimpleNamespace(to_dict=lambda: decision)

    monkeypatch.setattr(decision_builder, "DecisionEngine", CompleteDecisionEngine)
    chain = pd.DataFrame([{
        "StrikePrice": 24000,
        "CE_LTP": 100.0,
        "PE_LTP": 110.0,
        "CE_Volume": 1000,
        "PE_Volume": 1200,
        "CE_OI": 5000,
        "PE_OI": 6000,
    }])
    engine = SimpleNamespace(
        symbol="NIFTY", expiry="2026-12-03", dte=2, spot=24010,
        atm=24000, strike_step=50, lot_size=75, india_vix=14, df_clean=chain,
    )

    result = decision_builder.build_decision(
        engine, {}, decision["decisionTimestamp"], "NIFTY", "2026-12-03",
    )

    assert result is decision
    archived = snapshot_logger.load_option_price_snapshots("NIFTY", db_path=market_db)
    assert len(archived) == 1
    assert pd.Timestamp(archived.iloc[0]["snapshot_time"]).isoformat() == decision["decisionTimestamp"]
    assert archived.iloc[0]["ce_ltp"] == 100.0
    assert archived.iloc[0]["decision_json"]
