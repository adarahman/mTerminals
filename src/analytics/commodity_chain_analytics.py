"""Canonical institutional & confirmation analytics for commodity option chains.

Computes the exact same option-chain analytics primitives used by equity
dashboards (Vol/OI ratios, Footprint ranking, Capital concentration, Market
Regime, Smart Money summary, Capital confirmation, Futures–Options divergence,
and ATM skew) from normalized MCX option-chain + futures quote inputs.
"""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Any

import pandas as pd

from analytics.capital_futures_confirmation import (
    compute_capital_confirmation,
    detect_futures_options_divergence,
)
from analytics.market_regime import classify_market_regime
from analytics.option_chain_analysis import _expiry_dte
from analytics.smart_money_summary import compute_smart_money_summary
from application.payload_builders.export_sections import (
    build_iv_term_structure,
    build_vol_oi_ratios,
    classify_pcr_contrarian,
    format_iv_skew_metrics,
    format_synthetic_future_details,
)
from application.payload_builders.strategies import (
    align_strategies_with_auto_strategy,
    build_strategies,
)
from decision.strategy_selection import suggest_strategy
from decision.types import T as _DECISION_T
from oi.capital_metrics import compute_capital_metrics, compute_chain_metrics
from oi.chain_metrics import compute_iv_skew_metrics, compute_synthetic_future
from oi.footprint_score import (
    compute_capital_concentration,
    compute_footprint_score,
    rank_footprint_strikes,
)
from oi.oi_analysis import classify_buildup
from oi.pricing import ANNUAL_RISK_FREE_RATE, DEFAULT_BASE_IV
from oi.higher_order_greeks import compute_higher_order_greeks_summary
from oi.microstructure import compute_chain_microstructure
from oi.quant_signals import compute_round_number_anchoring
from oi.rnd import compute_implied_distribution
from oi.svi import detect_variance_swap_strip, fit_svi_smile
from oi.bedrock_metrics import (
    compute_rough_vol_hurst,
    compute_tick_friction_scan,
    detect_margin_relief_wings,
)


def _finite_float(value: Any, default: float | None = None) -> float | None:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


def _leg_signal(oi_chg: float | None, price_chg: float | None) -> str:
    if oi_chg is None or price_chg is None:
        return ""
    sig = classify_buildup(price_chg, oi_chg)
    return "" if sig == "Neutral" else sig


