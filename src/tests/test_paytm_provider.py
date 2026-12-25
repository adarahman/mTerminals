import struct
import pytest

from brokers import connection, market_data_registry, provider_registry
from brokers.paytm import client, market_data, websocket as paytm_ws
from server.feeds import paytm as paytm_feed


def test_paytm_registered_with_full_capabilities():
    spec = provider_registry.PROVIDERS["PAYTM"]
    assert spec.label == "PAYTM MONEY"
    assert spec.snapshot is True
    assert spec.websocket is True
    assert spec.execution is True
    assert "PAYTM" in provider_registry.STREAMING_PROVIDER_KEYS
    assert "PAYTM" in provider_registry.EXECUTION_PROVIDER_KEYS
    assert "PAYTM" in connection._CHECKS
    assert connection.EXECUTION_ADAPTERS["PAYTM"] == "brokers.paytm.execution"


def test_paytm_execution_place_modify_and_cancel(monkeypatch):
    from types import SimpleNamespace
    from brokers.paytm import execution

    calls = []
    monkeypatch.setattr(
        execution,
        "settings",
        SimpleNamespace(paytm_api_key="pk", paytm_access_token="ptok"),
    )
    monkeypatch.setattr(execution, "_token_applied", False)

    def fake_request(method, url, json_body=None, **_kwargs):
        calls.append((method, url, json_body))
        if "/place/regular" in url:
            return {"data": [{"order_no": "PM123"}]}
        return {"status": "success"}

    monkeypatch.setattr(execution._session, "request", fake_request)
    order_id = execution.place_order(
        "NIFTY26D2225500CE",
        "12345",
        "NFO",
        "BUY",
        75,
        order_type="LIMIT",
        product_type="MARGIN",
        price=105.5,
    )
    assert order_id == "PM123"
    assert calls[0][2]["exchange"] == "NSE"
    assert calls[0][2]["segment"] == "D"
    assert calls[0][2]["txn_type"] == "B"
    assert calls[0][2]["product"] == "M"
    assert calls[0][2]["order_type"] == "LMT"
    assert calls[0][2]["price"] == 105.5

    execution.modify_order("PM123", quantity=150, price=106.0)
    assert "/modify/regular" in calls[1][1]
    execution.cancel_order("PM123")
    assert "/cancel/regular" in calls[2][1]


def test_paytm_trade_book_derives_fills_from_executed_orders(monkeypatch):
    from types import SimpleNamespace
    from brokers.paytm import execution

    monkeypatch.setattr(
        execution,
        "settings",
        SimpleNamespace(paytm_api_key="pk", paytm_access_token="ptok"),
    )
    monkeypatch.setattr(execution, "_token_applied", False)
    monkeypatch.setattr(
        execution._session,
        "request",
        lambda *_a, **_k: {
            "data": [
                {"order_no": "T1", "display_name": "NIFTY26D2225500CE", "exchange": "NSE", "product": "M", "txn_type": "B", "quantity": 75, "traded_qty": 75, "avg_traded_price": 102.5, "status": "TRADED", "order_date_time": "10:01:00"},
                {"order_no": "T2", "display_name": "NIFTY26D2225500PE", "exchange": "NSE", "product": "M", "txn_type": "S", "quantity": 75, "avg_traded_price": 0.0, "status": "PENDING", "order_date_time": "10:02:00"},
                {"order_no": "T3", "display_name": "NIFTY26D2225600CE", "exchange": "NSE", "product": "M", "txn_type": "B", "quantity": 75, "avg_traded_price": 0.0, "status": "REJECTED", "order_date_time": "10:03:00"},
            ]
        },
    )
    trades = execution.get_trade_book()
    assert len(trades) == 1
    assert trades[0]["orderid"] == "T1"
    assert trades[0]["fillsize"] == 75.0
    assert trades[0]["fillprice"] == 102.5


