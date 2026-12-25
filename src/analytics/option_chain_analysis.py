"""Shared evidence analysis for normalized equity and commodity chains."""

from __future__ import annotations

import math
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pandas as pd

from analytics.market_regime import classify_market_regime
from analytics.oscillating_range import analyze_oscillating_range
from decision.basic_scores import (
    atm_proximity_weight,
    classify_oi_flow_direction,
    effective_pcr_from_legs,
    score_engine_bias,
    score_pcr,
)
from decision.confidence import compute_confidence, derive_bias
from decision.evidence import (
    DECISION_EVIDENCE_LABELS,
    DECISION_EVIDENCE_WEIGHTS,
    aggregate_evidence,
)
from decision.short_horizon import detect_short_horizon
from decision.signal_builder import score_capital_flow, score_futures, score_max_pain, score_oi_velocity
from oi.chain_metrics import compute_max_pain_details_from_oi, compute_max_pain_from_oi
from oi.oi_analysis import classify_buildup, combined_view, signal_strength

_HISTORY_WINDOW_SECONDS = 300
_SHORT_HORIZON_WINDOW_SECONDS = 180
# Minimum 5-minute movement required before classifying an option leg's delta
# as directional buildup/flow; prevents bid-ask bounce from swinging engine_bias
# and capital_flow between extremes on near-flat intervals.
_FIVE_MIN_MIN_PRICE_PCT = 0.5
_FIVE_MIN_MIN_OI_PCT = 0.3


def _number(value, *, allow_negative=False):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or (not allow_negative and number < 0):
        return None
    return number


def _expiry_dte(expiry):
    for pattern in ("%d%b%Y", "%d-%b-%Y", "%d-%B-%Y", "%Y-%m-%d"):
        try:
            date = datetime.strptime(str(expiry or "").strip().upper(), pattern).date()
            return max(0, (date - datetime.now(ZoneInfo("Asia/Kolkata")).date()).days)
        except ValueError:
            pass
    return 3


def normalize_option_chain_rows(rows) -> list[dict]:
    """Normalize leg-per-row (CE/PE) and nested (call/put) option rows into one schema."""
    normalized = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        side = str(row.get("type") or "").upper()
        if side in {"CE", "PE"}:
            normalized.append(row)
            continue
        strike = row.get("strike")
        for leg_key, opt_type in (("call", "CE"), ("put", "PE")):
            leg = row.get(leg_key)
            if isinstance(leg, dict):
                normalized.append({
                    **leg,
                    "strike": strike,
                    "type": opt_type,
                })
    return normalized


def _max_pain_details(rows):
    strikes = sorted({_number(row.get("strike")) for row in rows} - {None})
    if len(strikes) < 2:
        return None
    calls, puts, ce_ltp, pe_ltp = {}, {}, {}, {}
    for row in rows:
        strike, oi = _number(row.get("strike")), _number(row.get("oi"))
        if strike is None or oi is None:
            continue
        side = row.get("type")
        ltp = _number(row.get("ltp"))
        if side == "CE":
            calls[strike] = calls.get(strike, 0) + oi
            if ltp is not None:
                ce_ltp[strike] = ltp
        elif side == "PE":
            puts[strike] = puts.get(strike, 0) + oi
            if ltp is not None:
                pe_ltp[strike] = ltp
    if not any(calls.values()) or not any(puts.values()):
        return None
    return compute_max_pain_details_from_oi(
        strikes, calls, puts, ce_ltp=ce_ltp or None, pe_ltp=pe_ltp or None
    )


def _max_pain(rows):
    details = _max_pain_details(rows)
    return details["strike"] if details else None


