"""HTTP serialization for the decision-history backtest endpoint."""
from __future__ import annotations

import logging

from typing import Any, Awaitable, Callable

from aiohttp import web

logger = logging.getLogger(__name__)


async def handle_backtest(
    request: Any,
    *,
    default_symbol: str,
    run_backtest: Callable[..., Awaitable[Any]],
):
    """Run a requested replay and return the dashboard's stable JSON shape."""
    symbol = (request.query.get("symbol") or default_symbol).strip().upper()

    def int_param(name: str, default: int) -> int:
        raw = request.query.get(name)
        try:
            return default if raw in (None, "") else int(raw)
        except ValueError:
            return default

    enabled = lambda name: str(request.query.get(name, "")).strip().lower() in {
        "1", "true", "yes"
    }
    try:
        result = await run_backtest(
            symbol,
            start=request.query.get("start") or None,
            end=request.query.get("end") or None,
            qty_lots=int_param("qtyLots", 1),
            min_confidence=int_param("minConfidence", 40),
            cooldown_seconds=int_param("cooldownSeconds", 300),
            max_trades_per_symbol_per_day=int_param("maxTradesPerSymbolPerDay", 10),
            use_account_guard=enabled("useAccountGuard"),
            override_execute_recommended=enabled("overrideExecuteRecommended"),
            include_spreads=enabled("includeSpreads"),
        )
    except Exception as exc:
        logger.error(f"[http] /api/backtest failed for {symbol}: {exc}")
        return web.json_response({"error": str(exc)}, status=500)

    cumulative = 0.0
    equity_curve = []
    for sequence, trade in enumerate(result.closed_trades, start=1):
        cumulative += trade.pnl
        equity_curve.append(
            {"seq": sequence, "ts": trade.exit_time, "cumPnl": round(cumulative, 2)}
        )

    fields = {
        "symbol": "symbol", "expiry": "expiry", "instrumentType": "instrument_type",
        "side": "side", "strike": "strike", "qtyLots": "qty_lots",
        "entryTime": "entry_time", "entryPrice": "entry_price",
        "exitTime": "exit_time", "exitPrice": "exit_price",
        "exitReason": "exit_reason", "pnl": "pnl",
    }
    trades = [{response: getattr(trade, model) for response, model in fields.items()}
              for trade in result.trades]
    return web.json_response({
        "symbol": symbol, "summary": result.summary(), "metadata": result.metadata(),
        "trades": trades, "equityCurve": equity_curve,
    })


async def handle_chain_replay(
    request: Any,
    *,
    default_symbol: str,
):
    """Return chronological option-chain frames for interactive UI replay."""
    import asyncio

    from backtest.chain_replay import build_chain_replay

    symbol = (request.query.get("symbol") or default_symbol).strip().upper()
    start = request.query.get("start") or None
    end = request.query.get("end") or None
    expiry = request.query.get("expiry") or None
    raw_limit = request.query.get("limit")
    try:
        limit = 300 if raw_limit in (None, "") else max(10, min(1000, int(raw_limit)))
    except ValueError:
        limit = 300

    try:
        payload = await asyncio.to_thread(
            build_chain_replay,
            symbol,
            start=start,
            end=end,
            expiry=expiry,
            max_frames=limit,
        )
    except Exception as exc:
        logger.error(f"[http] /api/chain-replay failed for {symbol}: {exc}")
        return web.json_response({"error": str(exc)}, status=500)
    return web.json_response(payload)

