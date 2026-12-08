import asyncio
import json
import re
from pathlib import Path

import pytest

from application.market_pipeline import utils as pipeline_utils
from execution.paper_trading import PaperTradingEngine
from market.instruments import lot_sizes
from server.market_history_api import MarketHistoryApi


def test_authoritative_lot_sizes_match_across_backend_and_endpoint():
    all_lots = lot_sizes.get_all_lot_sizes()
    for sym, expected in lot_sizes.STATIC_LOT_SIZES.items():
        assert all_lots[sym] >= 1
        if sym == "FINNIFTY":
            assert expected == 60
            assert pipeline_utils.lot_size("FINNIFTY") == all_lots["FINNIFTY"]

    api = MarketHistoryApi(state={}, get_candle_data=None, get_index_candles=None)
    resp = asyncio.run(api.lot_sizes(None))
    assert resp.status == 200
    payload = json.loads(resp.text)
    for sym in lot_sizes.STATIC_LOT_SIZES:
        assert sym in payload
        assert payload[sym] == all_lots[sym]


def test_unknown_lot_size_fails_closed_in_pipeline_and_paper_trading(monkeypatch):
    monkeypatch.setattr(lot_sizes, "_live_resolver", None)
    with pytest.raises(KeyError):
        pipeline_utils.lot_size("UNKNOWNSYMBOLXYZ")

    engine = PaperTradingEngine(db_path=":memory:")
    order = engine.place_order(
        "UNKNOWNSYMBOLXYZ",
        "BUY",
        qty_lots=1,
        instrument_type="CE",
        expiry="31-Dec-2099",
        strike=100,
        order_type="MARKET",
        current_ltp=10.0,
    )
    assert order.status == "REJECTED"
    assert "Unknown lot size" in order.reject_reason


def test_frontend_has_no_hardcoded_lot_size_fallback_conflict():
    shared_js = (
        Path(__file__).resolve().parents[2]
        / "frontend"
        / "Dashboard"
        / "paper-trading-shared.js"
    ).read_text(encoding="utf-8")
    assert "PT_LOT_SIZE_HARDCODED_FALLBACK" not in shared_js
    assert not re.search(r"FINNIFTY\s*:\s*65", shared_js)