def test_paytm_client_quotes_and_429_cooldown(monkeypatch):
    calls = []

    class FakeResp:
        def __init__(self, status_code, payload, headers=None):
            self.status_code = status_code
            self._payload = payload
            self.headers = headers or {}

        def json(self):
            return self._payload

    monkeypatch.setattr(client._session, "_access_token", "jwt-test-token")
    monkeypatch.setattr(client, "_rate_limit_wait", lambda: None)
    client._clear_cooldown()

    def ok_request(method, url, params=None, headers=None, timeout=None):
        calls.append((method, url, params, headers))
        return FakeResp(
            200,
            {
                "status": "success",
                "data": [{
                    "found": True,
                    "security_id": "13",
                    "exchange": "NSE",
                    "scrip_type": "INDEX",
                    "last_price": 25450.5,
                    "open": 25400.0,
                    "high": 25500.0,
                    "low": 25350.0,
                    "close": 25300.0,
                }],
            },
        )

    monkeypatch.setattr(client.requests, "request", ok_request)
    quote = client.get_spot_quote("NIFTY")
    assert quote["ltp"] == 25450.5
    assert quote["close"] == 25300.0
    assert quote["net_change"] == 150.5
    assert calls[0][3]["x-jwt-token"] == "jwt-test-token"
    assert calls[0][2]["pref"] == "NSE:13:INDEX"

    # Now test 429 cooldown
    calls.clear()

    def rl_request(*_args, **_kwargs):
        calls.append(1)
        return FakeResp(429, {"message": "Too many requests"})

    monkeypatch.setattr(client.requests, "request", rl_request)
    with pytest.raises(client.PaytmError, match="429"):
        client.get_spot_quote("NIFTY")
    with pytest.raises(client.PaytmError, match="cooldown"):
        client.get_spot_quote("NIFTY")
    assert len(calls) == 1
    client._clear_cooldown()


def test_paytm_list_expiries_and_atm_chain(monkeypatch):
    def fake_request(_method, url, params=None, **_kwargs):
        if "option-chain/config" in url:
            return {"data": {"expiry_dates": ["31-12-2026", "24-12-2026"]}}
        opt_type = "CE" if params["type"] == "CALL" else "PE"
        return {
            "data": [
                {
                    "stk_price": "25400",
                    "option_type": opt_type,
                    "spot_price": "25450",
                    "security_id": f"{'1' if opt_type == 'CE' else '2'}001",
                    "exchange": "NSE",
                    "symbol": f"NIFTY 24DEC26 25400 {opt_type}",
                    "price": "120.5",
                    "oi": "50000",
                    "oi_net_chg": "5000",
                    "traded_vol": "10000",
                    "iv": "13.2",
                    "lot_size": "75",
                },
                {
                    "stk_price": "25500",
                    "option_type": opt_type,
                    "spot_price": "25450",
                    "security_id": f"{'1' if opt_type == 'CE' else '2'}002",
                    "exchange": "NSE",
                    "symbol": f"NIFTY 24DEC26 25500 {opt_type}",
                    "price": "80.0",
                    "oi": "60000",
                    "oi_net_chg": "-2000",
                    "traded_vol": "12000",
                    "iv": "12.9",
                    "lot_size": "75",
                },
            ]
        }

    monkeypatch.setattr(client._session, "request", fake_request)
    expiries = client.list_expiries("NIFTY")
    assert expiries == ["24DEC2026", "31DEC2026"]

    adapter = market_data.PaytmMarketData()
    chain = adapter.get_atm_chain("NIFTY", "24DEC2026", strikes_around_atm=1)
    assert chain["atm_strike"] == 25400
    assert chain["spot"] == 25450.0
    assert len(chain["rows"]) == 4
    assert chain["rows"][0]["token"] == "NSE:1001:OPTION"
    assert chain["rows"][0]["prev_oi"] == 45000.0


def test_paytm_websocket_decodes_binary_quote_packet():
    packet = struct.pack(
        "<BfIIBBIfII",
        paytm_ws.PACKET_QUOTE,
        25480.25,       # last_price
        1700000100,     # last_traded_time
        13,             # security_id
        1,              # tradable
        62,             # mode
        75,             # last_traded_quantity
        25465.5,        # average_traded_price
        125000,         # volume_traded
        5000,           # total_buy_quantity
    )
    ticks = paytm_ws.decode_binary_packet(packet, token_lookup={"13": "NSE:13:INDEX"})
    assert len(ticks) == 1
    assert ticks[0]["token"] == "NSE:13:INDEX"
    assert ticks[0]["last_traded_price"] == pytest.approx(25480.25)
    assert ticks[0]["average_traded_price"] == pytest.approx(25465.5)
    assert ticks[0]["volume_trade_for_the_day"] == 125000


