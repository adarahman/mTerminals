"""
brokers.smartapi.instruments
-----------------------
Resolves NSE/BSE F&O trading symbols (NIFTY, BANKNIFTY, MIDCPNIFTY, SENSEX
options/futures) to the numeric `symboltoken` AngelOne's SmartAPI needs for
quotes, WebSocket subscriptions, and order placement.

AngelOne publishes a daily instrument master (~ tens of MB, all exchanges,
all instruments) as a single JSON file. This module downloads it, caches it
locally, and builds fast lookup structures so option_chain_json.py / engine.py
can resolve symboltoken without re-parsing the master file per request.

Usage:
    resolver = InstrumentResolver()
    resolver.load()  # downloads fresh, or reads today's cache if present

    # Get a specific option contract token
    token = resolver.get_option_token(
        underlying="NIFTY", expiry="2026-07-16", strike=25000, option_type="CE"
    )

    # Get all strikes for an expiry (for building the option chain)
    chain = resolver.get_option_chain_tokens("NIFTY", "2026-07-16")

    # Get the index spot token
    spot_token = resolver.get_index_token("NIFTY")
"""

import re
import json
import logging
from datetime import date, datetime
from pathlib import Path
from typing import Optional

import requests

try:
    import orjson as _orjson
except ImportError:  # pragma: no cover
    _orjson = None

from infrastructure.config import settings

logger = logging.getLogger("angelone.instruments")

INSTRUMENT_MASTER_URL = (
    "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json"
)

# Previously defaulted to ./.angelone_cache -- a second cache location
# disconnected from paths.RUNTIME_DIR/CACHE_DIR (where every other
# cache/log lives) and resolved relative to the process's cwd. Now
# shares the same runtime/ tree via config.py; ANGELONE_CACHE_DIR still
# overrides it for anyone relying on the old path.
CACHE_DIR = Path(settings.instrument_cache_dir)
CACHE_FILE_TEMPLATE = "instrument_master_{date}.json"

# Underlying -> exchange + name-in-master mapping.
# AngelOne's master lists the "name" field as the underlying symbol exactly
# as NSE/BSE define it — these are the values actually seen in the file.
UNDERLYING_MAP = {
    "NIFTY":       {"exch_seg": "NFO", "name": "NIFTY"},
    "BANKNIFTY":   {"exch_seg": "NFO", "name": "BANKNIFTY"},
    "MIDCPNIFTY":  {"exch_seg": "NFO", "name": "MIDCPNIFTY"},
    "SENSEX":      {"exch_seg": "BFO", "name": "SENSEX"},
    "BANKEX":      {"exch_seg": "BFO", "name": "BANKEX"},
    "SENSEX50":    {"exch_seg": "BFO", "name": "SENSEX50"},
}

# Index spot tokens are fixed and well-known (NSE_CM / BSE_CM segment) —
# no need to search the master for these.
#
# NOTE on SENSEX50's tradingsymbol: unlike SENSEX/BANKEX, AngelOne's own
# AMXIDX spot row calls this index "S&P BSE SENSEX 50" in its `name` field
# — but the `symbol` field (the actual tradingsymbol to quote/subscribe
# with) is "SNSX50", matching the same short-code pattern as the others.
# Verified directly against the local scrip master cache.
INDEX_SPOT_TOKENS = {
    "NIFTY":      {"exchange": "NSE", "symboltoken": "99926000", "tradingsymbol": "Nifty 50"},
    "BANKNIFTY":  {"exchange": "NSE", "symboltoken": "99926009", "tradingsymbol": "Nifty Bank"},
    "MIDCPNIFTY": {"exchange": "NSE", "symboltoken": "99926074", "tradingsymbol": "NIFTY MID SELECT"},
    "SENSEX":     {"exchange": "BSE", "symboltoken": "99919000", "tradingsymbol": "SENSEX"},
    "BANKEX":     {"exchange": "BSE", "symboltoken": "99919012", "tradingsymbol": "BANKEX"},
    "SENSEX50":   {"exchange": "BSE", "symboltoken": "99919082", "tradingsymbol": "SNSX50"},
}


