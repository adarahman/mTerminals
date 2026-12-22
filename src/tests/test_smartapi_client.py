"""Unit tests for brokers/smartapi_client.py's SmartApiSession — the
session/retry/re-login layer everything else in that module funnels
through via SmartApiSession.call(). None of this had direct test
coverage before (see conftest.py's smartapi_modules fixture for why the
module previously couldn't even be imported in a test process), even
though an unattended algo depends entirely on this layer recovering from
network blips, rate limits, and expired sessions on its own.

These tests never touch the network or a real SmartConnect instance —
SmartApiSession._login() is monkeypatched to install a MagicMock in
place of the real SmartAPI SDK object, and `time.sleep` /
`_rate_limit_wait` are stubbed out so retry/backoff paths run instantly
instead of actually sleeping.
"""
import threading
import requests
import pytest
from unittest.mock import MagicMock


@pytest.fixture
def session(smartapi_modules, monkeypatch):
    smartapi_client, _ = smartapi_modules

    # Never actually hit the rate-limit spacing sleep in these tests —
    # the module-level _rate_limit_last_ts dict persists across tests in
    # the session, so without this, unrelated tests calling the same
    # fn_name back-to-back would pick up real (if small) sleeps.
    monkeypatch.setattr(smartapi_client, "_rate_limit_wait", lambda fn_name: None)
    # Retry/backoff paths call time.sleep directly (not _rate_limit_wait)
    # — stub that too so backoff tests don't actually wait.
    monkeypatch.setattr(smartapi_client.time, "sleep", lambda *a, **k: None)

    sess = smartapi_client.SmartApiSession()
    mock_api = MagicMock()
    login_calls = {"n": 0}

    def fake_login():
        # Simplification: every (re-)login installs the SAME mock object
        # rather than a fresh SmartConnect instance, since these tests
        # care about call()'s retry/re-login *decisions*, not about
        # SmartConnect construction itself.
        login_calls["n"] += 1
        sess._smart_api = mock_api
        sess._login_time = smartapi_client.datetime.now()

    monkeypatch.setattr(sess, "_login", fake_login)

    sess.mock_api = mock_api
    sess.login_calls = login_calls
    return sess


# ── ensure_session / login caching ──────────────────────────────────────

def test_ensure_session_logs_in_once_and_reuses_same_day(session):
    session.ensure_session()
    session.ensure_session()
    assert session.login_calls["n"] == 1


def test_ensure_session_relogs_in_after_stale_day(session):
    session.ensure_session()
    assert session.login_calls["n"] == 1

    # Simulate crossing midnight without a restart.
    session._login_time = session._login_time.replace(year=session._login_time.year - 1)
    session.ensure_session()
    assert session.login_calls["n"] == 2


# ── happy path ───────────────────────────────────────────────────────────

def test_call_happy_path_returns_result_unmodified(session):
    session.mock_api.someMethod.return_value = {"status": True, "data": {"x": 1}}
    result = session.call("someMethod", 1, 2, kw=3)
    assert result == {"status": True, "data": {"x": 1}}
    session.mock_api.someMethod.assert_called_once_with(1, 2, kw=3)
    assert session.login_calls["n"] == 1


def test_atm_chain_token_resolution_skips_option_quote_batch(
    smartapi_modules, monkeypatch
):
    smartapi_client, _ = smartapi_modules
    contracts = {
        (25000, "CE"): {"tradingsymbol": "NIFTY28AUG25000CE", "token": "101"},
        (25000, "PE"): {"tradingsymbol": "NIFTY28AUG25000PE", "token": "102"},
    }
    monkeypatch.setitem(
        smartapi_client._scrip_indexes["chain"],
        ("NFO", "NIFTY", "28AUG2026"),
        contracts,
    )
    monkeypatch.setattr(smartapi_client, "_load_scrip_master", lambda: None)
    monkeypatch.setattr(smartapi_client, "_canonical_underlying", lambda _symbol: "NIFTY")
    monkeypatch.setattr(smartapi_client, "get_spot_quote", lambda _symbol: {"ltp": 25000})
    monkeypatch.setattr(smartapi_client, "_round_to_strike", lambda *_args: 25000)
    monkeypatch.setattr(smartapi_client, "_get_strike_interval", lambda _symbol: 100)
    monkeypatch.setattr(
        smartapi_client,
        "get_batch_quotes",
        lambda *_args, **_kwargs: pytest.fail("token resolution must not fetch option quotes"),
    )

    chain = smartapi_client.get_atm_chain_tokens(
        "NIFTY", "28AUG2026", strikes_around_atm=0
    )

    assert [row["token"] for row in chain["rows"]] == ["101", "102"]
    assert all("ltp" not in row for row in chain["rows"])


