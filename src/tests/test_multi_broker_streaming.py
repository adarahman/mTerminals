import asyncio
from datetime import datetime, timedelta
import json
from pathlib import Path
from types import SimpleNamespace
import threading

import pytest

from brokers.kotak import _md as _kotak_md  # noqa: F401
from brokers.kotak._md import contracts as kotak_contracts
from brokers.kotak.websocket import KotakTickStream
from brokers.shoonya.websocket import ShoonyaTickStream
from brokers.upstox import client as upstox_client
from brokers.upstox.websocket import UpstoxTickStream
from server import feed_manager, runtime_state
from server.feeds import commodity as commodity_feeds
from server.feeds import kotak as kotak_feed
from server.health_runtime import RuntimeHealthSnapshot
from server.market_runtime_assembly import build_market_runtime
from server.runtime_services import ServerRuntimeServices
from server.runtime_stack import _control_broker_feed


def test_commit_selection_and_data_source_reset_baseline_and_provider(monkeypatch):
    selection = SimpleNamespace(
        symbol="NIFTY",
        expiry="10DEC2026",
        data_source="SMARTAPI",
        select_symbol=lambda sym, exp: setattr(selection, "symbol", sym) or setattr(selection, "expiry", exp),
        select_data_source=lambda src: setattr(selection, "data_source", src),
    )
    monkeypatch.setattr(runtime_state, "MARKET_SELECTION", selection, raising=False)
    monkeypatch.setattr(runtime_state, "LIVE_FEED_PROVIDER", "SMARTAPI", raising=False)
    monkeypatch.setattr(runtime_state, "LAST_PAYLOAD", {"expiry": "10DEC2026"}, raising=False)
    monkeypatch.setattr(runtime_state, "LAST_SENT", {"expiry": "10DEC2026"}, raising=False)
    monkeypatch.setattr(runtime_state, "BASELINE_ID", "base-123", raising=False)

    feed_manager._commit_data_source("KOTAK")
    assert selection.data_source == "KOTAK"
    assert runtime_state.LIVE_FEED_PROVIDER == "KOTAK"
    assert runtime_state.LAST_PAYLOAD is None
    assert runtime_state.LAST_SENT is None
    assert runtime_state.BASELINE_ID is None

    monkeypatch.setattr(runtime_state, "LAST_PAYLOAD", {"expiry": "10DEC2026"}, raising=False)
    monkeypatch.setattr(runtime_state, "LAST_SENT", {"expiry": "10DEC2026"}, raising=False)
    monkeypatch.setattr(runtime_state, "BASELINE_ID", "base-456", raising=False)

    cleared = []
    from server.feeds import live_updates

    monkeypatch.setattr(live_updates, "clear_pending", lambda provider=None: cleared.append(provider))
    feed_manager._commit_symbol_selection("BANKNIFTY", "17DEC2026")
    assert runtime_state.BASELINE_ID is None
    assert runtime_state.LAST_PAYLOAD is None
    assert runtime_state.LAST_SENT is None
    assert cleared == ["KOTAK"]


def test_runtime_controls_follow_active_data_source():
    started = []
    stopped = []
    mgr = SimpleNamespace(
        _feed_allowed=lambda provider: provider == "KOTAK",
        _start_live_feed=lambda provider, loop: started.append((provider, loop)),
        _stop_active_broker_feed=lambda provider: stopped.append(provider),
    )
    state = SimpleNamespace(
        USE_SMARTAPI=True,
        LIVE_FEED_PROVIDER="SMARTAPI",
        MARKET_SELECTION=SimpleNamespace(data_source="KOTAK"),
        MARKET_CYCLE_PAUSED=False,
        BROKER_FEED_PAUSED=False,
        MARKET_CYCLE_RESUME_EVENT=threading.Event(),
        SYMBOL_SWITCH_EVENT=threading.Event(),
        MAIN_LOOP="loop-1",
    )

    async def worker():
        return None

    services = ServerRuntimeServices(
        host="127.0.0.1",
        runtime_state=state,
        feed_manager=mgr,
        host_is_loopback=lambda _h: True,
        index_quotes=worker,
        provider_quotes=worker,
        bridge=worker,
        algo_status=worker,
        reconcile=worker,
        live_trading_enabled=False,
        flush_history=lambda: None,
    )
    services.start_live_services("loop-1")
    assert started == [("KOTAK", "loop-1")]
    assert state.LIVE_FEED_PROVIDER == "KOTAK"

    state.LIVE_FEED_PROVIDER = "SMARTAPI"
    _control_broker_feed(False, runtime_state=state, feed_manager=mgr)
    _control_broker_feed(True, runtime_state=state, feed_manager=mgr)
    assert stopped == ["KOTAK"]
    assert started[-1] == ("KOTAK", "loop-1")


