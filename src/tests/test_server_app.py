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


def test_broker_account_and_orders_support_readonly_broker_selection(monkeypatch):
    import asyncio
    import json
    from types import SimpleNamespace
    from server.routes import HttpRouteHandlers
    from server import broker_services
    from brokers import connection, market_data_registry
    from infrastructure import config

    monkeypatch.setattr(
        config,
        "settings",
        SimpleNamespace(execution_broker="SMARTAPI", paytm_api_key="pk", paytm_access_token="ptok"),
    )
    monkeypatch.setattr(broker_services, "BROKER_SERVICES_ENABLED", True)
    monkeypatch.setattr(broker_services, "BROKER_ORDER_MANAGEMENT_ENABLED", True)
    monkeypatch.setattr(market_data_registry, "provider_has_credentials", lambda k: k in {"SMARTAPI", "GROWW"})

    fake_groww = SimpleNamespace(
        get_funds=lambda: {"available_cash": 42000.0, "available_margin": 42000.0},
        get_order_book=lambda: [{"orderid": "G1", "orderstatus": "COMPLETE", "tradingsymbol": "NIFTY22DEC2625500CE", "quantity": 75}],
        get_positions=lambda: [],
    )
    monkeypatch.setattr(connection, "get_execution_adapter", lambda key: fake_groww if key == "GROWW" else None)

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

    # Read-only GROWW account exploration
    resp = asyncio.run(handlers.broker_account(SimpleNamespace(query={"broker": "GROWW"})))
    assert resp.status == 200
    body = json.loads(resp.text)
    assert body["broker"] == "GROWW"
    assert body["is_primary"] is False
    assert body["primary_broker"] == "SMARTAPI"
    assert body["funds"]["available_cash"] == 42000.0
    assert any(b["id"] == "GROWW" and b["configured"] for b in body["available_brokers"])

    # Read-only GROWW orders must never expose cancel/modify (can_manage=False)
    oresp = asyncio.run(handlers.broker_orders(SimpleNamespace(query={"broker": "GROWW"})))
    assert oresp.status == 200
    obody = json.loads(oresp.text)
    assert obody["broker"] == "GROWW"
    assert obody["is_primary"] is False
    assert obody["can_manage"] is False
    assert obody["orders"][0]["order_id"] == "G1"

    # Unknown broker rejected with 400
    bad = asyncio.run(handlers.broker_account(SimpleNamespace(query={"broker": "BOGUS"})))
    assert bad.status == 400


def test_kotak_and_paytm_readonly_account_adapters(monkeypatch):
    import asyncio
    import json
    from types import SimpleNamespace
    from brokers.kotak import account as kotak_acct
    from brokers.paytm import account as paytm_acct
    from brokers import market_data_registry
    from infrastructure import config
    from server import broker_services
    from server.routes import HttpRouteHandlers

    # Kotak Neo normalization
    fake_neo = SimpleNamespace(
        limits=lambda: {"data": {"Net": "25000.5", "MarginUsed": "5000", "CollateralValue": "10000"}},
        positions=lambda: {"data": [{"trdSym": "NIFTY26D2225500CE", "exSeg": "nse_fo", "prod": "NRML", "flBuyQty": "75", "flSellQty": "0", "buyAmt": "7500", "ltp": "110", "urmtom": "750", "rpnl": "0"}]},
        order_report=lambda: {"data": [{"nOrdNo": "K1", "trdSym": "NIFTY26D2225500CE", "exSeg": "nse_fo", "prod": "NRML", "trnsTp": "B", "qty": "75", "prc": "100", "avgPrc": "100", "prcTp": "L", "ordSt": "complete"}]},
        trade_report=lambda: {"data": [{"nOrdNo": "K1", "trdSym": "NIFTY26D2225500CE", "exSeg": "nse_fo", "prod": "NRML", "trnsTp": "B", "fldQty": "75", "avgPrc": "100", "exTm": "10:00:01"}]},
    )
    monkeypatch.setattr(kotak_acct, "_client", lambda: fake_neo)
    assert kotak_acct.get_funds()["available_cash"] == 25000.5
    assert kotak_acct.get_positions()[0]["netqty"] == 75
    assert kotak_acct.get_positions()[0]["buyavgprice"] == 100.0
    assert kotak_acct.get_order_book()[0]["orderid"] == "K1"
    assert kotak_acct.get_trade_book()[0]["fillsize"] == 75.0

    # Paytm Money normalization
    def fake_paytm_req(_method, url, params=None, **_k):
        if "/funds/summary" in url:
            return {"data": {"funds_summary": {"trade_balance": 18000.0, "utilized_amount": 2000.0}}}
        if "/position" in url:
            return {"data": [{"display_name": "NIFTY26D2225500PE", "exchange": "NSE", "product": "M", "net_qty": -75, "sell_avg": 90.0, "last_traded_price": 80.0, "unrealised_profit": 750.0}]}
        if "/user/orders" in url:
            return {"data": [{"order_no": "P1", "display_name": "NIFTY26D2225500PE", "exchange": "NSE", "product": "M", "txn_type": "S", "quantity": 75, "avg_traded_price": 90.0, "status": "Executed"}]}
        raise AssertionError(url)

    monkeypatch.setattr(paytm_acct._session, "request", fake_paytm_req)
    assert paytm_acct.get_funds()["available_cash"] == 18000.0
    assert paytm_acct.get_positions()[0]["netqty"] == -75
    assert paytm_acct.get_order_book()[0]["orderid"] == "P1"

    # Both appear as readonly=True in /api/broker/account and resolve via ?broker=
    monkeypatch.setattr(
        config,
        "settings",
        SimpleNamespace(execution_broker="SMARTAPI", paytm_api_key="pk", paytm_access_token="ptok"),
    )
    monkeypatch.setattr(broker_services, "BROKER_SERVICES_ENABLED", True)
    monkeypatch.setattr(market_data_registry, "provider_has_credentials", lambda k: k in {"KOTAK", "PAYTM"})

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
    kresp = asyncio.run(handlers.broker_account(SimpleNamespace(query={"broker": "KOTAK"})))
    assert kresp.status == 200
    kbody = json.loads(kresp.text)
    assert kbody["broker"] == "KOTAK"
    assert kbody["is_primary"] is False
    assert kbody["funds"]["available_cash"] == 25000.5
    ids = {b["id"]: b for b in kbody["available_brokers"]}
    assert ids["KOTAK"]["readonly"] is True
    assert ids["PAYTM"]["readonly"] is False

    from brokers.paytm import account as paytm_acct, execution as paytm_exec
    monkeypatch.setattr(
        paytm_exec,
        "settings",
        SimpleNamespace(paytm_api_key="pk", paytm_access_token="ptok"),
    )
    monkeypatch.setattr(paytm_exec, "_token_applied", False)
    presp = asyncio.run(handlers.broker_account(SimpleNamespace(query={"broker": "PAYTM"})))
    assert presp.status == 200
    assert json.loads(presp.text)["funds"]["available_cash"] == 18000.0


