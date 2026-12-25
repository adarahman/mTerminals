import asyncio
from datetime import date

import pandas as pd
import pytest

from application.market_cycle import OiBaselineSynchronizer
from application.market_pipeline import option_chain as spa
from brokers import market_data_registry
from market.providers.nse_bse import NseBseMarketData
from market.quotes.tick_aggregator import TickAggregator
from server.live_feed_state import merge_live_feed_update


def test_smartapi_and_upstox_normalize_oi_chg_oi_and_volume_to_same_units(monkeypatch):
    expiry = "31JUL2026"
    expiry_dash = "31-Jul-2026"

    monkeypatch.setattr(spa._OI_CHANGE_TRACKER, "anchors", {})
    monkeypatch.setattr(spa._OI_CHANGE_TRACKER, "fallback_anchors", {})
    monkeypatch.setattr(spa, "_day_open_oi", spa._OI_CHANGE_TRACKER.anchors)
    monkeypatch.setattr(spa, "_seed_day_anchor_from_nse", lambda *a, **k: None)
    monkeypatch.setattr(spa, "solve_iv", lambda *_a, **_k: 0.2)
    monkeypatch.setattr(spa, "_lot_size", lambda _sym: 65)

    today = date.today()
    spa._day_open_oi[("NIFTY", expiry_dash, 25000.0, "CE")] = (today, 1000.0)

    # 1) SmartAPI branch
    chain_map = {
        (25000, "CE"): {"tradingsymbol": "NIFTY31JUL2625000CE", "token": "101"},
    }
    monkeypatch.setitem(spa._scrip_indexes["chain"], ("NFO", "NIFTY", expiry), chain_map)
    monkeypatch.setattr(spa, "_load_scrip_master", list)
    monkeypatch.setattr(spa, "_round_to_strike", lambda _spot, _sym: 25000)
    monkeypatch.setattr(spa, "_get_strike_interval", lambda _sym: 50)
    monkeypatch.setattr(market_data_registry, "get_active_provider", lambda: "SMARTAPI")

    class _SmartMD:
        def get_spot_quote(self, _sym):
            return {"ltp": 25000.0}

        def get_batch_quotes(self, _exch, pairs, mode="FULL"):
            return {
                sym: {
                    "ltp": 120.0,
                    "opnInterest": 65000 + 6500,  # 1100 lots in shares
                    "tradeVolume": 65000,          # 1000 lots in shares
                    "depth": {},
                }
                for sym, _tok in pairs
            }

    monkeypatch.setattr(spa, "market_data", _SmartMD())
    smart_df = spa.fetch_option_chain_wide("NIFTY", expiry_dash, strikes_around_atm=0)

    # 2) Upstox branch
    monkeypatch.setattr(market_data_registry, "get_active_provider", lambda: "UPSTOX")

    class _UpstoxMD:
        def get_atm_chain(self, underlying, exp, strikes_around_atm=10, exchange="NFO"):
            return {
                "underlying": underlying,
                "spot": 25000.0,
                "atm_strike": 25000.0,
                "expiry": exp,
                "rows": [
                    {
                        "strike": 25000.0,
                        "type": "CE",
                        "lot_size": 65,
                        "ltp": 120.0,
                        "oi": 65000 + 6500,
                        "volume": 65000,
                    }
                ],
            }

    monkeypatch.setattr(spa, "market_data", _UpstoxMD())
    upstox_df = spa.fetch_option_chain_wide("NIFTY", expiry_dash, strikes_around_atm=0)

    assert float(smart_df.iloc[0]["CE_OI"]) == pytest.approx(1100.0)
    assert float(smart_df.iloc[0]["CE_ChgOI"]) == pytest.approx(100.0)
    assert float(smart_df.iloc[0]["CE_Volume"]) == pytest.approx(1000.0)
    assert float(upstox_df.iloc[0]["CE_OI"]) == pytest.approx(1100.0)
    assert float(upstox_df.iloc[0]["CE_ChgOI"]) == pytest.approx(100.0)
    assert float(upstox_df.iloc[0]["CE_Volume"]) == pytest.approx(1000.0)


