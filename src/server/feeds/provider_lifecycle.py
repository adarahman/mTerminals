"""Lifecycle adapters for non-SmartAPI websocket providers."""
from __future__ import annotations

import logging
import threading
import time

from market.quotes.tick_aggregator import TickAggregator
from server import runtime_state
from server.feeds import commodity as commodity_feeds
from server.feeds import live_updates, resolution
from server.feeds.groww import (
    FeedState as GrowwFeedState,
    start_new_feed as start_groww,
    stop_feed as stop_groww,
    switch_existing_feed as switch_groww,
)
from server.feeds.kotak import (
    FeedState as KotakFeedState,
    start_new_feed as start_kotak,
    stop_feed as stop_kotak,
    switch_existing_feed as switch_kotak,
)
from server.feeds.paytm import (
    FeedState as PaytmFeedState,
    start_new_feed as start_paytm,
    stop_feed as stop_paytm,
    switch_existing_feed as switch_paytm,
)
from server.feeds.shoonya import (
    FeedState as ShoonyaFeedState,
    start_new_feed as start_shoonya,
    stop_feed as stop_shoonya,
    switch_existing_feed as switch_shoonya,
)
from server.feeds.upstox import (
    FeedState as UpstoxFeedState,
    start_new_feed as start_upstox,
    stop_feed as stop_upstox,
    switch_existing_feed as switch_upstox,
)


_LOGGER = logging.getLogger("mterminals.server.feeds.provider_lifecycle")


def _report(message):
    print(message, flush=True)


def _resolve(provider, symbol, strikes_around_atm, expiry=None):
    resolver = getattr(resolution, provider.lower())
    return resolver(symbol, strikes_around_atm, expiry, report=_report)


def _subscribe_commodity_async(provider, state, loop):
    threading.Thread(
        target=commodity_feeds.subscribe_commodity_futures,
        args=(provider, state, loop),
        kwargs={"report": _report},
        daemon=True,
    ).start()


def _start_upstox(state, loop, symbol, strikes_around_atm, expiry):
    from brokers.upstox.websocket import UpstoxTickStream

    start_upstox(
        state,
        loop,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("UPSTOX", *args),
        TickAggregator,
        live_updates.upstox,
        runtime_state.TICK_ACTIVITY_EVENT,
        UpstoxTickStream,
        threading.Thread,
        time.sleep,
        _report,
    )
    commodity_feeds.subscribe_commodity_futures("UPSTOX", state, loop, report=_report)


def _switch_upstox(state, symbol, strikes_around_atm, expiry):
    switch_upstox(
        state,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("UPSTOX", *args),
        _report,
    )
    commodity_feeds.subscribe_commodity_futures(
        "UPSTOX", state, getattr(state, "loop", None), report=_report
    )


def _start_shoonya(state, loop, symbol, strikes_around_atm, expiry):
    from brokers.shoonya.websocket import ShoonyaTickStream

    start_shoonya(
        state,
        loop,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("SHOONYA", *args),
        TickAggregator,
        live_updates.shoonya,
        runtime_state.TICK_ACTIVITY_EVENT,
        ShoonyaTickStream,
        threading.Thread,
        time.sleep,
        _report,
    )
    _subscribe_commodity_async("SHOONYA", state, loop)


def _switch_shoonya(state, symbol, strikes_around_atm, expiry):
    switch_shoonya(
        state,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("SHOONYA", *args),
        _report,
    )
    _subscribe_commodity_async("SHOONYA", state, getattr(state, "loop", None))


def _start_kotak(state, loop, symbol, strikes_around_atm, expiry):
    from brokers.kotak.websocket import KotakTickStream

    start_kotak(
        state,
        loop,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("KOTAK", *args),
        TickAggregator,
        live_updates.kotak,
        runtime_state.TICK_ACTIVITY_EVENT,
        KotakTickStream,
        threading.Thread,
        None,
        _report,
    )
    _subscribe_commodity_async("KOTAK", state, loop)


def _switch_kotak(state, symbol, strikes_around_atm, expiry):
    switch_kotak(
        state,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("KOTAK", *args),
        _report,
    )
    _subscribe_commodity_async("KOTAK", state, getattr(state, "loop", None))


def _start_paytm(state, loop, symbol, strikes_around_atm, expiry):
    from brokers.paytm.websocket import PaytmTickStream

    start_paytm(
        state,
        loop,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("PAYTM", *args),
        TickAggregator,
        live_updates.paytm,
        runtime_state.TICK_ACTIVITY_EVENT,
        PaytmTickStream,
        threading.Thread,
        time.sleep,
        _report,
    )


def _switch_paytm(state, symbol, strikes_around_atm, expiry):
    switch_paytm(
        state,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("PAYTM", *args),
        _report,
    )


def _start_groww(state, loop, symbol, strikes_around_atm, expiry):
    from brokers.groww.websocket import GrowwTickStream

    start_groww(
        state,
        loop,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("GROWW", *args),
        TickAggregator,
        live_updates.groww,
        runtime_state.TICK_ACTIVITY_EVENT,
        GrowwTickStream,
        threading.Thread,
        time.sleep,
        _report,
    )


def _switch_groww(state, symbol, strikes_around_atm, expiry):
    switch_groww(
        state,
        symbol,
        strikes_around_atm,
        expiry,
        lambda *args: _resolve("GROWW", *args),
        _report,
    )


def provider_specs():
    """Return manager specifications for non-SmartAPI providers."""
    def warning(message):
        _LOGGER.warning(message)

    return (
        (
            "UPSTOX",
            UpstoxFeedState(),
            _start_upstox,
            _switch_upstox,
            lambda state: stop_upstox(state, report=warning),
        ),
        (
            "SHOONYA",
            ShoonyaFeedState(),
            _start_shoonya,
            _switch_shoonya,
            lambda state: stop_shoonya(state, report=warning),
        ),
        (
            "KOTAK",
            KotakFeedState(),
            _start_kotak,
            _switch_kotak,
            lambda state: stop_kotak(state, report=warning),
        ),
        (
            "PAYTM",
            PaytmFeedState(),
            _start_paytm,
            _switch_paytm,
            lambda state: stop_paytm(state, report=warning),
        ),
        (
            "GROWW",
            GrowwFeedState(),
            _start_groww,
            _switch_groww,
            lambda state: stop_groww(state, report=warning),
        ),
    )