def test_atm_chain_still_returns_quote_enriched_rows(smartapi_modules, monkeypatch):
    smartapi_client, _ = smartapi_modules
    contracts = {
        (25000, "CE"): {"tradingsymbol": "NIFTY28AUG25000CE", "token": "101"},
    }
    monkeypatch.setitem(
        smartapi_client._scrip_indexes["chain"],
        ("NFO", "NIFTY", "28AUG2026"),
        contracts,
    )
    monkeypatch.setattr(smartapi_client, "_load_scrip_master", lambda: None)
    monkeypatch.setattr(smartapi_client, "_canonical_underlying", lambda _symbol: "NIFTY")
    monkeypatch.setattr(smartapi_client, "get_spot_quote", lambda _symbol: {"ltp": 25000})
    monkeypatch.setattr(smartapi_client, "_round_to_strike", lambda *_args: 25000)
    monkeypatch.setattr(smartapi_client, "_get_strike_interval", lambda _symbol: 100)
    monkeypatch.setattr(
        smartapi_client,
        "get_batch_quotes",
        lambda _exchange, pairs, mode: {
            pairs[0][0]: {"ltp": 123.45, "opnInterest": 1000}
        },
    )

    chain = smartapi_client.get_atm_chain(
        "NIFTY", "28AUG2026", strikes_around_atm=0
    )

    assert chain["spot"] == 25000
    assert chain["rows"][0]["token"] == "101"
    assert chain["rows"][0]["ltp"] == 123.45
    assert chain["rows"][0]["oi"] == 1000


def test_call_result_with_unrelated_error_code_returned_as_is(session):
    """An error dict whose errorcode isn't one of the recognized
    rate-limit/token codes (e.g. a plain order rejection) should be
    passed straight back to the caller, not retried."""
    rejected = {"status": False, "errorcode": "AB9999", "message": "Order rejected: price out of range"}
    session.mock_api.someMethod.return_value = rejected
    result = session.call("someMethod")
    assert result == rejected
    assert session.mock_api.someMethod.call_count == 1
    assert session.login_calls["n"] == 1


# ── transient network errors: retry once, no re-login ───────────────────

def test_call_retries_once_on_network_error_without_relogin(session):
    session.mock_api.someMethod.side_effect = [
        requests.exceptions.ConnectionError("connection reset"),
        {"status": True, "data": "ok"},
    ]
    result = session.call("someMethod")
    assert result == {"status": True, "data": "ok"}
    assert session.mock_api.someMethod.call_count == 2
    assert session.login_calls["n"] == 1  # no re-login for a plain network blip


def test_call_network_error_persists_returns_status_false(session):
    session.mock_api.someMethod.side_effect = [
        requests.exceptions.Timeout("timed out"),
        requests.exceptions.Timeout("timed out again"),
    ]
    result = session.call("someMethod")
    assert result["status"] is False
    assert "timed out again" in result["message"]
    assert session.login_calls["n"] == 1


# ── rate limiting: escalating backoff, no re-login ──────────────────────

def test_call_rate_limited_exception_retries_then_succeeds(session):
    session.mock_api.someMethod.side_effect = [
        Exception("Access denied because of exceeding access rate"),
        {"status": True, "data": "recovered"},
    ]
    result = session.call("someMethod")
    assert result == {"status": True, "data": "recovered"}
    assert session.login_calls["n"] == 1  # rate limiting is not an auth problem


