"""Read-only account adapter for Paytm Money Open API (funds, positions, orders).

Live order placement remains disabled for PAYTM; this module only exposes
read-only inspection for the Trade -> Broker account explorer.
"""
from __future__ import annotations

from typing import Optional

from brokers.paytm.client import API_BASE, PaytmError, _session
from core.errors import BrokerError


def _num(value) -> Optional[float]:
    if value in (None, "", "-"):
        return None
    try:
        return float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _rows(response) -> list[dict]:
    if isinstance(response, list):
        return [r for r in response if isinstance(r, dict)]
    if isinstance(response, dict):
        data = response.get("data")
        if isinstance(data, list):
            return [r for r in data if isinstance(r, dict)]
        if isinstance(data, dict):
            for key in ("orders", "positions", "trades"):
                inner = data.get(key)
                if isinstance(inner, list):
                    return [r for r in inner if isinstance(r, dict)]
    return []


def get_funds() -> dict:
    try:
        resp = _session.request(
            "GET",
            f"{API_BASE}/accounts/v1/funds/summary",
            params={"config": "true"},
            max_retries=1,
        )
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money funds failed: {exc}") from exc
    data = resp.get("data") if isinstance(resp, dict) and isinstance(resp.get("data"), dict) else (resp if isinstance(resp, dict) else {})
    funds_summary = data.get("funds_summary") if isinstance(data.get("funds_summary"), dict) else data
    available = _num(
        funds_summary.get("trade_balance")
        or funds_summary.get("available_balance")
        or funds_summary.get("available_cash")
    )
    utilised = _num(
        funds_summary.get("utilized_amount")
        or funds_summary.get("utilised_amount")
        or funds_summary.get("margin_used")
    )
    collateral = _num(funds_summary.get("collaterals") or funds_summary.get("collateral"))
    return {
        "available_cash": available,
        "available_margin": available,
        "utilised_margin": utilised,
        "utilised_span": None,
        "utilised_exposure": None,
        "collateral": collateral,
        "m2m_unrealized": None,
        "m2m_realized": None,
    }


def get_positions() -> list[dict]:
    try:
        resp = _session.request("GET", f"{API_BASE}/orders/v1/position", max_retries=1)
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money positions failed: {exc}") from exc
    out: list[dict] = []
    for row in _rows(resp):
        net_qty = _num(row.get("net_qty") or row.get("netQty") or row.get("quantity")) or 0.0
        out.append({
            "tradingsymbol": row.get("display_name") or row.get("tradingsymbol") or row.get("security_id") or "",
            "exchange": row.get("exchange") or "",
            "producttype": row.get("product") or "",
            "netqty": int(net_qty),
            "buyavgprice": _num(row.get("buy_avg") or row.get("avg_buy_price") or row.get("cost_price")),
            "sellavgprice": _num(row.get("sell_avg") or row.get("avg_sell_price")),
            "ltp": _num(row.get("last_traded_price") or row.get("ltp")),
            "unrealised": _num(row.get("unrealised_profit") or row.get("unrealised")),
            "realised": _num(row.get("realised_profit") or row.get("realised")),
            "lotsize": _num(row.get("lot_size")),
            "instrumenttype": row.get("instrument") or "",
            "optiontype": row.get("opt_type") or "",
            "strikeprice": _num(row.get("strike_price")),
            "expirydate": row.get("expiry_date") or "",
        })
    return out


def get_order_book() -> list[dict]:
    try:
        resp = _session.request("GET", f"{API_BASE}/orders/v1/user/orders", max_retries=1)
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money order book failed: {exc}") from exc
    out: list[dict] = []
    for row in _rows(resp):
        out.append({
            "orderid": str(row.get("order_no") or row.get("order_id") or ""),
            "variety": "NORMAL",
            "tradingsymbol": row.get("display_name") or row.get("tradingsymbol") or row.get("security_id") or "",
            "exchange": row.get("exchange") or "",
            "producttype": row.get("product") or "",
            "transactiontype": row.get("txn_type") or row.get("transaction_type") or "",
            "quantity": _num(row.get("quantity") or row.get("qty")),
            "price": _num(row.get("price")),
            "averageprice": _num(row.get("avg_traded_price") or row.get("average_price")),
            "ordertype": row.get("order_type") or "",
            "orderstatus": str(row.get("status") or "").upper(),
            "text": row.get("reason_description") or row.get("error_message") or "",
            "updatetime": row.get("order_date_time") or row.get("exch_order_time") or "",
            "_traded_qty": _num(row.get("traded_qty") or row.get("filled_qty") or row.get("quantity") or row.get("qty")),
        })
    return out


_FILLED_STATUSES = {"TRADED", "COMPLETE", "COMPLETED", "EXECUTED", "FILLED", "PART_TRADED", "PARTIALLY_FILLED"}


def get_trade_book() -> list[dict]:
    """Build today's executed trade book from Paytm Money's order book.

    Paytm Money exposes per-order trade details rather than a bulk trade-book
    endpoint, so deriving fills from executed orders avoids N+1 API calls.
    """
    trades: list[dict] = []
    for order in get_order_book():
        status = str(order.get("orderstatus") or "").strip().upper().replace(" ", "_")
        if status not in _FILLED_STATUSES:
            continue
        fill_qty = _num(order.get("_traded_qty") or order.get("quantity"))
        fill_price = _num(order.get("averageprice") or order.get("price"))
        if not fill_qty or fill_qty <= 0:
            continue
        trades.append({
            "orderid": order.get("orderid") or "",
            "tradingsymbol": order.get("tradingsymbol") or "",
            "exchange": order.get("exchange") or "",
            "producttype": order.get("producttype") or "",
            "transactiontype": order.get("transactiontype") or "",
            "fillsize": fill_qty,
            "fillprice": fill_price,
            "exchtime": order.get("updatetime") or "",
        })
    return trades
