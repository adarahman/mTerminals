"""Sub-signal scorers, verdict text builders, and the trap detector.

Split out of decision_engine.py's DecisionEngine class (Step: decision/
package split). Pure move — every function here was a `self._foo(...)`
method that only used `self` to call sibling methods or read the
`_VOL_CONFIRM_*` class constants, never actual instance state (a fresh
DecisionEngine() is created every tick, so there was never any state to
carry between calls anyway). Converted to plain module-level functions;
no scoring logic, thresholds, or output changed.
"""

from __future__ import annotations
import math
import time
from collections import deque
from datetime import datetime, time as dt_time
from zoneinfo import ZoneInfo

import pandas as pd

from storage.caches import RollingWindow
from oi.pricing import DEFAULT_BASE_IV
from analytics.oversold_oi_support import has_sustained_close_above

from core.domain import ActiveSignal, DecisionResult
from decision.types import T
from decision.basic_scores import classify_oi_flow_direction, score_engine_bias, score_pcr

_IST = ZoneInfo("Asia/Kolkata")

# DecisionEngine.evaluate() runs on a fresh DecisionEngine() instance every
# tick (see mTerminals_json.export_dashboard_json()), so per-instance state
# never survives between polls. India VIX is a single market-wide reading
# regardless of symbol/expiry, so one process-level history is correct even
# though server/app.py runs one process per --symbol.
_VIX_HISTORY = RollingWindow(max_age_seconds=T.IV_CRUSH_MAX_AGE_SECONDS)

# ── Volume confirmation constants ─────────────────────────────────────────
# Vol/OI ratio thresholds — classify conviction level behind an OI move.
# A high ratio means many contracts traded relative to open interest:
# strong conviction (new money, not just rollover).
_VOL_CONFIRM_STRONG   = 1.0    # vol/OI ≥ 1.0 → full conviction  (multiplier 1.3)
_VOL_CONFIRM_MODERATE = 0.30   # vol/OI ≥ 0.3 → confirmed         (multiplier 1.15)
_VOL_CONFIRM_WEAK     = 0.05   # vol/OI ≥ 0.05 → marginal          (multiplier 1.0)
# Below _VOL_CONFIRM_WEAK → price-only adjustment, penalise conviction (×0.75)

# Initial capital-flow cutoffs; validate against backtests before tuning.
_CAPITAL_FLOW_NOISE_RATIO = 0.02
_CAPITAL_FLOW_FULL_SCORE_RATIO = 0.10


def _vol_multiplier(vol_oi: float) -> float:
    """Convert a vol/OI ratio into a [0.75 – 1.30] conviction multiplier."""
    if vol_oi >= _VOL_CONFIRM_STRONG:
        return 1.30
    if vol_oi >= _VOL_CONFIRM_MODERATE:
        return 1.15
    if vol_oi >= _VOL_CONFIRM_WEAK:
        return 1.00
    return 0.75   # OI moved but almost no volume → likely roll / adjustment


def score_capital_flow(
    net_capital_flow: float,
    total_premium_locked: float,
    *,
    noise_ratio: float = _CAPITAL_FLOW_NOISE_RATIO,
    full_score_ratio: float = _CAPITAL_FLOW_FULL_SCORE_RATIO,
) -> float:
    """Normalize net option capital flow against chain premium, with a noise band."""
    if total_premium_locked <= 0:
        return 0.0

    flow_ratio = net_capital_flow / total_premium_locked
    magnitude = abs(flow_ratio)
    noise_ratio = max(0.0, float(noise_ratio))
    full_score_ratio = max(noise_ratio + 1e-12, float(full_score_ratio))
    if magnitude <= noise_ratio:
        return 0.0

    # The deadband keeps small session changes from adding noise.
    strength = min(
        1.0,
        (magnitude - noise_ratio)
        / (full_score_ratio - noise_ratio),
    )
    return strength if flow_ratio > 0 else -strength


def _normalize_fut_signal(fut_signal: str | None) -> str:
    """Normalize regime labels such as 'Long Build-up' and 'Long Buildup'."""
    return " ".join(str(fut_signal or "").lower().replace("-", "").split())


def score_futures(fut_signal: str, basis: float) -> float:
    """Long buildup / Short covering → bullish; Short buildup / Long unwinding → bearish"""
    sig = _normalize_fut_signal(fut_signal)
    if   "long buildup"     in sig: score =  0.80
    elif "short covering"   in sig: score =  0.60
    elif "short buildup"    in sig: score = -0.80
    elif "long unwinding"   in sig: score = -0.60
    else:                           score =  0.0
    # Basis premium/discount may confirm a real Price x OI regime, but must
    # never manufacture direction when that regime is neutral/indeterminate.
    if score != 0.0:
        if   basis > 30:  score = min( 1.0, score + 0.10)
        elif basis < -30: score = max(-1.0, score - 0.10)
    return score


def score_vix(vix: float, out: DecisionResult) -> str:
    if vix <= 0:
        out.verdicts["vix"] = "VIX unavailable"
        return "NORMAL"

    if vix < T.VIX_LOW:
        tag = "LOW"
        out.verdicts["vix"] = (f"{vix:.1f} — Complacency zone · "
                               f"premium sellers have structural edge")
        out.active_signals.append(ActiveSignal(
            f"VIX {vix:.1f} (low) — sell-premium regime: straddle / strangle edge",
            "ok", 5, "vix:low"))

    elif vix < T.VIX_NORMAL:
        tag = "NORMAL"
        out.verdicts["vix"] = f"{vix:.1f} — Normal · no vol regime edge"

    elif vix < T.VIX_HIGH:
        tag = "HIGH"
        out.verdicts["vix"] = (f"{vix:.1f} — Elevated fear · "
                               f"reduce naked short gamma; use spreads")
        out.active_signals.append(ActiveSignal(
            f"VIX {vix:.1f} (elevated) — hedge before selling premium",
            "warn", 4, "vix:elevated"))

    elif vix < T.VIX_PANIC:
        tag = "VERY_HIGH"
        out.verdicts["vix"] = (f"{vix:.1f} — High fear · "
                               f"spreads only; no naked positions")
        out.active_signals.append(ActiveSignal(
            f"VIX {vix:.1f} — high vol · use defined-risk spreads only",
            "warn", 3, "vix:high"))

    else:
        tag = "PANIC"
        out.verdicts["vix"] = (f"{vix:.1f} — PANIC · "
                               f"long vol only; avoid all short-premium")
        out.active_signals.append(ActiveSignal(
            f"VIX {vix:.1f} PANIC — buy straddle / strangle; no short gamma",
            "warn", 1, "vix:panic"))

    return tag