# Equity F&O futures only — one FUT per (underlying, expiry) vs hundreds of
# CE/PE options. Lot size is identical for that underlying's futures and all
# option contracts in a given NSE lot-size revision.
_FNO_FUT_TYPES = frozenset({"FUTSTK", "FUTIDX"})
_FNO_EXCHANGES = frozenset({"NFO", "BFO"})
# Known index underlyings supported for spot quotes and F&O option chains.
# Keeps niche/unquotable FUTIDX entries (e.g. NIFTYFPI, FOCIT) out of the
# symbol picker and WebSocket ?symbol= allowlist.
_FNO_INDEX_NAMES = frozenset({
    "NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "NIFTYNXT50",
    "SENSEX", "BANKEX", "SENSEX50",
})
_COMMODITY_UNDERLYINGS = frozenset(
    {
        "ALUMINIUM",
        "COPPER",
        "CRUDEOIL",
        "GOLD",
        "GOLDM",
        "LEAD",
        "NATURALGAS",
        "SILVER",
        "SILVERM",
        "ZINC",
    }
)
_COMMODITY_OPTION_TYPES = frozenset({"OPTFUT", "OPTCOM"})
# NSE CDS defines one contract unit in underlying currency units. The broker
# master `lotsize` field reports the number of order lots per contract (often
# 1), which is not the unit size shown or used by dashboard calculations.
CURRENCY_CONTRACT_UNITS = {
    "USDINR": 1_000,
    "EURINR": 1_000,
    "GBPINR": 1_000,
    "JPYINR": 100_000,
}
# AngelOne master mixes dummy/test underlyings (e.g. "011NSETEST") into the
# FUT segment — drop them so they never surface in /api/lot-sizes.
_TEST_SYMBOL_RE = re.compile(r"NSETEST", re.IGNORECASE)


