"""Server-side gate for real-money order submission.

Owns every mechanical check between "the dashboard asked for a live order"
and "the broker adapter's place_order() was called":

- intent parsing/coercion and validation (the browser is untrusted input);
- LIVE_TRADING_ENABLED (restart-only master switch, deliberately not
  toggleable mid-session);
- the kill-switch file (instant, checked on every order, no restart);
- per-order lot ceiling and the sliding per-minute rate cap;
- idempotent submission keyed by client_order_id (collapses retries; the
  broker order tag carries the same identity for post-hoc recovery);
- a per-event-loop asyncio gate serializing the position read, the
  projected-exposure check, and the submission — locking only place_order
  leaves a TOCTOU window where two requests both observe the same position
  book and independently clear the exposure cap.

Rejection policy is fail-closed: any malformed field, unresolvable
instrument, or unverified lot size rejects the live order. Nothing here ever
guesses quantities — a wrong lot size on the live path means submitting the
WRONG QUANTITY to the real exchange, so there is exactly one source of truth
(paper_trading.LOT_SIZES) and no silent fallback.
"""

from __future__ import annotations

import asyncio
import os
from typing import Callable, Optional

from market.instruments import instrument_from_execution_resolution
from risk.account_guard import (
    pnl_from_positions,
    projected_open_lots_for_basket,
    projected_open_lots_from_positions,
)
from server.live_order_controls import LiveOrderControls
from server.order_intent import (
    BasketIntent,
    OrderIntent,
    order_basket_legs_hedge_first,
)


def split_order_lots(qty_lots: int, slice_lots: int | None) -> list[int]:
    """Split `qty_lots` into chunks of at most `slice_lots` lots."""
    if slice_lots is None or slice_lots <= 0 or qty_lots <= slice_lots:
        return [qty_lots]
    chunks: list[int] = []
    remaining = qty_lots
    while remaining > 0:
        step = min(remaining, slice_lots)
        chunks.append(step)
        remaining -= step
    return chunks


def _child_client_order_id(base_id: str, index: int) -> str:
    """Derive a deterministic 8-20 char alphanumeric child order id."""
    suffix = f"s{index:02d}"
    prefix = base_id[: 20 - len(suffix)]
    candidate = f"{prefix}{suffix}"
    if len(candidate) < 8:
        candidate = candidate.ljust(8, "0")
    return candidate[:20]