def score_iv_crush(vix: float, fut_signal: str, out: DecisionResult) -> None:
    """
    Fires fast when VIX drops sharply from its recent peak while OI
    suggests positions are still open (buildup) rather than being
    unwound — the pattern that causes Vega losses to eat a
    correctly-directioned Delta gain right after an event.

    History is a RollingWindow (see _VIX_HISTORY above), module-level
    since a fresh DecisionEngine() is created every tick — instance
    state would never persist between polls otherwise.
    """
    if vix <= 0:
        return

    now = time.time()
    _VIX_HISTORY.append(now, vix)  # prunes anything older than
                                    # T.IV_CRUSH_MAX_AGE_SECONDS internally

    # Recent peak = highest VIX reading within the crush window,
    # excluding the current reading itself.
    window_start = now - T.IV_CRUSH_WINDOW_SECONDS
    recent = _VIX_HISTORY.values_since(window_start, before=now)
    if not recent:
        return

    peak = max(recent)
    if peak <= 0:
        return

    pct_drop = (peak - vix) / peak * 100.0
    if pct_drop < T.IV_CRUSH_PCT:
        return

    # "Positions still open" proxy — buildup signals mean traders are
    # still holding/adding, which is exactly when a Vega crush bites
    # hardest. Unwinding/covering means the position's already closing,
    # so the crush is less of a live risk.
    sig = _normalize_fut_signal(fut_signal)
    still_open = "buildup" in sig

    severity = "warn" if still_open else "info"
    open_note = "positions open — Vega loss risks offsetting Delta" \
                if still_open else "positions already unwinding"
    out.active_signals.append(ActiveSignal(
        f"IV crush: VIX {peak:.1f} → {vix:.1f} (-{pct_drop:.1f}% in "
        f"{T.IV_CRUSH_WINDOW_SECONDS//60}m) — {open_note}",
        severity, 0 if still_open else 6, "vix:iv-crush"))


def score_max_pain(spot, max_pain, dist, dte, atm_theta,
                    out: DecisionResult) -> float:
    """
    Spot > max_pain → gravity is BEARISH (pulls down).
    Spot < max_pain → gravity is BULLISH (pulls up).
    Returns score in [-1, +1].
    """
    if max_pain <= 0:
        out.verdicts["maxPain"] = "Not computed"
        return 0.0

    # Max Pain is a contextual expiry estimate, not a reliable standalone
    # directional predictor. Outside the final two sessions it contributes
    # no direction; near expiry its influence is deliberately capped.
    if dte > 2:
        out.verdicts["maxPain"] = f"₹{max_pain:,.0f} — context only ({dte}d to expiry)"
        return 0.0

    gap  = spot - max_pain          # positive = spot above pain
    direction = "above" if gap > 0 else "below"

    if dist < T.MP_PIN:
        out.verdicts["maxPain"] = (f"₹{max_pain:,.0f} — Spot pinned "
                                   f"(₹{dist:.0f} away) · expiry pin likely")
        out.active_signals.append(ActiveSignal(
            f"Spot within ₹{dist:.0f} of Max Pain ₹{max_pain:,.0f} — pin risk high",
            "info", 10, "max-pain:pin"))
        return 0.0

    elif dist < T.MP_GRAVITY:
        out.verdicts["maxPain"] = (f"₹{max_pain:,.0f} — Spot ₹{dist:.0f} {direction} · "
                                   f"mild mean-reversion pressure")
        raw = (-gap / T.MP_GRAVITY) * 0.25   # negative = above pain = mild bearish pull
        return max(-0.25, min(0.25, raw))

    else:
        severity = "warn" if dist > 150 else "info"
        out.verdicts["maxPain"] = (f"₹{max_pain:,.0f} — Spot ₹{dist:.0f} {direction} · "
                                   f"strong gravity toward ₹{max_pain:,.0f}")
        out.active_signals.append(ActiveSignal(
            f"Spot ₹{dist:.0f} {direction} Max Pain — strong reversion before expiry",
            severity, 8, "max-pain:gravity"))
        raw = (-gap / (dist + 1e-9)) * 0.50
        return max(-0.50, min(0.50, raw))


def has_oi_price_evidence(vel_df, window: int = 5) -> bool:
    """Whether the selected window has usable option price changes."""
    if vel_df is None or vel_df.empty:
        return False
    rows = vel_df[vel_df["window"] == window] if "window" in vel_df.columns else vel_df
    columns = [c for c in ("ceLTPChangePct", "peLTPChangePct") if c in rows.columns]
    return any(math.isfinite(float(value)) for column in columns
               for value in pd.to_numeric(rows[column], errors="coerce").dropna())


