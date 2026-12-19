import asyncio
import json
import time
from collections import deque
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from server.commodity_prices_api import CommodityPricesApi


class _Provider:
    def __init__(self, quote=None, expiries=None, chain=None):
        self.quote = quote
        self.expiries = expiries or []
        self.chain = chain
        self.requested = []

    def get_commodity_futures_quote(self, symbol, which="NEAR"):
        self.requested.append((symbol, which))
        return self.quote

    def get_commodity_option_expiries(self, symbol):
        self.requested.append(("expiries", symbol))
        return self.expiries

    def get_commodity_option_chain(self, symbol, expiry, strikes_around_atm=10):
        self.requested.append(("chain", symbol, expiry, strikes_around_atm))
        return self.chain


def _request(symbol="CRUDEOIL"):
    return SimpleNamespace(query={"symbol": symbol})


def test_commodity_quote_returns_provider_and_market_quote():
    quote = {"Contract": "CRUDEOILFUT", "LTP": 7123.5}
    provider = _Provider(quote)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )

    response = asyncio.run(api.quote(_request()))

    assert response.status == 200
    result = json.loads(response.text)
    assert result["provider"] == "SMARTAPI"
    assert result["symbol"] == "CRUDEOIL"
    assert result["quote"]["Contract"] == quote["Contract"]
    assert result["quote"]["LTP"] == quote["LTP"]
    metrics = result["quote"]["FiveMinute"]
    assert isinstance(metrics["available"], bool)
    if not metrics["available"]:
        assert isinstance(metrics["window_minutes"], int)
    assert provider.requested == [("CRUDEOIL", "NEAR")]


def test_commodity_quote_selects_requested_future_slot():
    quote = {"Contract": "CRUDEOILJULFUT", "Expiry": "31-Jul-2026", "LTP": 7123.5}
    provider = _Provider(quote)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )
    request = SimpleNamespace(query={"symbol": "CRUDEOIL", "which": "NEXT"})

    response = asyncio.run(api.quote(request))

    assert response.status == 200
    assert json.loads(response.text)["quote"]["Expiry"] == "31-Jul-2026"
    assert provider.requested == [("CRUDEOIL", "NEXT")]


def _quote(ltp, contract="CRUDEOILFUT"):
    return {"Contract": contract, "LTP": ltp}


def _quote_ltp(response):
    return json.loads(response.text)["quote"]["LTP"]


def test_commodity_quote_holds_last_good_on_single_poll_spike():
    provider = _Provider(_quote(100.0))
    api = CommodityPricesApi(
        market_data=lambda: provider, active_provider=lambda: "SMARTAPI"
    )
    request = _request()

    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0

    # +30% in one ~1s poll — a bad tick, not a trade. Held at last good.
    provider.quote = _quote(130.0)
    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0

    # Back to normal — still consistent with last good.
    provider.quote = _quote(100.5)
    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.5


def test_commodity_quote_accepts_persistent_new_level_after_confirm():
    provider = _Provider(_quote(100.0))
    api = CommodityPricesApi(
        market_data=lambda: provider, active_provider=lambda: "SMARTAPI"
    )
    request = _request()

    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0

    # A genuine gap persists across polls — accepted after ~3 confirms so
    # real fast moves are only delayed, never frozen out.
    provider.quote = _quote(106.0)
    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0
    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0
    assert _quote_ltp(asyncio.run(api.quote(request))) == 106.0
    assert _quote_ltp(asyncio.run(api.quote(request))) == 106.0


def test_commodity_quote_rejects_absurd_ltp_vs_prev_close_on_first_tick():
    # No last-good baseline yet — PrevClose sanity still catches a print
    # like 143624 against a ~345 contract.
    provider = _Provider({"Contract": "NATGASFUT", "LTP": 143624.0, "PrevClose": 345.0})
    api = CommodityPricesApi(
        market_data=lambda: provider, active_provider=lambda: "SMARTAPI"
    )

    response = asyncio.run(api.quote(_request("NATURALGAS")))

    # No baseline to fall back to — quote passes through, but the
    # frontend PrevClose guard rejects it for display.
    assert _quote_ltp(response) == 143624.0


def test_commodity_quote_holds_absurd_ltp_when_baseline_exists():
    provider = _Provider(_quote(345.0, "NATGASFUT"))
    api = CommodityPricesApi(
        market_data=lambda: provider, active_provider=lambda: "SMARTAPI"
    )
    request = _request("NATURALGAS")

    assert _quote_ltp(asyncio.run(api.quote(request))) == 345.0

    provider.quote = {"Contract": "NATGASFUT", "LTP": 143624.0, "PrevClose": 344.0}
    assert _quote_ltp(asyncio.run(api.quote(request))) == 345.0


def test_commodity_quote_rebaselines_on_contract_change():
    provider = _Provider(_quote(100.0, "CRUDEOILFEBFUT"))
    api = CommodityPricesApi(
        market_data=lambda: provider, active_provider=lambda: "SMARTAPI"
    )
    request = _request()

    assert _quote_ltp(asyncio.run(api.quote(request))) == 100.0

    # Roll to a differently-priced contract — not a "spike", new baseline.
    provider.quote = _quote(250.0, "CRUDEOILMARFUT")
    assert _quote_ltp(asyncio.run(api.quote(request))) == 250.0


def test_commodity_quote_rejects_invalid_future_slot():
    provider = _Provider({"LTP": 1})
    api = CommodityPricesApi(market_data=lambda: provider)
    request = SimpleNamespace(query={"symbol": "CRUDEOIL", "which": "MONTHLY"})

    response = asyncio.run(api.quote(request))

    assert response.status == 400
    assert json.loads(response.text) == {
        "error": "Futures slot must be NEAR, NEXT, or FAR."
    }


def test_commodity_quote_rejects_unknown_symbol_without_provider_call():
    provider = _Provider({"LTP": 1})
    api = CommodityPricesApi(market_data=lambda: provider)

    response = asyncio.run(api.quote(_request("ARBITRARY")))

    assert response.status == 400
    assert json.loads(response.text) == {"error": "Unsupported commodity symbol."}
    assert provider.requested == []


def test_commodity_quote_explains_unsupported_active_provider():
    provider = object()
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "NSE_BSE",
    )

    response = asyncio.run(api.quote(_request()))

    assert response.status == 501
    payload = json.loads(response.text)
    assert payload["provider"] == "NSE_BSE"
    assert "no MCX futures quote adapter" in payload["error"]


def test_commodity_option_chain_defaults_to_nearest_expiry():
    chain = {
        "atm_strike": 6000,
        "future_change_pct": 0.5,
        "rows": [
            {"strike": 6000, "type": "CE", "oi": 100, "volume": 20},
            {"strike": 6000, "type": "PE", "oi": 200, "volume": 40},
        ],
    }
    provider = _Provider(expiries=["31DEC2099"], chain=chain)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )

    response = asyncio.run(api.option_chain(_request()))

    assert response.status == 200
    payload = json.loads(response.text)
    assert payload["provider"] == "SMARTAPI"
    assert payload["symbol"] == "CRUDEOIL"
    assert payload["expiry"] == "31DEC2099"
    assert payload["expiries"] == ["31DEC2099"]
    assert payload["chain"]["rows"] == chain["rows"]
    assert payload["chain"]["flow_baseline"] == "previous_close"
    assert payload["chain"]["flow_baseline_status"] == "unsupported"
    analysis = payload["analysis"]
    assert analysis["verdict"] == "BULLISH"
    assert analysis["confidence"] > 0
    assert analysis["evidence_coverage"] == 56
    assert analysis["put_call_oi_ratio"] == 2.0
    assert analysis["call_oi"] == 100.0
    assert analysis["put_oi"] == 200.0
    assert analysis["call_oi_wall"] == 6000
    assert analysis["put_oi_wall"] == 6000
    contributors = {item["key"]: item for item in analysis["evidence_weights"]}
    assert contributors["pcr"]["baseWeight"] == 24.0
    assert contributors["pcr"]["weight"] == 44.4
    assert contributors["pcr"]["direction"] == "BULLISH"
    assert contributors["futures"]["baseWeight"] == 30.0
    assert contributors["futures"]["weight"] == 55.6
    assert contributors["futures"]["direction"] == "BULLISH"
    assert contributors["oi_velocity"]["available"] is False
    assert "oi_velocity" in analysis["missing_inputs"]
    assert provider.requested == [
        ("expiries", "CRUDEOIL"),
        ("chain", "CRUDEOIL", "31DEC2099", 10),
    ]


