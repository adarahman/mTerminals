import asyncio
from types import SimpleNamespace

from server import feed_manager, runtime_state
from server.feeds import live_updates


def test_short_tick_burst_broadcasts_one_merged_delta(monkeypatch):
    messages = []

    async def broadcast(message):
        messages.append(message)

    monkeypatch.setattr(feed_manager, "_feed_allowed", lambda _provider: True)
    monkeypatch.setattr(runtime_state, "MARKET_STREAM_LOCK", asyncio.Lock())
    monkeypatch.setattr(runtime_state, "LAST_PAYLOAD", {"expiry": "13-Aug-2026"})
    monkeypatch.setattr(runtime_state, "LAST_SENT", None)
    monkeypatch.setattr(
        runtime_state, "MARKET_SELECTION", SimpleNamespace(price_source="SPOT"),
        raising=False,
    )
    monkeypatch.setattr(runtime_state, "LAST_PAYLOAD_AT", None)
    monkeypatch.setattr(runtime_state, "LAST_PORTFOLIO_BROADCAST_TS", 0)
    monkeypatch.setattr(runtime_state, "PORTFOLIO_POLL_SECONDS", 60, raising=False)
    monkeypatch.setattr(live_updates, "matches_current_expiry", lambda *_args: True)
    monkeypatch.setattr(live_updates, "_BROADCAST", broadcast)
    monkeypatch.setattr(live_updates, "_PORTFOLIO_BROADCASTER", None)

    async def run_burst():
        await asyncio.gather(
            live_updates.sync_and_broadcast("SMARTAPI", {
                "type": "delta", "payload": {
                    "spot": 100,
                    "chain": {"_keyed": True, "_key_field": "strike", "changed": [
                        {"strike": 100, "ceLTP": 1},
                    ]},
                },
            }),
            live_updates.sync_and_broadcast("SMARTAPI", {
                "type": "delta", "payload": {
                    "spot": 101,
                    "chain": {"_keyed": True, "_key_field": "strike", "changed": [
                        {"strike": 100, "ceOI": 5},
                        {"strike": 150, "peLTP": 2},
                    ]},
                },
            }),
        )

    asyncio.run(run_burst())

    assert len(messages) == 1
    assert messages[0]["payload"]["spot"] == 101
    assert messages[0]["payload"]["chain"]["changed"] == [
        {"strike": 100, "ceLTP": 1, "ceOI": 5},
        {"strike": 150, "peLTP": 2},
    ]
