"""Broker SDK surface, gated by BROKER_SERVICES_ENABLED.

Importing broker modules initializes SDKs and the instrument master, so in
public-only mode they are never imported and every exported callable fails
closed instead of silently logging in. The broker adapter registry is still
imported lazily by the option-chain pipeline; the stubs here let server
composition and the DATA SOURCE
dropdown/reporting work in public-only mode too.

Export names form the stable broker-service boundary consumed by the server.
"""
from infrastructure.config import settings as broker_settings

BROKER_SERVICES_ENABLED = broker_settings.broker_services_enabled


def _disabled(*_args, **_kwargs):
    raise RuntimeError("Broker services are disabled by configuration")


if BROKER_SERVICES_ENABLED:
    from brokers.market_data_registry import (  # noqa: F401
        market_data,
        PROVIDER_CAPABILITIES as MD_PROVIDER_CAPABILITIES,
        PROVIDER_KEYS as MD_PROVIDER_KEYS,
        get_active_provider as md_get_active_provider,
        provider_has_credentials as md_provider_has_credentials,
        provider_status as md_provider_status,
        fetch_provider_spot_quotes,
        set_active_provider as md_set_active_provider,
    )
    from brokers.connection import get_execution_adapter

    _execution_adapter = get_execution_adapter(broker_settings.execution_broker)
    place_order = _execution_adapter.place_order
    get_order_book = _execution_adapter.get_order_book
    cancel_order = getattr(_execution_adapter, "cancel_order", _disabled)
    modify_order = getattr(_execution_adapter, "modify_order", _disabled)
    BROKER_ORDER_MANAGEMENT_ENABLED = (
        cancel_order is not _disabled and modify_order is not _disabled
    )
    get_positions = _execution_adapter.get_positions
    get_funds = _execution_adapter.get_funds
    get_trade_book = getattr(_execution_adapter, "get_trade_book", None) or _disabled
    resolve_option_contract = getattr(_execution_adapter, "resolve_option_contract", None)
    from brokers.smartapi.client import get_index_tokens as get_smartapi_index_tokens  # noqa: F401
    from brokers.smartapi.history import get_candle_data, get_index_candles  # noqa: F401
    from brokers.smartapi.websocket import EXCHANGE_TYPE, SmartTickStream  # noqa: F401
    from market.quotes.tick_aggregator import TickAggregator  # noqa: F401
    from application.provider_indicative_quotes import (
        store_provider_spot_quotes,
    )
else:
    # Public-only mode: NSE/BSE public API is the only data source. Any
    # accidentally reached broker-only path raises instead of logging in.
    MD_PROVIDER_KEYS = ("NSE_BSE",)
    MD_PROVIDER_CAPABILITIES = {
        "NSE_BSE": {"snapshot": True, "websocket": False, "execution": False}
    }

    def md_get_active_provider():
        return "NSE_BSE"

    def md_provider_has_credentials(name):
        return name == "NSE_BSE"

    def md_set_active_provider(name):
        return name

    def md_provider_status():
        return [
            {
                "id": "NSE_BSE",
                "label": "NSE/BSE API",
                "status": "POLLING",
                "active": True,
                "capabilities": dict(MD_PROVIDER_CAPABILITIES["NSE_BSE"]),
            }
        ]

    def fetch_provider_spot_quotes(symbol):
        from market.providers.nse_bse import NseBseMarketData

        quote = NseBseMarketData().get_spot_quote(symbol)
        if not isinstance(quote, dict):
            return {}
        try:
            price = float(
                quote.get("ltp")
                or quote.get("last_price")
                or quote.get("lastPrice")
            )
        except (TypeError, ValueError):
            return {}
        import math

        if not math.isfinite(price) or price <= 0:
            return {}
        from datetime import datetime

        return {
            "NSE_BSE": {
                "price": round(price, 2),
                "asOf": datetime.now().astimezone().isoformat(timespec="seconds"),
            }
        }

    from application.provider_indicative_quotes import (
        store_provider_spot_quotes,
    )

    class _DisabledMarketData:
        index_tokens = staticmethod(lambda: {})
        list_expiries = staticmethod(_disabled)
        get_atm_chain = staticmethod(_disabled)
        find_option_token = staticmethod(_disabled)
        get_batch_quotes = staticmethod(_disabled)
        get_batch_quotes_by_token = staticmethod(_disabled)
        get_spot_quote = staticmethod(_disabled)

    market_data = _DisabledMarketData()
    place_order = _disabled
    get_order_book = _disabled
    cancel_order = _disabled
    modify_order = _disabled
    BROKER_ORDER_MANAGEMENT_ENABLED = False
    get_positions = _disabled
    get_funds = _disabled
    get_trade_book = _disabled
    resolve_option_contract = None
    get_index_candles = _disabled
    get_candle_data = _disabled

    def get_smartapi_index_tokens():
        return {}

    SmartTickStream = None
    TickAggregator = None
    EXCHANGE_TYPE = {}
