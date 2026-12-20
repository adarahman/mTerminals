import asyncio
import json
from types import SimpleNamespace

import pandas as pd

from server.market_breadth_api import (
    MarketBreadthApi,
    select_sector_drivers,
    short_sector_label,
)


def _sample_snapshot():
    return pd.DataFrame([
        {"key": "BROAD MARKET INDICES", "index": "NIFTY 500", "last": 24122.05, "percentChange": 0.38, "advances": 280, "declines": 218, "unchanged": 2},
        {"key": "INDICES ELIGIBLE IN DERIVATIVES", "index": "NIFTY 50", "last": 25728.55, "percentChange": 0.27, "advances": 32, "declines": 18, "unchanged": 0},
        {"key": "INDICES ELIGIBLE IN DERIVATIVES", "index": "NIFTY MIDCAP SELECT", "indexSymbol": "NIFTY MID SELECT", "last": 12450.25, "percentChange": 0.41, "advances": 16, "declines": 9, "unchanged": 0},
        {"key": "BROAD MARKET INDICES", "index": "NIFTY 100", "last": 26591.15, "percentChange": 0.28, "advances": 59, "declines": 41, "unchanged": 0},
        {"key": "BROAD MARKET INDICES", "index": "NIFTY MIDCAP 100", "last": 62459.70, "percentChange": 0.57, "advances": 55, "declines": 44, "unchanged": 1},
        {"key": "BROAD MARKET INDICES", "index": "NIFTY SMALLCAP 100", "last": 20004.20, "percentChange": 0.83, "advances": 61, "declines": 39, "unchanged": 0},
        {"key": "INDICES ELIGIBLE IN DERIVATIVES", "index": "NIFTY BANK", "last": 63909.60, "percentChange": 0.52, "advances": 9, "declines": 5, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY PSU BANK", "last": 9575.10, "percentChange": 3.13, "advances": 11, "declines": 1, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY PHARMA", "last": 31693.90, "percentChange": 1.48, "advances": 13, "declines": 7, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY IT", "last": 32692.70, "percentChange": 1.35, "advances": 7, "declines": 3, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY FINANCIAL SERVICES EX-BANK", "last": 32276.70, "percentChange": 2.99, "advances": 20, "declines": 10, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY500 HEALTHCARE", "last": 24998.05, "percentChange": 2.50, "advances": 33, "declines": 11, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY AUTO", "last": 28396.55, "percentChange": -0.14, "advances": 7, "declines": 7, "unchanged": 1},
        {"key": "SECTORAL INDICES", "index": "NIFTY MEDIA", "last": 1628.90, "percentChange": -0.46, "advances": 3, "declines": 7, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY PRIVATE BANK", "indexSymbol": "NIFTY PVT BANK", "last": 31602.50, "percentChange": -0.66, "advances": 4, "declines": 6, "unchanged": 0},
        {"key": "SECTORAL INDICES", "index": "NIFTY REALTY", "last": 929.70, "percentChange": -1.83, "advances": 2, "declines": 8, "unchanged": 0},
    ])


def _sample_constituents():
    return {
        "NIFTY PSU BANK": {
            "data": [
                {"priority": 1, "symbol": "NIFTY PSU BANK", "pChange": 3.13, "lastPrice": 9575.1, "change": 290.0},
                {"priority": 0, "symbol": "SBIN", "pChange": 2.70, "lastPrice": 1112.0, "change": 29.2},
                {"priority": 0, "symbol": "BANKBARODA", "pChange": 4.07, "lastPrice": 303.0, "change": 11.85},
                {"priority": 0, "symbol": "PNB", "pChange": 3.36, "lastPrice": 148.7, "change": 4.84},
                {"priority": 0, "symbol": "IOB", "pChange": -0.50, "lastPrice": 40.0, "change": -0.2},
            ]
        },
        "NIFTY PHARMA": {
            "data": [
                {"priority": 0, "symbol": "SUNPHARMA", "pChange": 2.8, "lastPrice": 1800.0, "change": 49.0},
                {"priority": 0, "symbol": "CIPLA", "pChange": 2.1, "lastPrice": 1520.0, "change": 31.0},
                {"priority": 0, "symbol": "LUPIN", "pChange": 1.0, "lastPrice": 2010.0, "change": 20.0},
            ]
        },
        "NIFTY IT": {
            "data": [
                {"priority": 0, "symbol": "INFY", "pChange": 2.4, "lastPrice": 1910.0, "change": 44.0},
                {"priority": 0, "symbol": "TCS", "pChange": 1.9, "lastPrice": 4200.0, "change": 78.0},
            ]
        },
        "NIFTY REALTY": {
            "data": [
                {"priority": 0, "symbol": "GODREJPROP", "pChange": -3.4, "lastPrice": 2400.0, "change": -84.0},
                {"priority": 0, "symbol": "DLF", "pChange": -2.7, "lastPrice": 800.0, "change": -22.0},
                {"priority": 0, "symbol": "OBEROIRLTY", "pChange": -1.2, "lastPrice": 1800.0, "change": -21.0},
                {"priority": 0, "symbol": "BRIGADE", "pChange": 0.4, "lastPrice": 1100.0, "change": 4.0},
            ]
        },
        "NIFTY PVT BANK": {
            "data": [
                {"priority": 0, "symbol": "HDFCBANK", "pChange": -1.5, "lastPrice": 1700.0, "change": -26.0},
                {"priority": 0, "symbol": "AXISBANK", "pChange": -1.1, "lastPrice": 1150.0, "change": -13.0},
            ]
        },
        "NIFTY MEDIA": {
            "data": [
                {"priority": 0, "symbol": "ZEEL", "pChange": -2.2, "lastPrice": 130.0, "change": -3.0},
                {"priority": 0, "symbol": "PVRINOX", "pChange": -1.4, "lastPrice": 1400.0, "change": -20.0},
            ]
        },
    }


def test_short_sector_label_and_select_sector_drivers():
    assert short_sector_label("NIFTY PSU BANK") == "PSU Bank"
    assert short_sector_label("NIFTY HEALTHCARE INDEX") == "Healthcare"
    payload = _sample_constituents()["NIFTY PSU BANK"]
    ups = select_sector_drivers(payload, "up", 2)
    assert [d["symbol"] for d in ups] == ["BANKBARODA", "PNB"]
    downs = select_sector_drivers(payload, "down", 2)
    assert [d["symbol"] for d in downs] == ["IOB"]


def test_market_breadth_api_returns_broad_and_top_three_sectors_with_two_drivers():
    constituents = _sample_constituents()
    api = MarketBreadthApi(
        snapshot_fetcher=_sample_snapshot,
        index_fetcher=lambda name: constituents.get(name, {"data": []}),
        cache_ttl_seconds=60.0,
    )

    resp = asyncio.run(api.breadth(SimpleNamespace()))
    assert resp.status == 200
    body = json.loads(resp.text)

    assert body["broad"]["index"] == "NIFTY 500"
    assert (body["broad"]["advances"], body["broad"]["declines"], body["broad"]["unchanged"]) == (280, 218, 2)
    assert [b["index"] for b in body["benchmarks"]] == [
        "NIFTY 50", "NIFTY 500", "NIFTY MIDCAP 100", "NIFTY SMALLCAP 100"
    ]
    assert "NIFTY MIDCAP SELECT" in [d["index"] for d in body["derivativeIndices"]]

    sector_names = [s["index"] for s in body["sectors"]]
    assert "NIFTY BANK" in sector_names
    assert "NIFTY FINANCIAL SERVICES EX-BANK" not in sector_names
    assert "NIFTY500 HEALTHCARE" not in sector_names

    assert [s["index"] for s in body["topRising"]] == ["NIFTY PSU BANK", "NIFTY PHARMA", "NIFTY IT"]
    assert [d["symbol"] for d in body["topRising"][0]["drivers"]] == ["BANKBARODA", "PNB", "SBIN"]
    assert [d["symbol"] for d in body["topRising"][1]["drivers"]] == ["SUNPHARMA", "CIPLA", "LUPIN"]
    assert [d["symbol"] for d in body["topRising"][2]["drivers"]] == ["INFY", "TCS"]

    assert [s["index"] for s in body["topDeclining"]] == ["NIFTY REALTY", "NIFTY PRIVATE BANK", "NIFTY MEDIA"]
    assert [d["symbol"] for d in body["topDeclining"][0]["drivers"]] == ["GODREJPROP", "DLF", "OBEROIRLTY"]
    assert [d["symbol"] for d in body["topDeclining"][1]["drivers"]] == ["HDFCBANK", "AXISBANK"]
    assert [d["symbol"] for d in body["topDeclining"][2]["drivers"]] == ["ZEEL", "PVRINOX"]


def test_market_breadth_api_sector_detail_endpoint_returns_all_matching_scrips():
    constituents = _sample_constituents()
    constituents["NIFTY PSU BANK"]["data"].append(
        {"priority": 0, "symbol": "CANBK", "pChange": 1.25, "lastPrice": 110.0, "change": 1.35}
    )
    api = MarketBreadthApi(
        snapshot_fetcher=_sample_snapshot,
        index_fetcher=lambda name: constituents.get(name, {"data": []}),
        cache_ttl_seconds=60.0,
    )

    down_resp = asyncio.run(api.breadth(SimpleNamespace(query={"sector": "NIFTY REALTY"})))
    assert down_resp.status == 200
    down_detail = json.loads(down_resp.text)
    assert down_detail["direction"] == "down"
    assert [d["symbol"] for d in down_detail["drivers"]] == ["GODREJPROP", "DLF", "OBEROIRLTY"]

    up_resp = asyncio.run(api.breadth(SimpleNamespace(query={"sector": "NIFTY PSU BANK"})))
    assert up_resp.status == 200
    up_detail = json.loads(up_resp.text)
    assert up_detail["direction"] == "up"
    assert [d["symbol"] for d in up_detail["drivers"]] == ["BANKBARODA", "PNB", "SBIN", "CANBK"]


def test_market_breadth_api_prefers_nse_stocks_traded_counts():
    constituents = _sample_constituents()
    api = MarketBreadthApi(
        snapshot_fetcher=_sample_snapshot,
        index_fetcher=lambda name: constituents.get(name, {"data": []}),
        market_stats_fetcher=lambda: {
            "advances": 1811,
            "declines": 1830,
            "unchanged": 108,
            "total": 3749,
            "asOnDate": "18-Dec-2026 16:00:27",
        },
        cache_ttl_seconds=60.0,
    )

    resp = asyncio.run(api.breadth(SimpleNamespace()))
    assert resp.status == 200
    body = json.loads(resp.text)

    assert body["broad"]["index"] == "NSE Stocks Traded"
    assert body["broad"]["advances"] == 1811
    assert body["broad"]["declines"] == 1830
    assert body["broad"]["unchanged"] == 108
    assert body["broad"]["total"] == 3749
    assert body["broad"]["percentChange"] is None
    assert body["broad"]["asOnDate"] == "18-Dec-2026 16:00:27"


def test_market_breadth_api_returns_stale_cache_on_failure_and_502_when_cold():
    state = {"fail": True}
    constituents = _sample_constituents()
    api = MarketBreadthApi(
        snapshot_fetcher=lambda: None if state["fail"] else _sample_snapshot(),
        index_fetcher=lambda name: constituents.get(name, {"data": []}),
        cache_ttl_seconds=0.0,
    )

    cold_resp = asyncio.run(api.breadth(SimpleNamespace()))
    assert cold_resp.status == 502

    state["fail"] = False
    ok_resp = asyncio.run(api.breadth(SimpleNamespace()))
    assert ok_resp.status == 200
    assert json.loads(ok_resp.text)["stale"] is False

    state["fail"] = True
    stale_resp = asyncio.run(api.breadth(SimpleNamespace()))
    assert stale_resp.status == 200
    assert json.loads(stale_resp.text)["stale"] is True
