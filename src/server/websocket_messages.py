"""Inbound dashboard WebSocket control-message routing."""
from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

logger = logging.getLogger(__name__)


class WebSocketMessageRouter:
    """Dispatch control messages through injected application operations."""

    def __init__(
        self,
        *,
        place_order: Callable[[dict], Awaitable[Any]],
        cancel_order: Callable[[str], bool],
        modify_order: Callable[[str, int, float, dict[str, float]], bool],
        broadcast_portfolio: Callable[[dict], Awaitable[Any]],
        build_current_prices: Callable[[Any], dict],
        last_payload: Callable[[], Any],
        start_funds_polling: Callable[[], Any],
        stop_funds_polling: Callable[[], Any],
        control_feed: Callable[[bool], Mapping[str, Any]],
        broadcast_control: Callable[[dict], Awaitable[Any]],
        switch_symbol: Callable[[str, Any], Any] | None = None,
        place_basket: Callable[[dict], Awaitable[Any]] | None = None,
    ):
        self._place_order = place_order
        self._cancel_order = cancel_order
        self._modify_order = modify_order
        self._broadcast_portfolio = broadcast_portfolio
        self._build_current_prices = build_current_prices
        self._last_payload = last_payload
        self._start_funds_polling = start_funds_polling
        self._stop_funds_polling = stop_funds_polling
        self._control_feed = control_feed
        self._broadcast_control = broadcast_control
        self._switch_symbol = switch_symbol
        self._place_basket = place_basket

    async def dispatch(self, data: Mapping[str, Any] | Any) -> None:
        if not isinstance(data, Mapping):
            return
        message_type = data.get("type")
        payload = data.get("payload") or {}

        if message_type == "place_order":
            try:
                result = await self._place_order(payload)
            except Exception as exc:
                logger.error(
                    f"[paper-trading] place_order FAILED: {exc}",
                    exc_info=exc,
                )
                result = {
                    "status": "failed",
                    "reason": str(exc),
                    "client_order_id": payload.get("client_order_id"),
                }
            if result is not None:
                try:
                    await self._broadcast_control({
                        "type": "order_result",
                        "payload": result if isinstance(result, Mapping) else {
                        "status": "failed",
                        "reason": "Order service returned no result",
                        "client_order_id": payload.get("client_order_id"),
                        },
                    })
                except Exception as exc:
                    logger.warning("Could not broadcast order result: %s", exc)
            return

        if message_type == "place_basket":
            if self._place_basket is None:
                result = {
                    "status": "rejected",
                    "reason": "basket submission unavailable",
                    "client_basket_id": payload.get("client_basket_id"),
                }
            else:
                try:
                    result = await self._place_basket(payload)
                except Exception as exc:
                    logger.error(
                        f"[paper-trading] place_basket FAILED: {exc}",
                        exc_info=exc,
                    )
                    result = {
                        "status": "failed",
                        "reason": str(exc),
                        "client_basket_id": payload.get("client_basket_id"),
                    }
            if result is not None:
                try:
                    await self._broadcast_control({
                        "type": "basket_result",
                        "payload": result if isinstance(result, Mapping) else {
                            "status": "failed",
                            "reason": "Basket service returned no result",
                            "client_basket_id": payload.get("client_basket_id"),
                        },
                    })
                except Exception as exc:
                    logger.warning("Could not broadcast basket result: %s", exc)
            return

        if message_type == "cancel_order":
            try:
                order_id = payload.get("order_id")
                if order_id:
                    success = self._cancel_order(order_id)
                    logger.info(
                        f"[paper-trading] CANCEL {order_id}: "
                        f"{'success' if success else 'failed'}"
                    )
                    prices = self._build_current_prices(self._last_payload())
                    await self._broadcast_portfolio(prices)
            except Exception as exc:
                logger.error(f"[paper-trading] cancel_order FAILED: {exc}")
            return

        if message_type == "modify_order":
            try:
                order_id = payload.get("order_id")
                qty_lots = payload.get("qty_lots")
                limit_price = payload.get("limit_price")
                if order_id:
                    prices = self._build_current_prices(self._last_payload())
                    success = self._modify_order(
                        order_id, qty_lots, limit_price, prices
                    )
                    logger.info(
                        f"[paper-trading] MODIFY {order_id}: "
                        f"{'success' if success else 'failed'}"
                    )
                    await self._broadcast_portfolio(prices)
                else:
                    logger.warning("[paper-trading] MODIFY rejected: missing order_id")
            except Exception as exc:
                logger.error(f"[paper-trading] modify_order FAILED: {exc}")
            return

        if message_type == "refresh_portfolio":
            prices = self._build_current_prices(self._last_payload())
            await self._broadcast_portfolio(prices)
            return

        if message_type == "toggle_live_mode":
            if bool(payload.get("enabled")):
                self._start_funds_polling()
            else:
                self._stop_funds_polling()
            return

        if message_type == "switch_symbol":
            symbol = str(payload.get("symbol") or "").strip().upper()
            expiry = payload.get("expiry")
            if not symbol or self._switch_symbol is None:
                await self._broadcast_control({
                    "type": "control_error",
                    "action": "switch_symbol",
                    "symbol": symbol,
                    "error": "symbol_switch_unavailable" if self._switch_symbol is None else "missing_symbol",
                })
                return
            try:
                result = self._switch_symbol(symbol, expiry)
            except Exception as exc:
                logger.warning("symbol switch failed: %s", exc)
                await self._broadcast_control({
                    "type": "control_error",
                    "action": "switch_symbol",
                    "symbol": symbol,
                    "error": "symbol_switch_failed",
                })
                return
            await self._broadcast_control({
                "type": "control_ack",
                "action": "switch_symbol",
                "symbol": symbol,
                "result": result,
            })
            return

        if message_type == "control_feed":
            result = self._control_feed(bool(payload.get("enabled")))
            await self._broadcast_control({"type": "feedControl", "payload": result})
