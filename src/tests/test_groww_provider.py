from types import SimpleNamespace
import pytest

from brokers import connection, market_data_registry, provider_registry
from brokers.groww import client, execution, market_data, websocket as groww_ws
from server.feeds import groww as groww_feed


def test_groww_registered_with_full_capabilities():
    spec = provider_registry.PROVIDERS["GROWW"]
    assert spec.label == "GROWW"
    assert spec.snapshot is True
    assert spec.websocket is True
    assert spec.execution is True
    assert "GROWW" in provider_registry.STREAMING_PROVIDER_KEYS
    assert "GROWW" in provider_registry.EXECUTION_PROVIDER_KEYS
    assert "GROWW" in connection._CHECKS
    assert connection.EXECUTION_ADAPTERS["GROWW"] == "brokers.groww.execution"


def test_groww_quote_and_429_cooldown(monkeypatch):
    calls = []

    class FakeResp:
        def __init__(self, status_code, payload, headers=None):
            self.status_code = status_code
            self._payload = payload
            self.headers = headers or {}

        def json(self):
            return self._payload

    monkeypatch.setattr(client._session, "_access_token", "groww-jwt")
    monkeypatch.setattr(client, "_rate_limit_wait", lambda: None)
    client._clear_cooldown()

    def ok_req(method, url, params=None, json=None, headers=None, timeout=None):
        calls.append((method, url, params, headers))
        return FakeResp(
            200,
            {
                "status": "SUCCESS",
                "payload": {
                    "last_price": 25410.5,
                    "day_change": 110.5,
                    "day_change_perc": 0.44,
                    "ohlc": {"open": 25350.0, "high": 25450.0, "low": 25300.0, "close": 25300.0},
                },
            },
        )

    monkeypatch.setattr(client.requests, "request", ok_req)
    quote = client.get_spot_quote("NIFTY")
    assert quote["ltp"] == 25410.5
    assert quote["close"] == 25300.0
    assert calls[0][3]["Authorization"] == "Bearer groww-jwt"
    assert calls[0][3]["X-API-VERSION"] == "1.0"

    calls.clear()
    monkeypatch.setattr(
        client.requests,
        "request",
        lambda *_a, **_k: (calls.append(1) or FakeResp(429, {"message": "Too many requests"})),
    )
    with pytest.raises(client.GrowwError, match="429"):
        client.get_spot_quote("NIFTY")
    with pytest.raises(client.GrowwError, match="cooldown"):
        client.get_spot_quote("NIFTY")
    assert len(calls) == 1
    client._clear_cooldown()


def test_groww_atm_chain_parses_strikes_and_greeks(monkeypatch):
    def fake_request(_method, url, params=None, json_body=None, **_kwargs):
        assert "/option-chain/exchange/NSE/underlying/NIFTY" in url
        assert params == {"expiry_date": "2026-12-24"}
        return {
            "status": "SUCCESS",
            "payload": {
                "underlying_ltp": 25410.0,
                "strikes": {
                    "25400": {
                        "ce": {
                            "trading_symbol": "NIFTY26D2425400CE",
                            "ltp": 110.0,
                            "open_interest": 50000,
                            "volume": 12000,
                            "greeks": {"delta": 0.52, "gamma": 0.001, "theta": -12.5, "vega": 8.4, "iv": 13.1},
                        },
                        "pe": {
                            "trading_symbol": "NIFTY26D2425400PE",
                            "ltp": 98.0,
                            "open_interest": 60000,
                            "volume": 15000,
                            "greeks": {"delta": -0.48, "gamma": 0.001, "theta": -12.0, "vega": 8.2, "iv": 13.4},
                        },
                    }
                },
            },
        }

    monkeypatch.setattr(client._session, "request", fake_request)
    chain = market_data.GrowwMarketData().get_atm_chain("NIFTY", "24DEC2026", strikes_around_atm=1)
    assert chain["atm_strike"] == 25400
    assert chain["spot"] == 25410.0
    assert len(chain["rows"]) == 2
    assert chain["rows"][0]["tradingsymbol"] == "NIFTY26D2425400CE"
    assert chain["rows"][0]["iv"] == 13.1


