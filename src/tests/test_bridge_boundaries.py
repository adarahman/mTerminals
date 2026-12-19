from unittest.mock import Mock

import pandas as pd

from server.bridge import DashboardBridge


def _bridge(broker_fetcher, public_fetcher=None):
    public_fetcher = public_fetcher or Mock()
    return DashboardBridge(
        state=lambda: {
            "symbol": "NIFTY",
            "futures_expiry": "NEXT",
            "use_smartapi": True,
            "last_payload": None,
            "index_quotes": {},
        },
        origin_allowed=lambda _request: True,
        json_default=lambda value: value,
        market_api=Mock(),
        broker_futures_fetcher=broker_fetcher,
        public_futures_fetcher=public_fetcher,
    )


def test_bridge_uses_injected_futures_capability():
    fetcher = Mock(
        return_value=pd.DataFrame(
            [{"LTP": 25100, "Change": 25, "PctChange": 0.1}]
        )
    )

    quote = _bridge(fetcher)._fetch_futures()

    fetcher.assert_called_once_with("NIFTY", "NEXT")
    assert quote["label"] == "NIFTY FUT (CUR)"
    assert quote["val"] == "25,100.00"


def test_bridge_routes_public_futures_without_broker_fetch():
    broker_fetcher = Mock()
    public_fetcher = Mock(
        return_value=pd.DataFrame(
            [{"LTP": 25000, "Change": -10, "PctChange": -0.04}]
        )
    )
    bridge = _bridge(broker_fetcher, public_fetcher)
    bridge._state = lambda: {
        "symbol": "NIFTY",
        "futures_expiry": "NEAR",
        "use_smartapi": False,
        "last_payload": None,
        "index_quotes": {},
    }

    quote = bridge._fetch_futures()

    public_fetcher.assert_called_once_with("NIFTY", "NEAR")
    broker_fetcher.assert_not_called()
    assert quote["val"] == "25,000.00"


def test_shared_http_port_authenticates_mobile_and_delivers_snapshots(monkeypatch, tmp_path):
    import asyncio
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
    from server.http_app import create_app, ServerConfig
    from server.routes import ServerRoutes

    monkeypatch.setenv('MTERMINALS_MOBILE_WS_ENABLED', 'true')
    monkeypatch.setenv('MTERMINALS_MOBILE_TOKEN', 'integration-test-token')

    bridge = _bridge(Mock())
    bridge.snapshot = lambda: {'market': {'symbol': 'NIFTY', 'spot': 25000}}

    async def switch_data_source(source):
        assert source == "KOTAK"
        return False

    bridge.configure_mobile_controls(
        switch_data_source=switch_data_source,
        switch_symbol=Mock(),
    )

    async def handler(_request):
        return web.json_response({'status': 'ok'})

    @web.middleware
    async def middleware(request, handler):
        return await handler(request)

    async def scenario():
        routes = ServerRoutes(*([handler] * 10), mobile_websocket=bridge.handle_mobile)
        app = create_app(routes, ServerConfig('127.0.0.1', 0, 'NIFTY', middleware, tmp_path))

        async with TestClient(TestServer(app)) as client:
            assert (await client.get('/health')).status == 200
            async with client.ws_connect('/mobile-ws') as ws:
                await ws.send_json({'type': 'authenticate', 'token': 'wrong'})
                assert (await ws.receive()).type.name == 'CLOSE'

            async with client.ws_connect('/mobile-ws') as ws:
                await ws.send_json({'type': 'authenticate', 'token': 'integration-test-token'})
                assert (await ws.receive_json(timeout=2))['type'] == 'authenticated'
                assert (await ws.receive_json(timeout=2))['market']['spot'] == 25000

                await bridge.broadcast({'market': {'symbol': 'NIFTY', 'spot': 25010}})

                assert (await ws.receive_json(timeout=2))['market']['spot'] == 25010

                await ws.send_json({'action': 'place_order'})
                assert (await ws.receive_json(timeout=2))['type'] == 'control_error'

                # Patch health only after the authenticated WebSocket is established.
                monkeypatch.setattr(
                    "brokers.market_data_registry.get_provider_health",
                    lambda source: {
                        "id": source,
                        "status": "AUTH_FAILED",
                        "ready": False,
                        "error": "access token expired",
                    },
                )

                await ws.send_json({
                    'type': 'switch_data_source',
                    'dataSource': 'KOTAK',
                })

                response = await ws.receive_json(timeout=2)

                assert response['type'] == 'control_ack'
                assert response['action'] == 'switch_data_source'
                assert response['dataSource'] == 'KOTAK'
                assert response['result'] is False
                assert response['status'] == 'AUTH_FAILED'
                assert response['ready'] is False
                assert response['error'] == 'access token expired'

    asyncio.run(scenario())