def test_call_rate_limited_result_dict_retries_then_succeeds(session):
    session.mock_api.someMethod.side_effect = [
        {"status": False, "message": "Access rate exceeded"},
        {"status": True, "data": "ok"},
    ]
    result = session.call("someMethod")
    assert result == {"status": True, "data": "ok"}
    assert session.login_calls["n"] == 1


def test_call_rate_limited_exhausts_retries_returns_status_false(session):
    from brokers.smartapi.client import _RATE_LIMIT_MAX_RETRIES
    always_rate_limited = Exception("too many requests")
    # 1 initial attempt (in call()) + _RATE_LIMIT_MAX_RETRIES attempts in
    # _retry_after_rate_limit — all rate-limited, all give up eventually.
    total_attempts = 1 + _RATE_LIMIT_MAX_RETRIES
    session.mock_api.someMethod.side_effect = [always_rate_limited] * total_attempts
    result = session.call("someMethod")
    assert result["status"] is False
    assert session.mock_api.someMethod.call_count == total_attempts
    assert session.login_calls["n"] == 1  # still never treated as an auth problem


def test_call_supports_a_bounded_optional_rate_limit_budget(session):
    always_rate_limited = Exception("too many requests")
    session.mock_api.someMethod.side_effect = [always_rate_limited] * 2

    result = session.call(
        "someMethod",
        _rate_limit_max_retries=1,
        _rate_limit_backoff_s=0.25,
    )

    assert result["status"] is False
    assert session.mock_api.someMethod.call_count == 2
    assert session.login_calls["n"] == 1


# ── generic/unrecognized exceptions: re-login and retry once ────────────

def test_call_generic_exception_triggers_relogin_and_retries(session):
    session.mock_api.someMethod.side_effect = [
        ValueError("some unexpected SDK error"),
        {"status": True, "data": "recovered"},
    ]
    result = session.call("someMethod")
    assert result == {"status": True, "data": "recovered"}
    assert session.login_calls["n"] == 2  # initial login + the re-login retry
    assert session.mock_api.someMethod.call_count == 2


# ── recognized token/session error codes: re-login and retry once ───────

@pytest.mark.parametrize("errorcode", ["AG8001", "AG8002", "AB1010", "AB1050"])
def test_call_token_error_code_triggers_relogin_and_retries(session, errorcode):
    session.mock_api.someMethod.side_effect = [
        {"status": False, "errorcode": errorcode, "message": "invalid/expired token"},
        {"status": True, "data": "ok"},
    ]
    result = session.call("someMethod")
    assert result == {"status": True, "data": "ok"}
    assert session.login_calls["n"] == 2
    assert session.mock_api.someMethod.call_count == 2


def test_place_order_reuses_existing_caller_tag_without_submission(smartapi_modules, monkeypatch):
    smartapi_client, _ = smartapi_modules
    monkeypatch.setattr(smartapi_client, "_find_order_by_tag", lambda tag, **kwargs: "ORDER123")
    submit_calls = []
    monkeypatch.setattr(
        smartapi_client._session, "call",
        lambda *args, **kwargs: submit_calls.append((args, kwargs)),
    )

    result = smartapi_client.place_order(
        "NIFTY", "123", "NFO", "BUY", 65, order_tag="liveorder00000001",
    )

    assert result == "ORDER123"
    assert submit_calls == []


def test_place_order_fails_closed_when_tag_preflight_is_unavailable(smartapi_modules, monkeypatch):
    smartapi_client, _ = smartapi_modules

    def unavailable(tag, **kwargs):
        raise RuntimeError("order book unavailable")

    monkeypatch.setattr(smartapi_client, "_find_order_by_tag", unavailable)
    submit_calls = []
    monkeypatch.setattr(
        smartapi_client._session, "call",
        lambda *args, **kwargs: submit_calls.append((args, kwargs)),
    )

    with pytest.raises(smartapi_client.BrokerError, match="cannot verify order tag"):
        smartapi_client.place_order(
            "NIFTY", "123", "NFO", "BUY", 65, order_tag="liveorder00000001",
        )
    assert submit_calls == []