def test_account_profile_normalizes_and_caches(monkeypatch):
    from brokers import account_profile
    from brokers.groww import client as groww_client
    from brokers.upstox import client as upstox_client

    monkeypatch.setattr(account_profile, "_CACHE", {})
    calls = []

    def fake_groww_req(_method, url, **_k):
        calls.append(url)
        return {
            "status": "SUCCESS",
            "payload": {
                "ucc": "924189",
                "nse_enabled": True,
                "bse_enabled": False,
                "ddpi_enabled": True,
                "active_segments": ["CASH", "FNO"],
            },
        }

    monkeypatch.setattr(groww_client._session, "request", fake_groww_req)
    p1 = account_profile.get_account_profile("GROWW")
    p2 = account_profile.get_account_profile("GROWW")
    assert p1 == p2
    assert len(calls) == 1
    assert p1["client_id"] == "924189"
    assert p1["exchanges"] == ["NSE"]
    assert p1["segments"] == ["CASH", "FNO"]
    assert p1["ddpi"] is True

    monkeypatch.setattr(
        upstox_client._session,
        "request",
        lambda *_a, **_k: {
            "data": {
                "user_id": "UX123",
                "user_name": "Test User",
                "email": "t@example.com",
                "exchanges": ["NSE", "NFO"],
                "products": ["I", "D"],
            }
        },
    )
    up = account_profile.get_account_profile("UPSTOX")
    assert up["client_id"] == "UX123"
    assert up["name"] == "Test User"
    assert up["email"] == "t@example.com"
    assert up["exchanges"] == ["NSE", "NFO"]


