"""Canonical statutory and brokerage charge estimation for NSE F&O orders."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

# Standard NSE/SEBI/government schedule for NSE F&O options (Budget 2026 STT revision).
NSE_OPTIONS_CHARGE_RATES: dict[str, float] = {
    "sttSellRate": 0.0015,        # STT: 0.15% of premium turnover, SELL side only
    "exchangeTxnRate": 0.0003503, # NSE transaction charge: 0.03503% of premium, both sides
    "sebiFeeRate": 0.000001,      # SEBI turnover fee: ₹10/crore = 0.0001%, both sides
    "stampDutyRate": 0.00003,     # Stamp duty: 0.003% of premium, BUY side only
    "gstRate": 0.18,              # GST: 18% on (exchange txn + SEBI + brokerage)
    "brokeragePerOrder": 20.0,    # Flat ₹20/order brokerage
}


def _zero_charges() -> dict[str, float]:
    return {
        "stt": 0.0,
        "exchangeTxn": 0.0,
        "sebiFee": 0.0,
        "stampDuty": 0.0,
        "gst": 0.0,
        "brokerage": 0.0,
        "total": 0.0,
    }


def calculate_order_charges(
    premium: float,
    qty_lots: float,
    lot_size: float,
    side: str,
    *,
    include_brokerage: bool = True,
    rates: Mapping[str, float] | None = None,
) -> dict[str, float]:
    """Compute statutory + flat brokerage charges on one filled option leg."""
    schedule = rates or NSE_OPTIONS_CHARGE_RATES
    turnover = (
        max(0.0, float(premium or 0.0))
        * max(0.0, float(qty_lots or 0.0))
        * max(0.0, float(lot_size or 0.0))
    )
    if turnover <= 0.0:
        return _zero_charges()
    side_norm = str(side or "").strip().upper()
    stt = turnover * float(schedule["sttSellRate"]) if side_norm == "SELL" else 0.0
    exchange_txn = turnover * float(schedule["exchangeTxnRate"])
    sebi_fee = turnover * float(schedule["sebiFeeRate"])
    stamp_duty = turnover * float(schedule["stampDutyRate"]) if side_norm == "BUY" else 0.0
    brokerage = float(schedule["brokeragePerOrder"]) if include_brokerage else 0.0
    gst = (exchange_txn + sebi_fee + brokerage) * float(schedule["gstRate"])
    total = stt + exchange_txn + sebi_fee + stamp_duty + gst + brokerage
    return {
        "stt": round(stt, 6),
        "exchangeTxn": round(exchange_txn, 6),
        "sebiFee": round(sebi_fee, 6),
        "stampDuty": round(stamp_duty, 6),
        "gst": round(gst, 6),
        "brokerage": round(brokerage, 6),
        "total": round(total, 6),
    }


def annotate_trade_book_charges(trades: Iterable[dict[str, Any]]) -> float:
    """Attach estimated per-trade charges (charging brokerage once per order_id)."""
    seen_orders: set[str] = set()
    estimated_total = 0.0
    for idx, trade in enumerate(trades):
        if not isinstance(trade, dict):
            continue
        product = str(trade.get("product") or "").strip().upper()
        side = str(trade.get("side") or "").strip().upper()
        qty = float(trade.get("qty") or 0.0)
        price = float(trade.get("price") or 0.0)
        order_id = str(trade.get("order_id") or "").strip()
        order_key = f"order:{order_id}" if order_id else f"trade:{idx}"
        include_brokerage = order_key not in seen_orders
        seen_orders.add(order_key)
        if product == "CNC" or qty <= 0.0 or price <= 0.0 or side not in {"BUY", "SELL"}:
            trade["charges"] = None
            continue
        charges = calculate_order_charges(
            price,
            qty,
            1.0,
            side,
            include_brokerage=include_brokerage,
        )
        trade["charges"] = charges
        estimated_total += float(charges["total"])
    return round(estimated_total, 2)
