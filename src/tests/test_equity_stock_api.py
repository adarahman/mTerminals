import asyncio
import json
from types import SimpleNamespace

from server import equity_stock_api
from server.equity_stock_api import (
    EquityStockApi,
    fetch_equity_quote,
    normalize_bse_equity_quote,
    normalize_nse_equity_quote,
    normalize_yahoo_bse_equity_quote,
)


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


def test_normalize_bse_equity_quote():
    header = {
        "Cmpname": {"FullN": "FGP Limited", "Group": "XT", "ISIN": "INE512A01016"},
        "CurrRate": {"LTP": "12.45", "Chg": "0.35", "PcChg": "2.89"},
        "Header": {"Open": "12.10", "High": "12.75", "Low": "12.00", "PrevClose": "12.10", "W52High": "18.50", "W52Low": "8.20", "Ason": "20 Dec 26 | 15:59"},
    }
    trading = {
        "MktCapFull": "14.80",
        "MktCapFF": "8.10",
        "Turnover": "0.25",
        "TTQ": "20000",
        "WAP": "12.32",
        "PE": "22.4",
        "FaceVal": "10.00",
        "LowerCktLm": "11.50",
        "UpperCktLm": "12.70",
    }
    q = normalize_bse_equity_quote("FGP", header, trading, scrip_code="500142")
    assert q["symbol"] == "FGP"
    assert q["source"] == "BSE"
    assert q["scripCode"] == "500142"
    assert q["companyName"] == "FGP Limited"
    assert q["ltp"] == 12.45
    assert q["change"] == 0.35
    assert q["pctChange"] == 2.89
    assert q["yearHigh"] == 18.5
    assert q["yearLow"] == 8.2
    assert q["marketCap"] == 14.8e7
    assert q["priceBand"] == "11.50-12.70"


def test_normalize_yahoo_bse_equity_quote():
    result = {
        "price": {
            "regularMarketPrice": {"raw": 2692.85},
            "regularMarketChange": {"raw": 79.15},
            "regularMarketChangePercent": {"raw": 0.03028},
            "regularMarketOpen": {"raw": 2650.0},
            "regularMarketDayHigh": {"raw": 2749.0},
            "regularMarketDayLow": {"raw": 2645.1},
            "regularMarketPreviousClose": {"raw": 2613.7},
            "regularMarketVolume": {"raw": 12694423},
            "regularMarketTime": 1797589799,
            "shortName": "National Stock Exchange of Ind",
            "marketCap": {"raw": 6664804106240},
        },
        "summaryDetail": {
            "fiftyTwoWeekHigh": {"raw": 2749.0},
            "fiftyTwoWeekLow": {"raw": 1640.25},
            "trailingPE": {"raw": 58.96},
        },
        "assetProfile": {
            "sector": "Financial Services",
            "industry": "Financial Data & Stock Exchanges",
            "longBusinessSummary": "National Stock Exchange of India operates electronic equities and derivatives markets.",
        },
    }
    q = normalize_yahoo_bse_equity_quote("NSE", result, scrip_code="544937")
    assert q["symbol"] == "NSE"
    assert q["source"] == "BSE"
    assert q["scripCode"] == "544937"
    assert q["ltp"] == 2692.85
    assert q["pctChange"] == 3.03
    assert q["yearHigh"] == 2749.0
    assert q["yearLow"] == 1640.25
    assert q["pe"] == 58.96
    assert q["sector"] == "Financial Services"
    assert "electronic equities" in q["description"]


def test_equity_stock_api_resolves_nse_company_name_alias():
    seen = []

    def fake_fetch(symbol):
        seen.append(symbol)
        return {"symbol": symbol, "ltp": 2692.85, "source": "BSE"}

    api = EquityStockApi(fetcher=fake_fetch, cache_ttl_seconds=60.0)
    resp = asyncio.run(
        api.quote(SimpleNamespace(query={"symbol": "National Stock Exchange Of India"}))
    )
    assert resp.status == 200
    assert seen == ["NSE"]
    assert json.loads(resp.text)["symbol"] == "NSE"


def test_fetch_equity_quote_skips_nse_for_bse_only_symbol(monkeypatch):
    calls = []

    monkeypatch.setattr(equity_stock_api, "_is_nse_listed_equity", lambda _sym: False)
    monkeypatch.setattr(equity_stock_api, "_lookup_bse_scrip_code", lambda _sym: "512344")
    monkeypatch.setattr(
        equity_stock_api,
        "fetch_nse_equity_quote",
        lambda sym: calls.append(("nse", sym)),
    )
    monkeypatch.setattr(
        equity_stock_api,
        "fetch_bse_equity_quote",
        lambda sym: (calls.append(("bse", sym)) or {"symbol": sym, "source": "BSE"}),
    )

    result = fetch_equity_quote("ARAVALIS")

    assert result == {"symbol": "ARAVALIS", "source": "BSE"}
    assert calls == [("bse", "ARAVALIS")]


def test_equity_profile_api_validates_caches_and_negative_caches():
    calls = {"n": 0, "mode": "ok"}

    def fake_profile(symbol):
        calls["n"] += 1
        if calls["mode"] == "miss":
            return None
        return {
            "symbol": symbol,
            "description": f"{symbol} develops enterprise software and services.",
            "source": "Yahoo",
            "stale": False,
        }

    api = EquityStockApi(
        profile_fetcher=fake_profile,
        profile_cache_ttl_seconds=60.0,
        profile_miss_ttl_seconds=60.0,
    )
    bad = asyncio.run(api.profile(SimpleNamespace(query={"symbol": "../BAD"})))
    assert bad.status == 400

    first = asyncio.run(api.profile(SimpleNamespace(query={"symbol": "infy"})))
    assert first.status == 200
    assert "enterprise software" in json.loads(first.text)["description"]
    second = asyncio.run(api.profile(SimpleNamespace(query={"symbol": "INFY"})))
    assert second.status == 200
    assert calls["n"] == 1

    calls["mode"] = "miss"
    miss1 = asyncio.run(api.profile(SimpleNamespace(query={"symbol": "UNKNOWNCO"})))
    assert miss1.status == 404
    miss2 = asyncio.run(api.profile(SimpleNamespace(query={"symbol": "UNKNOWNCO"})))
    assert miss2.status == 404
    assert calls["n"] == 2

    api_stale = EquityStockApi(
        profile_fetcher=fake_profile,
        profile_cache_ttl_seconds=0.0,
        profile_miss_ttl_seconds=0.0,
    )
    calls["mode"] = "ok"
    ok = asyncio.run(api_stale.profile(SimpleNamespace(query={"symbol": "INFY"})))
    assert ok.status == 200
    calls["mode"] = "miss"
    stale = asyncio.run(api_stale.profile(SimpleNamespace(query={"symbol": "INFY"})))
    assert stale.status == 200
    assert json.loads(stale.text)["stale"] is True
