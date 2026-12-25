"""Assembly boundary for HTTP APIs and the server application lifecycle."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from application.lifecycle import ApplicationLifecycle
from server.backtest_api import handle_backtest
from server.commodity_prices_api import CommodityPricesApi
from server.currency_rates_api import CurrencyRatesApi
from server.market_breadth_api import MarketBreadthApi
from server.equity_stock_api import EquityStockApi
from server.health_api import (
    broker_health,
    build_health_snapshot,
    health_handler,
    log_health_transition,
    metrics_handler,
)
from server.health_runtime import RuntimeHealthSnapshot
from server.http_runtime import HttpRuntime, build_http_runtime
from server.market_history_api import MarketHistoryApi
from server.routes import HttpRouteHandlers
from server.runtime_services import ServerRuntimeServices, flush_oi_history


def _start_nifty_cas_feed() -> None:
    from application.cas_indicative import start_nifty_cas_feed

    start_nifty_cas_feed()


@dataclass(frozen=True, slots=True)
class ServerApplication:
    runtime_state: Any
    feed_manager: Any
    health_snapshot: RuntimeHealthSnapshot
    history_api: MarketHistoryApi
    http: HttpRuntime
    services: ServerRuntimeServices

    async def run(self) -> None:
        from infrastructure.logging import configure_logging

        lifecycle = ApplicationLifecycle(
            validate_startup=self.services.validate_startup,
            configure_logging=configure_logging,
            start_http_server=self.http.start,
            set_main_loop=self.services.set_main_loop,
            start_live_services=self.services.start_live_services,
            background_jobs=self.services.background_jobs,
            create_background_task=self.feed_manager._create_background_task,
            run_engine=self.runtime_state.MARKET_ENGINE_CYCLE.run_forever,
            background_tasks=lambda: self.runtime_state.BACKGROUND_TASKS,
            close_relay=lambda: self.runtime_state.NODE_RELAY.close(),
            flush_state=self.services.flush_state,
        )
        await lifecycle.run()


def build_server_application(
    *,
    runtime_state: Any,
    feed_manager: Any,
    host: str,
    http_port: int,
    middleware: Any,
    dashboard_websocket: Callable[..., Any],
    bridge: Any,
    broker_services_enabled: bool,
    index_tokens: dict,
    get_candle_data: Callable[..., Any],
    get_index_candles: Callable[..., Any],
    run_backtest_call: Callable[..., Any],
    feed_allowed: Callable[[str], bool],
    market_session_status: Callable[..., Any],
    host_is_loopback: Callable[[str], bool],
    index_quotes: Callable[..., Any],
    provider_quotes: Callable[..., Any],
    algo_status: Callable[..., Any],
    reconcile: Callable[..., Any],
    live_trading_enabled: bool,
    get_fno_symbols: Callable[[], Any],
    kill_switch_active: Callable[[], bool] | None = None,
    account_guard: Callable[[], Any] | None = None,
) -> ServerApplication:
    commodity_prices = CommodityPricesApi()
    market_breadth = MarketBreadthApi()
    if hasattr(bridge, "set_market_breadth"):
        bridge.set_market_breadth(market_breadth)
    history_api = MarketHistoryApi(
        state=lambda: {
            "symbol": runtime_state.MARKET_SELECTION.symbol,
            "broker_services_enabled": broker_services_enabled,
            "index_tokens": index_tokens,
        },
        get_candle_data=lambda *args, **kwargs: get_candle_data(*args, **kwargs),
        get_index_candles=lambda *args, **kwargs: get_index_candles(*args, **kwargs),
        benchmark_history=commodity_prices.benchmark_history,
    )
    health_snapshot = RuntimeHealthSnapshot(
        runtime_state=runtime_state,
        feed_allowed=feed_allowed,
        market_session_status=market_session_status,
        build_snapshot=build_health_snapshot,
    )
    handlers = HttpRouteHandlers(
        history_api=history_api,
        backtest_response=handle_backtest,
        default_symbol=lambda: runtime_state.MARKET_SELECTION.symbol,
        run_backtest=run_backtest_call,
        health_response=health_handler,
        health_snapshot=health_snapshot.build,
        record_health_transition=log_health_transition,
        metrics_response=metrics_handler,
        metrics=runtime_state.METRICS,
        symbols=get_fno_symbols,
        commodity_prices=commodity_prices,
        currency_rates=CurrencyRatesApi(),
        market_breadth=market_breadth,
        equity_quote=EquityStockApi(),
        live_trading_enabled=live_trading_enabled,
        kill_switch_active=kill_switch_active or (
            lambda: bool(getattr(runtime_state, "LIVE_TRADING_KILL_SWITCH_ACTIVE", False))
        ),
        account_guard=account_guard,
    )
    runtime_state.HTTP_ROUTE_HANDLERS = handlers
    http = build_http_runtime(
        health=handlers.health,
        broker_health=broker_health,
        metrics=handlers.metrics,
        websocket=dashboard_websocket,
        bridge_websocket=bridge.handle,
        mobile_websocket=bridge.handle_mobile,
        spot_history=handlers.spot_history,
        history=handlers.history,
        backtest=handlers.backtest,
        lot_sizes=handlers.lot_sizes,
        symbols=handlers.symbols,
        commodity_quote=handlers.commodity_quote,
        commodity_futures_expiries=handlers.commodity_futures_expiries,
        commodity_option_chain=handlers.commodity_option_chain,
        commodity_news=handlers.commodity_news,
        commodity_inventory=handlers.commodity_inventory,
        commodity_benchmarks=handlers.commodity_benchmarks,
        commodity_symbols=handlers.commodity_symbols,
        broker_trades=handlers.broker_trades,
        broker_holdings=handlers.broker_holdings,
        broker_account=handlers.broker_account,
        broker_positions=handlers.broker_positions,
        broker_orders=handlers.broker_orders,
        broker_order_action=handlers.broker_order_action,
        paper_import_broker=handlers.paper_import_broker,
        currency_quote=handlers.currency_quote,
        currency_option_chain=handlers.currency_option_chain,
        market_breadth=handlers.market_breadth,
        equity_quote=handlers.equity_quote,
        equity_financials=handlers.equity_financials,
        equity_profile=handlers.equity_profile,
        short_horizon_calibration=handlers.short_horizon_calibration,
        chain_replay=handlers.chain_replay,
        broker_external_sync=handlers.broker_external_sync,
        historical_experience=handlers.historical_experience,
        host=host,
        port=http_port,
        symbol=lambda: runtime_state.MARKET_SELECTION.symbol,
        middleware=middleware,
    )
    services = ServerRuntimeServices(
        host=host,
        runtime_state=runtime_state,
        feed_manager=feed_manager,
        host_is_loopback=host_is_loopback,
        index_quotes=index_quotes,
        provider_quotes=provider_quotes,
        bridge=bridge.run,
        algo_status=algo_status,
        reconcile=reconcile,
        live_trading_enabled=live_trading_enabled,
        flush_history=flush_oi_history,
        start_cas_feed=_start_nifty_cas_feed,
    )
    return ServerApplication(
        runtime_state=runtime_state,
        feed_manager=feed_manager,
        health_snapshot=health_snapshot,
        history_api=history_api,
        http=http,
        services=services,
    )
