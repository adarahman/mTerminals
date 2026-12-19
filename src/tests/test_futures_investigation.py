import asyncio
import json
from types import SimpleNamespace

from server.market_history_api import MarketHistoryApi


def test_futures_slots_are_distinct_and_cached(monkeypatch):
    import brokers.market_data_registry as registry

    calls = []
    def quote(symbol, which):
        calls.append((symbol, which))
        expiry = "JAN" if which == "NEAR" else "FEB"
        return {"Contract": symbol + expiry, "Expiry": expiry, "LTP": 100,
                "Depth": {"buy": [{"price": 99, "qty": 10}],
                          "sell": [{"price": 101, "qty": 12}]}}
    monkeypatch.setattr(registry, "get_active_provider", lambda: "TEST")
    monkeypatch.setattr(registry, "market_data", SimpleNamespace(get_futures_quote=quote))
    api = MarketHistoryApi(state=lambda: {"broker_services_enabled": True},
                           get_candle_data=lambda *a: [], get_index_candles=lambda *a: [])
    request = SimpleNamespace(query={"futuresQuotes": "1", "symbol": "PNB"})
    async def run():
        first = await api.history(request)
        second = await api.history(request)
        return json.loads(first.text), json.loads(second.text)
    first, second = asyncio.run(run())
    assert first == second
    assert set(first["contracts"]) == {"NEAR", "NEXT"}
    assert first["contracts"]["NEAR"]["depth"]["bidPrice"] == 99
    assert len(calls) == 3
