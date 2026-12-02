"""Dashboard ticker-strip payload construction from normalized quotes."""

from collections.abc import Callable, Iterable
import math
from typing import Any


_INDICATIVE_CLOSE_KEYS = {
    "indicativecloseprice",
    "indicativeclosevalue",
    "indicativeclose",
    "indicativeprice",
    "indicativeequilibriumprice",
    "indicativeequilibriumvalue",
    "iepr",
    "equilibriumprice",
    "iep",
}
_REFERENCE_LIMIT_PRICE_KEYS = {"referencelimitprice", "referencelimitpoint", "referenceprice"}


def extract_indicative_close_price(quote: dict | None) -> float | None:
    """Read common broker/exchange names for CAS Indicative Equilibrium Price."""
    if not isinstance(quote, dict):
        return None
    for key, raw in quote.items():
        normalized = "".join(char for char in str(key).lower() if char.isalnum())
        if normalized not in _INDICATIVE_CLOSE_KEYS:
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value > 0:
            return value
    return None


def extract_reference_limit_price(quote: dict | None) -> float | None:
    """Read Angel One's fixed CAS reference limit price when supplied."""
    if not isinstance(quote, dict):
        return None
    for key, raw in quote.items():
        normalized = "".join(char for char in str(key).lower() if char.isalnum())
        if normalized not in _REFERENCE_LIMIT_PRICE_KEYS:
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value > 0:
            return value
    return None


def build_ticker_entry(symbol: str, quote: dict | None) -> dict | None:
    if not quote:
        return None
    last_price = quote.get("ltp")
    previous_close = quote.get("close")
    change = (
        round(last_price - previous_close, 2)
        if last_price is not None and previous_close
        else 0.0
    )
    change_percent = (
        round((change / previous_close) * 100.0, 2) if previous_close else 0.0
    )
    return {
        "Symbol": symbol,
        "BackendSymbol": symbol,
        "Last Price": last_price,
        "% Change": change_percent,
        "Change": change,
        "Prev Close": previous_close,
        "Open": quote.get("open"),
        "High": quote.get("high"),
        "Low": quote.get("low"),
        "Indicative Close Price": quote.get("indicative_close_price"),
        "Reference Limit Price": quote.get("reference_limit_price"),
    }


def build_ticker_payload(
    symbols: Iterable[str],
    *,
    quote_lookup: Callable[[str], dict | None],
    safe_number: Callable[[Any], float | None],
) -> list[dict]:
    payload = []
    for symbol in symbols:
        raw_quote = quote_lookup(symbol)
        quote = (
            {
                "ltp": safe_number(raw_quote.get("ltp")),
                "close": safe_number(raw_quote.get("close")),
                "open": safe_number(
                    raw_quote.get("open", raw_quote.get("Open"))
                ),
                "high": safe_number(
                    raw_quote.get("high", raw_quote.get("High"))
                ),
                "low": safe_number(
                    raw_quote.get("low", raw_quote.get("Low"))
                ),
                "indicative_close_price": safe_number(
                    extract_indicative_close_price(raw_quote)
                ),
                "reference_limit_price": safe_number(
                    extract_reference_limit_price(raw_quote)
                ),
            }
            if raw_quote
            else None
        )
        entry = build_ticker_entry(symbol, quote)
        if entry:
            payload.append(entry)
    return payload
