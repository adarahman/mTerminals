"""Tests for order slicing, SL/SL-M, hedge-first baskets, 15m COI breakouts, and external broker risk sync."""
from __future__ import annotations

import asyncio
import importlib
import json
from types import SimpleNamespace

import pandas as pd
import pytest

import risk.account_guard as account_guard
from decision.decision_engine import DecisionEngine
from decision.short_horizon import detect_coi_breakout
from server.order_gateway import LiveOrderGateway, split_order_lots
from server.order_intent import (
    order_basket_legs_hedge_first,
    parse_basket_intent,
    parse_order_intent,
    validate_basket_intent,
    validate_order_intent,
)
from server.routes import HttpRouteHandlers
from server.websocket_messages import WebSocketMessageRouter


def _run(coro):
    return asyncio.run(coro)


class _FakeGuard:
    def __init__(self, tripped=False, allow=True, reason=None):
        self.tripped = tripped
        self.allow = allow
        self.reason = reason
        self.pnl_updates = []

    def is_tripped(self):
        return self.tripped, self.reason

    def check_new_order(self, qty_lots, current_open_lots):
        return self.allow, self.reason

    def update_pnl(self, pnl, **_kwargs):
        self.pnl_updates.append(pnl)


class _MemoryStore:
    def __init__(self):
        self.rows = {}

    def get(self, client_order_id):
        return self.rows.get(client_order_id)

    def record(self, client_order_id, broker_order_id):
        self.rows.setdefault(client_order_id, str(broker_order_id))
        return self.rows[client_order_id]


def test_sl_and_slm_order_intent_validation():
    sl_missing = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Jul-2026",
        "strike": 25000, "side": "SELL", "order_type": "SL", "qty_lots": 1,
        "limit_price": 120.0,
    })
    assert "trigger_price" in validate_order_intent(sl_missing)

    sl_valid = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Jul-2026",
        "strike": 25000, "side": "SELL", "order_type": "SL", "qty_lots": 1,
        "trigger_price": 122.0, "limit_price": 120.0,
    })
    assert validate_order_intent(sl_valid) is None

    slm_valid = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Jul-2026",
        "strike": 25000, "side": "SELL", "order_type": "SL-M", "qty_lots": 2,
        "trigger_price": 95.0, "slice_lots": 1,
    })
    assert validate_order_intent(slm_valid) is None

    bad_slice = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Jul-2026",
        "strike": 25000, "side": "BUY", "order_type": "MARKET", "qty_lots": 2,
        "slice_lots": 3,
    })
    assert "slice_lots" in validate_order_intent(bad_slice)


def test_split_order_lots_and_live_slicing_submits_child_orders(ws_server_live, monkeypatch, tmp_path):
    assert split_order_lots(5, 2) == [2, 2, 1]
    assert split_order_lots(2, 2) == [2]
    assert split_order_lots(3, None) == [3]

    m = ws_server_live
    m.PT_LOT_SIZES.get("NIFTY")
    monkeypatch.setattr(
        m, "_resolve_live_order_token",
        lambda symbol, inst, expiry, strike: ("NFO", f"NIFTY31JUL{int(strike)}{inst}", "12345"),
    )
    placed = []

    def _fake_place(*args, **kwargs):
        placed.append((args, kwargs))
        return f"ORD{len(placed)}"

    gateway = LiveOrderGateway(
        enabled=True,
        kill_switch_file=str(tmp_path / "LIVE_TRADING_KILL"),
        max_lots_per_order=5,
        max_orders_per_minute=10,
        max_slice_lots=2,
        lot_sizes=m.PT_LOT_SIZES,
        account_guard=_FakeGuard(),
        position_reconciler=m._POSITION_RECONCILER,
        resolve_token=m._resolve_live_order_token,
        place_order=_fake_place,
        get_positions=lambda: [],
        get_order_book=lambda: [],
        order_store=_MemoryStore(),
    )
    monkeypatch.setattr(m, "_LIVE_ORDERS", gateway)
    monkeypatch.setattr(m._ORDER_SUBMISSION, "_live_orders", gateway)

    result = _run(m._ORDER_SUBMISSION.handle({
        "symbol": "NIFTY",
        "instrument_type": "CE",
        "expiry": "31-Jul-2026",
        "strike": 25000,
        "side": "BUY",
        "order_type": "SL-M",
        "trigger_price": 110.0,
        "qty_lots": 5,
        "client_order_id": "slicebase000001",
        "live": True,
        "confirmed": True,
    }))

    assert result["status"] == "placed"
    assert result["order_ids"] == ["ORD1", "ORD2", "ORD3"]
    assert result["filled_lots"] == 5
    assert [call[0][4] for call in placed] == [
        2 * m.PT_LOT_SIZES["NIFTY"],
        2 * m.PT_LOT_SIZES["NIFTY"],
        1 * m.PT_LOT_SIZES["NIFTY"],
    ]
    assert all(call[1]["trigger_price"] == 110.0 for call in placed)


