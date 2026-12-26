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

__all__ = [
    "compute_chain_microstructure",
    "detect_cob_clusters",
    "detect_liquidity_pull",
]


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


def detect_cob_clusters(
    changed_rows: Sequence[Mapping[str, Any]],
    *,
    min_leg_vol: int = 25,
    match_tolerance: float = 0.25,
    ratio_tolerance: float = 0.20,
    max_clusters: int = 5,
) -> list[dict[str, Any]]:
    """Heuristically identify simultaneous multi-leg (COB-like) prints in one flush.

    Retail broker feeds do not expose NSE complex-order-book trade tags, so this
    pairs legs with positive ``ceVolChg``/``peVolChg`` arriving in the same flush
    window whose sizes match (or form a ~2:1 ratio). Results are strictly marked
    ``basis="flush_co_movement_approx"``.
    """
    legs: list[dict[str, Any]] = []
    for row in changed_rows:
        strike = _num(row.get("strike"))
        if strike is None or strike <= 0:
            continue
        for side, key in (("CE", "ceVolChg"), ("PE", "peVolChg")):
            dv = _num(row.get(key), 0.0) or 0.0
            if dv >= min_leg_vol:
                legs.append({"strike": int(round(strike)), "side": side, "vol": int(round(dv))})

    if len(legs) < 2:
        return []

    legs.sort(key=lambda item: (item["vol"], item["strike"]), reverse=True)
    used: set[int] = set()
    clusters: list[dict[str, Any]] = []

    def _is_close(a: int, b: int, tol: float) -> bool:
        hi = max(a, b)
        return hi > 0 and abs(a - b) / hi <= tol

    # 1) Same-strike straddles first (highest specificity).
    for i, a in enumerate(legs):
        if i in used:
            continue
        for j in range(i + 1, len(legs)):
            if j in used:
                continue
            b = legs[j]
            if a["strike"] == b["strike"] and a["side"] != b["side"] and _is_close(a["vol"], b["vol"], match_tolerance):
                used.add(i)
                used.add(j)
                clusters.append(
                    {
                        "pattern": "Straddle (approx)",
                        "legs": [a, b],
                        "matchedVol": min(a["vol"], b["vol"]),
                        "basis": "flush_co_movement_approx",
                    }
                )
                break

    # 2) Remaining pairs: strangles, vertical spreads, or ~2:1 ratio spreads.
    for i, a in enumerate(legs):
        if i in used:
            continue
        for j in range(i + 1, len(legs)):
            if j in used:
                continue
            b = legs[j]
            hi, lo = max(a["vol"], b["vol"]), min(a["vol"], b["vol"])
            if _is_close(a["vol"], b["vol"], match_tolerance):
                pattern = "Strangle (approx)" if a["side"] != b["side"] else f"{a['side']} Vertical (approx)"
            elif lo > 0 and abs((hi / lo) - 2.0) <= ratio_tolerance and a["side"] == b["side"]:
                pattern = f"{a['side']} Ratio 2:1 (approx)"
            else:
                continue
            used.add(i)
            used.add(j)
            clusters.append(
                {
                    "pattern": pattern,
                    "legs": [a, b],
                    "matchedVol": lo,
                    "basis": "flush_co_movement_approx",
                }
            )
            break

        if len(clusters) >= max_clusters:
            break

    return clusters[:max_clusters]


def detect_liquidity_pull(
    prev_snapshot: Mapping[str, float] | None,
    curr_snapshot: Mapping[str, float] | None,
    *,
    pull_drop_pct: float = 40.0,
    thicken_rise_pct: float = 40.0,
    min_qty: float = 50.0,
) -> dict[str, Any]:
    """Detect one-sided liquidity pulling across consecutive depth snapshots.

    Flags bullish skew pulls (Call ask qty disappearing while Put bid qty
    thickens) and bearish skew pulls (Put ask qty disappearing while Call bid
    qty thickens). Operates on snapshot totals — not true TBT order cancels.
    """
    none_result: dict[str, Any] = {
        "active": False,
        "direction": "NONE",
        "ceAskChgPct": None,
        "peBidChgPct": None,
        "ceBidChgPct": None,
        "peAskChgPct": None,
        "basis": "depth_snapshot_pull_approx",
        "summary": "No one-sided liquidity pull detected.",
    }
    if not prev_snapshot or not curr_snapshot:
        return none_result

    def _pct(old_v: float, new_v: float) -> float | None:
        if old_v < min_qty:
            return None
        return round(((new_v - old_v) / old_v) * 100.0, 1)

    ce_ask_chg = _pct(prev_snapshot.get("ceAsk", 0.0), curr_snapshot.get("ceAsk", 0.0))
    pe_bid_chg = _pct(prev_snapshot.get("peBid", 0.0), curr_snapshot.get("peBid", 0.0))
    ce_bid_chg = _pct(prev_snapshot.get("ceBid", 0.0), curr_snapshot.get("ceBid", 0.0))
    pe_ask_chg = _pct(prev_snapshot.get("peAsk", 0.0), curr_snapshot.get("peAsk", 0.0))

    bullish_pull = (
        ce_ask_chg is not None and pe_bid_chg is not None
        and ce_ask_chg <= -pull_drop_pct and pe_bid_chg >= thicken_rise_pct
    )
    bearish_pull = (
        pe_ask_chg is not None and ce_bid_chg is not None
        and pe_ask_chg <= -pull_drop_pct and ce_bid_chg >= thicken_rise_pct
    )

    if bullish_pull and not bearish_pull:
        return {
            "active": True,
            "direction": "BULLISH",
            "ceAskChgPct": ce_ask_chg,
            "peBidChgPct": pe_bid_chg,
            "ceBidChgPct": ce_bid_chg,
            "peAskChgPct": pe_ask_chg,
            "basis": "depth_snapshot_pull_approx",
            "summary": f"Call asks pulled ({ce_ask_chg:+.0f}%) while Put bids thickened ({pe_bid_chg:+.0f}%).",
        }
    if bearish_pull and not bullish_pull:
        return {
            "active": True,
            "direction": "BEARISH",
            "ceAskChgPct": ce_ask_chg,
            "peBidChgPct": pe_bid_chg,
            "ceBidChgPct": ce_bid_chg,
            "peAskChgPct": pe_ask_chg,
            "basis": "depth_snapshot_pull_approx",
            "summary": f"Put asks pulled ({pe_ask_chg:+.0f}%) while Call bids thickened ({ce_bid_chg:+.0f}%).",
        }
    return {
        **none_result,
        "ceAskChgPct": ce_ask_chg,
        "peBidChgPct": pe_bid_chg,
        "ceBidChgPct": ce_bid_chg,
        "peAskChgPct": pe_ask_chg,
    }