def test_groww_execution_normalizes_orders_positions_and_funds(monkeypatch):
    monkeypatch.setattr(execution, "settings", SimpleNamespace(groww_access_token="tok"))
    monkeypatch.setattr(execution, "_token_applied", False)

    def fake_request(method, url, params=None, json_body=None, **_kwargs):
        if "/order/create" in url:
            assert method == "POST"
            assert json_body["trading_symbol"] == "NIFTY26D2425400CE"
            assert json_body["quantity"] == 75
            assert json_body["segment"] == "FNO"
            return {"status": "SUCCESS", "payload": {"groww_order_id": "GRW123"}}
        if "/order/list" in url:
            return {"status": "SUCCESS", "payload": [{"groww_order_id": "GRW123", "trading_symbol": "NIFTY26D2425400CE", "order_status": "EXECUTED", "order_reference_id": "tag1"}]}
        if "/positions/user" in url:
            return {"status": "SUCCESS", "payload": {"positions": [{"trading_symbol": "NIFTY26D2425400CE", "quantity": 75, "realised_pnl": 100, "unrealised_pnl": 250}] if params["segment"] == "FNO" else []}}
        if "/margins/detail/user" in url:
            return {"status": "SUCCESS", "payload": {"clear_cash": 50000, "net_margin_used": 12000, "fno_margin_details": {"option_buy_balance_available": 38000, "span_margin_used": 8000, "exposure_margin_used": 4000}}}
        raise AssertionError(f"unexpected {url}")

    monkeypatch.setattr(client._session, "request", fake_request)
    assert execution.place_order("NIFTY26D2425400CE", "NIFTY26D2425400CE", "NFO", "BUY", 75, order_tag="tag1") == "GRW123"
    orders = execution.get_order_book()
    assert orders[0]["orderid"] == "GRW123"
    assert orders[0]["ordertag"] == "tag1"
    positions = execution.get_positions()
    assert positions[0]["netqty"] == 75
    assert positions[0]["pnl"] == 350.0
    funds = execution.get_funds()
    assert funds["available_cash"] == 50000.0
    assert funds["available_margin"] == 38000.0


def test_groww_feed_and_credentials(monkeypatch):
    monkeypatch.setattr(client, "list_expiries", lambda *_a, **_k: ["24DEC2026"])
    monkeypatch.setattr(
        client,
        "get_atm_chain",
        lambda *_a, **_k: {
            "rows": [
                {"strike": 25400, "type": "CE", "tradingsymbol": "NIFTY26D2425400CE"},
            ]
        },
    )
    meta, exp, spot_key = groww_feed.resolve_chain_tokens(
        "NIFTY",
        1,
        "24-Dec-2026",
        is_bse=lambda _s: False,
        parse_expiry=lambda e: e.replace("-", "").upper(),
        report=lambda _m: None,
    )
    assert exp == "24DEC2026"
    assert spot_key == "NSE:CASH:NIFTY"
    assert "NSE:FNO:NIFTY26D2425400CE" in meta

    tick = groww_ws.normalize_quote_tick("NSE:CASH:NIFTY", {"ltp": 25410.0, "oi": 100, "volume": 500, "close": 25300.0})
    assert tick["last_traded_price"] == 25410.0

    monkeypatch.setattr(
        market_data_registry,
        "_md_settings",
        SimpleNamespace(
            groww_access_token="tok",
            groww_api_key="",
            groww_api_secret="",
            groww_totp_secret="",
        ),
    )
    assert market_data_registry.provider_has_credentials("GROWW") is True
    monkeypatch.setattr(
        market_data_registry,
        "_md_settings",
        SimpleNamespace(
            groww_access_token="",
            groww_api_key="api-key",
            groww_api_secret="api-secret",
            groww_totp_secret="",
        ),
    )
    assert market_data_registry.provider_has_credentials("GROWW") is True
    monkeypatch.setattr(
        market_data_registry,
        "_md_settings",
        SimpleNamespace(
            groww_access_token="",
            groww_api_key="api-key",
            groww_api_secret="",
            groww_totp_secret="JBSWY3DPEHPK3PXP",
        ),
    )
    assert market_data_registry.provider_has_credentials("GROWW") is True
    monkeypatch.setattr(
        market_data_registry,
        "_md_settings",
        SimpleNamespace(
            groww_access_token="",
            groww_api_key="api-key-only",
            groww_api_secret="",
            groww_totp_secret="",
        ),
    )
    assert market_data_registry.provider_has_credentials("GROWW") is False


def test_groww_token_exchange_approval_and_totp(monkeypatch):
    import hashlib
    import sys
    from types import ModuleType

    posts = []

    class FakeResp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    def fake_post(url, json=None, headers=None, timeout=None):
        posts.append((url, json, headers))
        return FakeResp(200, {"token": f"exchanged-{json['key_type']}"})

    monkeypatch.setattr(client.requests, "post", fake_post)
    monkeypatch.setattr(client.time, "time", lambda: 1700000000.0)

    # 1. Approval flow (GROWW_API_KEY + GROWW_API_SECRET)
    sess = client.GrowwSession()
    sess.set_credentials(api_key="k1", api_secret="s1", totp_secret="", access_token="")
    tok = sess.access_token
    expected_checksum = hashlib.sha256(b"s11700000000").hexdigest()
    assert tok == "exchanged-approval"
    assert posts[0][0] == f"{client.API_BASE}/token/api/access"
    assert posts[0][2]["Authorization"] == "Bearer k1"
    assert posts[0][1] == {
        "key_type": "approval",
        "checksum": expected_checksum,
        "timestamp": "1700000000",
    }
    # Cached for the day — second access does not re-POST
    assert sess.access_token == "exchanged-approval"
    assert len(posts) == 1

    # 2. TOTP flow (GROWW_API_KEY + GROWW_TOTP_SECRET) + 401 refresh
    fake_pyotp = ModuleType("pyotp")

    class FakeTOTP:
        def __init__(self, secret):
            assert secret == "JBSWY3DPEHPK3PXP"

        def now(self):
            return "123456"

    fake_pyotp.TOTP = FakeTOTP
    monkeypatch.setitem(sys.modules, "pyotp", fake_pyotp)
    monkeypatch.setattr(client, "_rate_limit_wait", lambda: None)

    sess.set_credentials(api_key="k2", api_secret="", totp_secret="JBSWY3DPEHPK3PXP", access_token="stale")
    req_headers = []

    def fake_request(_method, _url, params=None, json=None, headers=None, timeout=None):
        req_headers.append(headers["Authorization"])
        if len(req_headers) == 1:
            return FakeResp(401, {"message": "expired"})
        return FakeResp(200, {"status": "SUCCESS", "payload": {"ok": True}})

    monkeypatch.setattr(client.requests, "request", fake_request)
    res = sess.request("GET", f"{client.API_BASE}/margins/detail/user")
    assert res["payload"]["ok"] is True
    assert req_headers == ["Bearer stale", "Bearer exchanged-totp"]
    assert posts[-1][1] == {"key_type": "totp", "totp": "123456"}


