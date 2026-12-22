"""Broker-neutral market-data adapter for Groww Trade API v1."""
from __future__ import annotations

from market.providers.nse_bse import _public_futures_quote


class GrowwMarketData:
    """Adapter over brokers.groww.client implementing MarketDataProvider."""

    def list_expiries(self, underlying, exchange="NFO"):
        from brokers.groww.client import list_expiries as _g_list_expiries

        return _g_list_expiries(underlying, exchange=exchange)

    def get_atm_chain(
        self, underlying, expiry_ddmmmyyyy, strikes_around_atm=10, exchange="NFO"
    ):
        from brokers.groww.client import get_atm_chain as _g_get_atm_chain

        return _g_get_atm_chain(
            underlying, expiry_ddmmmyyyy, strikes_around_atm, exchange=exchange
        )

    def find_option_token(
        self, underlying, expiry_ddmmmyyyy, strike, opt_type, exchange="NFO"
    ):
        from brokers.groww.client import find_option_token as _g_find_option_token

        return _g_find_option_token(
            underlying, expiry_ddmmmyyyy, strike, opt_type, exchange=exchange
        )

    def get_batch_quotes(self, exchange, symbol_token_pairs, mode="FULL"):
        del mode
        from brokers.groww.client import _segment_for_exchange, get_quote

        if not symbol_token_pairs:
            return {}
        segment = _segment_for_exchange(exchange)
        results: dict[str, dict] = {}
        for tradingsymbol, _token in symbol_token_pairs:
            quote = get_quote(tradingsymbol, exchange=exchange, segment=segment)
            if quote:
                results[tradingsymbol] = quote
        return results

    def get_batch_quotes_by_token(self, exchange, symbol_token_pairs, mode="FULL"):
        by_symbol = self.get_batch_quotes(exchange, symbol_token_pairs, mode=mode)
        return {
            str(token): by_symbol[tradingsymbol]
            for tradingsymbol, token in symbol_token_pairs
            if tradingsymbol in by_symbol
        }

    def get_spot_quote(self, underlying):
        from brokers.groww.client import get_spot_quote as _g_get_spot_quote

        return _g_get_spot_quote(underlying)

    def get_futures_quote(self, underlying, which="NEAR"):
        return _public_futures_quote(underlying, which=which)

    def get_fno_underlyings(self, force_refresh=False):
        from brokers.smartapi.instruments import (
            get_fno_underlyings as _public_fno_underlyings,
        )

        return _public_fno_underlyings(refresh=force_refresh)

    def index_tokens(self):
        from brokers.groww.client import _INDEX_SYMBOLS

        return {
            symbol: {"token": info["trading_symbol"], "exchange": info["exchange"]}
            for symbol, info in _INDEX_SYMBOLS.items()
        }
