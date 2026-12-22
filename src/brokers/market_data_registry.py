"""
Runtime market-data provider registry.

Owns:
- active provider selection
- fallback wrapping
- credential availability checks
- runtime switching
- provider status for the UI

Static provider metadata stays in brokers.provider_registry.
Actual provider implementations stay in brokers.market_data.
"""

import logging
import math
import time
from datetime import datetime

from infrastructure.config import (
    refresh_settings_from_env,
    settings as _md_settings,
)
from brokers.connection import check_connection
from brokers.logging import broker_event
from brokers.provider_registry import (
    PROVIDER_KEYS,
    normalize_provider,
    provider_capabilities,
    provider_display_names,
)

logger = logging.getLogger(__name__)

PROVIDER_CAPABILITIES: dict[str, dict] = provider_capabilities()
PROVIDER_DISPLAY_NAMES: dict[str, str] = provider_display_names()

# Last real connectivity result per provider. We never log a broker in just to
# render the dropdown, but whenever we DO probe one (the active check, or a
# switch attempt that succeeds or fails), we remember it so the panel can show
# an honest status instead of a fabricated "ready" dot. Probed-and-down brokers
# render red; brokers never probed render UNKNOWN (grey) — never a false green.
_PROVIDER_HEALTH_CACHE: dict[str, tuple[float, dict]] = {}
_INDICATIVE_QUOTE_COOLDOWNS: dict[str, float] = {}
_INDICATIVE_QUOTE_FAILURE_TTL = 300.0
_PERMISSION_ERROR_MARKERS = (
    "insufficient permission",
    "unauthorized",
    "forbidden",
    "access denied",
    "invalid token",
    "token is invalid",
)


def _is_permission_error(exc: Exception) -> bool:
    text = str(exc).lower()
    return any(marker in text for marker in _PERMISSION_ERROR_MARKERS)

# How long a real connectivity probe result is trusted before we re-probe a
# non-active broker. Keeps the dropdown showing live health for every
# configured broker without firing a login/TOTP storm on every render.
_PROVIDER_HEALTH_TTL = 180.0
_ACTIVE_PROVIDER_HEALTH_TTL = 30.0
_UNAVAILABLE_PROVIDER_HEALTH_TTL = 900.0

_STATUS_MAP = {
    "available": "AVAILABLE",
    "auth_failed": "AUTH_FAILED",
    "session_expired": "SESSION_EXPIRED",
    "api_unavailable": "API_UNAVAILABLE",
    "unknown": "UNKNOWN",
}


def _health_from_connection(name: str, connection) -> dict:
    return {
        "id": name,
        "label": PROVIDER_DISPLAY_NAMES.get(name, name),
        "status": _STATUS_MAP.get(connection.status.value, "UNKNOWN"),
        "active": False,
        "ready": connection.ready,
        "error": connection.error,
        "capabilities": PROVIDER_CAPABILITIES.get(name, {}),
    }


def _health_cache_is_fresh(cached, now: float, *, active: bool) -> bool:
    if cached is None:
        return False
    checked_at, entry = cached
    if not entry.get("ready"):
        ttl = _UNAVAILABLE_PROVIDER_HEALTH_TTL
    elif active:
        ttl = _ACTIVE_PROVIDER_HEALTH_TTL
    else:
        ttl = _PROVIDER_HEALTH_TTL
    return now - checked_at < ttl


def _provider_classes():
    from brokers.breeze.adapter import BreezeMarketData
    from brokers.kite.market_data import KiteMarketData
    from brokers.groww.market_data import GrowwMarketData
    from brokers.kotak.adapter import KotakMarketData
    from brokers.paytm.market_data import PaytmMarketData
    from brokers.shoonya.adapter import ShoonyaMarketData
    from brokers.smartapi.market_data import SmartApiMarketData
    from brokers.upstox.market_data import UpstoxMarketData
    from market.providers.fallback import FallbackMarketData
    from market.providers.nse_bse import NseBseMarketData

    providers = {
        "SMARTAPI": SmartApiMarketData,
        "UPSTOX": UpstoxMarketData,
        "SHOONYA": ShoonyaMarketData,
        "KITE": KiteMarketData,
        "BREEZE": BreezeMarketData,
        "KOTAK": KotakMarketData,
        "PAYTM": PaytmMarketData,
        "GROWW": GrowwMarketData,
        "NSE_BSE": NseBseMarketData,
    }

    return providers, FallbackMarketData