def test_health_connections_uses_active_data_source():
    state = SimpleNamespace(
        USE_SMARTAPI=True,
        LIVE_FEED_PROVIDER="SMARTAPI",
        MARKET_SELECTION=SimpleNamespace(data_source="KOTAK"),
        FEEDS={
            "SMARTAPI": SimpleNamespace(connected=True),
            "UPSTOX": SimpleNamespace(connected=False),
            "SHOONYA": SimpleNamespace(connected=False),
            "KOTAK": SimpleNamespace(connected=True),
        },
    )
    snapshot = RuntimeHealthSnapshot(
        runtime_state=state,
        feed_allowed=lambda _p: True,
        market_session_status=lambda _now: "OPEN",
        build_snapshot=lambda **kwargs: kwargs,
    )
    assert snapshot._feed_connections() == (False, False, False)

    state.MARKET_SELECTION.data_source = "UPSTOX"
    state.FEEDS["UPSTOX"].connected = True
    assert snapshot._feed_connections() == (False, True, False)


def test_index_quote_loop_follows_switched_market_data_provider():
    calls = []

    class SmartFake:
        def get_spot_quote(self, sym):
            calls.append(("smart_single", sym))
            return {"ltp": 100.0, "close": 100.0}

        def get_index_quotes_batch(self, symbols):
            calls.append(("smart_batch", tuple(symbols)))
            return {sym: {"ltp": 200.0, "close": 195.0} for sym in symbols}

    class KotakFake:
        def get_spot_quote(self, sym):
            calls.append(("kotak_single", sym))
            return {"ltp": 50000.0, "close": 49500.0}

    active = {"inst": SmartFake()}

    class Proxy:
        def __getattr__(self, name):
            return getattr(active["inst"], name)

    rt = SimpleNamespace(
        USE_INDEX_QUOTES=True,
        USE_CAS_FEED=False,
        USE_SMARTAPI=True,
        USE_QUOTE_PROVIDER=False,
        USE_RELAY=False,
        USE_DELTA=True,
        LIVE_FEED_PROVIDER="SMARTAPI",
        INDEX_QUOTE_SECONDS=20,
        QUOTE_POLL_SECONDS=5,
        FUNDS_POLL_SECONDS=60,
        ALGO_STATUS_POLL_SECONDS=10,
        PIPELINE_TIMEOUT_SECONDS=8,
        MIN_TICK_RECOMPUTE_SECONDS=0.5,
        INDEX_QUOTES={},
        PROVIDER_QUOTES={},
        CAS_INDICATIVE_QUOTES={},
        CONNECTED={"c1"},
        MARKET_CYCLE_PAUSED=False,
        BROKER_FEED_PAUSED=False,
        LIVE_TRADING_ENABLED=False,
        POLL_SECONDS=3,
        LAST_SENT=None,
        BASELINE_ID=None,
        LAST_PAYLOAD=None,
        LAST_PAYLOAD_AT=None,
        PAYLOAD_LOCK=threading.Lock(),
        MARKET_STREAM_LOCK=threading.Lock(),
        FEEDS={},
        ANALYTICS_LOCK=threading.Lock(),
        LAST_ANALYTICS=None,
        LAST_ANALYTICS_AT=0.0,
        ANALYTICS_FAILURES=0,
        SYMBOL_SWITCH_EVENT=threading.Event(),
        TICK_ACTIVITY_EVENT=threading.Event(),
        MARKET_CYCLE_RESUME_EVENT=threading.Event(),
        PIPELINE_STATUS={},
        METRICS=SimpleNamespace(observe_pipeline=lambda *_a: None),
        store_canonical_payload=lambda _p: None,
        store_previous_payload=lambda _p: None,
        MARKET_SELECTION=SimpleNamespace(
            symbol="NIFTY",
            expiry="10DEC2026",
            data_source="SMARTAPI",
            price_source="SPOT",
            futures_expiry=None,
        ),
    )

    from datetime import time as dt_time

    async def noop_coro(*_a, **_kw):
        return None

    market_rt = build_market_runtime(
        runtime_state=rt,
        market_data=Proxy(),
        get_funds=lambda: {},
        get_order_book=lambda: [],
        get_positions=lambda: [],
        position_reconciler=SimpleNamespace(),
        position_reconcile_seconds=10,
        trading_supervisor=SimpleNamespace(
            publish_reconciliation_alert=noop_coro,
            refresh_risk=lambda _positions: None,
            build_status=lambda: {},
        ),
        auto_executor=SimpleNamespace(maybe_execute=noop_coro),
        lot_sizes={},
        index_symbols=["NIFTY", "BANKNIFTY"],
        broadcast=noop_coro,
        report=lambda _m: None,
        spawn_task=lambda _c, *_a: None,
        active_feed_managers=lambda: {},
        feed_allowed=lambda _p: True,
        fetch_all_eod=noop_coro,
        record_today_flow=lambda _d: None,
        eod_task_done=lambda _t: None,
        flow_task_done=lambda _t: None,
        reset_futures_session=lambda: None,
        is_trading_day=lambda: True,
        eod_trigger_time=dt_time(15, 35),
        run_pipeline=noop_coro,
        compute_diff=lambda _a, _b: None,
        market_session_status=lambda: "OPEN",
        paper_price_book=SimpleNamespace(build=lambda: {}),
        paper_engine=SimpleNamespace(
            has_pending_limit_orders=False,
            check_pending_orders=lambda _p: [],
        ),
        paper_portfolio=SimpleNamespace(
            broadcast=noop_coro,
            invalidate_broadcast_cache=lambda: None,
        ),
        fetch_provider_spot_quotes=lambda _s: {},
        store_provider_spot_quotes=lambda _s, _q: None,
    )

    asyncio.run(market_rt.index_quotes.tick())
    assert calls[-1] == ("smart_batch", ("BANKNIFTY",))

    active["inst"] = KotakFake()
    rt.MARKET_SELECTION.data_source = "KOTAK"
    asyncio.run(market_rt.index_quotes.tick())
    assert calls[-1] == ("kotak_single", "BANKNIFTY")
    assert rt.INDEX_QUOTES["BANKNIFTY"]["spot"] == 50000.0