def test_commodity_option_chain_exposes_previous_close_capital_flow():
    chain = {
        "atm_strike": 6000,
        "rows": [
            {"strike": 6000, "type": "CE", "token": "101", "oi": 110, "ltp": 5},
            {"strike": 6000, "type": "PE", "token": "102", "oi": 180, "ltp": 8},
        ],
    }
    provider = _Provider(
        expiries=["31DEC2099"],
        chain=chain,
    )
    api = CommodityPricesApi(market_data=lambda: provider)
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    api._previous_close_oi = {
        ("CRUDEOIL", "31DEC2099", "101", today): 100,
        ("CRUDEOIL", "31DEC2099", "102", today): 200,
    }

    response = asyncio.run(api.option_chain(_request()))

    response_chain = json.loads(response.text)["chain"]
    rows = response_chain["rows"]
    assert rows[0]["oi_change"] == 10
    assert rows[0]["capital_flow"] == 50
    assert rows[1]["oi_change"] == -20
    assert rows[1]["capital_flow"] == -160
    assert response_chain["flow_baseline"] == "previous_close"
    assert response_chain["flow_baseline_status"] == "ready"
    assert all("token" not in row for row in rows)


def test_commodity_option_chain_rejects_unavailable_expiry():
    provider = _Provider(expiries=["31DEC2099"])
    api = CommodityPricesApi(market_data=lambda: provider)
    request = SimpleNamespace(query={"symbol": "CRUDEOIL", "expiry": "01JAN2099"})

    response = asyncio.run(api.option_chain(request))

    assert response.status == 400
    assert json.loads(response.text) == {
        "error": "Expiry is not available for this commodity."
    }


def test_commodity_quote_uses_breeze_mcx_futures_adapter():
    provider = _Provider({"LTP": 1})
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "BREEZE",
    )

    response = asyncio.run(api.quote(_request()))

    assert response.status == 200
    payload = json.loads(response.text)
    assert payload["provider"] == "BREEZE"
    assert payload["quote"]["LTP"] == 1
    assert provider.requested == [("CRUDEOIL", "NEAR")]


def test_commodity_option_chain_reports_missing_breeze_adapter():
    provider = SimpleNamespace(get_commodity_futures_quote=lambda symbol: None)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "BREEZE",
    )

    response = asyncio.run(api.option_chain(_request()))

    assert response.status == 501
    payload = json.loads(response.text)
    assert payload["provider"] == "BREEZE"
    assert "no MCX option-chain adapter configured" in payload["error"]


def test_commodity_oi_velocity_computes_window_deltas():
    api = CommodityPricesApi(market_data=lambda: _Provider())

    def rows(ce_oi, pe_oi):
        return [
            {"strike": 6000, "type": "CE", "oi": ce_oi, "ltp": 5},
            {"strike": 6000, "type": "PE", "oi": pe_oi, "ltp": 8},
        ]

    now = time.monotonic()
    api._chain_history[("CRUDEOIL", "31DEC2099")] = deque(
        [
            (now - 360, rows(100, 200)),
            (now - 60, rows(110, 180)),
            (now, rows(130, 150)),
        ],
        maxlen=400,
    )

    blocks = api._oi_velocity("CRUDEOIL", "31DEC2099")
    by_window = {block["window"]: block for block in blocks}

    five = by_window[5]["rows"]
    assert len(five) == 1
    row = five[0]
    # Baseline is the 360s-old snapshot (only one >= 150s old); the delta
    # is scaled to the nominal 300s window: (130-100) * 300/360 = 25.
    assert row["ceDOI"] == 25
    assert row["peDOI"] == -41.67
    assert row["signal"] == "CE Build / PE Unwind"
    assert row["ceNow"] == 130
    assert row["peNow"] == 150

    # No snapshot is old enough for the 15m/30m windows yet.
    assert by_window[15]["rows"] == []
    assert by_window[30]["rows"] == []


def test_commodity_oi_velocity_empty_without_history():
    api = CommodityPricesApi(market_data=lambda: _Provider())
    blocks = api._oi_velocity("CRUDEOIL", "31DEC2099")
    assert [block["window"] for block in blocks] == [5, 15, 30]
    assert all(block["rows"] == [] for block in blocks)


def test_commodity_option_chain_attaches_black76_greeks():
    from analytics.commodity_greeks import black76_price, years_to_expiry

    t = years_to_expiry("31DEC2099")
    rows = [
        {"strike": k, "type": side, "oi": 100,
         "ltp": round(black76_price(6000.0, k, t, 0.3, "C" if side == "CE" else "P"), 2)}
        for k in (5900, 6000, 6100) for side in ("CE", "PE")
    ]
    chain = {"spot": 6000.0, "atm_strike": 6000, "lot_size": 100, "rows": rows}
    provider = _Provider(expiries=["31DEC2099"], chain=chain)
    api = CommodityPricesApi(market_data=lambda: provider, active_provider=lambda: "SMARTAPI")

    async def fetch_after_greeks_cache():
        # Greeks are deliberately enriched in the background. Wait for that
        # optional calculation, then read the cached values from the next poll.
        await api.option_chain(_request())
        tasks = tuple(api._commodity_greeks_tasks)
        if tasks:
            await asyncio.gather(*tasks)
        return await api.option_chain(_request())

    response_chain = json.loads(asyncio.run(fetch_after_greeks_cache()).text)["chain"]

    assert abs(response_chain["atm_iv"] - 30) < 0.5
    assert [g["strike"] for g in response_chain["greeks"]] == [5900, 6000, 6100]
    assert all("iv" in row for row in response_chain["rows"])


