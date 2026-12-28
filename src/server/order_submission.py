"""Manual and automated order submission orchestration."""

from __future__ import annotations

import asyncio
from datetime import datetime
import inspect
import uuid
from collections.abc import Awaitable, Callable

from execution.paper_trading import _lookup_price, _normalize_dash_expiry
from server.order_intent import (
    OrderIntent,
    order_basket_legs_hedge_first,
    parse_basket_intent,
    parse_order_intent,
    validate_basket_intent,
    validate_order_intent,
)


class OrderSubmissionService:
    """Route validated intents through live or paper execution."""

    def __init__(
        self,
        *,
        live_orders,
        paper_engine,
        price_book,
        portfolio_broadcast: Callable[[dict], Awaitable[None]],
        reconciliation_alert: Callable[[object, str], Awaitable[None]],
        last_payload: Callable[[], dict | None],
        instrument_key: Callable[..., str],
        report: Callable[[str], None] = print,
        client_order_id: Callable[[], str] | None = None,
    ) -> None:
        self._live_orders = live_orders
        self._paper_engine = paper_engine
        self._price_book = price_book
        self._portfolio_broadcast = portfolio_broadcast
        self._reconciliation_alert = reconciliation_alert
        self._last_payload = last_payload
        self._instrument_key = instrument_key
        self._report = report
        self._client_order_id = client_order_id or (
            lambda: "a" + uuid.uuid4().hex[:19]
        )

    async def _submit_paper_intent(
        self, intent: OrderIntent, current_prices: dict
    ) -> dict:
        key = self._instrument_key(
            intent.symbol,
            intent.expiry,
            intent.strike,
            intent.instrument_type,
        )
        current_ltp = _lookup_price(
            current_prices,
            instrument_key=key,
            symbol=intent.symbol,
            expiry=intent.expiry,
            strike=intent.strike,
            instrument_type=intent.instrument_type,
        )
        if current_ltp is None and intent.instrument_type == "EQ":
            # Cash equity spot prices are cached under the underlying INDEX key.
            current_ltp = _lookup_price(
                current_prices,
                instrument_key=self._instrument_key(intent.symbol, "", None, "INDEX"),
                symbol=intent.symbol,
                expiry="",
                strike=None,
                instrument_type="INDEX",
            )
        is_commodity = intent.symbol in await asyncio.to_thread(self._commodity_symbols)
        if current_ltp is None and is_commodity:
            current_ltp = await self._commodity_ltp(intent)
        spot_price = _lookup_price(
            current_prices,
            instrument_key=self._instrument_key(intent.symbol, "", None, "INDEX"),
            symbol=intent.symbol,
            expiry="",
            strike=None,
            instrument_type="INDEX",
        )
        if spot_price is None and is_commodity:
            spot_price = _lookup_price(
                current_prices,
                instrument_key=self._instrument_key(intent.symbol, intent.expiry, None, "FUT"),
                symbol=intent.symbol,
                expiry=intent.expiry,
                strike=None,
                instrument_type="FUT",
            )
        order_kwargs = {
            "instrument_type": intent.instrument_type,
            "expiry": intent.expiry,
            "strike": intent.strike,
            "order_type": intent.order_type,
            "limit_price": intent.limit_price,
            "current_ltp": current_ltp,
            "client_order_id": intent.client_order_id,
        }
        if spot_price is not None:
            order_kwargs["spot_price"] = spot_price
        order = self._paper_engine.place_order(
            intent.symbol,
            intent.side,
            intent.qty_lots,
            **order_kwargs,
        )
        displayed_price = (
            order.fill_price if order.fill_price is not None else intent.limit_price
        )
        self._report(
            f"[paper-trading] {order.status}: {intent.symbol} {intent.side} "
            f"{intent.qty_lots} lot(s) {intent.instrument_type} {intent.expiry} "
            f"{intent.strike} "
            f"@ {displayed_price}"
            + (f" — {order.reject_reason}" if order.reject_reason else "")
        )
        await self._portfolio_broadcast(current_prices)
        return {
            "status": order.status,
            "reason": order.reject_reason,
            "order_id": getattr(order, "id", None),
            "client_order_id": getattr(
                order, "client_order_id", intent.client_order_id
            ),
        }

    async def handle(self, payload, _live_gate_acquired: bool = False) -> dict:
        intent = parse_order_intent(payload)
        validation_reason = validate_order_intent(intent)
        current_prices = self._price_book.build(self._last_payload())
        if validation_reason:
            self._report(f"[order] REJECTED malformed intent: {validation_reason}")
            await self._portfolio_broadcast(current_prices)
            return {
                "status": "rejected",
                "reason": validation_reason,
                "client_order_id": payload.get("client_order_id"),
            }

        if intent.wants_live and not _live_gate_acquired:
            async with self._live_orders.order_gate():
                return await self.handle(payload, _live_gate_acquired=True)

        if intent.wants_live:
            result = await self._live_orders.place_live_order(
                intent,
                current_prices,
                broadcast_portfolio=self._portfolio_broadcast,
                broadcast_alert=self._reconciliation_alert,
            )
            # The browser matches asynchronous broker results to the pending
            # order by this ID. Several policy and preflight rejection paths
            # used to omit it, making a rejected live order look like it hung.
            if isinstance(result, dict):
                result.setdefault("client_order_id", intent.client_order_id)
            return result

        return await self._submit_paper_intent(intent, current_prices)

    async def handle_basket(self, payload, _live_gate_acquired: bool = False) -> dict:
        """Execute a multi-leg basket in hedge-first (BUY before SELL) order."""
        basket = parse_basket_intent(payload if isinstance(payload, dict) else {})
        validation_reason = validate_basket_intent(basket)
        current_prices = self._price_book.build(self._last_payload())
        if validation_reason:
            self._report(f"[basket] REJECTED malformed basket: {validation_reason}")
            await self._portfolio_broadcast(current_prices)
            return {
                "status": "rejected",
                "reason": validation_reason,
                "client_basket_id": basket.client_basket_id,
            }

        if basket.wants_live and not _live_gate_acquired:
            async with self._live_orders.order_gate():
                return await self.handle_basket(payload, _live_gate_acquired=True)

        if basket.wants_live:
            result = await self._live_orders.place_live_basket(
                basket,
                current_prices,
                broadcast_portfolio=self._portfolio_broadcast,
                broadcast_alert=self._reconciliation_alert,
            )
            if isinstance(result, dict):
                result.setdefault("client_basket_id", basket.client_basket_id)
            return result

        ordered_legs = (
            order_basket_legs_hedge_first(basket.legs)
            if basket.hedge_first
            else basket.legs
        )
        leg_results: list[dict] = []
        for idx, leg in enumerate(ordered_legs):
            res = await self._submit_paper_intent(leg, current_prices)
            leg_results.append({
                "leg": idx + 1,
                "symbol": leg.symbol,
                "side": leg.side,
                "strike": leg.strike,
                "instrument_type": leg.instrument_type,
                "qty_lots": leg.qty_lots,
                **res,
            })
            if res.get("status") == "REJECTED":
                any_filled = any(r.get("status") in ("FILLED", "PENDING") for r in leg_results)
                return {
                    "status": "partial" if any_filled else "rejected",
                    "reason": res.get("reason") or "paper basket leg rejected",
                    "aborted": True,
                    "hedge_first": basket.hedge_first,
                    "client_basket_id": basket.client_basket_id,
                    "legs": leg_results,
                }
        return {
            "status": "placed",
            "hedge_first": basket.hedge_first,
            "client_basket_id": basket.client_basket_id,
            "legs": leg_results,
        }

    @staticmethod
    def _commodity_symbols():
        from brokers.smartapi.instruments import get_commodity_underlyings
        return get_commodity_underlyings()

    @staticmethod
    def _compact_expiry(expiry: str) -> str:
        text = (expiry or "").strip()
        for fmt in ("%d-%b-%Y", "%d%b%Y", "%Y-%m-%d"):
            try:
                return datetime.strptime(text, fmt).strftime("%d%b%Y").upper()
            except ValueError:
                continue
        return text.upper()

    @staticmethod
    def _extract_commodity_option_ltp(rows, strike: float | None, option_type: str):
        if strike is None:
            return None
        target_strike = float(strike)
        side = str(option_type or "").strip().upper()
        for item in rows or []:
            if not isinstance(item, dict):
                continue
            try:
                item_strike = float(item.get("strike"))
            except (TypeError, ValueError):
                continue
            if abs(item_strike - target_strike) >= 1e-6:
                continue
            item_type = str(item.get("type") or "").strip().upper()
            if item_type == side:
                if item.get("ltp") is not None:
                    return item.get("ltp")
            if not item_type:
                flat_key = "ceLTP" if side == "CE" else "peLTP"
                if item.get(flat_key) is not None:
                    return item.get(flat_key)
                nested_key = "call" if side == "CE" else "put"
                nested = item.get(nested_key)
                if isinstance(nested, dict) and nested.get("ltp") is not None:
                    return nested.get("ltp")
        return None

    @classmethod
    async def _commodity_ltp(cls, intent):
        try:
            from brokers.market_data_registry import market_data
            get_future = getattr(market_data, "get_commodity_futures_quote", None)
            if not callable(get_future):
                return None
            try:
                supports_which = "which" in inspect.signature(get_future).parameters
            except (TypeError, ValueError):
                supports_which = False
            if intent.instrument_type == "FUT":
                target_expiry = _normalize_dash_expiry(intent.expiry)
                slots = ("NEAR", "NEXT", "FAR") if (target_expiry and supports_which) else ("NEAR",)
                fallback_ltp = None
                for slot in slots:
                    future = await asyncio.to_thread(
                        (lambda s=slot: get_future(intent.symbol, which=s))
                        if supports_which and slot != "NEAR"
                        else (lambda: get_future(intent.symbol))
                    )
                    if not future:
                        continue
                    if fallback_ltp is None:
                        fallback_ltp = future.get("LTP")
                    future_expiry = _normalize_dash_expiry(str(future.get("Expiry") or ""))
                    if not target_expiry or (future_expiry and future_expiry == target_expiry):
                        return future.get("LTP")
                return fallback_ltp
            get_chain = getattr(market_data, "get_commodity_option_chain", None)
            if not callable(get_chain):
                return None
            compact_expiry = cls._compact_expiry(intent.expiry)
            chain = await asyncio.to_thread(get_chain, intent.symbol, compact_expiry)
            if not chain and compact_expiry != intent.expiry:
                chain = await asyncio.to_thread(get_chain, intent.symbol, intent.expiry)
            rows = (chain or {}).get("rows") or []
            return cls._extract_commodity_option_ltp(rows, intent.strike, intent.instrument_type)
        except Exception:
            return None

    async def submit_auto(
        self,
        symbol,
        instrument_type,
        expiry,
        strike,
        side,
        qty_lots,
    ) -> dict:
        result = await self.handle(
            {
                "symbol": symbol,
                "instrument_type": instrument_type,
                "expiry": expiry,
                "strike": strike,
                "side": side,
                "order_type": "MARKET",
                "qty_lots": qty_lots,
                "auto_executor": True,
                "client_order_id": self._client_order_id(),
                "live": True,
                "confirmed": True,
            }
        )
        status = (result or {}).get("status")
        if status == "rejected":
            return result
        if status != "placed":
            reason = (result or {}).get("reason") or (
                f"unexpected status {status!r} from order submission"
            )
            raise RuntimeError(reason)
        return result
