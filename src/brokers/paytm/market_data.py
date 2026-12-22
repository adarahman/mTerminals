"""Broker-neutral market-data adapter for Paytm Money."""
from __future__ import annotations

from market.providers.nse_bse import _public_futures_quote


def _resolve_pref(exchange: str, tradingsymbol: str, token: str) -> str | None:
    from brokers.paytm.client import format_pref, index_pref

    tok = str(token or "").strip()
    if tok.count(":") == 2:
        return tok
    idx = index_pref(tradingsymbol)
    if idx:
        return idx
    if tok.isdigit():
        exch = "BSE" if exchange.upper() in {"BSE", "BFO"} else "NSE"
        scrip_type = "OPTION" if exchange.upper() in {"NFO", "BFO"} else "EQUITY"
        return format_pref(exch, tok, scrip_type)
    return None


class PaytmMarketData:
    """Adapter over brokers.paytm.client implementing MarketDataProvider."""

    def list_expiries(self, underlying, exchange="NFO"):
        from brokers.paytm.client import list_expiries as _pm_list_expiries

        return _pm_list_expiries(underlying, exchange=exchange)

    def get_atm_chain(
        self, underlying, expiry_ddmmmyyyy, strikes_around_atm=10, exchange="NFO"
    ):
        from brokers.paytm.client import get_atm_chain as _pm_get_atm_chain

        return _pm_get_atm_chain(
            underlying, expiry_ddmmmyyyy, strikes_around_atm, exchange=exchange
        )

    def find_option_token(
        self, underlying, expiry_ddmmmyyyy, strike, opt_type, exchange="NFO"
    ):
        from brokers.paytm.client import find_option_token as _pm_find_option_token

        return _pm_find_option_token(
            underlying, expiry_ddmmmyyyy, strike, opt_type, exchange=exchange
        )

    def get_batch_quotes(self, exchange, symbol_token_pairs, mode="FULL"):
        from brokers.paytm.client import get_live_quotes, normalize_quote_row

        if not symbol_token_pairs:
            return {}
        resolved: list[tuple[str, str, str]] = []
        for tradingsymbol, token in symbol_token_pairs:
            pref = _resolve_pref(exchange, tradingsymbol, token)
            if pref:
                resolved.append((tradingsymbol, str(token), pref))
        if not resolved:
            return {}
        raw_rows = get_live_quotes([p for _, _, p in resolved], mode=mode)
        by_id: dict[str, dict] = {}
        for row in raw_rows:
            if row.get("found") is False:
                continue
            sec_id = str(row.get("security_id") or "")
            if sec_id:
                by_id[sec_id] = normalize_quote_row(row)
        out: dict[str, dict] = {}
        for tradingsymbol, _orig_tok, pref in resolved:
            sec_id = pref.split(":")[1]
            if sec_id in by_id:
                out[tradingsymbol] = by_id[sec_id]
        return out

    def get_batch_quotes_by_token(self, exchange, symbol_token_pairs, mode="FULL"):
        by_symbol = self.get_batch_quotes(exchange, symbol_token_pairs, mode=mode)
        return {
            str(token): by_symbol[tradingsymbol]
            for tradingsymbol, token in symbol_token_pairs
            if tradingsymbol in by_symbol
        }

    def get_spot_quote(self, underlying):
        from brokers.paytm.client import get_spot_quote as _pm_get_spot_quote

        return _pm_get_spot_quote(underlying)

    def get_futures_quote(self, underlying, which="NEAR"):
        # Use shared NSE/BSE public futures quote (flagged via FutSource) until
        # Paytm Money futures security-master resolution is explicitly enabled.
        return _public_futures_quote(underlying, which=which)

    def get_fno_underlyings(self, force_refresh=False):
        from brokers.smartapi.instruments import (
            get_fno_underlyings as _public_fno_underlyings,
        )

        return _public_fno_underlyings(refresh=force_refresh)

    def index_tokens(self):
        from brokers.paytm.client import INDEX_PREFS, format_pref

        return {
            symbol: {
                "token": format_pref(info["exchange"], info["security_id"], info["scrip_type"]),
                "exchange": info["exchange"],
            }
            for symbol, info in INDEX_PREFS.items()
        }
