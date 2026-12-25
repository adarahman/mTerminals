from datetime import datetime
from zoneinfo import ZoneInfo

from application.selection_state import MarketSelectionState, _market_session_status


def test_equity_market_status_distinguishes_preopen_from_closed():
    ist = ZoneInfo("Asia/Kolkata")

    assert _market_session_status(datetime(2026, 12, 22, 8, 59, tzinfo=ist)) == "MARKET_CLOSED"
    assert _market_session_status(datetime(2026, 12, 22, 9, 0, tzinfo=ist)) == "PRE_OPEN"
    assert _market_session_status(datetime(2026, 12, 22, 9, 14, 59, tzinfo=ist)) == "PRE_OPEN"
    assert _market_session_status(datetime(2026, 12, 22, 9, 15, tzinfo=ist)) == "OPEN"


def test_market_selection_state_updates_and_snapshots_runtime_selection():
    state = MarketSelectionState(
        symbol="NIFTY",
        expiry=None,
        data_source="NSE_BSE",
    )

    state.select_symbol("BANKNIFTY", "2026-08-27")
    state.select_data_source("UPSTOX")
    state.select_price_source("FUT")
    state.select_futures_expiry("NEXT")

    assert state.snapshot() == {
        "symbol": "BANKNIFTY",
        "expiry": "2026-08-27",
        "data_source": "UPSTOX",
        "price_source": "FUT",
        "futures_expiry": "NEXT",
    }
