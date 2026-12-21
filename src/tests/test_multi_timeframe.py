import asyncio
import json
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from analytics.multi_timeframe import analyze, calendar_bars
from server.market_history_api import MarketHistoryApi


def test_indicators_require_sufficient_history():
    rows = [{"t": i * 60000 + 1, "o": i, "h": i + 2, "l": i, "c": i + 1}
            for i in range(1, 61)]
    assert analyze(rows[:10])["trend"] == "Unavailable"
    result = analyze(rows)
    assert result["trend"] == "Bullish"
    assert result["rsi14"] == 100
    assert result["ema200"] is None
    assert result["atr14"] > 0


def test_calendar_bars_use_indian_calendar():
    def bar(date, close):
        timestamp = datetime.fromisoformat(date).replace(tzinfo=ZoneInfo("Asia/Kolkata"))
        return {"t": int(timestamp.timestamp() * 1000), "o": close, "h": close + 1,
                "l": close - 1, "c": close, "v": 10}
    rows = [bar("2025-12-31T09:15", 10), bar("2026-01-01T09:15", 12),
            bar("2026-01-02T09:15", 14)]
    years = calendar_bars(rows, "1y")
    assert len(years) == 2
    assert years[1]["o"] == 12
    assert years[1]["c"] == 14
    assert years[1]["v"] == 20


def test_analysis_endpoint_preserves_source_and_views():
    rows = [{"t": 1700000000000 + i * 86400000, "o": 10, "h": 12,
             "l": 9, "c": 11, "v": 1} for i in range(60)]
    api = MarketHistoryApi(
        state=lambda: {"symbol": "TEST", "broker_services_enabled": True, "index_tokens": {}},
        get_candle_data=lambda *args: [], get_index_candles=lambda *args: [],
        public_history=lambda *args, **kwargs: rows,
    )
    response = asyncio.run(api.history(SimpleNamespace(query={"analysis": "multi", "symbol": "TEST"})))
    data = json.loads(response.text)
    assert len(data["timeframes"]) == 10
    assert data["timeframes"][0]["timeframe"] == "1m"
    assert data["timeframes"][0]["source"] == "public-cache"
    assert data["views"]["Intraday"] == ["1m", "5m", "15m", "30m", "1h"]
    assert data["views"]["Swing"] == ["1h", "4h", "1d"]
