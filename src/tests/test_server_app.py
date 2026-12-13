from pathlib import Path

from server.http_app import ServerConfig, create_app
from server.routes import ServerRoutes


async def _handler(_request):
    return None


async def _middleware(request, handler):
    return await handler(request)


def test_create_app_registers_routes_without_runtime_launcher(tmp_path: Path):
    routes = ServerRoutes(
        *([_handler] * 10),
        commodity_quote=_handler,
        commodity_option_chain=_handler,
    )
    config = ServerConfig(
        host="127.0.0.1",
        port=8765,
        symbol="NIFTY",
        middleware=_middleware,
        frontend_dir=tmp_path,
    )

    app = create_app(routes, config)
    paths = {resource.canonical for resource in app.router.resources()}

    assert {
        "/health",
        "/metrics",
        "/ws",
        "/bridge",
        "/dashboard-relay",
        "/api/spot-history",
        "/api/history",
        "/api/backtest",
        "/api/lot-sizes",
        "/api/symbols",
        "/api/commodities/quote",
        "/api/commodities/option-chain",
        "",
    } <= paths


def test_shared_mobile_route_requires_token(monkeypatch, tmp_path):
    import pytest
    monkeypatch.setenv('MTERMINALS_MOBILE_WS_ENABLED', 'true')
    monkeypatch.delenv('MTERMINALS_MOBILE_TOKEN', raising=False)
    routes = ServerRoutes(*([_handler] * 10), mobile_websocket=_handler)
    config = ServerConfig('127.0.0.1', 5500, 'NIFTY', _middleware, tmp_path)
    with pytest.raises(RuntimeError, match='TOKEN'):
        create_app(routes, config)
    monkeypatch.setenv('MTERMINALS_MOBILE_TOKEN', 'test-only')
    app = create_app(routes, config)
    assert '/mobile-ws' in {r.canonical for r in app.router.resources()}
    monkeypatch.setenv('MTERMINALS_MOBILE_WS_ENABLED', 'false')
    app = create_app(routes, config)
    assert '/mobile-ws' not in {r.canonical for r in app.router.resources()}


def test_lan_access_is_limited_to_mobile_route():
    import asyncio
    from types import SimpleNamespace

    from server.http_app import local_dashboard_only

    async def handler(_request):
        return 'allowed'

    for remote in ['127.0.0.1', '::1', '::ffff:127.0.0.1']:
        assert asyncio.run(local_dashboard_only(SimpleNamespace(remote=remote, path='/ws'), handler)) == 'allowed'
    for path in ['/ws', '/bridge', '/api/history', '/health', '/']:
        response = asyncio.run(local_dashboard_only(SimpleNamespace(remote='192.168.1.10', path=path), handler))
        assert response.status == 403
    assert asyncio.run(local_dashboard_only(SimpleNamespace(remote='192.168.1.10', path='/mobile-ws'), handler)) == 'allowed'


def test_mutating_routes_require_an_allowed_origin():
    import asyncio
    from types import SimpleNamespace

    from server.http_app import same_origin_mutations

    middleware = same_origin_mutations({"http://127.0.0.1:5500"})

    async def handler(_request):
        return "allowed"

    def request(path, method, origin):
        headers = {} if origin is None else {"Origin": origin}
        return SimpleNamespace(path=path, method=method, headers=headers)

    for origin in (None, "null", "https://evil.example"):
        response = asyncio.run(
            middleware(request("/api/broker/orders/action", "POST", origin), handler)
        )
        assert response.status == 403

    assert asyncio.run(
        middleware(
            request("/api/paper/import-broker", "POST", "http://127.0.0.1:5500"),
            handler,
        )
    ) == "allowed"
    assert asyncio.run(
        middleware(request("/api/broker/orders/action", "GET", "https://evil.example"), handler)
    ) == "allowed"


def test_broker_order_action_requires_live_trading_and_inactive_kill_switch():
    import asyncio
    from server.routes import HttpRouteHandlers

    class _BadJsonRequest:
        async def json(self):
            raise ValueError("not json")

    def make_handlers(*, live_trading_enabled, kill_switch_active):
        return HttpRouteHandlers(
            history_api=object(),
            backtest_response=lambda *_args: None,
            default_symbol=lambda: "NIFTY",
            run_backtest=lambda *_args: None,
            health_response=lambda *_args: None,
            health_snapshot=lambda: {},
            record_health_transition=lambda *_args: None,
            metrics_response=lambda *_args: None,
            metrics=object(),
            symbols=lambda: {},
            live_trading_enabled=live_trading_enabled,
            kill_switch_active=kill_switch_active,
        )

    disabled = make_handlers(live_trading_enabled=False, kill_switch_active=lambda: False)
    assert asyncio.run(disabled.broker_order_action(_BadJsonRequest())).status == 403

    killed = make_handlers(live_trading_enabled=True, kill_switch_active=lambda: True)
    assert asyncio.run(killed.broker_order_action(_BadJsonRequest())).status == 403

    enabled = make_handlers(live_trading_enabled=True, kill_switch_active=lambda: False)
    assert asyncio.run(enabled.broker_order_action(_BadJsonRequest())).status == 400


