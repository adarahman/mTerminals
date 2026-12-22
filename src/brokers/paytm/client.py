"""Standalone REST client for Paytm Money Open API market data.

No external SDK dependency: uses ``requests`` directly with a daily pasted
JWT access token (``PAYTM_API_KEY`` + ``PAYTM_ACCESS_TOKEN``), matching the
lifecycle shape of ``brokers.upstox.client``.

Endpoints (official Paytm Money Developer Docs):
  - Live quotes:          GET /data/v1/price/live?mode={LTP|QUOTE|FULL}&pref={EXCH:ID:TYPE,...}
  - Option chain config:  GET /fno/v1/option-chain/config?symbol={SYMBOL}
  - Option chain:         GET /fno/v1/option-chain?type={CALL|PUT}&symbol={SYMBOL}&expiry={DD-MM-YYYY}

All REST endpoints authenticate via the ``x-jwt-token`` header.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime
from typing import Optional

import requests

from core.errors import BrokerError

logger = logging.getLogger(__name__)

API_BASE = "https://developer.paytmmoney.com"
WS_URL = "wss://developer-ws.paytmmoney.com/broadcast/user/v1/data"

# Common index security IDs on Paytm Money (cross-check against your daily
# security master if an exchange ever reassigns an ID).
INDEX_PREFS: dict[str, dict[str, str]] = {
    "NIFTY": {"security_id": "13", "exchange": "NSE", "scrip_type": "INDEX"},
    "BANKNIFTY": {"security_id": "25", "exchange": "NSE", "scrip_type": "INDEX"},
    "FINNIFTY": {"security_id": "27", "exchange": "NSE", "scrip_type": "INDEX"},
    "MIDCPNIFTY": {"security_id": "119", "exchange": "NSE", "scrip_type": "INDEX"},
    "INDIAVIX": {"security_id": "21", "exchange": "NSE", "scrip_type": "INDEX"},
    "SENSEX": {"security_id": "51", "exchange": "BSE", "scrip_type": "INDEX"},
}

_INDEX_ALIASES = {
    "NIFTY 50": "NIFTY",
    "NIFTY50": "NIFTY",
    "NIFTY BANK": "BANKNIFTY",
    "NIFTY FIN SERVICE": "FINNIFTY",
    "NIFTY FINANCIAL SERVICES": "FINNIFTY",
    "NIFTY MID SELECT": "MIDCPNIFTY",
    "NIFTY MIDCAP SELECT": "MIDCPNIFTY",
    "INDIA VIX": "INDIAVIX",
}

_MIN_INTERVAL_S = 0.25
_COOLDOWN_429_S = 10.0
_REQUEST_TIMEOUT_S = 15

_rate_lock = threading.Lock()
_last_request_ts = 0.0
_cooldown_until = 0.0


class PaytmError(BrokerError):
    """Raised on Paytm Money API authentication, rate-limit, or payload errors."""


def _rate_limit_wait() -> None:
    global _last_request_ts
    with _rate_lock:
        now = time.monotonic()
        wait = _MIN_INTERVAL_S - (now - _last_request_ts)
        if wait > 0:
            time.sleep(wait)
            now = time.monotonic()
        _last_request_ts = now


def _is_cooling_down() -> bool:
    with _rate_lock:
        return time.monotonic() < _cooldown_until


def _set_cooldown(seconds: float) -> None:
    global _cooldown_until
    with _rate_lock:
        _cooldown_until = max(_cooldown_until, time.monotonic() + max(0.0, seconds))


def _clear_cooldown() -> None:
    global _cooldown_until
    with _rate_lock:
        _cooldown_until = 0.0


def _retry_after_seconds(response, default: float) -> float:
    raw = (getattr(response, "headers", None) or {}).get("Retry-After")
    if not raw:
        return default
    try:
        return max(1.0, min(30.0, float(raw)))
    except (TypeError, ValueError):
        return default


def _safe_json(response) -> dict:
    try:
        data = response.json()
        return data if isinstance(data, dict) else {"data": data}
    except ValueError:
        return {"raw": (response.text or "")[:300]}


def _safe_float(value) -> Optional[float]:
    if value in (None, "", "-"):
        return None
    try:
        num = float(str(value).replace(",", "").strip())
        return num
    except (TypeError, ValueError):
        return None


def _safe_int(value) -> Optional[int]:
    num = _safe_float(value)
    return int(num) if num is not None else None


def normalize_index_symbol(symbol: str) -> str:
    upper = str(symbol or "").strip().upper()
    return _INDEX_ALIASES.get(upper, upper)


def format_pref(exchange: str, security_id: str, scrip_type: str = "OPTION") -> str:
    return f"{exchange.upper()}:{security_id}:{scrip_type.upper()}"


def index_pref(symbol: str) -> Optional[str]:
    info = INDEX_PREFS.get(normalize_index_symbol(symbol))
    if not info:
        return None
    return format_pref(info["exchange"], info["security_id"], info["scrip_type"])


def _to_paytm_expiry(expiry_str: str) -> str:
    """Convert SmartAPI/ISO/dash expiry string into Paytm Money's DD-MM-YYYY format."""
    raw = str(expiry_str or "").strip().upper()
    for fmt in ("%d-%m-%Y", "%d%b%Y", "%d-%b-%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(raw, fmt).strftime("%d-%m-%Y")
        except ValueError:
            continue
    return raw


def _to_ddmmmyyyy(expiry_str: str) -> str:
    """Convert Paytm Money/ISO/dash expiry string into SmartAPI DDMMMYYYY format."""
    raw = str(expiry_str or "").strip().upper()
    for fmt in ("%d%b%Y", "%d-%m-%Y", "%d-%b-%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(raw, fmt).strftime("%d%b%Y").upper()
        except ValueError:
            continue
    return raw


class PaytmSession:
    """Holds the daily pasted Paytm Money JWT access token and executes REST calls."""

    def __init__(self):
        self._lock = threading.RLock()
        self._api_key = os.getenv("PAYTM_API_KEY") or ""
        self._access_token = os.getenv("PAYTM_ACCESS_TOKEN") or ""

    def set_credentials(self, api_key: Optional[str] = None, access_token: Optional[str] = None) -> None:
        with self._lock:
            if api_key is not None:
                self._api_key = str(api_key).strip()
            if access_token is not None:
                self._access_token = str(access_token).strip()

    @property
    def api_key(self) -> str:
        with self._lock:
            return self._api_key or os.getenv("PAYTM_API_KEY") or ""

    @property
    def access_token(self) -> str:
        with self._lock:
            token = self._access_token or os.getenv("PAYTM_ACCESS_TOKEN") or ""
        if not token:
            raise PaytmError(
                "Missing PAYTM_ACCESS_TOKEN — paste your daily Paytm Money access token in .env or Broker Settings."
            )
        return token

    def _headers(self) -> dict[str, str]:
        return {
            "x-jwt-token": self.access_token,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def request(
        self,
        method: str,
        url: str,
        *,
        params: Optional[dict] = None,
        json_body: Optional[dict] = None,
        max_retries: int = 2,
    ) -> dict:
        if _is_cooling_down():
            raise PaytmError(f"{method} {url} -> 429: rate-limit cooldown active")
        last_exc: Optional[Exception] = None
        for attempt in range(max_retries):
            _rate_limit_wait()
            try:
                req_kwargs = {
                    "params": params,
                    "headers": self._headers(),
                    "timeout": _REQUEST_TIMEOUT_S,
                }
                if json_body is not None:
                    req_kwargs["json"] = json_body
                response = requests.request(method, url, **req_kwargs)
            except requests.RequestException as exc:
                last_exc = exc
                if attempt < max_retries - 1:
                    time.sleep(0.5 * (2**attempt))
                    continue
                raise PaytmError(f"{method} {url} request failed: {exc}") from exc

            if response.status_code == 429:
                _set_cooldown(_retry_after_seconds(response, _COOLDOWN_429_S))
                raise PaytmError(f"{method} {url} -> 429: {_safe_json(response)}")

            if response.status_code in (500, 502, 503, 504) and attempt < max_retries - 1:
                time.sleep(0.5 * (2**attempt))
                continue

            payload = _safe_json(response)
            if response.status_code >= 400:
                raise PaytmError(f"{method} {url} -> {response.status_code}: {payload}")
            _clear_cooldown()
            return payload

        raise PaytmError(f"{method} {url} failed after {max_retries} attempts: {last_exc}")


_session = PaytmSession()
set_credentials = _session.set_credentials


def get_live_quotes(prefs, mode: str = "FULL") -> list[dict]:
    """Fetch live quotes from Paytm Money for one or more ``EXCH:ID:TYPE`` prefs."""
    if isinstance(prefs, str):
        pref_list = [p.strip() for p in prefs.split(",") if p.strip()]
    else:
        pref_list = [str(p).strip() for p in (prefs or []) if str(p).strip()]
    if not pref_list:
        return []
    mode_norm = str(mode or "FULL").strip().upper()
    if mode_norm not in {"LTP", "QUOTE", "FULL"}:
        mode_norm = "FULL"
    payload = _session.request(
        "GET",
        f"{API_BASE}/data/v1/price/live",
        params={"mode": mode_norm, "pref": ",".join(pref_list)},
    )
    rows = payload.get("data")
    if isinstance(rows, list):
        return [r for r in rows if isinstance(r, dict)]
    if isinstance(rows, dict):
        return [rows]
    return []


def normalize_quote_row(row: dict) -> dict:
    """Normalize a Paytm Money live-quote row into mTerminals' shared shape."""
    ltp = _safe_float(row.get("last_price"))
    prev_close = _safe_float(row.get("close"))
    net_change = _safe_float(row.get("change_absolute"))
    pct_change = _safe_float(row.get("change_percent"))
    if net_change is None and ltp is not None and prev_close is not None:
        net_change = round(ltp - prev_close, 2)
    if pct_change is None and net_change is not None and prev_close:
        pct_change = round((net_change / prev_close) * 100.0, 2)
    return {
        "security_id": str(row.get("security_id") or ""),
        "exchange": str(row.get("exchange") or ""),
        "scrip_type": str(row.get("scrip_type") or ""),
        "ltp": ltp,
        "last_price": ltp,
        "open": _safe_float(row.get("open")),
        "high": _safe_float(row.get("high")),
        "low": _safe_float(row.get("low")),
        "close": prev_close,
        "net_change": net_change,
        "percent_change": pct_change,
        "pct_change": pct_change,
        "volume": _safe_int(row.get("volume_traded")),
        "oi": _safe_int(row.get("oi")),
        "average_traded_price": _safe_float(row.get("average_traded_price")),
        "total_buy_quantity": _safe_int(row.get("total_buy_quantity")),
        "total_sell_quantity": _safe_int(row.get("total_sell_quantity")),
        "depth": row.get("depth"),
    }


def healthcheck() -> tuple[bool, Optional[str]]:
    """Validate PAYTM_ACCESS_TOKEN with a lightweight NIFTY index LTP probe."""
    try:
        rows = get_live_quotes([format_pref("NSE", "13", "INDEX")], mode="LTP")
        if not rows or not any(r.get("found", True) for r in rows):
            return False, "Paytm Money live quote probe returned no data"
        return True, None
    except Exception as exc:
        return False, str(exc)


def get_spot_quote(underlying: str) -> Optional[dict]:
    """Fetch LTP + OHLC for a supported index symbol."""
    pref = index_pref(underlying)
    if not pref:
        return None
    rows = get_live_quotes([pref], mode="QUOTE")
    if not rows:
        return None
    row = rows[0]
    if row.get("found") is False:
        return None
    return normalize_quote_row(row)


def _extract_expiry_strings(node) -> list[str]:
    """Pull expiry date strings flexibly from Paytm Money option-chain/config JSON."""
    out: list[str] = []
    if isinstance(node, dict):
        for key in ("expiry", "expiries", "expiry_dates", "expiryList", "expiry_date"):
            if key in node:
                out.extend(_extract_expiry_strings(node[key]))
        if not out and "data" in node:
            out.extend(_extract_expiry_strings(node["data"]))
        if not out and "results" in node:
            out.extend(_extract_expiry_strings(node["results"]))
    elif isinstance(node, list):
        for item in node:
            if isinstance(item, str) and item.strip():
                out.append(item.strip())
            elif isinstance(item, dict):
                raw = item.get("expiry") or item.get("expiry_date") or item.get("date")
                if raw:
                    out.append(str(raw).strip())
    return out


def list_expiries(underlying: str, exchange: str = "NFO") -> list[str]:
    """Return available option expiry dates in SmartAPI DDMMMYYYY format."""
    del exchange
    symbol = normalize_index_symbol(underlying)
    payload = _session.request(
        "GET",
        f"{API_BASE}/fno/v1/option-chain/config",
        params={"symbol": symbol},
    )
    raw = _extract_expiry_strings(payload)
    seen: set[str] = set()
    normalized: list[tuple[datetime, str]] = []
    for item in raw:
        ddmmm = _to_ddmmmyyyy(item)
        if ddmmm in seen:
            continue
        seen.add(ddmmm)
        try:
            dt = datetime.strptime(ddmmm, "%d%b%Y")
        except ValueError:
            continue
        normalized.append((dt, ddmmm))
    normalized.sort(key=lambda pair: pair[0])
    return [label for _, label in normalized]


def _extract_chain_rows(payload: dict) -> list[dict]:
    data = payload.get("data")
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for key in ("results", "records", "options", "chain"):
            if isinstance(data.get(key), list):
                return [r for r in data[key] if isinstance(r, dict)]
    if isinstance(payload.get("results"), list):
        return [r for r in payload["results"] if isinstance(r, dict)]
    return []


def _fetch_option_side(symbol: str, expiry_ddmmyyyy: str, opt_side: str) -> list[dict]:
    api_type = "CALL" if opt_side.upper() in {"CE", "CALL"} else "PUT"
    payload = _session.request(
        "GET",
        f"{API_BASE}/fno/v1/option-chain",
        params={"type": api_type, "symbol": symbol, "expiry": expiry_ddmmyyyy},
    )
    return _extract_chain_rows(payload)


def get_atm_chain(
    underlying: str,
    expiry_ddmmmyyyy: str,
    strikes_around_atm: int = 10,
    exchange: str = "NFO",
) -> Optional[dict]:
    """Fetch combined CE/PE option chain around ATM from Paytm Money."""
    symbol = normalize_index_symbol(underlying)
    expiry_api = _to_paytm_expiry(expiry_ddmmmyyyy)
    calls = _fetch_option_side(symbol, expiry_api, "CALL")
    puts = _fetch_option_side(symbol, expiry_api, "PUT")
    combined = [*calls, *puts]
    if not combined:
        return None

    spot: Optional[float] = None
    parsed_rows: list[dict] = []
    strikes: set[float] = set()

    for rec in combined:
        strike = _safe_float(rec.get("stk_price") or rec.get("strike_price") or rec.get("strike"))
        if strike is None or strike <= 0:
            continue
        opt_type = str(rec.get("option_type") or "").strip().upper()
        if opt_type in {"CALL", "C"}:
            opt_type = "CE"
        elif opt_type in {"PUT", "P"}:
            opt_type = "PE"
        if opt_type not in {"CE", "PE"}:
            continue
        if spot is None:
            spot = _safe_float(rec.get("spot_price"))
        sec_id = str(rec.get("security_id") or "").strip()
        rec_exch = str(rec.get("exchange") or ("BSE" if exchange.upper() == "BFO" else "NSE")).upper()
        pref = format_pref(rec_exch, sec_id, "OPTION") if sec_id else ""
        oi = _safe_float(rec.get("oi"))
        oi_chg = _safe_float(rec.get("oi_net_chg"))
        parsed_rows.append({
            "strike": int(strike) if strike.is_integer() else strike,
            "type": opt_type,
            "token": pref or sec_id,
            "security_id": sec_id,
            "exchange": rec_exch,
            "tradingsymbol": str(rec.get("symbol") or rec.get("pml_symbol") or ""),
            "ltp": _safe_float(rec.get("price") or rec.get("ltp")),
            "net_change": _safe_float(rec.get("net_chg")),
            "pct_change": _safe_float(rec.get("per_chg")),
            "oi": oi,
            "oi_change": oi_chg,
            "prev_oi": (oi - oi_chg) if (oi is not None and oi_chg is not None) else None,
            "volume": _safe_float(rec.get("traded_vol") or rec.get("volume")),
            "iv": _safe_float(rec.get("iv")),
            "delta": _safe_float(rec.get("delta")),
            "gamma": _safe_float(rec.get("gamma")),
            "theta": _safe_float(rec.get("theta")),
            "vega": _safe_float(rec.get("vega")),
            "lot_size": _safe_int(rec.get("lot_size")),
        })
        strikes.add(strike)

    if not parsed_rows:
        return None
    if spot is None:
        sq = get_spot_quote(symbol)
        spot = _safe_float((sq or {}).get("ltp")) or 0.0

    sorted_strikes = sorted(strikes)
    atm = min(sorted_strikes, key=lambda s: abs(s - spot)) if spot else sorted_strikes[len(sorted_strikes) // 2]
    atm_idx = sorted_strikes.index(atm)
    lo = max(0, atm_idx - max(0, int(strikes_around_atm)))
    hi = min(len(sorted_strikes), atm_idx + max(0, int(strikes_around_atm)) + 1)
    window = set(sorted_strikes[lo:hi])
    filtered = [r for r in parsed_rows if float(r["strike"]) in window]
    filtered.sort(key=lambda r: (r["strike"], r["type"]))

    return {
        "symbol": symbol,
        "expiry": _to_ddmmmyyyy(expiry_ddmmmyyyy),
        "spot": spot,
        "atm_strike": int(atm) if float(atm).is_integer() else atm,
        "rows": filtered,
    }


def find_option_token(
    underlying: str,
    expiry_ddmmmyyyy: str,
    strike,
    opt_type: str,
    exchange: str = "NFO",
) -> Optional[dict]:
    chain = get_atm_chain(underlying, expiry_ddmmmyyyy, strikes_around_atm=50, exchange=exchange)
    if not chain:
        return None
    wanted_strike = _safe_float(strike)
    wanted_type = str(opt_type or "").strip().upper()
    for row in chain["rows"]:
        if row["type"] == wanted_type and _safe_float(row["strike"]) == wanted_strike:
            return {
                "tradingsymbol": row.get("tradingsymbol"),
                "token": row.get("token"),
                "security_id": row.get("security_id"),
                "exchange": row.get("exchange"),
            }
    return None
