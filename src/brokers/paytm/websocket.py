"""Real-time binary tick streaming via Paytm Money Market Data WebSocket.

Uses the already-installed ``websocket-client`` package with zero extra SDK
dependencies. Connects to:

    wss://developer-ws.paytmmoney.com/broadcast/user/v1/data?x_jwt_token=<JWT>

Binary packet header layout (Paytm Money Open API Live Market Data docs):
    offset  0     : byte   packet_code (61=LTP, 62=QUOTE, 63=FULL, 64=IDX LTP, 65=IDX QUOTE, 66=IDX FULL, 67=CAS)
    offset  1-4   : float  last_price
    offset  5-8   : uint32 last_traded_time
    offset  9-12  : uint32 security_id
    offset 13     : byte   tradable (0/1)
    offset 14     : byte   mode
    offset 15-18  : uint32 last_traded_quantity   (QUOTE/FULL)
    offset 19-22  : float  average_traded_price   (QUOTE/FULL)
    offset 23-26  : uint32 volume_traded          (QUOTE/FULL)
    offset 27-30  : uint32 total_buy_quantity     (QUOTE/FULL)

Optional trailing QUOTE/FULL fields are unpacked defensively with bounds
checks; verify exact trailing offsets (e.g. ``open_interest`` and ``close``)
against your first live market-hours capture if you enable FULL depth parsing.
"""
from __future__ import annotations

import json
import logging
import struct
import threading
import time
from typing import Callable, Optional
from urllib.parse import quote

logger = logging.getLogger(__name__)

PACKET_LTP = 61
PACKET_QUOTE = 62
PACKET_FULL = 63
PACKET_INDEX_LTP = 64
PACKET_INDEX_QUOTE = 65
PACKET_INDEX_FULL = 66

_MIN_HEADER_LEN = 15
_MIN_QUOTE_LEN = 31


def _parse_pref(pref: str) -> Optional[dict[str, str]]:
    """Convert ``EXCH:SECURITY_ID:SCRIP_TYPE`` into a Paytm WS preference dict."""
    parts = [p.strip() for p in str(pref or "").split(":")]
    if len(parts) != 3 or not all(parts):
        return None
    exchange, scrip_id, scrip_type = parts
    return {
        "exchangeType": exchange.upper(),
        "scripId": scrip_id,
        "scripType": scrip_type.upper(),
    }


def decode_binary_packet(raw: bytes, token_lookup: Optional[dict[str, str]] = None) -> list[dict]:
    """Decode one or more Paytm Money binary broadcast packets into normalized ticks.

    Returns ticks matching TickAggregator's shared schema:
    ``{token, last_traded_price, open_interest, volume_trade_for_the_day, closed_price, average_traded_price}``.
    """
    if not raw or len(raw) < _MIN_HEADER_LEN:
        return []
    buf = bytes(raw)
    ticks: list[dict] = []
    packet_code = buf[0]
    if packet_code not in {
        PACKET_LTP,
        PACKET_QUOTE,
        PACKET_FULL,
        PACKET_INDEX_LTP,
        PACKET_INDEX_QUOTE,
        PACKET_INDEX_FULL,
    }:
        return []

    last_price = struct.unpack_from("<f", buf, 1)[0]
    _last_traded_time = struct.unpack_from("<I", buf, 5)[0]
    security_id = str(struct.unpack_from("<I", buf, 9)[0])
    # offset 13: tradable, offset 14: mode

    avg_price = None
    volume = None
    open_interest = None
    close_price = None

    if packet_code in {PACKET_QUOTE, PACKET_FULL} and len(buf) >= _MIN_QUOTE_LEN:
        _last_traded_qty = struct.unpack_from("<I", buf, 15)[0]
        avg_price = float(struct.unpack_from("<f", buf, 19)[0])
        volume = int(struct.unpack_from("<I", buf, 23)[0])
        # offset 27-30: total_buy_quantity

    token = (token_lookup or {}).get(security_id, security_id)
    ticks.append({
        "token": token,
        "security_id": security_id,
        "packet_code": packet_code,
        "last_traded_price": float(last_price),
        "average_traded_price": avg_price,
        "volume_trade_for_the_day": volume,
        "open_interest": open_interest,
        "closed_price": close_price,
    })
    return ticks


