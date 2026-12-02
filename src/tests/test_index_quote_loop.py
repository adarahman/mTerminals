import asyncio

from server.background_loops import IndexQuoteLoop


def test_index_quote_loop_skips_fetch_without_connected_clients():
    calls = []
    loop = IndexQuoteLoop(
        enabled=True,
        symbols=("NIFTY", "BANKNIFTY"),
        active_symbol=lambda: "NIFTY",
        get_spot_quote=lambda symbol: calls.append(symbol),
        broadcast=lambda _message: asyncio.sleep(0),
        index_quotes={},
        poll_seconds=10,
        connected_count=lambda: 0,
    )

    asyncio.run(loop.tick())

    assert calls == []


def test_index_quote_loop_uses_provider_batch_when_available():
    calls = []
    messages = []
    index_quotes = {}

    async def broadcast(message):
        messages.append(message)

    def batch(symbols):
        calls.append(tuple(symbols))
        return {
            "BANKNIFTY": {"ltp": 50200, "close": 50000},
            "SENSEX": {"ltp": 80000, "close": 80000},
        }

    loop = IndexQuoteLoop(
        enabled=True,
        symbols=("NIFTY", "BANKNIFTY", "SENSEX"),
        active_symbol=lambda: "NIFTY",
        get_spot_quote=lambda _symbol: (_ for _ in ()).throw(AssertionError("not batched")),
        get_spot_quotes_batch=batch,
        broadcast=broadcast,
        index_quotes=index_quotes,
        poll_seconds=10,
    )

    asyncio.run(loop.tick())

    assert calls == [("BANKNIFTY", "SENSEX")]
    assert index_quotes == {
        "BANKNIFTY": {"spot": 50200.0, "spotChgPct": 0.4},
        "SENSEX": {"spot": 80000.0, "spotChgPct": 0.0},
    }
    assert len(messages) == 1


def test_index_quote_loop_concurrently_fetches_when_batch_is_unsupported():
    calls = []

    def fetch(symbol):
        calls.append(symbol)
        return {"ltp": 100, "close": 100}

    loop = IndexQuoteLoop(
        enabled=True,
        symbols=("NIFTY", "BANKNIFTY", "SENSEX"),
        active_symbol=lambda: "NIFTY",
        get_spot_quote=fetch,
        broadcast=lambda _message: asyncio.sleep(0),
        index_quotes={},
        poll_seconds=10,
    )

    asyncio.run(loop.tick())

    assert sorted(calls) == ["BANKNIFTY", "SENSEX"]