def provider_has_credentials(name: str) -> bool:
    name = normalize_provider(name)
    s = _md_settings

    if name == "NSE_BSE":
        return True

    if name == "SMARTAPI":
        return bool(s.smartapi_key and s.smartapi_client_code)

    if name == "UPSTOX":
        return bool(s.upstox_access_token)

    if name == "KITE":
        return bool(s.kite_access_token)

    if name == "SHOONYA":
        return bool(
            s.shoonya_user_id
            and s.shoonya_password
            and s.shoonya_totp_secret
        )

    if name == "BREEZE":
        return bool(
            s.breeze_api_key
            and s.breeze_api_secret
            and s.breeze_api_session
        )

    if name == "KOTAK":
        return bool(
            s.kotak_consumer_key
            and s.kotak_mobile
            and s.kotak_ucc
            and s.kotak_totp_secret
            and s.kotak_mpin
        )

    if name == "PAYTM":
        return bool(s.paytm_access_token)

    if name == "GROWW":
        return bool(
            s.groww_access_token
            or (s.groww_api_key and (s.groww_api_secret or s.groww_totp_secret))
        )

    return False


def fetch_provider_spot_quotes(symbol: str) -> dict[str, dict]:
    """Fetch the selected underlying's spot quote from configured providers."""
    normalized_symbol = str(symbol or "").strip().upper()
    if not normalized_symbol:
        return {}

    quotes: dict[str, dict] = {}
    now = time.time()
    for key in PROVIDER_KEYS:
        if key != "NSE_BSE" and not provider_has_credentials(key):
            continue
        cached = _PROVIDER_HEALTH_CACHE.get(key)
        if key != "NSE_BSE" and cached and _health_cache_is_fresh(cached, now, active=(key == _active_provider_name)):
            if not cached[1].get("ready"):
                continue
        if key != "NSE_BSE" and now < _INDICATIVE_QUOTE_COOLDOWNS.get(key, 0.0):
            continue
        try:
            provider = _PROVIDERS[key]()
            quote = provider.get_spot_quote(normalized_symbol)
            if not isinstance(quote, dict):
                continue
            raw_price = (
                quote.get("ltp")
                or quote.get("last_price")
                or quote.get("lastPrice")
            )
            price = float(raw_price)
            if not math.isfinite(price) or price <= 0:
                continue
            _INDICATIVE_QUOTE_COOLDOWNS.pop(key, None)
            quotes[key] = {
                "price": round(price, 2),
                "asOf": datetime.now().astimezone().isoformat(timespec="seconds"),
            }
        except (TypeError, ValueError):
            continue
        except Exception as exc:
            if key != "NSE_BSE":
                if _is_permission_error(exc):
                    _PROVIDER_HEALTH_CACHE[key] = (
                        now,
                        {
                            "id": key,
                            "label": PROVIDER_DISPLAY_NAMES.get(key, key),
                            "status": "AUTH_FAILED",
                            "active": False,
                            "ready": False,
                            "error": str(exc),
                            "capabilities": PROVIDER_CAPABILITIES.get(key, {}),
                        },
                    )
                else:
                    _INDICATIVE_QUOTE_COOLDOWNS[key] = now + _INDICATIVE_QUOTE_FAILURE_TTL
            logger.warning(
                "[indicative-price] %s quote failed for %s: %s",
                key,
                normalized_symbol,
                exc,
            )
    return quotes


_PROVIDERS, _FallbackMarketData = _provider_classes()

