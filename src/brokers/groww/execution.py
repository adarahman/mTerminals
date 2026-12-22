"""Groww execution adapter implementing mTerminals' ExecutionBroker contract."""
from __future__ import annotations

import logging
import threading

from brokers.groww.client import (
    GrowwError,
    _segment_for_exchange,
    get_funds as _groww_get_funds,
    get_order_book as _groww_get_order_book,
    get_positions as _groww_get_positions,
    place_order_raw as _groww_place_order_raw,
    set_credentials as _groww_set_credentials,
    set_token as _groww_set_token,
)
from core.errors import BrokerError
from infrastructure.config import settings

logger = logging.getLogger(__name__)

_token_lock = threading.RLock()
_token_applied = False

_PRODUCT_MAP = {
    "INTRADAY": "MIS",
    "MIS": "MIS",
    "DELIVERY": "CNC",
    "CNC": "CNC",
    "MARGIN": "NRML",
    "CARRYFORWARD": "NRML",
    "NRML": "NRML",
}


def set_session_token(token: str) -> None:
    global _token_applied
    with _token_lock:
        _groww_set_token(token)
        _token_applied = True
    logger.info("[groww_execution_adapter] session token updated")


def ensure_session() -> None:
    global _token_applied
    with _token_lock:
        if _token_applied:
            return
        api_key = getattr(settings, "groww_api_key", None) or ""
        api_secret = getattr(settings, "groww_api_secret", None) or ""
        totp_secret = getattr(settings, "groww_totp_secret", None) or ""
        access_token = getattr(settings, "groww_access_token", None) or ""
        if not (access_token or (api_key and (api_secret or totp_secret))):
            raise BrokerError(
                "Missing Groww credentials — set GROWW_API_KEY with GROWW_TOTP_SECRET or GROWW_API_SECRET, or paste GROWW_ACCESS_TOKEN."
            )
        _groww_set_credentials(
            api_key=api_key,
            api_secret=api_secret,
            totp_secret=totp_secret,
            access_token=access_token,
        )
        _token_applied = True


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
    """Place a live order on Groww Trade API v1."""
    del variety
    ensure_session()
    symbol = str(tradingsymbol or symboltoken or "").strip().upper()
    if not symbol:
        raise BrokerError("Groww place_order requires tradingsymbol")
    exch = str(exchange or "NFO").strip().upper()
    segment = _segment_for_exchange(exch)
    prod_default = "NRML" if segment == "FNO" else "MIS"
    product = _PRODUCT_MAP.get(str(product_type or "").strip().upper(), prod_default)
    try:
        return _groww_place_order_raw(
            trading_symbol=symbol,
            quantity=int(quantity),
            exchange=exch,
            segment=segment,
            product=product,
            order_type=str(order_type or "MARKET").upper(),
            transaction_type=str(transaction_type or "BUY").upper(),
            price=float(price or 0.0),
            order_reference_id=order_tag,
        )
    except GrowwError as exc:
        raise BrokerError(f"Groww place_order failed: {exc}") from exc


def get_order_book() -> list:
    ensure_session()
    try:
        return _groww_get_order_book()
    except GrowwError as exc:
        raise BrokerError(f"Groww get_order_book failed: {exc}") from exc


def get_positions() -> list:
    ensure_session()
    try:
        return _groww_get_positions()
    except GrowwError as exc:
        raise BrokerError(f"Groww get_positions failed: {exc}") from exc


def get_funds() -> dict:
    ensure_session()
    try:
        return _groww_get_funds()
    except GrowwError as exc:
        raise BrokerError(f"Groww get_funds failed: {exc}") from exc