def test_broker_feed_manager_running_detects_dead_stream():
    closed = threading.Event()
    state = SimpleNamespace(stream=SimpleNamespace(_closed_event=closed), aggregator=object())
    mgr = feed_manager.BrokerFeedManager(
        "UPSTOX",
        state=state,
        start=lambda *_a: None,
        switch=lambda *_a: None,
        stop=lambda *_a: None,
        default_symbol="NIFTY",
        main_loop=None,
        log=lambda _m: None,
    )
    assert mgr.running is True
    closed.set()
    assert mgr.running is False

    dead_stream = SimpleNamespace(is_alive=lambda: False)
    state.stream = dead_stream
    assert mgr.running is False


def test_upstox_reconnect_stopped_marks_stream_closed():
    stream = UpstoxTickStream()
    assert stream.is_alive() is True
    stream._handle_reconnect_stopped("401")
    assert stream.is_alive() is False
    assert stream._closed_event.is_set() is True


def test_kotak_feed_resolves_subscribes_and_normalizes_index_ticks(monkeypatch):
    pytest.importorskip("neo_api_client")
    monkeypatch.setattr(
        "brokers.kotak.market_data.list_expiries",
        lambda _sym, exchange=None: ["10-Dec-2026"],
    )
    monkeypatch.setattr(
        "brokers.kotak.market_data.get_atm_chain_tokens",
        lambda _sym, _exp, _strikes, exchange=None: {
            "rows": [
                {"token": "111", "strike": 24000, "type": "CE"},
                {"token": "112", "strike": 24000, "type": "PE"},
            ]
        },
    )

    resolved = kotak_feed.resolve_chain_tokens(
        "NIFTY",
        2,
        None,
        is_bse=lambda sym: sym in {"SENSEX", "BANKEX"},
        parse_expiry=lambda s: s,
        report=lambda _m: None,
    )
    assert resolved is not None
    meta, expiry, index_token = resolved
    assert expiry == "10-Dec-2026"
    assert index_token == "Nifty 50"
    assert meta["Nifty 50"] == {
        "strike": None,
        "option_type": "INDEX",
        "exchange_segment": "nse_cm",
        "is_index": True,
    }

    payload = kotak_feed._build_subscribe_payload(meta)
    stream = KotakTickStream(on_tick=lambda _t: None)
    stream.subscribe(payload)
    assert len(stream._desired_scrips) == 2
    assert ("nse_cm", "Nifty 50") in stream._desired_indices
    assert stream._desired_indices[("nse_cm", "Nifty 50")].instrument_token == "Nifty 50"

    idx_msg = SimpleNamespace(
        type="index",
        name="NIFTY 50",
        trading_symbol=None,
        instrument_token="26000",
        last_traded_price=24123.45,
        close_price=24000.0,
    )
    normalized = KotakTickStream._normalize(idx_msg)
    assert normalized is not None
    assert normalized["token"] == "Nifty 50"
    assert normalized["last_traded_price"] == 24123.45
    assert normalized["closed_price"] == 24000.0

    stream.unsubscribe([{"exchange_segment": "nse_cm", "instrument_token": "Nifty 50", "isIndex": True}])
    assert stream._desired_indices == {}
    stream.stop()
    assert stream.is_alive() is False