_primary_name = (
    _md_settings.market_data_provider
    if _md_settings.market_data_provider in _PROVIDERS
    else "SMARTAPI"
)

_fallback_name = _md_settings.market_data_fallback_provider


def _build_instance(name: str):
    primary_cls = _PROVIDERS[name]
    primary = primary_cls()

    if (
        _fallback_name
        and _fallback_name in _PROVIDERS
        and _fallback_name != name
    ):
        fallback_cls = _PROVIDERS[_fallback_name]
        fallback = fallback_cls()

        return _FallbackMarketData(
            primary,
            fallback,
            primary_name=name,
            fallback_name=_fallback_name,
        )

    return primary


_active_provider_name = _primary_name
_active_provider_instance = _build_instance(_primary_name)


class _SwitchingMarketData:
    def __getattr__(self, name):
        return getattr(_active_provider_instance, name)

    def __repr__(self):
        return f"<SwitchingMarketData active={_active_provider_name!r}>"


market_data = _SwitchingMarketData()


def get_active_provider() -> str:
    return _active_provider_name


def get_provider_health(name: str) -> dict:
    """Return the latest cached health result for a provider."""
    name = normalize_provider(name)

    cached = _PROVIDER_HEALTH_CACHE.get(name)
    if cached:
        return dict(cached[1])

    connection = check_connection(name)
    health = _health_from_connection(name, connection)
    _PROVIDER_HEALTH_CACHE[name] = (time.time(), health)
    return dict(health)


def set_active_provider(name: str) -> bool:
    global _active_provider_name, _active_provider_instance

    name = normalize_provider(name)

    if name not in _PROVIDERS:
        raise ValueError(
            f"Unknown market-data provider {name!r}. "
            f"Valid: {sorted(_PROVIDERS)}"
        )

    if name == _active_provider_name:
        return True

    connection = check_connection(name)
    _PROVIDER_HEALTH_CACHE[name] = (time.time(), _health_from_connection(name, connection))

    if not connection.ready:
        broker_event(
            logger,
            provider=name,
            operation="provider_switch",
            status="rejected",
            level=logging.WARNING,
            reason=connection.error,
        )

        logger.warning(
            "[market_data] %s unavailable; switch rejected; "
            "keeping active provider %s: %s",
            name,
            _active_provider_name,
            connection.error,
        )

        return False

    candidate = _build_instance(name)

    # optional runtime validation
    if hasattr(candidate, "health_check"):
        if not candidate.health_check():
            broker_event(
                logger,
                provider=name,
                operation="provider_switch",
                status="rejected",
                level=logging.WARNING,
                reason="provider health check failed",
            )
            return False

    _active_provider_name = name
    _active_provider_instance = candidate

    try:
        from application.market_pipeline.quotes import reset_batch_quote_cache

        reset_batch_quote_cache()
    except ImportError:
        pass

    broker_event(
        logger,
        provider=name,
        operation="provider_switch",
        status="active",
    )

    logger.info(
        "[market_data] active provider switched to %s",
        name,
    )

    return True


def select_best_data_provider(exclude: str | None = None) -> str:
    """Return the best healthy market-data provider: streaming first, then snapshot, else NSE_BSE."""
    excluded = normalize_provider(exclude) if exclude else ""
    now = time.time()

    streaming = [
        k for k in PROVIDER_KEYS
        if k != "NSE_BSE" and k != excluded and PROVIDER_CAPABILITIES.get(k, {}).get("websocket")
    ]
    snapshot = [
        k for k in PROVIDER_KEYS
        if k != "NSE_BSE" and k != excluded and not PROVIDER_CAPABILITIES.get(k, {}).get("websocket")
    ]

    for tier in (streaming, snapshot):
        # Fast path: prefer an already-known healthy broker without extra probes.
        for key in tier:
            cached = _PROVIDER_HEALTH_CACHE.get(key)
            if cached and _health_cache_is_fresh(cached, now, active=(key == _active_provider_name)):
                if cached[1].get("ready"):
                    return key
        # Probe remaining configured brokers not freshly marked down.
        for key in tier:
            if not provider_has_credentials(key):
                continue
            cached = _PROVIDER_HEALTH_CACHE.get(key)
            if cached and _health_cache_is_fresh(cached, now, active=(key == _active_provider_name)):
                continue
            try:
                connection = check_connection(key)
            except Exception:
                continue
            _PROVIDER_HEALTH_CACHE[key] = (now, _health_from_connection(key, connection))
            if connection.ready:
                return key

    return "NSE_BSE"