def score_oi_velocity(vel_df, spot: float, step: int,
                       out: DecisionResult,
                       vol_oi_ratios: dict | None = None,
                       window: int = 5,
                       mild_threshold: float | None = None,
                       active_strikes_only: bool = False) -> float:
    """
    vel_df is oi_analysis.get_oi_velocity()'s actual output: one row per
    strike PER WINDOW (5/15/30 min by default), columns window/strike/
    ceNow/ceDOI/ceLTP/peNow/peDOI/peLTP/signal/actual_age_min.

    FIX (was silently no-op): this used to read row.get("Strike")/
    row.get("CE_OI_Delta")/row.get("IsATM") — columns that don't exist on
    that output (wrong case, wrong names, and no per-window filter at
    all). Every .get() call fell through to its default, so ce_doi/pe_doi
    were always 0 for every row and this function always returned 0.0 —
    the OI-velocity sub-score never actually contributed to the composite
    decision score. `window` selects which of the 5/15/30-min slices to
    score (default 5, the most responsive to "writing right now").
    IsATM never existed on the real data either; is_atm is now computed
    locally from strike/spot/step, matching the proximity weighting
    already done below.

    Per-strike normalised score:
        CE writing → resistance building → BEARISH (–)
        PE writing → support building   → BULLISH (+)

    Volume confirmation (new):
        Each strike's OI-delta contribution is multiplied by a vol/OI
        conviction factor derived from vol_oi_ratios (from engine.py's
        _build_vol_oi_ratios). Writing +5 000 OI with 50 000 vol (ratio=10)
        is far more meaningful than the same OI move with 500 vol (ratio=0.1).
    """
    if vel_df is None or vel_df.empty:
        return 0.0

    wdf = vel_df[vel_df["window"] == window] if "window" in vel_df.columns else vel_df
    if wdf.empty:
        return 0.0

    vol_map = vol_oi_ratios or {}
    mild_threshold = T.OI_VEL_MILD if mild_threshold is None else max(0.0, float(mild_threshold))
    annotations = {}
    strike_scores: list[float] = []
    velocity_signal_candidates: list[tuple[float, str, ActiveSignal]] = []

    for _, row in wdf.iterrows():
        strike = int(row.get("strike", 0))
        ce_oi  = float(row.get("ceNow", 0) or 0)
        pe_oi  = float(row.get("peNow", 0) or 0)
        ce_doi = float(row.get("ceDOI", 0) or 0)
        pe_doi = float(row.get("peDOI", 0) or 0)
        is_atm = abs(strike - spot) <= step if step > 0 else False

        ce_pct = ce_doi / ce_oi if ce_oi > 0 else 0.0
        pe_pct = pe_doi / pe_oi if pe_oi > 0 else 0.0

        # ── Volume confirmation look-up (graceful: defaults to 1.0 if absent) ─
        vol_entry  = vol_map.get(str(strike), {})
        ce_vol_oi  = float(vol_entry.get("ce", 0.0))
        pe_vol_oi  = float(vol_entry.get("pe", 0.0))
        ce_vol_mul = _vol_multiplier(ce_vol_oi)
        pe_vol_mul = _vol_multiplier(pe_vol_oi)
        ce_vol_abs = int(vol_entry.get("ce_vol", 0))
        pe_vol_abs = int(vol_entry.get("pe_vol", 0))

        ce_ltp_chg = row.get("ceLTPChangePct")
        pe_ltp_chg = row.get("peLTPChangePct")
        annotations[str(strike)] = {
            "ce": _vel_verdict(ce_doi, ce_pct, "CE", ce_ltp_chg),
            "pe": _vel_verdict(pe_doi, pe_pct, "PE", pe_ltp_chg),
            "ceVolOI": round(ce_vol_oi, 3),
            "peVolOI": round(pe_vol_oi, 3),
        }

        s_score = 0.0
        atm_tag = " [ATM]" if is_atm else ""

        for otype, doi, pct, ltp_chg, vol_mul, vol_oi_r, vol_abs, has_vol in [
            ("CE", ce_doi, ce_pct, ce_ltp_chg, ce_vol_mul, ce_vol_oi, ce_vol_abs, "ce_vol" in vol_entry),
            ("PE", pe_doi, pe_pct, pe_ltp_chg, pe_vol_mul, pe_vol_oi, pe_vol_abs, "pe_vol" in vol_entry),
        ]:
            strength = abs(pct)
            if strength < mild_threshold:
                continue

            # When volume data is present and below the minimum floor, treat it
            # as low-conviction (no ActiveSignal alert) so illiquid strikes
            # like vol=209 cannot trigger "high conviction" alerts off small OI.
            below_min_volume = has_vol and vol_abs < T.OI_VEL_MIN_VOLUME
            if below_min_volume:
                vol_mul = min(vol_mul, 0.75)

            # Weight by distance-from-ATM: ATM strikes score full weight
            dist_steps = abs(strike - spot) / step if step > 0 else 1
            proximity_wt = max(0.3, 1.0 - dist_steps * 0.15)

            action, dir_mul, impl, sev = classify_oi_flow_direction(otype, doi, ltp_chg)
            if action == "Unknown":
                continue
            contrib = dir_mul * strength * proximity_wt * vol_mul

            s_score += contrib

            if strength >= T.OI_VEL_MODERATE and not below_min_volume:
                # Enrich signal text with volume context when available
                vol_tag = ""
                if vol_oi_r >= _VOL_CONFIRM_STRONG:
                    vol_tag = f" · vol {vol_abs:,} (high conviction)"
                elif vol_oi_r >= _VOL_CONFIRM_MODERATE:
                    vol_tag = f" · vol {vol_abs:,} (confirmed)"
                elif vol_oi_r > 0 and vol_oi_r < _VOL_CONFIRM_WEAK:
                    vol_tag = f" · low vol {vol_abs:,} (weak conviction)"
                action_slug = action.lower().replace(" ", "-")
                velocity_signal_candidates.append((
                    # Rank the visible signal grid by the same
                    # volume-adjusted contribution that drives the score.
                    # Raw strength alone could promote a low-volume strike
                    # above a more reliable observation.
                    abs(contrib),
                    otype,
                    ActiveSignal(
                        f"{otype} {action} at {strike}{atm_tag} ({pct:+.0%})"
                        f" — {impl}{vol_tag}",
                        sev, 99,
                        f"oi-velocity:{otype.lower()}:{strike}:{action_slug}"),
                ))

        if not active_strikes_only or max(abs(ce_pct), abs(pe_pct)) >= mild_threshold:
            strike_scores.append(max(-1.0, min(1.0, s_score)))

    # Keep only the top 4 strongest near-ATM strike velocity observations
    # (capped at 2 per side first so both CE and PE pressure remain visible)
    # instead of flooding Active Signals with every moving strike in the chain.
    if velocity_signal_candidates:
        ranked = sorted(velocity_signal_candidates, key=lambda item: item[0], reverse=True)
        selected: list[ActiveSignal] = []
        selected_ids: set[str] = set()
        side_counts = {"CE": 0, "PE": 0}
        for _, otype, sig in ranked:
            if side_counts[otype] < 2:
                selected.append(sig)
                selected_ids.add(sig.signal_id)
                side_counts[otype] += 1
            if len(selected) >= 4:
                break
        if len(selected) < 4:
            for _, _, sig in ranked:
                if sig.signal_id not in selected_ids:
                    selected.append(sig)
                    selected_ids.add(sig.signal_id)
                if len(selected) >= 4:
                    break
        for priority, signal in enumerate(selected, start=15):
            signal.priority = priority
        out.active_signals.extend(selected)

    out.oi_annotations = annotations
    if not strike_scores:
        return 0.0
    # Average normalised per-strike scores
    return max(-1.0, min(1.0, sum(strike_scores) / len(strike_scores)))


def _vel_verdict(doi: float, pct: float, otype: str, ltp_chg_pct: float | None = None) -> str:
    if doi == 0:
        return "Unchanged"
    action, _, impl, _ = classify_oi_flow_direction(otype, doi, ltp_chg_pct)
    strength = ("aggressive" if abs(pct) > T.OI_VEL_STRONG
                else "moderate" if abs(pct) > T.OI_VEL_MODERATE
                else "mild")
    return f"{action} ({pct:+.0%}) · {strength} · {impl}"


def score_walls(ce_wall, pe_wall, spot, atm, step,
                 out: DecisionResult):
    ce_dist   = ce_wall - spot
    pe_dist   = spot - pe_wall
    range_pts = ce_wall - pe_wall

    # Verdicts — guard sign before hardcoding direction label
    if ce_dist >= 0:
        out.verdicts["ceWall"] = f"₹{ce_wall:,.0f} — {ce_dist:.0f}pts above spot"
    else:
        out.verdicts["ceWall"] = f"₹{ce_wall:,.0f} — {abs(ce_dist):.0f}pts BELOW spot (inverted wall)"

    if pe_dist >= 0:
        out.verdicts["peWall"] = f"₹{pe_wall:,.0f} — {pe_dist:.0f}pts below spot"
    else:
        out.verdicts["peWall"] = f"₹{pe_wall:,.0f} — {abs(pe_dist):.0f}pts ABOVE spot (inverted wall)"

    # Proximity signals — only fire when wall is on correct side
    if 0 < ce_dist <= step * 2:
        out.active_signals.append(ActiveSignal(
            f"CE wall ₹{ce_wall:,.0f} only {ce_dist:.0f}pts above — strong resistance cap",
            "warn", 12, "wall:ce"))

    if 0 < pe_dist <= step * 2:
        out.active_signals.append(ActiveSignal(
            f"PE wall ₹{pe_wall:,.0f} only {pe_dist:.0f}pts below — strong support floor",
            "ok", 12, "wall:pe"))

    # Iron condor — spot must be between walls, range >= 2 steps
    spot_is_trapped = (ce_wall > spot > pe_wall)
    if spot_is_trapped and 0 < range_pts <= step * 4 and range_pts >= step * 2:
        out.active_signals.append(ActiveSignal(
            f"Spot trapped CE ₹{ce_wall:,.0f} / PE ₹{pe_wall:,.0f} "
            f"({range_pts:.0f}pts) — iron condor zone", "info", 20, "wall:range"))


