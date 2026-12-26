"""Unit tests for MCX commodity Black-76 RND, microstructure, and round anchors."""

from analytics.commodity_chain_analytics import build_commodity_chain_analytics


def test_commodity_chain_analytics_exposes_rnd_microstructure_and_round_anchors():
    spot = 6000.0
    rows = []
    for k in range(5500, 6600, 100):
        # Mild smile + live top-of-book depth
        iv = 32.0 + ((k - spot) / 500.0) ** 2 * 4.0
        rows.append(
            {
                "strike": float(k),
                "type": "CE",
                "ltp": max(10.0, (spot - k) + 180.0),
                "oi": 1000.0 if k % 500 == 0 else 250.0,
                "volume": 300.0,
                "iv": iv,
                "depth": {
                    "bidPrice": 170.0,
                    "askPrice": 175.0,
                    "bidQty": 120.0,
                    "askQty": 80.0,
                    "totalBidQty": 600.0,
                    "totalAskQty": 400.0,
                },
            }
        )
        rows.append(
            {
                "strike": float(k),
                "type": "PE",
                "ltp": max(10.0, (k - spot) + 180.0),
                "oi": 900.0 if k % 500 == 0 else 200.0,
                "volume": 250.0,
                "iv": iv + 1.0,
                "depth": {
                    "bidPrice": 165.0,
                    "askPrice": 172.0,
                    "bidQty": 90.0,
                    "askQty": 110.0,
                    "totalBidQty": 450.0,
                    "totalAskQty": 550.0,
                },
            }
        )

    out = build_commodity_chain_analytics(
        {
            "symbol": "CRUDEOIL",
            "spot": spot,
            "lot_size": 100,
            "expiry": "15Jan2027",
            "atm_strike": spot,
            "strike_step": 100,
            "rows": rows,
        }
    )

    rnd = out["implied_distribution"]
    assert rnd["available"] is True
    assert rnd["forward"] == spot  # Black-76 uses futures price directly

    micro = out["microstructure"]
    assert micro["available"] is True
    assert micro["strikesWithDepth"] > 0
    assert micro["ceImbalance"] > 0
    assert micro["peImbalance"] < 0
    assert micro["ceAvgSpreadPct"] > 0

    rna = out["round_number_anchors"]
    assert rna["available"] is True
    assert rna["nearestRoundStrike"] == 6000
    assert rna["clusteringRatio"] > 2.0

    # Equity-only fields must remain intentionally absent on MCX
    assert "vix_straddle" not in out
    assert "expiry_stt_risk" not in out
    assert "dispersion" not in out
