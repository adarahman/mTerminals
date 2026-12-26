"""Non-blocking TTL cache for top-constituent ATM IVs used by dispersion.

Follows the same pattern as ``application.institutional_analytics_cache``:
the hot dashboard tick never waits on constituent HTTP/broker fetches. When
a symbol's cache entry is stale, a background daemon thread refreshes the top
``max_constituents`` weighted stocks and stores the result for subsequent
ticks.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from analytics.index_contributors import SYMBOL_TO_INDEX_BASKET

logger = logging.getLogger(__name__)

_DEFAULT_TTL_SECONDS = 120.0
_DEFAULT_MAX_CONSTITUENTS = 6
_LOCK = threading.Lock()
_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_IN_FLIGHT: set[str] = set()


def _extract_atm_iv_from_chain_df(frame: Any, spot: float | None = None) -> float | None:
    if frame is None or getattr(frame, "empty", True):
        return None
    try:
        rows = frame.to_dict("records")
    except Exception:
        return None
    if not rows:
        return None
    ref = float(spot) if spot and spot > 0 else None
    candidates = []
    for row in rows:
        try:
            k = float(row.get("StrikePrice", row.get("strike", 0)) or 0)
        except (TypeError, ValueError):
            continue
        if k <= 0:
            continue
        ce_iv = row.get("CE_IV", row.get("ceIV"))
        pe_iv = row.get("PE_IV", row.get("peIV"))
        vals = []
        for raw in (ce_iv, pe_iv):
            try:
                v = float(raw)
                if 0 < v <= 200:
                    vals.append(v)
            except (TypeError, ValueError):
                pass
        if vals:
            candidates.append((k, sum(vals) / len(vals)))
    if not candidates:
        return None
    if ref is None:
        candidates.sort(key=lambda item: item[0])
        return round(candidates[len(candidates) // 2][1], 2)
    best = min(candidates, key=lambda item: abs(item[0] - ref))
    return round(best[1], 2)


def _default_fetch_stock_atm_iv(symbol: str) -> float | None:
    """Fetch a stock's near-expiry ATM IV via the public NSE option chain."""
    try:
        from market.providers.nse_bse_client import (
            fetch_option_chain,
            parse_option_chain_response,
        )

        raw = fetch_option_chain(symbol, None)
        records = (raw or {}).get("records") if isinstance(raw, dict) else None
        underlying = None
        if isinstance(records, dict):
            underlying = records.get("underlyingValue")
            expiries = records.get("expiryDates") or []
            expiry = expiries[0] if expiries else None
        else:
            expiry = None
        frame = parse_option_chain_response(raw, expiry)
        return _extract_atm_iv_from_chain_df(frame, spot=underlying)
    except Exception as exc:
        logger.debug("[dispersion_cache] Constituent IV fetch failed for %s: %s", symbol, exc)
        return None


def _refresh_async(
    index_symbol: str,
    top_items: list[tuple[str, float]],
    fetcher: Callable[[str], float | None],
) -> None:
    results: list[dict[str, Any]] = []
    try:
        for sym, weight in top_items:
            iv = fetcher(sym)
            if iv is not None and iv > 0:
                results.append({"symbol": sym, "weightage": weight, "atmIV": iv})
        with _LOCK:
            _CACHE[index_symbol] = (time.monotonic(), results)
    except Exception as exc:
        logger.debug("[dispersion_cache] Background refresh failed for %s: %s", index_symbol, exc)
    finally:
        with _LOCK:
            _IN_FLIGHT.discard(index_symbol)


def get_cached_constituent_ivs(
    index_symbol: str,
    contributors: Sequence[Mapping[str, Any]] | None,
    *,
    ttl_seconds: float = _DEFAULT_TTL_SECONDS,
    max_constituents: int = _DEFAULT_MAX_CONSTITUENTS,
    fetcher: Callable[[str], float | None] | None = None,
    trigger_refresh: bool = True,
) -> list[dict[str, Any]]:
    """Return cached constituent ATM IVs for an NSE index, refreshing in background."""
    sym = (index_symbol or "").strip().upper()
    if sym not in SYMBOL_TO_INDEX_BASKET or not contributors:
        return []

    now = time.monotonic()
    with _LOCK:
        cached = _CACHE.get(sym)
        if cached is not None and (now - cached[0]) < ttl_seconds:
            return list(cached[1])
        stale_data = list(cached[1]) if cached is not None else []
        already_running = sym in _IN_FLIGHT
        if trigger_refresh and not already_running:
            _IN_FLIGHT.add(sym)
            should_start = True
        else:
            should_start = False

    if should_start:
        top_items: list[tuple[str, float]] = []
        for item in contributors:
            c_sym = str(item.get("symbol") or "").strip().upper()
            try:
                weight = float(item.get("weightage") or 0.0)
            except (TypeError, ValueError):
                weight = 0.0
            if c_sym and weight > 0:
                top_items.append((c_sym, weight))
        top_items.sort(key=lambda x: x[1], reverse=True)
        top_items = top_items[:max_constituents]
        if top_items:
            t = threading.Thread(
                target=_refresh_async,
                args=(sym, top_items, fetcher or _default_fetch_stock_atm_iv),
                daemon=True,
                name=f"dispersion-{sym}",
            )
            t.start()
        else:
            with _LOCK:
                _IN_FLIGHT.discard(sym)

    return stale_data


def invalidate(index_symbol: str | None = None) -> None:
    with _LOCK:
        if index_symbol is None:
            _CACHE.clear()
        else:
            _CACHE.pop(index_symbol.strip().upper(), None)
