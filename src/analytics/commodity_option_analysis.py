"""Compatibility import for the shared option-chain evidence analyzer."""

from __future__ import annotations

from analytics.option_chain_analysis import analyze_option_chain


def analyze_commodity_option_chain(
    chain: dict, *, previous_rows=None, elapsed_seconds=None, price_closes=None,
    short_horizon_snapshots=None, short_horizon_now=None,
    fut_oi_chg_pct=None, has_fut_oi=False,
) -> dict:
    """Backward-compatible wrapper; instrument type only selects the chain."""
    return analyze_option_chain(
        chain,
        previous_rows=previous_rows,
        elapsed_seconds=elapsed_seconds,
        price_closes=price_closes,
        short_horizon_snapshots=short_horizon_snapshots,
        short_horizon_now=short_horizon_now,
        fut_oi_chg_pct=fut_oi_chg_pct,
        has_fut_oi=has_fut_oi,
        required_evidence={"pcr", "futures"},
        evidence_labels={"futures": "Futures day direction"},
    )
