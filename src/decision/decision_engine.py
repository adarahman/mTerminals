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
from oi.chain_metrics import assess_chain_quality, detect_unusual_vol_oi, detect_vol_oi_churn
from decision.signal_builder import (
    score_pcr, score_capital_flow, score_engine_bias, score_futures,
    score_vix, score_iv_crush, score_max_pain, score_oi_velocity,
    score_walls, score_smart_money,
    has_oi_price_evidence,
    verdict_pcr, verdict_iv, verdict_dte,
    build_pre_trade_checklist,
    _expiry_short_covering_alert,
    _price_action_confirmation,
    _volume_price_confirmation,
    prune_redundant_trap_signals,
    emit_coi_breakout_signal,
    emit_conflict_signal,
    emit_oversold_support_signal,
    emit_price_action_signal,
    emit_repeated_range_signal,
    emit_sustained_volume_signals,
    emit_volume_price_signal,
    _SUSTAINED_VOL_TRACKER,
)
from oi.capital_metrics import compute_chain_metrics
from decision.basic_scores import effective_pcr, score_atm_bias_basket
from decision.confidence import derive_bias, compute_confidence
from decision.evidence import (
    DECISION_EVIDENCE_LABELS,
    DECISION_EVIDENCE_WEIGHTS,
    OVERSOLD_SUPPORT_KEY,
    OVERSOLD_SUPPORT_WEIGHT,
    aggregate_evidence,
)
from decision.short_horizon import detect_coi_breakout, detect_short_horizon
from analytics.oscillating_range import analyze_oscillating_range
from oi.oi_analysis import get_oi_velocity
from decision.strategy_selection import derive_action, suggest_strategy
from analytics.oversold_oi_support import (
    evaluate_oversold_oi_support,
    intraday_extreme_moves,
    recent_momentum_pct,
    update_spot_rsi,
)

logger = logging.getLogger(__name__)


