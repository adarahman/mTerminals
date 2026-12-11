"""Kotak Neo live-tick stream — async SFeed WebSocket (neo_api_client >= 2.2.0).

Kotak Neo's NEO Trade API removed the callback-based subscribe()/on_message
WebSocket in 2.2.0. The current SDK exposes only the async/await SFeed feed
(neo_api_client.websocket.feed.SFeedWebSocket), entered via
``client.create_websocket()`` (which derives the auth frame from the
authenticated session). This module bridges that async socket into the
synchronous stream_factory interface the feed managers expect:

    stream_factory(on_tick=aggregator.on_tick, mode='full')
    stream.connect()
    threading.Thread(target=stream.run_forever_with_reconnect, daemon=True).start()
    stream.subscribe(payload)          # called on the engine thread
    stream.unsubscribe(payload)        # on switch/stop

A dedicated asyncio event loop runs inside the spawned daemon thread; the
engine thread schedules subscribe/unsubscribe coroutines onto it via
asyncio.run_coroutine_threadsafe.

Integration-as-SmartAPI: every SFeed message is normalized into the SAME
shared wire schema SmartTickStream/UpstoxTickStream produce (token,
last_traded_price, open_interest, volume_trade_for_the_day, closed_price,
average_traded_price) so it feeds straight into
market/quotes/tick_aggregator.py unchanged.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Any, Callable

from brokers.kotak._md.constants import _BSE_INDEX_NAMES, _INDEX_NAMES

logger = logging.getLogger(__name__)

_INDEX_TOKEN_CANON: dict[str, str] = {
    name.lower(): name
    for name in (*_INDEX_NAMES.values(), *_BSE_INDEX_NAMES.values())
}


def _session_client():
    """Return the authenticated Kotak NeoAPI client (lazy import keeps the
    SDK out of module-load so public-only mode stays broker-free)."""
    from brokers.kotak.client import _session

    return _session.client


class KotakTickStream:
    """Wraps the async SFeed WebSocket into the shared stream_factory API."""

    def __init__(
        self,
        on_tick: Callable[[dict], None],
        mode: str = "full",
        on_raw: Callable[[str | bytes], None] | None = None,
    ) -> None:
        self._on_tick = on_tick
        self._mode = mode
        self._on_raw = on_raw
        self._tick_listeners: list[Callable[[dict], None]] = []
        self._loop: asyncio.AbstractEventLoop | None = None
        self._ws: Any = None
        self._desired_scrips: dict[tuple[str, str], Any] = {}
        self._desired_indices: dict[tuple[str, str], Any] = {}
        self._lock = threading.Lock()
        self._closed = False
        self._closed_event = threading.Event()
        self._connected = threading.Event()

    def connect(self) -> None:
        """Credentials + socket are established lazily inside the loop thread
        (see _run). Nothing to do here on the engine thread."""
        pass

    def is_alive(self) -> bool:
        return not self._closed and not self._closed_event.is_set()

    @staticmethod
    def _partition_tokens(instruments: list[dict]) -> tuple[list, list]:
        from neo_api_client.websocket.feed.models import WsToken

        scrips = []
        indices = []
        for item in instruments:
            seg = str(item["exchange_segment"])
            tok = str(item["instrument_token"])
            ws_token = WsToken(seg, tok)
            if item.get("isIndex"):
                indices.append(ws_token)
            else:
                scrips.append(ws_token)
        return scrips, indices

    @staticmethod
    def _build_tokens(instruments: list[dict]) -> list:
        from neo_api_client.websocket.feed.models import WsToken

        return [
            WsToken(str(i["exchange_segment"]), str(i["instrument_token"]))
            for i in instruments
        ]

    @staticmethod
    def _dispatch_ws(
        loop: asyncio.AbstractEventLoop,
        ws: Any,
        scrips: list,
        indices: list,
        *,
        subscribe: bool,
    ) -> None:
        async def _send():
            if scrips:
                coro = ws.subscribe_scrips(scrips) if subscribe else ws.unsubscribe_scrips(scrips)
                await coro
            if indices:
                coro = ws.subscribe_index(indices) if subscribe else ws.unsubscribe_index(indices)
                await coro

        fut = asyncio.run_coroutine_threadsafe(_send(), loop)
        try:
            fut.result(timeout=10)
        except Exception as exc:  # noqa: BLE001 - failed sub must not block caller
            logger.warning("[kotak_ws] %s failed: %s", "subscribe" if subscribe else "unsubscribe", exc)

    def subscribe(self, instruments: list[dict]) -> None:
        scrips, indices = self._partition_tokens(instruments)
        with self._lock:
            for tok in scrips:
                self._desired_scrips[(tok.exchange_segment, tok.instrument_token)] = tok
            for tok in indices:
                self._desired_indices[(tok.exchange_segment, tok.instrument_token)] = tok
            loop = self._loop
            ws = self._ws
            connected = self._connected.is_set()
        if loop is not None and ws is not None and connected:
            self._dispatch_ws(loop, ws, scrips, indices, subscribe=True)

    def unsubscribe(self, instruments: list[dict]) -> None:
        scrips, indices = self._partition_tokens(instruments)
        with self._lock:
            for tok in scrips:
                self._desired_scrips.pop((tok.exchange_segment, tok.instrument_token), None)
            for tok in indices:
                self._desired_indices.pop((tok.exchange_segment, tok.instrument_token), None)
            loop = self._loop
            ws = self._ws
            connected = self._connected.is_set()
        if loop is not None and ws is not None and connected:
            self._dispatch_ws(loop, ws, scrips, indices, subscribe=False)

    def run_forever_with_reconnect(
        self, initial_backoff: float = 2.0, max_backoff: float = 30.0
    ) -> None:
        """Owns the asyncio event loop for the SFeed socket (spawned thread)."""
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        backoff = initial_backoff
        try:
            while not self._closed:
                started = time.monotonic()
                try:
                    loop.run_until_complete(self._run())
                except Exception as exc:  # noqa: BLE001
                    logger.warning("[kotak_ws] Stream error: %s", exc)
                if self._closed:
                    break
                if time.monotonic() - started >= 15.0:
                    backoff = initial_backoff
                logger.warning(
                    "[kotak_ws] Disconnected; reconnecting in %.1fs", backoff
                )
                if self._closed_event.wait(timeout=backoff):
                    break
                backoff = min(backoff * 2.0, max_backoff)
        finally:
            self._loop = None
            self._closed_event.set()
            try:
                loop.close()
            except Exception:  # noqa: BLE001
                pass

    def add_tick_listener(self, listener: Callable[[dict], None]) -> None:
        if listener not in self._tick_listeners:
            self._tick_listeners.append(listener)

    async def _run(self) -> None:
        from neo_api_client.websocket.feed.client import SFeedWebSocket

        client = _session_client()
        ws: SFeedWebSocket = client.create_websocket()
        if self._on_raw is not None:
            ws.on_raw = self._on_raw
        async with ws:
            sent_scrips = {}
            sent_indices = {}
            while True:
                with self._lock:
                    desired_scrips = self._desired_scrips.copy()
                    desired_indices = self._desired_indices.copy()
                    if (
                        desired_scrips == sent_scrips
                        and desired_indices == sent_indices
                    ):
                        self._ws = ws
                        self._connected.set()
                        break

                removed_scrips = [
                    token for key, token in sent_scrips.items()
                    if key not in desired_scrips
                ]
                added_scrips = [
                    token for key, token in desired_scrips.items()
                    if key not in sent_scrips
                ]
                removed_indices = [
                    token for key, token in sent_indices.items()
                    if key not in desired_indices
                ]
                added_indices = [
                    token for key, token in desired_indices.items()
                    if key not in sent_indices
                ]
                for tokens, method, label in (
                    (removed_scrips, ws.unsubscribe_scrips, "unsubscribe_scrips"),
                    (added_scrips, ws.subscribe_scrips, "subscribe_scrips"),
                    (removed_indices, ws.unsubscribe_index, "unsubscribe_index"),
                    (added_indices, ws.subscribe_index, "subscribe_index"),
                ):
                    if tokens:
                        try:
                            await method(tokens)
                        except Exception as exc:  # noqa: BLE001
                            logger.warning(
                                "[kotak_ws] %s on open failed: %s", label, exc
                            )
                sent_scrips = desired_scrips
                sent_indices = desired_indices
            try:
                async for message in ws:
                    normalized = self._normalize(message)
                    if normalized is not None:
                        self._on_tick(normalized)
                        for listener in list(self._tick_listeners):
                            try:
                                listener(normalized)
                            except Exception as exc:  # noqa: BLE001
                                logger.warning("[kotak_ws] tick listener error: %s", exc)
            finally:
                with self._lock:
                    self._ws = None
                    self._connected.clear()

    @staticmethod
    def _normalize(message: Any) -> dict | None:
        if getattr(message, "type", None) == "index":
            sym = getattr(message, "trading_symbol", None) or getattr(message, "name", None)
            if sym:
                token = _INDEX_TOKEN_CANON.get(str(sym).strip().lower(), str(sym))
            else:
                token = getattr(message, "instrument_token", None)
        else:
            token = getattr(message, "instrument_token", None)
        if token is None:
            return None
        ltp = getattr(message, "last_traded_price", None)
        if ltp is None:
            return None
        return {
            "token": str(token),
            "last_traded_price": ltp,
            "average_traded_price": getattr(message, "average_trade_price", None),
            "closed_price": getattr(message, "close_price", None),
            "open_price_of_the_day": getattr(message, "open_price", None),
            "high_price_of_the_day": getattr(message, "high_price", None),
            "low_price_of_the_day": getattr(message, "low_price", None),
            "open_interest": getattr(message, "open_interest", None),
            "volume_trade_for_the_day": getattr(message, "volume_traded_today", None),
        }

    def stop(self) -> None:
        self._closed = True
        self._closed_event.set()
        loop = self._loop
        ws = self._ws
        if loop is not None and ws is not None:
            try:
                asyncio.run_coroutine_threadsafe(ws.close(), loop).result(timeout=5)
            except Exception:  # noqa: BLE001
                pass

    close = stop
