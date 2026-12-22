import json

from brokers import public_history


class _Response:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def _payload(ts, close):
    return {"chart": {"result": [{
        "timestamp": [ts],
        "indicators": {"quote": [{
            "open": [close - 1], "high": [close + 1],
            "low": [close - 2], "close": [close], "volume": [123],
        }]},
    }]}}


def test_public_history_bootstraps_and_persists_cash_candles(tmp_path, monkeypatch):
    monkeypatch.setattr(public_history.time, "time", lambda: 2_000_000)
    monkeypatch.setattr(public_history.requests, "get", lambda *a, **k: _Response(_payload(1_999_900, 25000)))

    rows = public_history.fetch_public_history("NIFTY", "1m", 5, cache_dir=tmp_path)

    assert rows[0]["c"] == 25000
    saved = list(tmp_path.glob("*.json"))
    assert len(saved) == 1
    assert json.loads(saved[0].read_text())[0]["v"] == 123.0


def test_public_history_never_substitutes_cash_for_futures(tmp_path, monkeypatch):
    called = False

    def unexpected(*args, **kwargs):
        nonlocal called
        called = True

    monkeypatch.setattr(public_history.requests, "get", unexpected)
    rows = public_history.fetch_public_history(
        "NIFTY", "1m", 5, instrument="FUT", expiry="2026-09-24", cache_dir=tmp_path
    )

    assert rows == []
    assert called is False


def test_public_history_folds_unaligned_trailing_quote_into_bucket(tmp_path, monkeypatch):
    t_1245 = 1796627700  # aligned 15m boundary
    t_1249 = t_1245 + 281  # unaligned mid-bucket quote from Yahoo
    monkeypatch.setattr(public_history.time, "time", lambda: t_1249 + 5)
    monkeypatch.setattr(
        public_history.requests,
        "get",
        lambda *a, **k: _Response({
            "chart": {"result": [{
                "timestamp": [t_1245 - 900, t_1245, t_1249],
                "indicators": {"quote": [{
                    "open": [100.0, 102.0, 104.0],
                    "high": [103.0, 105.0, 106.0],
                    "low": [99.0, 101.0, 103.5],
                    "close": [102.0, 104.0, 105.5],
                    "volume": [10, 20, 0],
                }]},
            }]}
        }),
    )

    rows = public_history.fetch_public_history("NIFTY", "15m", 5, cache_dir=tmp_path)

    assert [r["t"] for r in rows] == [(t_1245 - 900) * 1000, t_1245 * 1000]
    assert rows[-1]["o"] == 102.0
    assert rows[-1]["h"] == 106.0
    assert rows[-1]["c"] == 105.5
    assert rows[-1]["v"] == 20.0


def test_public_history_falls_back_from_ns_to_bo_for_bse_only_stocks(tmp_path, monkeypatch):
    seen_urls = []

    class _NotFound:
        def raise_for_status(self):
            raise RuntimeError("404 Not Found")

    def fake_get(url, *args, **kwargs):
        seen_urls.append(url)
        if "FGP.NS" in url:
            return _NotFound()
        return _Response(_payload(1_999_900, 12.45))

    monkeypatch.setattr(public_history.time, "time", lambda: 2_000_000)
    monkeypatch.setattr(public_history.requests, "get", fake_get)

    rows = public_history.fetch_public_history("FGP", "1d", 5, instrument="EQ", cache_dir=tmp_path)

    assert len(seen_urls) == 2
    assert "FGP.NS" in seen_urls[0]
    assert "FGP.BO" in seen_urls[1]
    assert rows[0]["c"] == 12.45


def test_public_history_trims_old_rows_from_cache(tmp_path, monkeypatch):
    now = 2_000_000
    old_ts = (now - 10 * 86400) * 1000
    recent_ts = (now - 600) * 1000
    cache_file = tmp_path / "NIFTY_EQ_CASH_1M_5.json"
    cache_file.write_text(
        json.dumps([
            {"t": old_ts, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
            {"t": recent_ts, "o": 2, "h": 2, "l": 2, "c": 2, "v": 2},
        ]),
        encoding="utf-8",
    )
    monkeypatch.setattr(public_history.time, "time", lambda: now)
    monkeypatch.setattr(
        public_history.requests,
        "get",
        lambda *a, **k: _Response(_payload(now - 60, 25000)),
    )

    rows = public_history.fetch_public_history("NIFTY", "1m", 5, cache_dir=tmp_path)

    assert all(r["t"] >= old_ts + 86400 * 1000 for r in rows)
    saved = json.loads(cache_file.read_text(encoding="utf-8"))
    assert len(saved) == 2
