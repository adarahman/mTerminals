"""Unit tests for oi.rnd (Breeden-Litzenberger implied probability distribution)."""

import math

import pytest

from oi.rnd import compute_implied_distribution


def _flat_iv_chain(spot=24000.0, iv=15.0, n_each=10, step=100.0):
    rows = []
    for i in range(-n_each, n_each + 1):
        k = spot + i * step
        rows.append({"strike": k, "ceIV": iv, "peIV": iv})
    return rows


def test_rnd_flat_iv_approximates_lognormal():
    spot = 24000.0
    dte = 14.0
    iv = 16.0
    res = compute_implied_distribution(
        _flat_iv_chain(spot=spot, iv=iv, n_each=18, step=100.0),
        spot=spot,
        dte=dte,
        dividend_yield=0.0,
        risk_free_rate=0.07,
    )
    assert res["available"] is True
    assert res["strikesUsed"] == 37
    expected_fwd = spot * math.exp(0.07 * dte / 365.0)
    expected_std = expected_fwd * (iv / 100.0) * math.sqrt(dte / 365.0)
    assert abs(res["impliedMean"] - expected_fwd) < 120.0
    assert abs(res["impliedStd"] - expected_std) < 140.0
    assert res["rawNegativeMassPct"] < 2.0
    assert 40.0 <= res["probAboveSpot"] <= 65.0
    assert res["percentiles"]["p10"] < res["percentiles"]["p50"] < res["percentiles"]["p90"]
    assert len(res["points"]) >= 20
    assert res["isBimodal"] is False


def test_rnd_put_skew_produces_negative_skewness():
    spot = 24000.0
    rows = []
    for i in range(-15, 16):
        k = spot + i * 100.0
        # Strong downside put skew
        iv = 14.0 + max(0.0, (spot - k) / 1000.0) * 8.0 + max(0.0, (k - spot) / 1000.0) * 0.5
        rows.append({"strike": k, "ceIV": iv, "peIV": iv})
    res = compute_implied_distribution(rows, spot=spot, dte=10.0)
    assert res["available"] is True
    assert res["impliedSkewness"] < -0.15


def test_rnd_w_shaped_smile_or_wings_increases_kurtosis():
    spot = 24000.0
    flat_res = compute_implied_distribution(
        _flat_iv_chain(spot=spot, iv=14.0, n_each=25, step=100.0),
        spot=spot,
        dte=14.0,
    )
    rows = []
    for i in range(-25, 26):
        k = spot + i * 100.0
        m = (k - spot) / 1000.0
        iv = 12.0 + 4.5 * (m * m)
        rows.append({"strike": k, "ceIV": iv, "peIV": iv})
    smile_res = compute_implied_distribution(rows, spot=spot, dte=14.0)
    assert smile_res["available"] is True
    assert smile_res["impliedExcessKurtosis"] > flat_res["impliedExcessKurtosis"] + 0.3


def test_rnd_insufficient_strikes_fails_gracefully():
    rows = [
        {"strike": 23900, "ceIV": 15.0, "peIV": 15.0},
        {"strike": 24000, "ceIV": 15.0, "peIV": 15.0},
        {"strike": 24100, "ceIV": 15.0, "peIV": 15.0},
    ]
    res = compute_implied_distribution(rows, spot=24000.0, dte=7.0)
    assert res["available"] is False
    assert res["strikesUsed"] == 3
