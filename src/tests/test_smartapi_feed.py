from datetime import date, datetime, timedelta

from server.feeds.smartapi import (
    FeedState,
    resolve_chain_tokens,
    start_new_feed,
    switch_existing_feed,
)


class Aggregator:
    def __init__(self, metadata, *_args, **_kwargs):
        self.token_meta = metadata
        self.on_tick = object()

    def start(self):
        pass

    def update_token_meta(self, metadata):
        self.token_meta = metadata


class Stream:
    def __init__(self, **_kwargs):
        self.calls = []

    def connect(self):
        pass

    def run_forever_with_reconnect(self):
        pass

    def subscribe(self, exchange, tokens):
        self.calls.append(("subscribe", exchange, list(tokens)))

    def unsubscribe(self, exchange, tokens):
        self.calls.append(("unsubscribe", exchange, list(tokens)))


class Thread:
    def start(self):
        pass


def _resolved(option="101", index="26000"):
    metadata = {
        option: {"strike": 25000, "option_type": "CE"},
        index: {"strike": None, "option_type": "INDEX"},
    }
    return "NFO", metadata, "28AUG2026", index, "NSE_CM", None, None


def test_smartapi_feed_resolver_uses_token_only_chain_lookup():
    class MarketData:
        def list_expiries(self, *_args, **_kwargs):
            return [(date.today() + timedelta(days=30)).strftime("%d%b%Y").upper()]

        def get_atm_chain_tokens(self, *_args, **_kwargs):
            return {
                "rows": [
                    {"strike": 25000, "type": "CE", "token": "101"},
                ]
            }

        def get_atm_chain(self, *_args, **_kwargs):
            raise AssertionError("feed resolution must not fetch option quotes")

        def index_tokens(self):
            return {"NIFTY": {"token": "26000", "exchange": "NSE"}}

    resolved = resolve_chain_tokens(
        "NIFTY",
        0,
        None,
        market_data=MarketData(),
        is_bse=lambda _symbol: False,
        parse_expiry=lambda value: datetime.strptime(value, "%d%b%Y").date(),
        resolve_futures=lambda *_args: (None, None),
        report=lambda _message: None,
    )

    assert resolved[1] == {
        "101": {"strike": 25000, "option_type": "CE"},
        "26000": {"strike": None, "option_type": "INDEX"},
    }


def test_lifecycle_switches_exchange_scoped_subscriptions_on_one_socket():
    state = FeedState()
    results = iter((
        _resolved(),
        _resolved("102", "26001"),
        _resolved("103", "26001"),
    ))

    assert start_new_feed(
        state,
        object(),
        "NIFTY",
        10,
        None,
        resolve=lambda *_args: next(results),
        aggregator_factory=Aggregator,
        callback=lambda *_args: None,
        tick_event=object(),
        stream_factory=Stream,
        exchange_types={"NFO": 2, "NSE_CM": 1},
        spawn_thread=lambda **_kwargs: Thread(),
        wait=lambda _seconds: None,
        report=lambda _message: None,
    )
    stream = state.stream
    assert switch_existing_feed(
        state,
        "NIFTY",
        10,
        None,
        resolve=lambda *_args: next(results),
        exchange_types={"NFO": 2, "NSE_CM": 1},
        report=lambda _message: None,
    )

    assert ("unsubscribe", 2, ["101"]) in stream.calls
    assert ("unsubscribe", 1, ["26000"]) in stream.calls
    assert ("subscribe", 2, ["102"]) in stream.calls
    assert ("subscribe", 1, ["26001"]) in stream.calls
    new_subscription_indexes = [
        stream.calls.index(("subscribe", 2, ["102"])),
        stream.calls.index(("subscribe", 1, ["26001"])),
    ]
    old_unsubscription_indexes = [
        stream.calls.index(("unsubscribe", 2, ["101"])),
        stream.calls.index(("unsubscribe", 1, ["26000"])),
    ]
    assert max(new_subscription_indexes) < min(old_unsubscription_indexes)

    switch_start = len(stream.calls)
    assert switch_existing_feed(
        state,
        "BANKNIFTY",
        10,
        None,
        resolve=lambda *_args: next(results),
        exchange_types={"NFO": 2, "NSE_CM": 1},
        report=lambda _message: None,
    )
    second_switch_calls = stream.calls[switch_start:]
    assert ("subscribe", 1, ["26001"]) not in second_switch_calls
    assert ("unsubscribe", 1, ["26001"]) not in second_switch_calls
    assert state.current_expiry == "28AUG2026"


def test_failed_new_subscription_keeps_old_smartapi_feed():
    state = FeedState()
    results = iter((_resolved(), _resolved("102", "26001")))

    class FailingStream(Stream):
        def subscribe(self, exchange, tokens):
            super().subscribe(exchange, tokens)
            if tokens == ["102"]:
                raise RuntimeError("subscription rejected")

    assert start_new_feed(
        state,
        object(),
        "NIFTY",
        10,
        None,
        resolve=lambda *_args: next(results),
        aggregator_factory=Aggregator,
        callback=lambda *_args: None,
        tick_event=object(),
        stream_factory=FailingStream,
        exchange_types={"NFO": 2, "NSE_CM": 1},
        spawn_thread=lambda **_kwargs: Thread(),
        wait=lambda _seconds: None,
        report=lambda _message: None,
    )
    old_tokens = state.tokens
    old_metadata = state.aggregator.token_meta

    try:
        switch_existing_feed(
            state,
            "BANKNIFTY",
            10,
            None,
            resolve=lambda *_args: next(results),
            exchange_types={"NFO": 2, "NSE_CM": 1},
            report=lambda _message: None,
        )
    except RuntimeError as exc:
        assert str(exc) == "subscription rejected"
    else:
        raise AssertionError("failed subscription must be reported")

    assert state.tokens == old_tokens
    assert state.aggregator.token_meta is old_metadata
    assert ("unsubscribe", 2, ["102"]) in state.stream.calls
    assert ("unsubscribe", 2, ["101"]) not in state.stream.calls


def test_stop_feed_unsubscribes_all_exchange_scoped_tokens():
    from server.feeds.smartapi import stop_feed

    stream = Stream()
    state = FeedState(
        stream=stream, exchange="NFO", tokens=["101", "102"],
        index_token="26000", index_exchange="NSE_CM",
    )
    assert stop_feed(
        state, exchange_types={"NFO": 2, "NSE_CM": 1},
        report=lambda _message: None,
    )
    assert ("unsubscribe", 2, ["101", "102"]) in stream.calls
    assert ("unsubscribe", 1, ["26000"]) in stream.calls
    assert state.tokens is None
