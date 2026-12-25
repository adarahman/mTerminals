import pytest

from brokers.upstox.market_data import UpstoxMarketData


def test_batch_quotes_use_resolved_upstox_instrument_key(monkeypatch):
    from brokers.upstox import client

    requested = []
    monkeypatch.setattr(
        client,
        "get_quotes",
        lambda keys: requested.extend(keys)
        or {
            "NSE_FO|123": {
                "instrument_token": "NSE_FO|123",
                "last_price": 25010.0,
            }
        },
    )
    monkeypatch.setattr(client, "index_instrument_key", lambda _symbol: None)

    quotes = UpstoxMarketData().get_batch_quotes(
        "NSE", [("NIFTY FUT 29 SEP 26", "NSE_FO|123")]
    )

    assert requested == ["NSE_FO|123"]
    assert quotes["NIFTY FUT 29 SEP 26"]["last_price"] == 25010.0


def test_batch_quotes_do_not_treat_foreign_numeric_token_as_upstox_key(monkeypatch):
    from brokers.upstox import client

    monkeypatch.setattr(
        client,
        "index_instrument_key",
        lambda _symbol: "NSE_INDEX|Nifty 50",
    )
    monkeypatch.setattr(
        client,
        "get_quotes",
        lambda keys: {keys[0]: {"instrument_token": keys[0], "last_price": 25000}},
    )

    quotes = UpstoxMarketData().get_batch_quotes(
        "NSE", [("NIFTY", "26000")]
    )

    assert quotes["NIFTY"]["instrument_token"] == "NSE_INDEX|Nifty 50"


def test_commodity_rows_distinguish_contracts_sharing_group_name(monkeypatch):
    """Upstox MCX rows share name='GOLD' across GOLD/GOLDM/GOLDPETAL —
    the trading_symbol prefix is the only reliable discriminator."""
    from brokers.upstox import client

    dump = [
        {"name": "GOLD", "trading_symbol": "GOLD FUT 04 DEC 26",
         "instrument_type": "FUT", "expiry": 1796408999000},
        {"name": "GOLD", "trading_symbol": "GOLDM FUT 04 DEC 26",
         "instrument_type": "FUT", "expiry": 1796408999000},
        {"name": "GOLD", "trading_symbol": "GOLDPETAL FUT 30 NOV 26",
         "instrument_type": "FUT", "expiry": 1796063399000},
        {"name": "GOLD", "trading_symbol": "GOLD 124500 CE 26 FEB 27",
         "instrument_type": "CE", "expiry": 1803666599000},
        {"name": "GOLD", "trading_symbol": "GOLDM 125 CE 26 FEB 27",
         "instrument_type": "CE", "expiry": 1803666599000},
    ]
    monkeypatch.setattr(client, "_load_instrument_dump", lambda _exch: dump)

    rows = UpstoxMarketData._commodity_rows("GOLD", {"FUT"})
    assert [r["trading_symbol"] for r in rows] == ["GOLD FUT 04 DEC 26"]

    goldm = UpstoxMarketData._commodity_rows("GOLDM", {"FUT"})
    assert [r["trading_symbol"] for r in goldm] == ["GOLDM FUT 04 DEC 26"]

    ce = UpstoxMarketData._commodity_rows("GOLD", {"CE"})
    assert [r["trading_symbol"] for r in ce] == ["GOLD 124500 CE 26 FEB 27"]


