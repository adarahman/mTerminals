"""Read-only coverage checks for protective stop orders on broker positions."""
from __future__ import annotations

from typing import Any, Mapping, Sequence

_PRODUCT_ALIASES = {
    "I": "INTRADAY", "MIS": "INTRADAY", "INTRADAY": "INTRADAY",
    "D": "DELIVERY", "CNC": "DELIVERY", "DELIVERY": "DELIVERY",
    "NRML": "CARRYFORWARD", "CARRYFORWARD": "CARRYFORWARD",
    "MTF": "MARGIN", "MARGIN": "MARGIN",
}
_ACTIVE_STATUSES = {
    "open", "pending", "trigger pending", "trigger_pending",
    "put order req received", "validation pending", "modify pending",
}
_STOP_TYPES = {"sl", "sl-m", "stoploss_limit", "stoploss_market", "stop_limit", "stop_market"}


def _number(value) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _product(value) -> str | None:
    return _PRODUCT_ALIASES.get(str(value or "").strip().upper())


def protective_exit_coverage(
    position: Mapping[str, Any],
    orders: Sequence[Mapping[str, Any]] | None,
    *,
    order_book_available: bool,
) -> dict[str, Any]:
    """Report matching active stop quantity; never infer protection from LTP orders."""
    qty = _number(position.get("qty"))
    symbol = str(position.get("symbol") or "").strip().upper()
    product = _product(position.get("product"))
    if not order_book_available or orders is None:
        return {"status": "unverified", "protected_qty": None, "unprotected_qty": None}
    if not symbol or not product or qty is None or qty == 0:
        return {"status": "unverified", "protected_qty": None, "unprotected_qty": None}

    exit_side = "SELL" if qty > 0 else "BUY"
    covered = 0
    for order in orders:
        if not isinstance(order, Mapping):
            continue
        order_symbol = str(order.get("tradingsymbol") or order.get("symbol") or "").strip().upper()
        order_product = _product(order.get("producttype") or order.get("product_type") or order.get("product"))
        side = str(order.get("transactiontype") or order.get("transaction_type") or "").strip().upper()
        status = str(order.get("orderstatus") or order.get("status") or "").strip().lower().replace("_", " ")
        order_type = str(order.get("ordertype") or order.get("order_type") or "").strip().lower().replace(" ", "_")
        if order_symbol != symbol or order_product != product or side != exit_side:
            continue
        if status not in _ACTIVE_STATUSES or order_type not in _STOP_TYPES:
            continue
        total = _number(order.get("quantity") or order.get("qty"))
        filled = _number(order.get("filledshares") or order.get("filled_qty")) or 0
        remaining_raw = order.get("unfilledshares")
        remaining = _number(remaining_raw) if remaining_raw not in (None, "") else (
            max(0, total - filled) if total is not None else None
        )
        if remaining is None:
            return {"status": "unverified", "protected_qty": None, "unprotected_qty": None}
        covered += max(0, remaining)

    open_qty = abs(qty)
    protected = min(open_qty, covered)
    unprotected = max(0, open_qty - protected)
    status = "covered" if unprotected == 0 else "partial" if protected else "unprotected"
    return {
        "status": status,
        "protected_qty": protected,
        "unprotected_qty": unprotected,
    }
