from types import SimpleNamespace
import asyncio
import json

from brokers.smartapi import history
from brokers.smartapi import instruments
from server.market_history_api import MarketHistoryApi


def test_future_slot_uses_resolved_token_and_rejects_clamped_slots(monkeypatch):
    monkeypatch.setattr(instruments, "get_futures_contract",
                        lambda symbol, **kw: {"token": "1" if kw["which"] == "NEAR" else "2"})
    calls = []
    monkeypatch.setattr(history, "fetch_candles_chunked",
                        lambda *args: calls.append(args) or [{"close": 123}])
    assert history.get_future_slot_candles("PNB", "NEXT", "ONE_DAY", "a", "b")
    assert calls == [("NFO", "2", "ONE_DAY", "a", "b")]
    assert history.get_future_slot_candles("PNB", "FAR", "ONE_DAY", "a", "b") == []


def test_future_history_routes_slot_separately(monkeypatch):
    calls = []
    monkeypatch.setattr(history, "get_future_slot_candles",
                        lambda *args: calls.append(args) or [
                            {"timestamp": "2026-01-01T09:15:00+05:30",
                             "open": 1, "high": 2, "low": 1, "close": 2, "volume": 5}
                        ])
    api = MarketHistoryApi(state=lambda: {"broker_services_enabled": True, "symbol": "PNB"},
                           get_candle_data=lambda *a: [], get_index_candles=lambda *a: [])
    response = asyncio.run(api.history(SimpleNamespace(query={
        "instrument": "FUT", "symbol": "PNB", "slot": "NEXT", "range": "1d"
    })))
    assert json.loads(response.text)[0]["c"] == 2
    assert calls[0][:3] == ("PNB", "NEXT", "ONE_DAY")
