"""Standalone REST client for Groww Trade API v1 (no extra SDK dependency).

Uses ``requests`` directly. Supports all three Groww Trade API v1 auth modes:
  1. ``GROWW_API_KEY`` + ``GROWW_TOTP_SECRET`` — automated daily token exchange
     via ``POST /v1/token/api/access`` (``key_type="totp"``).
  2. ``GROWW_API_KEY`` + ``GROWW_API_SECRET`` — approval-flow token exchange
     via ``POST /v1/token/api/access`` (``key_type="approval"``, SHA-256 checksum
     of ``secret + timestamp``).
  3. ``GROWW_ACCESS_TOKEN`` — daily pasted Bearer token.

Sends the required headers on every trading/data call:
  - ``Authorization: Bearer <ACCESS_TOKEN>``
  - ``X-API-VERSION: 1.0``
  - ``Accept: application/json``

Official Groww Trade API v1 endpoints:
  - Token:        POST /v1/token/api/access
  - Quote:        GET  /v1/live-data/quote?exchange=NSE&segment=CASH|FNO&trading_symbol=...
  - Option chain: GET  /v1/option-chain/exchange/{exchange}/underlying/{underlying}?expiry_date=YYYY-MM-DD
  - Expiries:     GET  /v1/historical/expiries?exchange=NSE&underlying_symbol=...&year=YYYY&month=M
  - Order create: POST /v1/order/create
  - Order list:   GET  /v1/order/list
  - Positions:    GET  /v1/positions/user?segment=FNO|CASH
  - Margins:      GET  /v1/margins/detail/user
  - Instruments:  GET  https://growwapi-assets.groww.in/instruments/instrument.csv
"""
from __future__ import annotations

import csv
import hashlib
import io
import logging
import os
import threading
import time
from datetime import date, datetime
from pathlib import Path
from typing import Optional

import requests

from core.errors import BrokerError
from infrastructure.paths import RUNTIME_DIR

logger = logging.getLogger(__name__)

API_BASE = "https://api.groww.in/v1"
API_VERSION = "1.0"
INSTRUMENTS_CSV_URL = "https://growwapi-assets.groww.in/instruments/instrument.csv"
_INSTRUMENTS_CACHE_PATH = Path(RUNTIME_DIR) / "groww_cache" / "instrument.csv"