class LiveOrderGateway:
    """Mechanics of live submission; flow/I-O (broadcasts) stay with the
    coordinator via the injected callbacks."""

    def __init__(
        self,
        *,
        enabled: bool,
        kill_switch_file: str,
        max_lots_per_order: int,
        max_orders_per_minute: int,
        lot_sizes: dict,
        account_guard,
        position_reconciler,
        resolve_token: Callable,
        place_order: Callable,
        get_positions: Callable,
        get_order_book: Callable,
        order_store,
        max_slice_lots: int | None = None,
        results_max: int = 500,
        log: Callable[[str], None] = print,
    ) -> None:
        self.enabled = enabled
        self.kill_switch_file = kill_switch_file
        self.max_lots_per_order = max_lots_per_order
        self.max_orders_per_minute = max_orders_per_minute
        self.max_auto_orders_per_minute = max(
            1, int(os.environ.get("AUTO_MAX_ORDERS_PER_MINUTE", "1"))
        )
        self.max_slice_lots = max_slice_lots if (max_slice_lots and max_slice_lots > 0) else None
        self._lot_sizes = lot_sizes
        self._guard = account_guard
        self._reconciler = position_reconciler
        self._resolve_token = resolve_token
        # Retained as a patchable broker boundary for tests and runtime adapters.
        self._place_order = place_order
        self._get_positions = get_positions
        self._get_order_book = get_order_book
        self._log = log
        self._controls = LiveOrderControls(
            place_order=lambda *args, **kwargs: self._place_order(*args, **kwargs),
            order_store=order_store,
            results_max=results_max,
        )

    # ── primitives ───────────────────────────────────────────────────
    def kill_switch_active(self) -> bool:
        return os.path.exists(self.kill_switch_file)

    def exit_only(self) -> bool:
        """True when the loss guard is the only thing stopping orders, so
        closing orders may pass. A manual or reconciliation kill switch
        still blocks everything."""
        if not self.enabled or not self._guard.is_tripped()[0]:
            return False
        try:
            with open(self.kill_switch_file, encoding="utf-8") as handle:
                return handle.read().startswith("auto-tripped by account_guard:")
        except FileNotFoundError:
            return True
        except (OSError, UnicodeError):
            return False

    def _only_reduces(self, intent: OrderIntent, tradingsymbol: str) -> bool:
        """True if this order, plus orders already pending on the same side,
        cannot exceed the open INTRADAY position. Fails closed."""
        sign = 1 if intent.side == "BUY" else -1
        try:
            net = sum(
                int(float(row["netqty"]))
                for row in self._get_positions()
                if row.get("tradingsymbol") == tradingsymbol
                and row.get("producttype") == "INTRADAY"
            )
            pending = 0
            for row in self._get_order_book():
                status = str(row.get("orderstatus") or "").strip().lower()
                if (
                    row.get("tradingsymbol") == tradingsymbol
                    and row.get("transactiontype") == intent.side
                    and status not in ("complete", "rejected", "cancelled")
                ):
                    pending += int(float(row.get("unfilledshares") or row["quantity"]))
            quantity = intent.qty_lots * int(self._lot_sizes[intent.symbol])
        except Exception as exc:
            self._log(f"[live-trading] could not verify a closing order: {exc}")
            return False
        return net * sign < 0 and quantity + pending <= abs(net)

    def rate_limit_allows(self, count: int = 1, *, auto: bool = False) -> bool:
        """Sliding 60s window cap, independent of the broker's own quota —
        a tighter self-imposed ceiling limiting the blast radius of a
        runaway client/bug, not an attempt to maximize throughput."""
        return self._controls.rate_limit_allows(
            self.max_orders_per_minute,
            count=count,
            auto=auto,
            auto_maximum=self.max_auto_orders_per_minute,
        )

    def completed_order(self, client_order_id):
        """A previously completed live submission, if any."""
        return self._controls.completed_order(client_order_id)

    def submit_idempotent(self, client_order_id, *args, **kwargs):
        """Serialize submissions and collapse retries by client ID."""
        return self._controls.submit_idempotent(client_order_id, *args, **kwargs)

    def order_gate(self) -> asyncio.Lock:
        """One live-order critical section per event loop. Tests create
        multiple short-lived loops, so the lock is recreated when the
        active loop changes."""
        return self._controls.order_gate()

    # ── the live path ────────────────────────────────────────────────
    def _identity_check(self, client_order_id):
        """Returns (duplicate_order_id_or_None, rejection_reason_or_None)."""
        if (
            not isinstance(client_order_id, str)
            or not 8 <= len(client_order_id) <= 20
            or not client_order_id.isalnum()
        ):
            return None, "live orders require an 8-20 character alphanumeric client_order_id"
        return self.completed_order(client_order_id), None

    def _slice_plan(self, intent: OrderIntent) -> list[int]:
        slice_cap = intent.slice_lots if intent.slice_lots is not None else self.max_slice_lots
        return split_order_lots(intent.qty_lots, slice_cap)

    def _policy_rejection(
        self, intent: OrderIntent, *, rate_limit_count: int = 1,
        closing: bool = False,
    ) -> Optional[str]:
        if not self.enabled:
            return "live trading disabled on server"
        if self.kill_switch_active() and not closing:
            return "live trading kill switch active"
        if not 1 <= intent.qty_lots <= self.max_lots_per_order:
            return (
                f"qty_lots {intent.qty_lots} outside allowed range "
                f"(1-{self.max_lots_per_order})"
            )
        is_auto = bool(intent.raw.get("auto_executor"))
        if rate_limit_count > 0 and not self.rate_limit_allows(
            count=rate_limit_count, auto=is_auto
        ):
            limit = self.max_auto_orders_per_minute if is_auto else self.max_orders_per_minute
            label = "automated " if is_auto else ""
            return f"{label}rate limit exceeded ({limit}/min)"
        # LOT_SIZES is a dict-like resolver: indexing an unseen symbol
        # asks the current broker instrument master for its lot size and
        # caches the verified result. Membership checks bypass __missing__
        # on dict subclasses, which made valid MCX symbols look unknown
        # and rejected them before the broker was ever called.
        if intent.instrument_type == "EQ":
            lot_size = 1
        else:
            try:
                lot_size = int(self._lot_sizes[intent.symbol])
                if lot_size <= 0:
                    raise ValueError("lot size must be positive")
                self._lot_sizes[intent.symbol] = lot_size
            except (KeyError, TypeError, ValueError, RuntimeError):
                return f"no verified lot size for {intent.symbol} — refusing to guess on a live order"
        tripped, trip_reason = self._guard.is_tripped()
        if tripped and not closing:
            return f"account risk guard tripped: {trip_reason}"
        return None

    def _resolve_instrument(self, intent: OrderIntent) -> tuple[object | None, str | None]:
        resolved = self._resolve_token(
            intent.symbol, intent.instrument_type, intent.expiry, intent.strike
        )
        if resolved is None:
            return None, (
                f"could not resolve instrument token for {intent.symbol} "
                f"{intent.expiry} {intent.strike}{intent.instrument_type}"
            )
        try:
            instrument = instrument_from_execution_resolution(
                intent.symbol,
                intent.instrument_type,
                intent.expiry,
                intent.strike,
                resolved,
            )
        except ValueError as exc:
            return None, f"invalid instrument resolution: {exc}"
        return instrument, None

    def _submit_chunks(
        self,
        *,
        intent: OrderIntent,
        instrument,
        chunks: list[int],
        base_client_order_id: str,
    ) -> dict:
        lot_size = self._lot_sizes[intent.symbol]
        exchange = instrument.exchange.value
        tradingsymbol = instrument.trading_symbol
        symboltoken = instrument.token
        transaction_type = "BUY" if intent.side == "BUY" else "SELL"

        submit_kwargs: dict[str, object] = {
            "order_type": intent.order_type,
            "price": intent.limit_price or 0.0,
        }
        if intent.product_type is not None:
            submit_kwargs["product_type"] = intent.product_type
        if intent.order_type in ("SL", "SL-M") and intent.trigger_price is not None:
            submit_kwargs["trigger_price"] = intent.trigger_price

        if len(chunks) == 1:
            quantity = chunks[0] * lot_size
            try:
                order_id, duplicate = self.submit_idempotent(
                    base_client_order_id,
                    tradingsymbol,
                    symboltoken,
                    exchange,
                    transaction_type,
                    quantity,
                    **submit_kwargs,
                )
                self._log(
                    f"[live-trading] PLACED: {tradingsymbol} {transaction_type} "
                    f"{quantity} qty (order_id={order_id})"
                )
                return {
                    "status": "placed",
                    "order_id": order_id,
                    "client_order_id": base_client_order_id,
                    "duplicate": duplicate,
                }
            except Exception as e:
                self._log(
                    f"[live-trading] FAILED: {tradingsymbol} {transaction_type} "
                    f"{quantity} — {e}"
                )
                return {"status": "failed", "reason": str(e)}

        order_ids: list[str] = []
        slices: list[dict] = []
        filled_lots = 0
        for idx, chunk_lots in enumerate(chunks):
            child_id = _child_client_order_id(base_client_order_id, idx)
            quantity = chunk_lots * lot_size
            try:
                order_id, duplicate = self.submit_idempotent(
                    child_id,
                    tradingsymbol,
                    symboltoken,
                    exchange,
                    transaction_type,
                    quantity,
                    **submit_kwargs,
                )
                order_ids.append(order_id)
                filled_lots += chunk_lots
                slices.append({
                    "slice": idx + 1,
                    "qty_lots": chunk_lots,
                    "quantity": quantity,
                    "client_order_id": child_id,
                    "order_id": order_id,
                    "duplicate": duplicate,
                    "status": "placed",
                })
                self._log(
                    f"[live-trading] PLACED SLICE {idx + 1}/{len(chunks)}: "
                    f"{tradingsymbol} {transaction_type} {quantity} qty (order_id={order_id})"
                )
            except Exception as e:
                self._log(
                    f"[live-trading] SLICE {idx + 1}/{len(chunks)} FAILED: "
                    f"{tradingsymbol} {transaction_type} {quantity} — {e}"
                )
                slices.append({
                    "slice": idx + 1,
                    "qty_lots": chunk_lots,
                    "quantity": quantity,
                    "client_order_id": child_id,
                    "status": "failed",
                    "reason": str(e),
                })
                return {
                    "status": "partial" if order_ids else "failed",
                    "reason": str(e),
                    "order_id": order_ids[0] if order_ids else None,
                    "order_ids": order_ids,
                    "client_order_id": base_client_order_id,
                    "filled_lots": filled_lots,
                    "requested_lots": intent.qty_lots,
                    "slices": slices,
                }
        return {
            "status": "placed",
            "order_id": order_ids[0],
            "order_ids": order_ids,
            "client_order_id": base_client_order_id,
            "duplicate": all(s["duplicate"] for s in slices),
            "filled_lots": filled_lots,
            "requested_lots": intent.qty_lots,
            "slices": slices,
        }

    def _check_loss_limit(self, positions) -> str | None:
        """Re-evaluate the daily loss limit on a fresh position book."""
        pnl = pnl_from_positions(positions)
        if pnl is None:
            return "could not verify current P&L"
        self._guard.update_pnl(pnl, count_drawdown=False)
        return None

    async def place_live_order(
        self,
        intent: OrderIntent,
        current_prices: dict,
        *,
        broadcast_portfolio: Callable,
        broadcast_alert: Callable,
    ) -> dict:
        """Full live pre-trade check chain + idempotent submission.

        Returns a {"status": ...} dict on EVERY path so callers (notably
        the auto-executor bridge) can tell a rejection from a placement."""
        symbol, side, qty_lots = intent.symbol, intent.side, intent.qty_lots
        client_order_id = intent.client_order_id

        duplicate, reason = self._identity_check(client_order_id)
        if duplicate is not None:
            await broadcast_portfolio(current_prices)
            return {
                "status": "placed",
                "order_id": duplicate,
                "client_order_id": client_order_id,
                "duplicate": True,
            }
        chunks = self._slice_plan(intent)
        closing = False
        if reason is None and self.exit_only():
            instrument, _ = self._resolve_instrument(intent)
            if instrument is not None:
                closing = await asyncio.to_thread(
                    self._only_reduces, intent, instrument.trading_symbol
                )
        if reason is None:
            reason = self._policy_rejection(
                intent, rate_limit_count=len(chunks), closing=closing
            )
        if reason is not None:
            self._log(
                f"[live-trading] REJECTED: {reason} — {symbol} {side} {qty_lots} lot(s)"
            )
            await broadcast_portfolio(current_prices)
            return {"status": "rejected", "reason": reason}

        instrument, resolve_reason = self._resolve_instrument(intent)
        if resolve_reason is not None:
            self._log(f"[live-trading] REJECTED: {resolve_reason}")
            await broadcast_portfolio(current_prices)
            return {"status": "rejected", "reason": resolve_reason}

        tradingsymbol = instrument.trading_symbol
        quantity = qty_lots * self._lot_sizes[symbol]
        transaction_type = "BUY" if side == "BUY" else "SELL"

        # Exposure after applying this exact signed order: permits
        # risk-reducing closes while failing closed on an incomplete
        # position book. The caller's gate keeps this read/check atomic
        # with the submission below.
        try:
            live_positions = await asyncio.to_thread(self._get_positions)
            pnl_reason = self._check_loss_limit(live_positions)
            if intent.raw.get("auto_executor") and any(
                str(row.get("tradingsymbol") or "").strip().upper()
                == str(tradingsymbol).strip().upper()
                and self._position_net_quantity(row) != 0
                for row in live_positions
                if isinstance(row, dict)
            ):
                await broadcast_portfolio(current_prices)
                return {
                    "status": "rejected",
                    "reason": "auto-entry blocked: this contract already has an open broker position",
                }
            projected_open_lots = None if pnl_reason else projected_open_lots_from_positions(
                live_positions,
                self._lot_sizes,
                tradingsymbol,
                transaction_type,
                quantity,
            )
        except Exception as e:
            self._log(
                f"[account_guard] could not fetch position book for exposure check: {e}"
            )
            projected_open_lots = None
        allowed, exposure_reason = (
            (True, None) if closing
            else self._guard.check_new_order(0, projected_open_lots)
        )
        if not allowed:
            self._log(
                f"[live-trading] REJECTED: {exposure_reason} — {symbol} {side} {qty_lots} lot(s)"
            )
            await broadcast_portfolio(current_prices)
            return {"status": "rejected", "reason": exposure_reason}

        try:
            result = await asyncio.to_thread(
                self._submit_chunks,
                intent=intent,
                instrument=instrument,
                chunks=chunks,
                base_client_order_id=client_order_id,
            )
        finally:
            await self._post_fill(broadcast_portfolio, broadcast_alert, current_prices)
        return result

    @staticmethod
    def _position_net_quantity(row: dict) -> int | None:
        value = row.get("netqty", row.get("netQty", row.get("quantity", 0)))
        try:
            return int(float(value or 0))
        except (TypeError, ValueError):
            return None

    async def place_live_basket(
        self,
        basket: BasketIntent,
        current_prices: dict,
        *,
        broadcast_portfolio: Callable,
        broadcast_alert: Callable,
    ) -> dict:
        """Execute a multi-leg live basket hedge-first (BUY legs before SELL).

        Validates every leg's identity, policy, token, rate limit, and
        combined basket exposure BEFORE sending leg 1. If a hedge/earlier
        leg fails, remaining legs are aborted so short legs are never left
        naked.
        """
        ordered_legs = (
            order_basket_legs_hedge_first(basket.legs)
            if basket.hedge_first
            else basket.legs
        )
        leg_plans: list[tuple[OrderIntent, object, list[int]]] = []
        total_slices = 0
        for leg in ordered_legs:
            _, id_err = self._identity_check(leg.client_order_id)
            if id_err is not None:
                await broadcast_portfolio(current_prices)
                return {"status": "rejected", "reason": id_err}
            chunks = self._slice_plan(leg)
            total_slices += len(chunks)
            leg_plans.append((leg, None, chunks))

        # Check server-level policy & consume rate limit for all legs upfront.
        for idx, (leg, _, chunks) in enumerate(leg_plans):
            reason = self._policy_rejection(
                leg, rate_limit_count=total_slices if idx == 0 else 0
            )
            if reason is not None:
                self._log(f"[live-basket] REJECTED leg {idx + 1}: {reason}")
                await broadcast_portfolio(current_prices)
                return {"status": "rejected", "reason": reason}

        resolved_plans: list[tuple[OrderIntent, object, list[int]]] = []
        basket_exposure_orders: list[tuple[str, str, int]] = []
        for leg, _, chunks in leg_plans:
            instrument, resolve_reason = self._resolve_instrument(leg)
            if resolve_reason is not None:
                self._log(f"[live-basket] REJECTED: {resolve_reason}")
                await broadcast_portfolio(current_prices)
                return {"status": "rejected", "reason": resolve_reason}
            qty_units = leg.qty_lots * self._lot_sizes[leg.symbol]
            basket_exposure_orders.append(
                (instrument.trading_symbol, leg.side, qty_units)
            )
            resolved_plans.append((leg, instrument, chunks))

        try:
            live_positions = await asyncio.to_thread(self._get_positions)
            pnl_reason = self._check_loss_limit(live_positions)
            projected_open_lots = None if pnl_reason else projected_open_lots_for_basket(
                live_positions,
                self._lot_sizes,
                basket_exposure_orders,
            )
        except Exception as e:
            self._log(
                f"[account_guard] could not fetch position book for basket exposure check: {e}"
            )
            projected_open_lots = None
        allowed, exposure_reason = self._guard.check_new_order(0, projected_open_lots)
        if not allowed:
            self._log(f"[live-basket] REJECTED: {exposure_reason}")
            await broadcast_portfolio(current_prices)
            return {"status": "rejected", "reason": exposure_reason}

        leg_results: list[dict] = []
        aborted = False
        try:
            for idx, (leg, instrument, chunks) in enumerate(resolved_plans):
                leg_res = await asyncio.to_thread(
                    self._submit_chunks,
                    intent=leg,
                    instrument=instrument,
                    chunks=chunks,
                    base_client_order_id=leg.client_order_id,
                )
                leg_results.append({
                    "leg": idx + 1,
                    "symbol": leg.symbol,
                    "side": leg.side,
                    "strike": leg.strike,
                    "instrument_type": leg.instrument_type,
                    "qty_lots": leg.qty_lots,
                    **leg_res,
                })
                if leg_res.get("status") != "placed":
                    aborted = True
                    remaining = len(resolved_plans) - (idx + 1)
                    if remaining > 0:
                        self._log(
                            f"[live-basket] ABORTED remaining {remaining} leg(s) after "
                            f"leg {idx + 1} ({leg.side} {leg.symbol}) failed"
                        )
                    break
        finally:
            await self._post_fill(broadcast_portfolio, broadcast_alert, current_prices)

        if aborted:
            any_placed = any(r.get("status") == "placed" for r in leg_results)
            return {
                "status": "partial" if any_placed else "failed",
                "reason": leg_results[-1].get("reason") or "basket leg failed",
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
            "order_id": leg_results[0].get("order_id") if leg_results else None,
        }

    async def _post_fill(self, broadcast_portfolio, broadcast_alert, current_prices):
        """Refresh the guard's daily P&L, run a fast post-fill
        reconciliation (the periodic sweep is the real safety net; this is
        the quicker check right after our own action), re-broadcast."""
        post_fill_positions = None
        try:
            post_fill_positions = await asyncio.to_thread(self._get_positions)
            self._guard.update_pnl(pnl_from_positions(post_fill_positions))
        except Exception as e:
            self._log(f"[account_guard] could not refresh daily P&L after order: {e}")
        if post_fill_positions is not None:
            try:
                post_fill_orders = await asyncio.to_thread(self._get_order_book)
                post_fill_result = self._reconciler.check(
                    post_fill_orders, post_fill_positions, self._lot_sizes
                )
                await broadcast_alert(post_fill_result, source="post_fill")
            except Exception as e:
                self._log(f"[position_reconciler] could not run post-fill check: {e}")
        await broadcast_portfolio(current_prices)
