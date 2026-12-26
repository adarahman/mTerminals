"""Unit tests for oi.surface_checks (arbitrage, sticky regime, box spread rate)."""

import math

import pytest

from oi.pricing import bs_call, bs_put
from oi.surface_checks import (
    StickyRegimeTracker,
    compute_box_spread_rate,
    scan_static_arbitrage,
)


def test_scan_static_arbitrage_detects_butterfly_and_calendar():
    rows = [
        {"strike": 23900, "ceLTP": 200.0, "peLTP": 80.0},
        {"strike": 24000, "ceLTP": 180.0, "peLTP": 100.0},  # violates convexity (0.5*200+0.5*100=150 < 180)
        {"strike": 24100, "ceLTP": 100.0, "peLTP": 160.0},
    ]
    term = [
        {"expiry": "2026-12-29", "dte": 7, "atmIV": 25.0},
        {"expiry": "2027-01-28", "dte": 10, "atmIV": 12.0},  # total variance drops sharply
    ]
    res = scan_static_arbitrage(rows, iv_term_structure=term)
    assert res["available"] is True
    assert res["status"] == "Arbitrage Flag"
    assert res["butterflyCount"] == 1
    assert res["butterflyViolations"][0]["side"] == "CE"
    assert res["butterflyViolations"][0]["centerStrike"] == 24000.0
    assert res["calendarCount"] == 1


def test_sticky_regime_tracker_strike_vs_delta():
    tracker = StickyRegimeTracker(min_spot_move_pct=0.001)
    # Fixed-strike curve stays identical when spot jumps 24000 -> 24200
    base_rows = [
        {"strike": k, "ceIV": 15.0 + (24000.0 - k) / 500.0, "peIV": 15.0 + (24000.0 - k) / 500.0}
        for k in range(23600, 24500, 100)
    ]
    r0 = tracker.update_and_classify("NIFTY", "2026-12-29", 24000.0, base_rows)
    assert r0["regime"] == "Warming Up"

    r1 = tracker.update_and_classify("NIFTY", "2026-12-29", 24200.0, base_rows)
    assert r1["regime"] == "Sticky-Strike"

    # Sticky-delta: IV shifts with moneyness (new spot 24400 has same skew relative to 24400)
    tracker2 = StickyRegimeTracker(min_spot_move_pct=0.001)
    tracker2.update_and_classify("NIFTY", "2026-12-29", 24000.0, base_rows)
    delta_rows = [
        {"strike": k, "ceIV": 15.0 - math.log(k / 24400.0) * 48.0, "peIV": 15.0 - math.log(k / 24400.0) * 48.0}
        for k in range(23600, 24500, 100)
    ]
    r2 = tracker2.update_and_classify("NIFTY", "2026-12-29", 24400.0, delta_rows)
    assert r2["regime"] == "Sticky-Delta"


def test_compute_box_spread_rate_recovers_risk_free_rate():
    spot, r, q, dte, sigma = 24000.0, 0.075, 0.012, 30.0, 0.15
    t = dte / 365.0
    rows = []
    for k in (23800.0, 23900.0, 24000.0, 24100.0, 24200.0):
        rows.append(
            {
                "strike": k,
                "ceLTP": bs_call(spot, k, t, r, sigma, q),
                "peLTP": bs_put(spot, k, t, r, sigma, q),
            }
        )
    res = compute_box_spread_rate(rows, spot=spot, dte=dte, risk_free_rate=0.07)
    assert res["available"] is True
    assert res["impliedRatePct"] == pytest.approx(7.5, abs=0.05)
    assert res["spreadBps"] == pytest.approx(50, abs=5)