def _history_scores(chain, previous_rows, elapsed_seconds):
    if not previous_rows or elapsed_seconds is None or elapsed_seconds < _HISTORY_WINDOW_SECONDS:
        return 0.0, False, 0.0, False
    window_scale = _HISTORY_WINDOW_SECONDS / float(elapsed_seconds)
    previous = {
        (row.get("type"), _number(row.get("strike"))): row
        for row in previous_rows if _number(row.get("strike")) is not None
    }
    metrics, flow, locked = {}, 0.0, 0.0
    oi_matched = oi_count = flow_matched = 0
    for row in chain.get("rows") or []:
        side, strike = row.get("type"), _number(row.get("strike"))
        oi, ltp = _number(row.get("oi")), _number(row.get("ltp"))
        old = previous.get((side, strike))
        old_oi = _number(old.get("oi")) if old else None
        if side not in {"CE", "PE"} or strike is None or oi is None:
            continue
        oi_count += 1
        if old_oi is None:
            continue
        oi_matched += 1
        item = metrics.setdefault(strike, {"window": 5, "strike": strike,
            "ceNow": 0.0, "ceDOI": 0.0, "ceLTPChangePct": None,
            "peNow": 0.0, "peDOI": 0.0, "peLTPChangePct": None})
        prefix = "ce" if side == "CE" else "pe"
        doi = (oi - old_oi) * window_scale
        old_ltp = _number(old.get("ltp"))
        ltp_chg_pct = (
            round((ltp - old_ltp) / old_ltp * 100.0 * window_scale, 3)
            if ltp is not None and ltp > 0 and old_ltp is not None and old_ltp > 0
            else None
        )
        item[prefix+"Now"], item[prefix+"DOI"] = oi, doi
        item[prefix+"LTPChangePct"] = ltp_chg_pct
        # OI velocity needs only current and prior OI. Keep its availability
        # independent from option LTP, which can be absent for illiquid legs.
        if ltp is not None and doi != 0:
            flow_matched += 1
            locked += oi * ltp
            oi_chg_pct = (abs(doi) / old_oi * 100.0) if old_oi > 0 else 0.0
            if (
                ltp_chg_pct is not None
                and abs(ltp_chg_pct) >= _FIVE_MIN_MIN_PRICE_PCT
                and oi_chg_pct >= _FIVE_MIN_MIN_OI_PCT
            ):
                _, dir_mul, _, _ = classify_oi_flow_direction(side, doi, ltp_chg_pct)
                flow += dir_mul * abs(doi) * ltp
        elif ltp is not None:
            flow_matched += 1
            locked += oi * ltp
    # Commodity feeds often omit OI for some visible strikes. Requiring half
    # of every current row to have a matched baseline can hide valid 5-minute
    # velocity even when multiple CE/PE contracts have comparable snapshots.
    # Availability is based on actual matched OI pairs; LTP coverage remains
    # an independent gate for capital flow.
    velocity_available = oi_matched > 0
    flow_available = flow_matched > 0
    if not velocity_available:
        return 0.0, False, 0.0, False
    strikes = sorted(metrics)
    step = min((b-a for a, b in zip(strikes, strikes[1:]) if b > a), default=0)
    context = SimpleNamespace(verdicts={}, active_signals=[], oi_annotations={})
    velocity = score_oi_velocity(pd.DataFrame(metrics.values()),
        _number(chain.get("spot")) or _number(chain.get("atm_strike")) or 0,
        step, context, window=5,
        # MCX 5-minute OI deltas are much smaller than the equity default;
        # score only strikes with a measurable move so unchanged contracts do
        # not dilute the signal back to zero.
        mild_threshold=0.003, active_strikes_only=True)
    return (velocity, True,
            score_capital_flow(
                flow, locked, noise_ratio=0.002, full_score_ratio=0.02
            ) if flow_available and locked > 0 else 0.0,
            flow_available and locked > 0)