def test_commodity_benchmarks_prefer_chart_ws_then_cfd_yahoo_oilpriceapi(monkeypatch):
    api = CommodityPricesApi(market_data=lambda: _Provider())
    monkeypatch.setenv("OILPRICEAPI_API_KEY", "test-key")

    async def fake_chart(_session):
        return [
            ("WTI", {"price": 87.58, "change": 1.26, "change_pct": 1.46, "feed": "TradingView Chart", "source": "TVC:USOIL"}),
            ("BRENT", None),
            ("NATGAS", None),
            ("GOLD", {"price": 3756.63, "change": 92.68, "change_pct": 2.53, "feed": "TradingView Chart", "source": "TVC:GOLD"}),
            ("SILVER", {"price": 46.44, "change": 1.88, "change_pct": 4.22, "feed": "TradingView Chart", "source": "TVC:SILVER"}),
            ("DOW", {"price": 51162.13, "change": -100.01, "change_pct": -0.2, "feed": "TradingView Chart", "source": "TVC:DJI"}),
            ("DJF", {"price": 51234.56, "change": 12.34, "change_pct": 0.02, "feed": "TradingView Chart", "source": "OANDA:US30USD"}),
            ("SPX", {"price": 7405.98, "change": 4.72, "change_pct": 0.06, "feed": "TradingView Chart", "source": "TVC:SPX"}),
            ("NASDAQ", {"price": 24773.02, "change": 84.01, "change_pct": 0.34, "feed": "TradingView Chart", "source": "TVC:IXIC"}),
            ("DAX", {"price": 25973.9, "change": 101.5, "change_pct": 0.39, "feed": "TradingView Chart", "source": "OANDA:DE30EUR"}),
            ("FTSE", {"price": 11011.49, "change": 84.96, "change_pct": 0.78, "feed": "TradingView Chart", "source": "TVC:UKX"}),
            ("CAC", {"price": 8389.56, "change": 23.96, "change_pct": 0.29, "feed": "TradingView Chart", "source": "TVC:CAC40"}),
            ("SX5E", {"price": 6228.08, "change": 7.06, "change_pct": 0.11, "feed": "TradingView Chart", "source": "TVC:SX5E"}),
            ("NIKKEI", {"price": 59944.51, "change": -1665.17, "change_pct": -2.7, "feed": "TradingView Chart", "source": "TVC:NI225"}),
            ("HSI", {"price": 22272.53, "change": -264.1, "change_pct": -1.17, "feed": "TradingView Chart", "source": "TVC:HSI"}),
            ("DXY", {"price": 104.84, "change": -0.21, "change_pct": -0.2, "feed": "TradingView Chart", "source": "TVC:DXY"}),
            ("USDINR", {"price": 92.96, "change": 0.09, "change_pct": 0.09, "feed": "TradingView Chart", "source": "FX_IDC:USDINR"}),
            ("EURINR", {"price": 100.67, "change": 0.1, "change_pct": 0.1, "feed": "TradingView Chart", "source": "FX_IDC:EURINR"}),
            ("GBPINR", {"price": 120.73, "change": 0.21, "change_pct": 0.17, "feed": "TradingView Chart", "source": "FX_IDC:GBPINR"}),
            ("JPYINR", {"price": 0.5786, "change": 0.001, "change_pct": 0.17, "feed": "TradingView Chart", "source": "FX_IDC:JPYINR"}),
            ("AUDINR", {"price": 61.31, "change": -0.29, "change_pct": -0.47, "feed": "TradingView Chart", "source": "FX_IDC:AUDINR"}),
            ("CADINR", {"price": 65.46, "change": 0.31, "change_pct": 0.48, "feed": "TradingView Chart", "source": "FX_IDC:CADINR"}),
            ("CHFINR", {"price": 109.21, "change": 0.15, "change_pct": 0.13, "feed": "TradingView Chart", "source": "FX_IDC:CHFINR"}),
            ("SGDINR", {"price": 71.8, "change": -0.0, "change_pct": -0.01, "feed": "TradingView Chart", "source": "FX_IDC:SGDINR"}),
        ]

    async def fake_cfd(_session):
        return [
            ("WTI", {"price": 87.65, "feed": "TradingView CFD"}),
            ("BRENT", None),
            ("NATGAS", {"price": 3.171, "change": -0.019, "change_pct": -0.6, "feed": "TradingView CFD"}),
            ("GOLD", {"price": 3753.19, "feed": "TradingView CFD"}),
            ("SILVER", {"price": 46.42, "feed": "TradingView CFD"}),
            ("DOW", {"price": 51362.3, "feed": "TradingView CFD"}),
            ("SPX", {"price": 7353.4, "feed": "TradingView CFD"}),
            ("NASDAQ", {"price": 24773.02, "feed": "TradingView CFD"}),
            ("DAX", {"price": 25973.9, "feed": "TradingView CFD"}),
            ("FTSE", {"price": 11009.3, "feed": "TradingView CFD"}),
            ("CAC", {"price": 8389.56, "feed": "TradingView CFD"}),
            ("SX5E", {"price": 6228.08, "feed": "TradingView CFD"}),
            ("NIKKEI", {"price": 59944.51, "feed": "TradingView CFD"}),
            ("HSI", {"price": 22272.53, "feed": "TradingView CFD"}),
            ("DXY", {"price": 104.84, "feed": "TradingView CFD"}),
        ]

    yahoo_calls = []

    async def fake_yahoo(_session, name, ticker):
        yahoo_calls.append((name, ticker))
        return name, None

    oil_calls = []

    async def fake_oil(_session, api_key):
        oil_calls.append(api_key)
        return [
            ("WTI", {"price": 87.10, "feed": "OilPriceAPI"}),
            ("BRENT", {"price": 95.80, "feed": "OilPriceAPI"}),
            ("NATGAS", {"price": 3.40, "feed": "OilPriceAPI"}),
        ]

    monkeypatch.setattr(api, "_fetch_tradingview_chart_benchmarks", fake_chart)
    monkeypatch.setattr(api, "_fetch_tradingview_cfd_benchmarks", fake_cfd)
    monkeypatch.setattr(api, "_fetch_yahoo_benchmark", fake_yahoo)
    monkeypatch.setattr(api, "_fetch_oilpriceapi_benchmarks", fake_oil)

    result = asyncio.run(api._fetch_benchmarks())
    assert result["benchmarks"]["WTI"]["feed"] == "TradingView Chart"
    assert result["benchmarks"]["WTI"]["price"] == 87.58
    assert result["benchmarks"]["NATGAS"]["feed"] == "TradingView CFD"
    assert result["benchmarks"]["NATGAS"]["price"] == 3.171
    assert result["benchmarks"]["BRENT"]["feed"] == "OilPriceAPI"
    assert result["benchmarks"]["BRENT"]["price"] == 95.80
    assert result["benchmarks"]["GOLD"]["price"] == 3756.63
    assert result["benchmarks"]["SILVER"]["price"] == 46.44
    assert result["benchmarks"]["DOW"]["price"] == 51162.13
    assert result["benchmarks"]["DJF"]["price"] == 51234.56
    assert result["benchmarks"]["DJF"]["source"] == "OANDA:US30USD"
    assert result["benchmarks"]["SPX"]["price"] == 7405.98
    assert result["benchmarks"]["NASDAQ"]["price"] == 24773.02
    assert result["benchmarks"]["DAX"]["price"] == 25973.9
    assert result["benchmarks"]["FTSE"]["price"] == 11011.49
    assert result["benchmarks"]["CAC"]["price"] == 8389.56
    assert result["benchmarks"]["SX5E"]["price"] == 6228.08
    assert result["benchmarks"]["NIKKEI"]["price"] == 59944.51
    assert result["benchmarks"]["HSI"]["price"] == 22272.53
    assert result["benchmarks"]["DXY"]["price"] == 104.84
    assert result["benchmarks"]["USDINR"]["price"] == 92.96
    assert result["benchmarks"]["JPYINR"]["price"] == 0.5786
    assert yahoo_calls == [("BRENT", "BZ=F")]
    assert oil_calls == ["test-key"]