def _build_commodity_active_signals(
    *,
    grouped_rows: list[dict[str, Any]],
    row_signals: dict[str, dict[str, str]],
    atm_strike: float | None,
    market_regime: dict[str, Any],
    capital_confirmation: dict[str, Any],
    futures_options_divergence: dict[str, Any],
    atm_skew: float | None,
    pcr_val: float | None = None,
    pcr_contrarian: str = "Normal",
    analysis: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Build structured active_signals entries matching the equity signal format."""
    observed_at = datetime.now(timezone.utc).isoformat()
    signals: list[dict[str, Any]] = []
    seen: set[str] = set()
    analysis_dict = analysis if isinstance(analysis, dict) else {}

    def _add(sig_id: str, text: str, severity: str = "info") -> None:
        key = str(sig_id or text).strip().lower()
        if not key or key in seen or not text:
            return
        seen.add(key)
        signals.append(
            {
                "id": sig_id,
                "text": text,
                "severity": severity,
                "observedAt": observed_at,
            }
        )

    regime = str(market_regime.get("regime") or "").strip()
    if regime and regime != "Indeterminate":
        sev = (
            "ok"
            if regime in {"Long Build-up", "Short Covering"}
            else "warn"
            if regime in {"Short Build-up", "Long Unwinding"}
            else "info"
        )
        _add(
            f"regime:{regime.lower()}",
            f"Futures regime: {regime} ({market_regime.get('price_chg_pct', 0):+.2f}% price, {market_regime.get('fut_oi_chg_pct', 0):+.2f}% OI)",
            sev,
        )

    conf_label = str(capital_confirmation.get("confirmation") or "").strip()
    div_status = str(futures_options_divergence.get("status") or "").strip()
    has_divergence = bool(
        div_status and div_status not in {"Aligned", "Insufficient Data"}
    )
    if has_divergence:
        _add(
            f"fut-opt-div:{div_status.lower()}",
            f"Capital Flow diverges: {div_status}",
            "warn",
        )
    elif conf_label and conf_label not in {"Waiting for alignment"}:
        conf_sev = (
            "warn"
            if "divergence" in conf_label.lower() or "conflict" in conf_label.lower()
            else "ok"
            if "confirmed" in conf_label.lower() or "aligned" in conf_label.lower()
            else "info"
        )
        _add(f"capital-conf:{conf_label.lower()}", f"Capital Flow: {conf_label}", conf_sev)

    if pcr_contrarian == "Overbought" and pcr_val is not None:
        _add(
            "pcr:contrarian-high",
            f"PCR {pcr_val:.2f} (≥{_DECISION_T.PCR_CONTRARIAN_HIGH:.2f}) — stretched sentiment · contrarian pullback risk",
            "info",
        )
    elif pcr_contrarian == "Oversold" and pcr_val is not None:
        _add(
            "pcr:contrarian-low",
            f"PCR {pcr_val:.2f} (≤{_DECISION_T.PCR_CONTRARIAN_LOW:.2f}) — stretched sentiment · contrarian short-covering watch",
            "info",
        )
    else:
        pcr = _finite_float(analysis_dict.get("put_call_oi_ratio"))
        if pcr is not None:
            if pcr >= 1.2:
                _add("pcr:bull", f"PCR {pcr:.2f} — Put-heavy OI positioning", "ok")
            elif pcr <= 0.8:
                _add("pcr:bear", f"PCR {pcr:.2f} — Call-heavy OI positioning", "warn")
            else:
                _add("pcr:balanced", f"PCR {pcr:.2f} — Balanced option OI", "info")

    if atm_skew is not None:
        if atm_skew >= 2.0:
            _add("iv-skew:put", f"Put IV skew +{atm_skew:.1f}% — downside hedging bid", "warn")
        elif atm_skew <= -2.0:
            _add("iv-skew:call", f"Call IV skew {atm_skew:.1f}% — upside wing demand", "ok")

    short_h = analysis_dict.get("short_horizon")
    if isinstance(short_h, dict):
        sh_dir = str(short_h.get("direction") or "").upper()
        sh_state = str(short_h.get("state") or "").upper()
        if sh_dir in {"UP", "DOWN"} and sh_state and sh_state != "NEUTRAL":
            _add(
                f"short-horizon:{sh_dir.lower()}",
                f"Short horizon (5–15m) {sh_dir} ({sh_state.replace('_', ' ').title()})",
                "ok" if sh_dir == "UP" else "warn",
            )

    near_rows = list(grouped_rows)
    if atm_strike is not None and near_rows:
        near_rows.sort(key=lambda r: abs(float(r["strike"]) - atm_strike))
        near_rows = near_rows[:5]

    strike_added = 0
    for row in near_rows:
        strike_key = str(row["strike"])
        sig_entry = row_signals.get(strike_key) or {}
        for side_key, label_prefix, is_pe in (
            ("ceSignal", "CE", False),
            ("peSignal", "PE", True),
        ):
            sig = str(sig_entry.get(side_key) or "").strip()
            if not sig:
                continue
            low = sig.lower()
            if "writing" in low:
                sev = "ok" if is_pe else "warn"
                desc = f"Strike {strike_key} {label_prefix} {sig}"
            elif "buying" in low:
                sev = "warn" if is_pe else "ok"
                desc = f"Strike {strike_key} {label_prefix} {sig}"
            elif "covering" in low:
                sev = "warn" if is_pe else "ok"
                desc = f"Strike {strike_key} {label_prefix} short covering"
            elif "unwinding" in low:
                if "long" in low:
                    sev = "ok" if is_pe else "warn"
                    desc = f"Strike {strike_key} {label_prefix} long unwinding"
                else:
                    sev = "warn" if is_pe else "ok"
                    desc = f"Strike {strike_key} {label_prefix} unwinding"
            else:
                sev = "info"
                desc = f"Strike {strike_key} {label_prefix} {sig}"
            before = len(signals)
            _add(f"strike:{strike_key}:{label_prefix.lower()}:{low}", desc, sev)
            if len(signals) > before:
                strike_added += 1
            if strike_added >= 4 or len(signals) >= 10:
                return signals

    return signals


def _build_grouped_strike_rows(chain: dict) -> tuple[list[dict], dict[float, dict]]:
    """Group leg rows by strike and map Black-76 greeks by strike."""
    by_strike: dict[float, dict[str, Any]] = {}
    for leg in chain.get("rows") or []:
        strike_val = _finite_float(leg.get("strike"))
        if strike_val is None:
            continue
        strike: int | float = int(strike_val) if strike_val.is_integer() else strike_val
        side = "ce" if str(leg.get("type") or "").upper() == "CE" else "pe"
        row = by_strike.setdefault(
            strike,
            {
                "strike": strike,
                "ceOI": 0.0,
                "peOI": 0.0,
                "ceVol": 0.0,
                "peVol": 0.0,
                "ceLTP": None,
                "peLTP": None,
                "ceChg": None,
                "peChg": None,
                "ceChgOI": None,
                "peChgOI": None,
                "ceIV": None,
                "peIV": None,
                "ceBid": None,
                "ceAsk": None,
                "peBid": None,
                "peAsk": None,
            },
        )
        oi_val = _finite_float(leg.get("oi"), 0.0) or 0.0
        vol_val = _finite_float(leg.get("volume"), 0.0) or 0.0
        ltp_val = _finite_float(leg.get("ltp"))
        chg_val = _finite_float(leg.get("net_change"))
        oi_chg_val = _finite_float(leg.get("oi_change"))
        iv_val = _finite_float(leg.get("iv"))

        row[f"{side}OI"] = oi_val
        row[f"{side}Vol"] = vol_val
        row[f"{side}LTP"] = ltp_val
        row[f"{side}Chg"] = chg_val
        row[f"{side}ChgOI"] = oi_chg_val
        row[f"{side}IV"] = iv_val
        depth = leg.get("depth")
        if isinstance(depth, dict):
            row[f"{side}Bid"] = _finite_float(depth.get("bidPrice"))
            row[f"{side}Ask"] = _finite_float(depth.get("askPrice"))
            row[f"{side}BidQty"] = _finite_float(depth.get("bidQty"))
            row[f"{side}AskQty"] = _finite_float(depth.get("askQty"))
            row[f"{side}TotalBidQty"] = _finite_float(depth.get("totalBidQty"))
            row[f"{side}TotalAskQty"] = _finite_float(depth.get("totalAskQty"))

    greeks_by_strike: dict[float, dict] = {}
    for g in chain.get("greeks") or []:
        strike = _finite_float(g.get("strike"))
        if strike is not None:
            greeks_by_strike[strike] = g

    grouped = [by_strike[k] for k in sorted(by_strike)]
    return grouped, greeks_by_strike


def build_commodity_chain_analytics(
    chain: dict,
    *,
    fut_oi: float | None = None,
    fut_oi_chg: float | None = None,
    fut_oi_chg_pct: float | None = None,
    has_fut_oi: bool = False,
    bias: str = "NEUTRAL",
    bias_strength: str = "WEAK",
    analysis: dict[str, Any] | None = None,
    iv_term_meta: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Derive canonical analytics fields for a normalized commodity chain dict."""
    spot = _finite_float(chain.get("spot"), 0.0) or 0.0
    lot_size_raw = _finite_float(chain.get("lot_size"), 1.0) or 1.0
    lot_size = max(1, int(round(lot_size_raw)))
    price_chg_pct = _finite_float(chain.get("future_change_pct"), 0.0) or 0.0
    expiry_label = str(chain.get("expiry") or "")
    dte = _expiry_dte(expiry_label) if expiry_label else 0
    atm_strike = _finite_float(chain.get("atm_strike"))

    grouped_rows, greeks_by_strike = _build_grouped_strike_rows(chain)
    greeks_rows = [greeks_by_strike[k] for k in sorted(greeks_by_strike)]
    vol_oi_ratios = build_vol_oi_ratios(grouped_rows, lot_size=lot_size) if grouped_rows else {}

    oi_chg_pct_val = fut_oi_chg_pct if (has_fut_oi and fut_oi_chg_pct is not None) else 0.0
    market_regime = classify_market_regime(
        price_chg_pct=price_chg_pct,
        fut_oi_chg_pct=oi_chg_pct_val,
        has_oi_data=bool(has_fut_oi),
    )

    capital_summary: dict[str, Any] = {}
    footprint_ranked: list[dict] = []
    footprint_scores: dict[str, float] = {}
    footprint_factors: dict[str, dict[str, float | None]] = {}
    capital_concentration: dict[str, Any] = {}
    volume_ratio: float | None = None

    if grouped_rows and spot > 0:
        nan = float("nan")
        records = []
        for row in grouped_rows:
            strike = row["strike"]
            g = greeks_by_strike.get(strike) or {}
            ce_iv = row["ceIV"] if row["ceIV"] is not None else _finite_float(g.get("ceIV"))
            pe_iv = row["peIV"] if row["peIV"] is not None else _finite_float(g.get("peIV"))
            records.append(
                {
                    "strike": strike,
                    "ce_oi": row["ceOI"],
                    "pe_oi": row["peOI"],
                    "ce_ltp": row["ceLTP"] if row["ceLTP"] is not None else nan,
                    "pe_ltp": row["peLTP"] if row["peLTP"] is not None else nan,
                    "ce_oi_chg": row["ceChgOI"] if row["ceChgOI"] is not None else nan,
                    "pe_oi_chg": row["peChgOI"] if row["peChgOI"] is not None else nan,
                    "ce_volume": row["ceVol"],
                    "pe_volume": row["peVol"],
                    "ce_iv": ce_iv if ce_iv is not None else nan,
                    "pe_iv": pe_iv if pe_iv is not None else nan,
                    "ce_delta": _finite_float(g.get("cDelta"), nan),
                    "pe_delta": _finite_float(g.get("pDelta"), nan),
                    "ce_gamma": _finite_float(g.get("cGamma"), nan),
                    "pe_gamma": _finite_float(g.get("pGamma"), nan),
                    "ce_signal": _leg_signal(row["ceChgOI"], row["ceChg"]),
                    "pe_signal": _leg_signal(row["peChgOI"], row["peChg"]),
                }
            )
        master_df = pd.DataFrame(records)
        capital_df = compute_capital_metrics(master_df, spot=spot, lot_size=lot_size)
        capital_summary = compute_chain_metrics(capital_df, spot=spot)
        footprint_df = compute_footprint_score(capital_df)
        footprint_ranked = rank_footprint_strikes(footprint_df, top_n=8)
        if footprint_df is not None and not footprint_df.empty and "footprint_score" in footprint_df.columns:
            factor_cols = (
                ("capitalActivity", "footprint_pct_capital_activity"),
                ("oiChangeActivity", "footprint_pct_oi_change_activity"),
                ("turnoverActivity", "footprint_pct_turnover_activity"),
                ("gammaActivity", "footprint_pct_gamma_activity"),
                ("deltaActivity", "footprint_pct_delta_activity"),
                ("writingActivity", "footprint_pct_writing_activity"),
            )
            for rec in footprint_df.to_dict("records"):
                strike_val = _finite_float(rec.get("strike"))
                score_val = _finite_float(rec.get("footprint_score"))
                if strike_val is None or score_val is None:
                    continue
                strike_key = str(int(strike_val) if strike_val.is_integer() else strike_val)
                footprint_scores[strike_key] = round(score_val, 1)
                footprint_factors[strike_key] = {
                    name: (round(val, 1) if (val := _finite_float(rec.get(col))) is not None else None)
                    for name, col in factor_cols
                }
        capital_concentration = compute_capital_concentration(capital_df, top_n=5)

        tot_vol = float(master_df["ce_volume"].sum(skipna=True) + master_df["pe_volume"].sum(skipna=True)) * lot_size
        tot_oi = float(master_df["ce_oi"].sum(skipna=True) + master_df["pe_oi"].sum(skipna=True))
        if tot_oi > 0:
            volume_ratio = tot_vol / tot_oi

    row_signals: dict[str, dict[str, str]] = {}
    for row in grouped_rows:
        ce_sig = _leg_signal(row["ceChgOI"], row["ceChg"])
        pe_sig = _leg_signal(row["peChgOI"], row["peChg"])
        if ce_sig or pe_sig:
            row_signals[str(row["strike"])] = {
                "ceSignal": ce_sig,
                "peSignal": pe_sig,
            }

    net_capital_flow = float(capital_summary.get("net_capital_flow") or 0.0) if capital_summary else 0.0
    regime_label = market_regime.get("regime", "Indeterminate")
    smart_money_summary = compute_smart_money_summary(
        market_regime=market_regime,
        capital_summary=capital_summary,
        fut_oi_chg_pct=oi_chg_pct_val,
    )
    capital_confirmation = compute_capital_confirmation(
        net_capital_flow=net_capital_flow,
        regime=regime_label,
        price_chg_pct=price_chg_pct,
        volume_ratio=volume_ratio,
    )
    futures_options_divergence = detect_futures_options_divergence(
        regime=regime_label,
        net_capital_flow=net_capital_flow,
    )

    nan = float("nan")
    chain_df_records = []
    for row in grouped_rows:
        strike = row["strike"]
        g = greeks_by_strike.get(strike) or {}
        ce_iv = row["ceIV"] if row["ceIV"] is not None else _finite_float(g.get("ceIV"))
        pe_iv = row["peIV"] if row["peIV"] is not None else _finite_float(g.get("peIV"))
        chain_df_records.append(
            {
                "strike": strike,
                "ceLTP": row["ceLTP"] if row["ceLTP"] is not None else nan,
                "peLTP": row["peLTP"] if row["peLTP"] is not None else nan,
                "ceBid": row.get("ceBid") if row.get("ceBid") is not None else nan,
                "ceAsk": row.get("ceAsk") if row.get("ceAsk") is not None else nan,
                "peBid": row.get("peBid") if row.get("peBid") is not None else nan,
                "peAsk": row.get("peAsk") if row.get("peAsk") is not None else nan,
                "ceIV": ce_iv if ce_iv is not None else nan,
                "peIV": pe_iv if pe_iv is not None else nan,
            }
        )
    chain_df = pd.DataFrame(chain_df_records) if chain_df_records else pd.DataFrame()
    greeks_df = pd.DataFrame(greeks_rows) if greeks_rows else None

    synthetic_future_raw = compute_synthetic_future(
        chain_df,
        spot=spot,
        atm_strike=atm_strike,
        dte=dte,
    )
    synthetic_future = _finite_float(synthetic_future_raw.get("price"))
    synthetic_basis = _finite_float(synthetic_future_raw.get("basis"))
    synthetic_future_details = format_synthetic_future_details(synthetic_future_raw)

    iv_skew_raw = compute_iv_skew_metrics(
        chain_df,
        greeks_table=greeks_df,
        spot=spot,
        atm_strike=atm_strike,
    )
    iv_skew_metrics = format_iv_skew_metrics(iv_skew_raw)
    atm_skew = _finite_float(iv_skew_raw.get("atm_iv_skew"))

    atm_ce_iv = iv_skew_metrics.get("atmCeIv")
    atm_pe_iv = iv_skew_metrics.get("atmPeIv")
    atm_iv_val = _finite_float(chain.get("atm_iv"))
    if atm_iv_val is None and atm_ce_iv is not None and atm_pe_iv is not None:
        atm_iv_val = round((atm_ce_iv + atm_pe_iv) * 0.5, 2)
    base_iv_dec = (atm_iv_val / 100.0) if (atm_iv_val is not None and atm_iv_val > 1.0) else (atm_iv_val or DEFAULT_BASE_IV)
    straddle_val = None
    if atm_strike is not None and grouped_rows:
        atm_row_ref = min(grouped_rows, key=lambda r: abs(r["strike"] - atm_strike))
        if atm_row_ref["ceLTP"] is not None and atm_row_ref["peLTP"] is not None:
            straddle_val = round(float(atm_row_ref["ceLTP"]) + float(atm_row_ref["peLTP"]), 2)
    iv_term_structure = build_iv_term_structure(
        {
            "expiry": expiry_label,
            "dte": dte,
            "atmIV": atm_iv_val,
            "atmCeIV": atm_ce_iv,
            "atmPeIV": atm_pe_iv,
            "straddle": straddle_val,
            "ivSkewMetrics": iv_skew_metrics,
        },
        iv_term_meta or {},
    )

    pcr_val = _finite_float((analysis or {}).get("put_call_oi_ratio"))
    if pcr_val is None and grouped_rows:
        tot_ce = sum(float(r["ceOI"] or 0.0) for r in grouped_rows)
        tot_pe = sum(float(r["peOI"] or 0.0) for r in grouped_rows)
        if tot_ce > 0:
            pcr_val = round(tot_pe / tot_ce, 2)
    pcr_contrarian = classify_pcr_contrarian(pcr_val)

    strategies: list[dict[str, Any]] = []
    suggested_strategy = ""
    auto_strategy: dict[str, Any] = {}
    if grouped_rows and atm_strike is not None and atm_strike > 0:
        strikes_sorted = [row["strike"] for row in grouped_rows]
        diffs = [
            strikes_sorted[idx + 1] - strikes_sorted[idx]
            for idx in range(len(strikes_sorted) - 1)
            if strikes_sorted[idx + 1] - strikes_sorted[idx] > 0
        ]
        strike_step_val = _finite_float(chain.get("strike_step")) or (min(diffs) if diffs else 50)
        strike_step_int = max(1, int(round(strike_step_val)))
        atm_row_strat = min(grouped_rows, key=lambda r: abs(r["strike"] - atm_strike))
        atm_int = int(round(atm_row_strat["strike"]))
        ce_atm_ltp = float(atm_row_strat["ceLTP"] or 0.0)
        pe_atm_ltp = float(atm_row_strat["peLTP"] or 0.0)
        chain_rows_for_strat = [
            {
                "strike": row["strike"],
                "ceLTP": float(row["ceLTP"] or 0.0),
                "peLTP": float(row["peLTP"] or 0.0),
            }
            for row in grouped_rows
        ]
        ltp_lookup = {
            int(round(r["strike"])): (r["ceLTP"], r["peLTP"])
            for r in chain_rows_for_strat
        }
        primary_bias = str(bias or "NEUTRAL").upper()
        greeks_ctx_for_strat = {
            "greeks_rows": greeks_rows,
            "spot": spot,
            "dte": dte,
            "base_iv": base_iv_dec,
            "lot_size": lot_size,
            "symbol": str(chain.get("symbol") or ""),
        }
        seen_names: set[str] = set()
        for candidate_bias in (primary_bias, "BULLISH", "BEARISH", "NEUTRAL"):
            ctx_strat = {
                "bias": candidate_bias.title(),
                "iv_rank": 35.0,
                "atm": atm_int,
                "strike_step": strike_step_int,
                "ce_premium": ce_atm_ltp,
                "pe_premium": pe_atm_ltp,
                "lot_size": lot_size,
                "expiry_label": expiry_label,
                "spot": spot,
                "dte": dte,
                "base_iv": base_iv_dec,
                "symbol": str(chain.get("symbol") or ""),
            }
            for item in build_strategies(ctx_strat, chain_rows=chain_rows_for_strat, greeks_rows=greeks_rows):
                name = str(item.get("name") or "")
                if name and name not in seen_names:
                    seen_names.add(name)
                    strategies.append(item)
        wing_ltp = {
            "pe_buy": ltp_lookup.get(atm_int - 2 * strike_step_int, (None, None))[1],
            "pe_sell": ltp_lookup.get(atm_int - strike_step_int, (None, None))[1],
            "ce_sell": ltp_lookup.get(atm_int + strike_step_int, (None, None))[0],
            "ce_buy": ltp_lookup.get(atm_int + 2 * strike_step_int, (None, None))[0],
        }
        suggested_strategy, auto_strategy = suggest_strategy(
            primary_bias,
            str(bias_strength or "WEAK").upper(),
            atm_int,
            strike_step_int,
            ce_atm_ltp,
            pe_atm_ltp,
            lot_size,
            expiry_label,
            0,
            "NORMAL",
            35.0,
            wing_ltp=wing_ltp,
        )
        align_strategies_with_auto_strategy(
            strategies,
            auto_strategy,
            fallback_expiry=expiry_label,
            greeks_context=greeks_ctx_for_strat,
        )

    active_signals = _build_commodity_active_signals(
        grouped_rows=grouped_rows,
        row_signals=row_signals,
        atm_strike=atm_strike,
        market_regime=market_regime,
        capital_confirmation=capital_confirmation,
        futures_options_divergence=futures_options_divergence,
        atm_skew=atm_skew,
        pcr_val=pcr_val,
        pcr_contrarian=pcr_contrarian,
        analysis=analysis,
    )

    # Specialized quant layers applicable to MCX options-on-futures (Black-76).
    # India VIX, NSE equity STT rules, and equity index dispersion are
    # intentionally omitted because they do not apply to MCX contracts.
    implied_distribution = compute_implied_distribution(
        grouped_rows,
        spot=spot,
        dte=dte,
        risk_free_rate=ANNUAL_RISK_FREE_RATE,
        dividend_yield=ANNUAL_RISK_FREE_RATE,
        synthetic_future=spot,
    )
    microstructure = compute_chain_microstructure(grouped_rows, spot=spot)
    round_number_anchors = compute_round_number_anchoring(
        grouped_rows,
        spot=spot,
        symbol=str(chain.get("symbol") or ""),
    )
    higher_order_greeks = compute_higher_order_greeks_summary(
        grouped_rows,
        spot=spot,
        dte=dte,
        lot_size=lot_size,
        base_iv=base_iv_dec,
        risk_free_rate=ANNUAL_RISK_FREE_RATE,
        dividend_yield=ANNUAL_RISK_FREE_RATE,
    )
    svi_fit = fit_svi_smile(
        grouped_rows,
        spot=spot,
        dte=dte,
        synthetic_future=spot,
        risk_free_rate=ANNUAL_RISK_FREE_RATE,
        dividend_yield=ANNUAL_RISK_FREE_RATE,
    )
    var_swap_strip = detect_variance_swap_strip(grouped_rows, spot=spot)
    rough_vol = compute_rough_vol_hurst(iv_term_structure)
    margin_relief_wings = detect_margin_relief_wings(grouped_rows, spot=spot)
    tick_friction = compute_tick_friction_scan(grouped_rows)
    if implied_distribution.get("available") and implied_distribution.get("isBimodal"):
        modes = implied_distribution.get("modes") or []
        peaks_txt = " / ".join(
            f"{m['strike']:g}" for m in modes[:2] if isinstance(m, dict) and m.get("strike") is not None
        )
        active_signals.append(
            {
                "id": "vol:rnd-bimodal",
                "text": f"Bimodal implied distribution{f' (peaks {peaks_txt})' if peaks_txt else ''} — binary move priced in",
                "severity": "warn",
                "observedAt": datetime.now(timezone.utc).isoformat(),
            }
        )

    return {
        "vol_oi_ratios": vol_oi_ratios,
        "footprint_ranked": footprint_ranked,
        "footprint_scores": footprint_scores,
        "footprint_factors": footprint_factors,
        "capital_concentration": capital_concentration,
        "capital_ce_wall_strike": int(capital_summary["ce_capital_wall_strike"])
        if capital_summary.get("ce_capital_wall_strike")
        else 0,
        "capital_pe_wall_strike": int(capital_summary["pe_capital_wall_strike"])
        if capital_summary.get("pe_capital_wall_strike")
        else 0,
        "market_regime": market_regime,
        "smart_money_summary": smart_money_summary,
        "capital_confirmation": capital_confirmation,
        "futures_options_divergence": futures_options_divergence,
        "synthetic_future": synthetic_future,
        "synthetic_basis": synthetic_basis,
        "synthetic_future_details": synthetic_future_details,
        "atm_skew": atm_skew,
        "iv_skew_metrics": iv_skew_metrics,
        "iv_term_structure": iv_term_structure,
        "pcr_contrarian": pcr_contrarian,
        "fut_oi": fut_oi,
        "fut_oi_chg": fut_oi_chg,
        "fut_oi_chg_pct": round(fut_oi_chg_pct, 2) if fut_oi_chg_pct is not None else None,
        "row_signals": row_signals,
        "active_signals": active_signals,
        "strategies": strategies,
        "suggested_strategy": suggested_strategy,
        "auto_strategy": auto_strategy,
        "implied_distribution": implied_distribution,
        "microstructure": microstructure,
        "round_number_anchors": round_number_anchors,
        "higher_order_greeks": higher_order_greeks,
        "svi_fit": svi_fit,
        "var_swap_strip": var_swap_strip,
        "rough_vol": rough_vol,
        "margin_relief_wings": margin_relief_wings,
        "tick_friction": tick_friction,
    }