def test_bridge_tick_skips_unchanged_snapshot_broadcasts():
    import asyncio

    bridge = _bridge(Mock())
    snapshot_state = {"spot": 25000}
    bridge._refresh_all = lambda: asyncio.sleep(0)
    bridge.snapshot = lambda: {"market": dict(snapshot_state)}

    sent = []

    class _FakeClient:
        async def send_str(self, message):
            sent.append(message)

    async def exercise():
        client = _FakeClient()
        bridge._clients.add(client)

        assert await bridge.tick() is True
        assert await bridge.tick() is False
        assert len(sent) == 1

        snapshot_state["spot"] = 25015
        assert await bridge.tick() is True
        assert len(sent) == 2

        bridge._clients.discard(client)
        assert await bridge.tick() is False
        bridge._clients.add(client)
        assert await bridge.tick() is True
        assert len(sent) == 3

    asyncio.run(exercise())


def test_bridge_sectors_aggregate_constituent_change():
    bridge = _bridge(Mock())
    bridge._market_api.FNO_STOCK_INDEX = "SECURITIES IN F&O"
    bridge._market_api.fetch_all_indices.return_value = pd.DataFrame([
        {"Symbol": "INFY", "% Change": 0.6},
        {"Symbol": "TCS", "% Change": 0.2},
        {"Symbol": "RELIANCE", "% Change": -0.9},
        {"Symbol": "ONGC", "% Change": -0.3},
    ])

    sectors = {s["name"]: s for s in bridge._fetch_sectors()}

    assert sectors["IT"]["tag"] == "+0.4%"
    assert sectors["IT"]["cls"] == "tag-long"
    assert sectors["ENERGY"]["tag"] == "-0.6%"
    assert sectors["ENERGY"]["cls"] == "tag-short"
    assert sectors["AUTO"]["tag"] == "—"
    assert sectors["AUTO"]["cls"] == "tag-neutral"


def test_bridge_sectors_use_dynamic_market_breadth_when_configured():
    bridge = _bridge(Mock())
    breadth = Mock()
    breadth.get_snapshot.return_value = {
        "topRising": [
            {
                "index": "NIFTY PSU BANK",
                "label": "PSU Bank",
                "percentChange": 3.13,
                "drivers": [
                    {"symbol": "BANKINDIA", "pctChange": 4.35},
                    {"symbol": "BANKBARODA", "pctChange": 4.07},
                ],
            },
        ],
        "topDeclining": [
            {
                "index": "NIFTY REALTY",
                "label": "Realty",
                "percentChange": -1.83,
                "drivers": [
                    {"symbol": "PHOENIXLTD", "pctChange": -4.54},
                    {"symbol": "BRIGADE", "pctChange": -3.89},
                ],
            },
        ],
    }
    bridge.set_market_breadth(breadth)

    sectors = bridge._fetch_sectors()

    assert [s["name"] for s in sectors] == ["PSU BANK", "REALTY"]
    assert sectors[0]["tag"] == "+3.1%"
    assert sectors[0]["cls"] == "tag-long"
    assert sectors[0]["stocks"] == [
        {"n": "BANKINDIA", "v": "+4.3%", "dir": "up"},
        {"n": "BANKBARODA", "v": "+4.1%", "dir": "up"},
    ]
    assert sectors[1]["tag"] == "-1.8%"
    assert sectors[1]["cls"] == "tag-short"
    assert sectors[1]["stocks"] == [
        {"n": "PHOENIXLTD", "v": "-4.5%", "dir": "down"},
        {"n": "BRIGADE", "v": "-3.9%", "dir": "down"},
    ]
    bridge._market_api.fetch_all_indices.assert_not_called()


def test_institutional_analytics_cache_expires_and_invalidates(monkeypatch):
    from application import institutional_analytics_cache as cache

    cache.invalidate()
    calls = {"bias": 0}

    def fake_bias(_dt):
        calls["bias"] += 1
        return {"cash": {"latestDate": f"day-{calls['bias']}"}}

    now = [100.0]
    monkeypatch.setattr(cache, "get_market_bias_report", fake_bias)
    monkeypatch.setattr(cache.time, "monotonic", lambda: now[0])

    assert cache.get_cached_bias()["cash"]["latestDate"] == "day-1"
    assert cache.get_cached_bias()["cash"]["latestDate"] == "day-1"
    assert calls["bias"] == 1

    now[0] += cache._CACHE_TTL_SECONDS + 1.0
    assert cache.get_cached_bias()["cash"]["latestDate"] == "day-2"
    assert calls["bias"] == 2

    cache.invalidate()
    assert cache.get_cached_bias()["cash"]["latestDate"] == "day-3"
    assert calls["bias"] == 3
