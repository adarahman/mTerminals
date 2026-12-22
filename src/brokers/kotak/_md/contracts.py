"""Kotak Neo contract resolution.

Turns an (underlying, expiry, strike, option_type) into a
``{'tradingsymbol', 'token'}`` using Kotak's own segment-aware
``search_scrip`` first, then falling back to the cached scrip master
from ``.scrip_master``. Also enumerates expiries for an underlying.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import datetime

from brokers.kotak.client import _session
from .constants import _STRIKE_INTERVALS
from .scrip_master import _unix_to_iso, _fo_segment, _load_fo_scrips

logger = logging.getLogger(__name__)


def _normalize_scrip_row(raw: dict) -> dict | None:
    """Normalize one official SDK search_scrip() result."""
    if not isinstance(raw, dict):
        return None
    def field(*names):
        normalized = {
            str(key).lstrip("\ufeff").strip().rstrip(";").lower(): value
            for key, value in raw.items() if key
        }
        return next((normalized.get(name.rstrip(";").lower()) for name in names
                     if normalized.get(name.rstrip(";").lower()) not in (None, "")), None)
    inst_type = str(field("pInstType", "instrument_type") or "").upper()
    option_type = str(field("pOptionType", "option_type") or "").upper()
    symbol_hint = str(field("pTrdSymbol", "trading_symbol") or "").upper()
    if not inst_type:
        if symbol_hint.endswith(("CE", "PE")):
            inst_type = "OPTFUT" if "MCX" in symbol_hint else "OPTIDX"
        elif symbol_hint.endswith("FUT"):
            inst_type = "FUTCOM" if "MCX" in symbol_hint else "FUTIDX"
    if not option_type:
        if symbol_hint.endswith(("CE", "PE")):
            option_type = symbol_hint[-2:]
        elif symbol_hint.endswith("FUT"):
            option_type = "FUT"
    is_future = inst_type in {"FUTIDX", "FUTSTK", "FUTCOM"}
    if not is_future and option_type not in {"CE", "PE"}:
        return None
    try:
        expiry = _unix_to_iso(int(float(field("pExpiryDate", "expiry_date") or 0)))
        strike = round(float(field("dStrikePrice", "strike_price", "strike") or 0) / 100.0)
    except (TypeError, ValueError):
        return None
    return {
        "name": str(field("pSymbolName", "symbol_name", "underlying") or "").upper(),
        "tradingsymbol": str(field("pTrdSymbol", "trading_symbol") or "").upper(),
        "token": str(field("pSymbol", "symbol", "token") or ""),
        "option_type": "FUT" if is_future else option_type,
        "instrument_type": inst_type,
        "strike": strike,
        "expiry": expiry,
        "lot_size": int(float(field("lLotSize", "lot_size") or 0)),
    }


_CONTRACTS_TTL_SECONDS = 30.0
_CONTRACTS_CACHE_LOCK = threading.Lock()
_CONTRACTS_INFLIGHT: dict[tuple[str, str], threading.Lock] = {}
_CONTRACTS_CACHE: dict[tuple[str, str], tuple[float, object, list[dict]]] = {}


def _contracts_for(underlying: str) -> list[dict]:
    """Use Neo's own segment-aware search/cache before manual CSV parsing."""
    symbol = underlying.upper()
    segment = _fo_segment(underlying)
    client = getattr(_session, "client", None)
    cache_key = (segment, symbol)

    now = time.monotonic()
    with _CONTRACTS_CACHE_LOCK:
        cached = _CONTRACTS_CACHE.get(cache_key)
        if cached is not None and cached[1] is client and (now - cached[0]) < _CONTRACTS_TTL_SECONDS:
            return cached[2]
        key_lock = _CONTRACTS_INFLIGHT.setdefault((segment, symbol), threading.Lock())

    with key_lock:
        now = time.monotonic()
        with _CONTRACTS_CACHE_LOCK:
            cached = _CONTRACTS_CACHE.get(cache_key)
            if cached is not None and cached[1] is client and (now - cached[0]) < _CONTRACTS_TTL_SECONDS:
                return cached[2]
        rows: list[dict] = []
        try:
            result = _session.client.search_scrip(
                exchange_segment=segment,
                symbol=symbol,
                expiry="",
                option_type="CE,PE,FUT",
                strike_price="",
                ignore_50multiple=False,
            )
            raw_rows = result if isinstance(result, list) else (result or {}).get("data", [])
            rows = [row for item in raw_rows if (row := _normalize_scrip_row(item))]
        except Exception as exc:
            logger.info("[kotak_market_data] search_scrip(%s, %s) unavailable: %s", segment, underlying, exc)
        if not rows:
            rows = [row for row in _load_fo_scrips(segment) if row.get("name") == symbol]
        if rows:
            with _CONTRACTS_CACHE_LOCK:
                # Retain the client object alongside rows: comparing only id()
                # can hit stale cache entries if Python reuses an object id.
                _CONTRACTS_CACHE[cache_key] = (time.monotonic(), client, rows)
        return rows


from brokers.numeric_helpers import round_to_strike as _round_to_strike  # noqa: E402  (was a local copy; see numeric_helpers.py)


def _parse_expiry_date(expiry_iso: str):
    try:
        return datetime.strptime(expiry_iso, "%d-%b-%Y").date()
    except (TypeError, ValueError):
        return None


def list_expiries(underlying: str, exchange: str = "NFO") -> list:
    """Sorted 'DD-Mon-YYYY' expiry strings for `underlying`, nearest first,
    derived from the NFO scrip master. Returns [] if the master can't be
    fetched (callers already treat that as "no expiries right now")."""
    del exchange  # Kotak resolves the segment from the underlying itself
    rows = _contracts_for(underlying)
    if not rows:
        return []
    matches = [r for r in rows if r["name"] == underlying.upper() and r["option_type"] == "CE"]
    dates = set()
    for r in matches:
        try:
            dates.add(datetime.strptime(r["expiry"], "%d-%b-%Y").date())
        except (TypeError, ValueError):
            continue
    return [d.strftime("%d-%b-%Y") for d in sorted(dates)]


def find_option_token(underlying, expiry_ddmmmyyyy, strike, opt_type, exchange="NFO"):
    """{'tradingsymbol', 'token'} for one contract via the scrip master, or
    None if unresolved."""
    del exchange
    rows = _contracts_for(underlying)
    if not rows:
        return None
    target_exp = _parse_expiry_date(expiry_ddmmmyyyy)
    matches = [
        r
        for r in rows
        if r["name"] == underlying.upper()
        and _parse_expiry_date(r["expiry"]) == target_exp
        and r["strike"] == int(round(float(strike)))
        and r["option_type"] == opt_type.upper()
    ]
    if not matches:
        return None
    return {"tradingsymbol": matches[0]["tradingsymbol"], "token": matches[0]["token"]}