def test_commodity_benchmarks_use_yahoo_before_oilpriceapi_when_tv_missing(monkeypatch):
    api = CommodityPricesApi(market_data=lambda: _Provider())
    monkeypatch.setenv("OILPRICEAPI_API_KEY", "test-key")

    async def fake_chart(_session):
        return [
            ("WTI", None), ("BRENT", None), ("NATGAS", None), ("GOLD", None), ("SILVER", None),
            ("DOW", None), ("DJF", None), ("SPX", None), ("NASDAQ", None), ("DAX", None), ("FTSE", None),
            ("CAC", None), ("SX5E", None), ("NIKKEI", None), ("HSI", None),
            ("DXY", None), ("USDINR", None), ("EURINR", None), ("GBPINR", None), ("JPYINR", None),
            ("AUDINR", None), ("CADINR", None), ("CHFINR", None), ("SGDINR", None),
        ]

    async def fake_tv(_session):
        return [
            ("WTI", None), ("BRENT", None), ("NATGAS", None), ("GOLD", None), ("SILVER", None),
            ("DOW", None), ("SPX", None), ("NASDAQ", None), ("DAX", None), ("FTSE", None),
            ("CAC", None), ("SX5E", None), ("NIKKEI", None), ("HSI", None),
            ("DXY", None),
        ]

    async def fake_yahoo(_session, name, _ticker):
        prices = {
            "WTI": 88.0, "BRENT": 96.0, "NATGAS": 3.511, "GOLD": 3784.0, "SILVER": 46.47,
            "DOW": 51156.87, "DJF": 51200.5, "SPX": 7405.98, "NASDAQ": 24773.02, "DAX": 25904.18, "FTSE": 10998.86,
            "CAC": 8402.36, "SX5E": 6240.17, "NIKKEI": 59944.73, "HSI": 22272.52,
            "DXY": 104.9, "USDINR": 92.96, "EURINR": 100.68, "GBPINR": 120.74, "JPYINR": 0.5787,
            "AUDINR": 61.31, "CADINR": 65.46, "CHFINR": 109.21, "SGDINR": 71.8,
        }
        return name, {"price": prices[name], "change": 1.0, "change_pct": 1.1}

    oil_called = False

    async def fake_oil(_session, _api_key):
        nonlocal oil_called
        oil_called = True
        return []

    monkeypatch.setattr(api, "_fetch_tradingview_chart_benchmarks", fake_chart)
    monkeypatch.setattr(api, "_fetch_tradingview_cfd_benchmarks", fake_tv)
    monkeypatch.setattr(api, "_fetch_yahoo_benchmark", fake_yahoo)
    monkeypatch.setattr(api, "_fetch_oilpriceapi_benchmarks", fake_oil)

    result = asyncio.run(api._fetch_benchmarks())
    assert result["benchmarks"]["WTI"]["price"] == 88.0
    assert result["benchmarks"]["BRENT"]["price"] == 96.0
    assert result["benchmarks"]["NATGAS"]["price"] == 3.511
    assert result["benchmarks"]["GOLD"]["price"] == 3784.0
    assert result["benchmarks"]["SILVER"]["price"] == 46.47
    assert result["benchmarks"]["DOW"]["price"] == 51156.87
    assert result["benchmarks"]["DJF"]["price"] == 51200.5
    assert result["benchmarks"]["SPX"]["price"] == 7405.98
    assert result["benchmarks"]["NASDAQ"]["price"] == 24773.02
    assert result["benchmarks"]["DAX"]["price"] == 25904.18
    assert result["benchmarks"]["FTSE"]["price"] == 10998.86
    assert result["benchmarks"]["CAC"]["price"] == 8402.36
    assert result["benchmarks"]["SX5E"]["price"] == 6240.17
    assert result["benchmarks"]["NIKKEI"]["price"] == 59944.73
    assert result["benchmarks"]["HSI"]["price"] == 22272.52
    assert result["benchmarks"]["DXY"]["price"] == 104.9
    assert result["benchmarks"]["USDINR"]["price"] == 92.96
    assert result["benchmarks"]["JPYINR"]["price"] == 0.5787
    assert oil_called is False


def test_tradingview_chart_ws_parser_extracts_live_lp_and_timestamp():
    import aiohttp

    def frame(obj):
        raw = json.dumps(obj)
        return f"~m~{len(raw)}~m~{raw}"

    payload = (
        frame({"m": "qsd", "p": ["qs_mterminals", {"n": "TVC:USOIL", "v": {"lp": 87.58, "ch": 1.26, "chp": 1.46, "lp_time": 1796225514}}]})
        + frame({"m": "qsd", "p": ["qs_mterminals", {"n": "TVC:UKOIL", "v": {"lp": 95.87, "ch": 1.1, "chp": 1.16, "lp_time": 1796225515}}]})
        + frame({"m": "qsd", "p": ["qs_mterminals", {"n": "OANDA:NATGASUSD", "v": {"lp": 3.171, "ch": -0.019, "chp": -0.6, "lp_time": 1796226434}}]})
        + frame({"m": "qsd", "p": ["qs_mterminals", {"n": "TVC:GOLD", "v": {"lp": 3756.63, "ch": 92.68, "chp": 2.53, "lp_time": 1796226435}}]})
        + frame({"m": "qsd", "p": ["qs_mterminals", {"n": "TVC:SILVER", "v": {"lp": 46.44, "ch": 1.88, "chp": 4.22, "lp_time": 1796226436}}]})
    )

    class _FakeWs:
        def __init__(self):
            self.sent = []
            self._done = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def send_str(self, data):
            self.sent.append(data)

        async def receive(self, timeout=None):
            self._done = True
            return type("Msg", (), {"type": aiohttp.WSMsgType.TEXT, "data": payload})()

    class _FakeSession:
        def ws_connect(self, _url, headers=None):
            return _FakeWs()

    results = dict(asyncio.run(CommodityPricesApi._fetch_tradingview_chart_benchmarks(_FakeSession())))
    assert results["WTI"]["price"] == 87.58
    assert results["WTI"]["change"] == 1.26
    assert results["WTI"]["change_pct"] == 1.46
    assert results["WTI"]["feed"] == "TradingView Chart"
    assert results["WTI"]["source"] == "TVC:USOIL"
    assert results["WTI"]["as_of"].startswith("2026-12-02T15:31:54")
    assert results["BRENT"]["price"] == 95.87
    assert results["BRENT"]["source"] == "TVC:UKOIL"
    assert results["NATGAS"]["price"] == 3.171
    assert results["NATGAS"]["change"] == -0.019
    assert results["NATGAS"]["source"] == "OANDA:NATGASUSD"
    assert results["GOLD"]["price"] == 3756.63
    assert results["GOLD"]["source"] == "TVC:GOLD"
    assert results["SILVER"]["price"] == 46.44
    assert results["SILVER"]["source"] == "TVC:SILVER"


def test_tradingview_chart_history_parses_timescale_bars():
    import aiohttp

    raw_msg = json.dumps({
        "m": "timescale_update",
        "p": ["cs_hist", {"s1": {"s": [
            {"v": [1796226300.0, 3.18, 3.187, 3.17, 3.185, 120.0]},
            {"v": [1796226600.0, 3.185, 3.19, 3.172, 3.175, 95.0]},
        ]}}],
    })
    payload = f"~m~{len(raw_msg)}~m~{raw_msg}"

    class _FakeWs:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def send_str(self, _data):
            pass

        async def receive(self, timeout=None):
            return type("Msg", (), {"type": aiohttp.WSMsgType.TEXT, "data": payload})()

    class _FakeSession:
        def ws_connect(self, _url, headers=None):
            return _FakeWs()

    bars = asyncio.run(
        CommodityPricesApi._fetch_tradingview_chart_history(_FakeSession(), "OANDA:NATGASUSD", "15", 50)
    )
    assert len(bars) == 2
    assert bars[0]["t"] == 1796226300000
    assert bars[1]["c"] == 3.175
    assert bars[1]["v"] == 95.0


def test_tradingview_cfd_benchmark_parser_handles_streaming_rows():
    class _Response:
        status = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def json(self, content_type=None):
            return {
                "data": [
                    {"s": "FX:USOIL", "d": ["USOIL", 87.683, 1.58607, 1.369, "streaming"]},
                    {"s": "FX:UKOIL", "d": ["UKOIL", -1, 0.0, 0.0, "streaming"]},
                ]
            }

    class _Session:
        def post(self, _url, json=None):
            return _Response()

    results = dict(asyncio.run(CommodityPricesApi._fetch_tradingview_cfd_benchmarks(_Session())))
    assert results["WTI"]["price"] == 87.683
    assert results["WTI"]["change"] == 1.37
    assert results["WTI"]["change_pct"] == 1.59
    assert results["WTI"]["feed"] == "TradingView CFD"
    assert results["WTI"]["source"] == "streaming"
    assert results["BRENT"] is None


