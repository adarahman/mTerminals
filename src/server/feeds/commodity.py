"""Multi-broker MCX commodity futures WebSocket subscription and tick relay."""
from __future__ import annotations

import asyncio
from datetime import datetime
import logging
from typing import Any, Callable

from market.depth import extract_quote_depth
from server import feed_manager

_LOGGER = logging.getLogger("mterminals.server.feeds.commodity")

COMMODITY_SYMBOLS = (
    "ALUMINIUM", "COPPER", "CRUDEOIL", "GOLD", "GOLDM",
    "LEAD", "NATURALGAS", "SILVER", "SILVERM", "ZINC",
)

_BROADCAST: Callable[..., Any] | None = None


def configure_broadcast(broadcast: Callable[..., Any] | None) -> None:
    """Bind the app websocket broadcast coroutine used for commodityQuote ticks."""
    global _BROADCAST
    _BROADCAST = broadcast


_COMMODITY_FUTURE_SLOTS = ("NEAR", "NEXT", "FAR")


def _resolve_smartapi_contracts():
    from brokers.smartapi.instruments import get_commodity_futures_contract
    from server.broker_services import EXCHANGE_TYPE

    contracts = {}
    for symbol in COMMODITY_SYMBOLS:
        for which in _COMMODITY_FUTURE_SLOTS:
            contract = get_commodity_futures_contract(symbol, which=which)
            if not contract or not contract.get("token"):
                continue
            token = str(contract["token"])
            contracts.setdefault(token, {"symbol": symbol, "contract": contract})
    return contracts, lambda stream, items: stream.subscribe(EXCHANGE_TYPE["MCX_FO"], list(items))


def _resolve_upstox_contracts():
    from brokers.upstox.market_data import UpstoxMarketData

    contracts = {}
    today = datetime.now().date()
    for symbol in COMMODITY_SYMBOLS:
        rows = [
            row for row in UpstoxMarketData._commodity_rows(symbol, {"FUT", "FUTCOM"})
            if row.get("instrument_key") and UpstoxMarketData._commodity_expiry(row)
        ]
        dated = sorted(
            ((UpstoxMarketData._commodity_expiry(row), row) for row in rows),
            key=lambda pair: pair[0],
        )
        live = [(exp, row) for exp, row in dated if exp.date() >= today]
        for exp_dt, row in (live or dated)[:len(_COMMODITY_FUTURE_SLOTS)]:
            token = str(row["instrument_key"])
            tsym = row.get("trading_symbol") or row.get("tradingsymbol") or symbol
            contracts.setdefault(
                token,
                {
                    "symbol": symbol,
                    "contract": {
                        "symbol": tsym,
                        "lotsize": row.get("lot_size"),
                        "expiry": exp_dt.strftime("%d-%b-%Y"),
                    },
                },
            )
    return contracts, lambda stream, items: stream.subscribe(list(items))


def _resolve_kotak_contracts():
    from brokers.kotak._md.contracts import _contracts_for, _parse_expiry_date

    contracts = {}
    today = datetime.now().date()
    for symbol in COMMODITY_SYMBOLS:
        rows = _contracts_for(symbol)
        candidates = []
        for row in rows:
            if row.get("option_type") != "FUT" or not row.get("token"):
                continue
            exp_dt = _parse_expiry_date(row.get("expiry"))
            if exp_dt is not None and exp_dt >= today:
                candidates.append((exp_dt, row))
        if not candidates:
            continue
        candidates.sort(key=lambda pair: pair[0])
        for _exp_dt, row in candidates[:len(_COMMODITY_FUTURE_SLOTS)]:
            token = str(row["token"])
            contracts.setdefault(
                token,
                {
                    "symbol": symbol,
                    "contract": {
                        "symbol": row.get("tradingsymbol") or symbol,
                        "lotsize": row.get("lot_size"),
                        "expiry": row.get("expiry"),
                    },
                },
            )
    return contracts, lambda stream, items: stream.subscribe([
        {"instrument_token": tok, "exchange_segment": "mcx_fo", "isIndex": False}
        for tok in items
    ])