def test_tick_listeners_on_upstox_shoonya():
    upstox_ticks = []
    u_stream = UpstoxTickStream(on_tick=lambda _t: None)
    u_stream.add_tick_listener(upstox_ticks.append)
    u_stream._handle_message({
        "type": "live_feed",
        "feeds": {"MCX_FO|999": {"fullFeed": {"marketFF": {"ltpc": {"ltp": 6500.0, "cp": 6400.0}}}}},
    })
    assert len(upstox_ticks) == 1
    assert upstox_ticks[0]["token"] == "MCX_FO|999"

    shoonya_ticks = []
    s_stream = ShoonyaTickStream(on_tick=lambda _t: None)
    s_stream.add_tick_listener(shoonya_ticks.append)
    s_stream._handle_tick({"t": "tf", "e": "MCX", "tk": "777", "lp": "7100.5", "c": "7000"})
    assert len(shoonya_ticks) == 1
    assert shoonya_ticks[0]["token"] == "MCX|777"


def test_commodity_futures_subscribe_and_broadcast_for_upstox(monkeypatch):
    broadcasts = []

    async def fake_broadcast(msg):
        broadcasts.append(msg)

    loop = asyncio.new_event_loop()
    try:
        future_date = (datetime.now() + timedelta(days=15)).strftime("%Y-%m-%d")
        monkeypatch.setattr(
            "brokers.upstox.market_data.UpstoxMarketData._commodity_rows",
            staticmethod(lambda sym, _types=None: (
                [{
                    "instrument_key": "MCX_FO|555",
                    "trading_symbol": "CRUDEOIL 19DEC26 FUT",
                    "lot_size": 100,
                    "expiry": future_date,
                    "instrument_type": "FUTCOM",
                }]
                if sym == "CRUDEOIL"
                else []
            )),
        )
        monkeypatch.setattr(
            feed_manager,
            "_feed_allowed",
            lambda provider: provider == "UPSTOX",
        )

        subscribed = []
        listeners = []
        stream = SimpleNamespace(
            add_tick_listener=lambda fn: listeners.append(fn),
            subscribe=lambda items: subscribed.append(list(items)),
        )
        state = SimpleNamespace(stream=stream, loop=loop)

        commodity_feeds.configure_broadcast(fake_broadcast)
        commodity_feeds.subscribe_commodity_futures("UPSTOX", state, loop)
        assert subscribed == [["MCX_FO|555"]]
        assert len(listeners) == 1

        listeners[0]({
            "token": "MCX_FO|555",
            "last_traded_price": 6250.0,
            "closed_price": 6200.0,
            "volume_trade_for_the_day": 1200,
            "open_interest": 3400,
        })
        loop.run_until_complete(asyncio.sleep(0))

        assert len(broadcasts) == 1
        assert broadcasts[0]["type"] == "commodityQuote"
        assert broadcasts[0]["payload"]["provider"] == "UPSTOX"
        assert broadcasts[0]["payload"]["quote"]["FutSource"] == "UPSTOX_WS"
        assert broadcasts[0]["payload"]["quote"]["LTP"] == 6250.0
    finally:
        commodity_feeds.configure_broadcast(None)
        loop.close()


