"""mTerminals live server — composition root.

Wires the extracted subsystems (server.feeds.*, server.feed_manager,
server.order_gateway, server.broker_services, ...) into the running process:
the dashboard WebSocket, the analytics pipeline loop, background pollers,
and HTTP handlers. This file owns the process-wide runtime state
(market selection state, the canonical payload snapshots) and the
orchestration between subsystems; the mechanics live in server/*.

The canonical option-chain runtime is import-safe and receives explicit
configuration from the application layer.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent.parent
# This composition root now lives under src/ (the old backend/ layout was
# migrated away). Inserting src/ keeps direct invocations working the same way
# `PYTHONPATH=src python3 -m main` does.
sys.path.insert(0, str(SCRIPT_DIR.parent))

import orjson
from server import runtime_state

from infrastructure.config import settings as _broker_settings  # noqa: E402
from server import broker_services  # noqa: E402  (imports config + brokers.*)
from server import feed_manager  # noqa: E402
from server.market_history_api import no_cache_middleware  # noqa: E402
from server.feeds.orchestration import _smartapi_sync_and_broadcast  # noqa: E402,F401
from market.providers import nse_bse_client as market_api  # noqa: E402
from application import option_chain_runtime  # noqa: E402

from server.websocket_payload import json_default as _json_default  # noqa: E402
from execution.paper_trading import LOT_SIZES as PT_LOT_SIZES  # noqa: E402,F401
from execution.paper_trading import _instrument_key  # noqa: E402
from backtest.replay import run_backtest  # noqa: E402
from brokers.provider_registry import supports_websocket as _provider_supports_websocket  # noqa: E402
from server.startup_configuration import resolve_default_pipeline_expiry as _resolve_default_pipeline_expiry  # noqa: E402
from server.core_runtime_assembly import build_core_runtime  # noqa: E402
from server.runtime_stack import build_runtime_stack  # noqa: E402
from server.process_bootstrap import bootstrap_process  # noqa: E402
logger = logging.getLogger("mterminals.server")


def _broker_lot_size(symbol):
    """Load broker instrument metadata only when a live lookup is requested."""
    if not broker_services.BROKER_SERVICES_ENABLED:
        raise RuntimeError("broker lot-size resolver is disabled")
    from brokers.smartapi.instruments import get_lot_size

    return get_lot_size(symbol)


def _fetch_broker_futures(symbol, which):
    """Keep broker-heavy futures modules outside public-only startup."""
    from application.market_pipeline.futures import fetch_futures_wide

    return fetch_futures_wide(symbol, which=which)

def _compose_application():
    """Bootstrap config, assemble runtime services, and wire the server app."""
    encode = lambda message: orjson.dumps(message, default=_json_default).decode()
    bootstrap = bootstrap_process(
        project_root=PROJECT_ROOT,
        runtime_state=runtime_state,
        broker_services=broker_services,
        broker_settings=_broker_settings,
        instrument_key=_instrument_key,
        lot_size_resolver=_broker_lot_size,
        supports_websocket=_provider_supports_websocket,
    )
    core = build_core_runtime(
        runtime_state=runtime_state,
        args=bootstrap.args,
        paper_engine=bootstrap.runtime.paper_engine,
        paper_price_book=bootstrap.runtime.paper_price_book,
        instrument_key=_instrument_key,
        origin_allowed=bootstrap.origin_policy,
        json_default=_json_default,
        encode=encode,
        market_api=market_api,
        broker_futures_fetcher=_fetch_broker_futures,
        activate_provider=broker_services.md_set_active_provider,
        resolve_default_expiry=_resolve_default_pipeline_expiry,
        invoke_analytics=option_chain_runtime.main,
        broker_services_enabled=runtime_state.USE_SMARTAPI,
        provider_keys=broker_services.MD_PROVIDER_KEYS,
        supports_websocket=_provider_supports_websocket,
        feed_manager=feed_manager,
        report=bootstrap.report,
        pipeline_timeout_seconds=runtime_state.PIPELINE_TIMEOUT_SECONDS,
    )
    stack = build_runtime_stack(
        runtime_state=runtime_state,
        core_runtime=core,
        live_trading_config=bootstrap.live_trading,
        paper_engine=bootstrap.runtime.paper_engine,
        paper_price_book=bootstrap.runtime.paper_price_book,
        eod_trigger_time=bootstrap.runtime.eod_trigger_time,
        position_reconcile_seconds=bootstrap.live_trading.reconcile_seconds,
        host=bootstrap.startup.host,
        http_port=bootstrap.startup.http_port,
        middleware=no_cache_middleware,
        origin_allowed=bootstrap.origin_policy,
        encode=encode,
        decode=orjson.loads,
        broker_services=broker_services,
        broker_settings=_broker_settings,
        feed_manager=feed_manager,
        logger=logger,
        report=bootstrap.report,
        run_backtest_call=lambda *args, **kwargs: run_backtest(*args, **kwargs),
    )
    return bootstrap, core, stack


_PROCESS_BOOTSTRAP, _CORE_RUNTIME, _RUNTIME_STACK = _compose_application()
PT_ENGINE = _PROCESS_BOOTSTRAP.runtime.paper_engine
broadcast = _CORE_RUNTIME.broadcast
_ANALYTICS_RUNTIME = _CORE_RUNTIME.analytics
_SYMBOL_SWITCHER = _CORE_RUNTIME.symbol_switcher
_DATA_SOURCE_SWITCHER = _CORE_RUNTIME.data_source_switcher
_LIVE_TRADING_RUNTIME = _RUNTIME_STACK.live_trading
_TRADING_SUPERVISOR = _LIVE_TRADING_RUNTIME.supervisor
_POSITION_RECONCILER = _LIVE_TRADING_RUNTIME.position_reconciler
_LIVE_ORDERS = _LIVE_TRADING_RUNTIME.orders
_ORDER_SUBMISSION = _LIVE_TRADING_RUNTIME.submission
_resolve_live_order_token = _LIVE_TRADING_RUNTIME.resolve_token
_SERVER_APPLICATION = _RUNTIME_STACK.application
_HEALTH_SNAPSHOT = _SERVER_APPLICATION.health_snapshot


async def main():
    await _SERVER_APPLICATION.run()


if __name__ == "__main__":
    asyncio.run(main())
