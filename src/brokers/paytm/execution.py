"""Paytm Money execution adapter implementing mTerminals' ExecutionBroker contract."""
from __future__ import annotations

import logging
import threading

from brokers.paytm.account import get_funds as _acct_get_funds
from brokers.paytm.account import get_order_book as _acct_get_order_book
from brokers.paytm.account import get_positions as _acct_get_positions
from brokers.paytm.account import get_trade_book as _acct_get_trade_book
from brokers.paytm.client import API_BASE, PaytmError, _session, set_credentials
from core.errors import BrokerError
from infrastructure.config import settings

logger = logging.getLogger(__name__)

_token_lock = threading.RLock()
_token_applied = False

_TXN_MAP = {
    "BUY": "B",
    "B": "B",
    "SELL": "S",
    "S": "S",
}
_PRODUCT_MAP = {
    "INTRADAY": "I",
    "MIS": "I",
    "I": "I",
    "DELIVERY": "C",
    "CNC": "C",
    "C": "C",
    "MARGIN": "M",
    "CARRYFORWARD": "M",
    "NRML": "M",
    "M": "M",
}
_ORDER_TYPE_MAP = {
    "MARKET": "MKT",
    "MKT": "MKT",
    "LIMIT": "LMT",
    "LMT": "LMT",
    "SL": "SL",
    "STOPLOSS_LIMIT": "SL",
    "SLM": "SLM",
    "SL-M": "SLM",
    "STOPLOSS_MARKET": "SLM",
}


def set_session_token(token: str) -> None:
    global _token_applied
    with _token_lock:
        set_credentials(
            api_key=settings.paytm_api_key or "",
            access_token=token,
        )
        _token_applied = True
    logger.info("[paytm_execution_adapter] session token updated")


def ensure_session() -> None:
    global _token_applied
    with _token_lock:
        if _token_applied:
            return
        if not settings.paytm_access_token:
            raise BrokerError(
                "Missing PAYTM_ACCESS_TOKEN — run paytm_access_token.py or paste your daily token in .env."
            )
        set_credentials(
            api_key=settings.paytm_api_key or "",
            access_token=settings.paytm_access_token,
        )
        _token_applied = True


def _extract_order_id(response: dict) -> str:
    data = response.get("data") if isinstance(response, dict) else None
    if isinstance(data, list) and data and isinstance(data[0], dict):
        return str(data[0].get("order_no") or data[0].get("order_id") or "")
    if isinstance(data, dict):
        return str(data.get("order_no") or data.get("order_id") or "")
    return str((response or {}).get("order_no") or "")


def place_order(
    tradingsymbol,
    symboltoken,
    exchange,
    transaction_type,
    quantity,
    order_type="MARKET",
    product_type="INTRADAY",
    price=0.0,
    variety="NORMAL",
    order_tag=None,
):
    """Place a regular order via Paytm Money Open API."""
    del variety, order_tag
    ensure_session()
    security_id = str(symboltoken or "").strip()
    if not security_id:
        raise BrokerError("Paytm Money place_order requires security_id (symboltoken)")
    exch_raw = str(exchange or "NFO").strip().upper()
    api_exchange = "BSE" if exch_raw in {"BSE", "BFO"} else "NSE"
    segment = "D" if exch_raw in {"NFO", "BFO", "FNO"} else "E"
    txn_type = _TXN_MAP.get(str(transaction_type or "BUY").strip().upper(), "B")
    default_product = "M" if segment == "D" else "I"
    product = _PRODUCT_MAP.get(str(product_type or "").strip().upper(), default_product)
    api_order_type = _ORDER_TYPE_MAP.get(str(order_type or "MARKET").strip().upper(), "MKT")
    body = {
        "source": "M",
        "txn_type": txn_type,
        "exchange": api_exchange,
        "segment": segment,
        "product": product,
        "security_id": security_id,
        "quantity": int(quantity),
        "validity": "DAY",
        "order_type": api_order_type,
        "price": float(price or 0.0) if api_order_type in {"LMT", "SL"} else 0.0,
        "off_mkt_flag": False,
    }
    try:
        resp = _session.request(
            "POST",
            f"{API_BASE}/orders/v1/place/regular",
            json_body=body,
            max_retries=1,
        )
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money place_order failed: {exc}") from exc
    order_id = _extract_order_id(resp)
    if not order_id:
        raise BrokerError(f"Paytm Money place_order returned no order_no: {resp}")
    return order_id


def modify_order(order_id, quantity=None, price=None, order_type="LMT", variety="NORMAL"):
    """Modify an open regular order on Paytm Money."""
    del variety
    ensure_session()
    order_no = str(order_id or "").strip()
    if not order_no:
        raise BrokerError("Paytm Money modify_order requires order_id")
    body = {
        "source": "M",
        "order_no": order_no,
        "order_type": _ORDER_TYPE_MAP.get(str(order_type or "LMT").strip().upper(), "LMT"),
        "validity": "DAY",
    }
    if quantity is not None:
        body["quantity"] = int(quantity)
    if price is not None:
        body["price"] = float(price)
    try:
        return _session.request(
            "POST",
            f"{API_BASE}/orders/v1/modify/regular",
            json_body=body,
            max_retries=1,
        )
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money modify_order failed: {exc}") from exc


def cancel_order(order_id, variety="NORMAL"):
    """Cancel an open regular order on Paytm Money."""
    del variety
    ensure_session()
    order_no = str(order_id or "").strip()
    if not order_no:
        raise BrokerError("Paytm Money cancel_order requires order_id")
    try:
        return _session.request(
            "POST",
            f"{API_BASE}/orders/v1/cancel/regular",
            json_body={"source": "M", "order_no": order_no},
            max_retries=1,
        )
    except PaytmError as exc:
        raise BrokerError(f"Paytm Money cancel_order failed: {exc}") from exc


def get_order_book() -> list:
    ensure_session()
    return _acct_get_order_book()


def get_positions() -> list:
    ensure_session()
    return _acct_get_positions()


def get_funds() -> dict:
    ensure_session()
    return _acct_get_funds()


def get_trade_book() -> list:
    ensure_session()
    return _acct_get_trade_book()