def test_broker_holdings_normalizes_and_serves_per_broker(monkeypatch):
    import asyncio
    import json
    from types import SimpleNamespace
    from brokers import holdings
    from infrastructure import config
    from server import broker_services
    from server.routes import HttpRouteHandlers

    monkeypatch.setitem(
        holdings._FETCHERS,
        "GROWW",
        lambda: [
            holdings._row(
                symbol="INFY",
                exchange="NSE",
                isin="INE009A01021",
                qty=10,
                t1_qty=2,
                avg_price=1500.0,
                ltp=1600.0,
                close=1580.0,
                pledged_qty=5,
            )
        ],
    )
    monkeypatch.setattr(config, "settings", SimpleNamespace(execution_broker="PAYTM"))
    monkeypatch.setattr(broker_services, "BROKER_SERVICES_ENABLED", True)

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
    resp = asyncio.run(handlers.broker_holdings(SimpleNamespace(query={"broker": "GROWW"})))
    assert resp.status == 200
    body = json.loads(resp.text)
    assert body["broker"] == "GROWW"
    assert body["is_primary"] is False
    assert body["count"] == 1
    assert body["holdings"][0]["qty"] == 12.0
    assert body["invested_total"] == 18000.0
    assert body["current_total"] == 19200.0
    assert body["pnl_total"] == 1200.0
    assert body["day_pnl_total"] == 240.0
    assert body["pnl_pct"] == 6.67

    # Breeze falls back to get_portfolio_holdings when get_demat_holdings is empty
    from brokers.breeze import client as breeze_client

    class FakeBreezeApi:
        def get_demat_holdings(self):
            return {"Success": [], "Status": 200, "Error": None}

        def get_portfolio_holdings(self, exch, *_a):
            if exch in ("NSE", "BSE"):
                return {
                    "Success": [
                        {
                            "stock_code": "TCS",
                            "stock_ISIN": "INE467B01029",
                            "available_quantity": 5,
                            "average_price": 3500.0,
                            "current_market_price": 3800.0,
                        }
                    ]
                }
            return {"Success": []}

    monkeypatch.setattr(breeze_client._session, "ensure_session", lambda: None)
    monkeypatch.setattr(breeze_client._session, "_api", FakeBreezeApi())
    bdata = holdings.get_holdings("BREEZE")
    assert bdata["count"] == 1
    assert bdata["holdings"][0]["symbol"] == "TCS"
    assert bdata["holdings"][0]["qty"] == 5.0
    assert bdata["pnl_total"] == 1500.0

    # Kite and SmartAPI use ensure_session() (regression guard)
    from brokers import account_profile
    from brokers.kite import client as kite_client
    from brokers.smartapi import client as smartapi_client

    monkeypatch.setattr(account_profile, "_CACHE", {})
    monkeypatch.setattr(
        kite_client._session,
        "ensure_session",
        lambda: SimpleNamespace(
            holdings=lambda: [{"tradingsymbol": "RELIANCE", "exchange": "NSE", "isin": "INE002A01018", "quantity": 2, "t1_quantity": 0, "average_price": 2500.0, "last_price": 2600.0, "close_price": 2580.0, "pnl": 200.0}],
            profile=lambda: {"user_id": "ZR123", "user_name": "Kite User", "email": "k@example.com", "exchanges": ["NSE"]},
        ),
    )
    kdata = holdings.get_holdings("KITE")
    assert kdata["count"] == 1 and kdata["holdings"][0]["symbol"] == "RELIANCE"

    # Kotak Neo falls back to cached CM scrip master pISIN when holdings omit isin.
    from brokers.kotak import client as kotak_client
    from brokers.kotak._md import scrip_master as kotak_sm
    import tempfile, os

    with tempfile.TemporaryDirectory() as tmpdir:
        csv_path = os.path.join(tmpdir, "nse_cm.csv")
        with open(csv_path, "w", encoding="utf-8") as fh:
            fh.write("pSymbol,pSymbolName,pTrdSymbol,pISIN\n")
            fh.write("12018,SUZLON,SUZLON-EQ,INE040H01021\n")
            fh.write("10666,PNB,PNB-EQ,INE160A01022\n")
        monkeypatch.setattr(kotak_sm, "_FO_CACHE_DIR", tmpdir)
        monkeypatch.setattr(holdings, "_KOTAK_ISIN_CACHE", {"sig": None, "by_token": {}, "by_symbol": {}})
        monkeypatch.setattr(
            kotak_client._session,
            "_client",
            SimpleNamespace(holdings=lambda: {
                "data": [
                    {"displaySymbol": "SUZLON", "exchangeSegment": "nse_cm", "quantity": 100, "averagePrice": 50.0, "closingPrice": 60.0},
                    {"displaySymbol": "PNB-EQ", "exchangeSegment": "nse_cm", "exchangeIdentifier": "10666", "quantity": 10, "averagePrice": 100.0, "closingPrice": 142.0},
                ]
            }),
        )
        kn_data = holdings.get_holdings("KOTAK")
        assert kn_data["holdings"][0]["isin"] == "INE040H01021"
        assert kn_data["holdings"][1]["isin"] == "INE160A01022"
    assert account_profile.get_account_profile("KITE")["client_id"] == "ZR123"

    monkeypatch.setattr(
        smartapi_client._session,
        "ensure_session",
        lambda: SimpleNamespace(
            allholding=lambda: {"data": {"holdings": [{"tradingsymbol": "SBIN-EQ", "exchange": "NSE", "isin": "INE062A01020", "quantity": 4, "averageprice": 700.0, "ltp": 750.0, "close": 740.0}]}},
            getProfile=lambda _r: {"data": {"clientcode": "SA123", "name": "Angel User"}},
        ),
    )
    monkeypatch.setattr(smartapi_client._session, "_refresh_token", "ref-tok")
    sdata = holdings.get_holdings("SMARTAPI")
    assert sdata["count"] == 1 and sdata["holdings"][0]["symbol"] == "SBIN-EQ"
    assert account_profile.get_account_profile("SMARTAPI")["client_id"] == "SA123"