def test_upstox_commodity_futures_and_option_chain_normalize_expiry_pct_and_prev_oi(monkeypatch):
    from datetime import date, timedelta
    from brokers.upstox import client

    future_day = date.today() + timedelta(days=14)
    expiry_iso = future_day.strftime("%Y-%m-%d")
    expiry_compact = future_day.strftime("%d%b%Y").upper()
    expiry_ms = int(
        __import__("datetime").datetime(
            future_day.year, future_day.month, future_day.day, 12, 0
        ).timestamp() * 1000
    )

    dump = [
        {
            "name": "CRUDEOIL", "trading_symbol": "CRUDEOIL FUT 18 DEC 26",
            "instrument_type": "FUT", "instrument_key": "MCX_FO|100",
            "expiry": expiry_ms, "lot_size": 100,
        },
        {
            "name": "CRUDEOIL", "trading_symbol": "CRUDEOIL 7700 CE 16 DEC 26",
            "instrument_type": "CE", "instrument_key": "MCX_FO|101",
            "expiry": expiry_ms, "strike_price": 7700,
        },
        {
            "name": "CRUDEOIL", "trading_symbol": "CRUDEOIL 7700 PE 16 DEC 26",
            "instrument_type": "PE", "instrument_key": "MCX_FO|102",
            "expiry": expiry_ms, "strike_price": 7700,
        },
    ]
    quotes_by_key = {
        "MCX_FO|100": {
            "instrument_token": "MCX_FO|100",
            "last_price": 7726.0,
            "net_change": -200.0,
            "ohlc": {"open": 7800.0, "high": 7850.0, "low": 7603.0, "close": 7726.0},
            "volume": 32463.0,
            "oi": 7486.0,
        },
        "MCX_FO|101": {
            "instrument_token": "MCX_FO|101",
            "last_price": 300.0,
            "net_change": -100.0,
            "ohlc": {"close": 300.0},
            "volume": 500.0,
            "oi": 1800.0,
        },
        "MCX_FO|102": {
            "instrument_token": "MCX_FO|102",
            "last_price": 250.0,
            "net_change": 50.0,
            "ohlc": {"close": 250.0},
            "volume": 600.0,
            "oi": 1900.0,
        },
    }

    monkeypatch.setattr(client, "_load_instrument_dump", lambda _exch: dump)
    monkeypatch.setattr(client, "index_instrument_key", lambda _sym: None)
    monkeypatch.setattr(client, "get_quotes", lambda keys: {k: quotes_by_key[k] for k in keys})
    monkeypatch.setattr(
        client,
        "get_historical_candles",
        lambda key, unit, interval, _f, _t: [
            ["2026-12-03T00:00:00+05:30", 350.0, 380.0, 290.0, 400.0, 900, 1661],
        ] if key == "MCX_FO|101" and unit == "days" and interval == 1 else [],
    )

    adapter = UpstoxMarketData()
    assert adapter.get_commodity_option_expiries("CRUDEOIL") == [expiry_compact]

    fut = adapter.get_commodity_futures_quote("CRUDEOIL")
    assert fut is not None
    assert fut["PrevClose"] == 7926.0
    assert fut["PctChange"] == -2.52

    chain = adapter.get_commodity_option_chain("CRUDEOIL", expiry_compact, strikes_around_atm=5)
    assert chain is not None
    assert chain["expiry"] == expiry_compact
    ce_row = next(r for r in chain["rows"] if r["type"] == "CE")
    assert ce_row["token"] == "MCX_FO|101"
    assert ce_row["pct_change"] == -25.0
    assert ce_row["oi"] == 18.0
    assert ce_row["lot_size"] == 100.0
    assert adapter.get_commodity_option_previous_close_oi("MCX_FO|101") == 1661.0
    assert expiry_iso != expiry_compact


def test_upstox_get_atm_chain_preserves_atm_window_despite_coarse_otm_spacing(monkeypatch):
    from brokers.upstox import client

    strikes = [20000, 20500, 24900, 24950, 25000, 25050, 25100]
    dump = [
        {
            "name": "Nifty 50",
            "trading_symbol": f"NIFTY {s} {opt} 27 AUG 26",
            "instrument_type": opt,
            "instrument_key": f"NSE_FO|{s}{opt}",
            "expiry": "2026-08-27",
            "strike_price": s,
            "lot_size": 65,
        }
        for s in strikes
        for opt in ("CE", "PE")
    ]
    monkeypatch.setattr(client, "get_spot_quote", lambda _sym: {"last_price": 25005.0})
    monkeypatch.setattr(client, "_load_instrument_dump", lambda _scope: dump)
    monkeypatch.setattr(
        client,
        "get_quotes",
        lambda keys: {
            k: {"instrument_token": k, "last_price": 100.0, "oi": 65000, "volume": 6500}
            for k in keys
        },
    )
    monkeypatch.setattr(client, "get_option_chain", lambda *_a, **_k: [])

    chain = client.get_atm_chain("NIFTY", "2026-08-27", strikes_around_atm=1)
    assert chain is not None
    assert sorted({row["strike"] for row in chain["rows"]}) == [24950.0, 25000.0, 25050.0]


