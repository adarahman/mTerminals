"""HTTP route and bind configuration assembly for the live server."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from server.http_app import ServerConfig, start_http_server
from server.routes import ServerRoutes


@dataclass(frozen=True)
class HttpRuntime:
    """A fully assembled HTTP server that can be started by the lifecycle."""

    routes: ServerRoutes
    host: str
    port: int
    symbol: Callable[[], str]
    middleware: Any
    starter: Callable[[ServerRoutes, ServerConfig], Awaitable[Any]] = start_http_server

    @property
    def config(self) -> ServerConfig:
        return ServerConfig(
            host=self.host,
            port=self.port,
            symbol=self.symbol(),
            middleware=self.middleware,
        )

    async def start(self):
        return await self.starter(self.routes, self.config)


def build_http_runtime(
    *,
    health,
    broker_health,
    metrics,
    websocket,
    bridge_websocket,
    spot_history,
    history,
    backtest,
    lot_sizes,
    symbols,
    host: str,
    port: int,
    symbol: Callable[[], str],
    middleware,
    mobile_websocket=None,
    commodity_quote=None,
    commodity_futures_expiries=None,
    commodity_option_chain=None,
    commodity_news=None,
    commodity_inventory=None,
    commodity_benchmarks=None,
    commodity_symbols=None,
    broker_trades=None,
    broker_holdings=None,
    broker_account=None,
    broker_positions=None,
    broker_orders=None,
    broker_order_action=None,
    paper_import_broker=None,
    currency_quote=None,
    currency_option_chain=None,
    market_breadth=None,
    equity_quote=None,
    equity_financials=None,
    equity_profile=None,
    short_horizon_calibration=None,
    chain_replay=None,
    broker_external_sync=None,
    historical_experience=None,
    starter=start_http_server,
) -> HttpRuntime:
    """Assemble HTTP routes and bind configuration from app-level handlers."""
    return HttpRuntime(
        routes=ServerRoutes(
            health=health,
            broker_health=broker_health,
            metrics=metrics,
            websocket=websocket,
            bridge_websocket=bridge_websocket,
            spot_history=spot_history,
            history=history,
            backtest=backtest,
            lot_sizes=lot_sizes,
            symbols=symbols,
            mobile_websocket=mobile_websocket,
            commodity_quote=commodity_quote,
            commodity_futures_expiries=commodity_futures_expiries,
            commodity_option_chain=commodity_option_chain,
            commodity_news=commodity_news,
            commodity_inventory=commodity_inventory,
            commodity_benchmarks=commodity_benchmarks,
            commodity_symbols=commodity_symbols,
            broker_trades=broker_trades,
            broker_holdings=broker_holdings,
            broker_account=broker_account,
            broker_positions=broker_positions,
            broker_orders=broker_orders,
            broker_order_action=broker_order_action,
            paper_import_broker=paper_import_broker,
            currency_quote=currency_quote,
            currency_option_chain=currency_option_chain,
            market_breadth=market_breadth,
            equity_quote=equity_quote,
            equity_financials=equity_financials,
            equity_profile=equity_profile,
            short_horizon_calibration=short_horizon_calibration,
            chain_replay=chain_replay,
            broker_external_sync=broker_external_sync,
            historical_experience=historical_experience,
        ),
        host=host,
        port=port,
        symbol=symbol,
        middleware=middleware,
        starter=starter,
    )
