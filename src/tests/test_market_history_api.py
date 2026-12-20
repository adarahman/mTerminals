import asyncio
import json
from types import SimpleNamespace

from server.market_history_api import MarketHistoryApi


def _response_json(response):
    return json.loads(response.text)


def test_cash_history_uses_public_cache_when_broker_services_are_enabled():
    broker_calls = []
    public_calls = []
    api = MarketHistoryApi(
        state=lambda: {
            "symbol": "NIFTY",
            "broker_services_enabled": True,
            "index_tokens": {"NIFTY": {"exchange": "NSE", "token": "999"}},
        },
        get_candle_data=lambda *_args: broker_calls.append("spot") or [],
        get_index_candles=lambda *_args: broker_calls.append("history") or [],
        public_history=lambda *args, **kwargs: public_calls.append((args, kwargs))
        or [{"t": 1, "o": 2, "h": 3, "l": 1, "c": 2, "v": 4}],
    )
    request = SimpleNamespace(
        query={"symbol": "NIFTY", "range": "1m", "instrument": "INDEX"}
    )

    response = asyncio.run(api.history(request))

    assert broker_calls == []
    assert public_calls
    assert _response_json(response)[0]["c"] == 2
    assert response.headers["X-MTerminals-History-Source"] == "public-cache"


def test_contract_history_keeps_authorized_broker_path(monkeypatch):
    from brokers.smartapi import history

    broker_calls = []
    monkeypatch.setattr(history, "get_future_slot_candles",
                        lambda *args: broker_calls.append("history") or [])
    api = MarketHistoryApi(
        state=lambda: {
            "symbol": "NIFTY",
            "broker_services_enabled": True,
            "index_tokens": {"NIFTY": {"exchange": "NSE", "token": "999"}},
        },
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: broker_calls.append("history") or [],
        public_history=lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("public history must not serve futures")
        ),
    )
    request = SimpleNamespace(
        query={"symbol": "NIFTY", "range": "1d", "instrument": "FUT"}
    )

    response = asyncio.run(api.history(request))

    assert broker_calls == ["history"]
    assert _response_json(response) == []


def test_mcx_futures_history_uses_exact_expiry_and_isolated_cache():
    history_calls = []

    def get_commodity_candles(symbol, expiry, interval, fromdate, todate):
        history_calls.append((symbol, expiry, interval, fromdate, todate))
        return [{
            "timestamp": "2026-11-20T09:00:00",
            "open": 100, "high": 105, "low": 99, "close": 104, "volume": 10,
        }]

    api = MarketHistoryApi(
        state=lambda: {
            "symbol": "NIFTY",
            "broker_services_enabled": True,
            "index_tokens": {},
        },
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        get_commodity_candles=get_commodity_candles,
    )
    request = SimpleNamespace(query={
        "symbol": "CRUDEOIL",
        "range": "1m",
        "instrument": "MCX_FUT",
        "expiry": "31-DEC-2026",
    })

    response = asyncio.run(api.history(request))
    next_expiry_response = asyncio.run(api.history(SimpleNamespace(query={
        **request.query,
        "expiry": "29-JAN-2027",
    })))

    assert response.status == 200
    assert response.headers["X-MTerminals-Instrument"] == "MCX_FUT"
    assert _response_json(response)[0]["c"] == 104
    assert _response_json(next_expiry_response)[0]["c"] == 104
    assert [call[:3] for call in history_calls] == [
        ("CRUDEOIL", "31-DEC-2026", "ONE_MINUTE"),
        ("CRUDEOIL", "29-JAN-2027", "ONE_MINUTE"),
    ]


def test_benchmark_history_routes_to_benchmark_loader():
    calls = []

    async def fake_benchmark(symbol, range_key):
        calls.append((symbol, range_key))
        return [{"t": 1796226000000, "o": 3.17, "h": 3.19, "l": 3.16, "c": 3.175, "v": 100.0}]

    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": False, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        benchmark_history=fake_benchmark,
    )
    response = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "NATGAS", "range": "5m", "instrument": "BENCHMARK",
    })))
    assert response.status == 200
    assert response.headers["X-MTerminals-History-Source"] == "benchmark"
    assert response.headers["X-MTerminals-Instrument"] == "BENCHMARK"
    assert calls == [("NATGAS", "5m")]
    assert _response_json(response)[0]["c"] == 3.175


def test_4h_range_resamples_hourly_bars_into_four_hour_candles():
    base_ms = 1796256000 * 1000  # exact 4h epoch boundary (multiples of 14400s)
    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": False, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        public_history=lambda *_args, **_kwargs: [
            {"t": base_ms, "o": 100.0, "h": 103.0, "l": 99.0, "c": 102.0, "v": 10.0},
            {"t": base_ms + 3600 * 1000, "o": 102.0, "h": 108.0, "l": 101.0, "c": 105.0, "v": 25.0},
            {"t": base_ms + 4 * 3600 * 1000, "o": 105.0, "h": 107.0, "l": 104.0, "c": 106.0, "v": 15.0},
        ],
    )
    response = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "NIFTY", "range": "4h", "instrument": "EQ",
    })))
    assert response.status == 200
    rows = _response_json(response)
    assert len(rows) == 2
    assert rows[0] == {
        "t": base_ms,
        "o": 100.0,
        "h": 108.0,
        "l": 99.0,
        "c": 105.0,
        "v": 35.0,
    }
    assert rows[1]["t"] == base_ms + 4 * 3600 * 1000