def test_silent_fallback_to_nse_bse_does_not_double_divide_and_respects_window(monkeypatch):
    from market.providers import nse_bse_client

    raw_bse = pd.DataFrame(
        [
            {"Strike": 80800.0, "CE_OI": 500.0, "CE_ChgOI": 50.0, "CE_Volume": 200.0, "CE_LTP": 300.0, "PE_OI": 400.0, "PE_ChgOI": -20.0, "PE_Volume": 150.0, "PE_LTP": 80.0},
            {"Strike": 80900.0, "CE_OI": 600.0, "CE_ChgOI": 60.0, "CE_Volume": 250.0, "CE_LTP": 220.0, "PE_OI": 550.0, "PE_ChgOI": 30.0, "PE_Volume": 180.0, "PE_LTP": 140.0},
            {"Strike": 81000.0, "CE_OI": 1000.0, "CE_ChgOI": 100.0, "CE_Volume": 400.0, "CE_LTP": 150.0, "PE_OI": 900.0, "PE_ChgOI": 80.0, "PE_Volume": 350.0, "PE_LTP": 160.0},
            {"Strike": 81100.0, "CE_OI": 700.0, "CE_ChgOI": 70.0, "CE_Volume": 300.0, "CE_LTP": 90.0, "PE_OI": 650.0, "PE_ChgOI": 40.0, "PE_Volume": 210.0, "PE_LTP": 230.0},
            {"Strike": 81200.0, "CE_OI": 550.0, "CE_ChgOI": 40.0, "CE_Volume": 220.0, "CE_LTP": 45.0, "PE_OI": 500.0, "PE_ChgOI": 10.0, "PE_Volume": 160.0, "PE_LTP": 320.0},
        ]
    )
    monkeypatch.setattr(nse_bse_client, "fetch_bse_json_options", lambda *_a, **_k: (raw_bse, 81010.0))

    # Simulate FallbackMarketData transparently delegating to NseBseMarketData while active provider reports KOTAK
    nse_bse = NseBseMarketData()
    monkeypatch.setattr(market_data_registry, "get_active_provider", lambda: "KOTAK")
    monkeypatch.setattr(spa, "market_data", nse_bse)
    monkeypatch.setattr(spa, "solve_iv", lambda *_a, **_k: 0.2)

    df = spa.fetch_option_chain_wide("SENSEX", "27-Aug-2026", strikes_around_atm=1, exchange="BFO")
    assert list(df["StrikePrice"]) == [80900.0, 81000.0, 81100.0]
    atm_row = df[df["StrikePrice"] == 81000.0].iloc[0]
    assert float(atm_row["Spot"]) == pytest.approx(81010.0)
    assert float(atm_row["CE_OI"]) == pytest.approx(1000.0)
    assert float(atm_row["CE_ChgOI"]) == pytest.approx(100.0)
    assert float(atm_row["CE_Volume"]) == pytest.approx(400.0)


def test_load_public_oi_frame_supports_bse_indices(monkeypatch):
    from market.providers.option_chain import PublicOptionChainAdapter

    called = []
    expected = pd.DataFrame([{"StrikePrice": 81000.0, "CE_OI": 500.0, "CE_ChgOI": 50.0}])
    monkeypatch.setattr(
        PublicOptionChainAdapter,
        "fetch_bse_chain",
        lambda self, symbol, expiry: called.append((symbol, expiry)) or expected,
    )

    frame = spa._load_public_oi_frame("SENSEX", "27-Aug-2026")
    assert called == [("SENSEX", "27-Aug-2026")]
    assert frame.equals(expected)