def test_upstox_uses_native_prev_oi_and_handles_separator_variants(monkeypatch):
    from application.market_pipeline import option_chain as spa
    from brokers import market_data_registry
    from brokers.upstox import client

    dump = [
        {
            "name": "Nifty 50",
            "trading_symbol": "NIFTY 25000 CE 27 AUG 26",
            "instrument_type": "CE",
            "instrument_key": "NSE_FO|101",
            "expiry": "2026-08-27",
            "strike_price": 25000,
            "lot_size": 65,
        },
        {
            "name": "Nifty 50",
            "trading_symbol": "NIFTY 25000 PE 27 AUG 26",
            "instrument_type": "PE",
            "instrument_key": "NSE_FO|102",
            "expiry": "2026-08-27",
            "strike_price": 25000,
            "lot_size": 65,
        },
    ]
    monkeypatch.setattr(client, "_COMPANY_NAME_TO_TICKER_CACHE", None)
    monkeypatch.setattr(client, "get_spot_quote", lambda _sym: {"last_price": 25000.0})
    monkeypatch.setattr(client, "_load_instrument_dump", lambda _scope: dump)
    # Quotes keyed with ':' separator; CE quote carries 0 OI while /v2/option/chain carries live OI & prev_oi
    monkeypatch.setattr(
        client,
        "get_quotes",
        lambda _keys: {
            "NSE_FO:101": {"last_price": 120.0, "oi": 0, "volume": 13000},
            "NSE_FO:102": {"instrument_token": "NSE_FO:102", "last_price": 110.0, "oi": 130000, "volume": 6500},
        },
    )
    monkeypatch.setattr(
        client,
        "get_option_chain",
        lambda key, exp: [
            {
                "strike_price": 25000,
                "call_options": {
                    "instrument_key": "NSE_FO|101",
                    "market_data": {"ltp": 120.0, "oi": 65000, "prev_oi": 58500, "volume": 13000},
                },
                "put_options": {
                    "instrument_key": "NSE_FO|102",
                    "market_data": {"ltp": 110.0, "oi": 123500, "prev_oi": 117000, "volume": 6500},
                },
            }
        ]
        if (key, exp) == ("NSE_INDEX|Nifty 50", "2026-08-27")
        else [],
    )
    monkeypatch.setattr(market_data_registry, "get_active_provider", lambda: "UPSTOX")
    monkeypatch.setattr(spa, "market_data", UpstoxMarketData())
    monkeypatch.setattr(spa, "solve_iv", lambda *_a, **_k: 0.2)
    monkeypatch.setattr(
        spa,
        "_load_public_oi_frame",
        lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("should not scrape NSE when Upstox prev_oi is available")),
    )

    df = spa.fetch_option_chain_wide("NIFTY", "27-Aug-2026", strikes_around_atm=1)
    row = df.iloc[0]
    assert float(row["CE_OI"]) == pytest.approx(1000.0)
    assert float(row["CE_ChgOI"]) == pytest.approx(100.0)
    assert float(row["PE_OI"]) == pytest.approx(2000.0)
    assert float(row["PE_ChgOI"]) == pytest.approx(200.0)


def test_upstox_request_sets_shared_cooldown_on_429(monkeypatch):
    from brokers.upstox import client
    from core.errors import UpstoxError

    calls = []

    class FakeResp:
        status_code = 429
        headers = {}

        def json(self):
            return {"status": "error", "errors": [{"errorCode": "UDAPI10005"}]}

    def fake_request(*_args, **_kwargs):
        calls.append(1)
        return FakeResp()

    sess = client.UpstoxSession()
    monkeypatch.setattr(sess, "_headers", lambda _ct: {"Authorization": "Bearer x"})
    monkeypatch.setattr(client.requests, "request", fake_request)
    monkeypatch.setattr(client, "_upstox_rate_limit_wait", lambda: None)
    client._upstox_clear_cooldown()

    with pytest.raises(UpstoxError, match="429"):
        sess.request("GET", "https://api.upstox.com/v2/market-quote/quotes")
    with pytest.raises(UpstoxError, match="cooldown"):
        sess.request("GET", "https://api.upstox.com/v2/market-quote/quotes")

    assert len(calls) == 1
    client._upstox_clear_cooldown()
