"""Unit tests for rich multi-timeframe technical analysis indicators and pivots."""

from __future__ import annotations

from analytics.multi_timeframe import analyze


def _uptrend_bars(count: int = 240):
    bars = []
    base_ts = 1700000000000
    for i in range(count):
        c = 100.0 + i * 0.8 + (1.2 if i % 3 == 0 else -0.4)
        bars.append({
            "t": base_ts + i * 86400_000,
            "o": round(c - 0.5, 2),
            "h": round(c + 1.5, 2),
            "l": round(c - 1.5, 2),
            "c": round(c, 2),
            "v": 10000 + i * 100,
        })
    return bars


def _downtrend_bars(count: int = 240):
    bars = []
    base_ts = 1700000000000
    for i in range(count):
        c = 500.0 - i * 0.9 - (0.6 if i % 2 == 0 else -0.3)
        bars.append({
            "t": base_ts + i * 86400_000,
            "o": round(c + 0.5, 2),
            "h": round(c + 1.5, 2),
            "l": round(c - 1.5, 2),
            "c": round(c, 2),
            "v": 10000,
        })
    return bars


def test_analyze_uptrend_produces_full_investing_style_payload():
    result = analyze(_uptrend_bars(240))
    assert result["trend"] == "Bullish"
    assert result["ema20"] is not None
    assert result["ema50"] is not None
    assert result["ema200"] is not None
    assert result["rsi14"] is not None
    assert result["atr14"] is not None

    ind_names = {item["name"] for item in result["indicators"]}
    assert {
        "RSI(14)",
        "STOCH(9,6)",
        "STOCHRSI(14)",
        "MACD(12,26)",
        "ADX(14)",
        "Williams %R(14)",
        "CCI(14)",
        "ATR(14)",
        "Highs/Lows(14)",
        "Ultimate Oscillator",
        "ROC(10)",
        "Bull/Bear Power(13)",
    }.issubset(ind_names)

    ma_names = [item["name"] for item in result["movingAverages"]]
    assert ma_names == ["MA5", "MA10", "MA20", "MA50", "MA100", "MA200"]
    assert all(item["smaAction"] == "Buy" and item["emaAction"] == "Buy" for item in result["movingAverages"])

    pivots = result["pivots"]
    assert set(pivots.keys()) == {"classic", "fibonacci", "camarilla", "woodie", "demark"}
    for key in ("s3", "s2", "s1", "pivot", "r1", "r2", "r3"):
        assert pivots["classic"][key] is not None
        assert pivots["fibonacci"][key] is not None
        assert pivots["camarilla"][key] is not None
        assert pivots["woodie"][key] is not None
    assert pivots["demark"]["s1"] is not None
    assert pivots["demark"]["pivot"] is not None
    assert pivots["demark"]["r1"] is not None

    summary = result["summary"]
    assert summary["movingAverages"]["label"] == "Strong Buy"
    assert summary["overall"]["label"] in {"Buy", "Strong Buy"}
    assert -1.0 <= summary["overall"]["score"] <= 1.0


def test_analyze_downtrend_yields_sell_consensus():
    result = analyze(_downtrend_bars(240))
    assert result["trend"] == "Bearish"
    assert result["summary"]["movingAverages"]["label"] == "Strong Sell"
    assert result["summary"]["overall"]["label"] in {"Sell", "Strong Sell"}
    assert result["summary"]["overall"]["score"] < 0


def test_analyze_handles_empty_and_short_series():
    empty = analyze([])
    assert empty["count"] == 0
    assert empty["trend"] == "Unavailable"

    short = analyze(_uptrend_bars(3))
    assert short["count"] == 3
    assert short["pivots"] is not None
    assert "summary" in short