def test_ws_tick_syncs_chg_oi_volume_and_capital_flow():
    loop = asyncio.new_event_loop()
    try:
        agg = TickAggregator(
            {"ce1": {"strike": 25000, "option_type": "CE"}},
            loop=loop,
            broadcast_fn=lambda _msg: None,
        )

        # Arrival before initial REST poll bootstraps fallback baseline
        agg.on_tick({"token": "ce1", "last_traded_price": 100.0, "open_interest": 65000})
        with agg._lock:
            early = dict(agg._buffer[25000])
            agg._buffer.clear()
        assert "ceChgOI" not in early

        # REST snapshot arrives and synchronizer seeds previous-close baseline (58500)
        snapshot = {
            "expiry": "27-Aug-2026",
            "lotSize": 65,
            "chain": [
                {
                    "strike": 25000,
                    "ceOI": 65000,
                    "ceChgOI": 6500,
                    "ceVol": 100,
                    "ceLTP": 100.0,
                    "ceCapitalFlow": 650000.0,
                    "cePremiumLocked": 6500000.0,
                    "peOI": 50000,
                    "peChgOI": 1000,
                    "peLTP": 90.0,
                    "peCapitalFlow": 90000.0,
                    "pePremiumLocked": 4500000.0,
                }
            ],
            "totalCeCapitalFlow": 650000.0,
            "totalPeCapitalFlow": 90000.0,
            "netCapitalFlow": -560000.0,
        }
        OiBaselineSynchronizer(aggregators=lambda: {"smartapi": agg}).synchronize(snapshot)

        # Next live tick carries shares volume & updated OI/LTP
        agg.on_tick(
            {
                "token": "ce1",
                "last_traded_price": 110.0,
                "open_interest": 71500,
                "volume_trade_for_the_day": 13000,
            }
        )
        with agg._lock:
            changed = list(agg._buffer.values())
            agg._buffer.clear()

        assert changed[0]["ceChgOI"] == 13000  # 71500 - 58500

        last_sent = {**snapshot, "chain": [dict(snapshot["chain"][0])]}
        msg, applied = merge_live_feed_update(
            {
                "type": "delta",
                "payload": {
                    "chain": {"_keyed": True, "_key_field": "strike", "changed": changed}
                },
            },
            snapshot,
            last_sent,
            lambda _exp: True,
        )

        assert applied is True
        row = snapshot["chain"][0]
        assert row["ceVol"] == 200  # 13000 shares / 65 lotSize
        assert row["ceChgOI"] == 13000
        assert row["ceCapitalFlow"] == pytest.approx(13000 * 110.0)
        assert row["cePremiumLocked"] == pytest.approx(71500 * 110.0)
        assert snapshot["totalCeCapitalFlow"] == pytest.approx(1430000.0)
        assert snapshot["netCapitalFlow"] == pytest.approx(90000.0 - 1430000.0)
        assert msg["payload"]["chain"]["changed"][0]["ceCapitalFlow"] == pytest.approx(1430000.0)
        assert msg["payload"]["netCapitalFlow"] == pytest.approx(90000.0 - 1430000.0)
    finally:
        loop.close()


def test_handle_commodity_tick_tolerates_none_commodity_tokens(monkeypatch):
    from types import SimpleNamespace
    from server.feeds import orchestration

    monkeypatch.setattr(orchestration, "_COMMODITY_BROADCAST", lambda *_a, **_k: None)
    monkeypatch.setattr(orchestration.feed_manager, "_feed_allowed", lambda _p: True)

    state = SimpleNamespace(commodity_tokens=None)
    orchestration._handle_commodity_tick(state, {"token": "12345", "last_traded_price": 500.0})


def test_mcx_previous_close_oi_normalizes_units_by_lot_size_for_smartapi_and_kotak():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from server.commodity_prices_api import CommodityPricesApi

    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    api = CommodityPricesApi()

    class _UnitsProvider:
        commodity_previous_close_oi_unit = "units"

        @staticmethod
        def get_commodity_option_previous_close_oi(_token):
            return 74900.0  # 749 lots * 100 barrels (SmartAPI getOIData unit)

    async def _run():
        status = api._schedule_previous_close_oi(
            _UnitsProvider(),
            "CRUDEOIL",
            "16-Dec-2026",
            [{"token": "585967", "oi": 759.0, "ltp": 50.0, "lot_size": 100}],
            provider_name="SMARTAPI",
            chain_lot_size=100,
        )
        assert status == "loading"
        job = next(iter(api._previous_close_oi_jobs.values()))
        await job

    asyncio.run(_run())
    assert api._previous_close_oi[("CRUDEOIL", "16-Dec-2026", "585967", today)] == pytest.approx(749.0)

    chain = {"rows": [{"token": "585967", "oi": 759.0, "ltp": 50.0, "lot_size": 100}]}
    api._attach_previous_close_oi(chain, "CRUDEOIL", "16-Dec-2026")
    assert chain["rows"][0]["oi_change"] == pytest.approx(10.0)
    assert chain["rows"][0]["capital_flow"] == pytest.approx(500.0)


