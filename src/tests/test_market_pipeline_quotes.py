from application.market_pipeline.quotes import (
    _BATCH_CACHE,
    fetch_sensex_ticker_smartapi,
    fetch_ticker_payload_smartapi,
    _index_pairs_by_exchange,
    _quotes_by_symbol,
)


def test_index_pairs_extract_tokens_and_group_by_exchange():
    tokens = {
        "NIFTY": {"exchange": "NSE", "token": "99926000"},
        "SENSEX": {"exchange": "BSE", "token": "99919000"},
    }

    pairs = _index_pairs_by_exchange(tokens, include_vix=True)

    assert pairs == {
        "NSE": [("NIFTY", "99926000"), ("India VIX", "99926017")],
        "BSE": [("SENSEX", "99919000")],
    }


def test_index_pairs_prefers_provider_indiavix_token():
    tokens = {
        "NIFTY": {"exchange": "NSE", "token": "NSE_INDEX|Nifty 50"},
        "INDIAVIX": {"exchange": "NSE", "token": "NSE_INDEX|India VIX"},
    }

    pairs = _index_pairs_by_exchange(tokens, include_vix=True)

    assert pairs == {
        "NSE": [
            ("NIFTY", "NSE_INDEX|Nifty 50"),
            ("India VIX", "NSE_INDEX|India VIX"),
        ],
    }


def test_batch_rows_are_rekeyed_from_tokens_to_consumer_symbols():
    row = {"symbolToken": "99926017", "ltp": 13.5}

    quotes = _quotes_by_symbol(
        [("India VIX", "99926017")],
        {"99926017": row},
    )

    assert quotes == {"India VIX": row}


def test_default_ticker_payload_uses_cached_symbols():
    _BATCH_CACHE.refill(
        {"NIFTY": {"ltp": 25000.0, "close": 24900.0}}
    )

    payload = fetch_ticker_payload_smartapi()

    assert payload[0]["Symbol"] == "NIFTY"


def test_sensex_ticker_returns_one_quote_not_a_list():
    _BATCH_CACHE.refill(
        {"SENSEX": {"ltp": 80000.0, "close": 79800.0}}
    )

    quote = fetch_sensex_ticker_smartapi()

    assert quote["Symbol"] == "SENSEX"


def test_batch_quotes_survives_provider_rate_limit(monkeypatch):
    from application.market_pipeline import quotes as pipeline_quotes

    pipeline_quotes.reset_batch_quote_cache()

    class FailingMarketData:
        def index_tokens(self):
            return {"NIFTY": {"exchange": "NSE", "token": "NSE_INDEX|Nifty 50"}}

        def get_batch_quotes_by_token(self, *_args, **_kwargs):
            raise RuntimeError("429 UDAPI10005")

    monkeypatch.setattr(pipeline_quotes, "market_data", FailingMarketData())
    monkeypatch.setattr(pipeline_quotes, "get_active_provider", lambda: "UPSTOX")
    monkeypatch.setattr(pipeline_quotes, "_WARN_COOLDOWNS", {})

    assert pipeline_quotes._fetch_all_pills_and_vix_batched_locked() == {}
    pipeline_quotes.reset_batch_quote_cache()