class PaytmTickStream:
    """Persistent reconnecting WebSocket client for Paytm Money market data."""

    def __init__(
        self,
        on_tick: Callable[[dict], None],
        mode: str = "FULL",
        access_token: Optional[str] = None,
    ):
        self._on_tick = on_tick
        self._mode = str(mode or "FULL").strip().upper()
        self._explicit_token = access_token
        self._ws = None
        self._stop_event = threading.Event()
        self._lock = threading.RLock()
        self._subscriptions: list[str] = []
        self._sec_id_to_token: dict[str, str] = {}

    def _ws_url(self) -> str:
        from brokers.paytm.client import WS_URL, _session

        token = self._explicit_token or _session.access_token
        return f"{WS_URL}?x_jwt_token={quote(token, safe='')}"

    def _build_payload(self, action: str, prefs: list[str]) -> list[dict]:
        payload: list[dict] = []
        for pref in prefs:
            parsed = _parse_pref(pref)
            if not parsed:
                continue
            payload.append({
                "actionType": action,
                "modeType": self._mode,
                **parsed,
            })
        return payload

    def subscribe(self, prefs: list[str]) -> None:
        cleaned = [str(p).strip() for p in (prefs or []) if str(p).strip()]
        if not cleaned:
            return
        with self._lock:
            for pref in cleaned:
                if pref not in self._subscriptions:
                    self._subscriptions.append(pref)
                parsed = _parse_pref(pref)
                if parsed:
                    self._sec_id_to_token[parsed["scripId"]] = pref
            ws = self._ws
        if ws is not None:
            payload = self._build_payload("ADD", cleaned)
            if payload:
                ws.send(json.dumps(payload))

    def unsubscribe(self, prefs: list[str]) -> None:
        cleaned = [str(p).strip() for p in (prefs or []) if str(p).strip()]
        if not cleaned:
            return
        with self._lock:
            self._subscriptions = [p for p in self._subscriptions if p not in cleaned]
            for pref in cleaned:
                parsed = _parse_pref(pref)
                if parsed:
                    self._sec_id_to_token.pop(parsed["scripId"], None)
            ws = self._ws
        if ws is not None:
            payload = self._build_payload("DEL", cleaned)
            if payload:
                ws.send(json.dumps(payload))

    def _handle_message(self, _ws, message) -> None:
        if not isinstance(message, (bytes, bytearray)):
            return
        with self._lock:
            lookup = dict(self._sec_id_to_token)
        for tick in decode_binary_packet(bytes(message), token_lookup=lookup):
            try:
                self._on_tick(tick)
            except Exception:
                logger.exception("[paytm_ws] on_tick handler failed")

    def _handle_open(self, ws) -> None:
        with self._lock:
            subs = list(self._subscriptions)
        if subs:
            payload = self._build_payload("ADD", subs)
            if payload:
                ws.send(json.dumps(payload))

    def connect(self) -> None:
        """No-op handshake hook matching Upstox/Shoonya TickStream interface."""
        self._stop_event.clear()

    def run_forever_with_reconnect(self) -> None:
        import websocket

        backoff = 1.0
        while not self._stop_event.is_set():
            try:
                url = self._ws_url()
                ws = websocket.WebSocketApp(
                    url,
                    on_open=self._handle_open,
                    on_message=self._handle_message,
                    on_error=lambda _w, err: logger.warning("[paytm_ws] error: %s", err),
                )
                with self._lock:
                    self._ws = ws
                ws.run_forever(ping_interval=25, ping_timeout=10)
                backoff = 1.0
            except Exception as exc:
                logger.warning("[paytm_ws] disconnected (%s); retrying in %.1fs", exc, backoff)
            finally:
                with self._lock:
                    self._ws = None
            if self._stop_event.is_set():
                break
            time.sleep(backoff)
            backoff = min(30.0, backoff * 2.0)

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            ws = self._ws
            self._ws = None
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass
