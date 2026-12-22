"""
Application market pipeline — quote assembly.

Responsibilities:
- batch index quotes
- VIX resolution
- ticker payload creation
- SENSEX ticker handling

No broker-specific authentication/session logic here.
Provider routing comes from brokers.market_data_registry.
"""

from __future__ import annotations

import logging
import threading
import time

from application.index_quote_cache import (
    IndexQuoteCache,
    TICKER_SYMBOLS as _TICKER_SYMBOLS,
    VIX_CACHE_KEY as _VIX_TRADINGSYMBOL,
    VIX_TOKEN as _VIX_TOKEN,
)

from brokers.market_data_registry import (
    market_data,
    get_active_provider,
)

from application.market_pipeline.utils import safe_float
from market.quotes.ticker_payload import build_ticker_payload
from market.quotes.vix_service import resolve_vix

from storage.caches import _BATCH_CACHE
from market.providers.nse_bse import NseBseMarketData

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------
# Warning throttling
# ---------------------------------------------------------------------

_WARN_COOLDOWNS: dict[str, float] = {}
_BATCH_WARM_LOCK = threading.Lock()


def _throttled_warning(
    key: str,
    msg: str,
    cooldown_s: float = 60.0,
) -> None:
    """
    Emit repeated provider warnings only periodically.

    Prevents dead providers from flooding logs every polling cycle.
    """
    now = time.monotonic()

    last = _WARN_COOLDOWNS.get(key)

    if last is not None and (now - last) < cooldown_s:
        return

    _WARN_COOLDOWNS[key] = now

    logger.warning(msg)

_PUBLIC_MARKET_DATA = NseBseMarketData()


def _load_public_vix():
    """Canonical INDIA VIX fallback independent of selected broker."""
    try:
        quote = _PUBLIC_MARKET_DATA.get_spot_quote("INDIA VIX")
        if not quote:
            return None, 0.0, None

        vix = safe_float(
            quote.get("ltp")
            or quote.get("last_price")
            or quote.get("lastPrice")
        )

        change_pct = safe_float(
            quote.get("pChange")
            or quote.get("pct_change")
            or quote.get("change_percent")
            or 0.0
        )

        return vix, change_pct, quote

    except Exception as exc:
        _throttled_warning(
            "public-vix",
            f"[vix:public] NSE fallback failed: {exc}",
        )
        return None, 0.0, None
# ---------------------------------------------------------------------
# Shared index quote cache
# ---------------------------------------------------------------------

_INDEX_QUOTES = IndexQuoteCache(
    market_data,
    active_provider=get_active_provider,
    safe_number=safe_float,
    warn=_throttled_warning,
    logger=logger,
)


# ---------------------------------------------------------------------
# Public quote functions
# ---------------------------------------------------------------------

# Angel's getMarketData intermittently returns a row for a different
# instrument under the requested token (observed: foreign-commodity
# ~142k quotes on a ~340 request). _BATCH_CACHE is tick-scoped, so one
# bad row flashes on the dashboard for exactly one poll. Guard each
# symbol's LTP against the last accepted quote: a >5% jump within one
# poll cannot be a real trade, but a persistent new level is accepted
# after 3 consecutive polls so genuine gaps are never suppressed.
_INDEX_LAST_GOOD: dict[str, dict] = {}
_INDEX_TICK_CANDIDATES: dict[str, dict] = {}
_INDEX_MAX_TICK_PCT = 5.0
_INDEX_CONFIRM_POLLS = 3
_LAST_BATCH_PROVIDER: str | None = None


def reset_batch_quote_cache() -> None:
    """Drop per-provider index/batch quote caches on provider switch."""
    global _LAST_BATCH_PROVIDER
    _LAST_BATCH_PROVIDER = None
    _INDEX_LAST_GOOD.clear()
    _INDEX_TICK_CANDIDATES.clear()
    _BATCH_CACHE.refill({})
    _INDEX_QUOTES._cache.refill({})


