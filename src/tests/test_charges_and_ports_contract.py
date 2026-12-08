"""Contracts for canonical backend charge logic, broker docs, and mobile socket cleanup."""

from pathlib import Path
from types import SimpleNamespace
import asyncio
import json
import re

from execution.charges import (
    NSE_OPTIONS_CHARGE_RATES,
    annotate_trade_book_charges,
    calculate_order_charges,
)
from server.routes import HttpRouteHandlers

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_calculate_order_charges_matches_buy_sell_and_zero_turnover():
    zero = calculate_order_charges(0.0, 1, 75, "BUY")
    assert zero["total"] == 0.0

    sell = calculate_order_charges(100.0, 1, 75, "SELL")
    # turnover = 7500 -> stt 11.25, exch 2.62725, sebi 0.0075, stamp 0, brok 20, gst 4.074255
    assert round(sell["stt"], 4) == 11.25
    assert sell["stampDuty"] == 0.0
    assert sell["brokerage"] == 20.0
    assert round(sell["total"], 2) == 37.96

    buy = calculate_order_charges(100.0, 1, 75, "BUY", include_brokerage=False)
    assert buy["stt"] == 0.0
    assert round(buy["stampDuty"], 4) == 0.225
    assert buy["brokerage"] == 0.0


def test_annotate_trade_book_charges_deduplicates_flat_brokerage_per_order():
    trades = [
        {"order_id": "ORD1", "product": "NRML", "side": "BUY", "qty": 75, "price": 100.0},
        {"order_id": "ORD1", "product": "NRML", "side": "BUY", "qty": 75, "price": 102.0},
        {"order_id": "ORD2", "product": "CNC", "side": "BUY", "qty": 1, "price": 500.0},
    ]
    total = annotate_trade_book_charges(trades)
    assert trades[0]["charges"]["brokerage"] == NSE_OPTIONS_CHARGE_RATES["brokeragePerOrder"]
    assert trades[1]["charges"]["brokerage"] == 0.0
    assert trades[2]["charges"] is None
    assert total == round(trades[0]["charges"]["total"] + trades[1]["charges"]["total"], 2)


def test_broker_trades_route_returns_charge_rates_and_estimated_totals(monkeypatch):
    from server import broker_services

    sample_rows = [
        {
            "orderid": "O-100",
            "tradingsymbol": "NIFTY08DEC2625800CE",
            "exchange": "NFO",
            "producttype": "NRML",
            "transactiontype": "SELL",
            "fillsize": 75,
            "fillprice": 120.0,
            "filltime": "10:15:00",
        },
        {
            "orderid": "O-100",
            "tradingsymbol": "NIFTY08DEC2625800CE",
            "exchange": "NFO",
            "producttype": "NRML",
            "transactiontype": "SELL",
            "fillsize": 75,
            "fillprice": 122.0,
            "filltime": "10:15:02",
        },
    ]
    monkeypatch.setattr(broker_services, "get_trade_book", lambda: sample_rows)
    handler = HttpRouteHandlers.__new__(HttpRouteHandlers)
    resp = asyncio.run(handler.broker_trades(SimpleNamespace()))
    body = json.loads(resp.text)
    assert resp.status == 200
    assert body["charge_rates"] == NSE_OPTIONS_CHARGE_RATES
    assert len(body["trades"]) == 2
    assert body["trades"][0]["charges"]["brokerage"] == 20.0
    assert body["trades"][1]["charges"]["brokerage"] == 0.0
    assert body["estimated_charges_total"] > 0.0


def test_broker_architecture_docs_reference_canonical_base_module():
    arch = (REPO_ROOT / "src" / "brokers" / "ARCHITECTURE.md").read_text(encoding="utf-8")
    assert "core/ports.py" not in arch
    assert "brokers/base.py" in arch
    assert (REPO_ROOT / "src" / "brokers" / "base.py").is_file()


def test_mobile_removes_legacy_untrusted_websocket_client():
    assert not (REPO_ROOT / "mobile" / "services" / "websocket.ts").exists()
    assert (REPO_ROOT / "mobile" / "src" / "services" / "mterminals-ws.ts").is_file()


def test_frontend_neutral_paths_avoid_hardcoded_angel_one_or_smartapi_ws():
    def strip_line_comments(text: str) -> str:
        return re.sub(r"//.*", "", text)

    portfolio_tracker = strip_line_comments(
        (REPO_ROOT / "frontend" / "Dashboard" / "portfolio-tracker.js").read_text(encoding="utf-8")
    )
    paper_shared = strip_line_comments(
        (REPO_ROOT / "frontend" / "Dashboard" / "paper-trading-shared.js").read_text(encoding="utf-8")
    )
    commodity_prices = strip_line_comments(
        (REPO_ROOT / "frontend" / "Dashboard" / "commodity-prices.js").read_text(encoding="utf-8")
    )

    assert "Angel One" not in portfolio_tracker
    assert "AngelOne" not in portfolio_tracker
    assert "AngelOne" not in paper_shared
    assert "ptSyncChargeRates" in paper_shared
    assert "quote.FutSource === 'SMARTAPI_WS'" not in commodity_prices
    assert "payload.provider || 'SMARTAPI'" not in commodity_prices