_INDEX_SYMBOLS = {
    "NIFTY": {"exchange": "NSE", "segment": "CASH", "trading_symbol": "NIFTY"},
    "BANKNIFTY": {"exchange": "NSE", "segment": "CASH", "trading_symbol": "BANKNIFTY"},
    "FINNIFTY": {"exchange": "NSE", "segment": "CASH", "trading_symbol": "FINNIFTY"},
    "MIDCPNIFTY": {"exchange": "NSE", "segment": "CASH", "trading_symbol": "MIDCPNIFTY"},
    "INDIAVIX": {"exchange": "NSE", "segment": "CASH", "trading_symbol": "INDIAVIX"},
    "SENSEX": {"exchange": "BSE", "segment": "CASH", "trading_symbol": "SENSEX"},
    "BANKEX": {"exchange": "BSE", "segment": "CASH", "trading_symbol": "BANKEX"},
    "SENSEX50": {"exchange": "BSE", "segment": "CASH", "trading_symbol": "SENSEX50"},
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

_MIN_INTERVAL_S = 0.20
_COOLDOWN_429_S = 10.0
_REQUEST_TIMEOUT_S = 15

_rate_lock = threading.Lock()
_last_request_ts = 0.0
_cooldown_until = 0.0

_instruments_lock = threading.Lock()
_instruments_cache: tuple[date, list[dict]] | None = None


class GrowwError(BrokerError):
    """Raised on Groww Trade API authentication, rate-limit, or payload errors."""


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
        return data if isinstance(data, dict) else {"payload": data}
    except ValueError:
        return {"raw": (response.text or "")[:300]}


def _safe_float(value) -> Optional[float]:
    if value in (None, "", "-"):
        return None
    try:
        return float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _safe_int(value) -> Optional[int]:
    num = _safe_float(value)
    return int(num) if num is not None else None


def normalize_symbol(symbol: str) -> str:
    upper = str(symbol or "").strip().upper()
    return _INDEX_ALIASES.get(upper, upper)


def _exchange_for_api(exchange: str) -> str:
    ex = str(exchange or "NSE").strip().upper()
    return "BSE" if ex in {"BSE", "BFO"} else "NSE"


def _segment_for_exchange(exchange: str) -> str:
    ex = str(exchange or "NSE").strip().upper()
    return "FNO" if ex in {"NFO", "BFO", "FNO"} else "CASH"


def _to_iso_date(expiry_str: str) -> str:
    raw = str(expiry_str or "").strip().upper()
    for fmt in ("%Y-%m-%d", "%d%b%Y", "%d-%b-%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return raw


def _to_ddmmmyyyy(expiry_str: str) -> str:
    raw = str(expiry_str or "").strip().upper()
    for fmt in ("%d%b%Y", "%Y-%m-%d", "%d-%b-%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%d%b%Y").upper()
        except ValueError:
            continue
    return raw


class GrowwSession:
    """Manages Groww API credentials, token exchange, and Trade API v1 calls."""

    _TOKEN_FAIL_COOLDOWN_S = 30.0

    def __init__(self):
        self._lock = threading.RLock()
        self._api_key = os.getenv("GROWW_API_KEY") or ""
        self._api_secret = os.getenv("GROWW_API_SECRET") or ""
        self._totp_secret = os.getenv("GROWW_TOTP_SECRET") or ""
        self._totp_secret_explicit = False
        self._access_token = os.getenv("GROWW_ACCESS_TOKEN") or ""
        self._generated_token = ""
        self._generated_date: Optional[date] = None
        self._prefer_generated = False
        self._token_fail_until = 0.0

    def set_credentials(
        self,
        *,
        api_key: Optional[str] = None,
        api_secret: Optional[str] = None,
        totp_secret: Optional[str] = None,
        access_token: Optional[str] = None,
    ) -> None:
        with self._lock:
            changed = False
            if api_key is not None:
                val = str(api_key or "").strip()
                if val != self._api_key:
                    self._api_key = val
                    changed = True
            if api_secret is not None:
                val = str(api_secret or "").strip()
                if val != self._api_secret:
                    self._api_secret = val
                    changed = True
            if totp_secret is not None:
                val = str(totp_secret or "").strip()
                if val != self._totp_secret or not self._totp_secret_explicit:
                    self._totp_secret = val
                    self._totp_secret_explicit = True
                    changed = True
            if access_token is not None:
                val = str(access_token or "").strip()
                if val != self._access_token:
                    self._access_token = val
                    self._prefer_generated = False
            if changed:
                self._generated_token = ""
                self._generated_date = None
                self._prefer_generated = False
                self._token_fail_until = 0.0

    def set_token(self, token: Optional[str]) -> None:
        with self._lock:
            self._access_token = str(token or "").strip()
            self._prefer_generated = False
            self._token_fail_until = 0.0

    def _can_exchange_token(self) -> bool:
        api_key = self._api_key or os.getenv("GROWW_API_KEY") or ""
        api_secret = self._api_secret or os.getenv("GROWW_API_SECRET") or ""
        totp_secret = (
            self._totp_secret
            if self._totp_secret_explicit
            else self._totp_secret or os.getenv("GROWW_TOTP_SECRET") or ""
        )
        return bool(api_key and (totp_secret or api_secret))

    def _clear_generated_token(self) -> None:
        with self._lock:
            self._generated_token = ""
            self._generated_date = None

    def generate_access_token(self, *, force: bool = False) -> str:
        """Exchange API key + (TOTP secret or API secret) for a Groww access token."""
        with self._lock:
            today = date.today()
            if not force and self._generated_token and self._generated_date == today:
                return self._generated_token
            if not force and time.monotonic() < self._token_fail_until:
                raise GrowwError(
                    "Groww token exchange recently failed; cooling down before retry."
                )
            api_key = self._api_key or os.getenv("GROWW_API_KEY") or ""
            api_secret = self._api_secret or os.getenv("GROWW_API_SECRET") or ""
            totp_secret = (
                self._totp_secret
                if self._totp_secret_explicit
                else self._totp_secret or os.getenv("GROWW_TOTP_SECRET") or ""
            )

        if not api_key:
            raise GrowwError("Missing GROWW_API_KEY for Groww token exchange.")

        if totp_secret:
            try:
                import pyotp
            except ImportError as exc:
                raise GrowwError(
                    "pyotp is required when using GROWW_TOTP_SECRET; install pyotp or provide GROWW_API_SECRET / GROWW_ACCESS_TOKEN."
                ) from exc
            body = {
                "key_type": "totp",
                "totp": pyotp.TOTP(totp_secret).now(),
            }
        elif api_secret:
            timestamp = str(int(time.time()))
            checksum = hashlib.sha256((api_secret + timestamp).encode("utf-8")).hexdigest()
            body = {
                "key_type": "approval",
                "checksum": checksum,
                "timestamp": timestamp,
            }
        else:
            raise GrowwError(
                "Missing GROWW_TOTP_SECRET or GROWW_API_SECRET for Groww token exchange."
            )

        url = f"{API_BASE}/token/api/access"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        try:
            response = requests.post(url, json=body, headers=headers, timeout=_REQUEST_TIMEOUT_S)
        except requests.RequestException as exc:
            with self._lock:
                self._token_fail_until = time.monotonic() + self._TOKEN_FAIL_COOLDOWN_S
            raise GrowwError(f"POST {url} failed: {exc}") from exc

        payload = _safe_json(response)
        if response.status_code >= 400:
            with self._lock:
                self._token_fail_until = time.monotonic() + self._TOKEN_FAIL_COOLDOWN_S
            raise GrowwError(f"POST {url} -> {response.status_code}: {payload}")

        inner = payload.get("payload") if isinstance(payload.get("payload"), dict) else {}
        token = str(payload.get("token") or inner.get("token") or "").strip()
        if not token:
            with self._lock:
                self._token_fail_until = time.monotonic() + self._TOKEN_FAIL_COOLDOWN_S
            raise GrowwError(f"POST {url} returned no access token: {payload}")

        with self._lock:
            self._generated_token = token
            self._generated_date = date.today()
            self._token_fail_until = 0.0
        logger.info("[groww_client] Access token generated via %s flow", body["key_type"])
        return token

    @property
    def access_token(self) -> str:
        with self._lock:
            direct = self._access_token or os.getenv("GROWW_ACCESS_TOKEN") or ""
            generated = self._generated_token
            generated_date = self._generated_date
            prefer_generated = self._prefer_generated
            can_exchange = self._can_exchange_token()
        if prefer_generated and generated and generated_date == date.today():
            return generated
        if direct and not prefer_generated:
            return direct
        if generated and generated_date == date.today():
            return generated
        if can_exchange:
            return self.generate_access_token()
        raise GrowwError(
            "Missing Groww credentials — set GROWW_API_KEY with GROWW_TOTP_SECRET or GROWW_API_SECRET, or paste GROWW_ACCESS_TOKEN."
        )

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.access_token}",
            "X-API-VERSION": API_VERSION,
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
            raise GrowwError(f"{method} {url} -> 429: rate-limit cooldown active")
        last_exc: Optional[Exception] = None
        refreshed_on_401 = False
        for attempt in range(max_retries):
            _rate_limit_wait()
            try:
                response = requests.request(
                    method,
                    url,
                    params=params,
                    json=json_body,
                    headers=self._headers(),
                    timeout=_REQUEST_TIMEOUT_S,
                )
            except requests.RequestException as exc:
                last_exc = exc
                if attempt < max_retries - 1:
                    time.sleep(0.5 * (2**attempt))
                    continue
                raise GrowwError(f"{method} {url} request failed: {exc}") from exc

            if response.status_code == 401 and not refreshed_on_401 and self._can_exchange_token():
                refreshed_on_401 = True
                self._clear_generated_token()
                with self._lock:
                    self._access_token = ""
                    self._prefer_generated = True
                try:
                    self.generate_access_token(force=True)
                    continue
                except GrowwError:
                    pass

            if response.status_code == 429:
                _set_cooldown(_retry_after_seconds(response, _COOLDOWN_429_S))
                raise GrowwError(f"{method} {url} -> 429: {_safe_json(response)}")

            if response.status_code in (500, 502, 503, 504) and attempt < max_retries - 1:
                time.sleep(0.5 * (2**attempt))
                continue

            payload = _safe_json(response)
            if response.status_code >= 400:
                raise GrowwError(f"{method} {url} -> {response.status_code}: {payload}")
            status = str(payload.get("status") or "").upper()
            if status in {"FAILURE", "ERROR"}:
                raise GrowwError(f"{method} {url} rejected: {payload}")
            _clear_cooldown()
            return payload

        raise GrowwError(f"{method} {url} failed after {max_retries} attempts: {last_exc}")


_session = GrowwSession()
set_token = _session.set_token
set_credentials = _session.set_credentials


def _payload(response: dict):
    if isinstance(response, dict) and "payload" in response:
        return response["payload"]
    return response


def execution_healthcheck() -> tuple[bool, Optional[str]]:
    """Validate Groww credentials for orders/account via user margins probe."""
    try:
        data = _session.request("GET", f"{API_BASE}/margins/detail/user", max_retries=1)
        if not isinstance(data, dict):
            return False, "Groww health probe returned unexpected payload"
        return True, None
    except Exception as exc:
        return False, str(exc)


def healthcheck() -> tuple[bool, Optional[str]]:
    """Validate Groww credentials for market data (margins + live quote probe).

    Groww's free plan allows margins/orders but rejects live quotes and option
    chains with HTTP 403 / GA000. Probing the quote endpoint ensures the data
    source health dot honestly reports AUTH_FAILED when market data is gated.
    """
    ok, err = execution_healthcheck()
    if not ok:
        return False, err
    try:
        quote = get_spot_quote("NIFTY")
        if not isinstance(quote, dict) or quote.get("ltp") is None:
            return False, "Groww live quote probe returned no price"
        return True, None
    except Exception as exc:
        text = str(exc)
        if "403" in text or "GA000" in text or "forbidden" in text.lower():
            return (
                False,
                "403 Access forbidden for Groww live data — paid plan required for quotes/option chain (free plan supports orders only).",
            )
        return False, text


def _load_instruments(force_refresh: bool = False) -> list[dict]:
    """Load and daily-cache Groww's public instrument master CSV."""
    global _instruments_cache
    today = date.today()
    with _instruments_lock:
        if not force_refresh and _instruments_cache and _instruments_cache[0] == today:
            return _instruments_cache[1]
        if not force_refresh and _INSTRUMENTS_CACHE_PATH.is_file():
            try:
                mtime_date = date.fromtimestamp(_INSTRUMENTS_CACHE_PATH.stat().st_mtime)
                if mtime_date == today:
                    text = _INSTRUMENTS_CACHE_PATH.read_text(encoding="utf-8", errors="ignore")
                    rows = list(csv.DictReader(io.StringIO(text)))
                    _instruments_cache = (today, rows)
                    return rows
            except OSError:
                pass
        response = requests.get(INSTRUMENTS_CSV_URL, timeout=30)
        response.raise_for_status()
        text = response.text
        try:
            _INSTRUMENTS_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
            _INSTRUMENTS_CACHE_PATH.write_text(text, encoding="utf-8")
        except OSError:
            pass
        rows = list(csv.DictReader(io.StringIO(text)))
        _instruments_cache = (today, rows)
        return rows


def get_quote(trading_symbol: str, exchange: str = "NSE", segment: str = "CASH") -> Optional[dict]:
    """Fetch a normalized live quote from Groww Trade API v1."""
    data = _payload(_session.request(
        "GET",
        f"{API_BASE}/live-data/quote",
        params={
            "exchange": _exchange_for_api(exchange),
            "segment": str(segment or "CASH").upper(),
            "trading_symbol": str(trading_symbol).strip().upper(),
        },
    ))
    if not isinstance(data, dict) or not data:
        return None
    ohlc = data.get("ohlc") or {}
    if isinstance(ohlc, str):
        ohlc = {}
    ltp = _safe_float(data.get("last_price") if data.get("last_price") is not None else data.get("ltp"))
    prev_close = _safe_float(ohlc.get("close") if ohlc.get("close") is not None else data.get("close"))
    net_change = _safe_float(data.get("day_change") if data.get("day_change") is not None else data.get("net_change"))
    pct_change = _safe_float(data.get("day_change_perc") if data.get("day_change_perc") is not None else data.get("percent_change"))
    if net_change is None and ltp is not None and prev_close is not None:
        net_change = round(ltp - prev_close, 2)
    if pct_change is None and net_change is not None and prev_close:
        pct_change = round((net_change / prev_close) * 100.0, 2)
    return {
        "trading_symbol": str(trading_symbol).strip().upper(),
        "exchange": _exchange_for_api(exchange),
        "segment": str(segment or "CASH").upper(),
        "ltp": ltp,
        "last_price": ltp,
        "open": _safe_float(ohlc.get("open") if ohlc.get("open") is not None else data.get("open")),
        "high": _safe_float(ohlc.get("high") if ohlc.get("high") is not None else data.get("high")),
        "low": _safe_float(ohlc.get("low") if ohlc.get("low") is not None else data.get("low")),
        "close": prev_close,
        "net_change": net_change,
        "percent_change": pct_change,
        "pct_change": pct_change,
        "volume": _safe_int(data.get("volume")),
        "oi": _safe_int(data.get("open_interest")),
        "depth": data.get("depth"),
    }


def get_spot_quote(underlying: str) -> Optional[dict]:
    symbol = normalize_symbol(underlying)
    info = _INDEX_SYMBOLS.get(symbol)
    if info:
        return get_quote(info["trading_symbol"], exchange=info["exchange"], segment=info["segment"])
    return get_quote(symbol, exchange="NSE", segment="CASH")


def _extract_expiry_dates(data) -> list[str]:
    if isinstance(data, dict):
        for key in ("expiries", "expiry_dates", "data", "payload"):
            if key in data:
                return _extract_expiry_dates(data[key])
        return []
    if isinstance(data, list):
        return [str(x).strip() for x in data if x]
    return []


def list_expiries(underlying: str, exchange: str = "NFO") -> list[str]:
    """List upcoming option expiries in SmartAPI DDMMMYYYY format."""
    symbol = normalize_symbol(underlying)
    exch_api = _exchange_for_api(exchange)
    today = date.today()
    found: set[str] = set()
    for offset in (0, 1, 2):
        month = today.month + offset
        year = today.year + (month - 1) // 12
        month = ((month - 1) % 12) + 1
        try:
            resp = _session.request(
                "GET",
                f"{API_BASE}/historical/expiries",
                params={
                    "exchange": exch_api,
                    "underlying_symbol": symbol,
                    "year": year,
                    "month": month,
                },
            )
            for item in _extract_expiry_dates(_payload(resp)):
                ddmmm = _to_ddmmmyyyy(item)
                if ddmmm:
                    found.add(ddmmm)
        except Exception as exc:
            logger.debug("[groww] expiries lookup failed for %s %04d-%02d: %s", symbol, year, month, exc)
    parsed: list[tuple[date, str]] = []
    for label in found:
        try:
            dt = datetime.strptime(label, "%d%b%Y").date()
        except ValueError:
            continue
        if dt >= today:
            parsed.append((dt, label))
    parsed.sort(key=lambda pair: pair[0])
    return [label for _, label in parsed]


def get_atm_chain(
    underlying: str,
    expiry_ddmmmyyyy: str,
    strikes_around_atm: int = 10,
    exchange: str = "NFO",
) -> Optional[dict]:
    """Fetch combined CE/PE option chain with Greeks from Groww Trade API v1."""
    symbol = normalize_symbol(underlying)
    exch_api = _exchange_for_api(exchange)
    expiry_iso = _to_iso_date(expiry_ddmmmyyyy)
    data = _payload(_session.request(
        "GET",
        f"{API_BASE}/option-chain/exchange/{exch_api}/underlying/{symbol}",
        params={"expiry_date": expiry_iso},
    ))
    if not isinstance(data, dict):
        return None
    strikes_map = data.get("strikes") or {}
    if not isinstance(strikes_map, dict) or not strikes_map:
        return None
    spot = _safe_float(data.get("underlying_ltp")) or 0.0

    parsed_rows: list[dict] = []
    strike_values: list[float] = []
    for raw_strike, sides in strikes_map.items():
        strike_f = _safe_float(raw_strike)
        if strike_f is None or strike_f <= 0 or not isinstance(sides, dict):
            continue
        strike_values.append(strike_f)
        strike_val = int(strike_f) if strike_f.is_integer() else strike_f
        for side_key, opt_type in (("ce", "CE"), ("pe", "PE")):
            leg = sides.get(side_key) or sides.get("call_option" if opt_type == "CE" else "put_option")
            if not isinstance(leg, dict):
                continue
            greeks = leg.get("greeks") or {}
            tsym = str(leg.get("trading_symbol") or "").strip().upper()
            parsed_rows.append({
                "strike": strike_val,
                "type": opt_type,
                "tradingsymbol": tsym,
                "token": tsym,
                "exchange": exch_api,
                "ltp": _safe_float(leg.get("ltp")),
                "oi": _safe_float(leg.get("open_interest")),
                "volume": _safe_float(leg.get("volume")),
                "iv": _safe_float(greeks.get("iv")),
                "delta": _safe_float(greeks.get("delta")),
                "gamma": _safe_float(greeks.get("gamma")),
                "theta": _safe_float(greeks.get("theta")),
                "vega": _safe_float(greeks.get("vega")),
            })

    if not parsed_rows or not strike_values:
        return None
    sorted_strikes = sorted(set(strike_values))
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
                "tradingsymbol": row["tradingsymbol"],
                "token": row["tradingsymbol"],
                "exchange": row["exchange"],
            }
    return None


