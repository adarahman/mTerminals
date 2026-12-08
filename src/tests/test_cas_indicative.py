from datetime import datetime

import pytest

import application.cas_indicative as cas_module
from application.cas_indicative import (
    _broker_cas_quote,
    compute_nifty_cas,
    extract_indicative_closes,
    get_cas_indicative,
    parse_cash_scrip_master,
)


def test_cash_scrip_master_resolves_only_eq_series_and_rejects_ambiguity():
    csv_text = (
        "pSymbolName,pTrdSymbol,pSymbol,pSeries\n"
        "RELIANCE,RELIANCE-EQ,2885,EQ\n"
        "RELIANCE,RELIANCE26JUNFUT,9911,XX\n"
        "TCS,TCS-EQ,11536,EQ\n"
        "TCS,TCS-EQ-DUP,11537,EQ\n"
    )

    assert parse_cash_scrip_master(csv_text, {"RELIANCE", "TCS"}) == {
        "RELIANCE": "2885"
    }


def test_raw_market_picture_exposes_indicative_close_and_auction_flag():
    pytest.importorskip("neo_api_client")
    from neo_api_client.websocket.feed.protocol import (
        _HEADER,
        _MP_BODY,
        MSG_MARKET_PICTURE,
    )

    body_values = list(_MP_BODY.unpack(bytes(_MP_BODY.size)))
    body_values[0] = 2885
    body_values[13] = 2350123
    body = _MP_BODY.pack(*body_values)
    packet_size = _HEADER.size + len(body)
    packet = _HEADER.pack(packet_size, MSG_MARKET_PICTURE, 1, 3, 1, 0, 0) + body

    assert extract_indicative_closes(packet, {1: 100}) == [
        ("2885", 23501.23, True)
    ]
    assert extract_indicative_closes(packet, {1: 100})[0][2] is True


def _nifty_rows():
    rows = [
        {
            "Index": "NIFTY 50",
            "Symbol": "NIFTY",
            "Series": "",
            "Prev Close": 25000,
        }
    ]
    for i in range(50):
        rows.append(
            {
                "Index": "NIFTY 50",
                "Symbol": f"STOCK{i}",
                "Series": "EQ",
                "Last Price": 100 + i,
                "Prev Close": 100 + i,
                "ffmc": (100 + i) * (i + 1) * 1_000_000,
            }
        )
    return rows


def test_cas_index_uses_float_market_cap_weights_and_requires_coverage():
    now = datetime.fromisoformat("2026-06-11T15:22:00+05:30")
    timestamp = now.timestamp()
    rows = _nifty_rows()
    prices = {f"STOCK{i}": (101 + i, timestamp) for i in range(50)}

    result = compute_nifty_cas(rows, prices, now=now)

    assert result["status"] == "live"
    assert result["value"] > 25000
    assert result["coverage"] == {"available": 50, "total": 50}

    del prices["STOCK49"]
    del prices["STOCK48"]
    assert compute_nifty_cas(rows, prices, now=now)["status"] == "unavailable"


def test_cas_index_rejects_stale_ieps():
    now = datetime.fromisoformat("2026-06-11T15:22:00+05:30")
    rows = _nifty_rows()
    prices = {f"STOCK{i}": (101 + i, now.timestamp() - 60) for i in range(50)}

    result = compute_nifty_cas(rows, prices, now=now)

    assert result["status"] == "unavailable"
    assert result["coverage"]["available"] == 0


def test_broker_cas_quote_reads_nifty_price_from_index_quotes():
    quotes = [
        {"Symbol": "BANKNIFTY", "Last Price": 57000.0},
        {"Symbol": "NIFTY", "Indicative Close Price": 24500.5},
    ]

    assert _broker_cas_quote(quotes) == 24500.5
    assert _broker_cas_quote([{"Symbol": "NIFTY", "ltp": "24600.25"}]) == 24600.25
    assert _broker_cas_quote([{"Symbol": "NIFTY", "Last Price": "24600.25"}]) == 24600.25
    assert (
        _broker_cas_quote(
            [{"Symbol": "NIFTY", "Indicative Close Price": 0.0, "Last Price": 25741.5}]
        )
        == 25741.5
    )
    assert _broker_cas_quote([{"Symbol": "NIFTY", "Last Price": 0}]) is None
    assert _broker_cas_quote([{"Symbol": "BANKNIFTY", "Last Price": 57000.0}]) is None
    assert _broker_cas_quote([{"Symbol": "BANKNIFTY", "Last Price": 57000.0}], "BANKNIFTY") == 57000.0
    assert _broker_cas_quote(None) is None


def test_indicative_prefers_broker_quote_during_cas_window(monkeypatch):
    class FakeDateTime:
        @staticmethod
        def now(tz=None):
            return datetime(2026, 6, 11, 15, 22, tzinfo=cas_module._IST)

    monkeypatch.setattr(cas_module, "datetime", FakeDateTime)

    result = cas_module._service.indicative(
        [],
        [
            {
                "Symbol": "NIFTY",
                "Last Price": 25100.0,
                "Indicative Close Price": 0.0,
                "Prev Close": 25000.0,
            }
        ],
    )

    assert result["status"] == "live"
    assert result["value"] == 25100.0
    assert result["change"] == 100.0
    assert result["chgPct"] == 0.4
    assert "CAS indicative" in result["source"]


def test_indicative_supports_non_nifty_and_fallback_spot_during_cas_window(monkeypatch):
    class FakeDateTime:
        @staticmethod
        def now(tz=None):
            return datetime(2026, 6, 11, 15, 25, tzinfo=cas_module._IST)

    monkeypatch.setattr(cas_module, "datetime", FakeDateTime)

    banknifty = get_cas_indicative(
        "BANKNIFTY", [], [{"Symbol": "BANKNIFTY", "Last Price": 57250.5}]
    )
    assert banknifty["status"] == "live"
    assert banknifty["value"] == 57250.5

    stock = get_cas_indicative("RELIANCE", [], [], fallback_spot=1455.25)
    assert stock["status"] == "live"
    assert stock["value"] == 1455.25


def test_indicative_stays_unavailable_outside_cas_window(monkeypatch):
    class FakeDateTime:
        @staticmethod
        def now(tz=None):
            return datetime(2026, 6, 11, 10, 0, tzinfo=cas_module._IST)

    monkeypatch.setattr(cas_module, "datetime", FakeDateTime)

    result = cas_module._service.indicative(
        [], [{"Symbol": "NIFTY", "Last Price": 25100.0}]
    )

    assert result["status"] == "unavailable"
    assert result["reason"] == "outside_cas_window"
