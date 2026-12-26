"""
oi/microstructure.py
--------------------
Chain-wide order-book microstructure signals aggregated from per-strike
bid/ask quotes, top-of-book / total order quantities, and optional
snapshot-approximated aggressive buy/sell volume deltas emitted by
``market.quotes.tick_aggregator.TickAggregator``.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

__all__ = ["compute_chain_microstructure"]


def _num(value: Any, default: float | None = None) -> float | None:
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if math.isnan(parsed) or math.isinf(parsed):
        return default
    return parsed


def _side_qty(row: Mapping[str, Any], prefix: str, total_key: str, top_key: str) -> float:
    total = _num(row.get(f"{prefix}{total_key}"))
    if total is not None and total > 0:
        return total
    top = _num(row.get(f"{prefix}{top_key}"))
    if top is not None and top > 0:
        return top
    return 0.0


def compute_chain_microstructure(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    baseline_ce_spread_pct: float | None = None,
    baseline_pe_spread_pct: float | None = None,
    near_band_pct: float = 0.03,
    wide_spread_threshold_pct: float = 5.0,
) -> dict[str, Any]:
    """Compute chain-wide CE vs. PE bid/ask imbalance, spreads, and agg flow."""
    empty: dict[str, Any] = {
        "available": False,
        "strikesWithDepth": 0,
        "ceBidQtyTotal": 0,
        "ceAskQtyTotal": 0,
        "peBidQtyTotal": 0,
        "peAskQtyTotal": 0,
        "ceImbalance": None,
        "peImbalance": None,
        "ceAvgSpreadPct": None,
        "peAvgSpreadPct": None,
        "spreadWidening": False,
        "wideSpreadStrikes": 0,
        "ceAggBuyVol": 0,
        "ceAggSellVol": 0,
        "ceAggDelta": 0,
        "peAggBuyVol": 0,
        "peAggSellVol": 0,
        "peAggDelta": 0,
        "hasAggFlow": False,
        "basis": "depth_snapshot",
        "bias": "Unavailable",
        "summary": "No live option bid/ask depth available.",
    }
    spot_val = _num(spot, 0.0) or 0.0
    if not chain_rows:
        return empty

    ce_bid_sum = 0.0
    ce_ask_sum = 0.0
    pe_bid_sum = 0.0
    pe_ask_sum = 0.0
    ce_spreads: list[float] = []
    pe_spreads: list[float] = []
    wide_count = 0
    depth_strikes = 0

    ce_agg_buy = 0
    ce_agg_sell = 0
    pe_agg_buy = 0
    pe_agg_sell = 0
    has_agg = False

    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0:
            continue
        if spot_val > 0 and abs(k - spot_val) > spot_val * near_band_pct:
            continue

        cb = _side_qty(row, "ce", "TotalBidQty", "BidQty")
        ca = _side_qty(row, "ce", "TotalAskQty", "AskQty")
        pb = _side_qty(row, "pe", "TotalBidQty", "BidQty")
        pa = _side_qty(row, "pe", "TotalAskQty", "AskQty")
        if cb > 0 or ca > 0 or pb > 0 or pa > 0:
            depth_strikes += 1
        ce_bid_sum += cb
        ce_ask_sum += ca
        pe_bid_sum += pb
        pe_ask_sum += pa

        ce_bpx, ce_apx = _num(row.get("ceBid")), _num(row.get("ceAsk"))
        if ce_bpx and ce_apx and ce_apx >= ce_bpx > 0:
            mid = (ce_bpx + ce_apx) * 0.5
            sp_pct = ((ce_apx - ce_bpx) / mid) * 100.0
            ce_spreads.append(sp_pct)
            if sp_pct >= wide_spread_threshold_pct:
                wide_count += 1

        pe_bpx, pe_apx = _num(row.get("peBid")), _num(row.get("peAsk"))
        if pe_bpx and pe_apx and pe_apx >= pe_bpx > 0:
            mid = (pe_bpx + pe_apx) * 0.5
            sp_pct = ((pe_apx - pe_bpx) / mid) * 100.0
            pe_spreads.append(sp_pct)
            if sp_pct >= wide_spread_threshold_pct:
                wide_count += 1

        cab = _num(row.get("ceAggBuyVol"))
        cas = _num(row.get("ceAggSellVol"))
        pab = _num(row.get("peAggBuyVol"))
        pas = _num(row.get("peAggSellVol"))
        if any(v is not None for v in (cab, cas, pab, pas)):
            has_agg = True
            ce_agg_buy += int(round(cab or 0.0))
            ce_agg_sell += int(round(cas or 0.0))
            pe_agg_buy += int(round(pab or 0.0))
            pe_agg_sell += int(round(pas or 0.0))

    if depth_strikes == 0 and not ce_spreads and not pe_spreads and not has_agg:
        return empty

    ce_imb = round((ce_bid_sum - ce_ask_sum) / (ce_bid_sum + ce_ask_sum), 3) if (ce_bid_sum + ce_ask_sum) > 0 else None
    pe_imb = round((pe_bid_sum - pe_ask_sum) / (pe_bid_sum + pe_ask_sum), 3) if (pe_bid_sum + pe_ask_sum) > 0 else None
    ce_avg_sp = round(sum(ce_spreads) / len(ce_spreads), 2) if ce_spreads else None
    pe_avg_sp = round(sum(pe_spreads) / len(pe_spreads), 2) if pe_spreads else None

    widening = False
    if baseline_ce_spread_pct and ce_avg_sp is not None and ce_avg_sp >= baseline_ce_spread_pct * 1.5:
        widening = True
    if baseline_pe_spread_pct and pe_avg_sp is not None and pe_avg_sp >= baseline_pe_spread_pct * 1.5:
        widening = True

    if ce_imb is not None and pe_imb is not None:
        diff = ce_imb - pe_imb
        if diff >= 0.15:
            bias = "Call Bid Heavy"
        elif diff <= -0.15:
            bias = "Put Bid Heavy"
        else:
            bias = "Balanced Book"
    elif has_agg:
        bias = "Flow Only"
    else:
        bias = "Partial Depth"

    parts = []
    if ce_imb is not None:
        parts.append(f"CE imb {ce_imb:+.2f}")
    if pe_imb is not None:
        parts.append(f"PE imb {pe_imb:+.2f}")
    if ce_avg_sp is not None or pe_avg_sp is not None:
        parts.append(f"spread CE/PE {ce_avg_sp if ce_avg_sp is not None else '—'}%/{pe_avg_sp if pe_avg_sp is not None else '—'}%")
    if widening:
        parts.append("spread widening detected")
    summary = " · ".join(parts) if parts else "Live microstructure active."

    return {
        "available": True,
        "strikesWithDepth": depth_strikes,
        "ceBidQtyTotal": int(round(ce_bid_sum)),
        "ceAskQtyTotal": int(round(ce_ask_sum)),
        "peBidQtyTotal": int(round(pe_bid_sum)),
        "peAskQtyTotal": int(round(pe_ask_sum)),
        "ceImbalance": ce_imb,
        "peImbalance": pe_imb,
        "ceAvgSpreadPct": ce_avg_sp,
        "peAvgSpreadPct": pe_avg_sp,
        "spreadWidening": widening,
        "wideSpreadStrikes": wide_count,
        "ceAggBuyVol": ce_agg_buy,
        "ceAggSellVol": ce_agg_sell,
        "ceAggDelta": ce_agg_buy - ce_agg_sell,
        "peAggBuyVol": pe_agg_buy,
        "peAggSellVol": pe_agg_sell,
        "peAggDelta": pe_agg_buy - pe_agg_sell,
        "hasAggFlow": has_agg,
        "basis": "snapshot_approx_quote_rule" if has_agg else "depth_snapshot",
        "bias": bias,
        "summary": summary,
    }
