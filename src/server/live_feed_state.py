"""Provider-neutral mutation of dashboard snapshots from live tick deltas."""

from __future__ import annotations

import math


def _finite_number(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _normalize_changed_rows(changed_rows, lot_size):
    factor = _finite_number(lot_size)
    scale_volume = factor is not None and factor > 1
    normalized = []
    for changed in changed_rows:
        if not isinstance(changed, dict):
            continue
        item = dict(changed)
        if scale_volume:
            for key in ("ceVol", "peVol", "ceVolChg", "peVolChg"):
                val = _finite_number(item.get(key))
                if val is not None:
                    item[key] = int(round(val / factor))
        normalized.append(item)
    return normalized


def _merge_rows(chain_rows, changed_rows, *, derive_from_snapshot=False):
    if not chain_rows:
        return
    by_strike = {
        row.get("strike"): row for row in chain_rows if isinstance(row, dict)
    }
    for changed in changed_rows:
        target = by_strike.get(changed.get("strike"))
        if target is None:
            continue
        target.update(
            {key: value for key, value in changed.items() if key != "strike"}
        )
        if not derive_from_snapshot:
            continue
        for prefix in ("ce", "pe"):
            if not any(
                field in changed
                for field in (f"{prefix}LTP", f"{prefix}OI", f"{prefix}ChgOI")
            ):
                continue
            ltp = _finite_number(target.get(f"{prefix}LTP"))
            if ltp is None:
                continue
            chg_oi = _finite_number(target.get(f"{prefix}ChgOI"))
            if chg_oi is not None:
                flow = round(chg_oi * ltp, 2)
                target[f"{prefix}CapitalFlow"] = flow
                changed[f"{prefix}CapitalFlow"] = flow
            oi = _finite_number(target.get(f"{prefix}OI"))
            if oi is not None:
                locked = round(oi * ltp, 2)
                target[f"{prefix}PremiumLocked"] = locked
                changed[f"{prefix}PremiumLocked"] = locked


def _recompute_capital_rollups(chain_rows) -> dict | None:
    if not chain_rows:
        return None
    ce_flows = []
    pe_flows = []
    ce_locked = []
    pe_locked = []
    for row in chain_rows:
        if not isinstance(row, dict):
            continue
        ce_flow = _finite_number(row.get("ceCapitalFlow"))
        if ce_flow is not None:
            ce_flows.append(ce_flow)
        pe_flow = _finite_number(row.get("peCapitalFlow"))
        if pe_flow is not None:
            pe_flows.append(pe_flow)
        ce_lock = _finite_number(row.get("cePremiumLocked"))
        if ce_lock is not None:
            ce_locked.append(ce_lock)
        pe_lock = _finite_number(row.get("pePremiumLocked"))
        if pe_lock is not None:
            pe_locked.append(pe_lock)
    if not (ce_flows or pe_flows or ce_locked or pe_locked):
        return None
    total_ce_flow = round(sum(ce_flows), 2)
    total_pe_flow = round(sum(pe_flows), 2)
    total_ce_lock = round(sum(ce_locked), 2)
    total_pe_lock = round(sum(pe_locked), 2)
    return {
        "totalCeCapitalFlow": total_ce_flow,
        "totalPeCapitalFlow": total_pe_flow,
        "netCapitalFlow": round(total_pe_flow - total_ce_flow, 2),
        "netPremiumLocked": round(total_pe_lock - total_ce_lock, 2),
        "totalPremiumLockedCapital": round(total_ce_lock + total_pe_lock, 2),
    }


def merge_live_feed_update(
    message, current_snapshot, last_sent_snapshot, matches_expiry, price_source=None
):
    """Merge a normalized tick into snapshots and return its safe wire form."""
    applied = False
    payload = message.get("payload") if isinstance(message, dict) else None
    chain_delta = (payload or {}).get("chain") if isinstance(payload, dict) else None
    if isinstance(chain_delta, dict) and chain_delta.get("_keyed"):
        changed_rows = chain_delta.get("changed") or []
        current_expiry = (current_snapshot or {}).get("expiry")
        if changed_rows and matches_expiry(current_expiry):
            applied = True
            lot_size = (
                (current_snapshot or {}).get("lotSize")
                or (last_sent_snapshot or {}).get("lotSize")
            )
            normalized_rows = _normalize_changed_rows(changed_rows, lot_size)
            rollups = None
            derived = False
            for snapshot in (current_snapshot, last_sent_snapshot):
                if isinstance(snapshot, dict) and snapshot.get("chain"):
                    _merge_rows(
                        snapshot.get("chain"),
                        normalized_rows,
                        derive_from_snapshot=not derived,
                    )
                    derived = True
                    if rollups is None:
                        rollups = _recompute_capital_rollups(snapshot.get("chain"))
                    if rollups:
                        snapshot.update(rollups)
            payload = {
                **payload,
                **(rollups or {}),
                "chain": {**chain_delta, "changed": normalized_rows},
            }
            message = {**message, "payload": payload}
        elif changed_rows:
            payload = {key: value for key, value in payload.items() if key != "chain"}
            message = {**message, "payload": payload}

    if isinstance(payload, dict) and "spot" in payload:
        if price_source is not None and str(price_source).strip().upper() == "FUT":
            payload = {
                key: value
                for key, value in payload.items()
                if key not in ("spot", "spotChange", "spotChgPct")
            }
            message = {**message, "payload": payload}
        else:
            applied = True
            for snapshot in (current_snapshot, last_sent_snapshot):
                if not isinstance(snapshot, dict):
                    continue
                snapshot["spot"] = payload["spot"]
                for key in ("spotChange", "spotChgPct"):
                    if key in payload:
                        snapshot[key] = payload[key]
                if "futLtp" in payload and "futVwap" in payload:
                    snapshot["spotVwap"] = payload["futVwap"] - (
                        payload["futLtp"] - payload["spot"]
                    )
                    if "futVolume" in payload:
                        snapshot["spotVolume"] = payload["futVolume"]
    return message, applied