def score_smart_money(smart_money_top, spot: float, atm: float,
                       step: int, out: DecisionResult) -> float:
    """Keep turnover/OI ranking descriptive, never directional."""
    del smart_money_top, spot, atm, step, out
    # Turnover and OI do not reveal whether initiators bought or wrote the
    # option. Until aggressor-side/order-flow data is available this metric
    # must remain descriptive and must not contribute directional score.
    return 0.0


# ── Verdicts ──────────────────────────────────────────────────────────────

def verdict_pcr(
    pcr: float,
    oi_chg_pcr: float,
    out: DecisionResult,
    effective_pcr: float | None = None,
):
    eval_pcr = effective_pcr if effective_pcr is not None else pcr
    adjusted = effective_pcr is not None and abs(effective_pcr - pcr) >= 0.05
    label = f"{pcr:.2f} (adj {effective_pcr:.2f})" if adjusted else f"{pcr:.2f}"
    if eval_pcr >= T.PCR_BULL_EXTREME:
        v = f"{label} — Extreme bullish positioning · put writing / call buying dominant"
    elif eval_pcr >= T.PCR_BULL:
        v = f"{label} — Bullish OI lean · put writing / call buying supporting upside"
    elif eval_pcr <= T.PCR_BEAR_EXTREME:
        v = f"{label} — Extreme bearish positioning · call writing / put buying dominant"
    elif eval_pcr <= T.PCR_BEAR:
        v = f"{label} — Bearish OI lean · call writing / put buying capping upside"
    else:
        v = f"{label} — Balanced OI · no clear directional edge"
    out.verdicts["pcr"] = v

    if pcr >= T.PCR_CONTRARIAN_HIGH:
        out.verdicts["pcrContrarian"] = "Overbought — stretched put-heavy sentiment (contrarian caution)"
        out.active_signals.append(ActiveSignal(
            f"PCR {pcr:.2f} (≥{T.PCR_CONTRARIAN_HIGH:.2f}) — stretched sentiment · contrarian pullback risk",
            "info", 22, "pcr:contrarian-high"))
    elif 0 < pcr <= T.PCR_CONTRARIAN_LOW:
        out.verdicts["pcrContrarian"] = "Oversold — stretched call-heavy sentiment (contrarian bounce watch)"
        out.active_signals.append(ActiveSignal(
            f"PCR {pcr:.2f} (≤{T.PCR_CONTRARIAN_LOW:.2f}) — stretched sentiment · contrarian short-covering watch",
            "info", 22, "pcr:contrarian-low"))
    else:
        out.verdicts["pcrContrarian"] = "Normal"

    # Intraday drift signal
    if oi_chg_pcr > 0 and abs(oi_chg_pcr - pcr) > 0.25:
        drift = "rising (intraday put writing picking up)" if oi_chg_pcr > pcr \
                else "falling (intraday call writing picking up)"
        out.active_signals.append(ActiveSignal(
            f"Intraday PCR {oi_chg_pcr:.2f} vs total {pcr:.2f} — {drift}",
            "info", 25, "pcr:intraday-drift"))


def verdict_iv(
    base_iv: float,
    iv_rank: float,
    out: DecisionResult,
    iv_percentile: float | None = None,
):
    iv_pct = base_iv * 100
    if   iv_rank >= T.IV_EXTREME: regime = "Extreme · premium sellers have a strong structural edge"
    elif iv_rank >= T.IV_HIGH:    regime = "Elevated · credit strategies favoured"
    elif iv_rank >= T.IV_MID:     regime = "Moderate · spreads / mixed directional"
    elif iv_rank >= T.IV_LOW:     regime = "Low-moderate · debit or spreads"
    else:                          regime = "Low · buy options cheaply; avoid selling"
    out.verdicts["atmIV"]  = f"{iv_pct:.1f}% ATM IV"
    out.verdicts["ivRank"] = f"IV Rank {iv_rank:.0f} — {regime}"
    if iv_percentile is not None:
        if iv_percentile >= 80.0:
            pct_regime = "High (>80%) · favor credit / defined-risk spreads"
        elif iv_percentile <= 20.0:
            pct_regime = "Compressed (<20%) · favor debit structures"
        else:
            pct_regime = "Normal range"
        out.verdicts["ivPercentile"] = f"IV Percentile {iv_percentile:.0f}% — {pct_regime}"


