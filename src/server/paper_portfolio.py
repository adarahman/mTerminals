"""Paper portfolio presentation and dashboard publication."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, MutableMapping
from typing import Any

from execution.paper_trading import _instrument_key, _normalize_dash_expiry


class PaperPriceBook:
    MAX_CACHED_INSTRUMENTS = 2048

    def __init__(
        self,
        last_known: MutableMapping[str, Any],
        instrument_key: Callable[[str, str, Any, str], str],
    ) -> None:
        self._last_known = last_known
        self._instrument_key = instrument_key

    def record_prices(self, prices: Mapping[str, float]) -> None:
        """Merge external instrument LTPs (e.g. MCX futures/options) into the price book."""
        for key, value in (prices or {}).items():
            if value is None:
                continue
            self._last_known.pop(key, None)
            self._last_known[key] = value
        while len(self._last_known) > self.MAX_CACHED_INSTRUMENTS:
            self._last_known.pop(next(iter(self._last_known)))

    def build(self, payload) -> dict:
        prices = {}
        if not payload or not payload.get("symbol"):
            return dict(self._last_known)
        symbol = payload["symbol"]
        spot = payload.get("spot")
        if spot is not None:
            prices[self._instrument_key(symbol, "", None, "INDEX")] = spot
        expiry = payload.get("expiry") or ""
        future = payload.get("futLTP")
        if future is not None:
            prices[self._instrument_key(symbol, expiry, None, "FUT")] = future
        chains = payload.get("chains") or {}
        if not chains and expiry:
            chains = {expiry: payload.get("chain") or []}
        for chain_expiry, rows in chains.items():
            for row in rows or []:
                strike = row.get("strike")
                if strike is None:
                    continue
                for option_type, field in (("CE", "ceLTP"), ("PE", "peLTP")):
                    if row.get(field) is not None:
                        key = self._instrument_key(
                            symbol, chain_expiry, strike, option_type
                        )
                        prices[key] = row[field]
        # Refresh insertion order for active instruments and cap historical
        # symbol/expiry entries accumulated over this process lifetime.
        for key, value in prices.items():
            self._last_known.pop(key, None)
            self._last_known[key] = value
        while len(self._last_known) > self.MAX_CACHED_INSTRUMENTS:
            self._last_known.pop(next(iter(self._last_known)))
        return dict(self._last_known)


class PaperPortfolioService:
    """Own portfolio snapshots shared by ticks, orders, and handshakes."""

    def __init__(
        self,
        *,
        engine,
        price_book,
        instrument_key: Callable[..., str],
        broadcast: Callable[[dict], Awaitable[None]],
        last_payload: Callable[[], dict | None],
    ) -> None:
        self._engine = engine
        self._price_book = price_book
        self._instrument_key = instrument_key
        self._broadcast = broadcast
        self._last_payload = last_payload
        self._last_broadcast_prices = None
        self._last_broadcast_snapshot = None

    def current_prices(self) -> dict[str, float]:
        return self._price_book.build(self._last_payload())

    def snapshot(self, current_prices: dict[str, float]) -> tuple[dict, list]:
        portfolio = self._engine.get_portfolio_summary(current_prices)
        payload = self._last_payload() or {}
        symbol = payload.get("symbol") or "NIFTY"
        spot = current_prices.get(
            self._instrument_key(symbol, "", None, "INDEX")
        )
        if spot is None:
            spot = payload.get("spot")
        portfolio["funds"] = self._engine.get_fund_summary(
            spot_price=spot,
            current_prices=current_prices,
        )
        return portfolio, self._engine.get_orders()

    def handshake_snapshot(self) -> tuple[dict, list]:
        return self.snapshot(self.current_prices())

    async def broadcast(
        self, current_prices: dict[str, float], *, force: bool = False
    ) -> None:
        if (not force and self._last_broadcast_prices == current_prices
                and self._last_broadcast_snapshot is not None):
            return
        portfolio, orders = self.snapshot(current_prices)
        snapshot = (portfolio, orders)
        if force or snapshot != self._last_broadcast_snapshot:
            await self._broadcast({"type": "portfolio", "payload": portfolio})
            await self._broadcast({"type": "orders", "payload": orders})
        self._last_broadcast_prices = dict(current_prices)
        self._last_broadcast_snapshot = snapshot

    async def broadcast_from_feed(self, payload: dict[str, Any]) -> None:
        current_prices = self._price_book.build(payload)
        order_filled = self._engine.check_pending_orders(current_prices)
        await self.broadcast(current_prices, force=bool(order_filled))

    async def broadcast_from_external_prices(
        self, prices: Mapping[str, float], *, symbols: set[str] | None = None
    ) -> None:
        """Record external (e.g. commodity) prices, fill crossed limits, and broadcast if relevant."""
        if not prices:
            return
        if hasattr(self._price_book, "record_prices"):
            self._price_book.record_prices(prices)
        current_prices = self.current_prices()
        order_filled = self._engine.check_pending_orders(current_prices)
        target_symbols = {str(s).upper() for s in (symbols or ()) if s}
        has_open_position = any(
            str(pos.get("symbol") or "").upper() in target_symbols
            for pos in (self._engine.get_positions(current_prices) if target_symbols else [])
        )
        if order_filled or has_open_position:
            await self.broadcast(current_prices, force=bool(order_filled))

    async def broadcast_after_action(self, current_prices: dict[str, float]) -> None:
        """Publish immediately after an explicit order/import action."""
        await self.broadcast(current_prices, force=True)

    def invalidate_broadcast_cache(self) -> None:
        self._last_broadcast_prices = None


def collect_commodity_prices(
    symbol: str,
    *,
    future_quote: Mapping[str, Any] | None = None,
    chain: Mapping[str, Any] | None = None,
) -> dict[str, float]:
    """Build instrument_key -> LTP entries from MCX futures quote and/or option chain."""
    sym = str(symbol or "").strip().upper()
    if not sym:
        return {}
    prices: dict[str, float] = {}
    if isinstance(future_quote, Mapping):
        ltp = future_quote.get("LTP")
        expiry = _normalize_dash_expiry(str(future_quote.get("Expiry") or ""))
        try:
            ltp_val = float(ltp)
        except (TypeError, ValueError):
            ltp_val = 0.0
        if ltp_val > 0 and expiry:
            prices[_instrument_key(sym, expiry, None, "FUT")] = ltp_val
    if isinstance(chain, Mapping):
        chain_expiry = _normalize_dash_expiry(str(chain.get("expiry") or ""))
        if chain_expiry:
            for row in chain.get("rows") or []:
                if not isinstance(row, Mapping):
                    continue
                try:
                    strike = float(row.get("strike"))
                except (TypeError, ValueError):
                    continue
                side = str(row.get("type") or "").strip().upper()
                if side in ("CE", "PE"):
                    try:
                        ltp_val = float(row.get("ltp"))
                    except (TypeError, ValueError):
                        ltp_val = 0.0
                    if ltp_val > 0:
                        prices[_instrument_key(sym, chain_expiry, strike, side)] = ltp_val
                    continue
                for opt_type, field in (("CE", "ceLTP"), ("PE", "peLTP")):
                    try:
                        ltp_val = float(row.get(field))
                    except (TypeError, ValueError):
                        ltp_val = 0.0
                    if ltp_val > 0:
                        prices[_instrument_key(sym, chain_expiry, strike, opt_type)] = ltp_val
    return prices


async def publish_commodity_prices(
    symbol: str,
    *,
    future_quote: Mapping[str, Any] | None = None,
    chain: Mapping[str, Any] | None = None,
) -> None:
    """Seed live MCX prices into runtime_state and evaluate pending paper limits/MTM."""
    prices = collect_commodity_prices(symbol, future_quote=future_quote, chain=chain)
    if not prices:
        return
    try:
        from server import runtime_state
    except Exception:
        return
    last_known = getattr(runtime_state, "LAST_KNOWN_LEG_PRICES", None)
    if isinstance(last_known, dict):
        for key, value in prices.items():
            last_known.pop(key, None)
            last_known[key] = value
        while len(last_known) > PaperPriceBook.MAX_CACHED_INSTRUMENTS:
            last_known.pop(next(iter(last_known)))
    portfolio_service = getattr(runtime_state, "PAPER_PORTFOLIO", None)
    if portfolio_service is not None and hasattr(portfolio_service, "broadcast_from_external_prices"):
        await portfolio_service.broadcast_from_external_prices(
            prices, symbols={str(symbol or "").strip().upper()}
        )
