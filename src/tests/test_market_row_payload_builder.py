import pandas as pd

from application.payload_builders.market_rows import (
    build_bid_ask_map,
    build_capital_map,
    build_chain_rows,
)


def test_market_row_builder_combines_chain_depth_and_capital():
    depth = build_bid_ask_map(pd.DataFrame([{
        "StrikePrice": 25000, "CE_BidPrice": 99.5, "PE_AskPrice": 101.5,
        "CE_BidQty": 10, "CE_AskQty": 11, "PE_BidQty": 12, "PE_AskQty": 13,
        "CE_BuyQty": 100, "CE_SellQty": 110, "PE_BuyQty": 120, "PE_SellQty": 130,
    }]))
    capital = build_capital_map(pd.DataFrame([{
        "strike": 25000, "ce_premium_locked": 1234.56, "footprint_score": 88.8,
    }]))
    master = pd.DataFrame([{
        "strike": 25000, "ce_ltp": 100, "pe_ltp": 101,
        "ce_oi": 1000, "pe_oi": 900, "ce_iv": 12.345, "pe_iv": None,
    }])

    row = build_chain_rows(master, 25000, depth, capital)[0]

    assert row["atm"] is True
    assert row["ceBid"] == 99.5
    assert row["peTotalAskQty"] == 130
    assert row["cePremiumLocked"] == 1234.56
    assert row["footprintScore"] == 88.8
    assert row["peIV"] is None
    assert row["ceDepth"]["buy"] == [{"price": 99.5, "qty": 10, "orders": None}]
    assert row["peDepth"]["sell"] == [{"price": 101.5, "qty": 13, "orders": None}]


def test_depth_extractor_supports_5level_smartapi_and_shoonya_and_empty():
    from market.depth import extract_quote_depth

    smart = extract_quote_depth({
        "totBuyQuan": 5000,
        "totSellQuan": 6200,
        "depth": {
            "buy": [
                {"price": 120.5, "quantity": 130, "orders": 3},
                {"price": 120.0, "quantity": 260, "orders": 5},
            ],
            "sell": [
                {"price": 121.0, "quantity": 65, "orders": 2},
            ],
        },
    })
    assert smart["bidPrice"] == 120.5
    assert smart["bidQty"] == 130
    assert smart["askPrice"] == 121.0
    assert smart["askQty"] == 65
    assert smart["totalBidQty"] == 5000
    assert smart["totalAskQty"] == 6200
    assert len(smart["buy"]) == 2
    assert smart["buy"][1] == {"price": 120.0, "qty": 260, "orders": 5}

    shoonya = extract_quote_depth({
        "bp1": "99.10", "bq1": "50", "bo1": "1",
        "sp1": "99.90", "sq1": "75", "so1": "2",
        "tbq": "1000", "tsq": "1200",
    })
    assert shoonya["bidPrice"] == 99.1
    assert shoonya["askPrice"] == 99.9
    assert shoonya["totalBidQty"] == 1000
    assert shoonya["totalAskQty"] == 1200

    empty = extract_quote_depth({})
    assert empty["buy"] == []
    assert empty["sell"] == []
    assert empty["bidPrice"] is None
    assert empty["askPrice"] is None

    kotak = extract_quote_depth({
        "total_buy": "78600",
        "total_sell": "58700",
        "depth": {
            "buy": [{"price": "7439.0000", "quantity": "200", "orders": "1"}],
            "sell": [{"price": "7440.0000", "quantity": "100", "orders": "1"}],
        },
    })
    assert kotak["bidPrice"] == 7439.0
    assert kotak["bidQty"] == 200
    assert kotak["askPrice"] == 7440.0
    assert kotak["askQty"] == 100
    assert kotak["totalBidQty"] == 78600
    assert kotak["totalAskQty"] == 58700

    smart_ws = extract_quote_depth({
        "total_buy_quantity": 793.0,
        "total_sell_quantity": 577.0,
        "best_5_buy_data": [{"quantity": 4, "price": 7442.0, "no of orders": 3}],
        "best_5_sell_data": [{"quantity": 11, "price": 7444.0, "no of orders": 4}],
    })
    assert smart_ws["bidPrice"] == 7442.0
    assert smart_ws["buy"][0] == {"price": 7442.0, "qty": 4, "orders": 3}
    assert smart_ws["askPrice"] == 7444.0
    assert smart_ws["sell"][0] == {"price": 7444.0, "qty": 11, "orders": 4}
    assert smart_ws["totalBidQty"] == 793
    assert smart_ws["totalAskQty"] == 577