def emit_quant_advisory_signals(out: DecisionResult, quant_signals: dict) -> None:
    """Append advisory-only ActiveSignals from specialized quant layers.

    Never mutates ``out.bias``, ``out.confidence``, or directional scores —
    these surface risk/regime context directly inside Active Signals.
    """
    stt = quant_signals.get("expirySttRisk")
    if isinstance(stt, dict) and stt.get("available"):
        if stt.get("lastHourActive") or stt.get("liquidationWave"):
            sev = "warn"
            prio = 2 if stt.get("severity") in {"critical", "high"} else 4
            out.active_signals.append(
                ActiveSignal(str(stt.get("summary") or "0DTE STT exercise risk active"), sev, prio, "expiry:stt-trap")
            )

    mc = quant_signals.get("marginCascade")
    if isinstance(mc, dict) and mc.get("available") and mc.get("active"):
        out.active_signals.append(
            ActiveSignal(str(mc.get("summary") or "Margin-call cascade alert"), "warn", 3, "risk:margin-cascade")
        )

    rnd = quant_signals.get("impliedDistribution")
    if isinstance(rnd, dict) and rnd.get("available") and rnd.get("isBimodal"):
        modes = rnd.get("modes") or []
        peaks_txt = " / ".join(f"{int(round(float(m['strike'])))}" for m in modes[:2] if isinstance(m, dict) and m.get("strike") is not None)
        msg = f"Bimodal implied distribution detected{f' (peaks {peaks_txt})' if peaks_txt else ''} — binary move priced in"
        out.active_signals.append(ActiveSignal(msg, "warn", 6, "vol:rnd-bimodal"))

    micro = quant_signals.get("microstructure")
    if isinstance(micro, dict) and micro.get("available"):
        pull = micro.get("liquidityPull")
        if isinstance(pull, dict) and pull.get("active"):
            out.active_signals.append(
                ActiveSignal(str(pull.get("summary") or "One-sided liquidity pull detected"), "info", 8, "flow:liquidity-pull")
            )

    vs = quant_signals.get("vixStraddle")
    if isinstance(vs, dict) and vs.get("available"):
        ratio = vs.get("ivToVixRatio")
        if isinstance(ratio, (int, float)) and (ratio >= 1.25 or ratio <= 0.75):
            out.active_signals.append(
                ActiveSignal(
                    f"Straddle IV/VIX {ratio:.2f}× ({vs.get('regime', '')}) — {vs.get('straddleImpliedIv', 0):.1f}% vs VIX {vs.get('vix', 0):.1f}",
                    "info",
                    9,
                    "vol:vix-straddle",
                )
            )

    disp = quant_signals.get("dispersion")
    if isinstance(disp, dict) and disp.get("available") and disp.get("regime") == "Stocks Rich (Dispersion Pin)":
        out.active_signals.append(
            ActiveSignal(str(disp.get("summary") or "Dispersion pin regime active"), "info", 10, "vol:dispersion")
        )

    tox = quant_signals.get("flowToxicity")
    if isinstance(tox, dict) and tox.get("available") and tox.get("toxicityRegime") == "High Toxicity":
        vpin_val = tox.get("vpin")
        vpin_txt = f" ({vpin_val:.2f})" if isinstance(vpin_val, (int, float)) else ""
        out.active_signals.append(
            ActiveSignal(
                f"High order-flow toxicity — VPIN{vpin_txt} (snapshot approx); watch for spread widening",
                "warn",
                5,
                "flow:vpin-high",
            )
        )

    pca = quant_signals.get("surfacePca")
    if isinstance(pca, dict) and pca.get("available") and pca.get("regimeShift"):
        factor = str(pca.get("dominantFactor") or "Surface")
        out.active_signals.append(
            ActiveSignal(
                f"IV surface PCA regime shift — {factor} factor outlier (|z| ≥ 2)",
                "warn",
                7,
                "vol:pca-shift",
            )
        )

    mrw = quant_signals.get("marginReliefWings")
    if isinstance(mrw, dict) and mrw.get("available") and mrw.get("active"):
        out.active_signals.append(
            ActiveSignal(
                str(mrw.get("summary") or "Probable SPAN margin-relief tail-wing buying"),
                "info",
                10,
                "risk:margin-relief-wings",
            )
        )

    vsw = quant_signals.get("varSwapStrip")
    if isinstance(vsw, dict) and vsw.get("available") and vsw.get("active"):
        out.active_signals.append(
            ActiveSignal(
                str(vsw.get("summary") or "Uniform OTM wing demand (variance-swap strip proxy)"),
                "info",
                10,
                "flow:varswap-strip",
            )
        )

    arb = quant_signals.get("staticArbitrage")
    if isinstance(arb, dict) and arb.get("available") and arb.get("status") == "Arbitrage Flag":
        out.active_signals.append(
            ActiveSignal(
                f"Static arb flag: {arb.get('butterflyCount', 0)} butterfly / {arb.get('calendarCount', 0)} calendar inversion(s)",
                "info",
                11,
                "vol:surface-arb",
            )
        )

    ps = quant_signals.get("physicalSettlement")
    if isinstance(ps, dict) and ps.get("available") and ps.get("active"):
        sev = "warn" if ps.get("severity") in {"critical", "high"} else "info"
        prio = 2 if ps.get("severity") == "critical" else (4 if ps.get("severity") == "high" else 9)
        out.active_signals.append(
            ActiveSignal(
                str(ps.get("summary") or "Stock physical settlement week active"),
                sev,
                prio,
                "expiry:physical-settlement",
            )
        )

    mig = quant_signals.get("oiMigration")
    if isinstance(mig, dict) and mig.get("available"):
        window_min = mig.get("windowMinutes") or 15
        call_mig = mig.get("call")
        if isinstance(call_mig, dict) and call_mig.get("direction") == "UP":
            out.active_signals.append(
                ActiveSignal(
                    f"Call wall migrating up ({window_min}m): {call_mig.get('fromStrike')}→{call_mig.get('toStrike')} — old resistance compromised",
                    "warn",
                    6,
                    "oi:wall-migration-call",
                )
            )
        put_mig = mig.get("put")
        if isinstance(put_mig, dict) and put_mig.get("direction") == "DOWN":
            out.active_signals.append(
                ActiveSignal(
                    f"Put wall migrating down ({window_min}m): {put_mig.get('fromStrike')}→{put_mig.get('toStrike')} — old support compromised",
                    "warn",
                    6,
                    "oi:wall-migration-put",
                )
            )

    ev = quant_signals.get("upcomingEvents")
    if isinstance(ev, dict) and ev.get("available") and ev.get("active"):
        out.active_signals.append(
            ActiveSignal(
                str(ev.get("summary") or "Upcoming macro/earnings event — elevated Vega crush risk"),
                "warn",
                3,
                "event:upcoming-vega-crush",
            )
        )

    fii_sent = quant_signals.get("fiiDiiSentiment")
    if isinstance(fii_sent, dict) and fii_sent:
        fii_fut = fii_sent.get("fii_index_fut_net")
        pro_fut = fii_sent.get("pro_index_fut_net")
        fii_put = fii_sent.get("fii_opt_index_put_net")
        retail_put = fii_sent.get("retail_opt_index_put_net")
        src_date = str(fii_sent.get("source_date") or "").strip()
        date_tag = f" ({src_date})" if src_date else ""
        bias_up = str(out.bias or "").strip().upper()

        if isinstance(fii_fut, (int, float)) and isinstance(pro_fut, (int, float)):
            if bias_up == "BULLISH" and fii_fut <= -50_000 and pro_fut <= 0:
                out.active_signals.append(
                    ActiveSignal(
                        f"Participant divergence{date_tag}: chain leans bullish while FII idx fut net {int(fii_fut):+,} & Pro {int(pro_fut):+,}",
                        "warn",
                        6,
                        "fii:participant-divergence",
                    )
                )
            elif bias_up == "BEARISH" and fii_fut >= 50_000 and pro_fut >= 0:
                out.active_signals.append(
                    ActiveSignal(
                        f"Participant divergence{date_tag}: chain leans bearish while FII idx fut net {int(fii_fut):+,} & Pro {int(pro_fut):+,}",
                        "warn",
                        6,
                        "fii:participant-divergence",
                    )
                )

        if (
            isinstance(retail_put, (int, float))
            and isinstance(fii_put, (int, float))
            and retail_put <= -100_000
            and fii_put >= 100_000
        ):
            out.active_signals.append(
                ActiveSignal(
                    f"Retail trap watch{date_tag}: Client net short {int(abs(retail_put)):,} idx puts vs FII net long {int(fii_put):,} — verify put walls before trusting support",
                    "info",
                    9,
                    "fii:retail-trap-watch",
                )
            )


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
        df_clean = getattr(er, "df_clean", None)
        chain_provider = str(
            getattr(df_clean, "attrs", {}).get("data_provider", "")
            or getattr(getattr(er, "master", None), "attrs", {}).get("data_provider", "")
            or ""
        )
        chain_quality = assess_chain_quality(df_clean, spot)
        # Never feed a parity-broken spot print into minute-close history; it
        # would poison RSI, momentum, and intraday reversal clamps.
        spot_rsi = (
            update_spot_rsi(symbol, spot, out.decision_timestamp, provider=chain_provider)
            if chain_quality["parity_ok"]
            else None
        )
        oversold_support = evaluate_oversold_oi_support(
            rsi=spot_rsi,
            spot=spot,
            pe_wall=pe_wall,
            master=getattr(er, "master", None),
            fut_signal=fut_signal,
            strike_step=strike_step,
        )

        # ── Sub-scores  (all in [-1, +1]; positive = bullish) ─────────────────
        eff_pcr, pcr_flow_meta = effective_pcr(total_pcr, getattr(er, "master", None))
        pcr_score  = score_pcr(eff_pcr)
        bias_score = score_atm_bias_basket(
            getattr(er, "master", None), spot, strike_step, bias_str
        )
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
                capital_summary.get(
                    "directional_capital_flow",
                    capital_summary["net_capital_flow"],
                ),
                total_premium_locked,
            )
            if capital_flow_available else 0.0
        )

        score_walls(ce_wall, pe_wall, spot, atm, strike_step, out)
        prune_redundant_trap_signals(out, getattr(er, "trap_warn", ""))

        # ── Short-horizon move observation ────────────────────────────────────
        # Use the same provider- and expiry-scoped history as OI velocity,
        # querying the 5-minute window for 5-15m momentum confirmation.
        # Prefer oi_history_snapshot (df_clean with StrikePrice/CE_OI/PE_OI)
        # before falling back to master (lowercase schema).
        short_oi_df = None
        if vel_df is not None and not getattr(vel_df, "empty", True):
            # build_engine_result() already queried the provider/expiry-scoped
            # OI history for 5/15/30-minute windows. Reuse its 5-minute slice
            # for the horizon verdict so it shares the same provider boundary
            # and does not scan/build the same history DataFrame a second time.
            if "window" in getattr(vel_df, "columns", ()):
                short_oi_df = vel_df[vel_df["window"] == 5]
            else:
                short_oi_df = vel_df
        else:
            # Compatibility path for callers that construct EngineResult
            # without the precomputed velocity frame.
            oi_chain = getattr(er, "oi_history_snapshot", None)
            if oi_chain is None or getattr(oi_chain, "empty", True):
                oi_chain = getattr(er, "master", None)
            oi_provider = str(
                getattr(getattr(er, "df_clean", None), "attrs", {}).get("data_provider", "")
                or getattr(oi_chain, "attrs", {}).get("data_provider", "")
            )
            if not oi_provider and oi_chain is not None and "Provider" in getattr(oi_chain, "columns", ()):
                provider_rows = oi_chain["Provider"].dropna()
                if not provider_rows.empty:
                    oi_provider = str(provider_rows.iloc[-1])
            try:
                short_oi_df = get_oi_velocity(
                    oi_chain, symbol, expiry, windows=(5,), lot_size=lot_size,
                    provider=oi_provider,
                ) if oi_chain is not None else None
            except Exception as exc:
                # Short-horizon OI is optional evidence. A history-store/schema
                # issue must not degrade the entire DecisionResult or drop the
                # visible short-horizon panel.
                logger.warning("Short-horizon OI history unavailable (%s)", exc)
                short_oi_df = None
        short_oi_score = 0.0
        short_oi_available = short_oi_df is not None and not short_oi_df.empty
        short_oi_age = None
        short_oi_legs = 0
        if short_oi_available:
            # EngineResult callers and tests may supply a precomputed velocity
            # frame without history metadata. Keep the evidence usable while
            # leaving its age unknown instead of raising on an optional column.
            if "actual_age_min" in short_oi_df.columns:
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
                    # PE writing (+put_build) is bullish support; CE writing
                    # (+call_build) is bearish resistance (matches score_oi_velocity).
                    short_oi_score = max(-1.0, min(1.0, (put_build - call_build) / total_oi / 0.01))
            else:
                short_oi_available = False

        near_term_move = recent_momentum_pct(symbol, T.MOMENTUM_LOOKBACK_MIN)
        out.short_horizon = detect_short_horizon(
            symbol,
            oi_score=short_oi_score if short_oi_available else 0.0,
            fut_score=fut_score,
            fut_ltp=getattr(er, "fut_ltp", 0.0),
            fut_vwap=getattr(er, "fut_vwap", 0.0),
        )
        out.short_horizon["oscillatingRange"] = analyze_oscillating_range(symbol)
        emit_repeated_range_signal(out, out.short_horizon["oscillatingRange"])
        coi_breakout = detect_coi_breakout(
            vel_df=vel_df,
            spot=spot,
            strike_step=strike_step,
            fut_ltp=float(getattr(er, "fut_ltp", 0.0) or 0.0),
            fut_vwap=float(getattr(er, "fut_vwap", 0.0) or 0.0),
            near_term_move_pct=near_term_move,
            session_move_pct=float(getattr(er, "spot_chg_pct", 0.0) or 0.0),
        )
        out.short_horizon["coiBreakout"] = coi_breakout
        emit_coi_breakout_signal(out, coi_breakout)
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
            "oi_velocity": has_oi_price_evidence(vel_df),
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
        required = {"pcr", "engine_bias", "futures"}
        if max_pain_active:
            required.add("max_pain")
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
        if not chain_quality["healthy"]:
            if "chain_quality" not in out.missing_inputs:
                out.missing_inputs = [*out.missing_inputs, "chain_quality"]
            critical_missing = True
            out.active_signals.append(
                ActiveSignal(
                    chain_quality["summary"],
                    "warn",
                    15,
                    "data:chain-quality",
                )
            )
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
            emit_conflict_signal(out)

        # ── Composite score (normalized over available active evidence) ───────
        composite = evidence["composite"]

        emit_oversold_support_signal(out, oversold_support, spot_rsi)
        out.verdicts["oversoldOiSupport"] = oversold_support

        # A moderate/strong call against an established move needs explicit
        # momentum alignment. Complementary guards:
        #  (a) whole-session move from the day's open (spot_chg_pct) — a
        #      coarse "don't fight a trending day" check;
        #  (b) near-term 5-minute move (recent_momentum_pct);
        #  (c) 15-minute sustained move (extended_move) — catches steady
        #      multi-minute climbs that stay just under the 5m cutoff;
        #  (d) intraday reversal from session low/high while holding near
        #      the new extreme — catches strong recoveries after an early gap/drop.
        # Any firing fails closed to WEAK / WAIT rather than recommending a
        # moderate/strong countertrend call.
        spot_move = float(getattr(er, "spot_chg_pct", 0.0) or 0.0)
        extended_move = recent_momentum_pct(symbol, T.MOMENTUM_EXTENDED_LOOKBACK_MIN)
        extremes = intraday_extreme_moves(symbol)
        intraday_reversal = None
        if extremes is not None:
            rally = extremes["rallyFromLowPct"]
            drop = extremes["dropFromHighPct"]
            if (
                rally >= T.INTRADAY_REVERSAL_PCT
                and abs(drop) <= T.INTRADAY_EXTREME_PULLBACK_MAX_PCT
            ):
                intraday_reversal = rally
            elif (
                drop <= -T.INTRADAY_REVERSAL_PCT
                and rally <= T.INTRADAY_EXTREME_PULLBACK_MAX_PCT
            ):
                intraday_reversal = drop

        session_countertrend = (
            (spot_move <= -0.25 and composite > 0.15) or
            (spot_move >= 0.25 and composite < -0.15)
        )
        near_term_countertrend = (
            near_term_move is not None and
            ((near_term_move <= -T.MOMENTUM_COUNTERTREND_PCT and composite > 0.15) or
             (near_term_move >= T.MOMENTUM_COUNTERTREND_PCT and composite < -0.15))
        )
        extended_countertrend = (
            extended_move is not None and
            ((extended_move <= -T.MOMENTUM_EXTENDED_PCT and composite > 0.15) or
             (extended_move >= T.MOMENTUM_EXTENDED_PCT and composite < -0.15))
        )
        intraday_countertrend = (
            intraday_reversal is not None and
            ((intraday_reversal <= -T.INTRADAY_REVERSAL_PCT and composite > 0.15) or
             (intraday_reversal >= T.INTRADAY_REVERSAL_PCT and composite < -0.15))
        )
        if (
            session_countertrend
            or near_term_countertrend
            or extended_countertrend
            or intraday_countertrend
        ):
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
            extended_move_pct=extended_move,
            extended_threshold=T.MOMENTUM_EXTENDED_PCT,
            intraday_reversal_pct=intraday_reversal,
            intraday_reversal_threshold=T.INTRADAY_REVERSAL_PCT,
        )
        out.price_action_confirmation = price_action
        emit_price_action_signal(out, price_action)

        volume_price = _volume_price_confirmation(
            chain_rows=getattr(er, "chain_rows", None),
            spot=spot,
            strike_step=strike_step,
            session_move_pct=spot_move,
        )
        out.volume_price_confirmation = volume_price
        emit_volume_price_signal(out, volume_price)

        sustained_volume = _SUSTAINED_VOL_TRACKER.update_and_detect(
            symbol=symbol,
            expiry=getattr(er, "expiry", ""),
            chain_rows=getattr(er, "chain_rows", None),
            spot=spot,
            strike_step=strike_step,
        )
        emit_sustained_volume_signals(out, sustained_volume)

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
            "pcr_flow":   pcr_flow_meta,
            "bias_score": round(bias_score, 3),
            "fut_score":  round(fut_score,  3),
            "mp_score":   round(mp_score,   3),
            "oi_score":   round(oi_score,   3),
            "sm_score":   round(sm_score,   3),
            "oversold_oi_support": oversold_support,
            "vol_oi_available": bool(vol_oi_ratios),
            "chain_quality": chain_quality,
            "composite":  round(composite,  3),
            "conflict":   conflict,
            "vix_tag":    vix_tag,
            "evidence_coverage": out.evidence_coverage,
            "missing_inputs": out.missing_inputs,
            "spot_move_session_pct": round(spot_move, 3),
            "spot_move_near_term_pct": near_term_move,
            "spot_move_15m_pct": extended_move,
            "intraday_reversal_pct": intraday_reversal,
            "session_countertrend_clamp": session_countertrend,
            "near_term_countertrend_clamp": near_term_countertrend,
            "extended_countertrend_clamp": extended_countertrend,
            "intraday_countertrend_clamp": intraday_countertrend,
            "price_action_confirmation": price_action,
            "volume_price_confirmation": volume_price,
            "sustained_volume": sustained_volume,
        }

        # ── Top-line derivation ───────────────────────────────────────────────
        out.bias, out.bias_strength = derive_bias(composite, conflict)
        out.confidence = compute_confidence(
            composite, conflict, vix_tag, pos, neg, dte, pcr_score, oi_score, sm_score,
            evidence_coverage=out.evidence_coverage / 100.0,
            critical_inputs_missing=critical_missing)
        base_confidence = out.confidence
        confidence_cap = 35 if critical_missing else 40 if conflict else 95
        out.confidence = max(0, min(confidence_cap, 40 if conflict else 95,
            base_confidence + price_action["confidenceAdjustment"]
            + volume_price["confidenceAdjustment"]))

        # Canonical confidence provenance, including the separate
        # price-action and volume/price adjustments applied after the base.
        out.confidence_version = "v1"
        out.confidence_basis = {
            "composite": round(composite, 3),
            "evidenceCoverage": out.evidence_coverage,
            "conflict": conflict,
            "criticalInputsMissing": critical_missing,
            "baseConfidence": base_confidence,
            "confidenceCap": min(confidence_cap, 40 if conflict else 95),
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

        unusual_activity = detect_unusual_vol_oi(vol_oi_ratios)
        out._debug["unusual_activity"] = unusual_activity
        if unusual_activity:
            top = unusual_activity[0]
            out.active_signals.append(
                ActiveSignal(
                    f"Unusual {top['type']} Vol/OI at {top['strike']:g} ({top['ratio']:.1f}×, vol {top['volume']:,})",
                    "info",
                    10,
                    "flow:unusual-vol-oi",
                )
            )

        quant_signals = getattr(er, "quant_signals", None) or ctx_dict.get("quant_signals") or {}
        if isinstance(quant_signals, dict):
            if "oiMigration" not in quant_signals:
                oi_mig = getattr(er, "oi_migration", None) or ctx_dict.get("oi_migration")
                if isinstance(oi_mig, dict):
                    quant_signals = {**quant_signals, "oiMigration": oi_mig}
            emit_quant_advisory_signals(out, quant_signals)

        churn_strikes = detect_vol_oi_churn(getattr(er, "chain_rows", None))
        out._debug["churn_strikes"] = churn_strikes
        if churn_strikes:
            top_churn = churn_strikes[0]
            out.active_signals.append(
                ActiveSignal(
                    f"Churn alert: {top_churn['type']} {top_churn['strike']:g} Vol/OI {top_churn['volOiRatio']:.1f}× with only {top_churn['oiChgPct']:.1f}% ΔOI (scalper turnover)",
                    "info",
                    11,
                    "flow:vol-oi-churn",
                )
            )

        out.pre_trade_checklist = build_pre_trade_checklist(
            bias=out.bias,
            action_type=out.action_type,
            price_action=out.price_action_confirmation,
            coi_breakout=coi_breakout,
            oi_migration=getattr(er, "oi_migration", None) or ctx_dict.get("oi_migration"),
            oi_score=oi_score,
            market_regime=getattr(er, "market_regime", None),
            fut_signal=fut_signal,
            iv_premium_context=getattr(er, "iv_premium_context", None) or ctx_dict.get("iv_premium_context"),
            iv_rank=iv_rank,
            iv_percentile=getattr(er, "iv_percentile", None),
            india_vix_chg_pct=getattr(er, "india_vix_chg_pct", None),
        )

        auto_legs = (out.auto_strategy or {}).get("legs") or []
        illiquid_legs = [
            f"{lg.get('strike')}{lg.get('type')}"
            for lg in auto_legs
            if isinstance(lg, dict) and float(lg.get("ltp") or 0.0) <= 0.15
        ]
        if illiquid_legs:
            leg_note = f"Low-premium/illiquid leg(s): {', '.join(illiquid_legs)} — verify bid/ask before trading"
            out.active_signals.append(
                ActiveSignal(leg_note, "warn", 11, "strategy:illiquid-leg")
            )
        else:
            leg_note = ""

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
        if leg_note:
            caution_reasons.append(leg_note)
        out.execute_recommended = not caution_reasons
        out.strategy_caution = " · ".join(caution_reasons)

        # ── Verdicts (supporting detail) ──────────────────────────────────────
        verdict_pcr(total_pcr, oi_chg_pcr, out, effective_pcr=eff_pcr)
        verdict_iv(base_iv, iv_rank, out, iv_percentile=getattr(er, "iv_percentile", None))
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
