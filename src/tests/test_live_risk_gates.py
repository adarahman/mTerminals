"""Regression tests: daily loss limit and broker-error handling."""
import asyncio
from types import SimpleNamespace

import pytest

import risk.account_guard as account_guard
from server.background_loops import ReconciliationLoop
from server.order_intent import parse_order_intent


def _guard(tmp_path):
    return account_guard.LiveAccountRiskGuard(
        db_path=str(tmp_path / "guard.db"), kill_switch_path=str(tmp_path / "KILL")
    )


def test_loss_checks_do_not_count_as_drawdown_streak(tmp_path):
    guard = _guard(tmp_path)
    for pnl in (-10, -20, -30, -40, -50):
        guard.update_pnl(pnl, count_drawdown=False)
    assert not guard.is_tripped()[0]


def test_periodic_loop_trips_loss_limit_even_if_order_book_fails(tmp_path):
    guard = _guard(tmp_path)

    def no_order_book():
        raise RuntimeError("down")

    loop = ReconciliationLoop(
        get_order_book=no_order_book,
        get_positions=lambda: [{"pnl": "-999999"}],
        reconciler=None, lot_sizes={}, set_last_positions=lambda _: None,
        broadcast_alert=None, poll_seconds=1, report=lambda _: None,
        on_positions=lambda rows: guard.update_pnl(
            account_guard.pnl_from_positions(rows), count_drawdown=False
        ),
    )
    asyncio.run(loop.tick())
    assert guard.is_tripped()[0]


@pytest.mark.parametrize("function", ["get_positions", "get_order_book"])
def test_smartapi_error_response_is_not_an_empty_book(monkeypatch, function):
    from brokers.smartapi import client

    monkeypatch.setattr(
        client._session, "call",
        lambda *_a, **_k: {"status": False, "message": "rate limited", "data": None},
    )
    with pytest.raises(client.BrokerError):
        getattr(client, function)()


@pytest.mark.parametrize("function", ["get_positions", "get_order_book"])
def test_smartapi_successful_empty_book(monkeypatch, function):
    from brokers.smartapi import client

    monkeypatch.setattr(
        client._session, "call", lambda *_a, **_k: {"status": True, "data": None}
    )
    assert getattr(client, function)() == []


def test_new_order_is_blocked_by_a_loss_made_since_the_last_order(tmp_path):
    from server.order_gateway import LiveOrderGateway

    placed = []
    gateway = LiveOrderGateway(
        enabled=True, kill_switch_file=str(tmp_path / "KILL"),
        max_lots_per_order=5, max_orders_per_minute=10, lot_sizes={"NIFTY": 65},
        account_guard=_guard(tmp_path), position_reconciler=None,
        resolve_token=None, place_order=lambda *a, **k: placed.append(a) or "ORD1",
        get_positions=lambda: [{"pnl": "-999999", "netqty": "0"}],
        get_order_book=lambda: [],
        order_store=SimpleNamespace(get=lambda _i: None, record=lambda _i, o: o),
    )
    gateway._resolve_instrument = lambda _intent: (
        SimpleNamespace(trading_symbol="NIFTYTESTCE"), None
    )

    async def ignore(*_args, **_kwargs):
        pass

    intent = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Dec-2026",
        "strike": 25000, "side": "BUY", "order_type": "MARKET", "qty_lots": 1,
        "client_order_id": "riskgate0001",
    })
    result = asyncio.run(gateway.place_live_order(
        intent, {}, broadcast_portfolio=ignore, broadcast_alert=ignore
    ))
    assert result["status"] == "rejected" and "daily loss" in result["reason"]
    assert not placed


