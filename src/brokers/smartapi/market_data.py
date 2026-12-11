"""Broker-neutral market-data adapter for Angel One SmartAPI."""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Optional

from market.depth import extract_quote_depth

logger = logging.getLogger(__name__)


def _safe_float(value) -> Optional[float]:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _quote_is_foreign_commodity(quote, underlying):
    """True when a getMarketData row clearly belongs to another MCX commodity.

    Angel's batch endpoint intermittently returns a row for a different
    instrument while still keying it under the requested symbolToken
    (observed: SILVER ~142k quotes surfacing on a NATURALGAS ~340
    request). The row's own tradingSymbol/symbol still names the true
    instrument, so a different commodity name there is positive evidence
    of a bad row — reject it rather than letting a foreign price reach
    the dashboard. Anything unrecognized is left alone; the API-layer
    bad-tick guards cover residual cases.
    """
    from brokers.smartapi.instruments import _COMMODITY_UNDERLYINGS

    candidate = str(
        quote.get("tradingSymbol") or quote.get("symbol") or ""
    ).strip().upper()
    if not candidate:
        return False
    name = str(underlying or "").strip().upper()
    for other in _COMMODITY_UNDERLYINGS:
        if other == name or not candidate.startswith(other):
            continue
        # Name must be followed by a non-letter (digit/space) so GOLD
        # rows don't flag GOLDM and vice versa.
        if len(candidate) == len(other) or not candidate[len(other)].isalpha():
            return True
    return False


def _safe_positive_int(value) -> Optional[int]:
    number = _safe_float(value)
    if number is None or number <= 0 or not number.is_integer():
        return None
    return int(number)


