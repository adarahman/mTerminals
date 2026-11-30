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
    aggregate_evidence,
)
from decision.short_horizon import detect_short_horizon
from analytics.oscillating_range import analyze_oscillating_range
from oi.oi_analysis import get_oi_velocity
from decision.strategy_selection import derive_action, suggest_strategy
from analytics.oversold_oi_support import (
    evaluate_oversold_oi_support,
    recent_momentum_pct,
    update_spot_rsi,
)

logger = logging.getLogger(__name__)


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
                                        vol_oi_ratios=vol_oi_ratios)
        # Smart money: top vol/OI strikes as a lightweight confirmation signal
        sm_score   = score_smart_money(smart_money_top, spot, atm, strike_step, out)

        capital_summary = None
        if capital_metrics is not None and not getattr(capital_metrics, "empty", True):
            capital_summary = compute_chain_metrics(capital_metrics, spot=spot)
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

        # ── Conflict detection ────────────────────────────────────────────────
        # A conflict exists when directional sub-scores point opposite ways strongly
        # Reserve 8% of the composite for oversold + OI support below. Scale
        # the shared evidence weights into the remaining 92% so the complete
        # decision score has one consistent 100% weight budget.
        oversold_weight = 0.08
        core_weight_scale = 1.0 - oversold_weight
        weights = {
            key: weight * core_weight_scale
            for key, weight in DECISION_EVIDENCE_WEIGHTS.items()
        }
        availability = {
            "pcr": total_pcr > 0,
            "engine_bias": bool(bias_str.strip()),
            # A valid futures quote with flat OI is neutral evidence, not a
            # missing required input. Only absence of futures OI degrades.
            "futures": futures_oi > 0,
            "max_pain": spot > 0 and max_pain > 0,
            "oi_velocity": vel_df is not None and not getattr(vel_df, "empty", False),
            "smart_money": smart_money_top is not None and not getattr(smart_money_top, "empty", False),
            "capital_flow": capital_flow_available,
        }
        score_map = {
            "pcr": pcr_score, "engine_bias": bias_score, "futures": fut_score,
            "max_pain": mp_score, "oi_velocity": oi_score, "smart_money": sm_score,
            "capital_flow": capital_flow_score,
        }
        labels = DECISION_EVIDENCE_LABELS
        required = {"pcr", "engine_bias", "futures", "max_pain"}
        evidence = aggregate_evidence(
            weights=weights,
            scores=score_map,
            availability=availability,
            labels=labels,
            # Conflict applies to core evidence only, so preserve the same
            # relative threshold after scaling its total weight to 92%.
            conflict_weight_threshold=0.20 * core_weight_scale,
        )
        out.missing_inputs = evidence["missingInputs"]
        critical_missing = any(key in required for key in out.missing_inputs)
        out.degraded = critical_missing
        oversold_available = oversold_support["state"] != "unavailable"
        out.evidence_coverage = round(
            evidence["evidenceCoverage"]
            + (oversold_weight * 100 if oversold_available else 0)
        )
        out.contributors = evidence["contributors"]
        out.contributors.append({
            "key": "oversold_oi_support",
            "label": "Oversold + OI Support",
            "available": oversold_support["state"] != "unavailable",
            "weight": round(oversold_weight * 100),
            "score": oversold_support["score"] if oversold_support["state"] != "unavailable" else None,
            # Match aggregate_evidence precision so small but real support
            # scores remain visible instead of rounding to zero.
            "weightedContribution": round(
                oversold_support["score"] * oversold_weight, 5
            )
            if oversold_support["state"] != "unavailable" else None,
            "state": oversold_support["state"],
            "detail": oversold_support.get("detail", ""),
            "rsi": oversold_support.get("rsi"),
            "evidence": oversold_support.get("evidence", []),
        })

        pos = evidence["positiveContributors"]
        neg = evidence["negativeContributors"]
        conflict = evidence["conflict"]
        if conflict:
            out.conflict_flag = True
            out.active_signals.append(ActiveSignal(
                "⚠ Sub-signals are split — reduce size or wait for alignment",
                "warn", 0, "decision:conflict"))

        # ── Composite score (conviction-weighted) ─────────────────────────────
        # Core evidence uses 92% of the score; oversold support owns the
        # remaining 8%. Capital flow is normalized against premium locked.
        composite = evidence["composite"]
        composite += oversold_support["score"] * oversold_weight
        composite = max(-1.0, min(1.0, composite))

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
        }

        # ── Top-line derivation ───────────────────────────────────────────────
        out.bias, out.bias_strength = derive_bias(composite, conflict)
        out.confidence = compute_confidence(
            composite, conflict, vix_tag, pos, neg, dte, pcr_score, oi_score, sm_score,
            evidence_coverage=out.evidence_coverage / 100.0,
            critical_inputs_missing=critical_missing)

        # Canonical confidence provenance. This does not change the
        # confidence calculation; it exposes the evidence used to derive it.
        out.confidence_version = "v1"
        out.confidence_basis = {
            "composite": round(composite, 3),
            "evidenceCoverage": out.evidence_coverage,
            "conflict": conflict,
            "criticalInputsMissing": critical_missing,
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

        return out