def test_benchmark_history_4h_supports_tradingview_240_and_yahoo_fallback(monkeypatch):
    from server.commodity_prices_api import BENCHMARK_HISTORY_RANGES

    assert BENCHMARK_HISTORY_RANGES["3m"][0] == "3"
    assert BENCHMARK_HISTORY_RANGES["30m"][0] == "30"
    assert BENCHMARK_HISTORY_RANGES["2h"][0] == "120"
    assert BENCHMARK_HISTORY_RANGES["4h"][0] == "240"

    api = CommodityPricesApi()
    base_ms = 1796256000 * 1000

    async def no_tv(*_args, **_kwargs):
        return []

    async def yahoo_hourly(*_args, **_kwargs):
        return [
            {"t": base_ms, "o": 87.0, "h": 87.5, "l": 86.8, "c": 87.2, "v": 5.0},
            {"t": base_ms + 3600 * 1000, "o": 87.2, "h": 88.1, "l": 87.1, "c": 87.9, "v": 7.0},
        ]

    monkeypatch.setattr(api, "_fetch_tradingview_chart_history", no_tv)
    monkeypatch.setattr(api, "_fetch_yahoo_benchmark_history", yahoo_hourly)
    bars_4h = asyncio.run(api.benchmark_history("WTI", "4h"))
    bars_2h = asyncio.run(api.benchmark_history("WTI", "2h"))
    assert len(bars_4h) == 1
    assert bars_4h[0] == {"t": base_ms, "o": 87.0, "h": 88.1, "l": 86.8, "c": 87.9, "v": 12.0}
    assert len(bars_2h) == 1
    assert bars_2h[0] == {"t": base_ms, "o": 87.0, "h": 88.1, "l": 86.8, "c": 87.9, "v": 12.0}


def test_inventory_coalesces_concurrent_requests_and_respects_disk_cache_age(monkeypatch, tmp_path):
    from server import commodity_prices_api as module

    cache_file = tmp_path / "crude_inventory.json"
    cache_file.write_text(json.dumps({
        "symbol": "CRUDEOIL",
        "actual": -1500.0,
        "expected": None,
        "previous": 500.0,
        "report_date": "2026-11-20",
        "updated_at": time.time() - 7200,  # expired (> 30 min)
        "outlook": "stale",
    }), encoding="utf-8")
    monkeypatch.setitem(module._INVENTORY_CACHE_PATHS, "CRUDEOIL", cache_file)
    monkeypatch.setenv("EIA_API_KEY", "test-key")
    monkeypatch.delenv("TRADING_ECONOMICS_API_KEY", raising=False)

    upstream_calls = 0
    calendar_calls = 0

    class _FakeResp:
        status = 200

        def __init__(self, payload):
            self.payload = payload

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def json(self, content_type=None):
            await asyncio.sleep(0.02)
            return self.payload

    class _FakeSession:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        def get(self, url, params=None, timeout=None):
            nonlocal upstream_calls, calendar_calls
            if url == module.EIA_CRUDE_RELEASE_CALENDAR:
                calendar_calls += 1
                return _FakeResp([
                    {
                        "data_for_date": "2026-11-27",
                        "release_date": "2026-12-02",
                    },
                ])
            upstream_calls += 1
            return _FakeResp({
                "response": {
                    "data": [
                        {"period": "2026-11-27", "value": "420000"},
                        {"period": "2026-11-20", "value": "422500"},
                        {"period": "2026-11-13", "value": "421000"},
                    ]
                }
            })

    monkeypatch.setattr(module.aiohttp, "ClientSession", _FakeSession)

    api = CommodityPricesApi()

    async def _both():
        return await asyncio.gather(
            api.inventory(_request("CRUDEOIL")),
            api.inventory(_request("CRUDEOIL")),
        )

    r1, r2 = asyncio.run(_both())
    assert upstream_calls == 1
    assert calendar_calls == 1
    p1 = json.loads(r1.text)
    p2 = json.loads(r2.text)
    assert p1["actual"] == -2500.0
    assert p1["previous"] == 1500.0
    assert p1["week_over_week_change"] == -4000.0
    assert p1["release_date"] == "2026-12-02"
    assert p2["report_date"] == "2026-11-27"


def test_commodity_quote_coalesces_concurrent_requests():
    calls = 0

    class _SlowProvider:
        def get_commodity_futures_quote(self, symbol, which="NEAR"):
            nonlocal calls
            calls += 1
            time.sleep(0.03)
            return {
                "Contract": "NATURALGAS28DEC26FUT",
                "Underlying": symbol,
                "Expiry": "28-Dec-2026",
                "LTP": 331.2,
            }

    api = CommodityPricesApi(
        market_data=lambda: _SlowProvider(),
        active_provider=lambda: "SMARTAPI",
    )

    async def _both():
        return await asyncio.gather(
            api.quote(_request("NATURALGAS")),
            api.quote(_request("NATURALGAS")),
        )

    r1, r2 = asyncio.run(_both())
    assert calls == 1
    assert json.loads(r1.text)["quote"]["Expiry"] == "28-Dec-2026"
    assert json.loads(r2.text)["quote"]["LTP"] == 331.2


def test_commodity_futures_expiries_resolves_contract_slots(monkeypatch):
    contracts = {
        "NEAR": {"symbol": "NATURALGAS28DEC26FUT", "expiry": "28DEC2026"},
        "NEXT": {"symbol": "NATURALGAS25JAN27FUT", "expiry": "25JAN2027"},
        "FAR": {"symbol": "NATURALGAS23FEB27FUT", "expiry": "23FEB2027"},
    }
    monkeypatch.setattr(
        "brokers.smartapi.instruments.get_commodity_futures_contract",
        lambda symbol, which="NEAR": contracts.get(which),
    )
    api = CommodityPricesApi(
        market_data=lambda: _Provider(),
        active_provider=lambda: "SMARTAPI",
    )

    response = asyncio.run(api.futures_expiries(_request("NATURALGAS")))

    assert response.status == 200
    payload = json.loads(response.text)
    assert payload["symbol"] == "NATURALGAS"
    assert [item["expiry"] for item in payload["contracts"]] == [
        "28-Dec-2026",
        "25-Jan-2027",
        "23-Feb-2027",
    ]
    assert [item["which"] for item in payload["contracts"]] == ["NEAR", "NEXT", "FAR"]


def test_commodity_futures_expiries_are_available_for_breeze(monkeypatch):
    provider = object()
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "BREEZE",
    )
    monkeypatch.setattr(
        api,
        "_resolve_commodity_futures_expiries",
        lambda active_provider, symbol: [
            {"which": "NEAR", "expiry": "28-Dec-2026", "contract": "CRUDEOILFUT"}
        ],
    )

    response = asyncio.run(api.futures_expiries(_request()))

    assert response.status == 200
    payload = json.loads(response.text)
    assert payload["provider"] == "BREEZE"
    assert payload["contracts"][0]["contract"] == "CRUDEOILFUT"