def test_mcx_previous_close_oi_normalizes_upstox_units_by_lot_size():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from server.commodity_prices_api import CommodityPricesApi

    today = datetime.now(ZoneInfo("Asia/Kolkata")).date().isoformat()
    api = CommodityPricesApi()

    class _LotsProvider:
        commodity_previous_close_oi_unit = "units"

        @staticmethod
        def get_commodity_option_previous_close_oi(_token):
            return 74900.0  # 749 lots * 100 underlying units

    async def _run():
        api._schedule_previous_close_oi(
            _LotsProvider(),
            "CRUDEOIL",
            "16-Dec-2026",
            [{"token": "MCX_FO|101", "oi": 759.0, "ltp": 50.0, "lot_size": 100}],
            provider_name="UPSTOX",
            chain_lot_size=100,
        )
        job = next(iter(api._previous_close_oi_jobs.values()))
        await job

    asyncio.run(_run())
    # 74,900 underlying units / 100 units per lot = 749 lots, matching the
    # normalized current OI value of 759 lots used by the commodity chain.
    assert api._previous_close_oi[("CRUDEOIL", "16-Dec-2026", "MCX_FO|101", today)] == pytest.approx(749.0)


def test_kotak_mcx_chain_sets_lot_size_and_units_marker(monkeypatch):
    from brokers.kotak.adapter import KotakMarketData
    from brokers.kotak import market_data as kotak_md

    monkeypatch.setattr(
        kotak_md,
        "get_atm_chain",
        lambda *_a, **_k: {
            "underlying": "CRUDEOIL",
            "spot": 6000.0,
            "atm_strike": 6000,
            "expiry": "16-Dec-2026",
            "rows": [{"strike": 6000, "type": "CE", "lot_size": 100, "oi": 759.0, "ltp": 50.0}],
        },
    )
    adapter = KotakMarketData()
    assert adapter.commodity_previous_close_oi_unit == "units"
    chain = adapter.get_commodity_option_chain("CRUDEOIL", "16DEC2026", strikes_around_atm=5)
    assert chain["lot_size"] == 100


def test_fetch_option_chain_wide_routes_nse_bse_directly(monkeypatch):
    monkeypatch.setattr(market_data_registry, "get_active_provider", lambda: "NSE_BSE")
    monkeypatch.setattr(spa, "solve_iv", lambda *_a, **_k: 0.2)

    class _NseBseMD:
        def get_atm_chain(self, underlying, exp, strikes_around_atm=10, exchange="NFO"):
            return {
                "source": "NSE_BSE",
                "oi_unit": "lots",
                "underlying": underlying,
                "spot": 25700.0,
                "atm_strike": 25700.0,
                "expiry": exp,
                "rows": [
                    {
                        "strike": 25700.0,
                        "type": "CE",
                        "ltp": 167.0,
                        "oi": 1000.0,
                        "chg_oi": 100.0,
                        "volume": 5000.0,
                        "oi_unit": "lots",
                        "volume_unit": "lots",
                    }
                ],
            }

    monkeypatch.setattr(spa, "market_data", _NseBseMD())
    df = spa.fetch_option_chain_wide("NIFTY", "08-Dec-2026", strikes_around_atm=3)
    assert len(df) == 1
    assert float(df.iloc[0]["CE_OI"]) == pytest.approx(1000.0)
    assert float(df.iloc[0]["CE_ChgOI"]) == pytest.approx(100.0)
    assert float(df.iloc[0]["CE_LTP"]) == pytest.approx(167.0)