def test_upstox_dump_memory_cache_avoids_reread(tmp_path: Path, monkeypatch):
    dump_file = tmp_path / "NSE.json"
    dump_file.write_text(json.dumps([{"trading_symbol": "NIFTY"}]), encoding="utf-8")
    monkeypatch.setattr(upstox_client, "_instrument_dump_path", lambda _s: dump_file)

    read_calls = {"n": 0}
    orig_read_text = Path.read_text

    def counting_read_text(self, *args, **kwargs):
        if self == dump_file:
            read_calls["n"] += 1
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counting_read_text)
    first = upstox_client._load_instrument_dump("NSE")
    second = upstox_client._load_instrument_dump("NSE")
    assert first == second == [{"trading_symbol": "NIFTY"}]
    assert read_calls["n"] == 1


def test_kotak_contracts_cache_deduplicates_search_scrip(monkeypatch):
    calls = {"n": 0}

    class FakeClient:
        def search_scrip(self, **_kwargs):
            calls["n"] += 1
            return [
                {
                    "pSymbolName": "NIFTY",
                    "pTrdSymbol": "NIFTY10DEC2624000CE",
                    "pSymbol": "999",
                    "pInstType": "OPTIDX",
                    "pOptionType": "CE",
                    "dStrikePrice": 2400000,
                    "pExpiryDate": 1796860800,
                    "lLotSize": 75,
                }
            ]

    monkeypatch.setattr(kotak_contracts, "_session", SimpleNamespace(client=FakeClient()))
    r1 = kotak_contracts._contracts_for("NIFTY")
    r2 = kotak_contracts._contracts_for("NIFTY")
    assert len(r1) == 1 and r1 == r2
    assert calls["n"] == 1

    monkeypatch.setattr(kotak_contracts, "_session", SimpleNamespace(client=FakeClient()))
    r3 = kotak_contracts._contracts_for("NIFTY")
    assert len(r3) == 1
    assert calls["n"] == 2


def test_batch_quote_cache_normalizes_upstox_and_clears_on_provider_switch(monkeypatch):
    from application.market_pipeline import quotes as pipeline_quotes

    pipeline_quotes.reset_batch_quote_cache()
    try:
        provider_state = {"name": "SMARTAPI", "quotes": {"99926000": {"ltp": 25748.1, "close": 25700.0}}}

        class FakeMarketData:
            def index_tokens(self):
                return {"NIFTY": {"token": "99926000", "exchange": "NSE"}}

            def get_batch_quotes_by_token(self, _exchange, _pairs, **_kwargs):
                return dict(provider_state["quotes"])

        monkeypatch.setattr(pipeline_quotes, "market_data", FakeMarketData())
        monkeypatch.setattr(pipeline_quotes, "get_active_provider", lambda: provider_state["name"])

        smart_res = pipeline_quotes._fetch_all_pills_and_vix_batched_locked()
        assert smart_res["NIFTY"]["ltp"] == 25748.1
        assert pipeline_quotes._BATCH_CACHE.get("NIFTY")["ltp"] == 25748.1

        # Switching to UPSTOX returns raw last_price + ohlc.close (no ltp key);
        # previously _guard_index_quotes rejected it and leaked SmartAPI's 25748.1!
        provider_state["name"] = "UPSTOX"
        provider_state["quotes"] = {
            "99926000": {"last_price": 25763.95, "ohlc": {"close": 25710.0}}
        }
        upstox_res = pipeline_quotes._fetch_all_pills_and_vix_batched_locked()
        assert upstox_res["NIFTY"]["ltp"] == 25763.95
        assert upstox_res["NIFTY"]["close"] == 25710.0
        assert pipeline_quotes._BATCH_CACHE.get("NIFTY")["ltp"] == 25763.95

        # Switching to KOTAK when its batch response is empty must NOT keep UPSTOX's 25763.95
        provider_state["name"] = "KOTAK"
        provider_state["quotes"] = {}
        kotak_res = pipeline_quotes._fetch_all_pills_and_vix_batched_locked()
        assert kotak_res == {}
        assert pipeline_quotes._BATCH_CACHE.get("NIFTY") is None
    finally:
        pipeline_quotes.reset_batch_quote_cache()