def build_pre_trade_checklist(
    *,
    bias: str,
    action_type: str = "WAIT",
    price_action: dict | None = None,
    coi_breakout: dict | None = None,
    oi_migration: dict | None = None,
    oi_score: float = 0.0,
    market_regime: dict | None = None,
    fut_signal: str = "",
    iv_premium_context: dict | None = None,
    iv_rank: float | None = None,
    iv_percentile: float | None = None,
    india_vix_chg_pct: float | None = None,
) -> dict:
    """Evaluate the 3-of-4 institutional pre-trade alignment checklist.

    Advisory summary only — never mutates bias, confidence, or execution gates.
    Checks:
      1. Price Action (aligned 15m/session move or key-level breakout/rejection)
      2. OI Shift (unwinding on losing side + build on winning side)
      3. Futures Confirmation (OI expanding in the move's direction, not just covering)
      4. Volatility Confirmation (IV expanding for buyers; elevated/contracting for sellers)
    """
    bias_up = str(bias or "NEUTRAL").strip().upper()
    direction = bias_up if bias_up in {"BULLISH", "BEARISH"} else "NEUTRAL"

    # 1. Price Action
    pa = price_action if isinstance(price_action, dict) else {}
    pa_avail = bool(pa.get("available"))
    pa_state = str(pa.get("state") or "")
    pa_level = str(pa.get("keyLevelState") or "")
    pa_ext = pa.get("extendedMovePct")
    pa_key_aligned = (
        (direction == "BULLISH" and pa_level == "above_resistance")
        or (direction == "BEARISH" and pa_level == "below_support")
    )
    pa_passed = direction != "NEUTRAL" and (pa_state == "confirms" or pa_key_aligned)
    if direction == "NEUTRAL":
        pa_detail = "No directional bias yet"
    elif not pa_avail:
        pa_detail = "Insufficient price history"
    elif pa_passed:
        ext_txt = f" (15m {pa_ext:+.2f}%)" if isinstance(pa_ext, (int, float)) else ""
        pa_detail = f"Aligned ({pa_level.replace('_', ' ')}){ext_txt}"
    else:
        pa_detail = f"{pa_state.replace('_', ' ') or 'unconfirmed'} ({pa_level.replace('_', ' ')})"

    # 2. OI Shift (unwinding losing side + adding winning side)
    coi = coi_breakout if isinstance(coi_breakout, dict) else {}
    coi_state = str(coi.get("state") or "")
    mig = oi_migration if isinstance(oi_migration, dict) else {}
    call_mig = mig.get("call") if isinstance(mig.get("call"), dict) else None
    put_mig = mig.get("put") if isinstance(mig.get("put"), dict) else None
    oi_avail = bool(coi.get("available") or mig.get("available") or oi_score != 0.0)
    if direction == "BULLISH":
        coi_ok = coi_state == "BULLISH_COI_BREAKOUT"
        mig_ok = bool(
            (call_mig and call_mig.get("direction") == "UP")
            or (put_mig and put_mig.get("direction") == "UP")
        )
        vel_ok = float(oi_score or 0.0) >= 0.15
        oi_passed = coi_ok or mig_ok or vel_ok
        oi_detail = (
            "15m CE unwind + PE build" if coi_ok
            else "OI wall migrating up" if mig_ok
            else f"5m OI velocity bullish ({oi_score:+.2f})" if vel_ok
            else "No bullish OI unwind + build confirmation"
        )
    elif direction == "BEARISH":
        coi_ok = coi_state == "BEARISH_COI_BREAKOUT"
        mig_ok = bool(
            (call_mig and call_mig.get("direction") == "DOWN")
            or (put_mig and put_mig.get("direction") == "DOWN")
        )
        vel_ok = float(oi_score or 0.0) <= -0.15
        oi_passed = coi_ok or mig_ok or vel_ok
        oi_detail = (
            "15m PE unwind + CE build" if coi_ok
            else "OI wall migrating down" if mig_ok
            else f"5m OI velocity bearish ({oi_score:+.2f})" if vel_ok
            else "No bearish OI unwind + build confirmation"
        )
    else:
        oi_passed = False
        oi_detail = "No directional bias yet"

    # 3. Futures OI Expansion (exclude pure short covering / long unwinding)
    reg_raw = str((market_regime or {}).get("regime") or fut_signal or "").strip()
    reg_norm = _normalize_fut_signal(reg_raw)
    fut_avail = bool(reg_norm and reg_norm != "indeterminate")
    if direction == "BULLISH":
        fut_passed = "long buildup" in reg_norm
        fut_detail = (
            "Futures Long Build-up (OI expanding)" if fut_passed
            else f"{reg_raw} — not fresh OI expansion" if fut_avail
            else "Futures OI regime unavailable"
        )
    elif direction == "BEARISH":
        fut_passed = "short buildup" in reg_norm
        fut_detail = (
            "Futures Short Build-up (OI expanding)" if fut_passed
            else f"{reg_raw} — not fresh OI expansion" if fut_avail
            else "Futures OI regime unavailable"
        )
    else:
        fut_passed = False
        fut_detail = f"{reg_raw} (neutral bias)" if fut_avail else "Futures OI regime unavailable"

    # 4. Volatility Confirmation
    act_up = str(action_type or "WAIT").strip().upper()
    seller_mode = act_up in {"SELL_CE", "SELL_PE", "CONDOR", "STRADDLE"}
    ipc = iv_premium_context if isinstance(iv_premium_context, dict) and iv_premium_context.get("available") else None
    iv_changes = []
    if ipc:
        for leg_key in ("ce", "pe"):
            leg = ipc.get(leg_key)
            if isinstance(leg, dict) and isinstance(leg.get("ivChange"), (int, float)):
                iv_changes.append(float(leg["ivChange"]))
    avg_iv_chg = (sum(iv_changes) / len(iv_changes)) if iv_changes else None
    vix_chg = float(india_vix_chg_pct) if isinstance(india_vix_chg_pct, (int, float)) else None
    iv_ref = float(iv_percentile) if isinstance(iv_percentile, (int, float)) else (
        float(iv_rank) if isinstance(iv_rank, (int, float)) else None
    )
    iv_ref_label = "IV Pct" if isinstance(iv_percentile, (int, float)) else "IV Rank"
    vol_avail = avg_iv_chg is not None or vix_chg is not None or iv_ref is not None

    if seller_mode:
        elevated = iv_ref is not None and iv_ref >= 65.0
        contracting = (avg_iv_chg is not None and avg_iv_chg <= -0.05) or (vix_chg is not None and vix_chg <= -0.5)
        vol_passed = elevated or contracting
        if elevated:
            vol_detail = f"Elevated vol ({iv_ref_label} {iv_ref:.0f}) favors selling"
        elif contracting:
            vol_detail = "IV contracting — favors premium sellers"
        else:
            vol_detail = "Vol neither elevated nor contracting for sellers"
    elif direction != "NEUTRAL":
        expanding = (avg_iv_chg is not None and avg_iv_chg >= 0.05) or (vix_chg is not None and vix_chg >= 0.5)
        compressed = iv_ref is not None and iv_ref <= 30.0
        vol_passed = expanding or compressed
        if expanding:
            chg_val = f"ΔIV {avg_iv_chg:+.2f}%" if avg_iv_chg is not None else f"VIX {vix_chg:+.2f}%"
            vol_detail = f"IV expanding ({chg_val}) confirms breakout"
        elif compressed:
            vol_detail = f"Compressed vol ({iv_ref_label} {iv_ref:.0f}) favors debit entry"
        else:
            vol_detail = "IV not expanding on move"
    else:
        vol_passed = False
        vol_detail = "No directional bias yet"

    checks = [
        {"key": "price_action", "label": "Price Action", "passed": bool(pa_passed), "available": pa_avail, "detail": pa_detail},
        {"key": "oi_shift", "label": "OI Shift (Unwind + Build)", "passed": bool(oi_passed), "available": oi_avail, "detail": oi_detail},
        {"key": "futures_confirmation", "label": "Futures OI Expansion", "passed": bool(fut_passed), "available": fut_avail, "detail": fut_detail},
        {"key": "volatility_confirmation", "label": "Volatility Confirmation", "passed": bool(vol_passed), "available": vol_avail, "detail": vol_detail},
    ]
    passed_count = sum(1 for c in checks if c["passed"])
    available_count = sum(1 for c in checks if c["available"])
    return {
        "passedCount": passed_count,
        "totalCount": 4,
        "availableCount": available_count,
        "required": 3,
        "aligned": passed_count >= 3,
        "direction": direction,
        "checks": checks,
    }


def verdict_dte(dte: int, out: DecisionResult):
    if   dte == 0: v = "Expiry day · theta collapses; directional bets only"
    elif dte == 1: v = f"{dte}d — Final session · theta spike; sell premium closing window"
    elif dte <= 3: v = f"{dte}d — Near expiry · theta accelerating; credit plays favoured"
    elif dte <= 7: v = f"{dte}d — This week · credit spreads viable"
    else:          v = f"{dte}d — Time intact · debit spreads / long options viable"
    out.verdicts["dte"] = v


# ===========================================================================
# Trap detector. Was already module-level in decision_engine.py (moved there
# from engine.py per a prior migration step); moved again here as part of
# the same package split. Pure move + un-leak of the name: engine.py was
# reaching into decision_engine.py's private `_detect_traps` across a
# module boundary — now imported as the public `detect_traps`. No signature
# or behavior changes.
# ===========================================================================