def test_paytm_feed_resolves_chain_tokens(monkeypatch):
    monkeypatch.setattr(client, "list_expiries", lambda *_a, **_k: ["24DEC2026"])
    monkeypatch.setattr(
        client,
        "get_atm_chain",
        lambda *_a, **_k: {
            "rows": [
                {"strike": 25400, "type": "CE", "token": "NSE:1001:OPTION"},
                {"strike": 25400, "type": "PE", "token": "NSE:2001:OPTION"},
            ]
        },
    )
    meta, exp, spot_key = paytm_feed.resolve_chain_tokens(
        "NIFTY",
        1,
        "24-Dec-2026",
        is_bse=lambda _s: False,
        parse_expiry=lambda e: e.replace("-", "").upper(),
        report=lambda _m: None,
    )
    assert exp == "24DEC2026"
    assert spot_key == "NSE:13:INDEX"
    assert set(meta) == {"NSE:1001:OPTION", "NSE:2001:OPTION", "NSE:13:INDEX"}


def test_paytm_has_credentials_check(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(market_data_registry, "_md_settings", SimpleNamespace(paytm_access_token="jwt"))
    assert market_data_registry.provider_has_credentials("PAYTM") is True
    monkeypatch.setattr(market_data_registry, "_md_settings", SimpleNamespace(paytm_access_token=""))
    assert market_data_registry.provider_has_credentials("PAYTM") is False


def test_paytm_atm_chain_overrides_stale_spot_using_put_call_parity(monkeypatch):
    # Reproduces the live PNB anomaly where Paytm reported spot_price=119.74
    # while paired option LTPs imply ~142.68.
    strikes_data = [
        (115, 27.30, 0.01, 6, 56),
        (120, 22.70, 0.02, 19, 200),
        (125, 18.80, 0.02, 33, 186),
        (130, 12.69, 0.11, 81, 500),
        (140, 2.80, 0.67, 265, 378),
        (142, 1.60, 1.47, 167, 141),
        (145, 0.64, 3.42, 826, 407),
    ]

    def fake_request(_method, _url, params=None, **_kwargs):
        is_call = params["type"] == "CALL"
        rows = []
        for idx, (strike, ce_ltp, pe_ltp, ce_oi, pe_oi) in enumerate(strikes_data):
            rows.append({
                "stk_price": str(strike),
                "option_type": "CALL" if is_call else "PUT",
                "spot_price": "119.74",
                "security_id": str((1000 if is_call else 2000) + idx),
                "exchange": "NSE",
                "price": str(ce_ltp if is_call else pe_ltp),
                "oi": str(ce_oi if is_call else pe_oi),
                "traded_vol": "100",
                "lot_size": "8000",
            })
        return {"data": rows}

    monkeypatch.setattr(client._session, "request", fake_request)
    monkeypatch.setattr(client, "get_spot_quote", lambda _sym: None)

    chain = client.get_atm_chain("PNB", "29DEC2026", strikes_around_atm=1)
    assert chain["spot"] == pytest.approx(142.13, abs=0.6)
    assert chain["atm_strike"] == 142
    assert {r["strike"] for r in chain["rows"]} == {140, 142, 145}


def test_paytm_atm_chain_keeps_healthy_spot_and_prefers_matching_quote(monkeypatch):
    # Healthy reported spot within 5% of parity must stay untouched.
    healthy_rows = [
        (140, 3.40, 0.60),
        (142, 2.00, 1.30),
        (145, 0.80, 3.10),
    ]

    def make_request(reported_spot):
        def _req(_method, _url, params=None, **_kwargs):
            is_call = params["type"] == "CALL"
            return {
                "data": [
                    {
                        "stk_price": str(s),
                        "option_type": "CALL" if is_call else "PUT",
                        "spot_price": str(reported_spot),
                        "security_id": str((1000 if is_call else 2000) + i),
                        "exchange": "NSE",
                        "price": str(ce if is_call else pe),
                        "oi": "500",
                        "traded_vol": "100",
                    }
                    for i, (s, ce, pe) in enumerate(healthy_rows)
                ]
            }
        return _req

    monkeypatch.setattr(client._session, "request", make_request("142.49"))
    monkeypatch.setattr(client, "get_spot_quote", lambda _sym: (_ for _ in ()).throw(AssertionError("should not probe spot quote when healthy")))
    chain = client.get_atm_chain("PNB", "29DEC2026", strikes_around_atm=1)
    assert chain["spot"] == 142.49

    # When reported spot disagrees and live quote agrees with parity, prefer live quote.
    monkeypatch.setattr(client._session, "request", make_request("119.74"))
    monkeypatch.setattr(client, "get_spot_quote", lambda _sym: {"ltp": 142.49})
    chain2 = client.get_atm_chain("PNB", "29DEC2026", strikes_around_atm=1)
    assert chain2["spot"] == 142.49
    assert chain2["atm_strike"] == 142
