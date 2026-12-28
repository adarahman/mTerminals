"""HTTP route composition independent of runtime globals."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable


@dataclass(frozen=True)
class ServerRoutes:
    health: Callable[..., Any]
    broker_health: Callable[..., Any]
    metrics: Callable[..., Any]
    websocket: Callable[..., Any]
    bridge_websocket: Callable[..., Any]
    spot_history: Callable[..., Any]
    history: Callable[..., Any]
    backtest: Callable[..., Any]
    lot_sizes: Callable[..., Any]
    symbols: Callable[..., Any]
    mobile_websocket: Callable[..., Any] | None = None
    commodity_quote: Callable[..., Any] | None = None
    commodity_futures_expiries: Callable[..., Any] | None = None
    commodity_option_chain: Callable[..., Any] | None = None
    commodity_news: Callable[..., Any] | None = None
    commodity_inventory: Callable[..., Any] | None = None
    commodity_benchmarks: Callable[..., Any] | None = None
    commodity_symbols: Callable[..., Any] | None = None
    broker_trades: Callable[..., Any] | None = None
    broker_holdings: Callable[..., Any] | None = None
    broker_account: Callable[..., Any] | None = None
    broker_positions: Callable[..., Any] | None = None
    broker_orders: Callable[..., Any] | None = None
    broker_order_action: Callable[..., Any] | None = None
    paper_import_broker: Callable[..., Any] | None = None
    currency_quote: Callable[..., Any] | None = None
    currency_option_chain: Callable[..., Any] | None = None
    market_breadth: Callable[..., Any] | None = None
    equity_quote: Callable[..., Any] | None = None
    equity_financials: Callable[..., Any] | None = None
    equity_profile: Callable[..., Any] | None = None
    short_horizon_calibration: Callable[..., Any] | None = None
    chain_replay: Callable[..., Any] | None = None
    broker_external_sync: Callable[..., Any] | None = None
    historical_experience: Callable[..., Any] | None = None

class HttpRouteHandlers:
    """Adapt HTTP requests to injected server services."""

    def __init__(
        self,
        *,
        history_api,
        backtest_response,
        default_symbol: Callable[[], str],
        run_backtest,
        health_response,
        health_snapshot,
        record_health_transition,
        metrics_response,
        metrics,
        symbols,
        commodity_prices=None,
        currency_rates=None,
        market_breadth=None,
        equity_quote=None,
        live_trading_enabled: bool = False,
        kill_switch_active: Callable[[], bool] | None = None,
        account_guard: Callable[[], Any] | None = None,
    ):
        self._history_api = history_api
        self._backtest_response = backtest_response
        self._default_symbol = default_symbol
        self._run_backtest = run_backtest
        self._health_response = health_response
        self._health_snapshot = health_snapshot
        self._record_health_transition = record_health_transition
        self._metrics_response = metrics_response
        self._metrics = metrics
        self._symbols = symbols
        self._commodity_prices = commodity_prices
        self._currency_rates = currency_rates
        self._market_breadth = market_breadth
        self._equity_quote = equity_quote
        self._live_trading_enabled = bool(live_trading_enabled)
        self._kill_switch_active = kill_switch_active or (lambda: False)
        self._account_guard = account_guard or (lambda: None)

    async def currency_quote(self, request):
        from aiohttp import web
        if self._currency_rates is None:
            return web.json_response({"error": "Currency rates are not configured."}, status=501)
        return await self._currency_rates.quote(request)

    async def currency_option_chain(self, request):
        from aiohttp import web
        if self._currency_rates is None:
            return web.json_response({"error": "Currency rates are not configured."}, status=501)
        return await self._currency_rates.option_chain(request)

    async def market_breadth(self, request):
        from aiohttp import web
        if self._market_breadth is None:
            return web.json_response({"error": "Market breadth is not configured."}, status=501)
        return await self._market_breadth.breadth(request)

    async def equity_quote(self, request):
        from aiohttp import web
        if self._equity_quote is None:
            return web.json_response({"error": "Equity quote API is not configured."}, status=501)
        return await self._equity_quote.quote(request)

    async def equity_financials(self, request):
        from aiohttp import web
        if self._equity_quote is None:
            return web.json_response({"error": "Equity financials API is not configured."}, status=501)
        return await self._equity_quote.financials(request)

    async def equity_profile(self, request):
        from aiohttp import web
        if self._equity_quote is None:
            return web.json_response({"error": "Equity profile API is not configured."}, status=501)
        return await self._equity_quote.profile(request)


    async def spot_history(self, request):
        return await self._history_api.spot_history(request)

    async def history(self, request):
        return await self._history_api.history(request)

    async def lot_sizes(self, request):
        return await self._history_api.lot_sizes(request)

    async def symbols(self, request):
        from aiohttp import web

        universe = self._symbols() or {}
        values = {
            str(symbol).strip().upper()
            for group in ("indices", "stocks")
            for symbol in (universe.get(group) or [])
            if str(symbol).strip()
        }
        query = getattr(request, "query", None) or {}
        scope = str(query.get("scope") or "").strip().lower()
        if scope == "equity":
            if not hasattr(self, "_equity_symbols_cache"):
                self._equity_symbols_cache = None
            if self._equity_symbols_cache is None:
                from pathlib import Path
                import re

                extra: set[str] = set()
                try:
                    from brokers.smartapi.client import _load_scrip_master, _scrip_indexes, _scrip_master_cache

                    if not _scrip_indexes.get("equity_bse"):
                        _load_scrip_master()
                    extra.update(_scrip_indexes.get("equity", {}).keys())
                    extra.update(_scrip_indexes.get("equity_bse", {}).keys())
                    master_rows = getattr(_scrip_master_cache, "value", None) or []
                    for row in master_rows:
                        if str(row.get("instrumenttype") or "").upper() == "AMXIDX":
                            idx_name = str(row.get("name") or "").strip().upper()
                            if idx_name:
                                extra.add(idx_name)
                except Exception:
                    pass
                root = Path(__file__).resolve().parents[2]
                for fname, eq_only in (("NSE_symbols.txt", True), ("BSE_symbols.txt", False)):
                    fpath = root / fname
                    if not fpath.exists():
                        continue
                    try:
                        with fpath.open(encoding="utf-8", errors="ignore") as fh:
                            next(fh, None)
                            for line in fh:
                                parts = line.strip().split(",")
                                if len(parts) < 6:
                                    continue
                                tok, sym, inst = parts[1].strip(), parts[3].strip().upper(), parts[5].strip().upper()
                                if not sym:
                                    continue
                                if eq_only:
                                    if inst == "EQ":
                                        extra.add(sym)
                                elif re.fullmatch(r"5\d{5}", tok) and inst in {"A", "B", "T", "X", "XT", "Z", "P", "M", "MT"}:
                                    extra.add(sym)
                    except OSError:
                        pass
                self._equity_symbols_cache = set(values | extra)
            merged = set(self._equity_symbols_cache)
            # Merge cached breadth indices without triggering blocking network I/O.
            breadth_cache = getattr(self._market_breadth, "_cache", None) if self._market_breadth is not None else None
            breadth_snap = breadth_cache[1] if isinstance(breadth_cache, tuple) and len(breadth_cache) == 2 else None
            if isinstance(breadth_snap, dict):
                for group in ("benchmarks", "derivativeIndices", "sectors", "allIndices"):
                    for item in (breadth_snap.get(group) or []):
                        idx_name = str(item.get("index") or "").strip().upper()
                        if idx_name:
                            merged.add(idx_name)
            return web.json_response(sorted(merged))
        return web.json_response(sorted(values))

    async def commodity_quote(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity prices are not configured."}, status=501
            )
        return await self._commodity_prices.quote(request)

    async def commodity_futures_expiries(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity prices are not configured."}, status=501
            )
        return await self._commodity_prices.futures_expiries(request)

    async def commodity_option_chain(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity option chains are not configured."}, status=501
            )
        return await self._commodity_prices.option_chain(request)

    async def commodity_news(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity news is not configured."}, status=501
            )
        return await self._commodity_prices.news(request)

    async def commodity_inventory(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity inventory reports are not configured."}, status=501
            )
        return await self._commodity_prices.inventory(request)

    async def commodity_benchmarks(self, request):
        from aiohttp import web

        if self._commodity_prices is None:
            return web.json_response(
                {"error": "Commodity benchmarks are not configured."}, status=501
            )
        return await self._commodity_prices.benchmarks(request)

    async def commodity_symbols(self, request):
        from aiohttp import web
        if self._commodity_prices is None:
            return web.json_response({"error": "Commodity symbols are not configured."}, status=501)
        return await self._commodity_prices.symbols(request)

    _READONLY_ACCOUNT_ADAPTERS = {
        "KOTAK": "brokers.kotak.account",
    }

    def _resolve_account_broker(self, request):
        """Resolve an optional ?broker=KEY for read-only multi-broker account browsing.

        Returns (broker_key, adapter_module, is_primary) or an aiohttp 400 Response.
        Order execution, cancel/modify, and reconciliation remain pinned to the
        primary EXECUTION_BROKER.
        """
        from importlib import import_module

        from aiohttp import web

        from brokers.connection import EXECUTION_ADAPTERS, get_execution_adapter
        from brokers.provider_registry import normalize_provider
        from infrastructure.config import settings
        from server import broker_services

        primary_key = normalize_provider(settings.execution_broker)
        query = getattr(request, "query", None) or {}
        requested = normalize_provider(query.get("broker") or "")
        if not requested or requested == primary_key:
            return primary_key, broker_services, True
        supported = set(EXECUTION_ADAPTERS) | set(self._READONLY_ACCOUNT_ADAPTERS)
        if requested not in supported:
            valid = ", ".join(sorted(supported))
            return web.json_response(
                {"error": f"Account view unavailable for {requested!r}. Supported: {valid}"},
                status=400,
            )
        if not getattr(broker_services, "BROKER_SERVICES_ENABLED", False):
            return web.json_response(
                {"error": "Broker services are disabled by configuration"},
                status=503,
            )
        if requested in self._READONLY_ACCOUNT_ADAPTERS:
            return requested, import_module(self._READONLY_ACCOUNT_ADAPTERS[requested]), False
        return requested, get_execution_adapter(requested), False

    async def broker_holdings(self, request):
        """Read-only demat holdings for the selected (default: execution) broker."""
        import asyncio

        from aiohttp import web

        from brokers.holdings import get_holdings

        resolved = self._resolve_account_broker(request)
        if isinstance(resolved, web.Response):
            return resolved
        key, _adapter, is_primary = resolved
        try:
            payload = await asyncio.to_thread(get_holdings, key)
        except Exception as exc:
            return web.json_response(
                {"error": f"Holdings unavailable ({key})"}, status=502
            )
        payload["is_primary"] = is_primary
        return web.json_response(payload)

    async def broker_trades(self, request):
        """Return executed fills for the selected (default: execution) broker."""
        import asyncio

        from aiohttp import web

        resolved = self._resolve_account_broker(request)
        if isinstance(resolved, web.Response):
            return resolved
        key, adapter, is_primary = resolved
        get_trade_book = getattr(adapter, "get_trade_book", None)
        if get_trade_book is None:
            return web.json_response({
                "broker": key,
                "is_primary": is_primary,
                "trades": [],
                "count": 0,
                "estimated_charges_total": 0.0,
                "error": f"{key} does not expose a trade book endpoint.",
            })

        try:
            rows = await asyncio.to_thread(get_trade_book)
        except Exception as exc:
            return web.json_response(
                {"error": f"Broker trade book unavailable ({key})"}, status=502
            )

        def _num(value):
            try:
                return float(value)
            except (TypeError, ValueError):
                return None

        trades = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            trades.append({
                "time": (
                    row.get("exchtime") or row.get("filltime")
                    or row.get("updatetime") or row.get("ordertime") or ""
                ),
                "symbol": row.get("tradingsymbol") or row.get("symbol") or "",
                "exchange": row.get("exchange") or "",
                "product": row.get("producttype") or "",
                "side": row.get("transactiontype") or "",
                # Execution trade books expose fill-level qty/price/time while
                # the order book exposes order-level totals.
                "qty": _num(row.get("fillsize") or row.get("quantity")
                            or row.get("qty") or row.get("filledshares")),
                "price": _num(row.get("fillprice") or row.get("averageprice")
                              or row.get("price") or row.get("fillprice")),
                "order_id": row.get("orderid") or row.get("exchangeorderid") or "",
            })
        from execution.charges import NSE_OPTIONS_CHARGE_RATES, annotate_trade_book_charges

        estimated_charges_total = annotate_trade_book_charges(trades)
        return web.json_response({
            "broker": key,
            "is_primary": is_primary,
            "trades": trades,
            "count": len(trades),
            "charge_rates": dict(NSE_OPTIONS_CHARGE_RATES),
            "estimated_charges_total": estimated_charges_total,
        })

    @staticmethod
    def _broker_num(value):
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    async def _broker_book(self, fetch, label):
        import asyncio

        from aiohttp import web

        from server import broker_services

        try:
            rows = await asyncio.to_thread(fetch)
        except Exception as exc:
            return web.json_response(
                {"error": f"{label} unavailable: {exc}"}, status=502
            )
        return rows or []

    @staticmethod
    def _parse_broker_contract(row: dict, num_fn):
        import re
        from brokers.expiry_format import to_dash_expiry

        full_sym = str(row.get("tradingsymbol") or row.get("symbol") or "")
        itype = str(row.get("instrumenttype") or "").upper()
        otype = str(row.get("optiontype") or "").upper()
        raw_exp = str(row.get("expirydate") or "").strip()
        if raw_exp:
            try:
                expiry = to_dash_expiry(raw_exp)
            except ValueError:
                expiry = raw_exp
        else:
            expiry = ""
        if itype.startswith("OPT") or otype in ("CE", "PE"):
            inst = otype if otype in ("CE", "PE") else "CE"
            m = re.match(r"^([A-Za-z]+)", full_sym)
            symbol = (m.group(1) if m else full_sym).upper()
            strike = num_fn(row.get("strikeprice"))
        elif itype.startswith("FUT"):
            inst, strike = "FUT", None
            m = re.match(r"^([A-Za-z]+)", full_sym)
            symbol = (m.group(1) if m else full_sym).upper()
        else:
            inst, expiry, strike, symbol = "EQ", "", None, full_sym
        return symbol, inst, expiry, strike

    @classmethod
    def _seed_paper_price_book(cls, rows, num_fn) -> None:
        from execution.paper_trading import _instrument_key
        from server import runtime_state

        last_known = getattr(runtime_state, "LAST_KNOWN_LEG_PRICES", None)
        if not isinstance(last_known, dict):
            return
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            ltp = num_fn(row.get("ltp") or row.get("lastprice") or row.get("last_price"))
            if ltp is None or ltp <= 0:
                continue
            symbol, inst, expiry, strike = cls._parse_broker_contract(row, num_fn)
            if inst in ("CE", "PE") and (not expiry or strike is None):
                continue
            if inst == "FUT" and not expiry:
                continue
            key = _instrument_key(symbol, expiry, strike, inst)
            last_known.pop(key, None)
            last_known[key] = ltp

    async def broker_positions(self, request):
        """Live open positions for the selected (default: execution) broker."""
        from aiohttp import web

        resolved = self._resolve_account_broker(request)
        if isinstance(resolved, web.Response):
            return resolved
        key, adapter, is_primary = resolved

        rows = await self._broker_book(adapter.get_positions, f"Positions ({key})")
        if isinstance(rows, web.Response):
            return rows
        get_orders = getattr(adapter, "get_order_book", None)
        orders = await self._broker_book(get_orders, f"Protective orders ({key})") if callable(get_orders) else None
        order_book_available = isinstance(orders, list)
        if is_primary:
            self._seed_paper_price_book(rows, self._broker_num)
        # Realised P&L lives on the squared-off rows we filter out below —
        # sum it across the whole book first so the UI can show it.
        realised_total = 0.0
        for row in rows:
            if isinstance(row, dict):
                realised_total += self._broker_num(row.get("realised")) or 0.0
        positions = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            # Angel's position book keeps squared-off rows (netqty == 0,
            # buyqty == sellqty) alongside genuinely open ones — include
            # both; `closed` tells the UI which is which.
            qty = self._broker_num(
                row.get("netqty") or row.get("netQty") or row.get("quantity")
                or row.get("qty") or row.get("filledshares")
            )
            closed = not qty
            # Angel splits avg price into buyavgprice/sellavgprice; the
            # side matching the net position is the relevant one (for
            # closed rows either works — both legs traded at ~same avg).
            avg_side = row.get("buyavgprice") if (qty or 0) >= 0 else row.get("sellavgprice")
            avg_candidates = [avg_side, row.get("sellavgprice"), row.get("buyavgprice"),
                              row.get("avgnetprice"), row.get("netprice"), row.get("avgprc"),
                              row.get("averageprice"), row.get("avg_price")]
            avg = next((n for n in (self._broker_num(v) for v in avg_candidates) if n), None)
            ltp = self._broker_num(row.get("ltp") or row.get("lastprice") or row.get("last_price"))
            # `unrealised` is the mark-to-market P&L; `pnl` mixes in the
            # already-booked `realised` figure, so don't use it for the
            # open-position column.
            pnl = self._broker_num(row.get("unrealised"))
            if pnl is None and qty is not None and avg is not None and ltp is not None:
                pnl = round((ltp - avg) * qty, 2)
            positions.append({
                "symbol": row.get("tradingsymbol") or row.get("symbol") or "",
                "exchange": row.get("exchange") or "",
                "product": row.get("producttype") or "",
                "qty": qty or 0,
                "avg_price": avg,
                "avg_buy_price": self._broker_num(row.get("buyavgprice")),
                "avg_sell_price": self._broker_num(row.get("sellavgprice")),
                "ltp": ltp,
                "pnl": pnl,
                "realised": self._broker_num(row.get("realised")),
                "closed": closed,
                "instrument_type": row.get("instrumenttype") or "",
                "underlying": row.get("name") or row.get("underlying") or "",
                "strike": self._broker_num(row.get("strikeprice")),
                "option_type": row.get("optiontype") or "",
                "expiry": row.get("expirydate") or "",
                "lot_size": self._broker_num(row.get("lotsize") or row.get("marketlot")),
            })
        from risk.exit_coverage import protective_exit_coverage

        for position in positions:
            if position["closed"]:
                position["exit_coverage"] = {
                    "status": "closed", "protected_qty": 0, "unprotected_qty": 0,
                }
            else:
                position["exit_coverage"] = protective_exit_coverage(
                    position,
                    orders if order_book_available else None,
                    order_book_available=order_book_available,
                )
        return web.json_response({
            "broker": key,
            "is_primary": is_primary,
            "positions": positions,
            "count": len(positions),
            "realised_total": round(realised_total, 2),
            "exit_coverage_available": order_book_available,
        })

    async def broker_account(self, request):
        """Broker identity + live account funds/margin for the selected broker."""
        import asyncio

        from aiohttp import web

        from brokers.connection import EXECUTION_ADAPTERS
        from brokers.market_data_registry import provider_has_credentials
        from brokers.provider_registry import PROVIDERS, normalize_provider
        from execution.charges import NSE_OPTIONS_CHARGE_RATES
        from infrastructure.config import settings
        from server import broker_services

        resolved = self._resolve_account_broker(request)
        if isinstance(resolved, web.Response):
            return resolved
        key, adapter, is_primary = resolved

        primary_key = normalize_provider(settings.execution_broker)
        spec = PROVIDERS.get(key)
        available_brokers = []
        for bkey in list(EXECUTION_ADAPTERS) + [k for k in self._READONLY_ACCOUNT_ADAPTERS if k not in EXECUTION_ADAPTERS]:
            bspec = PROVIDERS.get(bkey)
            try:
                configured = bool(provider_has_credentials(bkey))
            except Exception:
                configured = False
            available_brokers.append({
                "id": bkey,
                "label": bspec.label if bspec else bkey,
                "primary": bkey == primary_key,
                "configured": configured,
                "readonly": bkey in self._READONLY_ACCOUNT_ADAPTERS,
            })

        payload = {
            "broker": key,
            "broker_label": spec.label if spec else key,
            "is_primary": is_primary,
            "primary_broker": primary_key,
            "available_brokers": available_brokers,
            "enabled": bool(getattr(broker_services, "BROKER_SERVICES_ENABLED", False)),
            "charge_rates": dict(NSE_OPTIONS_CHARGE_RATES),
        }
        if key == "SMARTAPI":
            try:
                from brokers.smartapi import client as smartapi_client

                payload["client_code"] = getattr(smartapi_client, "CLIENT_CODE", "") or ""
            except Exception:
                pass
        try:
            from brokers.account_profile import get_account_profile

            profile = await asyncio.to_thread(get_account_profile, key)
            if profile:
                payload["profile"] = profile
                if not payload.get("client_code") and profile.get("client_id"):
                    payload["client_code"] = profile["client_id"]
        except Exception:
            pass
        try:
            funds = await asyncio.to_thread(adapter.get_funds)
            payload["funds"] = funds
        except Exception as exc:
            payload["funds_error"] = "Broker funds are temporarily unavailable"
        return web.json_response(payload)

    async def broker_orders(self, request):
        """Live order book for the selected (default: execution) broker."""
        from aiohttp import web

        from server import broker_services

        resolved = self._resolve_account_broker(request)
        if isinstance(resolved, web.Response):
            return resolved
        key, adapter, is_primary = resolved

        rows = await self._broker_book(adapter.get_order_book, f"Order book ({key})")
        if isinstance(rows, web.Response):
            return rows
        orders = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            order_id = str(row.get("orderid") or row.get("order_id") or "").strip()
            status = str(row.get("orderstatus") or row.get("status") or "").strip()
            # AngelOne orderBook can emit unsubmitted app placeholders (e.g.
            # Spark Android OCO_LIMIT side-effect rows) with blank orderid
            # and blank status; exclude them so they do not pollute Pending.
            if not order_id and not status:
                continue
            orders.append({
                "order_id": order_id,
                "variety": row.get("variety") or "NORMAL",
                "symbol": row.get("tradingsymbol") or row.get("symbol") or "",
                "exchange": row.get("exchange") or "",
                "product": row.get("producttype") or "",
                "side": row.get("transactiontype") or "",
                "qty": self._broker_num(row.get("quantity") or row.get("qty")),
                "limit_price": self._broker_num(row.get("price") or row.get("limitprice")),
                "price": self._broker_num(
                    row.get("averageprice") or row.get("price") or row.get("limitprice")
                ),
                "order_type": row.get("ordertype") or "",
                "status": status,
                "reason": str(
                    row.get("text")
                    or row.get("rejectionreason")
                    or row.get("message")
                    or ""
                ).strip(),
                "time": (
                    row.get("updatetime") or row.get("exchtime")
                    or row.get("ordertime") or ""
                ),
            })
        actionable = is_primary and bool(getattr(broker_services, "BROKER_ORDER_MANAGEMENT_ENABLED", False))
        return web.json_response({
            "broker": key,
            "is_primary": is_primary,
            "orders": orders,
            "count": len(orders),
            "can_manage": actionable,
        })

    async def broker_order_action(self, request):
        """Cancel or modify a currently open broker order."""
        import asyncio
        from aiohttp import web
        from server import broker_services

        if not self._live_trading_enabled:
            return web.json_response({"error": "Live trading is disabled on this server"}, status=403)
        if self._kill_switch_active():
            return web.json_response({"error": "Live trading kill switch is active"}, status=403)

        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)
        if not isinstance(data, dict):
            return web.json_response({"error": "JSON body must be an object"}, status=400)
        action = str(data.get("action") or "").strip().lower()
        order_id = str(data.get("order_id") or "").strip()
        if action not in {"cancel", "modify"} or not order_id:
            return web.json_response({"error": "Action and order_id are required"}, status=400)
        try:
            orders = await asyncio.to_thread(broker_services.get_order_book)
            order = next(
                (row for row in orders if isinstance(row, dict) and str(row.get("orderid") or row.get("order_id") or "") == order_id),
                None,
            )
            if not order:
                return web.json_response({"error": "Order was not found in the current broker order book"}, status=404)
            status = str(order.get("orderstatus") or order.get("status") or "").strip().upper().replace(" ", "_")
            if status not in {"OPEN", "PENDING", "TRIGGER_PENDING", "MODIFIED"}:
                return web.json_response({"error": f"Order is no longer open (status: {status or 'unknown'})"}, status=409)
            if action == "cancel":
                await asyncio.to_thread(broker_services.cancel_order, order_id, str(order.get("variety") or "NORMAL"))
            else:
                if str(order.get("ordertype") or "").strip().upper() != "LIMIT":
                    return web.json_response({"error": "Only open LIMIT orders can be modified"}, status=400)
                quantity = data.get("quantity")
                price = data.get("price")
                if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
                    return web.json_response({"error": "Quantity must be a positive whole number"}, status=400)
                if isinstance(price, bool) or not isinstance(price, (int, float)) or price <= 0:
                    return web.json_response({"error": "Limit price must be positive"}, status=400)
                await asyncio.to_thread(broker_services.modify_order, order_id, quantity=quantity, price=float(price))
            return web.json_response({"ok": True, "action": action, "order_id": order_id})
        except Exception as exc:
            return web.json_response({"error": "Broker order action failed"}, status=502)

    async def paper_import_broker(self, request):
        """Import the broker's executed trade book into the paper-trading
        engine as FILLED orders. Optional {"reset": true} wipes the paper
        book first. Idempotent per fill — safe to re-run."""
        import asyncio
        import time as _time
        from datetime import datetime

        from aiohttp import web

        from server import broker_services, runtime_state

        engine = getattr(runtime_state, "PAPER_ENGINE", None)
        if engine is None:
            return web.json_response(
                {"error": "Paper trading engine unavailable"}, status=503
            )
        try:
            body = await request.json() if request.can_read_body else {}
        except Exception:
            body = {}
        body = body if isinstance(body, dict) else {}
        did_reset = bool(body.get("reset"))
        if did_reset:
            engine.reset()

        try:
            rows = await asyncio.to_thread(broker_services.get_trade_book)
        except Exception as exc:
            return web.json_response(
                {"error": f"Broker trade book unavailable: {exc}"}, status=502
            )

        def _num(v):
            try:
                return float(v)
            except (TypeError, ValueError):
                return None

        today = datetime.now()
        skipped = []

        def _fill_ts(ft):
            try:
                return datetime.combine(
                    today.date(), datetime.strptime(str(ft), "%H:%M:%S").time()
                ).timestamp()
            except Exception:
                return _time.time()

        # tradeBook rows are per-FILL — a single broker order can produce
        # many fills at different prices. The paper book (and the broker's
        # own contract note) is ORDER-wise, so group fills by orderid:
        # summed quantity, volume-weighted average price, earliest fill
        # time. This also keeps the flat per-order brokerage correct —
        # charged once per order, not once per fill.
        groups = {}
        order_seq = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            try:
                side = str(row.get("transactiontype") or "").upper()
                price = _num(row.get("fillprice"))
                size = _num(row.get("fillsize"))
                lot = _num(row.get("marketlot")) or 1.0
                value = _num(row.get("tradevalue"))
                if value is None and price and size:
                    value = price * size
                if side not in ("BUY", "SELL") or not price or not size:
                    skipped.append("missing side/price/qty")
                    continue

                symbol, inst, expiry, strike = self._parse_broker_contract(row, _num)

                full_sym = str(row.get("tradingsymbol") or "")
                okey = str(row.get("orderid") or "") or (
                    f"{full_sym}|{side}|{size}|{price}|{row.get('filltime')}"
                )
                g = groups.get(okey)
                if g is None:
                    g = groups[okey] = {
                        "symbol": symbol, "side": side, "inst": inst,
                        "expiry": expiry, "strike": strike, "lot": lot,
                        "size": 0.0, "value": 0.0, "ts": None, "fills": 0,
                    }
                    order_seq.append(okey)
                g["size"] += size
                g["fills"] += 1
                g["value"] += value if value is not None else (price * size)
                ft = str(row.get("filltime") or "")
                ts = _fill_ts(ft)
                if g["ts"] is None or ts < g["ts"]:
                    g["ts"] = ts
            except Exception as exc:
                skipped.append(str(exc)[:100])

        imported = 0
        fills_total = 0
        for okey in sorted(
            order_seq,
            key=lambda k: (groups[k]["ts"] if groups[k]["ts"] is not None else float("inf"), k),
        ):
            g = groups[okey]
            qty_lots = int(round(g["size"] / g["lot"])) if g["lot"] else 0
            if qty_lots <= 0:
                skipped.append("qty not lot-aligned")
                continue
            vwap = g["value"] / g["size"] if g["size"] else 0.0
            try:
                engine.import_fill(
                    fill_key=okey,
                    symbol=g["symbol"], side=g["side"], qty_lots=qty_lots,
                    fill_price=vwap, instrument_type=g["inst"],
                    expiry=g["expiry"], strike=g["strike"],
                    fill_timestamp=g["ts"],
                    lot_size=int(g["lot"]) if g["lot"] else None,
                )
                imported += 1
                fills_total += g["fills"]
            except Exception as exc:
                skipped.append(str(exc)[:100])

        try:
            pos_rows = await asyncio.to_thread(broker_services.get_positions)
            self._seed_paper_price_book(pos_rows, _num)
        except Exception:
            pass

        return web.json_response({
            "imported": imported,
            "orders": imported,
            "fills": fills_total,
            "skipped": len(skipped),
            "skipped_reasons": skipped[:10],
            "reset": did_reset,
        })

    async def backtest(self, request):
        return await self._backtest_response(
            request,
            default_symbol=self._default_symbol(),
            run_backtest=self._run_backtest,
        )

    async def health(self, request):
        return await self._health_response(
            request,
            snapshot=self._health_snapshot,
            record_transition=self._record_health_transition,
        )

    async def metrics(self, request):
        return await self._metrics_response(request, metrics=self._metrics)

    async def short_horizon_calibration(self, request):
        """Read-only hit-rate stats for recorded short-horizon predictions."""
        import asyncio

        from aiohttp import web

        from backtest.short_horizon_recorder import calibration_stats

        symbol = str(request.query.get("symbol") or "").strip().upper() or None
        try:
            stats = await asyncio.to_thread(calibration_stats, symbol)
        except Exception as exc:
            return web.json_response(
                {"error": f"Calibration stats unavailable: {exc}"}, status=502
            )
        return web.json_response(stats)

    async def chain_replay(self, request):
        from server.backtest_api import handle_chain_replay

        return await handle_chain_replay(
            request,
            default_symbol=self._default_symbol(),
        )

    async def historical_experience(self, request):
        """Read-only empirical analogue outcomes for the current setup."""
        import asyncio

        from aiohttp import web

        from backtest.historical_experience import query_historical_experience

        q = request.query
        symbol = str(q.get("symbol") or self._default_symbol() or "").strip().upper()
        action_type = str(q.get("action_type") or "WAIT").strip().upper()
        bias = str(q.get("bias") or "NEUTRAL").strip().upper()
        regime = str(q.get("regime") or "Indeterminate").strip()
        traps = str(q.get("traps") or "").strip()
        pa_state = str(q.get("pa_state") or "").strip()

        def _opt_int(val):
            if val is None or str(val).strip() == "":
                return None
            try:
                return int(float(val))
            except (TypeError, ValueError):
                return None

        dte = _opt_int(q.get("dte"))
        confidence = _opt_int(q.get("confidence"))
        try:
            payload = await asyncio.to_thread(
                query_historical_experience,
                symbol,
                action_type=action_type,
                bias=bias,
                regime=regime,
                dte=dte,
                confidence=confidence,
                traps=traps,
                pa_state=pa_state,
            )
        except Exception as exc:
            return web.json_response(
                {"error": f"Historical experience unavailable: {exc}"}, status=502
            )
        return web.json_response(payload)

    async def broker_external_sync(self, request):
        """Read or update external/split-broker P&L & open lots (e.g. Groww)."""
        import math
        from aiohttp import web

        guard = self._account_guard()
        if guard is None:
            return web.json_response({"error": "Account risk guard unavailable"}, status=503)

        if request.method == "GET":
            return web.json_response(guard.get_status())

        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON body"}, status=400)
        if not isinstance(data, dict):
            return web.json_response({"error": "JSON object required"}, status=400)

        broker = str(data.get("broker") or "").strip().upper()
        if not broker:
            return web.json_response({"error": "broker is required (e.g. GROWW)"}, status=400)

        raw_pnl = data.get("pnl")
        raw_lots = data.get("open_lots", 0)
        try:
            pnl = float(raw_pnl)
        except (TypeError, ValueError):
            return web.json_response({"error": "pnl must be a finite number"}, status=400)
        if not math.isfinite(pnl):
            return web.json_response({"error": "pnl must be a finite number"}, status=400)
        if isinstance(raw_lots, bool):
            return web.json_response({"error": "open_lots must be a non-negative integer"}, status=400)
        try:
            lots_f = float(raw_lots)
            if not math.isfinite(lots_f) or not lots_f.is_integer() or int(lots_f) < 0:
                raise ValueError("invalid open_lots")
            open_lots = int(lots_f)
        except (TypeError, ValueError):
            return web.json_response({"error": "open_lots must be a non-negative integer"}, status=400)

        status = guard.update_external_broker(broker, pnl=pnl, open_lots=open_lots)
        return web.json_response({"ok": True, "broker": broker, "status": status})