def test_get_spot_quote_coalesces_concurrent_cold_cache_requests(
    smartapi_modules, monkeypatch
):
    smartapi_client, _ = smartapi_modules

    # Isolate this test from the session-scoped module cache.
    monkeypatch.setattr(
        smartapi_client,
        "_quote_cache",
        smartapi_client.TTLKeyCache(ttl_seconds=60),
    )
    monkeypatch.setattr(
        smartapi_client,
        "get_index_tokens",
        lambda: {"NIFTY": {"exchange": "NSE", "token": "999"}},
    )

    calls = []
    started = threading.Event()
    release = threading.Event()

    def fake_call(fn_name, exchange, symbol, token):
        calls.append((fn_name, exchange, symbol, token))
        started.set()
        assert release.wait(timeout=2)
        return {
            "status": True,
            "data": {
                "ltp": "25000",
                "open": "24900",
                "high": "25100",
                "low": "24800",
                "close": "24950",
            },
        }

    monkeypatch.setattr(smartapi_client._session, "call", fake_call)

    results = []

    def worker():
        results.append(smartapi_client.get_spot_quote("NIFTY"))

    first = threading.Thread(target=worker)
    second = threading.Thread(target=worker)

    first.start()
    assert started.wait(timeout=2)

    second.start()

    # Give the second caller enough time to enter the in-flight path.
    second.join(timeout=0.1)
    release.set()

    first.join(timeout=2)
    second.join(timeout=2)

    assert len(calls) == 1
    assert len(results) == 2
    assert results[0] == results[1]
    assert results[0]["ltp"] == 25000


def test_get_index_quotes_batch_matches_by_token_not_display_name(
    smartapi_modules, monkeypatch
):
    smartapi_client, _ = smartapi_modules
    monkeypatch.setattr(smartapi_client, "_quote_cache_get", lambda _s: None)
    monkeypatch.setattr(smartapi_client, "_quote_cache_set", lambda _s, _q: None)
    monkeypatch.setattr(
        smartapi_client,
        "get_index_tokens",
        lambda: {
            "NIFTY": {"exchange": "NSE", "token": "99926000"},
            "INDIA VIX": {"exchange": "NSE", "token": "99926017"},
        },
    )
    monkeypatch.setattr(
        smartapi_client,
        "get_batch_quotes",
        lambda *_args, **_kwargs: pytest.fail("must match index quotes by token"),
    )
    monkeypatch.setattr(
        smartapi_client,
        "get_batch_quotes_by_token",
        lambda exchange, pairs, mode="FULL": {
            "99926000": {"tradingSymbol": "Nifty 50", "ltp": 25728.55, "open": 25600, "high": 25800, "low": 25550, "close": 25650},
            "99926017": {"tradingSymbol": "India VIX", "ltp": 13.39, "open": 14.0, "high": 14.2, "low": 13.1, "close": 14.16},
        },
    )

    result = smartapi_client.get_index_quotes_batch(["NIFTY", "INDIA VIX"])
    assert result["NIFTY"]["ltp"] == 25728.55
    assert result["INDIA VIX"]["ltp"] == 13.39


def test_get_candle_data_enters_cooldown_after_rate_limit_exhaustion(smartapi_modules, session, monkeypatch):
    smartapi_client, _ = smartapi_modules
    smartapi_client._clear_endpoint_cooldown("getCandleData")
    session.mock_api.getCandleData.side_effect = [
        {"status": False, "errorcode": "AB1021", "message": "Too many requests"},
        {"status": False, "errorcode": "AB1021", "message": "Too many requests"},
    ]

    first = session.call("getCandleData", {}, _rate_limit_max_retries=1, _rate_limit_backoff_s=0.1)
    second = session.call("getCandleData", {}, _rate_limit_max_retries=1, _rate_limit_backoff_s=0.1)

    assert first["status"] is False
    assert second["status"] is False
    assert "cooldown" in second["message"].lower()
    assert session.mock_api.getCandleData.call_count == 2
    smartapi_client._clear_endpoint_cooldown("getCandleData")