class InstrumentResolver:
    def __init__(self, cache_dir: Optional[Path] = None):
        self.cache_dir = cache_dir or CACHE_DIR
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._instruments: list = []
        # (underlying, expiry_str, strike, option_type) -> instrument dict
        self._option_index: dict = {}
        # underlying -> {expiry_str -> [instrument dicts]}
        self._chain_index: dict = {}
        # underlying (upper) -> lot size, sourced from FUTSTK/FUTIDX only
        self._lot_size_map: dict = {}
        self._commodity_lot_size_map: dict = {}
        # Public F&O symbol universe, split by the master's actual FUT type.
        self._fno_indices: set = set()
        self._fno_stocks: set = set()
        self._commodity_option_index: dict = {}

    def _today_cache_path(self) -> Path:
        return self.cache_dir / CACHE_FILE_TEMPLATE.format(date=date.today().isoformat())

    def load(self, force_refresh: bool = False):
        """Loads instrument master from today's local cache if present,
        otherwise downloads fresh from AngelOne and caches it. The master
        changes daily (new expiries roll in), so cache is date-scoped."""
        cache_path = self._today_cache_path()

        if not force_refresh and cache_path.exists():
            logger.info("Loading instrument master from cache: %s", cache_path)
            with open(cache_path, "rb") as f:
                raw = f.read()
            self._instruments = (
                _orjson.loads(raw) if _orjson is not None else json.loads(raw)
            )
        else:
            logger.info("Downloading instrument master from AngelOne...")
            resp = requests.get(INSTRUMENT_MASTER_URL, timeout=30)
            resp.raise_for_status()
            self._instruments = resp.json()
            if _orjson is not None:
                with open(cache_path, "wb") as f:
                    f.write(_orjson.dumps(self._instruments))
            else:
                with open(cache_path, "w") as f:
                    json.dump(self._instruments, f)
            logger.info(
                "Cached %d instruments to %s", len(self._instruments), cache_path
            )

        self._build_indexes()
        return self

    def _build_indexes(self):
        """
        Master JSON records look like:
        {
          "token": "58662",
          "symbol": "NIFTY16JUL2625000CE",
          "name": "NIFTY",
          "expiry": "16JUL2026",
          "strike": "2500000.000000",   # NOTE: strike is in paise (x100)
          "lotsize": "75",
          "instrumenttype": "OPTIDX",
          "exch_seg": "NFO",
          "tick_size": "5.000000"
        }

        Lot sizes are taken from FUTSTK/FUTIDX only (not CE/PE). Every F&O
        underlying shares one lot size across its futures and all option
        contracts for a given revision — scanning thousands of OPT rows is
        wasted work and memory. First-seen FUT wins when multiple expiries
        exist (lot size is identical across expiries).

        Option indexes still cover whatever OPTIDX/OPTSTK names appear in
        the master (token/chain resolution), using each record's own
        exch_seg rather than UNDERLYING_MAP (which only lists indices for
        spot-token convenience).
        """
        self._option_index.clear()
        self._chain_index.clear()
        self._lot_size_map.clear()
        self._commodity_lot_size_map.clear()
        self._fno_indices.clear()
        self._fno_stocks.clear()
        self._commodity_option_index.clear()

        for inst in self._instruments:
            itype = inst.get("instrumenttype") or ""
            exch = inst.get("exch_seg") or ""
            name = (inst.get("name") or "").strip().upper()

            if exch == "MCX" and itype == "FUTCOM" and name:
                try:
                    commodity_lot = int(float(inst.get("lotsize") or 0))
                except (TypeError, ValueError):
                    commodity_lot = 0
                if commodity_lot > 0:
                    self._commodity_lot_size_map.setdefault(name, commodity_lot)

            # ── Lot size from futures alone ────────────────────────────
            # Prefer NFO/BFO equity-index futures; skip currency/commodity
            # FUT* rows that would pollute the F&O map. First expiry wins —
            # lot size is identical across near/next/far for a given revision.
            if (
                itype in _FNO_FUT_TYPES
                and exch in _FNO_EXCHANGES
                and name
                and not _TEST_SYMBOL_RE.search(name)
            ):
                if itype == "FUTIDX":
                    if name in _FNO_INDEX_NAMES:
                        self._fno_indices.add(name)
                else:
                    self._fno_stocks.add(name)

                try:
                    lot = int(float(inst.get("lotsize") or 0))
                except (TypeError, ValueError):
                    lot = 0
                if lot > 0 and name not in self._lot_size_map:
                    self._lot_size_map[name] = lot

            if (
                exch == "MCX"
                and itype in _COMMODITY_OPTION_TYPES
            ):
                symbol = str(inst.get("symbol", "")).upper()
                option_type = symbol[-2:] if symbol.endswith(("CE", "PE")) else None
                # AngelOne's MCX master has used OPTFUT and OPTCOM for
                # commodity options across different master versions.
                # Accept both spellings so valid contracts are indexed.
                try:
                    expiry = datetime.strptime(
                        inst.get("expiry", ""), "%d%b%Y"
                    ).strftime("%d%b%Y").upper()
                    strike = round(float(inst.get("strike", "0")) / 100.0, 2)
                except (TypeError, ValueError):
                    continue
                if option_type in ("CE", "PE"):
                    self._commodity_option_index.setdefault(
                        (name, expiry), {}
                    )[(strike, option_type)] = inst

            if itype not in ("OPTIDX", "OPTSTK"):
                continue

            if not name:
                continue

            symbol = inst.get("symbol", "")
            option_type = symbol[-2:] if symbol.endswith(("CE", "PE")) else None
            if option_type not in ("CE", "PE"):
                continue

            raw_expiry = inst.get("expiry", "")  # e.g. "16JUL2026"
            try:
                expiry_norm = datetime.strptime(raw_expiry, "%d%b%Y").date().isoformat()
            except ValueError:
                continue

            try:
                strike = round(float(inst.get("strike", "0")) / 100.0, 2)
            except ValueError:
                continue

            key = (name, expiry_norm, strike, option_type)
            self._option_index[key] = inst

            self._chain_index.setdefault(name, {}).setdefault(expiry_norm, []).append(inst)

        logger.info(
            "Indexed %d option contracts across %d underlyings; "
            "%d lot sizes from FUTSTK/FUTIDX",
            len(self._option_index),
            len(self._chain_index),
            len(self._lot_size_map),
        )

    def get_option_token(
        self, underlying: str, expiry: str, strike: float, option_type: str
    ) -> Optional[dict]:
        """
        expiry: 'YYYY-MM-DD' (normalized ISO format)
        strike: e.g. 25000 or 25000.0
        option_type: 'CE' | 'PE'
        Returns dict with token, symbol, lotsize, tick_size, exch_seg — or None.
        """
        key = (underlying.upper(), expiry, round(float(strike), 2), option_type.upper())
        return self._option_index.get(key)

    def get_option_chain_tokens(self, underlying: str, expiry: str) -> list:
        """All strikes (both CE and PE) for a given underlying + expiry."""
        return self._chain_index.get(underlying.upper(), {}).get(expiry, [])

    def get_available_expiries(self, underlying: str) -> list:
        return sorted(self._chain_index.get(underlying.upper(), {}).keys())

    def get_index_token(self, underlying: str) -> dict:
        """Fixed spot index token — no master lookup needed."""
        return INDEX_SPOT_TOKENS[underlying.upper()]

    def get_lot_size(self, underlying: str) -> int:
        """
        Current lot size for `underlying`, from the FUTSTK/FUTIDX row in
        the AngelOne master (not from CE/PE options).

        One futures contract per expiry is enough: lot size is shared by
        that underlying's futures and every option contract for the same
        NSE lot-size revision. Raises KeyError if no FUT row was indexed
        (call .load() first, or the name isn't an F&O underlying) —
        silently guessing would corrupt OI/GEX/PnL math.
        """
        underlying = (underlying or "").upper()
        lot = self._lot_size_map.get(underlying)
        if lot is None:
            lot = self._commodity_lot_size_map.get(underlying)
        if lot is None:
            raise KeyError(
                f"No FUT-derived lot size for '{underlying}' — call .load() "
                f"first, or check the name is a live NFO/BFO F&O underlying."
            )
        return lot

    def get_all_lot_sizes(self) -> dict:
        """Full underlying -> lot size map (copy) for /api/lot-sizes etc."""
        return {**self._lot_size_map, **self._commodity_lot_size_map}

    def get_fno_underlyings(self) -> dict:
        """Live public FUTIDX/FUTSTK universe for the symbol picker."""
        return {
            "indices": sorted(self._fno_indices),
            "stocks": sorted(self._fno_stocks),
        }

    def get_commodity_futures_contract(
        self, underlying: str, which: str = "NEAR"
    ) -> Optional[dict]:
        """Resolve a supported MCX commodity's nearest live FUTCOM contract."""
        requested = (underlying or "").strip().upper()
        candidates = []
        for row in self._instruments:
            if (
                row.get("exch_seg") != "MCX"
                or row.get("instrumenttype") != "FUTCOM"
                or str(row.get("name") or "").strip().upper() != requested
            ):
                continue
            try:
                expiry = datetime.strptime(row.get("expiry", ""), "%d%b%Y")
            except (TypeError, ValueError):
                continue
            candidates.append((row, expiry))

        if not candidates:
            return None
        candidates.sort(key=lambda pair: pair[1])
        today = datetime.combine(date.today(), datetime.min.time())
        live = [(row, expiry) for row, expiry in candidates if expiry >= today]
        if not live:
            return None
        index = min(
            {"NEAR": 0, "NEXT": 1, "FAR": 2}.get(which.upper(), 0),
            len(live) - 1,
        )
        return live[index][0]

    def get_commodity_underlyings(self) -> list[str]:
        """Return MCX underlyings with a non-expired futures contract."""
        today = datetime.combine(date.today(), datetime.min.time())
        symbols = set()
        for row in self._instruments:
            if row.get("exch_seg") != "MCX" or row.get("instrumenttype") != "FUTCOM":
                continue
            name = str(row.get("name") or "").strip().upper()
            if not name:
                continue
            try:
                expiry = datetime.strptime(row.get("expiry", ""), "%d%b%Y")
            except (TypeError, ValueError):
                continue
            if expiry >= today:
                symbols.add(name)
        return sorted(symbols)

    def get_currency_futures_contract(
        self, underlying: str, which: str = "NEAR"
    ) -> Optional[dict]:
        """Resolve a non-expired CDS FUTCUR contract by expiry slot."""
        requested = (underlying or "").strip().upper()
        if requested not in {"USDINR", "EURINR", "GBPINR", "JPYINR"}:
            return None
        candidates = []
        today = datetime.combine(date.today(), datetime.min.time())
        for row in self._instruments:
            if (
                row.get("exch_seg") != "CDS"
                or row.get("instrumenttype") != "FUTCUR"
                or str(row.get("name") or "").strip().upper() != requested
            ):
                continue
            try:
                expiry = datetime.strptime(row.get("expiry", ""), "%d%b%Y")
            except (TypeError, ValueError):
                continue
            if expiry >= today:
                candidates.append((row, expiry))
        candidates.sort(key=lambda pair: pair[1])
        if not candidates:
            return None
        index = min({"NEAR": 0, "NEXT": 1, "FAR": 2}.get(
            str(which or "NEAR").upper(), 0
        ), len(candidates) - 1)
        return candidates[index][0]

    def get_currency_option_contracts(
        self, underlying: str, expiry: str | None = None,
        reference_price: float | None = None, strikes_around: int = 8,
    ) -> dict:
        """Resolve nearby CDS OPTCUR contracts and available expiries."""
        requested = (underlying or "").strip().upper()
        if requested not in {"USDINR", "EURINR", "GBPINR", "JPYINR"}:
            return {"expiry": None, "expiries": [], "contracts": []}
        today = datetime.combine(date.today(), datetime.min.time())
        grouped = {}
        for row in self._instruments:
            if (row.get("exch_seg") != "CDS"
                    or row.get("instrumenttype") != "OPTCUR"
                    or str(row.get("name") or "").strip().upper() != requested):
                continue
            try:
                parsed = datetime.strptime(row.get("expiry", ""), "%d%b%Y")
                strike = round(float(row.get("strike", "0")) / 10_000_000.0, 4)
            except (TypeError, ValueError):
                continue
            if parsed < today:
                continue
            symbol = str(row.get("symbol") or "").upper()
            option_type = symbol[-2:]
            if option_type not in {"CE", "PE"} or strike <= 0:
                continue
            expiry_key = parsed.date().isoformat()
            grouped.setdefault(expiry_key, []).append({
                "symbol": row.get("symbol"), "token": str(row.get("token") or ""),
                "strike": strike, "type": option_type,
                "expiry": parsed.strftime("%d-%b-%Y"),
                "lotsize": CURRENCY_CONTRACT_UNITS[requested],
            })
        expiries = sorted(grouped)
        selected = None
        if expiry:
            raw = str(expiry).strip().upper()
            try:
                selected = datetime.strptime(raw, "%Y-%m-%d").date().isoformat()
            except ValueError:
                try:
                    selected = datetime.strptime(raw, "%d-%b-%Y").date().isoformat()
                except ValueError:
                    try:
                        selected = datetime.strptime(raw, "%d%b%Y").date().isoformat()
                    except ValueError:
                        selected = None
            if selected not in grouped:
                return {"expiry": None, "expiries": expiries, "contracts": []}
        elif expiries:
            selected = expiries[0]
        contracts = grouped.get(selected, []) if selected else []
        strikes = sorted({item["strike"] for item in contracts})
        if reference_price and strikes:
            nearest = sorted(strikes, key=lambda value: abs(value - reference_price))[:max(1, strikes_around * 2 + 1)]
            keep = set(nearest)
            contracts = [item for item in contracts if item["strike"] in keep]
        contracts.sort(key=lambda item: (item["strike"], item["type"]))
        return {"expiry": selected, "expiries": expiries, "contracts": contracts}

    def get_commodity_option_expiries(self, underlying: str) -> list[str]:
        """Return sorted, non-expired MCX commodity option expiries."""
        requested = (underlying or "").strip().upper()
        today = date.today()
        expiries = []
        for name, expiry in self._commodity_option_index:
            if name != requested:
                continue
            try:
                parsed = datetime.strptime(expiry, "%d%b%Y").date()
            except ValueError:
                continue
            if parsed >= today:
                expiries.append((parsed, expiry))
        return [expiry for _, expiry in sorted(expiries)]

    def get_commodity_option_contracts(
        self,
        underlying: str,
        expiry: str,
        reference_price: float,
        strikes_around_atm: int = 10,
    ) -> list[dict]:
        """Return CE/PE contracts for the available strikes nearest the future price."""
        requested = (underlying or "").strip().upper()
        try:
            normalized_expiry = datetime.strptime(expiry, "%d%b%Y").strftime(
                "%d%b%Y"
            ).upper()
            reference = float(reference_price)
        except (TypeError, ValueError):
            return []

        contracts = self._commodity_option_index.get(
            (requested, normalized_expiry), {}
        )
        strikes = sorted({strike for strike, _ in contracts})
        if not strikes:
            return []
        atm_index = min(range(len(strikes)), key=lambda index: abs(strikes[index] - reference))
        start = max(0, atm_index - max(0, strikes_around_atm))
        end = min(len(strikes), atm_index + max(0, strikes_around_atm) + 1)
        return [
            {
                "strike": strike,
                "type": option_type,
                "symbol": row.get("symbol"),
                "token": row.get("token"),
            }
            for strike in strikes[start:end]
            for option_type in ("CE", "PE")
            if (row := contracts.get((strike, option_type))) is not None
        ]

    def get_commodity_execution_contract(self, underlying, instrument_type, expiry, strike=None):
        """Resolve an exact MCX FUTCOM or CE/PE contract for order routing."""
        requested = str(underlying or "").strip().upper()
        try:
            target_expiry = datetime.strptime(str(expiry or "").upper(), "%d-%b-%Y").strftime("%d%b%Y")
        except ValueError:
            try:
                target_expiry = datetime.strptime(str(expiry or "").upper(), "%d%b%Y").strftime("%d%b%Y")
            except ValueError:
                return None
        kind = str(instrument_type or "").strip().upper()
        for row in self._instruments:
            if row.get("exch_seg") != "MCX" or str(row.get("name") or "").strip().upper() != requested:
                continue
            try:
                row_expiry = datetime.strptime(str(row.get("expiry") or "").upper(), "%d%b%Y").strftime("%d%b%Y")
            except ValueError:
                continue
            if row_expiry != target_expiry:
                continue
            symbol = str(row.get("symbol") or "").upper()
            if kind == "FUT" and row.get("instrumenttype") == "FUTCOM":
                return row
            if kind in {"CE", "PE"} and row.get("instrumenttype") in _COMMODITY_OPTION_TYPES:
                try:
                    row_strike = float(row.get("strike") or 0) / 100.0
                except (TypeError, ValueError):
                    continue
                if symbol.endswith(kind) and abs(row_strike - float(strike or 0)) < 0.01:
                    return row
        return None

    def build_ws_subscription_list(self, underlying: str, expiry: str) -> list:
        """
        Builds the token list block for AngelOneTicker.subscribe_tokens(),
        e.g. for feeding straight into option_chain_json.py's WS setup.
        Returns: [{"exchangeType": <NFO/BFO int>, "tokens": [...]}]
        """
        contracts = self.get_option_chain_tokens(underlying, expiry)
        if not contracts:
            raise KeyError(f"No contracts found for '{underlying}' at {expiry}.")
        # exch_seg comes off the contracts themselves (every record already
        # carries it) rather than UNDERLYING_MAP, which only covers indices
        # and would KeyError for any stock underlying.
        exch_seg = contracts[0]["exch_seg"]
        exchange_key = "NSE_FO" if exch_seg == "NFO" else "BSE_FO"
        tokens = [c["token"] for c in contracts]
        return {exchange_key: tokens}


