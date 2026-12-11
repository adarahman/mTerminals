from types import SimpleNamespace

import pytest


def test_sensex_chain_uses_bse_fo_scrip_master_and_quotes(monkeypatch):
    """SENSEX must never be looked up in Kotak's NSE F&O master."""
    from brokers.kotak import market_data as kotak

    calls = []
    rows = [
        {
            "name": "SENSEX", "tradingsymbol": "SENSEXCE", "token": "101",
            "option_type": "CE", "strike": 80000, "expiry": "28-Aug-2025", "lot_size": 20,
        },
        {
            "name": "SENSEX", "tradingsymbol": "SENSEXPE", "token": "102",
            "option_type": "PE", "strike": 80000, "expiry": "28-Aug-2025", "lot_size": 20,
        },
    ]

    def load(segment):
        calls.append(("master", segment))
        return rows

    def quotes(*, instrument_tokens, quote_type):
        calls.append(("quotes", instrument_tokens))
        return [
            {
                "exchange_token": item["instrument_token"],
                "ltp": 105.0,
                "ohlc": {"close": 100.0},
                "volume": 5000,
                "last_volume": 2,
            }
            for item in instrument_tokens
        ]

    monkeypatch.setattr(kotak, "_contracts_for", lambda _underlying: load("bse_fo"))
    monkeypatch.setattr(kotak, "_spot_quote", lambda _symbol: {"ltp": 80000.0})
    monkeypatch.setattr(kotak, "_session", SimpleNamespace(client=SimpleNamespace(quotes=quotes)))

    chain = kotak.get_atm_chain("SENSEX", "28-Aug-2025", strikes_around_atm=0)

    assert chain is not None
    assert calls[0] == ("master", "bse_fo")
    assert calls[1][1][0]["exchange_segment"] == "bse_fo"
    assert {row["type"] for row in chain["rows"]} == {"CE", "PE"}
    assert all(row["net_change"] == 5.0 for row in chain["rows"])
    assert all(row["pct_change"] == 5.0 for row in chain["rows"])
    assert all(row["volume"] == 5000 for row in chain["rows"])


def test_chain_quotes_are_chunked_and_incomplete_payload_is_rejected(monkeypatch):
    from brokers.kotak import market_data as kotak

    rows = [
        {
            "name": "NIFTY", "tradingsymbol": f"NIFTY{i}CE", "token": str(i),
            "option_type": "CE", "strike": 24000 + i * 50,
            "expiry": "01-Sep-2026", "lot_size": 65,
        }
        for i in range(21)
    ]
    calls = []

    def quotes(*, instrument_tokens, quote_type):
        calls.append(instrument_tokens)
        return [
            {"exchange_token": item["instrument_token"], "ltp": 1, "open_int": 65}
            for item in instrument_tokens
        ]

    monkeypatch.setattr(kotak, "_contracts_for", lambda _underlying: rows)
    monkeypatch.setattr(kotak, "_spot_quote", lambda _symbol: {"ltp": 24500.0})
    monkeypatch.setattr(kotak, "_session", SimpleNamespace(client=SimpleNamespace(quotes=quotes)))

    chain = kotak.get_atm_chain("NIFTY", "01-Sep-2026", strikes_around_atm=10)
    assert chain is not None
    assert [len(batch) for batch in calls] == [20, 1]

    def incomplete_quotes(*, instrument_tokens, quote_type):
        return []

    monkeypatch.setattr(
        kotak, "_session",
        SimpleNamespace(client=SimpleNamespace(quotes=incomplete_quotes)),
    )
    assert kotak.get_atm_chain("NIFTY", "01-Sep-2026", strikes_around_atm=10) is None


def test_feed_token_resolution_skips_option_quotes(monkeypatch):
    from brokers.kotak import market_data as kotak

    rows = [
        {
            "name": "NIFTY", "tradingsymbol": "NIFTYCE", "token": "101",
            "option_type": "CE", "strike": 24500, "expiry": "01-Sep-2026",
        },
        {
            "name": "NIFTY", "tradingsymbol": "NIFTYPE", "token": "102",
            "option_type": "PE", "strike": 24500, "expiry": "01-Sep-2026",
        },
    ]

    monkeypatch.setattr(kotak, "_contracts_for", lambda _underlying: rows)
    monkeypatch.setattr(kotak, "_spot_quote", lambda _symbol: {"ltp": 24500.0})
    monkeypatch.setattr(
        kotak,
        "_session",
        SimpleNamespace(client=SimpleNamespace(quotes=lambda **_kwargs: pytest.fail("quotes called"))),
    )

    chain = kotak.get_atm_chain_tokens(
        "NIFTY", "01-Sep-2026", strikes_around_atm=0
    )

    assert chain is not None
    assert {row["token"] for row in chain["rows"]} == {"101", "102"}


def test_kotak_feed_resolver_uses_token_only_chain(monkeypatch):
    from brokers.kotak import market_data as kotak
    from server.feeds.kotak import resolve_chain_tokens

    calls = []
    monkeypatch.setattr(
        kotak, "list_expiries", lambda _symbol, exchange=None: ["01-Sep-2026"]
    )

    def resolve_tokens(symbol, expiry, strikes, exchange=None):
        calls.append((symbol, expiry, strikes, exchange))
        return {"rows": [{"token": "101", "strike": 24500, "type": "CE"}]}

    monkeypatch.setattr(kotak, "get_atm_chain_tokens", resolve_tokens)

    result = resolve_chain_tokens(
        "NIFTY",
        5,
        None,
        is_bse=lambda _symbol: False,
        parse_expiry=lambda value: value,
        report=lambda _message: None,
    )

    assert calls == [("NIFTY", "01-Sep-2026", 5, "nse_fo")]
    assert result is not None
    assert result[0]["101"]["option_type"] == "CE"


