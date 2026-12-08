import asyncio
import json

from server.websocket_handshake import WebSocketHandshakeSender


class _Lock:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None


class _WebSocket:
    def __init__(self, *, closed=False):
        self.closed = closed
        self.messages = []

    async def send_str(self, value):
        self.messages.append(json.loads(value))


def _sender(payload=lambda: {"symbol": "NIFTY"}):
    return WebSocketHandshakeSender(
        encode=json.dumps,
        market_lock=_Lock(),
        market_payload=payload,
        baseline_version=lambda: 7,
        index_quotes=lambda: {"NIFTY": {"ltp": 25000}},
        pipeline_status=lambda: {"status": "LIVE"},
        feed_control=lambda: {"enabled": True, "provider": "SMARTAPI"},
        funds=lambda: {"available": 1000},
        algo_status=lambda: {"enabled": False},
        reconciliation_alert=lambda: {"reason": "mismatch"},
        paper_snapshot=lambda: ({"pnl": 10}, [{"order_id": "O1"}]),
    )


def test_sends_complete_handshake_in_stable_order():
    websocket = _WebSocket()
    asyncio.run(_sender().send(websocket, send_full=True))

    assert [message["type"] for message in websocket.messages] == [
        "full",
        "indexQuotes",
        "pipelineStatus",
        "feedControl",
        "funds",
        "algoStatus",
        "reconciliationAlert",
        "portfolio",
        "orders",
    ]
    assert websocket.messages[0]["version"] == 7


def test_does_not_send_stale_or_absent_optional_snapshots():
    websocket = _WebSocket()
    sender = WebSocketHandshakeSender(
        encode=json.dumps,
        market_lock=_Lock(),
        market_payload=lambda: None,
        baseline_version=lambda: 1,
        index_quotes=lambda: {},
        pipeline_status=lambda: {"status": "STARTING"},
        feed_control=lambda: {"enabled": False, "provider": "SMARTAPI"},
        funds=lambda: None,
        algo_status=lambda: {},
        reconciliation_alert=lambda: None,
        paper_snapshot=lambda: ({}, []),
    )

    asyncio.run(sender.send(websocket, send_full=True))

    assert [message["type"] for message in websocket.messages] == [
        "pipelineStatus",
        "feedControl",
        "algoStatus",
        "portfolio",
        "orders",
    ]


def test_closed_websocket_receives_no_handshake_messages():
    websocket = _WebSocket(closed=True)

    asyncio.run(_sender().send(websocket, send_full=True))

    assert websocket.messages == []


def test_registers_client_under_market_lock_only_after_full_snapshot():
    events = []

    class _TrackedLock:
        async def __aenter__(self):
            events.append("lock_enter")
            return self

        async def __aexit__(self, *_args):
            events.append("lock_exit")

    class _TrackedSocket(_WebSocket):
        async def send_str(self, value):
            msg = json.loads(value)
            events.append(f"send:{msg['type']}")
            self.messages.append(msg)

    websocket = _TrackedSocket()
    sender = WebSocketHandshakeSender(
        encode=json.dumps,
        market_lock=_TrackedLock(),
        market_payload=lambda: {"symbol": "NIFTY"},
        baseline_version=lambda: 7,
        index_quotes=lambda: {},
        pipeline_status=lambda: {"status": "LIVE"},
        feed_control=lambda: {"enabled": True, "provider": "SMARTAPI"},
        funds=lambda: None,
        algo_status=lambda: {},
        reconciliation_alert=lambda: None,
        paper_snapshot=lambda: ({}, []),
        register_client=lambda ws: events.append(("register", ws is websocket)),
    )

    asyncio.run(sender.send(websocket, send_full=True))

    assert events[:4] == [
        "lock_enter",
        "send:full",
        ("register", True),
        "lock_exit",
    ]
