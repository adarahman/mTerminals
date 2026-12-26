"""Unit tests for oi.dispersion, dispersion_cache, COB clustering, and liquidity pulls."""

import time

from application.dispersion_cache import get_cached_constituent_ivs, invalidate
from market.quotes.tick_aggregator import TickAggregator
from oi.dispersion import compute_index_dispersion
from oi.microstructure import detect_cob_clusters, detect_liquidity_pull


def test_index_dispersion_stocks_rich_and_implied_corr():
    constituents = [
        {"symbol": "HDFCBANK", "weightage": 12.0, "atmIV": 22.0},
        {"symbol": "RELIANCE", "weightage": 9.5, "atmIV": 24.0},
        {"symbol": "ICICIBANK", "weightage": 8.0, "atmIV": 20.0},
        {"symbol": "INFY", "weightage": 5.5, "atmIV": 26.0},
    ]
    res = compute_index_dispersion(14.0, constituents)
    assert res["available"] is True
    assert res["constituentsUsed"] == 4
    assert res["weightedConstituentIv"] > 20.0
    assert res["dispersionSpread"] >= 6.0
    assert res["regime"] == "Stocks Rich (Dispersion Pin)"
    assert res["impliedCorrelation"] is not None
    assert 0.0 <= res["impliedCorrelation"] <= 1.0


def test_index_dispersion_fails_gracefully_with_low_coverage():
    res = compute_index_dispersion(
        14.0, [{"symbol": "HDFCBANK", "weightage": 12.0, "atmIV": 20.0}]
    )
    assert res["available"] is False
    assert res["constituentsUsed"] == 1


def test_dispersion_cache_async_refresh():
    invalidate()
    contributors = [
        {"symbol": "HDFCBANK", "weightage": 12.0},
        {"symbol": "RELIANCE", "weightage": 9.0},
        {"symbol": "ICICIBANK", "weightage": 8.0},
    ]
    lookup = {"HDFCBANK": 18.5, "RELIANCE": 21.0, "ICICIBANK": 19.0}
    first = get_cached_constituent_ivs(
        "NIFTY",
        contributors,
        ttl_seconds=60.0,
        fetcher=lambda sym: lookup.get(sym),
    )
    assert first == []
    # Wait briefly for daemon thread to finish populating cache
    deadline = time.monotonic() + 2.0
    cached = []
    while time.monotonic() < deadline:
        cached = get_cached_constituent_ivs(
            "NIFTY", contributors, ttl_seconds=60.0, trigger_refresh=False
        )
        if len(cached) == 3:
            break
        time.sleep(0.02)
    assert len(cached) == 3
    invalidate()


def test_detect_cob_clusters_straddle_vertical_and_ratio():
    changed = [
        {"strike": 24000, "ceVolChg": 500, "peVolChg": 480},
        {"strike": 24100, "ceVolChg": 300},
        {"strike": 24200, "ceVolChg": 600},
    ]
    clusters = detect_cob_clusters(changed)
    patterns = {c["pattern"] for c in clusters}
    assert "Straddle (approx)" in patterns
    assert "CE Ratio 2:1 (approx)" in patterns
    assert all(c["basis"] == "flush_co_movement_approx" for c in clusters)


def test_detect_liquidity_pull_bullish_and_bearish():
    bull = detect_liquidity_pull(
        {"ceBid": 1000, "ceAsk": 2000, "peBid": 1000, "peAsk": 1000},
        {"ceBid": 1000, "ceAsk": 800, "peBid": 1700, "peAsk": 1000},
    )
    assert bull["active"] is True
    assert bull["direction"] == "BULLISH"

    bear = detect_liquidity_pull(
        {"ceBid": 1000, "ceAsk": 1000, "peBid": 1000, "peAsk": 2000},
        {"ceBid": 1600, "ceAsk": 1000, "peBid": 1000, "peAsk": 900},
    )
    assert bear["active"] is True
    assert bear["direction"] == "BEARISH"


def test_tick_aggregator_quote_churn_tracking():
    agg = TickAggregator(
        token_meta={"101": {"strike": 24000, "option_type": "CE"}},
        loop=None,
        broadcast_fn=None,
    )
    agg.on_tick({"token": "101", "last_traded_price": 100.0, "bid_price": 99.5, "ask_price": 100.5})
    agg.on_tick({"token": "101", "last_traded_price": 101.0, "bid_price": 100.5, "ask_price": 101.5})
    assert agg.get_quote_churn_per_min() > 0.0
