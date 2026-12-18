"""Tests for interactive historical option-chain replay and /api/chain-replay."""

from __future__ import annotations

import asyncio
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pandas as pd

from backtest import snapshot_logger
from backtest.chain_replay import build_chain_replay
from server.backtest_api import handle_chain_replay
from server.http_app import ServerConfig, create_app
from server.routes import ServerRoutes


def test_build_chain_replay_computes_oi_deltas_walls_max_pain_and_greeks(tmp_path):
    db_path = str(tmp_path / "replay_market.db")
    ist = timezone(timedelta(hours=5, minutes=30))
    base_dt = (datetime.now(ist) - timedelta(days=1)).replace(hour=10, minute=0, second=0, microsecond=0)
    exp_str = (base_dt + timedelta(days=3)).strftime("%d-%b-%Y")
    t1 = base_dt.isoformat()
    t2 = (base_dt + timedelta(minutes=5)).isoformat()

    frame1 = pd.DataFrame(
        [
            {"StrikePrice": 24400, "CE_LTP": 195.0, "PE_LTP": 75.0, "CE_Volume": 1000, "PE_Volume": 2000, "CE_OI": 10000, "PE_OI": 25000, "CE_ChgOI": 500, "PE_ChgOI": 1500, "CE_IV": 14.0, "PE_IV": 14.5},
            {"StrikePrice": 24500, "CE_LTP": 135.0, "PE_LTP": 115.0, "CE_Volume": 2500, "PE_Volume": 2600, "CE_OI": 18000, "PE_OI": 19000, "CE_ChgOI": 1000, "PE_ChgOI": 1200, "CE_IV": 13.8, "PE_IV": 14.1},
            {"StrikePrice": 24600, "CE_LTP": 85.0, "PE_LTP": 165.0, "CE_Volume": 2000, "PE_Volume": 900, "CE_OI": 28000, "PE_OI": 9000, "CE_ChgOI": 2200, "PE_ChgOI": -300, "CE_IV": 14.2, "PE_IV": 14.8},
        ]
    )
    frame2 = pd.DataFrame(
        [
            {"StrikePrice": 24400, "CE_LTP": 210.0, "PE_LTP": 65.0, "CE_Volume": 1400, "PE_Volume": 2600, "CE_OI": 10500, "PE_OI": 29000, "CE_ChgOI": 1000, "PE_ChgOI": 5500, "CE_IV": 14.1, "PE_IV": 14.4},
            {"StrikePrice": 24500, "CE_LTP": 148.0, "PE_LTP": 102.0, "CE_Volume": 3200, "PE_Volume": 3300, "CE_OI": 17000, "PE_OI": 23000, "CE_ChgOI": 0, "PE_ChgOI": 5200, "CE_IV": 13.9, "PE_IV": 14.0},
            {"StrikePrice": 24600, "CE_LTP": 95.0, "PE_LTP": 152.0, "CE_Volume": 2600, "PE_Volume": 1100, "CE_OI": 31000, "PE_OI": 8500, "CE_ChgOI": 5200, "PE_ChgOI": -800, "CE_IV": 14.3, "PE_IV": 14.7},
        ]
    )

    snapshot_logger.log_option_price_snapshot(
        frame1, symbol="NIFTY", expiry=exp_str, spot=24510.0,
        snapshot_time=t1, decision_dict={"bias": "NEUTRAL", "confidence": 42, "actionType": "WAIT"},
        atm=24500, strike_step=100, db_path=db_path,
    )
    snapshot_logger.log_option_price_snapshot(
        frame2, symbol="NIFTY", expiry=exp_str, spot=24535.0,
        snapshot_time=t2, decision_dict={"bias": "BULLISH", "confidence": 68, "actionType": "BUY_CE"},
        atm=24500, strike_step=100, db_path=db_path,
    )

    replay = build_chain_replay("NIFTY", db_path=db_path)
    assert replay["symbol"] == "NIFTY"
    assert replay["expiries"] == [exp_str]
    assert replay["frameCount"] == 2

    f1, f2 = replay["frames"]
    assert f1["ceWall"] == 24600
    assert f1["peWall"] == 24400
    assert f1["maxPain"] == 24500
    assert f1["syntheticFuture"] is not None
    assert f1["decision"]["bias"] == "NEUTRAL"
    assert f1["rows"][1]["ceDeltaOi"] is None
    assert f1["rows"][1]["cDelta"] is not None and 0.4 < f1["rows"][1]["cDelta"] < 0.7

    assert f2["decision"]["bias"] == "BULLISH"
    assert f2["rows"][0]["peDeltaOi"] == 4000
    assert f2["rows"][1]["ceDeltaOi"] == -1000
    assert f2["rows"][2]["ceDeltaOi"] == 3000


def test_build_chain_replay_reads_legacy_schema_without_new_columns(tmp_path):
    db_path = str(tmp_path / "legacy_market.db")
    with sqlite3.connect(db_path) as conn:
        conn.execute("""
            CREATE TABLE option_price_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT NOT NULL,
                strike INTEGER NOT NULL,
                spot REAL, ce_ltp REAL, pe_ltp REAL,
                ce_volume INTEGER, pe_volume INTEGER,
                ce_oi INTEGER, pe_oi INTEGER,
                PRIMARY KEY (snapshot_time, symbol, expiry, strike)
            )
        """)
        conn.execute("""
            CREATE TABLE market_decision_snapshots (
                snapshot_time TEXT NOT NULL, symbol TEXT NOT NULL,
                expiry TEXT NOT NULL, spot REAL, decision_json TEXT NOT NULL,
                PRIMARY KEY (snapshot_time, symbol, expiry)
            )
        """)
        conn.execute(
            "INSERT INTO option_price_snapshots VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            ("2026-07-01T10:00:00+05:30", "NIFTY", "04-Jul-2026", 24500, 24500.0, 140.0, 120.0, 1000, 1000, 5000, 6000),
        )

    snapshot_logger._market_schema_ready_for.discard(db_path)
    replay = build_chain_replay("NIFTY", db_path=db_path)
    assert replay["frameCount"] == 1
    row = replay["frames"][0]["rows"][0]
    assert row["ceChgOI"] is None
    assert row["ceIV"] is not None  # solved from LTP fallback
    assert row["cDelta"] is not None


def test_chain_replay_http_handler_and_route_registration(monkeypatch, tmp_path: Path):
    import json

    monkeypatch.setattr(
        "backtest.chain_replay.build_chain_replay",
        lambda sym, **_kw: {"symbol": sym, "expiries": ["04-Jul-2026"], "selectedExpiry": "04-Jul-2026", "frameCount": 0, "frames": []},
    )
    req = SimpleNamespace(query={"symbol": "banknifty", "limit": "50"})
    resp = asyncio.run(handle_chain_replay(req, default_symbol="NIFTY"))
    assert resp.status == 200
    body = json.loads(resp.text)
    assert body["symbol"] == "BANKNIFTY"

    async def _handler(_request):
        return None

    async def _middleware(request, handler):
        return await handler(request)

    routes = ServerRoutes(*([_handler] * 10), chain_replay=_handler)
    app = create_app(routes, ServerConfig("127.0.0.1", 8765, "NIFTY", _middleware, tmp_path))
    assert "/api/chain-replay" in {r.canonical for r in app.router.resources()}
