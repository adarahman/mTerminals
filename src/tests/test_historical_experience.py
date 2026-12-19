import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

from backtest.historical_experience import (
    _walk_forward_analytics,
    invalidate_historical_experience_cache,
    query_historical_experience,
)
from server.http_app import ServerConfig, create_app
from server.routes import HttpRouteHandlers, ServerRoutes


def test_walk_forward_uses_prior_days_and_day_clustered_baseline():
    bars = []
    for day in range(1, 12):
        common = dict(day=f"2026-11-{day:02}", min_idx=600, regime="Range",
                      dte_bucket="2+", tags=set(), is_spell_entry=True, direction=0)
        bars.append(SimpleNamespace(**common, action_type="WAIT", spot_signed_fwd={"15m": 10.0}))
        bars.append(SimpleNamespace(**common, action_type="BUY_CE", spot_signed_fwd={"15m": 0.0}))
    result = _walk_forward_analytics(bars, "WAIT", "Range", "2+", None, 0)
    h = result["horizons"]["15m"]
    assert h["days"] == 6
    assert h["spells"] == 6
    assert h["baselineMean"] == 5
    assert h["lift"] == 5
    assert h["liftInterval95"] == [5, 5]
    assert result["observationOnly"] is True


def test_walk_forward_does_not_select_a_tier_from_future_days():
    bars = [SimpleNamespace(day=f"2026-11-{day:02}", min_idx=600, regime="Range",
                            dte_bucket="2+", tags=set(), is_spell_entry=True, direction=0,
                            action_type="WAIT" if day == 6 else "BUY_CE",
                            spot_signed_fwd={"15m": 10.0}) for day in range(1, 7)]
    result = _walk_forward_analytics(bars, "WAIT", "Range", "2+", None, 0)
    assert result["horizons"] == {}


