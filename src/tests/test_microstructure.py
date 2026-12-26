"""Unit tests for WS depth forwarding, quote-rule flow, and oi.microstructure."""

from market.quotes.tick_aggregator import TickAggregator
from oi.microstructure import compute_chain_microstructure


def _make_agg():
    return TickAggregator(
        token_meta={"101": {"strike": 24000, "option_type": "CE"}},
        loop=None,
        broadcast_fn=None,
    )


def test_tick_aggregator_forwards_depth_and_classifies_quote_rule_flow():
    agg = _make_agg()

    # Initial tick sets baseline volume & bid/ask quote (bid=100, ask=102)
    agg.on_tick(
        {
            "token": "101",
            "last_traded_price": 101.0,
            "volume_trade_for_the_day": 1000,
            "best_5_buy_data": [{"price": 100.0, "quantity": 500, "no of orders": 4}],
            "best_5_sell_data": [{"price": 102.0, "quantity": 200, "no of orders": 2}],
            "total_buy_quantity": 5000,
            "total_sell_quantity": 2500,
        }
    )
    row = agg._buffer[24000]
    assert row["ceBid"] == 100.0
    assert row["ceAsk"] == 102.0
    assert row["ceBidQty"] == 500
    assert row["ceAskQty"] == 200
    assert row["ceTotalBidQty"] == 5000
    assert row["ceTotalAskQty"] == 2500

    # Print at Ask (102.0) with +300 volume -> buyer-initiated
    agg.on_tick(
        {
            "token": "101",
            "last_traded_price": 102.0,
            "volume_trade_for_the_day": 1300,
        }
    )
    row = agg._buffer[24000]
    assert row["ceAggBuyVol"] == 300
    assert row["ceAggSellVol"] == 0
    assert row["ceAggDelta"] == 300
    assert row["ceAggBasis"] == "snapshot_approx_quote_rule"

    # Print at Bid (100.0) with +100 volume -> seller-initiated
    agg.on_tick(
        {
            "token": "101",
            "last_traded_price": 100.0,
            "volume_trade_for_the_day": 1400,
        }
    )
    row = agg._buffer[24000]
    assert row["ceAggBuyVol"] == 300
    assert row["ceAggSellVol"] == 100
    assert row["ceAggDelta"] == 200

    # Reset clears accumulators
    agg.reset_session()
    assert agg._agg_flow == {}
    assert agg._last_quote == {}


def test_compute_chain_microstructure_imbalance_and_spread_widening():
    rows = [
        {
            "strike": 23900,
            "ceBid": 150.0, "ceAsk": 156.0, "ceTotalBidQty": 3000, "ceTotalAskQty": 1000,
            "peBid": 50.0, "peAsk": 51.0, "peTotalBidQty": 1000, "peTotalAskQty": 3000,
            "ceAggBuyVol": 800, "ceAggSellVol": 200,
            "peAggBuyVol": 100, "peAggSellVol": 400,
        },
        {
            "strike": 24000,
            "ceBid": 100.0, "ceAsk": 104.0, "ceTotalBidQty": 4000, "ceTotalAskQty": 2000,
            "peBid": 95.0, "peAsk": 97.0, "peTotalBidQty": 1500, "peTotalAskQty": 3500,
            "ceAggBuyVol": 500, "ceAggSellVol": 100,
            "peAggBuyVol": 200, "peAggSellVol": 300,
        },
    ]
    res = compute_chain_microstructure(
        rows,
        spot=24000.0,
        baseline_ce_spread_pct=2.0,
    )
    assert res["available"] is True
    assert res["strikesWithDepth"] == 2
    assert res["ceImbalance"] > 0.3
    assert res["peImbalance"] < -0.3
    assert res["bias"] == "Call Bid Heavy"
    assert res["spreadWidening"] is True
    assert res["hasAggFlow"] is True
    assert res["ceAggDelta"] == 1000
    assert res["peAggDelta"] == -400