# ── Module-level singleton ────────────────────────────────────────────────
# Lets other modules (e.g. engine.py) do `get_lot_size("NIFTY")` without
# owning/loading a resolver instance themselves. Loads (or reads today's
# cache) once, lazily, on first use.
_default_resolver: Optional["InstrumentResolver"] = None


def _resolver() -> "InstrumentResolver":
    global _default_resolver
    if _default_resolver is None:
        _default_resolver = InstrumentResolver().load()
    return _default_resolver


def get_lot_size(underlying: str, refresh: bool = False) -> int:
    """Convenience wrapper: resolves lot size via the shared resolver.
    Source of truth is FUTSTK/FUTIDX rows in the AngelOne master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_lot_size(underlying)


def get_all_lot_sizes(refresh: bool = False) -> dict:
    """All F&O underlying -> lot size mappings from futures rows."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_all_lot_sizes()


def get_fno_underlyings(refresh: bool = False) -> dict:
    """All live F&O underlyings from the public daily ScripMaster."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_fno_underlyings()


def get_commodity_futures_contract(
    underlying: str, which: str = "NEAR", refresh: bool = False
) -> Optional[dict]:
    """Resolve a live MCX FUTCOM contract from the daily instrument master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_commodity_futures_contract(underlying, which)


def get_commodity_underlyings(refresh: bool = False) -> list[str]:
    """Return live MCX futures underlyings from the daily instrument master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_commodity_underlyings()


def get_commodity_execution_contract(underlying, instrument_type, expiry, strike=None):
    global _default_resolver
    if _default_resolver is None:
        _default_resolver = InstrumentResolver().load()
    return _default_resolver.get_commodity_execution_contract(
        underlying, instrument_type, expiry, strike
    )


def get_currency_futures_contract(
    underlying: str, refresh: bool = False, *, which: str = "NEAR"
) -> Optional[dict]:
    """Resolve a live CDS FUTCUR contract by expiry slot."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_currency_futures_contract(underlying, which)


