"""
decision_engine.py  (v2)
────────────────────────
Converts EngineResult → DecisionResult for JSON export via mTerminals_json.py.

Key improvements over v1
────────────────────────
• Conviction-weighted confidence (signal count × quality, not flat integers)
• Conflict detection — opposing sub-signals set conflict_flag and force WEAK
  conviction (→ WAIT action), but bias keeps reporting the composite's actual
  direction (BULLISH/BEARISH/NEUTRAL) instead of being blanked out to a
  directionless "CONFLICTED" tier. The weighted composite and the raw
  pos/neg sub-signal headcount measure different things and can disagree;
  direction always comes from the former.
• PCR nomenclature fixed (LOW PCR = bearish; HIGH PCR = bullish)
• Active signals deduplicated, priority-ranked, severity-gated
• Strategy net premium computed from actual leg LTPs where available
• OI velocity score normalised per-strike before summing
• IV-regime gates on sell/buy recommendations
• Confidence suppressed (capped at 40) when bias is CONFLICTED
• action_type vocabulary expanded: SELL_CE, SELL_PE, BUY_CE, BUY_PE,
  SPREAD_BEAR, SPREAD_BULL, STRADDLE, STRANGLE, CONDOR, WAIT

Scoring, verdicts, trap detection, bias/confidence, and action/strategy
selection now live in sibling modules (signal_builder.py, confidence.py,
strategy_selection.py) — this file only orchestrates the sequence and
owns EngineResult unpacking. T / ActiveSignal / DecisionResult live in
decision/types.py so all four modules can share them without importing
this one.
"""

from __future__ import annotations

import logging
import math
from datetime import datetime, time
from zoneinfo import ZoneInfo

from core.domain import ActiveSignal, DecisionResult
from decision.types import T
from decision.signal_builder import (
    score_pcr, score_capital_flow, score_engine_bias, score_futures,
    score_vix, score_iv_crush, score_max_pain, score_oi_velocity,
    score_walls, score_smart_money,
    verdict_pcr, verdict_iv, verdict_dte,
)
from oi.capital_metrics import compute_chain_metrics
from decision.confidence import derive_bias, compute_confidence
from decision.evidence import (
    DECISION_EVIDENCE_LABELS,
    DECISION_EVIDENCE_WEIGHTS,
    OVERSOLD_SUPPORT_KEY,
    OVERSOLD_SUPPORT_WEIGHT,
    aggregate_evidence,
)
from decision.short_horizon import detect_short_horizon
from analytics.oscillating_range import analyze_oscillating_range
from oi.oi_analysis import get_oi_velocity
from decision.strategy_selection import derive_action, suggest_strategy
from analytics.oversold_oi_support import (
    evaluate_oversold_oi_support,
    has_sustained_close_above,
    recent_momentum_pct,
    update_spot_rsi,
)

logger = logging.getLogger(__name__)
_IST = ZoneInfo("Asia/Kolkata")


def _expiry_short_covering_alert(
    *,
    dte,
    timestamp,
    symbol,
    spot,
    strike_step,
    short_oi_df,
    market_regime,
    volume_price,
):
    """Build a non-trading alert from independent expiry-session evidence."""
    if dte != 0:
        return None
    try:
        observed_at = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
        observed_at = (
            observed_at.replace(tzinfo=_IST)
            if observed_at.tzinfo is None else observed_at.astimezone(_IST)
        )
    except (TypeError, ValueError):
        return None
    if not time(15, 5) <= observed_at.time().replace(tzinfo=None) < time(15, 30):
        return None

    try:
        spot_value = float(spot)
        step = float(strike_step)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(spot_value) or not math.isfinite(step) or spot_value <= 0 or step <= 0:
        return None
    if short_oi_df is None or getattr(short_oi_df, "empty", True):
        return None

    rows = []
    for row in short_oi_df.to_dict("records"):
        try:
            strike = float(row.get("strike", 0) or 0)
            actual_age = float(row.get("actual_age_min", 0) or 0)
        except (TypeError, ValueError):
            continue
        if (
            row.get("window") == 3
            and abs(strike - spot_value) <= step * 3
            and 1.5 <= actual_age <= 5
        ):
            rows.append(row)
    if len(rows) < 3:
        return None

    call_walls = []
    for row in rows:
        try:
            oi = float(row.get("ceNow", 0) or 0)
            strike = float(row.get("strike", 0) or 0)
        except (TypeError, ValueError):
            continue
        if math.isfinite(oi) and math.isfinite(strike) and oi > 0 and strike > 0:
            call_walls.append((oi, strike))
    price_breakout = False
    if call_walls:
        _, wall_strike = max(call_walls)
        breakout_level = wall_strike + step * 0.3
        price_breakout = has_sustained_close_above(
            symbol, breakout_level, consecutive_minutes=2
        )

    def side_flow(prefix):
        valid = []
        for row in rows:
            try:
                oi = float(row.get(prefix + "Now"))
                doi = float(row.get(prefix + "DOI"))
                premium_change = float(row.get(prefix + "LTPChangePct"))
            except (TypeError, ValueError):
                continue
            if all(math.isfinite(value) for value in (oi, doi, premium_change)) and oi > 0:
                valid.append((oi, doi, premium_change))
        total_oi = sum(oi for oi, _, _ in valid)
        if total_oi <= 0:
            return 0.0, 0.0
        oi_change_pct = sum(doi for _, doi, _ in valid) / total_oi * 100.0
        premium_change_pct = (
            sum(oi * change for oi, _, change in valid) / total_oi
        )
        return oi_change_pct, premium_change_pct

    ce_oi_change, ce_premium_change = side_flow("ce")
    pe_oi_change, pe_premium_change = side_flow("pe")
    factors = []
    if price_breakout:
        factors.append("held above nearby CE OI wall")
    if ce_oi_change <= -0.1 and ce_premium_change >= 0.25:
        factors.append("CE OI fell as premiums rose")
    if pe_oi_change >= 0.1 and pe_premium_change <= -0.25:
        factors.append("PE OI rose as premiums fell")
    if (
        str((market_regime or {}).get("regime", "")).lower() == "short covering"
        and (volume_price or {}).get("state") == "confirms"
        and (volume_price or {}).get("direction") == "BULLISH"
    ):
        factors.append("futures short covering and option-volume confirmation")

    if len(factors) < 3:
        return None
    return ActiveSignal(
        f"Possible expiry short-covering move · {len(factors)}/4 confirmations · "
        + " · ".join(factors),
        "warn",
        0,
        "expiry:short-covering-breakout",
    )