def test_live_updates_clear_pending_resolves_waiters_without_broadcast(monkeypatch):
    from server.feeds import live_updates

    sent = []

    async def fake_broadcast(msg):
        sent.append(msg)

    monkeypatch.setattr(live_updates, "_BROADCAST", fake_broadcast)
    monkeypatch.setattr(feed_manager, "_feed_allowed", lambda _p: True)

    async def run():
        task = asyncio.create_task(
            live_updates.sync_and_broadcast("SMARTAPI", {"type": "delta", "payload": {"spot": 100.0}})
        )
        await asyncio.sleep(0)
        assert "SMARTAPI" in live_updates._PENDING_UPDATES
        live_updates.clear_pending("SMARTAPI")
        await task
        assert "SMARTAPI" not in live_updates._PENDING_UPDATES
        assert sent == []

    asyncio.run(run())


def test_subscribe_commodity_futures_covers_near_next_far_slots(monkeypatch):
    from server.feeds import commodity as commodity_feeds

    loop = asyncio.new_event_loop()
    broadcasts = []

    async def fake_broadcast(msg):
        broadcasts.append(msg)

    try:
        contracts_by_slot = {
            "NEAR": {"token": "576264", "symbol": "CRUDEOIL18DEC26FUT", "expiry": "18DEC2026", "lotsize": "100"},
            "NEXT": {"token": "580377", "symbol": "CRUDEOIL19JAN27FUT", "expiry": "19JAN2027", "lotsize": "100"},
            "FAR": {"token": "582828", "symbol": "CRUDEOIL19FEB27FUT", "expiry": "19FEB2027", "lotsize": "100"},
        }
        monkeypatch.setattr(
            "brokers.smartapi.instruments.get_commodity_futures_contract",
            lambda sym, which="NEAR": contracts_by_slot.get(which) if sym == "CRUDEOIL" else None,
        )
        monkeypatch.setattr(
            feed_manager,
            "_feed_allowed",
            lambda provider: provider == "SMARTAPI",
        )

        subscribed = []
        listeners = []
        stream = SimpleNamespace(
            add_tick_listener=lambda fn: listeners.append(fn),
            subscribe=lambda exch, items: subscribed.append((exch, list(items))),
        )
        state = SimpleNamespace(stream=stream, loop=loop)

        commodity_feeds.configure_broadcast(fake_broadcast)
        commodity_feeds.subscribe_commodity_futures("SMARTAPI", state, loop)
        assert len(subscribed) == 1
        assert subscribed[0][1] == ["576264", "580377", "582828"]
        assert len(listeners) == 1

        # A live tick on NEXT contract must resolve to NEXT's expiry and broadcast.
        listeners[0]({
            "token": "580377",
            "last_traded_price": 7441.0,
            "closed_price": 7489.0,
            "volume_trade_for_the_day": 7293,
            "open_interest": 723800,
        })
        loop.run_until_complete(asyncio.sleep(0))

        assert len(broadcasts) == 1
        assert broadcasts[0]["type"] == "commodityQuote"
        assert broadcasts[0]["payload"]["quote"]["Contract"] == "CRUDEOIL19JAN27FUT"
        assert broadcasts[0]["payload"]["quote"]["Expiry"] == "19JAN2027"
        assert broadcasts[0]["payload"]["quote"]["LTP"] == 7441.0
    finally:
        commodity_feeds.configure_broadcast(None)
        loop.close()