def place_order_raw(
    *,
    trading_symbol: str,
    quantity: int,
    exchange: str,
    segment: str,
    product: str,
    order_type: str,
    transaction_type: str,
    price: float = 0.0,
    trigger_price: float = 0.0,
    validity: str = "DAY",
    order_reference_id: Optional[str] = None,
) -> str:
    body: dict = {
        "trading_symbol": str(trading_symbol).strip().upper(),
        "quantity": int(quantity),
        "exchange": _exchange_for_api(exchange),
        "segment": str(segment).upper(),
        "product": str(product).upper(),
        "order_type": str(order_type).upper(),
        "transaction_type": str(transaction_type).upper(),
        "validity": str(validity or "DAY").upper(),
        "price": float(price) if str(order_type).upper() in {"LIMIT", "SL"} else 0.0,
    }
    if trigger_price and str(order_type).upper() in {"SL", "SL_M"}:
        body["trigger_price"] = float(trigger_price)
    if order_reference_id:
        body["order_reference_id"] = str(order_reference_id)[:20]
    data = _payload(_session.request("POST", f"{API_BASE}/order/create", json_body=body))
    if isinstance(data, dict):
        order_id = data.get("groww_order_id") or data.get("order_id") or data.get("orderId")
        if order_id:
            return str(order_id)
    raise GrowwError(f"Groww order/create returned no order id: {data}")