def _short_horizon_oi_score(chain, snapshots, now_monotonic):
    """Measure matched near-ATM OI changes over a 2–3 minute interval."""
    if not snapshots:
        return 0.0, False, None, 0
    candidates = [(ts, rows) for ts, rows in snapshots
                  if 120 <= now_monotonic - ts <= 240]
    if not candidates:
        return 0.0, False, None, 0
    baseline_ts, baseline_rows = min(
        candidates, key=lambda item: abs(now_monotonic - item[0] - _SHORT_HORIZON_WINDOW_SECONDS)
    )
    age = round(now_monotonic - baseline_ts)
    spot = _number(chain.get("spot"))
    if spot is None or spot <= 0:
        return 0.0, False, age, 0

    baseline = {}
    for row in normalize_option_chain_rows(baseline_rows):
        side = str(row.get("type") or "").upper()
        strike, oi = _number(row.get("strike")), _number(row.get("oi"))
        if side in {"CE", "PE"} and strike is not None and oi is not None:
            baseline[(side, strike)] = oi

    rows = chain.get("rows") or []
    strikes = sorted({_number(r.get("strike")) for r in rows} - {None})
    spacing = min((b-a for a, b in zip(strikes, strikes[1:]) if b > a), default=0.0)
    band = max(spacing * 3, spot * 0.01)
    changes = {"CE": [], "PE": []}
    for row in rows:
        side = str(row.get("type") or "").upper()
        strike, oi = _number(row.get("strike")), _number(row.get("oi"))
        old = baseline.get((side, strike))
        if (side not in changes or strike is None or oi is None or old is None
                or old <= 0 or abs(strike - spot) > band):
            continue
        changes[side].append((oi - old) / old)

    matched = sum(map(len, changes.values()))
    if matched < 4 or not changes["CE"] or not changes["PE"]:
        return 0.0, False, age, matched
    # Put build relative to call build is bullish support; call build
    # relative to put build is bearish resistance (writer positioning).
    imbalance = (sum(changes["PE"]) / len(changes["PE"])) - (sum(changes["CE"]) / len(changes["CE"]))
    return max(-1.0, min(1.0, imbalance / 0.01)), True, age, matched