def test_hedge_first_live_basket_places_buy_before_sell_and_aborts_on_hedge_failure(
    ws_server_live, monkeypatch, tmp_path
):
    legs = [
        parse_order_intent({
            "symbol": "NIFTY", "instrument_type": "PE", "expiry": "31-Jul-2026",
            "strike": 25000, "side": "SELL", "order_type": "MARKET", "qty_lots": 1,
            "client_order_id": "legsell0000001",
        }),
        parse_order_intent({
            "symbol": "NIFTY", "instrument_type": "PE", "expiry": "31-Jul-2026",
            "strike": 24700, "side": "BUY", "order_type": "MARKET", "qty_lots": 1,
            "client_order_id": "legbuy00000002",
        }),
    ]
    ordered = order_basket_legs_hedge_first(legs)
    assert [leg.side for leg in ordered] == ["BUY", "SELL"]

    m = ws_server_live
    m.PT_LOT_SIZES.get("NIFTY")
    monkeypatch.setattr(
        m, "_resolve_live_order_token",
        lambda symbol, inst, expiry, strike: ("NFO", f"NIFTY31JUL{int(strike)}{inst}", str(int(strike))),
    )
    placed = []

    def _fake_place(tradingsymbol, token, exch, side, qty, **kwargs):
        placed.append((tradingsymbol, side, qty))
        return f"ORD{len(placed)}"

    gateway = LiveOrderGateway(
        enabled=True,
        kill_switch_file=str(tmp_path / "LIVE_TRADING_KILL"),
        max_lots_per_order=5,
        max_orders_per_minute=10,
        lot_sizes=m.PT_LOT_SIZES,
        account_guard=_FakeGuard(),
        position_reconciler=m._POSITION_RECONCILER,
        resolve_token=m._resolve_live_order_token,
        place_order=_fake_place,
        get_positions=lambda: [],
        get_order_book=lambda: [],
        order_store=_MemoryStore(),
    )
    monkeypatch.setattr(m, "_LIVE_ORDERS", gateway)
    monkeypatch.setattr(m._ORDER_SUBMISSION, "_live_orders", gateway)

    basket_payload = {
        "client_basket_id": "bskt123456",
        "hedge_first": True,
        "live": True,
        "confirmed": True,
        "legs": [
            {
                "symbol": "NIFTY", "instrument_type": "PE", "expiry": "31-Jul-2026",
                "strike": 25000, "side": "SELL", "order_type": "MARKET", "qty_lots": 1,
                "client_order_id": "bsktsell000001",
            },
            {
                "symbol": "NIFTY", "instrument_type": "PE", "expiry": "31-Jul-2026",
                "strike": 24700, "side": "BUY", "order_type": "MARKET", "qty_lots": 1,
                "client_order_id": "bsktbuy0000002",
            },
        ],
    }
    assert validate_basket_intent(parse_basket_intent(basket_payload)) is None

    res = _run(m._ORDER_SUBMISSION.handle_basket(basket_payload))
    assert res["status"] == "placed"
    assert [p[1] for p in placed] == ["BUY", "SELL"]

    # Now make the BUY hedge fail and confirm the SELL short leg is NEVER sent.
    placed.clear()

    def _fail_hedge(*_args, **_kwargs):
        raise RuntimeError("insufficient funds for hedge")

    monkeypatch.setattr(gateway, "_place_order", _fail_hedge)
    aborted_res = _run(m._ORDER_SUBMISSION.handle_basket({
        **basket_payload,
        "legs": [
            {**basket_payload["legs"][0], "client_order_id": "abortsell00001"},
            {**basket_payload["legs"][1], "client_order_id": "abortbuy000002"},
        ],
    }))
    assert aborted_res["status"] == "failed"
    assert aborted_res["aborted"] is True
    assert len(aborted_res["legs"]) == 1
    assert aborted_res["legs"][0]["side"] == "BUY"
    assert placed == []


def test_websocket_router_dispatches_place_basket():
    calls = []

    async def place_basket(payload):
        calls.append(("basket", payload))
        return {"status": "placed", "client_basket_id": "b1"}

    async def broadcast_control(msg):
        calls.append(("control", msg))

    router = WebSocketMessageRouter(
        place_order=lambda p: asyncio.sleep(0),
        place_basket=place_basket,
        cancel_order=lambda _id: True,
        modify_order=lambda _id, _q, _p, _pr: True,
        broadcast_portfolio=lambda _p: asyncio.sleep(0),
        build_current_prices=lambda _p: {},
        last_payload=lambda: None,
        start_funds_polling=lambda: None,
        stop_funds_polling=lambda: None,
        control_feed=lambda e: {"enabled": e},
        broadcast_control=broadcast_control,
    )
    _run(router.dispatch({"type": "place_basket", "payload": {"legs": []}}))
    assert calls == [
        ("basket", {"legs": []}),
        ("control", {"type": "basket_result", "payload": {"status": "placed", "client_basket_id": "b1"}}),
    ]