def test_auto_entry_is_blocked_when_same_contract_is_already_open(tmp_path):
    from server.order_gateway import LiveOrderGateway

    placed = []
    gateway = LiveOrderGateway(
        enabled=True, kill_switch_file=str(tmp_path / "KILL"),
        max_lots_per_order=5, max_orders_per_minute=10, lot_sizes={"NIFTY": 65},
        account_guard=_guard(tmp_path), position_reconciler=None,
        resolve_token=None, place_order=lambda *a, **k: placed.append(a) or "ORD1",
        get_positions=lambda: [{
            "tradingsymbol": "NIFTYTESTCE", "producttype": "INTRADAY",
            "netqty": "65", "pnl": "0",
        }],
        get_order_book=lambda: [],
        order_store=SimpleNamespace(get=lambda _i: None, record=lambda _i, o: o),
    )
    gateway._resolve_instrument = lambda _intent: (
        SimpleNamespace(trading_symbol="NIFTYTESTCE"), None
    )

    async def ignore(*_args, **_kwargs):
        pass

    intent = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Dec-2026",
        "strike": 25000, "side": "BUY", "order_type": "MARKET", "qty_lots": 1,
        "client_order_id": "autoentry0001", "auto_executor": True,
    })
    result = asyncio.run(gateway.place_live_order(
        intent, {}, broadcast_portfolio=ignore, broadcast_alert=ignore
    ))
    assert result["status"] == "rejected"
    assert "already has an open broker position" in result["reason"]
    assert not placed


def test_auto_rate_limit_does_not_consume_manual_order_capacity():
    from server.live_order_controls import LiveOrderControls

    controls = LiveOrderControls(place_order=lambda *_a, **_k: "ORD", order_store=None)
    assert controls.rate_limit_allows(2, auto=True, auto_maximum=1)
    assert not controls.rate_limit_allows(2, auto=True, auto_maximum=1)
    assert controls.rate_limit_allows(2)
    assert controls.rate_limit_allows(2)
    assert not controls.rate_limit_allows(2)


@pytest.mark.parametrize("side,lots,pending,switch,expected", [
    ("SELL", 1, 0, "account_guard", "placed"),     # closes a long
    ("BUY", 1, 0, "account_guard", "rejected"),    # adds to it
    ("SELL", 3, 0, "account_guard", "rejected"),   # would flip it
    ("SELL", 1, 130, "account_guard", "rejected"), # already being closed
    ("SELL", 1, 0, "position_reconciler", "rejected"),
    ("SELL", 1, 0, "manual", "rejected"),
])
def test_tripped_guard_allows_only_closing_orders(
    tmp_path, side, lots, pending, switch, expected
):
    from server.order_gateway import LiveOrderGateway

    guard = _guard(tmp_path)
    guard.update_pnl(-999999, count_drawdown=False)
    (tmp_path / "KILL").write_text(f"auto-tripped by {switch}: test\n")
    orders = [{
        "tradingsymbol": "NIFTYTESTCE", "transactiontype": "SELL",
        "orderstatus": "open", "unfilledshares": str(pending),
    }] if pending else []
    gateway = LiveOrderGateway(
        enabled=True, kill_switch_file=str(tmp_path / "KILL"),
        max_lots_per_order=5, max_orders_per_minute=10, lot_sizes={"NIFTY": 65},
        account_guard=guard, position_reconciler=None, resolve_token=None,
        place_order=lambda *a, **k: "ORD1",
        get_positions=lambda: [{
            "tradingsymbol": "NIFTYTESTCE", "producttype": "INTRADAY",
            "netqty": "130", "pnl": "-999999",
        }],
        get_order_book=lambda: orders,
        order_store=SimpleNamespace(get=lambda _i: None, record=lambda _i, o: o),
    )
    gateway._resolve_instrument = lambda _intent: (SimpleNamespace(
        trading_symbol="NIFTYTESTCE", token="1",
        exchange=SimpleNamespace(value="NFO"),
    ), None)

    async def ignore(*_args, **_kwargs):
        pass

    gateway._post_fill = ignore
    intent = parse_order_intent({
        "symbol": "NIFTY", "instrument_type": "CE", "expiry": "31-Dec-2026",
        "strike": 25000, "side": side, "order_type": "MARKET", "qty_lots": lots,
        "client_order_id": "closeorder01",
    })
    result = asyncio.run(gateway.place_live_order(
        intent, {}, broadcast_portfolio=ignore, broadcast_alert=ignore
    ))
    assert result["status"] == expected