def _atm_engine_bias_score(chain, previous_rows, spot):
    """Compute proximity-weighted ATM +/- 2 combined_view score when prior OI+LTP exist."""
    if not previous_rows:
        return 0.0, False
    rows = chain.get("rows") or []
    if not rows:
        return 0.0, False
    prev_map = {
        (str(row.get("type") or "").upper(), _number(row.get("strike"))): row
        for row in previous_rows
        if _number(row.get("strike")) is not None
    }
    by_strike = {}
    for row in rows:
        side = str(row.get("type") or "").upper()
        strike = _number(row.get("strike"))
        if side not in {"CE", "PE"} or strike is None:
            continue
        by_strike.setdefault(strike, {})[side] = row
    if not by_strike:
        return 0.0, False
    ordered = sorted(by_strike)
    ref_spot = spot if (spot is not None and spot > 0) else _number(chain.get("atm_strike"))
    if ref_spot is None or ref_spot <= 0:
        ref_spot = ordered[len(ordered) // 2]
    step = min((b - a for a, b in zip(ordered, ordered[1:]) if b > a), default=0.0)
    band = step * 2 if step > 0 else 0.0
    candidate_strikes = (
        [s for s in ordered if abs(s - ref_spot) <= band]
        if band > 0 else [min(ordered, key=lambda s: abs(s - ref_spot))]
    )

    def _side_signal(row, side, strike):
        prev = prev_map.get((side, strike))
        oi = _number(row.get("oi"))
        ltp = _number(row.get("ltp"))
        old_oi = _number(prev.get("oi")) if prev else None
        old_ltp = _number(prev.get("ltp")) if prev else None
        if oi is None or ltp is None or old_oi is None or old_ltp is None:
            return None
        oi_chg = oi - old_oi
        price_chg = ltp - old_ltp
        oi_pct = (oi_chg / old_oi * 100.0) if old_oi > 0 else 0.0
        price_pct = (abs(price_chg) / old_ltp * 100.0) if old_ltp > 0 else 0.0
        if price_pct < _FIVE_MIN_MIN_PRICE_PCT or abs(oi_pct) < _FIVE_MIN_MIN_OI_PCT:
            return "Neutral", 0
        vol = _number(row.get("volume")) or 0.0
        sig = classify_buildup(price_chg, oi_chg)
        strength = signal_strength(price_chg, oi_pct, vol, True)
        return sig, strength

    weighted_sum = 0.0
    weight_total = 0.0
    for strike in candidate_strikes:
        pair = by_strike.get(strike, {})
        ce_row, pe_row = pair.get("CE"), pair.get("PE")
        if not ce_row or not pe_row:
            continue
        ce_res = _side_signal(ce_row, "CE", strike)
        pe_res = _side_signal(pe_row, "PE", strike)
        if ce_res is None or pe_res is None:
            continue
        bias_label = combined_view(ce_res[0], pe_res[0], ce_res[1], pe_res[1])
        weight = atm_proximity_weight(strike, ref_spot, step)
        weighted_sum += weight * score_engine_bias(bias_label)
        weight_total += weight
    if weight_total <= 0:
        return 0.0, False
    return round(max(-1.0, min(1.0, weighted_sum / weight_total)), 4), True


def analyze_option_chain(chain: dict, *, previous_rows=None, elapsed_seconds=None,
                         price_closes=None, required_evidence=None, evidence_labels=None,
                         short_horizon_snapshots=None, short_horizon_now=None,
                         fut_oi_chg_pct=None, has_fut_oi=False):
    """Analyze normalized CE/PE rows plus any available tick or polling context."""
    rows = normalize_option_chain_rows(chain.get("rows") or [])
    normalized_chain = chain if rows is chain.get("rows") else {**chain, "rows": rows}
    prev_norm = normalize_option_chain_rows(previous_rows) if previous_rows else previous_rows
    calls = [r for r in rows if r.get("type") == "CE"]
    puts = [r for r in rows if r.get("type") == "PE"]

    def total(group, key):
        vals = [_number(r.get(key)) for r in group]
        vals = [v for v in vals if v is not None]
        return round(sum(vals), 2) if vals else None

    def wall(group):
        vals = [(_number(r.get("oi")), r.get("strike")) for r in group]
        vals = [(v, k) for v, k in vals if v is not None and v > 0]
        return max(vals, key=lambda x: x[0])[1] if vals else None

    call_oi, put_oi = total(calls, "oi"), total(puts, "oi")
    call_vol, put_vol = total(calls, "volume"), total(puts, "volume")
    raw_pcr = put_oi / call_oi if call_oi and put_oi is not None else None
    pcr = round(raw_pcr, 2) if raw_pcr is not None else None
    eff_pcr = raw_pcr
    if raw_pcr is not None and call_oi and put_oi is not None:
        prev_lookup = {
            (str(r.get("type") or "").upper(), _number(r.get("strike"))): r
            for r in (prev_norm or [])
            if _number(r.get("strike")) is not None
        }
        ce_buy = pe_buy = ce_write = pe_write = 0.0
        for row in rows:
            side = str(row.get("type") or "").upper()
            oi = _number(row.get("oi"))
            if side not in {"CE", "PE"} or oi is None or oi <= 0:
                continue
            oi_chg = _number(row.get("oi_change"), allow_negative=True)
            px_chg = _number(row.get("net_change"), allow_negative=True)
            if (oi_chg is None or px_chg is None) and prev_lookup:
                prev_row = prev_lookup.get((side, _number(row.get("strike"))))
                if prev_row is not None:
                    old_oi = _number(prev_row.get("oi"))
                    ltp_now = _number(row.get("ltp"))
                    old_ltp = _number(prev_row.get("ltp"))
                    if old_oi is not None:
                        oi_chg = oi - old_oi
                    if ltp_now is not None and old_ltp is not None:
                        px_chg = ltp_now - old_ltp
            if oi_chg is None or px_chg is None or oi_chg <= 0:
                continue
            sig = classify_buildup(px_chg, oi_chg)
            leg_buy = min(oi, oi_chg)
            if "Buying" in sig:
                if side == "CE":
                    ce_buy += leg_buy
                else:
                    pe_buy += leg_buy
            elif "Writing" in sig:
                if side == "CE":
                    ce_write += leg_buy
                else:
                    pe_write += leg_buy
        eff_pcr, _ = effective_pcr_from_legs(
            raw_pcr, call_oi, put_oi, ce_buy, pe_buy, ce_write=ce_write, pe_write=pe_write,
        )
    fut_change = _number(chain.get("future_change_pct"), allow_negative=True)
    pcr_score = score_pcr(eff_pcr) if eff_pcr is not None else 0.0
    if fut_change is None:
        fut_score = 0.0
    else:
        regime_name = "Indeterminate"
        if has_fut_oi and fut_oi_chg_pct is not None:
            regime_info = classify_market_regime(
                price_chg_pct=fut_change,
                fut_oi_chg_pct=float(fut_oi_chg_pct),
                has_oi_data=True,
            )
            regime_name = regime_info.get("regime", "Indeterminate")
        if regime_name != "Indeterminate":
            fut_score = score_futures(regime_name, _number(chain.get("spot_basis"), allow_negative=True) or 0.0)
        else:
            abs_chg = abs(fut_change)
            mag = 0.80 if abs_chg >= 0.75 else 0.60 if abs_chg >= 0.15 else 0.40 if abs_chg > 0 else 0.0
            fut_score = mag if fut_change > 0 else (-mag if fut_change < 0 else 0.0)
    pain_details = _max_pain_details(rows)
    pain = pain_details["strike"] if pain_details else None
    spot, dte = _number(chain.get("spot")), _expiry_dte(chain.get("expiry"))
    pain_score = 0.0
    if pain is not None and spot is not None and spot > 0:
        pain_score = score_max_pain(spot, pain, abs(spot-pain), dte, 0.0,
                                    SimpleNamespace(verdicts={}, active_signals=[]))
    vel, vel_ok, flow, flow_ok = _history_scores(normalized_chain, prev_norm, elapsed_seconds)
    bias_score, bias_ok = _atm_engine_bias_score(normalized_chain, prev_norm, spot)
    max_pain_active = dte <= 2
    weights = {
        key: (0.0 if (key == "max_pain" and not max_pain_active) else weight)
        for key, weight in DECISION_EVIDENCE_WEIGHTS.items()
    }
    base_weights = {
        key: (0.0 if (key == "max_pain" and not max_pain_active) else weight)
        for key, weight in DECISION_EVIDENCE_WEIGHTS.items()
    }
    scores = {
        "oi_velocity": vel, "futures": fut_score, "pcr": pcr_score,
        "capital_flow": flow, "engine_bias": bias_score, "max_pain": pain_score,
    }
    available = {
        "oi_velocity": vel_ok,
        "futures": fut_change is not None,
        "pcr": raw_pcr is not None,
        "capital_flow": flow_ok,
        "engine_bias": bias_ok,
        "max_pain": pain is not None and spot is not None and spot > 0,
    }
    evidence = aggregate_evidence(
        weights=weights,
        scores=scores,
        availability=available,
        labels={**DECISION_EVIDENCE_LABELS, **(evidence_labels or {})},
        base_weights=base_weights,
        normalize=True,
        conflict_weight_threshold=0.20,
    )
    pos, neg = evidence["positiveContributors"], evidence["negativeContributors"]
    # Keep conflict policy centralized with weighted evidence aggregation.
    # A raw contributor-count check here would bypass its weight threshold.
    conflict = evidence["conflict"]
    bias, strength = derive_bias(evidence["composite"], conflict)
    required_missing = any(k in (required_evidence or {"pcr", "futures"})
                          for k in evidence["missingInputs"])
    confidence = compute_confidence(evidence["composite"], conflict, "", pos, neg, dte,
        pcr_score, vel, evidence_coverage=evidence["evidenceCoverage"]/100,
        critical_inputs_missing=required_missing)
    weighted = [{**c, "direction": "UNAVAILABLE" if not c["available"] else
        "BULLISH" if c["score"] > .15 else "BEARISH" if c["score"] < -.15 else "NEUTRAL"}
        for c in evidence["contributors"]]
    short = None
    short_oi, short_oi_ok, short_oi_age, short_oi_legs = (
        _short_horizon_oi_score(normalized_chain, short_horizon_snapshots, short_horizon_now)
        if short_horizon_now is not None else (0.0, False, None, 0)
    )
    if price_closes is not None:
        short = detect_short_horizon(str(chain.get("symbol") or "MARKET"),
            oi_score=short_oi if short_oi_ok else 0.0,
            fut_score=fut_score if fut_change is not None else 0.0,
            fut_ltp=spot or 0.0, price_closes=price_closes)
        short["oscillatingRange"] = analyze_oscillating_range(
            str(chain.get("symbol") or "MARKET"),
            price_closes=price_closes,
        )
        short["oi"].update({"available": short_oi_ok, "windowSeconds": short_oi_age,
                            "matchedLegs": short_oi_legs,
                            "source": "matched near-ATM chain snapshots"})
        if not short_oi_ok:
            short["evidence"] = [e for e in short["evidence"]
                                 if not e.startswith("5m OI velocity")]
    price_move_5m = None
    if price_closes and len(price_closes) >= 2:
        latest_minute, latest_price = price_closes[-1]
        baseline = next((item for item in reversed(price_closes[:-1])
                         if 4 <= latest_minute - item[0] <= 7), None)
        if baseline and baseline[1] > 0:
            price_move_5m = round((latest_price / baseline[1] - 1) * 100, 4)
    momentum_conflict = bool(
        not required_missing and price_move_5m is not None and (
            (bias == "BULLISH" and price_move_5m <= -0.15)
            or (bias == "BEARISH" and price_move_5m >= 0.15)
        )
    )
    if momentum_conflict:
        conflict = True
        strength = "WEAK"
        confidence = min(confidence, 40)
    neutral_conflict = bool(
        conflict and (momentum_conflict or abs(evidence["composite"]) < 0.25)
    )
    verdict = "WAIT" if required_missing else "NEUTRAL" if neutral_conflict else bias
    if required_missing:
        reason = "Insufficient option OI or futures-change data to form a directional view."
    elif momentum_conflict:
        direction = "up" if price_move_5m > 0 else "down"
        reason = (f"Option positioning leans {bias.lower()}, but price moved {direction} "
                  f"{abs(price_move_5m):.2f}% over roughly five minutes; wait for alignment.")
    elif neutral_conflict:
        reason = "Available evidence points in different directions; wait for confirmation."
    elif conflict and verdict in {"BULLISH", "BEARISH"}:
        opposing_dir = -1 if verdict == "BULLISH" else 1
        opposing = [
            c["label"]
            for c in evidence["contributors"]
            if c["available"] and c["score"] is not None and c["score"] * opposing_dir > 0.15
        ]
        opposing_note = f" ({', '.join(opposing)} conflicts)" if opposing else " despite mixed evidence"
        reason = f"Shared evidence leans {verdict.lower()}{opposing_note}; conviction is weak."
    elif verdict in {"BULLISH", "BEARISH"}:
        direction = 1 if verdict == "BULLISH" else -1
        sources = [c["label"] for c in evidence["contributors"] if c["available"] and
                   c["score"] is not None and c["score"] * direction > .15]
        reason = f"Shared evidence leans {verdict.lower()}" + (f" on {', '.join(sources)}." if sources else ".")
    else:
        reason = "Available evidence is neutral in the visible strike window."
    result = {"verdict": verdict, "reason": reason, "bias_strength": strength,
        "confidence": confidence, "evidence_coverage": evidence["evidenceCoverage"],
        "missing_inputs": evidence["missingInputs"], "contributors": evidence["contributors"],
        "evidence_weights": weighted, "put_call_oi_ratio": pcr, "call_oi": call_oi,
        "put_oi": put_oi, "call_volume": call_vol, "put_volume": put_vol,
        "call_oi_wall": wall(calls), "put_oi_wall": wall(puts),
        "futures_change_pct": fut_change, "visible_window_max_pain": pain,
        "visible_window_max_pain_details": {
            "strike": pain,
            "ceWorthlessAbove": pain_details["ce_worthless_above"],
            "peWorthlessBelow": pain_details["pe_worthless_below"],
            "totalWorthless": pain_details["total_worthless"],
            "premiumAdjusted": pain_details["premium_adjusted"],
        } if pain_details else None,
        "price_move_5m_pct": price_move_5m, "momentum_conflict": momentum_conflict,
        # Preserve the real baseline age for the UI/audit trail. The scores
        # are normalized to a five-minute-equivalent rate when the polling
        # interval is longer; reporting 300 seconds here would imply a more
        # recent observation than the source data supports.
        "oi_velocity_window_seconds": round(float(elapsed_seconds)) if vel_ok else None,
        "capital_flow_window_seconds": round(float(elapsed_seconds)) if flow_ok else None,
        "scope": "Visible strike window; max pain is a visible-window estimate; OI is current positioning; velocity and capital flow use the observed snapshot interval, normalized to a five-minute-equivalent rate.",
        "method": "Shared weighted evidence scores use available normalized chain, futures, tick, and polling data. Commodity OI velocity uses matched contracts and a five-minute-equivalent rate; commodity capital flow has a 0.05% noise floor and reaches full score at 0.5%; confidence is not a probability."}
    if short is not None:
        result["short_horizon"] = short
    return result