def test_detect_coi_breakout_and_decision_engine_integration():
    vel_df = pd.DataFrame([
        {"window": 15, "strike": 24950, "ceDOI": -25000.0, "peDOI": 80000.0},
        {"window": 15, "strike": 25000, "ceDOI": -90000.0, "peDOI": 120000.0},
        {"window": 15, "strike": 25050, "ceDOI": -40000.0, "peDOI": 30000.0},
    ])
    bullish = detect_coi_breakout(
        vel_df=vel_df, spot=25010, strike_step=50,
        fut_ltp=25060, fut_vwap=25015, near_term_move_pct=0.18,
    )
    assert bullish["available"] is True
    assert bullish["state"] == "BULLISH_COI_BREAKOUT"
    assert bullish["direction"] == "UP"
    assert bullish["vwapSide"] == "ABOVE"
    assert bullish["vwapConfirmed"] is True

    # Conflicting VWAP suppresses breakout trigger
    suppressed = detect_coi_breakout(
        vel_df=vel_df, spot=25010, strike_step=50,
        fut_ltp=24990, fut_vwap=25015, near_term_move_pct=0.18,
    )
    assert suppressed["state"] == "NEUTRAL"
    assert suppressed["vwapConfirmed"] is False

    er = SimpleNamespace(
        spot=25010, atm=25000, strike_step=50, lot_size=65, dte=2,
        expiry="2026-12-15", total_pcr=1.25, oi_chg_pcr=1.15,
        max_pain=25000, max_pain_dist=10, ce_wall=25200, pe_wall=24800,
        india_vix=14.0, base_iv=13.5, iv_rank=40, basis=50,
        bias="Bullish", fut_signal="Long Buildup", ce_premium=140,
        pe_premium=125, atm_theta=-9, vel_df=vel_df, vol_oi_ratios={},
        smart_money_top=None, trade_grade="A", trap_warn="None",
        wing_premiums=None, fut_oi=12000, fut_ltp=25060, fut_vwap=25015,
        spot_chg_pct=0.35,
    )
    result = DecisionEngine().evaluate(er, {}).to_dict()
    assert result["shortHorizon"]["coiBreakout"]["state"] == "BULLISH_COI_BREAKOUT"
    assert any(s.get("id") == "confirmation:coi-breakout-15m" for s in result["activeSignals"])


def test_external_broker_sync_combines_pnl_and_open_lots(tmp_path, monkeypatch):
    monkeypatch.setenv("LIVE_MAX_DAILY_LOSS_RUPEES", "5000")
    monkeypatch.setenv("LIVE_MAX_OPEN_LOTS", "3")
    monkeypatch.setenv("LIVE_MAX_CONSECUTIVE_DRAWDOWNS", "2")
    importlib.reload(account_guard)

    guard = account_guard.LiveAccountRiskGuard(
        str(tmp_path / "LIVE_TRADING_KILL"),
        db_path=str(tmp_path / "guard.db"),
    )
    # Primary account flat, sync 2 open lots and -3000 PnL from Groww
    status = guard.update_external_broker("groww", pnl=-3000.0, open_lots=2)
    assert status["external_pnl"] == -3000.0
    assert status["external_open_lots"] == 2
    assert status["tripped"] is False

    # 2 more lots on primary would be 2 + 2 = 4 > 3 -> rejected
    allowed, reason = guard.check_new_order(qty_lots=2, current_open_lots=0)
    assert allowed is False
    assert "max open exposure" in reason

    # Primary loses -2200 -> combined -5200 <= -5000 -> trips kill switch
    guard.update_pnl(-2200.0)
    tripped, trip_reason = guard.is_tripped()
    assert tripped is True
    assert "-5200.00" in trip_reason

    # HTTP handler validation for /api/broker/external-sync
    handlers = HttpRouteHandlers(
        history_api=SimpleNamespace(),
        backtest_response=lambda *_a, **_k: None,
        default_symbol=lambda: "NIFTY",
        run_backtest=None,
        health_response=lambda *_a, **_k: None,
        health_snapshot=None,
        record_health_transition=None,
        metrics_response=lambda *_a, **_k: None,
        metrics=None,
        symbols=lambda: {},
        account_guard=lambda: guard,
    )

    class _Req:
        def __init__(self, method, body=None):
            self.method = method
            self._body = body

        async def json(self):
            return self._body

    get_resp = _run(handlers.broker_external_sync(_Req("GET")))
    assert get_resp.status == 200
    assert json.loads(get_resp.text)["external_open_lots"] == 2

    bad_resp = _run(handlers.broker_external_sync(_Req("POST", {"broker": "GROWW", "pnl": "NaN", "open_lots": 1})))
    assert bad_resp.status == 400