def _price_action_confirmation(
    *, session_move_pct, near_term_move_pct, spot, resistance, support,
    bias_score, near_term_threshold,
):
    """Score observed price confirmation without changing directional bias."""
    votes = []
    session = None
    try:
        value = float(session_move_pct)
        if math.isfinite(value):
            session = value
            if value >= 0.25:
                votes.append((1.0, 1.0, "session_up"))
            elif value <= -0.25:
                votes.append((-1.0, 1.0, "session_down"))
    except (TypeError, ValueError):
        pass

    near = None
    try:
        value = float(near_term_move_pct)
        if math.isfinite(value):
            near = value
            if value >= near_term_threshold:
                votes.append((1.0, 1.0, "near_term_up"))
            elif value <= -near_term_threshold:
                votes.append((-1.0, 1.0, "near_term_down"))
    except (TypeError, ValueError):
        pass

    recent_direction = sum(direction * weight for direction, weight, _ in votes)
    level = "inside_key_levels"
    try:
        px, res, sup = float(spot), float(resistance), float(support)
        if all(math.isfinite(v) and v > 0 for v in (px, res, sup)):
            if px > res:
                level = "above_resistance"
                if recent_direction > 0:
                    votes.append((1.0, 1.5, "breakout_above_resistance"))
            elif px < sup:
                level = "below_support"
                if recent_direction < 0:
                    votes.append((-1.0, 1.5, "breakdown_below_support"))
    except (TypeError, ValueError):
        pass

    weight_total = sum(weight for _, weight, _ in votes)
    score = (
        sum(direction * weight for direction, weight, _ in votes) / weight_total
        if weight_total else 0.0
    )
    if not votes:
        state, adjustment = "no_clear_confirmation", 0
    elif abs(score) < 0.25:
        state, adjustment = "mixed", -3
    elif score * bias_score > 0:
        state = "confirms"
        adjustment = 4 if len(votes) >= 2 else 2
    elif score * bias_score < 0:
        state = "conflicts"
        adjustment = -8 if len(votes) >= 2 else -5
    else:
        state, adjustment = "direction_unavailable", 0

    direction = "BULLISH" if score > 0 else "BEARISH" if score < 0 else "MIXED"
    return {
        "state": state,
        "direction": direction,
        "score": round(score, 3) if votes else (0.0 if session is not None or near is not None else None),
        "available": session is not None or near is not None,
        "sessionMovePct": round(session, 3) if session is not None else None,
        "nearTermMovePct": round(near, 3) if near is not None else None,
        "keyLevelState": level,
        "evidence": [name for _, _, name in votes],
        "confidenceAdjustment": adjustment,
        "weighted": False,
    }


