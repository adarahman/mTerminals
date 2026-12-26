"""Finite-difference verification of 3rd-order / cross Greeks in oi.pricing."""

import pytest

from oi.higher_order_greeks import compute_higher_order_greeks_summary
from oi.pricing import (
    bs_color,
    bs_gamma,
    bs_speed,
    bs_ultima,
    bs_vega,
    bs_vomma,
    bs_zomma,
)


def _vega_raw(S, K, T, r, sigma, q):
    return bs_vega(S, K, T, r, sigma, q) * 100.0


@pytest.mark.parametrize("S,K,T,r,sigma,q", [
    (24000.0, 24000.0, 14.0 / 365.0, 0.07, 0.16, 0.0123),
    (24000.0, 24600.0, 30.0 / 365.0, 0.07, 0.22, 0.0),
    (6000.0, 5800.0, 20.0 / 365.0, 0.07, 0.35, 0.07),  # Black-76 (q == r)
])
def test_higher_order_greeks_match_finite_differences(S, K, T, r, sigma, q):
    dS = S * 1e-4
    fd_speed = (bs_gamma(S + dS, K, T, r, sigma, q) - bs_gamma(S - dS, K, T, r, sigma, q)) / (2 * dS)
    assert bs_speed(S, K, T, r, sigma, q) == pytest.approx(fd_speed, rel=1e-4, abs=1e-12)

    dsig = 1e-4
    fd_zomma = (bs_gamma(S, K, T, r, sigma + dsig, q) - bs_gamma(S, K, T, r, sigma - dsig, q)) / (2 * dsig)
    assert bs_zomma(S, K, T, r, sigma, q) == pytest.approx(fd_zomma, rel=1e-4, abs=1e-10)

    dT = 1e-5
    fd_color = (bs_gamma(S, K, T + dT, r, sigma, q) - bs_gamma(S, K, T - dT, r, sigma, q)) / (2 * dT) / 365.0
    assert bs_color(S, K, T, r, sigma, q) == pytest.approx(fd_color, rel=1e-3, abs=1e-10)

    fd_vomma = (_vega_raw(S, K, T, r, sigma + dsig, q) - _vega_raw(S, K, T, r, sigma - dsig, q)) / (2 * dsig)
    assert bs_vomma(S, K, T, r, sigma, q) == pytest.approx(fd_vomma, rel=1e-4, abs=1e-6)

    fd_ultima = (bs_vomma(S, K, T, r, sigma + dsig, q) - bs_vomma(S, K, T, r, sigma - dsig, q)) / (2 * dsig)
    assert bs_ultima(S, K, T, r, sigma, q) == pytest.approx(fd_ultima, rel=1e-3, abs=1e-4)


def test_higher_order_greeks_summary():
    rows = [
        {"strike": 23800, "ceOI": 5000, "peOI": 12000, "ceIV": 16.5, "peIV": 17.5},
        {"strike": 24000, "ceOI": 15000, "peOI": 15000, "ceIV": 15.0, "peIV": 15.2},
        {"strike": 24200, "ceOI": 14000, "peOI": 4000, "ceIV": 14.5, "peIV": 14.8},
    ]
    res = compute_higher_order_greeks_summary(rows, spot=24000.0, dte=7.0, lot_size=75)
    assert res["available"] is True
    assert res["atmStrike"] == 24000
    assert res["strikesUsed"] == 3
    assert res["atmVomma"] is not None
    assert res["totalZommaExp"] is not None
