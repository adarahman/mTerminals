"""Dependency-injected aiohttp application bootstrap."""
from __future__ import annotations

import ipaddress
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from aiohttp import web

from server.routes import ServerRoutes
from server.websocket_security import build_allowed_origins


@dataclass(frozen=True)
class ServerConfig:
    host: str
    port: int
    symbol: str
    middleware: Callable[..., Any]
    frontend_dir: Path = Path(__file__).resolve().parents[2] / "frontend"


@web.middleware
async def local_dashboard_only(request, handler):
    """Only the token-authenticated mobile route is available over the LAN."""
    if request.path != "/mobile-ws":
        try:
            address = ipaddress.ip_address(request.remote or "")
            local = address.is_loopback or (
                isinstance(address, ipaddress.IPv6Address)
                and address.ipv4_mapped is not None
                and address.ipv4_mapped.is_loopback
            )
        except ValueError:
            local = False
        if not local:
            return web.Response(status=403, text="Dashboard is local-only")
    return await handler(request)


def mobile_enabled() -> bool:
    return os.getenv("MTERMINALS_MOBILE_WS_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"}


def same_origin_mutations(allowed_origins):
    """Reject cross-origin browser requests to state-changing HTTP routes."""
    protected_paths = {
        "/api/broker/orders/action",
        "/api/paper/import-broker",
        "/api/broker/external-sync",
    }

    @web.middleware
    async def check_origin(request, handler):
        if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.path in protected_paths:
            origin = request.headers.get("Origin")
            if origin not in allowed_origins:
                return web.json_response({"error": "Request origin is not allowed"}, status=403)
        return await handler(request)

    return check_origin


def same_origin_account_reads(allowed_origins):
    """Prevent cross-origin browser reads of private broker account data."""
    protected_paths = {
        "/api/broker/trades",
        "/api/broker/holdings",
        "/api/broker/account",
        "/api/broker/positions",
        "/api/broker/orders",
    }

    @web.middleware
    async def check_origin(request, handler):
        if request.method == "GET" and request.path in protected_paths:
            origin = request.headers.get("Origin")
            if origin is not None and origin not in allowed_origins:
                return web.json_response({"error": "Request origin is not allowed"}, status=403)
        return await handler(request)

    return check_origin


def create_app(routes: ServerRoutes, config: ServerConfig) -> web.Application:
    """Build the HTTP application without importing runtime state."""
    allowed_origins = build_allowed_origins(
        config.host,
        config.port,
        os.getenv("ALLOWED_ORIGINS", "").split(","),
    )
    app = web.Application(
        middlewares=[
            local_dashboard_only,
            same_origin_mutations(allowed_origins),
            same_origin_account_reads(allowed_origins),
            config.middleware,
        ]
    )
    if mobile_enabled() and routes.mobile_websocket is not None:
        if not os.getenv("MTERMINALS_MOBILE_TOKEN", "").strip():
            raise RuntimeError("Mobile access requires MTERMINALS_MOBILE_TOKEN")
        app.router.add_get("/mobile-ws", routes.mobile_websocket)
    app.router.add_get("/health", routes.health)
    app.router.add_get("/metrics", routes.metrics)
    app.router.add_get("/ws", routes.websocket)
    app.router.add_get("/bridge", routes.bridge_websocket)
    app.router.add_get("/dashboard-relay", routes.bridge_websocket)
    app.router.add_get("/api/spot-history", routes.spot_history)
    app.router.add_get("/api/history", routes.history)
    app.router.add_get("/api/backtest", routes.backtest)
    app.router.add_get("/api/lot-sizes", routes.lot_sizes)
    app.router.add_get("/api/symbols", routes.symbols)
    if routes.commodity_quote is not None:
        app.router.add_get("/api/commodities/quote", routes.commodity_quote)
    if routes.commodity_futures_expiries is not None:
        app.router.add_get(
            "/api/commodities/futures-expiries", routes.commodity_futures_expiries
        )
    if routes.commodity_option_chain is not None:
        app.router.add_get(
            "/api/commodities/option-chain", routes.commodity_option_chain
        )
    if routes.commodity_news is not None:
        app.router.add_get("/api/commodities/news", routes.commodity_news)
    if routes.commodity_inventory is not None:
        app.router.add_get("/api/commodities/inventory", routes.commodity_inventory)
    if routes.commodity_benchmarks is not None:
        app.router.add_get("/api/commodities/benchmarks", routes.commodity_benchmarks)
    if routes.commodity_symbols is not None:
        app.router.add_get("/api/commodities/symbols", routes.commodity_symbols)
    if routes.broker_trades is not None:
        app.router.add_get("/api/broker/trades", routes.broker_trades)
    if routes.broker_holdings is not None:
        app.router.add_get("/api/broker/holdings", routes.broker_holdings)
    if routes.broker_account is not None:
        app.router.add_get("/api/broker/account", routes.broker_account)
    if routes.broker_positions is not None:
        app.router.add_get("/api/broker/positions", routes.broker_positions)
    if routes.broker_orders is not None:
        app.router.add_get("/api/broker/orders", routes.broker_orders)
    if routes.broker_order_action is not None:
        app.router.add_post("/api/broker/orders/action", routes.broker_order_action)
    if routes.paper_import_broker is not None:
        app.router.add_post("/api/paper/import-broker", routes.paper_import_broker)
    if routes.currency_quote is not None:
        app.router.add_get("/api/currency/quote", routes.currency_quote)
    if routes.currency_option_chain is not None:
        app.router.add_get("/api/currency/option-chain", routes.currency_option_chain)
    if routes.market_breadth is not None:
        app.router.add_get("/api/market/breadth", routes.market_breadth)
    if routes.equity_quote is not None:
        app.router.add_get("/api/equity/quote", routes.equity_quote)
    if routes.equity_financials is not None:
        app.router.add_get("/api/equity/financials", routes.equity_financials)
    if routes.equity_profile is not None:
        app.router.add_get("/api/equity/profile", routes.equity_profile)
    app.router.add_get("/api/broker-health", routes.broker_health)
    if routes.short_horizon_calibration is not None:
        app.router.add_get(
            "/api/short-horizon/calibration", routes.short_horizon_calibration
        )
    if routes.historical_experience is not None:
        app.router.add_get(
            "/api/decision/historical-experience", routes.historical_experience
        )
    if routes.chain_replay is not None:
        app.router.add_get("/api/chain-replay", routes.chain_replay)
    if routes.broker_external_sync is not None:
        app.router.add_get("/api/broker/external-sync", routes.broker_external_sync)
        app.router.add_post("/api/broker/external-sync", routes.broker_external_sync)
    app.router.add_static("/", path=config.frontend_dir, name="static")
    return app


async def start_http_server(routes: ServerRoutes, config: ServerConfig):
    app = create_app(routes, config)
    runner = web.AppRunner(app)
    await runner.setup()
    host = "0.0.0.0" if mobile_enabled() else config.host
    site = web.TCPSite(runner, host, config.port)
    await site.start()

    print(f"[http] serving static files at http://{config.host}:{config.port}/")
    print(
        "[http] Dashboard available at "
        f"http://{config.host}:{config.port}/dist/Dashboard/DashboardPro.html"
    )
    print(
        f"[ws] WebSocket endpoint at ws://{config.host}:{config.port}/ws "
        f"symbol={config.symbol}"
    )
    return runner
