"""Read-only account adapter for Kotak Neo (funds, positions, orders, trades).

Live order placement remains disabled for KOTAK; this module only exposes
read-only inspection for the Trade -> Broker account explorer.
"""
from __future__ import annotations

from typing import Optional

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
            return [data]
    return []


def _client():
    from brokers.kotak.client import _session

    return _session.client


def get_funds() -> dict:
    try:
        resp = _client().limits()
    except Exception as exc:
        raise BrokerError(f"Kotak limits failed: {exc}") from exc
    data = resp.get("data") if isinstance(resp, dict) and isinstance(resp.get("data"), dict) else (resp if isinstance(resp, dict) else {})
    if isinstance(resp, dict) and isinstance(resp.get("data"), list) and resp["data"]:
        data = resp["data"][0] if isinstance(resp["data"][0], dict) else {}
    net = _num(data.get("Net") or data.get("net") or data.get("available_margin") or data.get("cash"))
    margin_used = _num(data.get("MarginUsed") or data.get("marginUsed") or data.get("utilised"))
    collateral = _num(data.get("CollateralValue") or data.get("collateral") or data.get("Collateral"))
    unrealised = _num(data.get("UnrealizedMtom") or data.get("unrealizedMtom"))
    realised = _num(data.get("RealizedMtom") or data.get("realizedMtom"))
    return {
        "available_cash": net,
        "available_margin": net,
        "utilised_margin": margin_used,
        "utilised_span": _num(data.get("SpanMargin") or data.get("spanMargin")),
        "utilised_exposure": _num(data.get("ExposureMargin") or data.get("exposureMargin")),
        "collateral": collateral,
        "m2m_unrealized": unrealised,
        "m2m_realized": realised,
    }


def get_positions() -> list[dict]:
    try:
        resp = _client().positions()
    except Exception as exc:
        raise BrokerError(f"Kotak positions failed: {exc}") from exc
    out: list[dict] = []
    for row in _rows(resp):
        buy_qty = _num(row.get("flBuyQty") or row.get("cfBuyQty") or row.get("buyQty")) or 0.0
        sell_qty = _num(row.get("flSellQty") or row.get("cfSellQty") or row.get("sellQty")) or 0.0
        net_qty = _num(row.get("netQty") or row.get("qty"))
        if net_qty is None:
            net_qty = buy_qty - sell_qty
        out.append({
            "tradingsymbol": row.get("trdSym") or row.get("sym") or row.get("tradingsymbol") or "",
            "exchange": row.get("exSeg") or row.get("exchange") or "",
            "producttype": row.get("prod") or row.get("product") or "",
            "netqty": int(net_qty),
            "buyavgprice": _num(row.get("buyAmt")) / buy_qty if buy_qty > 0 and _num(row.get("buyAmt")) is not None else _num(row.get("buyAvgPrc") or row.get("avgBuyPrice")),
            "sellavgprice": _num(row.get("sellAmt")) / sell_qty if sell_qty > 0 and _num(row.get("sellAmt")) is not None else _num(row.get("sellAvgPrc") or row.get("avgSellPrice")),
            "ltp": _num(row.get("ltp") or row.get("lastPrice")),
            "unrealised": _num(row.get("urmtom") or row.get("unrealised")),
            "realised": _num(row.get("rpnl") or row.get("realised")),
            "lotsize": _num(row.get("lotSz") or row.get("lotSize")),
            "instrumenttype": row.get("inst") or row.get("optTp") or "",
            "optiontype": row.get("optTp") or "",
            "strikeprice": _num(row.get("stkPrc")),
            "expirydate": row.get("expDt") or "",
        })
    return out


def get_order_book() -> list[dict]:
    try:
        resp = _client().order_report()
    except Exception as exc:
        raise BrokerError(f"Kotak order_report failed: {exc}") from exc
    out: list[dict] = []
    for row in _rows(resp):
        out.append({
            "orderid": str(row.get("nOrdNo") or row.get("orderid") or ""),
            "variety": row.get("ordGenTp") or "NORMAL",
            "tradingsymbol": row.get("trdSym") or row.get("sym") or "",
            "exchange": row.get("exSeg") or "",
            "producttype": row.get("prod") or "",
            "transactiontype": row.get("trnsTp") or "",
            "quantity": _num(row.get("qty")),
            "price": _num(row.get("prc")),
            "averageprice": _num(row.get("avgPrc")),
            "ordertype": row.get("prcTp") or "",
            "orderstatus": str(row.get("ordSt") or row.get("stat") or "").upper(),
            "text": row.get("rejRsn") or row.get("text") or "",
            "updatetime": row.get("ordDtTm") or row.get("exTm") or "",
        })
    return out


def get_trade_book() -> list[dict]:
    try:
        resp = _client().trade_report()
    except Exception as exc:
        raise BrokerError(f"Kotak trade_report failed: {exc}") from exc
    out: list[dict] = []
    for row in _rows(resp):
        out.append({
            "orderid": str(row.get("nOrdNo") or row.get("orderid") or ""),
            "tradingsymbol": row.get("trdSym") or row.get("sym") or "",
            "exchange": row.get("exSeg") or "",
            "producttype": row.get("prod") or "",
            "transactiontype": row.get("trnsTp") or "",
            "fillsize": _num(row.get("fldQty") or row.get("qty")),
            "fillprice": _num(row.get("avgPrc") or row.get("prc")),
            "exchtime": row.get("exTm") or row.get("flDt") or "",
        })
    return out