def _normalize_index_quote_row(row: dict | None) -> dict | None:
    """Normalize provider-specific quote dicts (e.g. Upstox/Kotak) to {ltp, close, ...}."""
    if not isinstance(row, dict) or not row:
        return row
    ltp = safe_float(
        row.get("ltp")
        if row.get("ltp") is not None
        else (
            row.get("last_price")
            if row.get("last_price") is not None
            else (
                row.get("lastPrice")
                if row.get("lastPrice") is not None
                else row.get("last_traded_price")
            )
        )
    )
    ohlc = row.get("ohlc") if isinstance(row.get("ohlc"), dict) else {}
    close = safe_float(
        row.get("close")
        if row.get("close") is not None
        else (
            ohlc.get("close")
            if ohlc.get("close") is not None
            else row.get("previous_close")
        )
    )
    if (
        row.get("ltp") == ltp
        and row.get("close") == close
        and ltp is not None
    ):
        return row
    normalized = dict(row)
    if ltp is not None:
        normalized["ltp"] = ltp
    if close is not None:
        normalized["close"] = close
    for key in ("open", "high", "low"):
        if normalized.get(key) is None and ohlc.get(key) is not None:
            normalized[key] = safe_float(ohlc.get(key))
    return normalized


def _guard_index_quotes(quotes):
    accepted = {}
    for symbol, raw_quote in (quotes or {}).items():
        quote = _normalize_index_quote_row(raw_quote)
        ltp = safe_float((quote or {}).get("ltp"))
        last = _INDEX_LAST_GOOD.get(symbol)
        if ltp is None or ltp <= 0:
            if last is not None:
                accepted[symbol] = last
            continue
        if last is not None:
            last_ltp = safe_float(last.get("ltp"))
            deviates = (
                last_ltp is not None
                and last_ltp > 0
                and abs(ltp - last_ltp) / last_ltp * 100.0
                > _INDEX_MAX_TICK_PCT
            )
            if deviates:
                candidate = _INDEX_TICK_CANDIDATES.get(symbol) or {}
                level = candidate.get("level")
                # A different candidate level restarts the count — only
                # the SAME new price persisting counts as confirmation.
                count = (
                    candidate.get("count", 0) + 1
                    if level is not None and abs(ltp - level) / level * 100.0 <= 1.0
                    else 1
                )
                if count >= _INDEX_CONFIRM_POLLS:
                    _INDEX_TICK_CANDIDATES.pop(symbol, None)
                    _INDEX_LAST_GOOD[symbol] = quote
                    accepted[symbol] = quote
                else:
                    _INDEX_TICK_CANDIDATES[symbol] = {
                        "quote": quote, "count": count, "level":ltp,
                    }
                    accepted[symbol] = last
                continue
        _INDEX_TICK_CANDIDATES.pop(symbol, None)
        _INDEX_LAST_GOOD[symbol] = quote
        accepted[symbol] = quote
    return accepted


def fetch_all_pills_and_vix_batched():
    """
    Fetch dashboard index pills and India VIX.

    Populates:
        storage.caches._BATCH_CACHE

    Symbols:
        NSE indices
        BSE indices
        India VIX

    Called once per market-data cycle.
    """

    # A timed-out SDK request keeps running because Python cannot stop a
    # worker thread. Do not queue another identical REST request on the next
    # poll; consumers continue reading the last successful cache snapshot.
    if not _BATCH_WARM_LOCK.acquire(blocking=False):
        return {}

    try:
        return _fetch_all_pills_and_vix_batched_locked()
    finally:
        _BATCH_WARM_LOCK.release()