def _volume_price_confirmation(*, chain_rows, spot, strike_step, session_move_pct):
    """Compare volume-weighted CE/PE premium moves near ATM with spot direction.

    This deliberately does not read vol/OI ratios, which already modify the
    OI-velocity score. It uses session option volume and premium changes as a
    separate price/participation check.
    """
    result = {
        "state": "unavailable",
        "direction": "NEUTRAL",
        "score": None,
        "callReturnPct": None,
        "putReturnPct": None,
        "matchedStrikes": 0,
        "available": False,
        "confidenceAdjustment": 0,
        "weighted": False,
    }
    try:
        px, step, spot_move = float(spot), float(strike_step), float(session_move_pct)
    except (TypeError, ValueError):
        return result
    if not math.isfinite(px) or not math.isfinite(step) or step <= 0 or not math.isfinite(spot_move):
        return result

    direction = 1 if spot_move >= 0.25 else -1 if spot_move <= -0.25 else 0

    near_rows = []
    for row in chain_rows or []:
        if not isinstance(row, dict):
            continue
        try:
            strike = float(row.get("strike"))
        except (TypeError, ValueError):
            continue
        if math.isfinite(strike) and abs(strike - px) <= step * 2.5:
            near_rows.append(row)

    call_sum = call_volume = put_sum = put_volume = 0.0
    matched = 0
    for row in near_rows:
        side_returns = []
        for prefix in ("ce", "pe"):
            if row.get(prefix + "ChgAvailable") is False:
                side_returns.append(None)
                continue
            try:
                volume = float(row.get(prefix + "Vol"))
                ltp = float(row.get(prefix + "LTP"))
                change = float(row.get(prefix + "Chg"))
                previous = ltp - change
            except (TypeError, ValueError):
                side_returns.append(None)
                continue
            if not all(math.isfinite(value) for value in (volume, ltp, change, previous)) or volume <= 0 or previous <= 0:
                side_returns.append(None)
                continue
            side_returns.append((volume, change / previous * 100.0))
        if side_returns[0] is None or side_returns[1] is None:
            continue
        (ce_vol, ce_return), (pe_vol, pe_return) = side_returns
        call_sum += ce_vol * ce_return
        call_volume += ce_vol
        put_sum += pe_vol * pe_return
        put_volume += pe_vol
        matched += 1

    result["matchedStrikes"] = matched
    result["available"] = matched >= 3
    if matched < 3 or call_volume <= 0 or put_volume <= 0:
        if direction == 0:
            result["state"] = "waiting_for_price_direction"
        return result

    call_return = call_sum / call_volume
    put_return = put_sum / put_volume
    differential = call_return - put_return
    result.update({
        "callReturnPct": round(call_return, 3),
        "putReturnPct": round(put_return, 3),
        "score": round(max(-1.0, min(1.0, differential / 5.0)), 3),
        "direction": "BULLISH" if differential > 0 else "BEARISH" if differential < 0 else "NEUTRAL",
    })

    if direction == 0:
        result["state"] = "waiting_for_price_direction"
        return result

    # Require a material difference between call and put returns before this
    # factor changes confidence; a 0.5pp band avoids reacting to small noise.
    if direction > 0 and call_return >= 0.25 and differential >= 0.5:
        result.update(state="confirms", confidenceAdjustment=4)
    elif direction < 0 and put_return >= 0.25 and differential <= -0.5:
        result.update(state="confirms", confidenceAdjustment=4)
    elif direction * differential <= -0.5:
        result.update(state="conflicts", confidenceAdjustment=-6)
    else:
        result["state"] = "mixed"
    return result


# ── Main engine ───────────────────────────────────────────────────────────────