def _resolve_shoonya_contracts():
    from brokers.shoonya.client import _session
    from brokers.smartapi.instruments import get_commodity_futures_contract

    contracts = {}
    for symbol in COMMODITY_SYMBOLS:
        values = None
        for which in _COMMODITY_FUTURE_SLOTS:
            contract = get_commodity_futures_contract(symbol, which=which)
            if not contract:
                continue
            if values is None:
                result = _session.api.searchscrip(exchange="MCX", searchtext=symbol)
                values = (result or {}).get("values") or []
            expiry_dt = datetime.strptime(contract["expiry"], "%d%b%Y")
            expiry_short = expiry_dt.strftime("%d%b%y").upper()
            candidates = [
                row for row in values
                if str(row.get("tsym") or "").upper().startswith(symbol + expiry_short)
                and str(row.get("tsym") or "").upper().endswith(("F", "FUT"))
                and row.get("token")
            ]
            if not candidates:
                continue
            row = candidates[0]
            token = f"MCX|{row['token']}"
            contracts.setdefault(
                token,
                {
                    "symbol": symbol,
                    "contract": {
                        "symbol": row.get("tsym"),
                        "lotsize": contract.get("lotsize"),
                        "expiry": expiry_dt.strftime("%d-%b-%Y"),
                    },
                },
            )
    return contracts, lambda stream, items: stream.subscribe(list(items))


_RESOLVERS = {
    "SMARTAPI": _resolve_smartapi_contracts,
    "UPSTOX": _resolve_upstox_contracts,
    "KOTAK": _resolve_kotak_contracts,
    "SHOONYA": _resolve_shoonya_contracts,
}


def subscribe_commodity_futures(
    provider: str,
    state: Any,
    loop: Any,
    *,
    report: Callable[[str], None] | None = None,
) -> None:
    """Subscribe a provider's active stream to NEAR, NEXT, and FAR MCX futures."""
    provider = str(provider or "").upper()
    stream = getattr(state, "stream", None)
    if stream is None or getattr(stream, "add_tick_listener", None) is None:
        return
    if getattr(state, "commodity_stream", None) is stream and getattr(state, "commodity_tokens", None):
        return
    resolver = _RESOLVERS.get(provider)
    if resolver is None:
        return
    try:
        contracts, subscribe_fn = resolver()
        if not contracts or getattr(state, "stream", None) is not stream:
            return
        state.commodity_tokens = contracts
        state.commodity_stream = stream
        listener = lambda tick: handle_commodity_tick(provider, state, tick)  # noqa: E731
        state.commodity_listener = listener
        stream.add_tick_listener(listener)
        if getattr(state, "loop", None) is None and loop is not None:
            state.loop = loop
        subscribe_fn(stream, contracts)
        if report:
            report(f"[{provider.lower()}] Subscribed to {len(contracts)} MCX futures contracts")
    except Exception as exc:  # noqa: BLE001 - REST quote remains fallback
        _LOGGER.warning("[%s] MCX subscription setup failed: %s", provider.lower(), exc)


def handle_commodity_tick(
    provider: str,
    state: Any,
    tick: dict,
    *,
    broadcast: Callable[..., Any] | None = None,
) -> None:
    """Broadcast a normalized commodity future tick if this provider is active."""
    target_broadcast = broadcast if broadcast is not None else _BROADCAST
    if target_broadcast is None:
        return
    provider = str(provider or "").upper()
    if not feed_manager._feed_allowed(provider):
        return
    meta = (getattr(state, "commodity_tokens", None) or {}).get(str(tick.get("token")))
    if not meta:
        return
    ltp = tick.get("last_traded_price")
    if ltp is None:
        return
    contract = meta["contract"]
    close = tick.get("closed_price")
    change = round(float(ltp) - float(close), 2) if close not in (None, 0) else None
    pct_change = round(change / float(close) * 100.0, 2) if change is not None else None
    quote = {
        "Contract": contract.get("symbol"),
        "Underlying": meta["symbol"],
        "Exchange": "MCX",
        "LotSize": contract.get("lotsize"),
        "Expiry": contract.get("expiry"),
        "LTP": ltp,
        "Change": change,
        "PctChange": pct_change,
        "Open": tick.get("open_price_of_the_day"),
        "High": tick.get("high_price_of_the_day"),
        "Low": tick.get("low_price_of_the_day"),
        "PrevClose": close,
        "Volume": tick.get("volume_trade_for_the_day"),
        "OI": tick.get("open_interest"),
        "FutSource": f"{provider}_WS",
    }
    depth = extract_quote_depth(tick)
    if (
        depth["buy"]
        or depth["sell"]
        or depth["bidPrice"] is not None
        or depth["askPrice"] is not None
        or depth["totalBidQty"] is not None
        or depth["totalAskQty"] is not None
    ):
        quote["Depth"] = depth
    loop = getattr(state, "loop", None)
    if loop is None:
        return
    try:
        from server.paper_portfolio import publish_commodity_prices
        asyncio.run_coroutine_threadsafe(
            publish_commodity_prices(meta["symbol"], future_quote=quote),
            loop,
        )
    except Exception:
        pass
    asyncio.run_coroutine_threadsafe(
        target_broadcast({
            "type": "commodityQuote",
            "payload": {"symbol": meta["symbol"], "provider": provider, "quote": quote},
        }),
        loop,
    )