class SmartApiMarketData:
    """Delegate the common market-data contract to the SmartAPI client."""

    def list_expiries(self, underlying, exchange="NFO"):
        from brokers.smartapi.client import list_expiries

        return list_expiries(underlying, exchange=exchange)

    def get_atm_chain(
        self, underlying, expiry_ddmmmyyyy, strikes_around_atm=10, exchange="NFO"
    ):
        from brokers.smartapi.client import get_atm_chain

        return get_atm_chain(
            underlying, expiry_ddmmmyyyy, strikes_around_atm, exchange=exchange
        )

    def get_atm_chain_tokens(
        self, underlying, expiry_ddmmmyyyy, strikes_around_atm=10, exchange="NFO"
    ):
        from brokers.smartapi.client import get_atm_chain_tokens

        return get_atm_chain_tokens(
            underlying, expiry_ddmmmyyyy, strikes_around_atm, exchange=exchange
        )

    def find_option_token(
        self, underlying, expiry_ddmmmyyyy, strike, opt_type, exchange="NFO"
    ):
        from brokers.smartapi.client import find_option_token

        return find_option_token(
            underlying, expiry_ddmmmyyyy, strike, opt_type, exchange=exchange
        )

    def get_batch_quotes(self, exchange, symbol_token_pairs, mode="FULL"):
        from brokers.smartapi.client import get_batch_quotes

        return get_batch_quotes(exchange, symbol_token_pairs, mode=mode)

    def get_batch_quotes_by_token(
        self, exchange, symbol_token_pairs, mode="FULL", **retry_policy
    ):
        from brokers.smartapi.client import get_batch_quotes_by_token

        return get_batch_quotes_by_token(
            exchange, symbol_token_pairs, mode=mode, **retry_policy
        )

    def get_spot_quote(self, underlying):
        from brokers.smartapi.client import get_spot_quote

        return get_spot_quote(underlying)

    def get_index_quotes_batch(self, symbols):
        from brokers.smartapi.client import get_index_quotes_batch

        return get_index_quotes_batch(symbols)

    def get_futures_quote(self, underlying, which="NEAR"):
        from brokers.smartapi.instruments import get_futures_contract

        future = get_futures_contract(underlying, exchange="NFO", which=which)
        if not future:
            return None
        quotes = self.get_batch_quotes(
            "NFO", [(future.get("symbol"), future.get("token"))], mode="FULL"
        )
        quote = quotes.get(future.get("symbol")) if quotes else None
        if not quote:
            return None
        ltp = _safe_float(quote.get("ltp"))
        previous_close = _safe_float(quote.get("close"))
        change = _safe_float(quote.get("netChange"))
        percent_change = _safe_float(quote.get("percentChange"))
        if not percent_change and previous_close and ltp:
            percent_change = round(((ltp - previous_close) / previous_close) * 100.0, 2)
        spot_quote = self.get_spot_quote(underlying)
        spot = spot_quote["ltp"] if spot_quote else 0.0
        return {
            "Contract": future.get("symbol"),
            "Underlying": underlying,
            "Expiry": datetime.strptime(future["expiry"], "%d%b%Y").strftime("%d-%b-%Y"),
            "LotSize": _safe_positive_int(future.get("lotsize")),
            "LTP": ltp,
            "Change": change,
            "PctChange": percent_change,
            "Open": _safe_float(quote.get("open")),
            "High": _safe_float(quote.get("high")),
            "Low": _safe_float(quote.get("low")),
            "PrevClose": previous_close,
            "Volume": _safe_float(quote.get("tradeVolume")),
            "Turnover": None,
            "OI": _safe_float(quote.get("opnInterest")),
            "Spot": spot,
            "Basis": round(ltp - spot, 2) if spot and ltp else None,
            "Depth": extract_quote_depth(quote),
            "FutSource": "SMARTAPI",
        }

    def get_commodity_futures_quote(self, underlying, which="NEAR"):
        from brokers.smartapi.instruments import get_commodity_futures_contract

        future = get_commodity_futures_contract(underlying, which=which)
        if not future:
            return None
        token = str(future.get("token") or "")
        quote = None
        for attempt in range(2):
            quotes = self.get_batch_quotes_by_token(
                "MCX", [(future.get("symbol"), token)], mode="FULL"
            )
            candidate = quotes.get(token) if quotes else None
            if candidate and _quote_is_foreign_commodity(candidate, underlying):
                logger.warning(
                    "[smartapi] rejecting foreign MCX quote for %s (attempt %d): "
                    "token=%s tradingSymbol=%s",
                    future.get("symbol"),
                    attempt + 1,
                    token,
                    candidate.get("tradingSymbol"),
                )
                continue
            quote = candidate
            break
        if not quote:
            return None
        ltp = _safe_float(quote.get("ltp"))
        if ltp is None:
            return None
        previous_close = _safe_float(quote.get("close"))
        change = _safe_float(quote.get("netChange"))
        percent_change = _safe_float(quote.get("percentChange"))
        if percent_change is None and previous_close and ltp:
            percent_change = round(
                ((ltp - previous_close) / previous_close) * 100.0, 2
            )
        return {
            "Contract": future.get("symbol"),
            "Underlying": underlying,
            "Exchange": "MCX",
            "LotSize": _safe_positive_int(future.get("lotsize")),
            "Expiry": datetime.strptime(
                future["expiry"], "%d%b%Y"
            ).strftime("%d-%b-%Y"),
            "LTP": ltp,
            "Change": change,
            "PctChange": percent_change,
            "Open": _safe_float(quote.get("open")),
            "High": _safe_float(quote.get("high")),
            "Low": _safe_float(quote.get("low")),
            "PrevClose": previous_close,
            "Volume": _safe_float(quote.get("tradeVolume")),
            "OI": _safe_float(quote.get("opnInterest")),
            "Depth": extract_quote_depth(quote),
            "FutSource": "SMARTAPI",
        }

    def get_currency_futures_quote(self, underlying, which="NEAR"):
        from brokers.smartapi.instruments import (
            CURRENCY_CONTRACT_UNITS,
            get_currency_futures_contract,
        )

        future = get_currency_futures_contract(underlying, which=which)
        if not future:
            return None
        token = str(future.get("token") or "")
        quotes = self.get_batch_quotes_by_token(
            "CDS", [(future.get("symbol"), token)], mode="FULL"
        )
        quote = quotes.get(token) if quotes else None
        ltp = _safe_float(quote.get("ltp")) if quote else None
        if ltp is None:
            return None
        previous_close = _safe_float(quote.get("close"))
        change = _safe_float(quote.get("netChange"))
        percent_change = _safe_float(quote.get("percentChange"))
        if percent_change is None and previous_close:
            percent_change = round((ltp - previous_close) / previous_close * 100, 2)
        return {
            "Contract": future.get("symbol"),
            "Underlying": underlying,
            "Exchange": "CDS",
            "Expiry": datetime.strptime(future["expiry"], "%d%b%Y").strftime("%d-%b-%Y"),
            "LotSize": CURRENCY_CONTRACT_UNITS.get(str(underlying).upper()),
            "LTP": ltp,
            "Change": change,
            "PctChange": percent_change,
            "PrevClose": previous_close,
            "Depth": extract_quote_depth(quote),
            "FutSource": "SMARTAPI",
        }

    def get_currency_option_chain(
        self, underlying, expiry=None, strikes_around=8, which="NEAR"
    ):
        from brokers.smartapi.instruments import (
            CURRENCY_CONTRACT_UNITS,
            get_currency_option_contracts,
        )

        future_quote = self.get_currency_futures_quote(underlying, which)
        reference = future_quote.get("LTP") if future_quote else None
        resolved = get_currency_option_contracts(
            underlying, expiry=expiry, reference_price=reference,
            strikes_around=strikes_around,
        )
        contracts = resolved.get("contracts") or []
        pairs = [(item["symbol"], item["token"]) for item in contracts]
        quotes = self.get_batch_quotes_by_token("CDS", pairs, mode="FULL")
        by_strike = {}
        for item in contracts:
            raw = quotes.get(item["token"])
            if not raw:
                continue
            option = {
                "symbol": item["symbol"], "ltp": _safe_float(raw.get("ltp")),
                "change": _safe_float(raw.get("netChange")),
                "pct_change": _safe_float(raw.get("percentChange")),
                "oi": _safe_float(raw.get("opnInterest")),
                "volume": _safe_float(raw.get("tradeVolume")),
                "depth": extract_quote_depth(raw),
            }
            by_strike.setdefault(item["strike"], {"strike": item["strike"]})[
                "call" if item["type"] == "CE" else "put"
            ] = option
        return {
            "expiry": resolved.get("expiry"),
            "expiries": resolved.get("expiries") or [],
            "spot": reference,
            "lot_size": CURRENCY_CONTRACT_UNITS.get(str(underlying).upper()),
            "rows": [by_strike[key] for key in sorted(by_strike)],
        }

    def get_commodity_option_expiries(self, underlying):
        from brokers.smartapi.instruments import get_commodity_option_expiries

        return get_commodity_option_expiries(underlying)

    commodity_previous_close_oi_unit = "units"

    def get_commodity_option_previous_close_oi(self, token):
        from brokers.smartapi.history import get_previous_close_oi

        return get_previous_close_oi("MCX", str(token))

    def get_commodity_option_chain(
        self, underlying, expiry, strikes_around_atm=10, future_quote=None
    ):
        from brokers.smartapi.instruments import get_commodity_option_contracts

        future = future_quote or self.get_commodity_futures_quote(underlying)
        if not future:
            return None
        contracts = get_commodity_option_contracts(
            underlying,
            expiry,
            future["LTP"],
            strikes_around_atm=strikes_around_atm,
        )
        if not contracts:
            return None
        pairs = [(row["symbol"], row["token"]) for row in contracts]
        quotes = self.get_batch_quotes_by_token("MCX", pairs, mode="FULL")
        rows = []
        for contract in contracts:
            quote = quotes.get(str(contract["token"]))
            if not quote:
                continue
            if _quote_is_foreign_commodity(quote, underlying):
                logger.warning(
                    "[smartapi] rejecting foreign MCX option quote: "
                    "contract=%s token=%s tradingSymbol=%s",
                    contract.get("symbol"), contract.get("token"),
                    quote.get("tradingSymbol"),
                )
                continue
            rows.append(
                {
                    "strike": contract["strike"],
                    "type": contract["type"],
                    "token": str(contract["token"]),
                    "ltp": _safe_float(quote.get("ltp")),
                    "oi": _safe_float(quote.get("opnInterest")),
                    "volume": _safe_float(quote.get("tradeVolume")),
                    "net_change": _safe_float(quote.get("netChange")),
                    "pct_change": _safe_float(quote.get("percentChange")),
                    "depth": extract_quote_depth(quote),
                }
            )
        rows.sort(key=lambda row: (row["strike"], row["type"]))
        return {
            "underlying": underlying.upper(),
            "spot": future["LTP"],
            "lot_size": future.get("LotSize"),
            "future_change_pct": future.get("PctChange"),
            "atm_strike": min(
                (row["strike"] for row in contracts),
                key=lambda strike: abs(strike - future["LTP"]),
            ),
            "expiry": expiry,
            "rows": rows,
        }

    def get_fno_underlyings(self, force_refresh=False):
        from brokers.smartapi.client import get_fno_underlyings

        return get_fno_underlyings(force_refresh=force_refresh)

    def index_tokens(self):
        from brokers.smartapi.client import get_index_tokens

        return get_index_tokens()