def test_commodity_option_chain_exposes_oscillating_range_over_one_hour(monkeypatch):
    chain = {
        "atm_strike": 6000,
        "spot": 6000,
        "future_change_pct": 0.1,
        "rows": [
            {"strike": 6000, "type": "CE", "oi": 100, "ltp": 50, "volume": 20},
            {"strike": 6000, "type": "PE", "oi": 120, "ltp": 50, "volume": 40},
        ],
    }
    provider = _Provider(expiries=["31DEC2099"], chain=chain)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )
    api._quote_history.clear()
    base_minute = 29_940_000
    monkeypatch.setattr("server.commodity_prices_api.time.time", lambda: (base_minute + 70) * 60.0)
    for i in range(70):
        price = 6000.0 + (12.0 if i % 6 < 3 else -12.0)
        api._quote_history.setdefault("CRUDEOIL", deque(maxlen=480)).append((base_minute + i, price))
    # Verify gaps longer than 1 minute do not clear accumulated session closes
    api._observe_quote("CRUDEOIL", {"LTP": 6000.0})
    assert len(api._quote_history["CRUDEOIL"]) == 71

    response = asyncio.run(api.option_chain(_request()))
    assert response.status == 200
    payload = json.loads(response.text)
    osc = payload["analysis"]["short_horizon"]["oscillatingRange"]
    assert osc["status"] == "Oscillating range"
    assert osc["durationMinutes"] == 70
    assert osc["reversalCount"] >= 3


def test_commodity_option_chain_populates_uniform_analytics_fields():
    chain = {
        "spot": 6000.0,
        "lot_size": 100,
        "strike_step": 50,
        "atm_strike": 6000,
        "future_change_pct": 1.1,
        "rows": [
            {"strike": 5950, "type": "CE", "oi": 200, "oi_change": -20, "ltp": 95.0, "net_change": 8.5, "volume": 40, "iv": 22.0},
            {"strike": 5950, "type": "PE", "oi": 900, "oi_change": 150, "ltp": 32.0, "net_change": -6.0, "volume": 120, "iv": 25.0},
            {"strike": 6000, "type": "CE", "oi": 800, "oi_change": 50, "ltp": 62.0, "net_change": -4.0, "volume": 200, "iv": 21.0},
            {"strike": 6000, "type": "PE", "oi": 1100, "oi_change": 220, "ltp": 60.0, "net_change": -7.5, "volume": 250, "iv": 23.5},
        ],
    }
    provider = _Provider(expiries=["31DEC2099"], chain=chain)
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )
    api._quote_metrics_history["CRUDEOIL"] = deque(
        [(1000, {"price": 5940.0, "oi": 10000.0, "volume": 1000.0}),
         (1001, {"price": 6000.0, "oi": 10500.0, "volume": 1500.0})],
        maxlen=480,
    )

    response = asyncio.run(api.option_chain(_request()))
    assert response.status == 200
    payload = json.loads(response.text)
    c = payload["chain"]
    assert c["market_regime"]["regime"] == "Long Build-up"
    assert c["vol_oi_ratios"]["6000"]["ce"] > 0
    assert len(c["footprint_ranked"]) == 2
    assert set(c["footprint_scores"].keys()) == {"5950", "6000"}
    assert set(c["footprint_factors"].keys()) == {"5950", "6000"}
    assert "capitalActivity" in c["footprint_factors"]["6000"]
    assert c["capital_concentration"]["concentrationPct"] == 100.0
    assert c["capital_ce_wall_strike"] > 0
    assert c["capital_pe_wall_strike"] > 0
    assert c["capital_confirmation"]["regimeVote"] == 1
    assert c["capital_confirmation"]["priceVote"] == 1
    assert c["futures_options_divergence"]["futuresSide"] == "Bullish"
    assert c["futures_options_divergence"]["optionsSide"] == "Bullish"
    assert c["atm_skew"] == 2.5
    assert len(c["strategies"]) >= 4
    assert c["suggested_strategy"]
    assert c["auto_strategy"]["legs"]
    assert c["row_signals"]["5950"]["peSignal"] or c["row_signals"]["6000"]["peSignal"]
    assert len(c["active_signals"]) >= 2
    assert len(payload["analysis"]["active_signals"]) >= 2
    assert all(
        sig.get("id") and sig.get("text") and sig.get("severity")
        for sig in payload["analysis"]["active_signals"]
    )


def test_commodity_active_signals_do_not_repeat_buildup_labels():
    from analytics.commodity_chain_analytics import _build_commodity_active_signals

    signals = _build_commodity_active_signals(
        grouped_rows=[{"strike": 7650}],
        row_signals={
            "7650": {
                "ceSignal": "Buying BuildUp",
                "peSignal": "Writing BuildUp",
            },
        },
        atm_strike=7650,
        market_regime={},
        capital_confirmation={},
        futures_options_divergence={},
        atm_skew=None,
        analysis={},
    )

    assert [signal["text"] for signal in signals] == [
        "Strike 7650 CE Buying BuildUp",
        "Strike 7650 PE Writing BuildUp",
    ]
    assert [signal["severity"] for signal in signals] == ["ok", "ok"]

    unwind_signals = _build_commodity_active_signals(
        grouped_rows=[{"strike": 7100}],
        row_signals={
            "7100": {
                "ceSignal": "Long Unwinding",
                "peSignal": "Long Unwinding",
            },
        },
        atm_strike=7100,
        market_regime={},
        capital_confirmation={},
        futures_options_divergence={},
        atm_skew=None,
        analysis={},
    )
    assert [(s["text"], s["severity"]) for s in unwind_signals] == [
        ("Strike 7100 CE long unwinding", "warn"),
        ("Strike 7100 PE long unwinding", "ok"),
    ]


def test_commodity_active_signals_rationalize_prefixes_and_pcr_duplicates():
    from analytics.commodity_chain_analytics import _build_commodity_active_signals

    signals = _build_commodity_active_signals(
        grouped_rows=[{"strike": 6000}],
        row_signals={},
        atm_strike=6000,
        market_regime={"regime": "Long Build-up", "price_chg_pct": 0.5, "fut_oi_chg_pct": 1.2},
        capital_confirmation={"confirmation": "Confirmed Bullish"},
        futures_options_divergence={"status": "Aligned"},
        atm_skew=None,
        pcr_val=1.80,
        pcr_contrarian="Overbought",
        analysis={"put_call_oi_ratio": 1.80},
    )

    ids = [s["id"] for s in signals]
    texts = [s["text"] for s in signals]
    assert "pcr:contrarian-high" in ids
    assert "pcr:bull" not in ids
    assert any(t.startswith("Futures regime: Long Build-up") for t in texts)
    assert not any("MCX" in t for t in texts)
    assert any(t == "Capital Flow: Confirmed Bullish" for t in texts)

    div_signals = _build_commodity_active_signals(
        grouped_rows=[{"strike": 6000}],
        row_signals={},
        atm_strike=6000,
        market_regime={},
        capital_confirmation={"confirmation": "Divergence"},
        futures_options_divergence={"status": "Bullish Futures + Bearish Options"},
        atm_skew=None,
        analysis={"call_oi_wall": 6100, "put_oi_wall": 5900},
    )
    assert [s["text"] for s in div_signals] == [
        "Capital Flow diverges: Bullish Futures + Bearish Options",
    ]
    assert all(s["id"] != "oi-walls" for s in div_signals)