def get_currency_option_contracts(
    underlying: str, expiry: str | None = None,
    reference_price: float | None = None, strikes_around: int = 8,
    refresh: bool = False,
) -> dict:
    """Resolve nearby CDS OPTCUR contracts from the daily instrument master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_currency_option_contracts(
        underlying, expiry, reference_price, strikes_around
    )


def get_commodity_option_expiries(
    underlying: str, refresh: bool = False
) -> list[str]:
    """Return live MCX option expiries from the daily instrument master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_commodity_option_expiries(underlying)


def get_commodity_option_contracts(
    underlying: str,
    expiry: str,
    reference_price: float,
    strikes_around_atm: int = 10,
    refresh: bool = False,
) -> list[dict]:
    """Resolve MCX CE/PE tokens around a futures-price reference."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_commodity_option_contracts(
        underlying, expiry, reference_price, strikes_around_atm
    )


def get_commodity_option_contract(
    underlying: str,
    expiry: str,
    strike: float,
    opt_type: str,
    refresh: bool = False,
) -> Optional[dict]:
    """Resolve an exact MCX CE/PE contract token by strike and expiry."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    return _default_resolver.get_commodity_execution_contract(
        underlying, opt_type, expiry, strike=strike
    )


def get_available_expiries(underlying: str, refresh: bool = False) -> list[str]:
    """Future expiries from the public instrument master in display format."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    requested = (underlying or "").strip().upper()
    if not requested:
        return []
    from brokers.symbol_names import canonicalize_underlying

    canonical = canonicalize_underlying(requested, _default_resolver._chain_index) or requested
    today = date.today()
    parsed = []
    for raw in _default_resolver.get_available_expiries(canonical):
        try:
            expiry = datetime.strptime(raw, "%d%b%Y")
        except ValueError:
            continue
        if expiry.date() >= today:
            parsed.append(expiry)
    return [expiry.strftime("%d-%b-%Y") for expiry in sorted(parsed)]


def get_futures_contract(
    underlying: str,
    *,
    expiry: str | None = None,
    exchange: str = "NFO",
    which: str = "NEAR",
    refresh: bool = False,
) -> dict | None:
    """Resolve a FUTIDX/FUTSTK row from the public instrument master."""
    global _default_resolver
    if refresh or _default_resolver is None:
        _default_resolver = InstrumentResolver().load(force_refresh=refresh)
    requested = (underlying or "").strip().upper()
    if not requested:
        return None
    from brokers.symbol_names import canonicalize_underlying

    known = {
        row.get("name")
        for row in _default_resolver._instruments
        if row.get("name") and row.get("instrumenttype") in _FNO_FUT_TYPES
    }
    canonical = canonicalize_underlying(requested, known) or requested
    candidates = []
    for row in _default_resolver._instruments:
        if (
            row.get("exch_seg") != exchange
            or row.get("name") != canonical
            or row.get("instrumenttype") not in _FNO_FUT_TYPES
        ):
            continue
        try:
            parsed_expiry = datetime.strptime(row.get("expiry", ""), "%d%b%Y")
        except (TypeError, ValueError):
            continue
        candidates.append((row, parsed_expiry))
    if not candidates:
        return None
    candidates.sort(key=lambda pair: pair[1])
    if expiry:
        try:
            target = datetime.strptime(expiry, "%d-%b-%Y").strftime("%d%b%Y").upper()
        except ValueError:
            return None
        return next((row for row, _ in candidates if row.get("expiry") == target), None)
    today = datetime.combine(date.today(), datetime.min.time())
    live = [(row, exp) for row, exp in candidates if exp >= today] or candidates
    index = min({"NEAR": 0, "NEXT": 1, "FAR": 2}.get(which.upper(), 0), len(live) - 1)
    return live[index][0]


if __name__ == "__main__":
    from infrastructure.logging import configure_logging
    configure_logging()
    resolver = InstrumentResolver().load()

    for sym in ("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX",
                "SBIN", "RELIANCE", "TCS"):
        try:
            print(f"get_lot_size({sym!r}) -> {resolver.get_lot_size(sym)}")
        except KeyError as e:
            print(f"get_lot_size({sym!r}) -> MISSING ({e})")

    expiries = resolver.get_available_expiries("NIFTY")
    print(f"NIFTY expiries available: {expiries[:5]}")

    if expiries:
        nearest = expiries[0]
        chain = resolver.get_option_chain_tokens("NIFTY", nearest)
        print(f"NIFTY {nearest}: {len(chain)} contracts")

        atm_call = resolver.get_option_token("NIFTY", nearest, 25000, "CE")
        print("25000 CE ->", atm_call)
