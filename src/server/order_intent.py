"""Parsing and validation for untrusted order-submission payloads."""
from __future__ import annotations

from dataclasses import dataclass
import numpy as np


@dataclass(frozen=True)
class OrderIntent:
    symbol: str
    instrument_type: str
    expiry: str
    side: str
    order_type: str
    qty_lots: int
    strike: float | None
    limit_price: float | None
    client_order_id: object
    raw: dict
    trigger_price: float | None = None
    slice_lots: int | None = None
    product_type: str | None = None

    @property
    def wants_live(self) -> bool:
        return bool(self.raw.get("live")) and bool(self.raw.get("confirmed"))


@dataclass(frozen=True)
class BasketIntent:
    """Validated multi-leg order basket (e.g. spreads, straddles, condors)."""

    legs: tuple[OrderIntent, ...]
    hedge_first: bool
    client_basket_id: object
    raw: dict

    @property
    def wants_live(self) -> bool:
        return bool(self.raw.get("live")) and bool(self.raw.get("confirmed"))


def _finite_optional_number(value):
    if value in (None, ""):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if np.isfinite(number) else None


def _optional_positive_int(value) -> tuple[bool, int | None]:
    """Return (present, parsed_int_or_0_on_malformed)."""
    if value in (None, ""):
        return False, None
    if isinstance(value, bool):
        return True, 0
    parsed = _finite_optional_number(value)
    if parsed is None or not parsed.is_integer() or int(parsed) < 1:
        return True, 0
    return True, int(parsed)


def parse_order_intent(payload: dict) -> OrderIntent:
    """Coerce malformed numbers to the sentinels validation rejects."""
    qty_value = _finite_optional_number(payload.get("qty_lots"))
    qty_lots = (
        int(qty_value)
        if qty_value is not None and qty_value.is_integer()
        else 0
    )
    has_slice, slice_lots = _optional_positive_int(payload.get("slice_lots"))
    return OrderIntent(
        symbol=(payload.get("symbol") or "").strip().upper(),
        instrument_type=str(payload.get("instrument_type") or "INDEX")
        .strip()
        .upper(),
        expiry=str(payload.get("expiry") or "").strip(),
        side=str(payload.get("side") or "").strip().upper(),
        order_type=str(payload.get("order_type") or "MARKET").strip().upper(),
        qty_lots=qty_lots,
        strike=_finite_optional_number(payload.get("strike")),
        limit_price=_finite_optional_number(payload.get("limit_price")),
        client_order_id=payload.get("client_order_id"),
        raw=payload,
        trigger_price=_finite_optional_number(payload.get("trigger_price")),
        slice_lots=slice_lots if has_slice else None,
        product_type=(str(payload.get("product_type") or "").strip().upper() or None),
    )


def validate_order_intent(intent: OrderIntent) -> str | None:
    """Return the rejection reason for malformed intent, otherwise None."""
    if not intent.symbol:
        return "symbol is required"
    if intent.side not in ("BUY", "SELL"):
        return f"unsupported side {intent.side or '(missing)'}"
    if intent.instrument_type not in ("CE", "PE", "FUT", "EQ", "INDEX"):
        return f"unsupported instrument_type {intent.instrument_type}"
    if intent.order_type not in ("MARKET", "LIMIT", "SL", "SL-M"):
        return f"unsupported order_type {intent.order_type}"
    if intent.product_type is not None and intent.product_type not in (
        "INTRADAY", "DELIVERY", "MARGIN", "CARRYFORWARD"
    ):
        return f"unsupported product_type {intent.product_type}"
    if intent.qty_lots < 1:
        return "qty_lots must be a positive whole number"
    if intent.slice_lots is not None and (
        intent.slice_lots < 1 or intent.slice_lots > intent.qty_lots
    ):
        return "slice_lots must be a whole number between 1 and qty_lots"
    if intent.instrument_type in ("CE", "PE") and (
        not intent.expiry or intent.strike is None or intent.strike <= 0
    ):
        return "CE/PE orders require a valid expiry and positive strike"
    if intent.instrument_type == "FUT" and not intent.expiry:
        return "FUT orders require an expiry"
    if intent.order_type == "LIMIT" and (
        intent.limit_price is None or intent.limit_price <= 0
    ):
        return "LIMIT orders require a positive finite limit_price"
    if intent.order_type == "SL" and (
        intent.trigger_price is None
        or intent.trigger_price <= 0
        or intent.limit_price is None
        or intent.limit_price <= 0
    ):
        return "SL orders require positive finite trigger_price and limit_price"
    if intent.order_type == "SL-M" and (
        intent.trigger_price is None or intent.trigger_price <= 0
    ):
        return "SL-M orders require a positive finite trigger_price"
    return None


def order_basket_legs_hedge_first(
    legs: tuple[OrderIntent, ...] | list[OrderIntent],
) -> tuple[OrderIntent, ...]:
    """Order BUY legs before SELL legs while preserving order within each side.

    Executing BUY legs first protects margin on both spread entries (long
    hedge opens before short leg) and spread exits (short leg is bought back
    before long hedge is sold).
    """
    buys = [leg for leg in legs if leg.side == "BUY"]
    sells = [leg for leg in legs if leg.side != "BUY"]
    return tuple([*buys, *sells])


def parse_basket_intent(payload: dict) -> BasketIntent:
    """Parse a multi-leg basket payload without trusting client leg data."""
    raw_legs = payload.get("legs")
    parsed_legs: list[OrderIntent] = []
    if isinstance(raw_legs, list):
        for idx, item in enumerate(raw_legs):
            if not isinstance(item, dict):
                continue
            leg_payload = dict(item)
            if not leg_payload.get("client_order_id") and payload.get("client_basket_id"):
                base = str(payload.get("client_basket_id"))
                if base.isalnum() and len(base) >= 6:
                    leg_payload["client_order_id"] = f"{base[:17]}l{idx:02d}"[:20]
            if payload.get("live"):
                leg_payload.setdefault("live", True)
            if payload.get("confirmed"):
                leg_payload.setdefault("confirmed", True)
            parsed_legs.append(parse_order_intent(leg_payload))
    hedge_first_raw = payload.get("hedge_first", True)
    return BasketIntent(
        legs=tuple(parsed_legs),
        hedge_first=bool(hedge_first_raw),
        client_basket_id=payload.get("client_basket_id"),
        raw=payload,
    )


def validate_basket_intent(basket: BasketIntent) -> str | None:
    """Validate a multi-leg basket intent before execution."""
    raw_legs = basket.raw.get("legs")
    if not isinstance(raw_legs, list) or not raw_legs:
        return "basket requires at least one leg"
    if len(raw_legs) != len(basket.legs):
        return "every basket leg must be an object"
    if len(basket.legs) > 20:
        return "basket exceeds maximum of 20 legs"
    for idx, leg in enumerate(basket.legs):
        reason = validate_order_intent(leg)
        if reason is not None:
            return f"leg {idx + 1}: {reason}"
    return None