class DecisionEngine:
    """
    Call inside mTerminals_json.export_dashboard_json():

        from decision.decision_engine import DecisionEngine
        payload["decision"] = DecisionEngine().evaluate(engine_result, ctx_dict).to_dict()
    """

    def evaluate(self, er, ctx_dict: dict) -> DecisionResult:
        out = DecisionResult()
        out.decision_timestamp = str(ctx_dict.get("_decision_timestamp", ""))
        out.state_version = str(ctx_dict.get("_state_version", ""))

        # ── Unpack EngineResult (exact attribute names) ───────────────────────
        spot          = float(er.spot)
        atm           = float(er.atm)
        strike_step   = int(er.strike_step)
        lot_size      = int(er.lot_size)
        dte           = int(er.dte)
        expiry        = str(er.expiry)
        total_pcr     = float(er.total_pcr)
        oi_chg_pcr    = float(er.oi_chg_pcr)
        max_pain      = float(er.max_pain)
        max_pain_dist = float(er.max_pain_dist)
        ce_wall       = float(er.ce_wall)
        pe_wall       = float(er.pe_wall)
        india_vix     = float(er.india_vix)
        base_iv       = float(er.base_iv)
        iv_rank       = float(er.iv_rank)
        basis         = float(er.basis)
        bias_str      = str(er.bias)        # engine combined_view
        fut_signal    = str(er.fut_signal)  # "Long Buildup" | "Short Buildup" etc.
        ce_premium    = float(er.ce_premium)
        pe_premium    = float(er.pe_premium)
        atm_theta     = float(er.atm_theta)
        vel_df        = er.vel_df           # DataFrame | None
        # Volume confirmation: per-strike vol/OI dict (graceful — may be empty)
        vol_oi_ratios  = getattr(er, "vol_oi_ratios", {}) or {}
        # Smart money top strikes (DataFrame | None)
        smart_money_top = getattr(er, "smart_money_top", None)
        capital_metrics = getattr(er, "capital_metrics", None)
        futures_oi = float(getattr(er, "fut_oi", 0.0) or 0.0)
        symbol = str(getattr(er, "symbol", "") or "")
        spot_rsi = update_spot_rsi(symbol, spot, out.decision_timestamp)
        oversold_support = evaluate_oversold_oi_support(
            rsi=spot_rsi,
            spot=spot,
            pe_wall=pe_wall,
            master=getattr(er, "master", None),
            fut_signal=fut_signal,
            strike_step=strike_step,
        )

        # ── Sub-scores  (all in [-1, +1]; positive = bullish) ─────────────────
        pcr_score  = score_pcr(total_pcr)
        bias_score = score_engine_bias(bias_str)
        fut_score  = score_futures(fut_signal, basis)
        vix_tag    = score_vix(india_vix, out)
        score_iv_crush(india_vix, fut_signal, out)
        mp_score   = score_max_pain(spot, max_pain, max_pain_dist,
                                     dte, atm_theta, out)
        # OI velocity with volume confirmation multiplier (vol_oi_ratios may be {})
        oi_score   = score_oi_velocity(vel_df, spot, strike_step, out,
                                        vol_oi_ratios=vol_oi_ratios,
                                        active_strikes_only=True)
        # Smart money: top vol/OI strikes as a lightweight confirmation signal
        sm_score   = score_smart_money(smart_money_top, spot, atm, strike_step, out)

        cached_summary = ctx_dict.get("capital_summary") or getattr(er, "capital_summary", None)
        if isinstance(cached_summary, dict) and "total_ce_premium_locked" in cached_summary:
            capital_summary = cached_summary
        elif capital_metrics is not None and not getattr(capital_metrics, "empty", True):
            capital_summary = compute_chain_metrics(capital_metrics, spot=spot)
        else:
            capital_summary = None
        total_premium_locked = (
            capital_summary["total_ce_premium_locked"]
            + capital_summary["total_pe_premium_locked"]
            if capital_summary is not None else 0.0
        )
        capital_flow_available = total_premium_locked > 0
        capital_flow_score = (
            score_capital_flow(
                capital_summary["net_capital_flow"], total_premium_locked
            )
            if capital_flow_available else 0.0
        )

        score_walls(ce_wall, pe_wall, spot, atm, strike_step, out)

        # ── Short-horizon move observation ────────────────────────────────────
        # Use the same provider- and expiry-scoped history as OI velocity, but
        # request a distinct 3-minute window. This remains observation-only.
        oi_chain = getattr(er, "master", None)
        try:
            short_oi_df = get_oi_velocity(
                oi_chain, symbol, expiry, windows=(3,), lot_size=lot_size,
                provider=str(getattr(oi_chain, "attrs", {}).get("data_provider", "")),
            ) if oi_chain is not None else None
        except Exception as exc:
            # Short-horizon OI is optional evidence. A history-store/schema
            # issue must not degrade the entire DecisionResult or drop the
            # visible 2–3 minute panel.
            logger.warning("Short-horizon OI history unavailable (%s)", exc)
            short_oi_df = None
        short_oi_score = 0.0
        short_oi_available = short_oi_df is not None and not short_oi_df.empty
        short_oi_age = None
        short_oi_legs = 0
        if short_oi_available:
            short_oi_age = round(float(short_oi_df["actual_age_min"].median()) * 60)
            matched = short_oi_df[
                (short_oi_df["strike"] - spot).abs() <= max(strike_step * 3, spot * 0.01)
            ]
            short_oi_legs = int(
                matched["ceNow"].gt(0).sum() + matched["peNow"].gt(0).sum()
            )
            if short_oi_legs >= 4:
                call_build = float(matched["ceDOI"].sum())
                put_build = float(matched["peDOI"].sum())
                total_oi = float(matched["ceNow"].sum() + matched["peNow"].sum())
                if total_oi > 0:
                    short_oi_score = max(-1.0, min(1.0, (call_build - put_build) / total_oi / 0.01))
            else:
                short_oi_available = False

        out.short_horizon = detect_short_horizon(
            symbol,
            oi_score=short_oi_score if short_oi_available else 0.0,
            fut_score=fut_score,
            fut_ltp=getattr(er, "fut_ltp", 0.0),
        )
        out.short_horizon["oscillatingRange"] = analyze_oscillating_range(symbol)
        out.short_horizon["oi"].update({
            "available": short_oi_available,
            "windowSeconds": short_oi_age,
            "matchedLegs": short_oi_legs,
            "source": "matched near-ATM equity chain snapshots",
        })
        if not short_oi_available:
            out.short_horizon["evidence"] = [
                item for item in out.short_horizon["evidence"]
                if not item.startswith("5m OI velocity")
            ]

        # ── Weighted evidence aggregation ─────────────────────────────────────
        # Situational oversold + OI support only reserves 8% when RSI <= 30
        # triggers; during normal sessions it carries 0% weight so it does not
        # dilute active directional scores. Likewise, Max Pain only activates
        # inside the final two sessions (dte <= 2); outside expiry it stays
        # available for diagnostics at 0% directional weight.
        oversold_triggered = oversold_support["state"] in {"confirmed", "invalidated"}
        oversold_weight = OVERSOLD_SUPPORT_WEIGHT if oversold_triggered else 0.0
        core_weight_scale = 1.0 - oversold_weight
        max_pain_active = dte <= 2
        weights = {
            key: (
                0.0
                if (key == "max_pain" and not max_pain_active)
                else weight * core_weight_scale
            )
            for key, weight in DECISION_EVIDENCE_WEIGHTS.items()
        }
        weights[OVERSOLD_SUPPORT_KEY] = oversold_weight
        base_weights = {
            **{
                key: (0.0 if (key == "max_pain" and not max_pain_active) else weight)
                for key, weight in DECISION_EVIDENCE_WEIGHTS.items()
            },
            OVERSOLD_SUPPORT_KEY: OVERSOLD_SUPPORT_WEIGHT if oversold_triggered else 0.0,
        }
        availability = {
            "oi_velocity": vel_df is not None and not getattr(vel_df, "empty", False),
            # A valid futures quote with flat OI is neutral evidence, not a
            # missing required input. Only absence of futures OI degrades.
            "futures": futures_oi > 0,
            "pcr": total_pcr > 0,
            "capital_flow": capital_flow_available,
            "engine_bias": bool(bias_str.strip()),
            "max_pain": spot > 0 and max_pain > 0,
            OVERSOLD_SUPPORT_KEY: oversold_support["state"] != "unavailable",
        }
        score_map = {
            "oi_velocity": oi_score,
            "futures": fut_score,
            "pcr": pcr_score,
            "capital_flow": capital_flow_score,
            "engine_bias": bias_score,
            "max_pain": mp_score,
            OVERSOLD_SUPPORT_KEY: float(oversold_support["score"]),
        }
        labels = DECISION_EVIDENCE_LABELS
        required = {"pcr", "engine_bias", "futures", "max_pain"}
        evidence = aggregate_evidence(
            weights=weights,
            scores=score_map,
            availability=availability,
            labels=labels,
            base_weights=base_weights,
            normalize=True,
            conflict_weight_threshold=0.20,
        )
        out.missing_inputs = evidence["missingInputs"]
        critical_missing = any(key in required for key in out.missing_inputs)
        out.degraded = critical_missing
        out.evidence_coverage = evidence["evidenceCoverage"]
        out.contributors = evidence["contributors"]
        for contributor in out.contributors:
            if contributor.get("key") == OVERSOLD_SUPPORT_KEY:
                contributor.update({
                    "state": oversold_support["state"],
                    "detail": oversold_support.get("detail", ""),
                    "rsi": oversold_support.get("rsi"),
                    "evidence": oversold_support.get("evidence", []),
                })
                break

        pos = evidence["positiveContributors"]
        neg = evidence["negativeContributors"]
        conflict = evidence["conflict"]
        if conflict:
            out.conflict_flag = True
            out.active_signals.append(ActiveSignal(
                "⚠ Sub-signals are split — reduce size or wait for alignment",
                "warn", 0, "decision:conflict"))

        # ── Composite score (normalized over available active evidence) ───────
        composite = evidence["composite"]

        if oversold_support["state"] == "confirmed":
            out.active_signals.append(ActiveSignal(
                f"Oversold + OI Support confirmed · RSI {spot_rsi:.1f} · "
                + " · ".join(oversold_support["evidence"]),
                "ok", 11, "confirmation:oversold-oi-support"))
        elif oversold_support["state"] in {"unconfirmed", "invalidated"} and spot_rsi is not None and spot_rsi <= 30:
            out.active_signals.append(ActiveSignal(
                f"Oversold signal {oversold_support['state']} · RSI {spot_rsi:.1f} · "
                f"{oversold_support['detail']}",
                "warn", 11, "confirmation:oversold-oi-support"))
        out.verdicts["oversoldOiSupport"] = oversold_support

        # A moderate/strong call against an established session move needs
        # explicit momentum evidence. Two complementary guards:
        #  (a) whole-session move from the day's open (spot_chg_pct) — a
        #      coarse "don't fight a trending day" check, but near-zero
        #      (and so barely a guard) for most of the session;
        #  (b) near-term (last MOMENTUM_LOOKBACK_MIN-minute) move, read
        #      from the same rolling closes update_spot_rsi already
        #      maintains — catches "price just moved against this call in
        #      the last few minutes" even mid-session when (a) is silent.
        # Either firing is enough to fail closed to neutral rather than
        # recommend a countertrend trade.
        spot_move = float(getattr(er, "spot_chg_pct", 0.0) or 0.0)
        near_term_move = recent_momentum_pct(symbol, T.MOMENTUM_LOOKBACK_MIN)
        session_countertrend = (
            (spot_move <= -0.25 and composite > 0.15) or
            (spot_move >= 0.25 and composite < -0.15)
        )
        near_term_countertrend = (
            near_term_move is not None and
            ((near_term_move <= -T.MOMENTUM_COUNTERTREND_PCT and composite > 0.15) or
             (near_term_move >= T.MOMENTUM_COUNTERTREND_PCT and composite < -0.15))
        )
        if session_countertrend or near_term_countertrend:
            composite = 0.149 if composite > 0 else -0.149

        # Price action is a confirmation layer: it can adjust conviction,
        # but cannot reverse the weighted evidence direction.
        price_action = _price_action_confirmation(
            session_move_pct=spot_move,
            near_term_move_pct=near_term_move,
            spot=spot,
            resistance=ce_wall,
            support=pe_wall,
            bias_score=composite,
            near_term_threshold=T.MOMENTUM_COUNTERTREND_PCT,
        )
        out.price_action_confirmation = price_action
        if price_action["state"] in {"confirms", "conflicts", "mixed"}:
            description = {
                "confirms": "Price action confirms the weighted direction",
                "conflicts": "Price action conflicts with the weighted direction",
                "mixed": "Price action is mixed across the observed windows",
            }[price_action["state"]]
            out.active_signals.append(ActiveSignal(
                description,
                "ok" if price_action["state"] == "confirms" else "warn",
                12,
                f"confirmation:price-action:{price_action['state']}",
            ))

        volume_price = _volume_price_confirmation(
            chain_rows=getattr(er, "chain_rows", None),
            spot=spot,
            strike_step=strike_step,
            session_move_pct=spot_move,
        )
        out.volume_price_confirmation = volume_price
        if volume_price["state"] in {"confirms", "conflicts"}:
            description = (
                "Volume-weighted option prices confirm the session move"
                if volume_price["state"] == "confirms"
                else "Volume-weighted option prices conflict with the session move"
            )
            out.active_signals.append(ActiveSignal(
                description,
                "ok" if volume_price["state"] == "confirms" else "warn",
                13,
                f"confirmation:volume-price:{volume_price['state']}",
            ))

        expiry_alert = _expiry_short_covering_alert(
            dte=dte,
            timestamp=out.decision_timestamp,
            symbol=symbol,
            spot=spot,
            strike_step=strike_step,
            short_oi_df=short_oi_df,
            market_regime=getattr(er, "market_regime", {}),
            volume_price=volume_price,
        )
        if expiry_alert is not None:
            out.active_signals.append(expiry_alert)

        out._debug = {
            "pcr_score":  round(pcr_score,  3),
            "bias_score": round(bias_score, 3),
            "fut_score":  round(fut_score,  3),
            "mp_score":   round(mp_score,   3),
            "oi_score":   round(oi_score,   3),
            "sm_score":   round(sm_score,   3),
            "oversold_oi_support": oversold_support,
            "vol_oi_available": bool(vol_oi_ratios),
            "composite":  round(composite,  3),
            "conflict":   conflict,
            "vix_tag":    vix_tag,
            "evidence_coverage": out.evidence_coverage,
            "missing_inputs": out.missing_inputs,
            "spot_move_session_pct": round(spot_move, 3),
            "spot_move_near_term_pct": near_term_move,
            "session_countertrend_clamp": session_countertrend,
            "near_term_countertrend_clamp": near_term_countertrend,
            "price_action_confirmation": price_action,
            "volume_price_confirmation": volume_price,
        }

        # ── Top-line derivation ───────────────────────────────────────────────
        out.bias, out.bias_strength = derive_bias(composite, conflict)
        out.confidence = compute_confidence(
            composite, conflict, vix_tag, pos, neg, dte, pcr_score, oi_score, sm_score,
            evidence_coverage=out.evidence_coverage / 100.0,
            critical_inputs_missing=critical_missing)
        out.confidence = max(0, min(95,
            out.confidence + price_action["confidenceAdjustment"]
            + volume_price["confidenceAdjustment"]))

        # Canonical confidence provenance, including the separate
        # price-action and volume/price adjustments applied after the base.
        out.confidence_version = "v1"
        out.confidence_basis = {
            "composite": round(composite, 3),
            "evidenceCoverage": out.evidence_coverage,
            "conflict": conflict,
            "criticalInputsMissing": critical_missing,
            "priceActionAdjustment": price_action["confidenceAdjustment"],
            "volumePriceAdjustment": volume_price["confidenceAdjustment"],
            "positiveContributors": pos,
            "negativeContributors": neg,
        }

        # Canonical market regime package.
        # EngineResult already owns the regime classification; do not
        # recalculate it here or on the client.
        regime = getattr(er, "market_regime", None) or {}
        out.market = {
            "regime": regime.get("regime", "Indeterminate"),
            "regimeConfidence": regime.get("confidence", 0),
        }
        out.action, out.action_type, out.suggested_strike = derive_action(
            out.bias, out.bias_strength, atm, strike_step, vix_tag, iv_rank)

        # The headline answers "what should I do now?", so it must fail
        # closed at the same confidence boundary used by execution.  Keeping
        # a directional SELL/BUY headline while execute_recommended is false
        # gives two contradictory instructions.  The hypothetical strategy
        # is still calculated below for inspection, but the actionable output
        # remains WAIT until enough evidence supports execution.
        if (out.action_type != "WAIT" and
                out.confidence < T.CONFIDENCE_EXECUTE_MIN):
            out.action = "Wait — evidence confidence below execution threshold"
            out.action_type = "WAIT"
            out.suggested_strike = None
        # Optional: real OTM wing LTPs for Iron Condor / PANIC strangle pricing.
        # Not every caller populates this yet — gracefully falls back to None
        # inside suggest_strategy, which reports netPremium as None (unknown)
        # rather than fabricating a 0.0 "free trade" figure.
        wing_ltp = getattr(er, "wing_premiums", None)

        out.suggested_strategy, out.auto_strategy = suggest_strategy(
            out.bias, out.bias_strength, atm, strike_step,
            ce_premium, pe_premium, lot_size, expiry, dte, vix_tag, iv_rank,
            wing_ltp=wing_ltp)

        # ── Reconcile the strategy card against the same WAIT/conflict/
        # confidence read the headline block already computed above. Without
        # this, the Strategy panel's Execute button carries no signal that
        # the Decision Engine box next to it says "Wait — insufficient
        # directional edge" or flagged split sub-signals.
        caution_reasons = []
        if out.action_type == "WAIT":
            caution_reasons.append("Decision engine verdict is WAIT — no directional edge")
        if out.conflict_flag:
            caution_reasons.append("Sub-signals are split")
        if out.confidence < T.CONFIDENCE_EXECUTE_MIN:
            caution_reasons.append(
                f"Confidence {out.confidence}% below {T.CONFIDENCE_EXECUTE_MIN}% execution threshold")
        if out.degraded:
            caution_reasons.append("Required decision evidence is missing")
        out.execute_recommended = not caution_reasons
        out.strategy_caution = " · ".join(caution_reasons)

        # ── Verdicts (supporting detail) ──────────────────────────────────────
        verdict_pcr(total_pcr, oi_chg_pcr, out)
        verdict_iv(base_iv, iv_rank, out)
        verdict_dte(dte, out)

        out.trade_grade = str(getattr(er, "trade_grade", "") or "")
        out.risk_warning = str(getattr(er, "trap_warn", "") or "")
        out.important_levels = {
            "atm": int(round(atm)), "maxPain": max_pain,
            "ceWall": ce_wall, "peWall": pe_wall,
        }

        # ── Canonical tradeability/readiness contract ──────────────────────
        # This is deliberately derived from the existing decision gates.
        # It does not introduce a second confidence or directional score.
        if out.degraded:
            out.tradeability = "NO_TRADE"
            out.tradeability_reason = "Required decision evidence is missing"
        elif out.conflict_flag:
            out.tradeability = "NO_TRADE"
            out.tradeability_reason = "Sub-signals are split"
        elif out.confidence < T.CONFIDENCE_EXECUTE_MIN:
            out.tradeability = "NO_TRADE"
            out.tradeability_reason = (
                f"Confidence {out.confidence}% below "
                f"{T.CONFIDENCE_EXECUTE_MIN}% execution threshold"
            )
        elif out.action_type == "WAIT":
            out.tradeability = "NO_TRADE"
            out.tradeability_reason = "Decision engine verdict is WAIT — no directional edge"
        elif out.action_type in {
            "SPREAD_BEAR", "SPREAD_BULL",
            "STRADDLE", "STRANGLE", "CONDOR",
        }:
            out.tradeability = "CONDITIONAL"
            out.tradeability_reason = (
                "Execution conditions satisfied; multi-leg strategy "
                "requires manual confirmation"
            )
        else:
            out.tradeability = "TRADEABLE"
            out.tradeability_reason = "Execution conditions satisfied"

        # Confirmation levels are structural levels already calculated by
        # the decision engine. They are not additional predictions.
        # Keep the contract direction-neutral so desktop/mobile can render
        # the same range-break framework regardless of current bias.
        out.confirmation_levels = {
            "atm": int(round(atm)),
            "aboveResistance": ce_wall,
            "belowSupport": pe_wall,
        }

        # Contract-specific quality is a readiness gate, not another vote in
        # the directional composite. Check every leg selected by the
        # suggested strategy against the same chain snapshot.
        chain_rows = {
            int(row.get("strike", 0)): row
            for row in (getattr(er, "chain_rows", None) or [])
            if isinstance(row, dict) and int(row.get("strike", 0) or 0) > 0
        }
        quote_gates = []
        quote_blockers = []
        for leg in (out.auto_strategy or {}).get("legs", []):
            strike = int(leg.get("strike", 0) or 0)
            side = str(leg.get("type", "")).upper()
            row = chain_rows.get(strike)
            bid = row.get(f"{side.lower()}Bid") if row else None
            ask = row.get(f"{side.lower()}Ask") if row else None
            volume = row.get(f"{side.lower()}Vol") if row else None
            bid_qty = row.get(f"{side.lower()}BidQty") if row else None
            ask_qty = row.get(f"{side.lower()}AskQty") if row else None
            valid_quote = (
                bid is not None and ask is not None
                and float(bid) > 0 and float(ask) >= float(bid)
            )
            spread_pct = (
                (float(ask) - float(bid)) / ((float(ask) + float(bid)) / 2) * 100
                if valid_quote else None
            )
            quote_ok = valid_quote and spread_pct <= 10.0
            # Missing market depth or volume is reported as unavailable;
            # do not silently treat it as good liquidity.
            liquidity_available = volume is not None and (bid_qty is not None or ask_qty is not None)
            liquidity_ok = liquidity_available and float(volume or 0) > 0
            leg_ok = quote_ok and liquidity_ok
            detail = (
                f"{side} {strike}: spread {spread_pct:.2f}%"
                if spread_pct is not None else f"{side} {strike}: bid/ask unavailable"
            )
            if not liquidity_available:
                detail += "; volume/depth unavailable"
            elif not liquidity_ok:
                detail += "; no traded volume"
            quote_gates.append({
                "key": f"contract_{side.lower()}_{strike}",
                "label": f"{side} {strike} quote and liquidity",
                "passed": bool(leg_ok),
                "available": bool(valid_quote and liquidity_available),
                "spreadPct": round(spread_pct, 2) if spread_pct is not None else None,
                "detail": detail,
            })
            if not leg_ok:
                quote_blockers.append(detail)

        # Risk plan is intentionally explicit and user-entered. Until the
        # UI supplies a reviewed plan, these gates remain incomplete.
        out.risk_plan = {
            "invalidation": None,
            "positionSizeLots": None,
            "maximumLoss": None,
            "exitPlan": None,
            "complete": False,
            "missing": ["invalidation", "positionSizeLots", "maximumLoss", "exitPlan"],
        }
        out.readiness_gates = quote_gates + [
            {"key": "risk_invalidation", "label": "Invalidation point", "passed": False, "available": False, "detail": "Define what invalidates the setup."},
            {"key": "risk_position_size", "label": "Position size", "passed": False, "available": False, "detail": "Set position size within your risk limit."},
            {"key": "risk_maximum_loss", "label": "Maximum loss", "passed": False, "available": False, "detail": "Set the maximum acceptable loss."},
            {"key": "risk_exit_plan", "label": "Exit plan", "passed": False, "available": False, "detail": "Define stop, profit-taking, and time-based exit."},
        ]
        readiness_blockers = list(quote_blockers)
        out.execution_eligible = out.execute_recommended and not readiness_blockers
        out.execute_recommended = (
            out.execution_eligible and out.risk_plan["complete"]
        )
        if readiness_blockers:
            out.strategy_caution = " · ".join(filter(None, [out.strategy_caution, *readiness_blockers]))
            if out.tradeability != "NO_TRADE":
                out.tradeability = "NO_TRADE"
                out.tradeability_reason = "Readiness checks incomplete: " + "; ".join(readiness_blockers)
        elif not out.risk_plan["complete"] and out.tradeability != "NO_TRADE":
            # The risk-plan inputs are not yet supplied by the UI/API. Fail
            # closed for execution while preserving a conditional analysis
            # state so users can inspect the directional setup.
            out.tradeability = "CONDITIONAL"
            out.tradeability_reason = "Complete the per-trade risk plan before entry"
            out.strategy_caution = " · ".join(filter(None, [out.strategy_caution, out.tradeability_reason]))

        return out
