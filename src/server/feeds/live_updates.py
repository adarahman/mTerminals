"""Shared expiry gating and broadcast path for broker websocket ticks."""
from __future__ import annotations

import asyncio
import logging

logger = logging.getLogger(__name__)

import time
from collections.abc import Callable
from datetime import date, datetime

from server import feed_manager, runtime_state
from server.live_feed_state import merge_live_feed_update


_BROADCAST = None
_PORTFOLIO_BROADCASTER = None
_COALESCE_WINDOW_SECONDS = 0.075
_PENDING_UPDATES = {}
_COALESCE_TASKS = {}


def configure(*, broadcast, portfolio_broadcaster):
    """Bind app-level callbacks without importing the composition root."""
    global _BROADCAST, _PORTFOLIO_BROADCASTER
    _BROADCAST = broadcast
    _PORTFOLIO_BROADCASTER = portfolio_broadcaster


def clear_pending(provider: str | None = None) -> None:
    """Discard queued coalesced tick bursts for a stopped/all provider(s)."""
    if provider is None:
        keys = list(_PENDING_UPDATES)
    else:
        keys = [provider]
    for key in keys:
        pending = _PENDING_UPDATES.pop(key, None)
        task = _COALESCE_TASKS.pop(key, None)
        if task is not None and not task.done():
            task.cancel()
        if pending:
            for waiter in pending.get("waiters", ()):
                if not waiter.done():
                    waiter.set_result(None)


def parse_expiry(expiry_str):
    """Normalize the expiry formats emitted by supported providers."""
    for fmt in ("%d%b%Y", "%d-%b-%Y", "%d-%B-%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(expiry_str, fmt).date()
        except (ValueError, TypeError):
            continue
    return None


def matches_displayed_expiry(
    streamed_expiry: str | None,
    payload_expiry: str | None,
    parse: Callable[[str], date | None] = parse_expiry,
) -> bool:
    """True only when a streamed tick belongs to the displayed expiry."""
    if not streamed_expiry or not payload_expiry:
        return False
    streamed_date = parse(streamed_expiry)
    payload_date = parse(payload_expiry)
    return streamed_date is not None and streamed_date == payload_date


def matches_current_expiry(provider, payload_expiry_str):
    manager = runtime_state.FEEDS.get(provider)
    current_expiry = manager.current_expiry if manager is not None else None
    return matches_displayed_expiry(current_expiry, payload_expiry_str, parse_expiry)


async def sync_and_broadcast(provider, message):
    """Coalesce short tick bursts, then merge and broadcast one delta."""
    if not feed_manager._feed_allowed(provider):
        return
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    pending = _PENDING_UPDATES.get(provider)
    if pending is None:
        _PENDING_UPDATES[provider] = {"message": message, "waiters": [future]}
    else:
        pending["message"] = _merge_tick_messages(pending["message"], message)
        pending["waiters"].append(future)
    task = _COALESCE_TASKS.get(provider)
    if task is None or task.done():
        _COALESCE_TASKS[provider] = loop.create_task(_flush_coalesced(provider))
    await future


def _merge_tick_messages(previous, latest):
    """Keep the latest scalar values and union keyed chain-row changes."""
    if not isinstance(previous, dict) or not isinstance(latest, dict):
        return latest
    old_payload = previous.get("payload")
    new_payload = latest.get("payload")
    if not isinstance(old_payload, dict) or not isinstance(new_payload, dict):
        return latest

    payload = {**old_payload, **new_payload}
    old_chain = old_payload.get("chain")
    new_chain = new_payload.get("chain")
    if (isinstance(old_chain, dict) and old_chain.get("_keyed")
            and isinstance(new_chain, dict) and new_chain.get("_keyed")):
        key_field = new_chain.get("_key_field") or old_chain.get("_key_field") or "strike"
        rows = {}
        for row in (*old_chain.get("changed", ()), *new_chain.get("changed", ())):
            if isinstance(row, dict) and key_field in row:
                rows.setdefault(row[key_field], {}).update(row)
        payload["chain"] = {
            **old_chain,
            **new_chain,
            "_keyed": True,
            "_key_field": key_field,
            "changed": list(rows.values()),
        }
    return {**previous, **latest, "payload": payload}


async def _flush_coalesced(provider):
    await asyncio.sleep(_COALESCE_WINDOW_SECONDS)
    pending = _PENDING_UPDATES.pop(provider, None)
    current_task = asyncio.current_task()
    if _COALESCE_TASKS.get(provider) is current_task:
        _COALESCE_TASKS.pop(provider, None)
    if pending is None:
        return
    try:
        if feed_manager._feed_allowed(provider):
            async with runtime_state.MARKET_STREAM_LOCK:
                await _sync_and_broadcast_locked(
                    pending["message"],
                    lambda expiry: matches_current_expiry(provider, expiry),
                )
    except Exception as exc:
        for waiter in pending["waiters"]:
            if not waiter.done():
                waiter.set_exception(exc)
    else:
        for waiter in pending["waiters"]:
            if not waiter.done():
                waiter.set_result(None)
    finally:
        if _COALESCE_TASKS.get(provider) is current_task:
            _COALESCE_TASKS.pop(provider, None)


async def smartapi(message):
    await sync_and_broadcast("SMARTAPI", message)


async def upstox(message):
    await sync_and_broadcast("UPSTOX", message)


async def shoonya(message):
    await sync_and_broadcast("SHOONYA", message)


async def kotak(message):
    await sync_and_broadcast("KOTAK", message)


async def paytm(message):
    await sync_and_broadcast("PAYTM", message)


async def groww(message):
    await sync_and_broadcast("GROWW", message)


async def _sync_and_broadcast_locked(message, matches_expiry):
    if _BROADCAST is None:
        return
    feed_update_applied = False
    try:
        message, feed_update_applied = merge_live_feed_update(
            message,
            runtime_state.LAST_PAYLOAD,
            runtime_state.LAST_SENT,
            matches_expiry,
            price_source=runtime_state.MARKET_SELECTION.price_source,
        )
    except Exception as exc:
        logger.warning(f"state sync failed (broadcasting anyway): {exc}")

    if feed_update_applied and runtime_state.LAST_PAYLOAD is not None:
        runtime_state.LAST_PAYLOAD_AT = datetime.now().astimezone()
    await _BROADCAST(message)

    now_ts = time.monotonic()
    elapsed = now_ts - runtime_state.LAST_PORTFOLIO_BROADCAST_TS
    if elapsed < runtime_state.PORTFOLIO_POLL_SECONDS:
        return
    runtime_state.LAST_PORTFOLIO_BROADCAST_TS = now_ts
    try:
        if _PORTFOLIO_BROADCASTER is not None:
            await _PORTFOLIO_BROADCASTER(runtime_state.LAST_PAYLOAD)
    except Exception as exc:
        logger.warning(
            f"fast-path portfolio broadcast failed: {exc}"
        )
