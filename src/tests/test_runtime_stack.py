from types import SimpleNamespace

from server import runtime_stack


class _ResumeEvent:
    def __init__(self):
        self.is_set = True

    def set(self):
        self.is_set = True

    def clear(self):
        self.is_set = False


def test_shared_stream_control_pauses_and_resumes_complete_market_cycle():
    calls = []
    state = SimpleNamespace(
        LIVE_FEED_PROVIDER="SMARTAPI",
        MAIN_LOOP=object(),
        BROKER_FEED_PAUSED=False,
        MARKET_CYCLE_PAUSED=False,
        MARKET_CYCLE_RESUME_EVENT=_ResumeEvent(),
        SYMBOL_SWITCH_EVENT=_ResumeEvent(),
    )
    manager = SimpleNamespace(
        _feed_allowed=lambda _provider: True,
        _start_live_feed=lambda provider, _loop: calls.append(("start", provider)),
        _stop_active_broker_feed=lambda provider: calls.append(("stop", provider)),
    )

    stopped = runtime_stack._control_broker_feed(
        False, runtime_state=state, feed_manager=manager
    )
    assert stopped["enabled"] is False
    assert state.MARKET_CYCLE_PAUSED is True
    assert state.MARKET_CYCLE_RESUME_EVENT.is_set is False
    assert calls == [("stop", "SMARTAPI")]

    started = runtime_stack._control_broker_feed(
        True, runtime_state=state, feed_manager=manager
    )
    assert started["enabled"] is True
    assert state.MARKET_CYCLE_PAUSED is False
    assert state.MARKET_CYCLE_RESUME_EVENT.is_set is True
    assert calls[-1] == ("start", "SMARTAPI")


def test_runtime_stack_composes_services_and_installs_dashboard(monkeypatch):
    calls = []
    supervisor = SimpleNamespace(
        publish_reconciliation_alert=lambda *_args: None,
        build_status=lambda: {},
    )
    live = SimpleNamespace(
        position_reconciler=object(),
        supervisor=supervisor,
        auto_executor=object(),
        submission=SimpleNamespace(handle=lambda _payload: None),
    )
    market = SimpleNamespace(
        funds=SimpleNamespace(start=lambda: None, stop=lambda: None),
        index_quotes=SimpleNamespace(run=lambda: None),
        provider_quotes=SimpleNamespace(run=lambda: None),
        algo_status=SimpleNamespace(run=lambda: None),
        reconciliation=SimpleNamespace(run=lambda: None),
    )
    dashboard = SimpleNamespace(
        handshake=object(),
        message_router=object(),
        query_controller=object(),
        handler=object(),
    )
    application = object()
    monkeypatch.setattr(
        runtime_stack,
        "build_live_trading_runtime",
        lambda **kwargs: calls.append(("live", kwargs)) or live,
    )
    monkeypatch.setattr(
        runtime_stack,
        "build_market_runtime",
        lambda **kwargs: calls.append(("market", kwargs)) or market,
    )
    monkeypatch.setattr(
        runtime_stack,
        "build_dashboard_transport",
        lambda **kwargs: calls.append(("dashboard", kwargs)) or dashboard,
    )
    monkeypatch.setattr(
        runtime_stack,
        "build_server_application",
        lambda **kwargs: calls.append(("application", kwargs)) or application,
    )
    monkeypatch.setattr(
        runtime_stack,
        "configure_feed_orchestration",
        lambda **kwargs: calls.append(("feeds", kwargs)),
    )

    state = SimpleNamespace(
        MARKET_SELECTION=SimpleNamespace(symbol="NIFTY"),
        LAST_PAYLOAD=None,
        LAST_LIVE_POSITIONS=None,
    )
    core = SimpleNamespace(
        broadcast=lambda _message: None,
        paper_portfolio=SimpleNamespace(
            broadcast=lambda _prices: None,
            handshake_snapshot=lambda: ({}, []),
            broadcast_from_feed=lambda _prices: None,
        ),
        analytics=SimpleNamespace(run=lambda: None),
        symbol_switcher=SimpleNamespace(switch=lambda *_args: None),
        data_source_switcher=SimpleNamespace(switch=lambda *_args: None),
        bridge=SimpleNamespace(
            configure_trade_sources=lambda **_kwargs: None,
            configure_mobile_controls=lambda **_kwargs: None,
        ),
    )
    brokers = SimpleNamespace(
        resolve_option_contract=None,
        market_data=SimpleNamespace(find_option_token=lambda *_args: None),
        place_order=lambda *_args: None,
        get_positions=lambda: [],
        get_order_book=lambda: [],
        get_funds=lambda: {},
        BROKER_SERVICES_ENABLED=False,
        fetch_provider_spot_quotes=lambda _symbol: {},
        store_provider_spot_quotes=lambda _symbol, _quotes: None,
        get_smartapi_index_tokens=lambda: {},
        get_candle_data=lambda *_args: None,
        get_index_candles=lambda *_args: None,
    )
    feed_manager = SimpleNamespace(
        _create_background_task=lambda *_args: None,
        _feed_allowed=lambda _provider: False,
    )
    paper_engine = SimpleNamespace(
        cancel_order=lambda _order_id: False,
        modify_order=lambda *_args: False,
    )

    stack = runtime_stack.build_runtime_stack(
        runtime_state=state,
        core_runtime=core,
        live_trading_config=SimpleNamespace(enabled=False),
        paper_engine=paper_engine,
        paper_price_book=SimpleNamespace(build=lambda _payload: {}),
        eod_trigger_time=object(),
        position_reconcile_seconds=120,
        host="127.0.0.1",
        http_port=5500,
        middleware=object(),
        origin_allowed=lambda *_args: True,
        encode=str,
        decode=lambda value: value,
        broker_services=brokers,
        broker_settings=SimpleNamespace(execution_broker="SMARTAPI"),
        feed_manager=feed_manager,
        logger=object(),
        report=lambda *_args: None,
        run_backtest_call=lambda *_args: None,
    )

    assert stack.live_trading is live
    assert stack.market is market
    assert stack.dashboard is dashboard
    dashboard_kwargs = next(kwargs for name, kwargs in calls if name == "dashboard")
    assert dashboard_kwargs["modify_order"] is paper_engine.modify_order
    assert stack.application is application
    assert state.WS_HANDSHAKE is dashboard.handshake
    assert [name for name, _kwargs in calls] == [
        "live",
        "market",
        "dashboard",
        "application",
        "feeds",
    ]