def test_paper_import_broker_normalizes_expiry_and_sorts_chronologically(monkeypatch):
    import asyncio
    import json
    from execution.paper_trading import PaperTradingEngine
    from server import broker_services, runtime_state
    from server.routes import HttpRouteHandlers

    engine = PaperTradingEngine(db_path=":memory:")
    monkeypatch.setattr(runtime_state, "PAPER_ENGINE", engine, raising=False)
    # Intentionally supply fills out of chronological order with compact expiry:
    # 14:29:14 BUY 1 lot @ 106.10 -> 14:30:19 SELL 1 lot @ 109.60 (flat, realized +227.50)
    # -> 14:32:06 BUY 1 lot @ 109.05 (open avg 109.05, not blended with prior buys)
    monkeypatch.setattr(
        broker_services,
        "get_trade_book",
        lambda: [
            {
                "orderid": "ord-3",
                "filltime": "14:32:06",
                "transactiontype": "BUY",
                "fillprice": "109.05",
                "fillsize": "65",
                "marketlot": "65",
                "tradingsymbol": "NIFTY15DEC2626300CE",
                "instrumenttype": "OPTIDX",
                "optiontype": "CE",
                "expirydate": "15DEC2026",
                "strikeprice": "26300",
            },
            {
                "orderid": "ord-2",
                "filltime": "14:30:19",
                "transactiontype": "SELL",
                "fillprice": "109.60",
                "fillsize": "65",
                "marketlot": "65",
                "tradingsymbol": "NIFTY15DEC2626300CE",
                "instrumenttype": "OPTIDX",
                "optiontype": "CE",
                "expirydate": "15DEC2026",
                "strikeprice": "26300",
            },
            {
                "orderid": "ord-1",
                "filltime": "14:29:14",
                "transactiontype": "BUY",
                "fillprice": "106.10",
                "fillsize": "65",
                "marketlot": "65",
                "tradingsymbol": "NIFTY15DEC2626300CE",
                "instrumenttype": "OPTIDX",
                "optiontype": "CE",
                "expirydate": "15DEC2026",
                "strikeprice": "26300",
            },
        ],
    )

    class _ImportReq:
        can_read_body = True

        async def json(self):
            return {"reset": True}

    handlers = HttpRouteHandlers(
        history_api=object(),
        backtest_response=lambda *_args: None,
        default_symbol=lambda: "NIFTY",
        run_backtest=lambda *_args: None,
        health_response=lambda *_args: None,
        health_snapshot=lambda: {},
        record_health_transition=lambda *_args: None,
        metrics_response=lambda *_args: None,
        metrics=object(),
        symbols=lambda: {},
    )
    resp = asyncio.run(handlers.paper_import_broker(_ImportReq()))
    body = json.loads(resp.text)
    assert body["imported"] == 3

    summary = engine.get_portfolio_summary({"NIFTY|15-Dec-2026|26300|CE": 78.65})
    pos = summary["positions"][0]
    assert pos["expiry"] == "15-Dec-2026"
    assert pos["net_qty_lots"] == 1
    assert round(pos["avg_price"], 2) == 109.05
    assert round(summary["realized_pnl"], 2) == round((109.60 - 106.10) * 65, 2)
    assert round(summary["unrealized_pnl"], 2) == round((78.65 - 109.05) * 65, 2)


def test_broker_orders_excludes_unsubmitted_placeholder_rows(monkeypatch):
    import asyncio
    import json
    from server import broker_services
    from server.routes import HttpRouteHandlers

    monkeypatch.setattr(
        broker_services,
        "get_order_book",
        lambda: [
            {
                "orderid": "261210001441386",
                "tradingsymbol": "NATURALGAS23DEC26345CE",
                "exchange": "MCX",
                "producttype": "CARRYFORWARD",
                "transactiontype": "SELL",
                "quantity": "1250",
                "price": 19.95,
                "averageprice": 21.05,
                "ordertype": "MARKET",
                "orderstatus": "complete",
                "status": "complete",
                "updatetime": "10-Dec-2026 17:30:05",
            },
            {
                "orderid": "",
                "tradingsymbol": "NATURALGAS23DEC26345CE",
                "exchange": "MCX",
                "producttype": "CARRYFORWARD",
                "transactiontype": "SELL",
                "quantity": "1250",
                "price": 0.0,
                "averageprice": 0.0,
                "ordertype": "OCO_LIMIT",
                "orderstatus": "",
                "status": "",
                "updatetime": "10-Dec-2026 17:30:05",
            },
            {
                "orderid": "261210001518975",
                "tradingsymbol": "NATURALGAS23DEC26370CE",
                "exchange": "MCX",
                "producttype": "INTRADAY",
                "transactiontype": "SELL",
                "quantity": "1250",
                "price": 24.3,
                "averageprice": 0.0,
                "ordertype": "LIMIT",
                "orderstatus": "open",
                "status": "open",
                "text": "",
                "updatetime": "10-Dec-2026 22:01:48",
            },
            {
                "orderid": "261210001518999",
                "tradingsymbol": "NATURALGAS23DEC26380CE",
                "exchange": "MCX",
                "producttype": "INTRADAY",
                "transactiontype": "BUY",
                "quantity": "1250",
                "price": 18.0,
                "averageprice": 0.0,
                "ordertype": "LIMIT",
                "orderstatus": "rejected",
                "status": "rejected",
                "text": "Insufficient margin",
                "updatetime": "10-Dec-2026 22:02:00",
            },
        ],
    )

    handlers = HttpRouteHandlers(
        history_api=object(),
        backtest_response=lambda *_args: None,
        default_symbol=lambda: "NIFTY",
        run_backtest=lambda *_args: None,
        health_response=lambda *_args: None,
        health_snapshot=lambda: {},
        record_health_transition=lambda *_args: None,
        metrics_response=lambda *_args: None,
        metrics=object(),
        symbols=lambda: {},
    )
    resp = asyncio.run(handlers.broker_orders(object()))
    body = json.loads(resp.text)
    assert [o["order_id"] for o in body["orders"]] == [
        "261210001441386",
        "261210001518975",
        "261210001518999",
    ]
    assert body["orders"][2]["reason"] == "Insufficient margin"
