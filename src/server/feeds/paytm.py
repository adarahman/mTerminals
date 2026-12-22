"""Paytm Money instrument resolution and WebSocket feed lifecycle."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from server.feeds.startup import start_resolved_feed


@dataclass
class FeedState:
    """Mutable state for one persistent Paytm Money market-data connection."""

    stream: Any = None
    aggregator: Any = None
    loop: Any = None
    instruments: list[str] | None = None
    current_expiry: str | None = None


def resolve_chain_tokens(
    symbol: str,
    strikes_around_atm: int,
    expiry: str | None,
    *,
    is_bse: Callable[[str], bool],
    parse_expiry: Callable[[str], Any],
    report: Callable[[str], None],
):
    """Build Paytm Money ``EXCH:SECURITY_ID:TYPE`` subscriptions for one chain."""
    from brokers.paytm.client import get_atm_chain, index_pref, list_expiries

    symbol = symbol.upper()
    exchange = "BFO" if is_bse(symbol) else "NFO"
    expiries = list_expiries(symbol, exchange=exchange)
    if not expiries:
        report(f"[paytm] No expiries found for {symbol}, skipping feed")
        return None

    resolved_expiry = expiries[0]
    if expiry:
        wanted = parse_expiry(expiry)
        match = next(
            (candidate for candidate in expiries if parse_expiry(candidate) == wanted),
            None,
        )
        if match is None:
            report(
                f"[paytm] Requested expiry '{expiry}' not available for "
                f"{symbol} (have: {expiries}) — falling back to nearest"
            )
        else:
            resolved_expiry = match

    chain = get_atm_chain(
        symbol,
        resolved_expiry,
        strikes_around_atm,
        exchange=exchange,
    )
    if not chain:
        report(f"[paytm] Could not build ATM chain for {symbol}, skipping feed")
        return None

    instrument_meta = {
        row["token"]: {
            "strike": row["strike"],
            "option_type": row["type"],
        }
        for row in chain["rows"]
        if row.get("token")
    }
    spot_pref = index_pref(symbol)
    if spot_pref:
        instrument_meta[spot_pref] = {"strike": None, "option_type": "INDEX"}
    else:
        report(f"[paytm] No INDEX_PREFS entry for {symbol}; spot remains REST-polled")
    return instrument_meta, resolved_expiry, spot_pref


def start_new_feed(
    state: FeedState,
    loop: Any,
    target_symbol: str,
    strikes_around_atm: int,
    expiry: str | None,
    resolve: Callable[[str, int, str | None], Any],
    aggregator_factory: Callable[..., Any],
    sync_callback: Callable[..., Any],
    tick_event: Any,
    stream_factory: Callable[..., Any],
    spawn_thread: Callable[..., Any],
    wait_for_connection: Callable[[float], None],
    report: Callable[[str], None],
) -> bool:
    """Create one Paytm Money socket and subscribe it to the resolved chain."""
    return start_resolved_feed(
        state, loop, target_symbol, strikes_around_atm, expiry,
        resolve, aggregator_factory, sync_callback, tick_event, stream_factory,
        spawn_thread, wait_for_connection, report,
        build_subscriptions=list,
        stream_kwargs={"mode": "FULL"},
        format_started=lambda count, symbol, index, resolved_expiry: (
            f"[paytm] Streaming {count - (1 if index else 0)} {symbol} option legs"
            f"{' + spot' if index else ''} (expiry {resolved_expiry})"
        ),
    )


def switch_existing_feed(
    state: FeedState,
    target_symbol: str,
    strikes_around_atm: int,
    expiry: str | None,
    resolve: Callable[[str, int, str | None], Any],
    report: Callable[[str], None],
) -> bool:
    """Replace subscriptions while preserving the existing Paytm Money socket."""
    resolved = resolve(target_symbol, strikes_around_atm, expiry)
    if resolved is None:
        return False
    instrument_meta, resolved_expiry, index_key = resolved
    new_instruments = list(instrument_meta)

    if state.instruments:
        try:
            state.stream.unsubscribe(state.instruments)
        except Exception as exc:  # noqa: BLE001 - network errors must not block switching
            report(f"[paytm] Unsubscribe failed (continuing anyway): {exc}")
    state.aggregator.update_token_meta(instrument_meta)
    state.stream.subscribe(new_instruments)
    state.instruments = new_instruments
    state.current_expiry = resolved_expiry

    option_count = len(new_instruments) - (1 if index_key else 0)
    report(
        f"[paytm] Switched stream to {option_count} {target_symbol} option legs"
        f"{' + spot' if index_key else ''} (expiry {resolved_expiry})"
    )
    return True


def stop_feed(state: FeedState, *, report: Callable[[str], None]) -> bool:
    """Best-effort unsubscribe and close of the current Paytm Money stream."""
    if state.stream is None:
        return False
    try:
        if state.instruments:
            state.stream.unsubscribe(state.instruments)
        if hasattr(state.stream, "stop"):
            state.stream.stop()
    except Exception as exc:  # noqa: BLE001 - cleanup must not block switching
        report(f"[paytm] Shutdown failed: {exc}")
    finally:
        state.instruments = None
    return True