def test_groww_healthcheck_detects_403_free_plan_and_streaming_fallback(monkeypatch):
    import asyncio
    from application.market_switching import DataSourceSwitcher
    from brokers.connection import BrokerStatus, ConnectionStatus

    # 1. Margins succeeds, live quote 403 -> execution OK, market-data healthcheck False.
    monkeypatch.setattr(client._session, "request", lambda *_a, **_k: {"status": "SUCCESS", "payload": {"clear_cash": 100}})
    monkeypatch.setattr(
        client,
        "get_spot_quote",
        lambda _sym: (_ for _ in ()).throw(client.GrowwError("GET .../live-data/quote -> 403: Access forbidden")),
    )
    assert client.execution_healthcheck() == (True, None)
    ok, err = client.healthcheck()
    assert ok is False
    assert "403" in err and "paid plan" in err.lower()

    # 2. select_best_data_provider prefers healthy streaming broker (e.g. PAYTM) over snapshot/NSE_BSE.
    monkeypatch.setattr(market_data_registry, "_PROVIDER_HEALTH_CACHE", {})
    monkeypatch.setattr(market_data_registry, "provider_has_credentials", lambda k: k in {"GROWW", "PAYTM", "KITE"})
    def fake_check(k):
        if k == "PAYTM":
            return ConnectionStatus("PAYTM", True, None, BrokerStatus.AVAILABLE)
        if k == "KITE":
            return ConnectionStatus("KITE", True, None, BrokerStatus.AVAILABLE)
        return ConnectionStatus(k, False, "403 forbidden", BrokerStatus.AUTH_FAILED)
    monkeypatch.setattr(market_data_registry, "check_connection", fake_check)
    assert market_data_registry.select_best_data_provider(exclude="GROWW") == "PAYTM"

    # When no streaming broker is ready, falls back to snapshot (KITE).
    monkeypatch.setattr(market_data_registry, "_PROVIDER_HEALTH_CACHE", {})
    monkeypatch.setattr(
        market_data_registry,
        "check_connection",
        lambda k: ConnectionStatus(k, k == "KITE", None if k == "KITE" else "down", BrokerStatus.AVAILABLE if k == "KITE" else BrokerStatus.API_UNAVAILABLE),
    )
    assert market_data_registry.select_best_data_provider(exclude="GROWW") == "KITE"

    # When no broker is ready, falls back to NSE_BSE.
    monkeypatch.setattr(market_data_registry, "_PROVIDER_HEALTH_CACHE", {})
    monkeypatch.setattr(
        market_data_registry,
        "check_connection",
        lambda k: ConnectionStatus(k, False, "down", BrokerStatus.API_UNAVAILABLE),
    )
    assert market_data_registry.select_best_data_provider(exclude="GROWW") == "NSE_BSE"

    # 3. DataSourceSwitcher auto-selects fallback streaming broker when GROWW is unavailable.
    committed = []
    restarted = []

    class FakeGate:
        async def __aenter__(self):
            return self
        async def __aexit__(self, *_a):
            return False
        def exclusive_scope(self):
            return self

    switcher = DataSourceSwitcher(
        valid_sources=lambda: {"GROWW", "PAYTM", "UPSTOX", "NSE_BSE"},
        current_source=lambda: "UPSTOX",
        execution_gate=FakeGate(),
        activate_provider=lambda name: name == "PAYTM",
        stop_feed=lambda _old: None,
        commit_source=lambda name: committed.append(name),
        supports_websocket=lambda name: name in {"PAYTM", "UPSTOX"},
        restart_feed=lambda name, sym, exp: restarted.append((name, sym, exp)),
        current_symbol=lambda: "NIFTY",
        current_expiry=lambda: "22-Dec-2026",
        signal_refresh=lambda: None,
        select_fallback=lambda _excl: "PAYTM",
    )
    assert asyncio.run(switcher.switch("GROWW")) is True
    assert committed == ["PAYTM"]
    assert restarted == [("PAYTM", "NIFTY", "22-Dec-2026")]