def _seed_databases(tmp_path: Path):
    snap_db = str(tmp_path / "decision_snapshot_log.db")
    mkt_db = str(tmp_path / "decision_market_history.db")

    with sqlite3.connect(snap_db) as conn:
        conn.execute(
            """
            CREATE TABLE decision_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT,
                dte INTEGER,
                spot REAL,
                atm REAL,
                strike_step INTEGER,
                lot_size INTEGER,
                india_vix REAL,
                bias TEXT,
                bias_strength TEXT,
                confidence INTEGER,
                conflict_flag INTEGER,
                action_type TEXT,
                suggested_strike INTEGER,
                execute_recommended INTEGER,
                strategy_caution TEXT,
                decision_json TEXT NOT NULL
            )
            """
        )

        # Day 1 (2026-12-10): Bearish Long Unwinding near PE wall -> spot bounces UP (bearish loses)
        # Day 2 (2026-12-11): Bearish Long Unwinding near PE wall -> spot bounces UP (bearish loses)
        # Plus an after-hours row (2026-12-11T19:00:00) that MUST be ignored.
        day1_rows = [
            ("2026-12-10T10:00:00+05:30", 25000.0, "SPREAD_BEAR", "BEARISH", 52, "Long Unwinding", ["wall:pe"], 100.0, 80.0),
            ("2026-12-10T10:15:00+05:30", 25025.0, "WAIT", "NEUTRAL", 25, "Indeterminate", [], 103.0, 80.0),
            ("2026-12-10T10:30:00+05:30", 25035.0, "SPREAD_BEAR", "BEARISH", 55, "Long Unwinding", ["wall:pe"], 105.0, 80.0),
            ("2026-12-10T10:45:00+05:30", 25050.0, "WAIT", "NEUTRAL", 22, "Indeterminate", [], 107.0, 80.0),
            ("2026-12-10T11:00:00+05:30", 25060.0, "WAIT", "NEUTRAL", 20, "Indeterminate", [], 108.0, 80.0),
            ("2026-12-10T15:20:00+05:30", 25100.0, "WAIT", "NEUTRAL", 20, "Indeterminate", [], 112.0, 80.0),
        ]
        day2_rows = [
            ("2026-12-11T10:00:00+05:30", 25100.0, "SPREAD_BEAR", "BEARISH", 54, "Long Unwinding", ["wall:pe"], 100.0, 80.0),
            ("2026-12-11T10:15:00+05:30", 25130.0, "WAIT", "NEUTRAL", 25, "Indeterminate", [], 104.0, 80.0),
            ("2026-12-11T11:00:00+05:30", 25160.0, "WAIT", "NEUTRAL", 25, "Indeterminate", [], 109.0, 80.0),
            ("2026-12-11T15:20:00+05:30", 25180.0, "WAIT", "NEUTRAL", 25, "Indeterminate", [], 111.0, 80.0),
            # After-hours trap row (must be filtered out)
            ("2026-12-11T19:00:00+05:30", 24000.0, "SPREAD_BEAR", "BEARISH", 90, "Long Unwinding", ["wall:pe"], 20.0, 10.0),
            # Weekend row (2026-12-12 is Saturday, must be filtered out)
            ("2026-12-12T10:00:00+05:30", 24000.0, "SPREAD_BEAR", "BEARISH", 90, "Long Unwinding", ["wall:pe"], 20.0, 10.0),
        ]
        # Day 3 (2026-12-14): Bullish Short Covering -> spot rallies UP (bullish wins)
        day3_rows = [
            ("2026-12-14T10:00:00+05:30", 25200.0, "SPREAD_BULL", "BULLISH", 64, "Short Covering", [], 90.0, 70.0),
            ("2026-12-14T10:15:00+05:30", 25235.0, "WAIT", "NEUTRAL", 30, "Indeterminate", [], 78.0, 65.0),
            ("2026-12-14T10:30:00+05:30", 25260.0, "SPREAD_BULL", "BULLISH", 66, "Short Covering", [], 70.0, 60.0),
            ("2026-12-14T10:45:00+05:30", 25290.0, "WAIT", "NEUTRAL", 30, "Indeterminate", [], 62.0, 56.0),
            ("2026-12-14T11:00:00+05:30", 25310.0, "SPREAD_BULL", "BULLISH", 68, "Short Covering", [], 55.0, 51.0),
            ("2026-12-14T11:15:00+05:30", 25335.0, "WAIT", "NEUTRAL", 30, "Indeterminate", [], 50.0, 48.0),
            ("2026-12-14T15:20:00+05:30", 25350.0, "WAIT", "NEUTRAL", 30, "Indeterminate", [], 48.0, 46.0),
        ]

        all_rows = day1_rows + day2_rows + day3_rows
        for ts, spot, act, bias, conf, reg, sig_ids, ce_sell, ce_buy in all_rows:
            if act == "SPREAD_BULL":
                legs = [
                    {"strike": 25150, "type": "PE", "action": "SELL", "ltp": ce_sell},
                    {"strike": 25100, "type": "PE", "action": "BUY", "ltp": ce_buy},
                ]
            else:
                legs = [
                    {"strike": 25100, "type": "CE", "action": "SELL", "ltp": ce_sell},
                    {"strike": 25150, "type": "CE", "action": "BUY", "ltp": ce_buy},
                ]
            dj = {
                "actionType": act,
                "bias": bias,
                "confidence": conf,
                "market": {"regime": reg, "regimeConfidence": 85},
                "activeSignals": [{"id": sid, "text": sid} for sid in sig_ids],
                "autoStrategy": {"legs": legs},
                "priceActionConfirmation": {"state": "confirms"},
                "volumePriceConfirmation": {"state": "confirms"},
            }
            conn.execute(
                """
                INSERT INTO decision_snapshots (
                    snapshot_time, symbol, expiry, dte, spot, atm, strike_step,
                    lot_size, india_vix, bias, bias_strength, confidence,
                    conflict_flag, action_type, suggested_strike,
                    execute_recommended, strategy_caution, decision_json
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    ts, "NIFTY", "22-Dec-2026", 4, spot, 25100.0, 50, 65, 14.5,
                    bias, "STRONG", conf, 0, act, 25100, 1, "", json.dumps(dj),
                ),
            )

    with sqlite3.connect(mkt_db) as conn:
        conn.execute(
            """
            CREATE TABLE market_decision_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT NOT NULL,
                spot REAL,
                decision_json TEXT NOT NULL,
                PRIMARY KEY (snapshot_time, symbol, expiry)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE option_price_snapshots (
                snapshot_time TEXT NOT NULL,
                symbol TEXT NOT NULL,
                expiry TEXT NOT NULL,
                strike INTEGER NOT NULL,
                spot REAL,
                ce_ltp REAL,
                pe_ltp REAL,
                PRIMARY KEY (snapshot_time, symbol, expiry, strike)
            )
            """
        )
        for ts, spot, act, *_rest, leg_sell, leg_buy in all_rows:
            if ts.endswith("19:00:00+05:30") or ts.startswith("2026-12-12"):
                continue
            conn.execute(
                "INSERT INTO market_decision_snapshots VALUES (?,?,?,?,?)",
                (ts, "NIFTY", "22-Dec-2026", spot, "{}"),
            )
            if ts.startswith("2026-12-14"):
                conn.execute(
                    "INSERT INTO option_price_snapshots VALUES (?,?,?,?,?,?,?)",
                    (ts, "NIFTY", "22-Dec-2026", 25150, spot, None, leg_sell),
                )
                conn.execute(
                    "INSERT INTO option_price_snapshots VALUES (?,?,?,?,?,?,?)",
                    (ts, "NIFTY", "22-Dec-2026", 25100, spot, None, leg_buy),
                )
            else:
                conn.execute(
                    "INSERT INTO option_price_snapshots VALUES (?,?,?,?,?,?,?)",
                    (ts, "NIFTY", "22-Dec-2026", 25100, spot, leg_sell, None),
                )
                conn.execute(
                    "INSERT INTO option_price_snapshots VALUES (?,?,?,?,?,?,?)",
                    (ts, "NIFTY", "22-Dec-2026", 25150, spot, leg_buy, None),
                )

    return snap_db, mkt_db


def test_historical_experience_filters_after_hours_and_matches_traps(tmp_path: Path):
    invalidate_historical_experience_cache()
    snap_db, mkt_db = _seed_databases(tmp_path)

    res = query_historical_experience(
        "NIFTY",
        action_type="SPREAD_BEAR",
        bias="BEARISH",
        regime="Long Unwinding",
        dte=4,
        confidence=52,
        traps=["wall:pe"],
        db_path=snap_db,
        market_db_path=mkt_db,
    )

    assert res["available"] is True
    assert res["historyWindow"]["tradingDays"] == 3  # weekend excluded
    assert res["match"]["tier"] == "action_regime_dte_trap"
    assert res["match"]["spells"] == 3
    assert res["match"]["bars"] == 3
    assert res["match"]["days"] == 2
    assert res["spotOutcomes"]["15m"]["winRatePct"] == 0.0
    assert res["spotOutcomes"]["15m"]["meanSignedPts"] < 0
    assert res["strategyOutcomes"]["15m"]["meanPts"] < 0
    assert res["verdict"]["tone"] == "caution"
    assert len(res["recentAnalogues"]) == 3
    assert res["recentAnalogues"][0]["date"] == "2026-12-11"


def test_wait_reports_raw_spot_change_and_actual_match_filters(tmp_path: Path):
    invalidate_historical_experience_cache()
    snap_db, mkt_db = _seed_databases(tmp_path)
    with sqlite3.connect(snap_db) as conn:
        conn.execute("UPDATE decision_snapshots SET bias = 'BEARISH' WHERE action_type = 'WAIT'")
    result = query_historical_experience(
        "NIFTY", action_type="WAIT", bias="BEARISH", regime="Indeterminate",
        dte=4, confidence=52, traps=["range-hang"], pa_state="confirms",
        db_path=snap_db, market_db_path=mkt_db,
    )
    assert result["match"]["spotOutcomeMode"] == "spot_change"
    assert result["match"]["priceActionContext"] == "confirms"
    assert "range-hang" not in result["match"]["label"]
    assert "PA:" not in result["match"]["label"]
    assert result["spotOutcomes"]["15m"]["meanSignedPts"] > 0
    assert "near flat" not in result["verdict"]["summary"]


def test_historical_experience_positive_bullish_and_fallback_tiers(tmp_path: Path):
    invalidate_historical_experience_cache()
    snap_db, mkt_db = _seed_databases(tmp_path)

    # Query SPREAD_BULL with DTE=0 (no DTE=0 SPREAD_BULL exists -> falls back to action_regime)
    res = query_historical_experience(
        "NIFTY",
        action_type="SPREAD_BULL",
        bias="BULLISH",
        regime="Short Covering",
        dte=0,
        confidence=64,
        db_path=snap_db,
        market_db_path=mkt_db,
    )

    assert res["available"] is True
    assert res["match"]["tier"] == "action_regime"
    assert res["spotOutcomes"]["15m"]["winRatePct"] == 100.0
    assert res["spotOutcomes"]["15m"]["meanSignedPts"] > 0
    assert res["strategyOutcomes"]["15m"]["winRatePct"] == 100.0
    assert res["strategyOutcomes"]["15m"]["meanPts"] > 0
    assert res["verdict"]["tone"] == "positive"


def test_historical_experience_route_registered_and_handler_returns_json(
    monkeypatch, tmp_path: Path
):
    invalidate_historical_experience_cache()
    snap_db, mkt_db = _seed_databases(tmp_path)

    import backtest.historical_experience as he_mod

    monkeypatch.setattr(he_mod, "DB_PATH", snap_db)
    monkeypatch.setattr(he_mod, "MARKET_HISTORY_DB_PATH", mkt_db)

    async def _noop(_request):
        return None

    async def _mw(request, handler):
        return await handler(request)

    routes = ServerRoutes(*([_noop] * 10), historical_experience=_noop)
    app = create_app(
        routes,
        ServerConfig("127.0.0.1", 8765, "NIFTY", _mw, tmp_path),
    )
    assert "/api/decision/historical-experience" in {
        r.canonical for r in app.router.resources()
    }

    handlers = HttpRouteHandlers(
        history_api=SimpleNamespace(),
        backtest_response=lambda *_a, **_k: None,
        default_symbol=lambda: "NIFTY",
        run_backtest=None,
        health_response=lambda *_a, **_k: None,
        health_snapshot=lambda: {},
        record_health_transition=lambda *_a, **_k: None,
        metrics_response=lambda *_a, **_k: None,
        metrics=None,
        symbols=lambda: {},
    )
    req = SimpleNamespace(
        query={
            "symbol": "NIFTY",
            "action_type": "SPREAD_BEAR",
            "bias": "BEARISH",
            "regime": "Long Unwinding",
            "dte": "4",
            "confidence": "52",
            "traps": "wall:pe",
        }
    )
    resp = asyncio.run(handlers.historical_experience(req))
    assert resp.status == 200
    body = json.loads(resp.text)
    assert body["available"] is True
    assert body["verdict"]["tone"] == "caution"