def detect_traps(
    spot: float,
    atm: float,
    ce_wall: float,
    pe_wall: float,
    strike_step: int,
    total_pcr: float,
    base_iv: float,
    india_vix: float,
    vel_df: "pd.DataFrame | None",
    bull_trap_iv_spike: float = 0.03,
    bear_trap_pcr_min:  float = T.PCR_BEAR,
    wall_proximity_pts: int   = 2,
    window: int = 5,
    dte: float | None = None,
    max_pain: float | None = None,
) -> dict:
    """
    vel_df schema/window handling: see score_oi_velocity()'s docstring —
    same fix applies here. This previously read row.get("Strike")/
    row.get("CE_OI_Delta") (don't exist on get_oi_velocity()'s real
    output), so ce_writing_near_wall/pe_writing_near_wall/
    both_sides_building were always False and wall-writing-based trap
    detection never fired.
    """
    traps_active: list[str] = []
    warnings:     list[str] = []

    ce_writing_near_wall = False
    pe_writing_near_wall = False
    both_sides_building  = False

    wdf = vel_df[vel_df["window"] == window] if (vel_df is not None and "window" in vel_df.columns) else vel_df

    if wdf is not None and not wdf.empty:
        for _, row in wdf.iterrows():
            strike = float(row.get("strike", 0))
            ce_doi = float(row.get("ceDOI", 0) or 0)
            pe_doi = float(row.get("peDOI", 0) or 0)
            ce_oi  = float(row.get("ceNow", 1) or 1)
            pe_oi  = float(row.get("peNow", 1) or 1)
            ce_act, _, _, _ = classify_oi_flow_direction("CE", ce_doi, row.get("ceLTPChangePct"))
            pe_act, _, _, _ = classify_oi_flow_direction("PE", pe_doi, row.get("peLTPChangePct"))
            if abs(strike - ce_wall) <= strike_step * wall_proximity_pts and ce_doi > 0 and ce_doi / ce_oi > 0.05 and ce_act == "Writing":
                ce_writing_near_wall = True
            if abs(strike - pe_wall) <= strike_step * wall_proximity_pts and pe_doi > 0 and pe_doi / pe_oi > 0.05 and pe_act == "Writing":
                pe_writing_near_wall = True
        net_ce = wdf["ceDOI"].fillna(0).sum() if "ceDOI" in wdf.columns else 0
        net_pe = wdf["peDOI"].fillna(0).sum() if "peDOI" in wdf.columns else 0
        both_sides_building = (net_ce > 0 and net_pe > 0)

    ce_dist_pts  = ce_wall - spot
    pe_dist_pts  = spot - pe_wall
    near_ce_wall = 0 < ce_dist_pts <= strike_step * wall_proximity_pts
    near_pe_wall = 0 < pe_dist_pts <= strike_step * wall_proximity_pts
    tight_channel = (ce_wall - pe_wall) <= strike_step * 4 and ce_wall > spot > pe_wall

    if near_ce_wall and ce_writing_near_wall and base_iv > (DEFAULT_BASE_IV + bull_trap_iv_spike):
        traps_active.append("BULL_TRAP")
        warnings.append(
            f"Bull trap risk — CE wall ₹{ce_wall:,.0f} only {ce_dist_pts:.0f} pts above; "
            f"CE OI building + IV elevated ({base_iv*100:.1f}%). Avoid chasing CE."
        )

    if near_pe_wall and pe_writing_near_wall and total_pcr < bear_trap_pcr_min:
        traps_active.append("BEAR_TRAP")
        warnings.append(
            f"Bear trap risk — PE wall ₹{pe_wall:,.0f} only {pe_dist_pts:.0f} pts below; "
            f"PE writers active + PCR {total_pcr:.2f}. Avoid naked PE shorts."
        )

    pin_expiry_active = dte is not None and dte <= 1
    if pin_expiry_active:
        if max_pain is not None and max_pain > 0:
            pin_dist = abs(spot - max_pain)
            if pin_dist <= max(T.MP_PIN, strike_step * 0.5):
                traps_active.append("PIN_RISK")
                warnings.append(
                    f"Pin risk — spot ₹{spot:,.0f} within {pin_dist:.0f} pts of Max Pain ₹{max_pain:,.0f} ({dte:.1f}d to expiry)."
                )
        elif abs(spot - atm) <= strike_step * 0.25:
            traps_active.append("PIN_RISK")
            warnings.append(
                f"Pin risk — spot ₹{spot:,.0f} within {abs(spot-atm):.0f} pts of ATM ₹{atm:,.0f} ({dte:.1f}d to expiry)."
            )

    if tight_channel and both_sides_building:
        traps_active.append("SQUEEZE")
        warnings.append(
            f"OI squeeze — spot trapped CE ₹{ce_wall:,.0f} / PE ₹{pe_wall:,.0f} "
            f"({ce_wall - pe_wall:.0f} pts), both sides building."
        )

    ce_otm_dist = ce_wall - atm
    pe_otm_dist = atm - pe_wall
    atm_skew, skew_warn = 0.0, ""
    if ce_otm_dist > 0 and pe_otm_dist > 0:
        atm_skew = round((pe_otm_dist - ce_otm_dist) / max(pe_otm_dist + ce_otm_dist, 1), 3)
        if atm_skew > 0.15:
            skew_warn = (f"Put wall skew ({atm_skew:.2f}) — PE wall farther OTM than CE wall.")
        elif atm_skew < -0.15:
            skew_warn = (f"Call wall skew ({atm_skew:.2f}) — CE wall farther OTM than PE wall.")

    n_traps = len(traps_active)
    vix_penalty = 2 if india_vix > 24 else (1 if india_vix > T.VIX_NORMAL else 0)
    trade_grade = {0: "A", 1: "B", 2: "C"}.get(n_traps + vix_penalty, "D")

    return {
        "trap_str":    traps_active[0] if traps_active else "BALANCED",
        "trap_warn":   " | ".join(warnings) if warnings else "None",
        "skew_warn":   skew_warn,
        "atm_skew":    atm_skew,
        "trade_grade": trade_grade,
    }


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
    if not dt_time(15, 5) <= observed_at.time().replace(tzinfo=None) < dt_time(15, 30):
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
            # The live decision path supplies the precomputed 5-minute OI
            # slice. Keep accepting a 3-minute slice for direct callers, but
            # do not make the expiry alert depend on a window the engine
            # never builds.
            row.get("window") in {3, 5}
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
        f"Expiry short-covering · {len(factors)}/4 confirmations · "
        + " · ".join(factors),
        "warn",
        0,
        "expiry:short-covering-breakout",
    )


