import asyncio
import json
from types import SimpleNamespace

from server.equity_stock_api import EquityStockApi, normalize_nse_equity_quote


def _sample_nse_response():
    return {
        "equityResponse": [
            {
                "lastUpdateTime": "18-Dec-2026 16:00:00",
                "metaData": {
                    "symbol": "RELIANCE",
                    "companyName": "Reliance Industries Limited",
                    "isinCode": "INE002A01018",
                    "series": "EQ",
                    "open": 1247.9,
                    "dayHigh": 1261.0,
                    "dayLow": 1239.2,
                    "previousClose": 1244.0,
                    "averagePrice": 1251.47,
                    "change": 2.0,
                    "pChange": 0.16,
                },
                "tradeInfo": {
                    "lastPrice": 1246.0,
                    "totalTradedVolume": 14151721,
                    "totalTradedValue": 17710454279.87,
                    "totalMarketCap": 16861543247612,
                    "ffmc": 8308525435260.81,
                    "deliveryquantity": 8375506,
                    "deliveryToTradedQuantity": 59.18,
                    "faceValue": 10,
                    "impactCost": 0.01,
                    "applicableMargin": 12.96,
                },
                "priceInfo": {
                    "yearHigh": 1611.8,
                    "yearLow": 1152.2,
                    "yearHightDt": "05-Jan-2026",
                    "yearLowDt": "13-Oct-2026",
                    "priceBand": "1119.60-1368.40",
                    "cmDailyVolatility": "1.51",
                    "cmAnnualVolatility": "28.85",
                },
                "secInfo": {
                    "macro": "Energy",
                    "sector": "Oil Gas & Consumable Fuels",
                    "industryInfo": "Petroleum Products",
                    "basicIndustry": "Refineries & Marketing",
                    "index": "Nifty 50",
                    "pdSymbolPe": "17.6",
                    "pdSectorPe": "17.6",
                },
            }
        ]
    }


def test_normalize_nse_equity_quote():
    normalized = normalize_nse_equity_quote("reliance", _sample_nse_response())
    assert normalized["symbol"] == "RELIANCE"
    assert normalized["companyName"] == "Reliance Industries Limited"
    assert normalized["ltp"] == 1246.0
    assert normalized["change"] == 2.0
    assert normalized["pctChange"] == 0.16
    assert normalized["deliveryPct"] == 59.18
    assert normalized["pe"] == 17.6
    assert normalized["yearHigh"] == 1611.8
    assert normalized["yearLow"] == 1152.2


def test_equity_stock_api_validates_caches_and_serves_stale():
    state = {"calls": 0, "fail": False}

    def fake_fetch(symbol):
        state["calls"] += 1
        if state["fail"]:
            return None
        return normalize_nse_equity_quote(symbol, _sample_nse_response())

    api = EquityStockApi(fetcher=fake_fetch, cache_ttl_seconds=60.0)

    bad = asyncio.run(api.quote(SimpleNamespace(query={"symbol": 'BAD"SYM'})))
    assert bad.status == 400

    first = asyncio.run(api.quote(SimpleNamespace(query={"symbol": "reliance"})))
    assert first.status == 200
    assert json.loads(first.text)["symbol"] == "RELIANCE"

    second = asyncio.run(api.quote(SimpleNamespace(query={"symbol": "RELIANCE"})))
    assert second.status == 200
    assert state["calls"] == 1

    api_stale = EquityStockApi(fetcher=fake_fetch, cache_ttl_seconds=0.0)
    ok = asyncio.run(api_stale.quote(SimpleNamespace(query={"symbol": "RELIANCE"})))
    assert ok.status == 200
    state["fail"] = True
    stale = asyncio.run(api_stale.quote(SimpleNamespace(query={"symbol": "RELIANCE"})))
    assert stale.status == 200
    assert json.loads(stale.text)["stale"] is True


def test_equity_financials_api_validates_and_caches():
    calls = {"n": 0}

    def fake_fin(symbol):
        calls["n"] += 1
        return {
            "symbol": symbol,
            "currency": "INR",
            "unit": "Cr",
            "ratios": {"pe": 37.09, "priceToBook": 3.88},
            "annual": {"periods": ["FY 2025", "FY 2026"], "income": [], "balance": [], "cashflow": []},
            "quarterly": {"periods": [], "income": [], "balance": [], "cashflow": []},
            "earnings": [],
            "dividends": {},
            "shareholding": None,
        }

    api = EquityStockApi(financials_fetcher=fake_fin, financials_cache_ttl_seconds=60.0)
    bad = asyncio.run(api.financials(SimpleNamespace(query={"symbol": "../BAD"})))
    assert bad.status == 400

    first = asyncio.run(api.financials(SimpleNamespace(query={"symbol": "motherson"})))
    assert first.status == 200
    assert json.loads(first.text)["symbol"] == "MOTHERSON"
    second = asyncio.run(api.financials(SimpleNamespace(query={"symbol": "MOTHERSON"})))
    assert second.status == 200
    assert calls["n"] == 1