def test_bfo_pipe_delimited_scrip_master_is_parsed():
    from brokers.kotak import market_data as kotak

    text = (
        "pSymbol|pSymbolName|pTrdSymbol|pInstType|pOptionType|pExpiryDate|"
        "dStrikePrice|lLotSize\n"
        "101|SENSEX|SENSEX26AUG80000CE|OPTIDX|CE|0|8000000|20\n"
    )

    rows = kotak._parse_fo_csv_text(text)

    assert len(rows) == 1
    assert rows[0]["name"] == "SENSEX"
    assert rows[0]["strike"] == 80000


def test_bfo_blank_metadata_is_inferred_from_trading_symbol():
    from brokers.kotak import market_data as kotak

    text = (
        "pSymbol,pSymbolName,pTrdSymbol,pInstType,pOptionType,pExpiryDate,dStrikePrice;,lLotSize\n"
        "101,SENSEX,SENSEX26AUG80000CE,,,0,8000000,20\n"
        "102,SENSEX,SENSEX26AUGFUT,,,0,0,20\n"
    )

    rows = kotak._parse_fo_csv_text(text)

    assert [row["option_type"] for row in rows] == ["CE", "FUT"]


def test_unix_to_iso_preserves_1970_epoch_mcx_timestamps():
    from datetime import datetime, timezone
    from brokers.kotak._md.scrip_master import _unix_to_iso

    # 1970-epoch timestamp for 16-Dec-2026 23:59:59 UTC must stay 16-Dec-2026
    # (not get the +10y offset and not roll over to 17-Dec in IST).
    ts_1970 = int(datetime(2026, 12, 16, 23, 59, 59, tzinfo=timezone.utc).timestamp())
    assert _unix_to_iso(ts_1970) == "16-Dec-2026"


def test_mcx_chain_uses_uppercase_ltp_futures_quote_and_boundary_expiry(monkeypatch):
    from datetime import date, timedelta
    from brokers.kotak import market_data as kotak
    from brokers.kotak.adapter import KotakMarketData

    future_day = date.today() + timedelta(days=14)
    expiry_dash = future_day.strftime("%d-%b-%Y")
    expiry_compact = future_day.strftime("%d%b%Y").upper()

    rows = [
        {
            "name": "CRUDEOIL", "tradingsymbol": "CRUDEOILCE", "token": "585967",
            "option_type": "CE", "strike": 7700, "expiry": expiry_dash, "lot_size": 100,
        },
        {
            "name": "CRUDEOIL", "tradingsymbol": "CRUDEOILPE", "token": "585968",
            "option_type": "PE", "strike": 7700, "expiry": expiry_dash, "lot_size": 100,
        },
    ]

    def quotes(*, instrument_tokens, quote_type):
        assert instrument_tokens[0]["exchange_segment"] == "mcx_fo"
        return [
            {
                "exchange_token": item["instrument_token"],
                "ltp": 140.0,
                "ohlc": {"close": 120.0},
                "open_int": 2500,
                "volume": 800,
            }
            for item in instrument_tokens
        ]

    monkeypatch.setattr(kotak, "_contracts_for", lambda _underlying: rows)
    monkeypatch.setattr(kotak, "get_futures_quote", lambda _symbol: {"LTP": 7725.0})
    monkeypatch.setattr(kotak, "_session", SimpleNamespace(client=SimpleNamespace(quotes=quotes)))

    adapter = KotakMarketData()
    from brokers.kotak._md import contracts as kotak_contracts
    monkeypatch.setattr(kotak_contracts, "_contracts_for", lambda _underlying: rows)

    assert adapter.get_commodity_option_expiries("CRUDEOIL") == [expiry_compact]

    chain = adapter.get_commodity_option_chain("CRUDEOIL", expiry_compact, strikes_around_atm=0)
    assert chain is not None
    assert chain["spot"] == 7725.0
    assert chain["expiry"] == expiry_compact
    assert {r["type"] for r in chain["rows"]} == {"CE", "PE"}
    assert all(r["oi"] == 2500.0 for r in chain["rows"])


def test_kotak_commodity_previous_close_oi_delegates_when_smartapi_configured(monkeypatch):
    from brokers.kotak.adapter import KotakMarketData
    from brokers import market_data_registry
    from brokers.smartapi import history as smartapi_history

    adapter = KotakMarketData()
    monkeypatch.setattr(market_data_registry, "provider_has_credentials", lambda name: False)
    assert adapter.get_commodity_option_previous_close_oi("585967") is None

    monkeypatch.setattr(market_data_registry, "provider_has_credentials", lambda name: name == "SMARTAPI")
    monkeypatch.setattr(smartapi_history, "get_previous_close_oi", lambda exch, tok: 1234.0 if (exch, tok) == ("MCX", "585967") else None)
    assert adapter.get_commodity_option_previous_close_oi("585967") == 1234.0
