"""Unit tests for MCX commodity paper/limit order execution and price-book updates."""

from __future__ import annotations

import asyncio

from execution.paper_trading import PaperTradingEngine, _instrument_key
from market.instruments.lot_sizes import _lot_size_cache
from server.order_gateway import LiveOrderGateway
from server.order_submission import OrderSubmissionService
from server.paper_portfolio import PaperPortfolioService, PaperPriceBook
from risk.account_guard import LiveAccountRiskGuard
from risk.live_order_store import LiveOrderStore
from risk.position_reconciler import PositionReconciler


def _build_service(tmp_path):
    engine = PaperTradingEngine(db_path=str(tmp_path / "paper.db"))
    last_known = {}
    price_book = PaperPriceBook(last_known, _instrument_key)
    broadcasts = []

    async def broadcast(msg):
        broadcasts.append(msg)

    portfolio = PaperPortfolioService(
        engine=engine,
        price_book=price_book,
        instrument_key=_instrument_key,
        broadcast=broadcast,
        last_payload=lambda: None,
    )
    gateway = LiveOrderGateway(
        enabled=False,
        kill_switch_file=str(tmp_path / "KILL"),
        max_lots_per_order=5,
        max_orders_per_minute=5,
        lot_sizes={"CRUDEOIL": 100},
        account_guard=LiveAccountRiskGuard(str(tmp_path / "KILL")),
        position_reconciler=PositionReconciler(str(tmp_path / "KILL")),
        resolve_token=lambda *_args: None,
        place_order=lambda *_args, **_kwargs: "UNUSED",
        get_positions=lambda: [],
        get_order_book=lambda: [],
        order_store=LiveOrderStore(),
    )
    service = OrderSubmissionService(
        live_orders=gateway,
        paper_engine=engine,
        price_book=price_book,
        portfolio_broadcast=portfolio.broadcast_after_action,
        reconciliation_alert=lambda *_args: asyncio.sleep(0),
        last_payload=lambda: None,
        instrument_key=_instrument_key,
    )
    return engine, portfolio, service, broadcasts


def test_commodity_option_market_order_resolves_row_type_ltp(tmp_path, monkeypatch):
    _lot_size_cache["CRUDEOIL"] = 100
    _engine, _portfolio, service, _broadcasts = _build_service(tmp_path)

    class _Provider:
        def get_commodity_futures_quote(self, symbol, which="NEAR"):
            return {"Underlying": symbol, "Expiry": "20-Jul-2026", "LTP": 6012.0}

        def get_commodity_option_chain(self, symbol, expiry, strikes_around_atm=10):
            return {
                "symbol": symbol,
                "expiry": expiry,
                "rows": [
                    {"strike": 6000, "type": "CE", "ltp": 62.5},
                    {"strike": 6000, "type": "PE", "ltp": 58.0},
                ],
            }

    import brokers.market_data_registry as registry

    monkeypatch.setattr(registry, "market_data", _Provider())
    monkeypatch.setattr(service, "_commodity_symbols", lambda: ["CRUDEOIL"])

    res = asyncio.run(
        service.handle(
            {
                "symbol": "CRUDEOIL",
                "instrument_type": "CE",
                "expiry": "20JUL2026",
                "strike": 6000,
                "side": "BUY",
                "order_type": "MARKET",
                "qty_lots": 1,
                "client_order_id": "mcxopt00000001",
            }
        )
    )
    assert res["status"] == "FILLED"


def test_commodity_futures_next_slot_order_uses_matching_expiry_ltp(tmp_path, monkeypatch):
    _lot_size_cache["CRUDEOIL"] = 100
    engine, _portfolio, service, _broadcasts = _build_service(tmp_path)

    class _Provider:
        def get_commodity_futures_quote(self, symbol, which="NEAR"):
            quotes = {
                "NEAR": {"Underlying": symbol, "Expiry": "20-Jul-2026", "LTP": 6000.0},
                "NEXT": {"Underlying": symbol, "Expiry": "19-Aug-2026", "LTP": 6125.0},
                "FAR": {"Underlying": symbol, "Expiry": "18-Sep-2026", "LTP": 6200.0},
            }
            return quotes[which]

    import brokers.market_data_registry as registry

    monkeypatch.setattr(registry, "market_data", _Provider())
    monkeypatch.setattr(service, "_commodity_symbols", lambda: ["CRUDEOIL"])

    res = asyncio.run(
        service.handle(
            {
                "symbol": "CRUDEOIL",
                "instrument_type": "FUT",
                "expiry": "19-Aug-2026",
                "strike": None,
                "side": "BUY",
                "order_type": "MARKET",
                "qty_lots": 1,
                "client_order_id": "mcxfut00000001",
            }
        )
    )
    assert res["status"] == "FILLED"
    orders = engine.get_orders()
    assert orders[0]["fill_price"] == 6125.0


def test_commodity_external_prices_fill_pending_limit_order(tmp_path, monkeypatch):
    _lot_size_cache["CRUDEOIL"] = 100
    engine, portfolio, service, broadcasts = _build_service(tmp_path)

    class _Provider:
        def get_commodity_futures_quote(self, symbol, which="NEAR"):
            return {"Underlying": symbol, "Expiry": "20-Jul-2026", "LTP": 6050.0}

    import brokers.market_data_registry as registry

    monkeypatch.setattr(registry, "market_data", _Provider())
    monkeypatch.setattr(service, "_commodity_symbols", lambda: ["CRUDEOIL"])

    res = asyncio.run(
        service.handle(
            {
                "symbol": "CRUDEOIL",
                "instrument_type": "FUT",
                "expiry": "20JUL2026",
                "strike": None,
                "side": "BUY",
                "order_type": "LIMIT",
                "limit_price": 6000.0,
                "qty_lots": 1,
                "client_order_id": "mcxlim00000001",
            }
        )
    )
    assert res["status"] == "PENDING"
    broadcasts.clear()

    key = _instrument_key("CRUDEOIL", "20-Jul-2026", None, "FUT")
    asyncio.run(portfolio.broadcast_from_external_prices({key: 5995.0}, symbols={"CRUDEOIL"}))

    orders = engine.get_orders()
    assert orders[0]["status"] == "FILLED"
    assert orders[0]["fill_price"] == 5995.0
    assert any(msg["type"] == "portfolio" for msg in broadcasts)