def provider_status(*, probe_inactive: bool = False) -> list[dict]:
    if refresh_settings_from_env():
        # A fresh OAuth token must not inherit the old token's result or wait
        # for its cache TTL. This session is shared by health and market data.
        _PROVIDER_HEALTH_CACHE.clear()
        _INDICATIVE_QUOTE_COOLDOWNS.clear()
        try:
            from brokers.upstox.client import _session as upstox_session

            upstox_session.set_token(_md_settings.upstox_access_token or "")
        except Exception:  # optional provider dependency must remain optional
            logger.debug("Could not refresh the Upstox session token", exc_info=True)
        try:
            from brokers.paytm.client import set_credentials as paytm_set_credentials

            paytm_set_credentials(
                api_key=_md_settings.paytm_api_key or "",
                access_token=_md_settings.paytm_access_token or "",
            )
        except Exception:  # optional provider dependency must remain optional
            logger.debug("Could not refresh Paytm Money credentials", exc_info=True)
        try:
            from brokers.groww.client import set_credentials as groww_set_credentials

            groww_set_credentials(
                api_key=_md_settings.groww_api_key or "",
                api_secret=_md_settings.groww_api_secret or "",
                totp_secret=_md_settings.groww_totp_secret or "",
                access_token=_md_settings.groww_access_token or "",
            )
        except Exception:  # optional provider dependency must remain optional
            logger.debug("Could not refresh Groww credentials", exc_info=True)

    out = []
    now = time.time()

    for key in PROVIDER_KEYS:
        caps = PROVIDER_CAPABILITIES[key]

        # NSE/BSE is public market-data fallback, not an account broker.
        if key == "NSE_BSE":
            out.append(
                {
                    "id": key,
                    "label": PROVIDER_DISPLAY_NAMES.get(key, key),
                    "status": "POLLING",
                    "active": key == _active_provider_name,
                    "ready": True,
                    "error": None,
                    "capabilities": caps,
                }
            )
            continue

        cached = _PROVIDER_HEALTH_CACHE.get(key)
        active = key == _active_provider_name
        if _health_cache_is_fresh(cached, now, active=active):
            entry = dict(cached[1])
        elif active:
            # Keep active status current without turning every UI refresh
            # into a broker API call.
            connection = check_connection(key)
            entry = _health_from_connection(key, connection)
            _PROVIDER_HEALTH_CACHE[key] = (now, entry)
        elif probe_inactive and provider_has_credentials(key):
            # Only probe inactive brokers when explicitly requested so startup
            # and status polls never block on unused/slow broker logins.
            try:
                connection = check_connection(key)
            except Exception:
                connection = None
            if connection is not None:
                entry = _health_from_connection(key, connection)
            else:
                entry = {
                    "id": key,
                    "label": PROVIDER_DISPLAY_NAMES.get(key, key),
                    "status": "UNKNOWN",
                    "active": False,
                    "ready": False,
                    "error": None,
                    "capabilities": caps,
                }
            _PROVIDER_HEALTH_CACHE[key] = (now, entry)
        else:
            # Never log into inactive brokers during startup or passive status
            # reads; real connectivity is checked when switching to a broker.
            entry = {
                "id": key,
                "label": PROVIDER_DISPLAY_NAMES.get(key, key),
                "status": "UNKNOWN",
                "active": False,
                "ready": False,
                "error": None,
                "capabilities": caps,
            }

        entry = dict(entry)
        entry["active"] = active
        out.append(entry)

    return out