def _fetch_all_pills_and_vix_batched_locked():
    global _LAST_BATCH_PROVIDER
    active_provider = get_active_provider()
    if _LAST_BATCH_PROVIDER != active_provider:
        reset_batch_quote_cache()
        _LAST_BATCH_PROVIDER = active_provider

    index_tokens = market_data.index_tokens()
    pairs_by_exchange = _index_pairs_by_exchange(
        index_tokens,
        include_vix=active_provider == "SMARTAPI" or "INDIAVIX" in index_tokens,
    )
    if not pairs_by_exchange:
        return {}

    provider_options = (
        {
            "rate_limit_max_retries": 1,
            "rate_limit_backoff_s": 0.25,
        }
        if active_provider == "SMARTAPI"
        else {}
    )
    quotes = {}
    for exchange, symbol_token_pairs in pairs_by_exchange.items():
        try:
            by_token = market_data.get_batch_quotes_by_token(
                exchange,
                symbol_token_pairs,
                **provider_options,
            )
        except Exception as exc:
            _throttled_warning(
                f"batch-quotes:{active_provider}:{exchange}",
                f"[{active_provider}] batch index quotes failed on {exchange}: {exc}",
            )
            continue
        quotes.update(
            _guard_index_quotes(_quotes_by_symbol(symbol_token_pairs, by_token))
        )

    # An empty/failed response must not erase the last known-good snapshot.
    if quotes:
        _BATCH_CACHE.refill(quotes)

    return quotes


def _index_pairs_by_exchange(index_tokens, *, include_vix=False):
    pairs_by_exchange = {}
    for symbol in _TICKER_SYMBOLS:
        info = index_tokens.get(symbol)
        if not isinstance(info, dict) or not info.get("token"):
            continue
        exchange = info.get("exchange", "NSE")
        pairs_by_exchange.setdefault(exchange, []).append(
            (symbol, str(info["token"]))
        )
    if include_vix:
        vix_info = index_tokens.get("INDIAVIX")
        if isinstance(vix_info, dict) and vix_info.get("token"):
            vix_exchange = vix_info.get("exchange", "NSE")
            pairs_by_exchange.setdefault(vix_exchange, []).append(
                (_VIX_TRADINGSYMBOL, str(vix_info["token"]))
            )
        elif _VIX_TOKEN:
            pairs_by_exchange.setdefault("NSE", []).append(
                (_VIX_TRADINGSYMBOL, str(_VIX_TOKEN))
            )
    return pairs_by_exchange


def _quotes_by_symbol(symbol_token_pairs, quotes_by_token):
    return {
        symbol: quotes_by_token[str(token)]
        for symbol, token in symbol_token_pairs
        if str(token) in quotes_by_token
    }


def fetch_vix_smartapi():
    """
    Resolve INDIA VIX independently of the selected market-data provider.

    Preference:
      1. active broker batch quote
      2. public NSE/BSE provider
    """
    try:
        broker_quote = _BATCH_CACHE.get(_VIX_TRADINGSYMBOL)

        return resolve_vix(
            broker_quote,
            public_loader=_load_public_vix,
            safe_number=safe_float,
            warn=lambda key, msg: _throttled_warning(
                key,
                f"[{key}] {msg}",
            ),
        )

    except Exception as exc:
        _throttled_warning(
            "vix-resolve",
            f"[vix] resolution failed: {exc}",
        )
        return None, 0.0


def fetch_ticker_payload_smartapi(
    symbols=None,
):
    if symbols is None:
        symbols = list(_TICKER_SYMBOLS)

    return build_ticker_payload(
        symbols or [],
        quote_lookup=_BATCH_CACHE.get,
        safe_number=safe_float,
    )

def fetch_sensex_ticker_smartapi():
    """
    Fetch SENSEX ticker data.
    """

    payload = fetch_ticker_payload_smartapi(["SENSEX"])
    return payload[0] if payload else None


# ---------------------------------------------------------------------
# Compatibility aliases
# Temporary until src/server/app.py composition root is split into server/* modules
# ---------------------------------------------------------------------

fetch_vix = fetch_vix_smartapi

fetch_ticker_payload = fetch_ticker_payload_smartapi

fetch_sensex_ticker = fetch_sensex_ticker_smartapi