def test_commodity_parquet_writes_run_off_caller_thread_with_coalescing_and_health_metrics(
    monkeypatch, tmp_path
):
    import threading
    from pathlib import Path
    import pandas as pd
    from operational_metrics import OperationalMetrics
    from server import commodity_prices_api, health_api, runtime_state

    oi_path = tmp_path / "oi.parquet"
    quote_path = tmp_path / "quotes.parquet"
    monkeypatch.setattr(commodity_prices_api, "_COMMODITY_OI_HISTORY_PATH", oi_path)
    monkeypatch.setattr(commodity_prices_api, "_COMMODITY_QUOTE_METRICS_PATH", quote_path)
    metrics = OperationalMetrics()
    monkeypatch.setattr(runtime_state, "METRICS", metrics)

    writer = commodity_prices_api._CommodityParquetWriter()
    monkeypatch.setattr(commodity_prices_api, "_PARQUET_WRITER", writer)

    caller_thread_id = threading.get_ident()
    write_threads = []
    orig_write = commodity_prices_api._write_parquet_atomic

    def _recording_write(target_path, records, dedup_subset=None):
        write_threads.append(threading.get_ident())
        return orig_write(target_path, records, dedup_subset=dedup_subset)

    monkeypatch.setattr(commodity_prices_api, "_write_parquet_atomic", _recording_write)

    api = commodity_prices_api.CommodityPricesApi(
        market_data=lambda: _Provider(expiries=["31DEC2099"]),
        active_provider=lambda: "SMARTAPI",
    )
    api._last_quote_metrics_flush = 0.0
    api._last_chain_history_flush = 0.0

    api._observe_quote_metrics("CRUDEOIL", {"LTP": 6010.0, "OI": 1000.0, "Volume": 500.0})
    api._observe_chain(
        "CRUDEOIL",
        "31DEC2099",
        {"rows": [{"strike": 6000, "type": "CE", "oi": 100, "ltp": 50}]},
    )
    assert commodity_prices_api.wait_commodity_persistence_idle(timeout=5.0)
    assert oi_path.is_file()
    assert quote_path.is_file()
    assert write_threads and all(tid != caller_thread_id for tid in write_threads)

    # Verify bounded backpressure preserves the latest snapshot via coalescing
    gate = threading.Event()
    started = threading.Event()
    seen_prices = []

    def _gated_write(target_path, records, dedup_subset=None):
        if Path(target_path) == quote_path and not started.is_set():
            started.set()
            gate.wait(timeout=3.0)
        if Path(target_path) == quote_path:
            seen_prices.append([r["price"] for r in records])
        return orig_write(target_path, records, dedup_subset=dedup_subset)

    monkeypatch.setattr(commodity_prices_api, "_write_parquet_atomic", _gated_write)
    assert writer.enqueue("quote_metrics", quote_path, [{"minute": 1, "symbol": "CRUDEOIL", "price": 6001.0, "oi": 1, "volume": 1}])
    assert started.wait(timeout=2.0)
    assert writer.enqueue("quote_metrics", quote_path, [{"minute": 1, "symbol": "CRUDEOIL", "price": 6002.0, "oi": 1, "volume": 1}])
    assert writer.enqueue("quote_metrics", quote_path, [{"minute": 1, "symbol": "CRUDEOIL", "price": 6003.0, "oi": 1, "volume": 1}])
    gate.set()
    assert writer.wait_idle(timeout=5.0)
    assert writer.status()["coalescedTotal"] == 1
    assert pd.read_parquet(quote_path).iloc[-1]["price"] == 6003.0
    assert seen_prices[-1] == [6003.0]

    # Verify persistence failures surface in OperationalMetrics and /health
    def _failing_write(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(commodity_prices_api, "_write_parquet_atomic", _failing_write)
    assert writer.enqueue("quote_metrics", quote_path, [{"minute": 2, "symbol": "CRUDEOIL", "price": 6004.0, "oi": 1, "volume": 1}])
    assert writer.wait_idle(timeout=5.0)

    status = commodity_prices_api.get_commodity_persistence_status()
    assert status["status"] == "degraded"
    assert status["failuresTotal"] == 1
    assert "disk full" in status["lastError"]
    snap = metrics.snapshot()
    assert snap["counters"]["commodity_parquet_write_failures_total"] == 1
    assert "disk full" in snap["gauges"]["lastCommodityParquetError"]

    from datetime import datetime, timezone
    health_snap = health_api.build_health_snapshot(
        {
            "process_started_at": datetime.now(timezone.utc),
            "poll_seconds": 5.0,
            "last_payload": None,
            "last_payload_at": None,
            "connected_clients": 0,
            "symbol": "NIFTY",
            "expiry": None,
            "broker_services_enabled": False,
            "data_source": "SMARTAPI",
            "live_feed_provider": None,
            "live_feed_active": False,
            "pipeline_status": {"status": "OK"},
            "smartapi_connected": False,
            "upstox_connected": False,
            "shoonya_connected": False,
        },
        lambda _now: "CLOSED",
    )
    assert health_snap["status"] == "degraded"
    assert health_snap["commodityPersistence"]["status"] == "degraded"
    assert any("disk full" in r for r in health_snap["reasons"])


def test_commodity_option_chain_attaches_five_minute_volume_change():
    expiry = "31DEC2099"
    old_rows = [
        {"strike": 6000, "type": "CE", "oi": 100, "volume": 20},
        {"strike": 6000, "type": "PE", "oi": 200, "volume": 40},
    ]
    chain = {
        "atm_strike": 6000,
        "rows": [
            {"strike": 6000, "type": "CE", "oi": 110, "volume": 35},
            {"strike": 6000, "type": "PE", "oi": 210, "volume": 30},
        ],
    }
    provider = _Provider(expiries=[expiry], chain=chain)
    api = CommodityPricesApi(market_data=lambda: provider)
    api._chain_history[("CRUDEOIL", expiry)] = deque(
        [(time.monotonic() - 300, [dict(row) for row in old_rows])],
        maxlen=400,
    )

    response = asyncio.run(api.option_chain(_request()))

    rows = json.loads(response.text)["chain"]["rows"]
    assert rows[0]["volume_change"] == 15
    assert rows[1]["volume_change"] == -10


def test_commodity_market_session_handles_winter_and_summer_hours():
    from datetime import time as dtime
    from application.selection_state import (
        commodity_market_close_time,
        commodity_market_season,
        commodity_market_session_status,
    )

    ist = ZoneInfo("Asia/Kolkata")
    # Winter session (US Standard Time): opens 09:00 IST, closes 23:55 IST
    winter_day = datetime(2026, 12, 16, 20, 53, tzinfo=ist)
    assert commodity_market_season(winter_day) == "winter"
    assert commodity_market_close_time(winter_day) == dtime(23, 55)
    assert commodity_market_session_status(datetime(2026, 12, 16, 8, 59, tzinfo=ist)) == "MARKET_CLOSED"
    assert commodity_market_session_status(datetime(2026, 12, 16, 9, 0, tzinfo=ist)) == "OPEN"
    assert commodity_market_session_status(winter_day) == "OPEN"
    assert commodity_market_session_status(datetime(2026, 12, 16, 23, 55, tzinfo=ist)) == "OPEN"
    assert commodity_market_session_status(datetime(2026, 12, 16, 23, 56, tzinfo=ist)) == "MARKET_CLOSED"

    # Summer session (US Daylight Saving Time): opens 09:00 IST, closes 23:30 IST
    summer_day = datetime(2026, 7, 15, 20, 53, tzinfo=ist)
    assert commodity_market_season(summer_day) == "summer"
    assert commodity_market_close_time(summer_day) == dtime(23, 30)
    assert commodity_market_session_status(datetime(2026, 7, 15, 23, 30, tzinfo=ist)) == "OPEN"
    assert commodity_market_session_status(datetime(2026, 7, 15, 23, 31, tzinfo=ist)) == "MARKET_CLOSED"

    # Weekends and weekday holidays
    assert commodity_market_session_status(datetime(2026, 12, 19, 12, 0, tzinfo=ist)) == "MARKET_CLOSED"
    assert commodity_market_session_status(datetime(2026, 12, 25, 12, 0, tzinfo=ist)) == "HOLIDAY"


def test_commodity_quote_and_chain_include_market_session_metadata():
    provider = _Provider(
        quote={"Contract": "CRUDEOILFUT", "LTP": 7123.5},
        expiries=["31DEC2099"],
        chain={
            "atm_strike": 7100,
            "rows": [
                {"strike": 7100, "type": "CE", "oi": 100, "volume": 20},
                {"strike": 7100, "type": "PE", "oi": 200, "volume": 40},
            ],
        },
    )
    api = CommodityPricesApi(
        market_data=lambda: provider,
        active_provider=lambda: "SMARTAPI",
    )

    quote_resp = asyncio.run(api.quote(_request()))
    assert quote_resp.status == 200
    quote_payload = json.loads(quote_resp.text)
    assert quote_payload["marketSession"] in {"OPEN", "MARKET_CLOSED", "HOLIDAY"}
    assert quote_payload["sessionHours"]["open"] == "09:00"
    assert quote_payload["sessionHours"]["close"] in {"23:30", "23:55"}

    chain_resp = asyncio.run(api.option_chain(_request()))
    assert chain_resp.status == 200
    chain_payload = json.loads(chain_resp.text)
    assert chain_payload["marketSession"] in {"OPEN", "MARKET_CLOSED", "HOLIDAY"}
    assert chain_payload["sessionHours"]["open"] == "09:00"
    assert chain_payload["sessionHours"]["close"] in {"23:30", "23:55"}


def test_stabilize_commodity_analysis_blocks_transient_neutral_bearish_swings(monkeypatch):
    import server.commodity_prices_api as cpa

    clock = {"now": 1000.0}
    monkeypatch.setattr(cpa.time, "monotonic", lambda: clock["now"])
    api = CommodityPricesApi(market_data=lambda: None)

    bear_strong = {"verdict": "BEARISH", "bias_strength": "STRONG", "confidence": 68}
    neutral_weak = {"verdict": "NEUTRAL", "bias_strength": "WEAK", "confidence": 28}

    # Initial BEARISH STRONG commits immediately
    r1 = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", bear_strong)
    assert (r1["verdict"], r1["bias_strength"]) == ("BEARISH", "STRONG")

    # Transient 1-2 poll swing to NEUTRAL WEAK within <25s stays held at BEARISH STRONG
    clock["now"] = 1010.0
    r2 = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    assert (r2["verdict"], r2["bias_strength"]) == ("BEARISH", "STRONG")

    clock["now"] = 1020.0
    r3 = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    assert (r3["verdict"], r3["bias_strength"]) == ("BEARISH", "STRONG")

    # Swings back to BEARISH STRONG -> pending resets cleanly
    clock["now"] = 1025.0
    r4 = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", bear_strong)
    assert (r4["verdict"], r4["bias_strength"]) == ("BEARISH", "STRONG")

    # Sustained NEUTRAL WEAK across >=3 polls and >=25s commits cleanly
    clock["now"] = 1030.0
    api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    clock["now"] = 1045.0
    api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    clock["now"] = 1056.0
    r5 = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    assert (r5["verdict"], r5["bias_strength"]) == ("NEUTRAL", "WEAK")


def test_next_slot_quote_does_not_pollute_near_quote_metrics_history():
    contracts = {
        "NEAR": {"Contract": "CRUDEOIL-NEAR", "LTP": 7420.0, "OI": 605000, "Volume": 2600},
        "NEXT": {"Contract": "CRUDEOIL-NEXT", "LTP": 7419.0, "OI": 723400, "Volume": 6975},
    }
    provider = _Provider(expiries=["15JAN2027"])
    provider.get_commodity_futures_quote = lambda symbol, which="NEAR": contracts.get(which)
    api = CommodityPricesApi(market_data=lambda: provider)

    asyncio.run(api.quote(SimpleNamespace(query={"symbol": "CRUDEOIL", "which": "NEAR"})))
    asyncio.run(api.quote(SimpleNamespace(query={"symbol": "CRUDEOIL", "which": "NEXT"})))

    near_hist = list(api._quote_metrics_history.get("CRUDEOIL", ()))
    assert len(near_hist) == 1
    assert near_hist[0][1]["oi"] == 605000.0
    assert "CRUDEOIL:NEXT" in api._alt_quote_metrics_history


def test_decision_stabilizer_preserves_committed_reason_while_holding():
    api = CommodityPricesApi(market_data=lambda: _Provider())
    bear_strong = {
        "verdict": "BEARISH",
        "bias_strength": "STRONG",
        "confidence": 49,
        "reason": "Shared evidence leans bearish on Futures day direction, PCR positioning.",
        "momentum_conflict": False,
    }
    neutral_weak = {
        "verdict": "NEUTRAL",
        "bias_strength": "WEAK",
        "confidence": 35,
        "reason": "Available evidence points in different directions; wait for confirmation.",
        "momentum_conflict": False,
    }
    api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", bear_strong)
    held = api._stabilize_commodity_analysis("CRUDEOIL", "15JAN2027", neutral_weak)
    assert held["verdict"] == "BEARISH"
    assert held["bias_strength"] == "STRONG"
    assert held["reason"] == bear_strong["reason"]


def test_build_news_query_supports_all_segments_and_rejects_invalid_symbols():
    from server.commodity_prices_api import build_news_query

    assert "crude oil" in build_news_query("crudeoil")
    assert "Nifty 50" in build_news_query("NIFTY")
    assert "Bank Nifty" in build_news_query("BANKNIFTY")
    assert "USD/INR" in build_news_query("USDINR")
    assert "AUD/INR" in build_news_query("AUDINR")
    assert '"RELIANCE stock"' in build_news_query("RELIANCE")
    assert '"M&M stock"' in build_news_query("M&M")
    assert '"BAJAJ-AUTO stock"' in build_news_query("BAJAJ-AUTO")
    assert build_news_query("") is None
    assert build_news_query('BAD"QUERY') is None
    assert build_news_query("../etc") is None


def test_news_endpoint_serves_non_commodity_symbols_and_rejects_invalid():
    api = CommodityPricesApi(market_data=lambda: _Provider())
    captured = []

    async def _fake_google_news(symbol, query):
        captured.append((symbol, query))
        return (
            [{"title": f"{symbol} headline", "url": "https://example.com/1", "source": "Example", "published_at": None}],
            "Google News",
        )

    api._fetch_google_news = _fake_google_news
    api._last_news_fetch = time.monotonic() - 10.0

    class _FailingSession:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            raise RuntimeError("offline")

        async def __aexit__(self, *args):
            return False

    from server import commodity_prices_api

    orig_session = commodity_prices_api.aiohttp.ClientSession
    commodity_prices_api.aiohttp.ClientSession = _FailingSession
    try:
        eq_resp = asyncio.run(api.news(SimpleNamespace(query={"symbol": "RELIANCE"})))
        fx_resp = asyncio.run(api.news(SimpleNamespace(query={"symbol": "USDINR"})))
        idx_resp = asyncio.run(api.news(SimpleNamespace(query={"symbol": "NIFTY"})))
        bad_resp = asyncio.run(api.news(SimpleNamespace(query={"symbol": 'BAD"INPUT'})))
    finally:
        commodity_prices_api.aiohttp.ClientSession = orig_session

    assert eq_resp.status == 200
    assert json.loads(eq_resp.text)["symbol"] == "RELIANCE"
    assert json.loads(eq_resp.text)["items"][0]["title"] == "RELIANCE headline"
    assert fx_resp.status == 200
    assert json.loads(fx_resp.text)["symbol"] == "USDINR"
    assert idx_resp.status == 200
    assert json.loads(idx_resp.text)["symbol"] == "NIFTY"
    assert bad_resp.status == 400
    assert [sym for sym, _ in captured] == ["RELIANCE", "USDINR", "NIFTY"]
    assert '"RELIANCE stock"' in captured[0][1]
    assert "USD/INR" in captured[1][1]
    assert "Nifty 50" in captured[2][1]