def get_order_book() -> list[dict]:
    data = _payload(_session.request("GET", f"{API_BASE}/order/list"))
    rows = data if isinstance(data, list) else (data.get("order_list") or data.get("orders") or []) if isinstance(data, dict) else []
    normalized: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        item = dict(row)
        item.setdefault("orderid", row.get("groww_order_id") or row.get("order_id"))
        item.setdefault("tradingsymbol", row.get("trading_symbol"))
        item.setdefault("orderstatus", row.get("order_status") or row.get("status"))
        item.setdefault("ordertag", row.get("order_reference_id"))
        normalized.append(item)
    return normalized


def get_positions(segment: Optional[str] = None) -> list[dict]:
    segments = [segment.upper()] if segment else ["FNO", "CASH"]
    normalized: list[dict] = []
    for seg in segments:
        data = _payload(_session.request("GET", f"{API_BASE}/positions/user", params={"segment": seg}))
        rows = data.get("positions") if isinstance(data, dict) else data
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            item = dict(row)
            item.setdefault("tradingsymbol", row.get("trading_symbol"))
            item.setdefault("netqty", row.get("quantity"))
            if "pnl" not in item or item["pnl"] is None:
                item["pnl"] = (_safe_float(row.get("realised_pnl")) or 0.0) + (_safe_float(row.get("unrealised_pnl")) or 0.0)
            normalized.append(item)
    return normalized


def get_funds() -> dict:
    data = _payload(_session.request("GET", f"{API_BASE}/margins/detail/user"))
    if not isinstance(data, dict):
        data = {}
    fno = data.get("fno_margin_details") or {}
    clear_cash = _safe_float(data.get("clear_cash")) or 0.0
    net_used = _safe_float(data.get("net_margin_used")) or 0.0
    available = _safe_float(fno.get("option_buy_balance_available"))
    if available is None:
        available = clear_cash
    return {
        "available_cash": clear_cash,
        "available_margin": available,
        "utilised_margin": net_used,
        "utilised_span": _safe_float(fno.get("span_margin_used")) or 0.0,
        "utilised_exposure": _safe_float(fno.get("exposure_margin_used")) or 0.0,
        "raw": data,
    }