def test_1h_range_aligns_nse_hourly_bars_and_folds_partial_snapshots():
    from datetime import datetime, timezone, timedelta

    ist = timezone(timedelta(hours=5, minutes=30))
    t_0915 = int(datetime(2026, 12, 4, 9, 15, tzinfo=ist).timestamp() * 1000)
    t_0919 = int(datetime(2026, 12, 4, 9, 19, tzinfo=ist).timestamp() * 1000)
    t_1015 = int(datetime(2026, 12, 4, 10, 15, tzinfo=ist).timestamp() * 1000)
    t_1515 = int(datetime(2026, 12, 4, 15, 15, tzinfo=ist).timestamp() * 1000)
    t_1530 = int(datetime(2026, 12, 4, 15, 30, tzinfo=ist).timestamp() * 1000)

    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": False, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        public_history=lambda *_args, **_kwargs: [
            {"t": t_0915, "o": 100.0, "h": 105.0, "l": 98.0, "c": 102.0, "v": 10.0},
            {"t": t_0919, "o": 101.0, "h": 101.0, "l": 101.0, "c": 101.0, "v": None},
            {"t": t_1015, "o": 103.0, "h": 109.0, "l": 102.0, "c": 108.0, "v": 20.0},
            {"t": t_1515, "o": 108.0, "h": 110.0, "l": 107.0, "c": 109.0, "v": 15.0},
            {"t": t_1530, "o": 111.0, "h": 111.0, "l": 111.0, "c": 111.0, "v": None},
        ],
    )
    response = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "NIFTY", "range": "1h", "instrument": "EQ",
    })))
    assert response.status == 200
    rows = _response_json(response)
    assert [row["t"] for row in rows] == [t_0915, t_1015, t_1515]
    assert rows[0]["c"] == 101.0
    assert rows[2]["h"] == 111.0
    assert rows[2]["c"] == 111.0


def test_option_contract_history_resolves_exchange_and_isolates_ce_pe_cache():
    calls = []

    def fake_option_candles(
        symbol, expiry_code, strike, opt_type, interval, fromdate, todate, exchange
    ):
        calls.append((symbol, expiry_code, strike, opt_type, interval, exchange))
        return [{
            "timestamp": "2026-12-04T09:15:00+05:30",
            "open": 100.0 if opt_type == "CE" else 200.0,
            "high": 110.0 if opt_type == "CE" else 210.0,
            "low": 95.0 if opt_type == "CE" else 195.0,
            "close": 105.0 if opt_type == "CE" else 205.0,
            "volume": 500,
        }]

    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": True, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        get_option_candles=fake_option_candles,
    )
    ce_resp = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "NIFTY", "range": "5m", "instrument": "OPT",
        "expiry": "10-Dec-2026", "strike": "25800", "optType": "CE",
    })))
    pe_resp = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "NIFTY", "range": "5m", "instrument": "OPT",
        "expiry": "10-Dec-2026", "strike": "25800", "optType": "PE",
    })))
    bse_resp = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "SENSEX", "range": "5m", "instrument": "OPT",
        "expiry": "11-Dec-2026", "strike": "84000", "optType": "CE",
    })))
    mcx_resp = asyncio.run(api.history(SimpleNamespace(query={
        "symbol": "CRUDEOIL", "range": "5m", "instrument": "OPT",
        "expiry": "20-Jul-2026", "strike": "6000", "optType": "CE",
    })))

    assert ce_resp.status == 200
    assert ce_resp.headers["X-MTerminals-Instrument"] == "OPT"
    assert _response_json(ce_resp)[0]["c"] == 105.0
    assert _response_json(pe_resp)[0]["c"] == 205.0
    assert _response_json(bse_resp)[0]["c"] == 105.0
    assert _response_json(mcx_resp)[0]["c"] == 105.0
    assert calls == [
        ("NIFTY", "10DEC2026", 25800, "CE", "FIVE_MINUTE", "NFO"),
        ("NIFTY", "10DEC2026", 25800, "PE", "FIVE_MINUTE", "NFO"),
        ("SENSEX", "11DEC2026", 84000, "CE", "FIVE_MINUTE", "BFO"),
        ("CRUDEOIL", "20JUL2026", 6000, "CE", "FIVE_MINUTE", "MCX"),
    ]