def _price_action_confirmation(
    *, session_move_pct, near_term_move_pct, spot, resistance, support,
    bias_score, near_term_threshold,
    extended_move_pct=None, extended_threshold=0.20,
    intraday_reversal_pct=None, intraday_reversal_threshold=0.35,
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
    near_dir = 0.0
    try:
        value = float(near_term_move_pct)
        if math.isfinite(value):
            near = value
            if value >= near_term_threshold:
                near_dir = 1.0
                votes.append((1.0, 1.0, "near_term_up"))
            elif value <= -near_term_threshold:
                near_dir = -1.0
                votes.append((-1.0, 1.0, "near_term_down"))
    except (TypeError, ValueError):
        pass

    ext = None
    try:
        value = float(extended_move_pct)
        if math.isfinite(value):
            ext = value
            if value >= extended_threshold and near_dir <= 0:
                votes.append((1.0, 1.0, "momentum_15m_up"))
            elif value <= -extended_threshold and near_dir >= 0:
                votes.append((-1.0, 1.0, "momentum_15m_down"))
    except (TypeError, ValueError):
        pass

    rev = None
    try:
        value = float(intraday_reversal_pct)
        if math.isfinite(value):
            rev = value
            if value >= intraday_reversal_threshold:
                votes.append((1.0, 1.25, "intraday_rally_off_low"))
            elif value <= -intraday_reversal_threshold:
                votes.append((-1.0, 1.25, "intraday_selloff_off_high"))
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

    any_available = any(v is not None for v in (session, near, ext, rev))
    direction = "BULLISH" if score > 0 else "BEARISH" if score < 0 else "MIXED"
    return {
        "state": state,
        "direction": direction,
        "score": round(score, 3) if votes else (0.0 if any_available else None),
        "available": any_available,
        "sessionMovePct": round(session, 3) if session is not None else None,
        "nearTermMovePct": round(near, 3) if near is not None else None,
        "extendedMovePct": round(ext, 3) if ext is not None else None,
        "intradayReversalPct": round(rev, 3) if rev is not None else None,
        "keyLevelState": level,
        "evidence": [name for _, _, name in votes],
        "confidenceAdjustment": adjustment,
        "weighted": False,
    }


def _volume_price_confirmation(*, chain_rows, spot, strike_step, session_move_pct):
    """Compare volume-weighted CE/PE premium moves near ATM with spot direction."""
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

    if direction > 0 and call_return >= 0.25 and differential >= 0.5:
        result.update(state="confirms", confidenceAdjustment=4)
    elif direction < 0 and put_return >= 0.25 and differential <= -0.5:
        result.update(state="confirms", confidenceAdjustment=4)
    elif direction * differential <= -0.5:
        result.update(state="conflicts", confidenceAdjustment=-6)
    else:
        result["state"] = "mixed"
    return result


def prune_redundant_trap_signals(out: DecisionResult, trap_warn: str) -> None:
    """Drop ActiveSignals already covered by the Trap Warning banner."""
    trap_warn_text = str(trap_warn or "")
    redundant: set[str] = set()
    if "OI squeeze" in trap_warn_text:
        redundant.add("wall:range")
    if "Pin risk" in trap_warn_text:
        redundant.add("max-pain:pin")
    if redundant:
        out.active_signals = [
            sig for sig in out.active_signals if sig.signal_id not in redundant
        ]


def emit_coi_breakout_signal(out: DecisionResult, coi_breakout: dict) -> None:
    if coi_breakout.get("state") != "NEUTRAL":
        out.active_signals.append(ActiveSignal(
            f"15m COI Breakout ({coi_breakout['direction']}): {coi_breakout['detail']}",
            "ok" if coi_breakout["direction"] == "UP" else "warn",
            10,
            "confirmation:coi-breakout-15m",
        ))


def emit_conflict_signal(out: DecisionResult) -> None:
    out.active_signals.append(ActiveSignal(
        "Sub-signals split — reduce size or wait",
        "warn", 0, "decision:conflict",
    ))


def emit_oversold_support_signal(
    out: DecisionResult, oversold_support: dict, spot_rsi: float | None
) -> None:
    if oversold_support["state"] == "confirmed" and spot_rsi is not None:
        out.active_signals.append(ActiveSignal(
            f"Oversold + OI Support confirmed · RSI {spot_rsi:.1f} · "
            + " · ".join(oversold_support["evidence"]),
            "ok", 11, "confirmation:oversold-oi-support",
        ))
    elif (
        oversold_support["state"] in {"unconfirmed", "invalidated"}
        and spot_rsi is not None
        and spot_rsi <= 30
    ):
        out.active_signals.append(ActiveSignal(
            f"Oversold signal {oversold_support['state']} · RSI {spot_rsi:.1f} · "
            f"{oversold_support['detail']}",
            "warn", 11, "confirmation:oversold-oi-support",
        ))


def emit_price_action_signal(out: DecisionResult, price_action: dict) -> None:
    if price_action["state"] in {"confirms", "conflicts", "mixed"}:
        description = {
            "confirms": "Price action confirms directional bias",
            "conflicts": "Price action conflicts with directional bias",
            "mixed": "Price action mixed across windows",
        }[price_action["state"]]
        out.active_signals.append(ActiveSignal(
            description,
            "ok" if price_action["state"] == "confirms" else "warn",
            12,
            f"confirmation:price-action:{price_action['state']}",
        ))


def emit_volume_price_signal(out: DecisionResult, volume_price: dict) -> None:
    if volume_price["state"] in {"confirms", "conflicts"}:
        description = (
            "Option volume-price confirms session move"
            if volume_price["state"] == "confirms"
            else "Option volume-price conflicts with session move"
        )
        out.active_signals.append(ActiveSignal(
            description,
            "ok" if volume_price["state"] == "confirms" else "warn",
            13,
            f"confirmation:volume-price:{volume_price['state']}",
        ))


def emit_repeated_range_signal(out: DecisionResult, osc_range: dict | None) -> None:
    if not isinstance(osc_range, dict):
        return
    repeated = osc_range.get("repeatedRange")
    if not isinstance(repeated, dict):
        return
    count = int(repeated.get("occasionCount") or 0)
    if not repeated.get("detected") or count <= 2:
        return
    low = repeated.get("lower")
    high = repeated.get("upper")
    if low is None or high is None:
        return
    status_tag = "hanging now" if repeated.get("activeNow") else "re-entered band"
    out.active_signals.append(ActiveSignal(
        f"Price {status_tag} in ₹{float(low):,.0f}–₹{float(high):,.0f} range "
        f"({count} occasions) — repeated stall alert",
        "warn",
        9,
        f"range-hang:{int(round(float(low)))}-{int(round(float(high)))}",
    ))


class SustainedVolumeTracker:
    """Detect continuous buying/writing volume surges across consecutive polls.

    Tracks per-(symbol, expiry, strike, side) incremental volume deltas so a
    single cumulative snapshot or tiny illiquid jump cannot trigger an alert.
    """

    def __init__(
        self,
        *,
        min_streak: int = T.SUSTAINED_VOL_MIN_STREAK,
        min_delta: float = T.SUSTAINED_VOL_MIN_DELTA,
        accel_mult: float = T.SUSTAINED_VOL_ACCEL_MULT,
        max_age_seconds: float = T.SUSTAINED_VOL_MAX_AGE_SECONDS,
        max_deltas: int = 24,
    ) -> None:
        self.min_streak = max(2, int(min_streak))
        self.min_delta = max(1.0, float(min_delta))
        self.accel_mult = max(1.0, float(accel_mult))
        self.max_age_seconds = max(60.0, float(max_age_seconds))
        self._max_deltas = max(self.min_streak + 1, int(max_deltas))
        self._last_snapshot: dict[tuple[str, str, int, str], tuple[float, float, float, float]] = {}
        self._deltas: dict[tuple[str, str, int, str], deque[tuple[float, float, float, float]]] = {}

    def clear(self) -> None:
        self._last_snapshot.clear()
        self._deltas.clear()

    def _classify_delta(self, d_ltp: float, d_oi: float) -> tuple[str, str] | None:
        if d_ltp > 0 and d_oi > 0:
            return "Buying BuildUp", "long-buildup"
        if d_ltp > 0 and d_oi < 0:
            return "Short Covering", "short-covering"
        if d_ltp < 0 and d_oi > 0:
            return "Writing BuildUp", "short-buildup"
        return None

    def update_and_detect(
        self,
        *,
        symbol: str,
        expiry: str,
        chain_rows,
        spot: float,
        strike_step: int | float,
        now_ts: float | None = None,
    ) -> list[dict]:
        """Record one snapshot of chain_rows and return sustained volume events."""
        now = time.monotonic() if now_ts is None else float(now_ts)
        cutoff = now - self.max_age_seconds
        # Remove contracts that have not been observed recently even when the
        # current snapshot no longer contains their symbol/expiry/strike.
        # Without this sweep the process-wide tracker grows across rollovers.
        for key, snapshot in list(self._last_snapshot.items()):
            if snapshot[0] < cutoff:
                self._last_snapshot.pop(key, None)
                self._deltas.pop(key, None)
        if not chain_rows or not spot or not strike_step or strike_step <= 0:
            return []
        sym = str(symbol or "").strip().upper()
        exp = str(expiry or "").strip().upper()
        candidates: list[dict] = []

        for row in chain_rows:
            if not isinstance(row, dict):
                continue
            try:
                strike_f = float(row.get("strike"))
            except (TypeError, ValueError):
                continue
            if not math.isfinite(strike_f) or abs(strike_f - spot) > float(strike_step) * 4:
                continue
            strike = int(round(strike_f))
            is_atm = abs(strike - spot) <= float(strike_step)

            for side, prefix in (("CE", "ce"), ("PE", "pe")):
                try:
                    vol = float(row.get(f"{prefix}Vol"))
                    oi = float(row.get(f"{prefix}OI"))
                    ltp = float(row.get(f"{prefix}LTP"))
                except (TypeError, ValueError):
                    continue
                if not all(math.isfinite(v) for v in (vol, oi, ltp)) or vol < 0 or ltp <= 0:
                    continue

                key = (sym, exp, strike, side)
                prev = self._last_snapshot.get(key)
                self._last_snapshot[key] = (now, vol, oi, ltp)
                if prev is None:
                    continue
                prev_ts, prev_vol, prev_oi, prev_ltp = prev
                if now - prev_ts > self.max_age_seconds or vol < prev_vol:
                    # Stale gap or new trading session reset.
                    self._deltas.pop(key, None)
                    continue
                d_vol = vol - prev_vol
                if d_vol <= 0:
                    # Duplicate poll with no new traded volume; keep streak intact.
                    continue
                d_oi = oi - prev_oi
                d_ltp = ltp - prev_ltp
                history = self._deltas.setdefault(key, deque(maxlen=self._max_deltas))
                history.append((now, d_vol, d_oi, d_ltp))
                while history and history[0][0] < cutoff:
                    history.popleft()

                if len(history) < self.min_streak:
                    continue
                recent = list(history)[-self.min_streak:]
                if any(item[1] < self.min_delta for item in recent):
                    continue
                classes = [self._classify_delta(item[3], item[2]) for item in recent]
                if any(c is None for c in classes):
                    continue
                if len({c[0] for c in classes}) != 1:
                    continue

                action, slug = classes[-1]
                recent_avg = sum(item[1] for item in recent) / len(recent)
                prior = list(history)[:-self.min_streak]
                baseline_avg = (
                    sum(item[1] for item in prior) / len(prior)
                    if prior
                    else None
                )
                ratio = (recent_avg / baseline_avg) if (baseline_avg and baseline_avg > 0) else None
                if ratio is not None and ratio < self.accel_mult:
                    continue

                dist_steps = abs(strike - spot) / float(strike_step)
                proximity_wt = max(0.3, 1.0 - dist_steps * 0.15)
                burst_vol = sum(item[1] for item in recent)
                candidates.append({
                    "symbol": sym,
                    "expiry": exp,
                    "strike": strike,
                    "side": side,
                    "isAtm": is_atm,
                    "action": action,
                    "slug": slug,
                    "streak": len(recent),
                    "burstVolume": int(round(burst_vol)),
                    "avgDeltaVolume": int(round(recent_avg)),
                    "accelRatio": round(ratio, 2) if ratio is not None else None,
                    "netOiDelta": int(round(sum(item[2] for item in recent))),
                    "netLtpDelta": round(sum(item[3] for item in recent), 2),
                    "score": burst_vol * proximity_wt,
                })

        if not candidates:
            return []
        candidates.sort(key=lambda item: item["score"], reverse=True)
        selected: list[dict] = []
        side_counts: dict[str, int] = {"CE": 0, "PE": 0}
        for item in candidates:
            if side_counts[item["side"]] >= 2:
                continue
            selected.append(item)
            side_counts[item["side"]] += 1
            if len(selected) >= 4:
                break
        return selected


_SUSTAINED_VOL_TRACKER = SustainedVolumeTracker()


def emit_sustained_volume_signals(out: DecisionResult, events: list[dict]) -> None:
    """Append ActiveSignal alerts for continuous buying/writing volume surges."""
    for idx, ev in enumerate(events or []):
        side = ev["side"]
        action = ev["action"]
        strike = ev["strike"]
        atm_tag = " [ATM]" if ev.get("isAtm") else ""
        burst = int(ev.get("burstVolume") or 0)
        ratio = ev.get("accelRatio")
        ratio_tag = f" · {ratio:.1f}× avg" if ratio is not None else ""
        oi_arrow = "↑" if (ev.get("netOiDelta") or 0) > 0 else "↓"
        ltp_arrow = "↑" if (ev.get("netLtpDelta") or 0) > 0 else "↓"
        if action == "Buying BuildUp":
            severity = "ok" if side == "CE" else "warn"
        elif action == "Short Covering":
            severity = "ok"
        else:
            severity = "warn" if side == "CE" else "ok"
        out.active_signals.append(ActiveSignal(
            f"Sustained {side} {action} at {strike}{atm_tag} — "
            f"{ev['streak']} consecutive surges (Δvol {burst:,}{ratio_tag} · LTP {ltp_arrow} · OI {oi_arrow})",
            severity,
            10 + idx,
            f"sustained-vol:{side.lower()}:{strike}:{ev['slug']}",
        ))
