"""Unified, cached, read-only broker account profile fetcher.

Returns operational identity and capability details (client ID / UCC, name,
email when exposed, enabled exchanges/segments/products) for the Trade ->
Broker account card. Never returns secrets, tokens, or credentials.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Any

from brokers.provider_registry import normalize_provider

logger = logging.getLogger(__name__)

_CACHE_TTL_OK = 300.0
_CACHE_TTL_FAIL = 60.0
_LOCK = threading.Lock()
_CACHE: dict[str, tuple[float, float, dict[str, Any]]] = {}


def _clean_list(value) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [x.strip() for x in value.split(",") if x.strip()]
    if isinstance(value, (list, tuple, set)):
        out = []
        for item in value:
            if isinstance(item, dict):
                label = item.get("s") or item.get("prd") or item.get("name") or item.get("exch")
                if label:
                    out.append(str(label).strip())
            elif item not in (None, ""):
                out.append(str(item).strip())
        return out
    return []


def _normalize(
    *,
    client_id: Any = None,
    name: Any = None,
    email: Any = None,
    exchanges: Any = None,
    segments: Any = None,
    products: Any = None,
    ddpi: Any = None,
) -> dict[str, Any]:
    return {
        "client_id": str(client_id).strip() if client_id not in (None, "") else None,
        "name": str(name).strip() if name not in (None, "") else None,
        "email": str(email).strip() if email not in (None, "") else None,
        "exchanges": _clean_list(exchanges),
        "segments": _clean_list(segments),
        "products": _clean_list(products),
        "ddpi": bool(ddpi) if isinstance(ddpi, bool) else None,
    }


def _fetch_smartapi() -> dict[str, Any]:
    from brokers.smartapi import client as sa

    api = sa._session.ensure_session()
    refresh = getattr(sa._session, "_refresh_token", None)
    resp = api.getProfile(refresh) if refresh else {}
    data = resp.get("data") if isinstance(resp, dict) and isinstance(resp.get("data"), dict) else {}
    return _normalize(
        client_id=data.get("clientcode") or getattr(sa, "CLIENT_CODE", None),
        name=data.get("name"),
        email=data.get("email"),
        exchanges=data.get("exchanges"),
        products=data.get("products"),
    )


def _fetch_upstox() -> dict[str, Any]:
    from brokers.upstox import client as ux

    resp = ux._session.request("GET", f"{ux.API_BASE}/v2/user/profile", max_retries=1)
    data = resp.get("data") if isinstance(resp, dict) and isinstance(resp.get("data"), dict) else {}
    return _normalize(
        client_id=data.get("user_id"),
        name=data.get("user_name"),
        email=data.get("email"),
        exchanges=data.get("exchanges"),
        products=data.get("products"),
        ddpi=data.get("ddpi"),
    )


def _fetch_kite() -> dict[str, Any]:
    from brokers.kite import client as kt

    kite = kt._session.ensure_session()
    data = kite.profile() or {}
    return _normalize(
        client_id=data.get("user_id"),
        name=data.get("user_name"),
        email=data.get("email"),
        exchanges=data.get("exchanges"),
        products=data.get("products"),
    )


def _fetch_shoonya() -> dict[str, Any]:
    from brokers.shoonya import client as sh
    from infrastructure.config import settings

    api = sh._session.api
    get_details = getattr(api, "get_user_details", None)
    data = (get_details() or {}) if callable(get_details) else {}
    if not isinstance(data, dict):
        data = {}
    return _normalize(
        client_id=data.get("uid") or settings.shoonya_user_id,
        name=data.get("uname") or data.get("actid"),
        email=data.get("email"),
        exchanges=data.get("exarr"),
        products=data.get("prarr"),
    )


def _fetch_breeze() -> dict[str, Any]:
    from brokers.breeze import client as br
    from infrastructure.config import settings

    api = br._session.api
    data: dict[str, Any] = {}
    get_details = getattr(api, "get_customer_details", None)
    if callable(get_details) and settings.breeze_api_session:
        resp = get_details(api_session=settings.breeze_api_session)
        if isinstance(resp, dict) and isinstance(resp.get("Success"), dict):
            data = resp["Success"]
    return _normalize(
        client_id=data.get("idirect_userid") or getattr(api, "user_id", None),
        name=data.get("idirect_user_name"),
        exchanges=[
            ex for ex, flag in (
                ("NSE", data.get("segments_allowed", {}).get("Trading") if isinstance(data.get("segments_allowed"), dict) else None),
            ) if flag
        ] or None,
    )


def _fetch_groww() -> dict[str, Any]:
    from brokers.groww import client as gw

    resp = gw._session.request("GET", f"{gw.API_BASE}/user/detail", max_retries=1)
    data = resp.get("payload") if isinstance(resp, dict) and isinstance(resp.get("payload"), dict) else (resp if isinstance(resp, dict) else {})
    exchanges = [
        ex for ex, flag in (("NSE", data.get("nse_enabled")), ("BSE", data.get("bse_enabled")))
        if flag is True
    ]
    return _normalize(
        client_id=data.get("ucc") or data.get("vendor_user_id"),
        exchanges=exchanges,
        segments=data.get("active_segments"),
        ddpi=data.get("ddpi_enabled"),
    )


def _fetch_paytm() -> dict[str, Any]:
    from brokers.paytm import client as pm

    resp = pm._session.request("GET", f"{pm.API_BASE}/accounts/v1/user/details", max_retries=1)
    data = resp.get("data") if isinstance(resp, dict) and isinstance(resp.get("data"), dict) else (resp if isinstance(resp, dict) else {})
    name = " ".join(
        str(p).strip() for p in (data.get("firstName") or data.get("first_name"), data.get("lastName") or data.get("last_name")) if p
    ) or data.get("userName") or data.get("name")
    return _normalize(
        client_id=data.get("clientId") or data.get("userId") or data.get("customerId") or data.get("ucc"),
        name=name,
        email=data.get("email") or data.get("emailId"),
        segments=data.get("activeSegments") or data.get("segments"),
    )


def _fetch_kotak() -> dict[str, Any]:
    from infrastructure.config import settings

    return _normalize(
        client_id=settings.kotak_ucc,
    )


_FETCHERS = {
    "SMARTAPI": _fetch_smartapi,
    "UPSTOX": _fetch_upstox,
    "KITE": _fetch_kite,
    "SHOONYA": _fetch_shoonya,
    "BREEZE": _fetch_breeze,
    "GROWW": _fetch_groww,
    "PAYTM": _fetch_paytm,
    "KOTAK": _fetch_kotak,
}


def get_account_profile(broker_key: str) -> dict[str, Any]:
    """Return cached account profile details for ``broker_key`` (never raises)."""
    key = normalize_provider(broker_key)
    fetcher = _FETCHERS.get(key)
    if fetcher is None:
        return {}

    now = time.monotonic()
    with _LOCK:
        cached = _CACHE.get(key)
        if cached and (now - cached[0]) < cached[1]:
            return dict(cached[2])

    try:
        profile = fetcher()
        ttl = _CACHE_TTL_OK if any(profile.get(f) for f in ("client_id", "name", "email", "exchanges", "segments")) else _CACHE_TTL_FAIL
    except Exception as exc:
        logger.debug("Account profile unavailable for %s: %s", key, exc)
        profile = {}
        ttl = _CACHE_TTL_FAIL

    with _LOCK:
        _CACHE[key] = (now, ttl, profile)
    return dict(profile)