def test_3m_30m_2h_ranges_support_public_and_broker_paths():
    from datetime import datetime, timezone, timedelta

    ist = timezone(timedelta(hours=5, minutes=30))
    t_0915 = int(datetime(2026, 12, 4, 9, 15, tzinfo=ist).timestamp() * 1000)
    t_0916 = t_0915 + 60 * 1000
    t_1015 = t_0915 + 3600 * 1000
    t_1115 = t_0915 + 2 * 3600 * 1000
    public_calls = []

    def fake_public(symbol, interval, days, **_kwargs):
        public_calls.append((symbol, interval, days))
        if interval == "1m":
            return [
                {"t": t_0915, "o": 100.0, "h": 102.0, "l": 99.0, "c": 101.0, "v": 10.0},
                {"t": t_0916, "o": 101.0, "h": 104.0, "l": 100.0, "c": 103.0, "v": 15.0},
            ]
        return [
            {"t": t_0915, "o": 100.0, "h": 105.0, "l": 99.0, "c": 104.0, "v": 20.0},
            {"t": t_1015, "o": 104.0, "h": 108.0, "l": 103.0, "c": 107.0, "v": 30.0},
            {"t": t_1115, "o": 107.0, "h": 109.0, "l": 106.0, "c": 108.0, "v": 25.0},
        ]

    mcx_calls = []

    def fake_mcx(symbol, expiry, interval, fromdate, todate):
        mcx_calls.append((symbol, expiry, interval))
        return [{
            "timestamp": "2026-12-04T09:15:00+05:30",
            "open": 5000.0, "high": 5020.0, "low": 4990.0, "close": 5010.0, "volume": 100.0,
        }]

    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": True, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
        get_commodity_candles=fake_mcx,
        public_history=fake_public,
    )
    resp_3m = asyncio.run(api.history(SimpleNamespace(query={"symbol": "NIFTY", "range": "3m", "instrument": "EQ"})))
    resp_30m = asyncio.run(api.history(SimpleNamespace(query={"symbol": "NIFTY", "range": "30m", "instrument": "EQ"})))
    resp_2h = asyncio.run(api.history(SimpleNamespace(query={"symbol": "NIFTY", "range": "2h", "instrument": "EQ"})))
    asyncio.run(api.history(SimpleNamespace(query={"symbol": "CRUDEOIL", "range": "3m", "instrument": "MCX_FUT", "expiry": "18-DEC-2026"})))
    asyncio.run(api.history(SimpleNamespace(query={"symbol": "CRUDEOIL", "range": "30m", "instrument": "MCX_FUT", "expiry": "18-DEC-2026"})))

    assert public_calls == [("NIFTY", "1m", 5), ("NIFTY", "30m", 30), ("NIFTY", "60m", 90)]
    rows_3m = _response_json(resp_3m)
    assert len(rows_3m) == 1
    assert rows_3m[0] == {"t": t_0915, "o": 100.0, "h": 104.0, "l": 99.0, "c": 103.0, "v": 25.0}
    assert len(_response_json(resp_30m)) == 3
    rows_2h = _response_json(resp_2h)
    assert [r["t"] for r in rows_2h] == [t_0915, t_1115]
    assert rows_2h[0]["c"] == 107.0
    assert mcx_calls == [
        ("CRUDEOIL", "18-DEC-2026", "THREE_MINUTE"),
        ("CRUDEOIL", "18-DEC-2026", "THIRTY_MINUTE"),
    ]


def test_option_contracts_returns_sorted_expiries_and_atm_strikes(monkeypatch):
    import brokers.market_data_registry as registry
    from datetime import date, timedelta

    near = date.today() + timedelta(days=7)
    far = date.today() + timedelta(days=35)
    near_raw = near.strftime("%d%b%Y").upper()
    far_raw = far.strftime("%d%b%Y").upper()

    class FakeMarketData:
        def list_expiries(self, symbol, exchange="NFO"):
            assert (symbol, exchange) == ("RELIANCE", "NFO")
            return [far_raw, near_raw]

        def get_atm_chain_tokens(self, symbol, expiry, strikes_around_atm=15, exchange="NFO"):
            assert (symbol, expiry, exchange) == ("RELIANCE", far_raw, "NFO")
            return {
                "atm_strike": 1250,
                "rows": [
                    {"strike": 1260, "type": "CE"},
                    {"strike": 1240, "type": "PE"},
                    {"strike": 1250, "type": "CE"},
                    {"strike": 1250, "type": "PE"},
                ],
            }

    monkeypatch.setattr(registry, "market_data", FakeMarketData())
    api = MarketHistoryApi(
        state=lambda: {"symbol": "NIFTY", "broker_services_enabled": True, "index_tokens": {}},
        get_candle_data=lambda *_args: [],
        get_index_candles=lambda *_args: [],
    )
    resp = asyncio.run(api.history(SimpleNamespace(query={
        "optionContracts": "1",
        "symbol": "RELIANCE",
        "expiry": far.strftime("%d-%b-%Y"),
    })))
    body = _response_json(resp)
    assert resp.status == 200
    assert body["symbol"] == "RELIANCE"
    assert body["expiry"] == far.strftime("%d-%b-%Y")
    assert body["expiries"] == [near.strftime("%d-%b-%Y"), far.strftime("%d-%b-%Y")]
    assert body["atm"] == 1250
    assert body["strikes"] == [1240, 1250, 1260]
