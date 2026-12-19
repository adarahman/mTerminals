"""Provider-neutral helpers for normalizing Level-2 market depth quotes."""
from __future__ import annotations

import math
from typing import Any


def _num(value: Any) -> float | None:
    try:
        if value is None:
            return None
        parsed = float(value)
        if math.isnan(parsed) or math.isinf(parsed):
            return None
        return parsed
    except (TypeError, ValueError):
        return None


def _pos_int(value: Any) -> int | None:
    parsed = _num(value)
    if parsed is None or parsed < 0:
        return None
    return int(round(parsed))


def normalize_depth_levels(levels: Any, *, limit: int = 5) -> list[dict[str, Any]]:
    """Normalize raw broker bid/ask ladder levels into up to ``limit`` entries."""
    if not isinstance(levels, (list, tuple)):
        return []
    out: list[dict[str, Any]] = []
    for entry in levels:
        if not isinstance(entry, dict):
            continue
        price = _num(
            entry.get("price")
            if entry.get("price") is not None
            else entry.get("rate")
        )
        qty = _pos_int(
            entry.get("qty")
            if entry.get("qty") is not None
            else entry.get("quantity")
        )
        orders = _pos_int(
            entry.get("orders")
            if entry.get("orders") is not None
            else (
                entry.get("no_of_orders")
                if entry.get("no_of_orders") is not None
                else entry.get("no of orders")
            )
        )
        if (price is None or price <= 0) and (qty is None or qty <= 0):
            continue
        out.append(
            {
                "price": round(price, 2) if price is not None and price > 0 else None,
                "qty": qty or 0,
                "orders": orders,
            }
        )
        if len(out) >= limit:
            break
    return out


def _shoonya_side_levels(quote: dict[str, Any], prefix: str, *, limit: int = 5) -> list[dict[str, Any]]:
    levels: list[dict[str, Any]] = []
    p_key = "bp" if prefix == "b" else "sp"
    q_key = "bq" if prefix == "b" else "sq"
    o_key = "bo" if prefix == "b" else "so"
    for idx in range(1, limit + 1):
        price = _num(quote.get(f"{p_key}{idx}"))
        qty = _pos_int(quote.get(f"{q_key}{idx}"))
        orders = _pos_int(quote.get(f"{o_key}{idx}"))
        if (price is None or price <= 0) and (qty is None or qty <= 0):
            continue
        levels.append(
            {
                "price": round(price, 2) if price is not None and price > 0 else None,
                "qty": qty or 0,
                "orders": orders,
            }
        )
    return levels


def extract_quote_depth(quote: dict[str, Any] | None, *, limit: int = 5) -> dict[str, Any]:
    """Extract standardized top-5 depth + best bid/ask + total quantities."""
    if not isinstance(quote, dict):
        return {
            "buy": [],
            "sell": [],
            "bidPrice": None,
            "bidQty": None,
            "askPrice": None,
            "askQty": None,
            "totalBidQty": None,
            "totalAskQty": None,
        }

    nested = quote.get("depth")
    if isinstance(nested, dict):
        if "bidPrice" in nested and "buy" in nested and "sell" in nested:
            # Already normalized (for example Shoonya _mapped_quote()["depth"]).
            buy = normalize_depth_levels(nested.get("buy"), limit=limit)
            sell = normalize_depth_levels(nested.get("sell"), limit=limit)
            bid_px = _num(nested.get("bidPrice"))
            bid_qty = _pos_int(nested.get("bidQty"))
            ask_px = _num(nested.get("askPrice"))
            ask_qty = _pos_int(nested.get("askQty"))
            tot_bid = _pos_int(nested.get("totalBidQty"))
            tot_ask = _pos_int(nested.get("totalAskQty"))
            return {
                "buy": buy,
                "sell": sell,
                "bidPrice": round(bid_px, 2) if bid_px is not None and bid_px > 0 else None,
                "bidQty": bid_qty,
                "askPrice": round(ask_px, 2) if ask_px is not None and ask_px > 0 else None,
                "askQty": ask_qty,
                "totalBidQty": tot_bid,
                "totalAskQty": tot_ask,
            }
        buy = normalize_depth_levels(nested.get("buy"), limit=limit)
        sell = normalize_depth_levels(nested.get("sell"), limit=limit)
    else:
        buy = normalize_depth_levels(
            quote.get("depth_buy") or quote.get("best_5_buy_data"), limit=limit
        )
        sell = normalize_depth_levels(
            quote.get("depth_sell") or quote.get("best_5_sell_data"), limit=limit
        )

    if not buy and any(quote.get(f"bp{i}") is not None or quote.get(f"bq{i}") is not None for i in range(1, limit + 1)):
        buy = _shoonya_side_levels(quote, "b", limit=limit)
    if not sell and any(quote.get(f"sp{i}") is not None or quote.get(f"sq{i}") is not None for i in range(1, limit + 1)):
        sell = _shoonya_side_levels(quote, "s", limit=limit)

    flat_bid = _num(quote.get("bid_price") if quote.get("bid_price") is not None else quote.get("buyPrice1"))
    flat_bid_qty = _pos_int(quote.get("bid_qty") if quote.get("bid_qty") is not None else quote.get("buyQuantity1"))
    flat_ask = _num(quote.get("ask_price") if quote.get("ask_price") is not None else quote.get("sellPrice1"))
    flat_ask_qty = _pos_int(quote.get("ask_qty") if quote.get("ask_qty") is not None else quote.get("sellQuantity1"))

    if not buy and ((flat_bid is not None and flat_bid > 0) or (flat_bid_qty is not None and flat_bid_qty > 0)):
        buy = [{"price": round(flat_bid, 2) if flat_bid and flat_bid > 0 else None, "qty": flat_bid_qty or 0, "orders": None}]
    if not sell and ((flat_ask is not None and flat_ask > 0) or (flat_ask_qty is not None and flat_ask_qty > 0)):
        sell = [{"price": round(flat_ask, 2) if flat_ask and flat_ask > 0 else None, "qty": flat_ask_qty or 0, "orders": None}]

    bid_px = buy[0]["price"] if buy else (round(flat_bid, 2) if flat_bid and flat_bid > 0 else None)
    bid_qty = buy[0]["qty"] if buy else flat_bid_qty
    ask_px = sell[0]["price"] if sell else (round(flat_ask, 2) if flat_ask and flat_ask > 0 else None)
    ask_qty = sell[0]["qty"] if sell else flat_ask_qty

    tot_bid = None
    for key in (
        "totBuyQuan",
        "total_buy_quantity",
        "total_buy",
        "buy_quantity",
        "total_buy_qty",
        "totalBuyQuantity",
        "tbq",
    ):
        if quote.get(key) is not None:
            tot_bid = _pos_int(quote.get(key))
            break
    tot_ask = None
    for key in (
        "totSellQuan",
        "total_sell_quantity",
        "total_sell",
        "sell_quantity",
        "total_sell_qty",
        "totalSellQuantity",
        "tsq",
    ):
        if quote.get(key) is not None:
            tot_ask = _pos_int(quote.get(key))
            break

    return {
        "buy": buy,
        "sell": sell,
        "bidPrice": bid_px,
        "bidQty": bid_qty,
        "askPrice": ask_px,
        "askQty": ask_qty,
        "totalBidQty": tot_bid,
        "totalAskQty": tot_ask,
    }
