"""
oi/chain_metrics.py
--------------------
Chain-level metrics computed once per EngineResult pass: the canonical
ATM±N strike-window slice, max pain, total PCR, the full-chain Greeks
table (+ GEX summary), smart-money ranking, per-strike volume/OI ratios,
and IV Rank / HV30.

Moved from engine.py (Step 4a of the v3 migration plan). Pure move +
rename only: no behavioral changes, no signature changes.
"""

from __future__ import annotations

import math

import numpy as np
import pandas as pd

from oi.pricing import (
    ANNUAL_RISK_FREE_RATE,
    DEFAULT_BASE_IV,
    _IV_SKEW_FLOOR,
    _MIN_T_YEARS,
    bs_greeks_vectorized,
)

__all__ = [
    "_atm_window",
    "compute_max_pain",
    "compute_max_pain_details",
    "compute_max_pain_details_from_oi",
    "compute_max_pain_from_oi",
    "compute_total_pcr",
    "compute_volume_pcr",
    "compute_oi_change_pcr",
    "detect_oi_migration",
    "classify_iv_premium_context",
    "compute_synthetic_future",
    "compute_iv_skew_metrics",
    "_build_greeks_table",
    "_summarize_gex",
    "_build_smart_money_top",
    "_build_vol_oi_ratios",
    "_compute_iv_rank_hv30",
    "assess_chain_quality",
    "compute_expected_move",
    "compute_iv_percentile",
    "detect_unusual_vol_oi",
    "detect_vol_oi_churn",
]


def _safe_num(value, default=0.0):
    """Coerce a chain cell to a finite float without presenter imports."""
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return default if pd.isna(parsed) else parsed


# ===========================================================================
# Strike-window helper (the single canonical ATM±N slice — was duplicated
# 5 independent ways across greeks_dashboard.py, iv_surface.py, oi_flow.py,
# option_chain.py, and option_chain_renderer.py before this refactor)
# ===========================================================================

def _atm_window(df: pd.DataFrame, atm: float, strike_step: int,
                 n_strikes_each_side: int) -> pd.DataFrame:
    """Returns df sliced to strikes within n_strikes_each_side*step (+1 pt
    slack) of atm, sorted by StrikePrice. Matches the slicing logic that was
    duplicated (with minor variations) across greeks_dashboard/iv_surface/
    oi_flow/option_chain_renderer."""
    return (
        df[df['StrikePrice'].apply(
            lambda k: abs(k - atm) <= n_strikes_each_side * strike_step + 1
        )]
        .sort_values('StrikePrice')
        .reset_index(drop=True)
    )


# ===========================================================================
# Max pain (was hardcoded to `atm` in option_chain.py's ctx_dict; the real
# O(n^2) calculation existed only inside oi_flow.py, used locally there)
# ===========================================================================

def _nonneg_float(value) -> float:
    """Parse value as a non-negative finite float, defaulting to 0.0."""
    parsed = _safe_num(value, 0.0)
    return parsed if math.isfinite(parsed) and parsed > 0.0 else 0.0


def compute_max_pain_details_from_oi(
    strikes,
    ce_oi: dict,
    pe_oi: dict,
    ce_ltp: dict | None = None,
    pe_ltp: dict | None = None,
) -> dict:
    """Compute Max Pain strike and worthless-premium breakdown at expiry.

    When option premiums (``ce_ltp`` / ``pe_ltp``) are provided, each strike's
    net seller pain beyond collected premium is:
    - Calls at strike ``K``: ``CE_OI * max(0, (S - K) - CE_LTP)``
    - Puts at strike ``K``: ``PE_OI * max(0, (K - S) - PE_LTP)``
    If ``ce_ltp`` and ``pe_ltp`` are omitted (or zero), this reduces to the
    classic intrinsic OI max-pain formulation.
    """
    strikes_list = [k for k in (strikes or []) if k is not None]
    if not strikes_list:
        return {
            "strike": None,
            "ce_worthless_above": 0.0,
            "pe_worthless_below": 0.0,
            "total_worthless": 0.0,
            "premium_adjusted": False,
        }
    ce_ltp_map = ce_ltp or {}
    pe_ltp_map = pe_ltp or {}
    rows = [
        (
            k,
            _nonneg_float(ce_oi.get(k, 0)),
            _nonneg_float(pe_oi.get(k, 0)),
            _nonneg_float(ce_ltp_map.get(k, 0)),
            _nonneg_float(pe_ltp_map.get(k, 0)),
        )
        for k in strikes_list
    ]
    premium_adjusted = any(c_prem > 0.0 or p_prem > 0.0 for _, _, _, c_prem, p_prem in rows)
    best_strike, best_loss = None, None
    for candidate in strikes_list:
        loss = 0.0
        for k, c_oi, p_oi, c_prem, p_prem in rows:
            if candidate > k:
                net_call = (candidate - k) - c_prem
                if net_call > 0.0:
                    loss += c_oi * net_call
            elif candidate < k:
                net_put = (k - candidate) - p_prem
                if net_put > 0.0:
                    loss += p_oi * net_put
        if best_loss is None or loss < best_loss:
            best_loss, best_strike = loss, candidate
    ce_worthless_above = sum(
        c_oi * c_prem for k, c_oi, _, c_prem, _ in rows if k >= best_strike
    )
    pe_worthless_below = sum(
        p_oi * p_prem for k, _, p_oi, _, p_prem in rows if k <= best_strike
    )
    return {
        "strike": best_strike,
        "ce_worthless_above": round(ce_worthless_above, 2),
        "pe_worthless_below": round(pe_worthless_below, 2),
        "total_worthless": round(ce_worthless_above + pe_worthless_below, 2),
        "premium_adjusted": premium_adjusted,
    }


def compute_max_pain_from_oi(
    strikes,
    ce_oi: dict,
    pe_oi: dict,
    ce_ltp: dict | None = None,
    pe_ltp: dict | None = None,
):
    """Canonical O(n^2) max-pain strike calculation shared across segments."""
    return compute_max_pain_details_from_oi(
        strikes, ce_oi, pe_oi, ce_ltp=ce_ltp, pe_ltp=pe_ltp
    )["strike"]


def compute_max_pain_details(df: pd.DataFrame) -> dict:
    """Compute Max Pain strike and worthless-premium breakdown from a chain DataFrame."""
    chain = df.dropna(subset=['StrikePrice']).copy()
    chain['CE_OI'] = chain['CE_OI'].fillna(0)
    chain['PE_OI'] = chain['PE_OI'].fillna(0)

    strikes = chain['StrikePrice'].tolist()
    ce_oi = dict(zip(chain['StrikePrice'], chain['CE_OI']))
    pe_oi = dict(zip(chain['StrikePrice'], chain['PE_OI']))
    ce_ltp = (
        dict(zip(chain['StrikePrice'], chain['CE_LTP'].fillna(0)))
        if 'CE_LTP' in chain.columns
        else None
    )
    pe_ltp = (
        dict(zip(chain['StrikePrice'], chain['PE_LTP'].fillna(0)))
        if 'PE_LTP' in chain.columns
        else None
    )
    return compute_max_pain_details_from_oi(
        strikes, ce_oi, pe_oi, ce_ltp=ce_ltp, pe_ltp=pe_ltp
    )


def compute_max_pain(df: pd.DataFrame) -> float:
    return compute_max_pain_details(df)["strike"]


def compute_oi_change_pcr(df: pd.DataFrame) -> float:
    """Return change-in-OI PCR only when net call OI is building."""
    ce = float(df["CE_ChgOI"].sum(min_count=1))
    pe = float(df["PE_ChgOI"].sum(min_count=1))
    if not math.isfinite(ce) or not math.isfinite(pe) or ce <= 0:
        return float("nan")
    return pe / ce


def compute_total_pcr(df: pd.DataFrame) -> float:
    total_ce = df['CE_OI'].fillna(0).sum()
    total_pe = df['PE_OI'].fillna(0).sum()
    return round(total_pe / total_ce, 2) if total_ce > 0 else 0.0


def compute_volume_pcr(df: pd.DataFrame) -> float | None:
    """Return chain-wide Volume PCR (total PE volume / total CE volume)."""
    if df is None or getattr(df, "empty", True):
        return None
    if "CE_Volume" not in df.columns or "PE_Volume" not in df.columns:
        return None
    total_ce_vol = float(pd.to_numeric(df["CE_Volume"], errors="coerce").fillna(0.0).sum())
    total_pe_vol = float(pd.to_numeric(df["PE_Volume"], errors="coerce").fillna(0.0).sum())
    if not (math.isfinite(total_ce_vol) and math.isfinite(total_pe_vol)) or total_ce_vol <= 0:
        return None
    return round(total_pe_vol / total_ce_vol, 2)


def detect_oi_migration(
    vel_df: pd.DataFrame | None,
    *,
    window: int = 15,
    min_abs_doi: float = 0.0,
) -> dict:
    """Detect intraday OI wall rolling (unwinding at one strike, building at another).

    Uses the requested velocity window (default 15m, falls back to 5m if empty).
    """
    empty = {"available": False, "windowMinutes": None, "call": None, "put": None}
    if vel_df is None or getattr(vel_df, "empty", True):
        return empty
    if "strike" not in vel_df.columns or "ceDOI" not in vel_df.columns or "peDOI" not in vel_df.columns:
        return empty

    chosen_window = window
    subset = vel_df[vel_df["window"] == window] if "window" in vel_df.columns else vel_df
    if subset.empty and "window" in vel_df.columns:
        chosen_window = 5
        subset = vel_df[vel_df["window"] == 5]
    if subset.empty or len(subset) < 2:
        return empty

    def _side_migration(doi_col: str, now_col: str, side: str) -> dict | None:
        rows = []
        for row in subset.to_dict("records"):
            strike = _safe_num(row.get("strike"), 0.0)
            doi = _safe_num(row.get(doi_col), 0.0)
            oi_now = _safe_num(row.get(now_col), 0.0) if now_col in subset.columns else 0.0
            if strike <= 0 or not math.isfinite(doi):
                continue
            rows.append((strike, doi, oi_now))
        if len(rows) < 2:
            return None
        unwind = min(rows, key=lambda r: r[1])
        build = max(rows, key=lambda r: r[1])
        if unwind[1] >= 0 or build[1] <= 0 or unwind[0] == build[0]:
            return None
        # Require meaningful relative shift when OI baseline is present
        if unwind[2] > 0 and abs(unwind[1]) / max(unwind[2] - unwind[1], 1.0) < 0.01:
            return None
        if build[2] > 0 and build[1] / max(build[2], 1.0) < 0.01:
            return None
        if min_abs_doi > 0 and (abs(unwind[1]) < min_abs_doi or build[1] < min_abs_doi):
            return None
        direction = "UP" if build[0] > unwind[0] else "DOWN"
        if side == "CE":
            meaning = "resistance rolling up (bullish)" if direction == "UP" else "resistance shifting down (bearish)"
        else:
            meaning = "support rolling up (bullish)" if direction == "UP" else "support shifting down (bearish)"
        return {
            "fromStrike": int(unwind[0]) if float(unwind[0]).is_integer() else round(unwind[0], 2),
            "toStrike": int(build[0]) if float(build[0]).is_integer() else round(build[0], 2),
            "direction": direction,
            "unwindDOI": round(unwind[1], 0),
            "buildDOI": round(build[1], 0),
            "meaning": meaning,
        }

    call_mig = _side_migration("ceDOI", "ceNow", "CE")
    put_mig = _side_migration("peDOI", "peNow", "PE")
    return {
        "available": True,
        "windowMinutes": chosen_window,
        "call": call_mig,
        "put": put_mig,
    }


def classify_iv_premium_context(
    vel_df: pd.DataFrame | None,
    *,
    atm_strike: float | None = None,
    window: int = 15,
    iv_eps: float = 0.05,
    ltp_pct_eps: float = 0.25,
) -> dict:
    """Pair ΔIV with ΔPremium at the ATM strike to classify volatility/demand context."""
    empty = {"available": False, "windowMinutes": None, "strike": None, "ce": None, "pe": None}
    if vel_df is None or getattr(vel_df, "empty", True):
        return empty
    if "strike" not in vel_df.columns:
        return empty
    if "ceIVChange" not in vel_df.columns and "peIVChange" not in vel_df.columns:
        return empty

    chosen_window = window
    subset = vel_df[vel_df["window"] == window] if "window" in vel_df.columns else vel_df
    if subset.empty and "window" in vel_df.columns:
        chosen_window = 5
        subset = vel_df[vel_df["window"] == 5]
    if subset.empty:
        return empty

    records = subset.to_dict("records")
    if atm_strike is not None and math.isfinite(float(atm_strike)) and float(atm_strike) > 0:
        target = min(records, key=lambda r: abs(_safe_num(r.get("strike"), 0.0) - float(atm_strike)))
    else:
        target = records[len(records) // 2]

    def _classify_leg(iv_chg_raw, ltp_chg_raw) -> dict | None:
        if iv_chg_raw is None or ltp_chg_raw is None:
            return None
        iv_chg = _safe_num(iv_chg_raw, float("nan"))
        ltp_chg = _safe_num(ltp_chg_raw, float("nan"))
        if not (math.isfinite(iv_chg) and math.isfinite(ltp_chg)):
            return None
        if abs(iv_chg) < iv_eps and abs(ltp_chg) < ltp_pct_eps:
            label = "Flat"
        elif iv_chg >= iv_eps and ltp_chg >= ltp_pct_eps:
            label = "Event / Expansion Demand"
        elif iv_chg <= -iv_eps and ltp_chg >= ltp_pct_eps:
            label = "Localized Demand / Crowding"
        elif iv_chg >= iv_eps and ltp_chg <= -ltp_pct_eps:
            label = "Hedging / Skew Bid"
        elif iv_chg <= -iv_eps and ltp_chg <= -ltp_pct_eps:
            label = "IV Crush / Decay"
        else:
            label = "Mixed"
        return {
            "label": label,
            "ivChange": round(iv_chg, 2),
            "ltpChangePct": round(ltp_chg, 2),
        }

    strike_val = _safe_num(target.get("strike"), 0.0)
    return {
        "available": True,
        "windowMinutes": chosen_window,
        "strike": int(strike_val) if float(strike_val).is_integer() else round(strike_val, 2),
        "ce": _classify_leg(target.get("ceIVChange"), target.get("ceLTPChangePct")),
        "pe": _classify_leg(target.get("peIVChange"), target.get("peLTPChangePct")),
    }


def compute_synthetic_future(
    df: pd.DataFrame,
    spot: float = 0.0,
    atm_strike: float | None = None,
    dte: float = 0.0,
    risk_free_rate: float = ANNUAL_RISK_FREE_RATE,
) -> dict:
    """Estimate the expiry's synthetic futures price via Put-Call Parity.

    Uses F_syn = K + exp(r * T) * (C - P) across up to the 3 closest valid
    near-ATM strikes (median to resist single-strike tick outliers). Prefers
    two-sided mid-prices when both Call and Put bid/ask are valid; falls back
    to LTP otherwise. Fails closed (price=None) when no valid pair exists.
    """
    unavailable = {
        "price": None,
        "basis": None,
        "strike": None,
        "price_basis": "unavailable",
        "strikes_used": 0,
    }
    if df is None or getattr(df, "empty", True):
        return unavailable

    def _pick_col(*names: str) -> str | None:
        for name in names:
            if name in df.columns:
                return name
        return None

    strike_col = _pick_col("StrikePrice", "strike")
    ce_ltp_col = _pick_col("CE_LTP", "ce_ltp", "ceLTP")
    pe_ltp_col = _pick_col("PE_LTP", "pe_ltp", "peLTP")
    if not strike_col or not ce_ltp_col or not pe_ltp_col:
        return unavailable

    ce_bid_col = _pick_col("CE_BidPrice", "ce_bid", "ceBid")
    ce_ask_col = _pick_col("CE_AskPrice", "ce_ask", "ceAsk")
    pe_bid_col = _pick_col("PE_BidPrice", "pe_bid", "peBid")
    pe_ask_col = _pick_col("PE_AskPrice", "pe_ask", "peAsk")

    t_years = max(float(dte or 0.0), 0.0) / 365.0
    carry = math.exp(float(risk_free_rate) * t_years) if t_years > 0 else 1.0

    candidates = []
    for row in df.to_dict("records"):
        strike = _safe_num(row.get(strike_col), 0.0)
        if not math.isfinite(strike) or strike <= 0:
            continue

        ce_bid = _safe_num(row.get(ce_bid_col), 0.0) if ce_bid_col else 0.0
        ce_ask = _safe_num(row.get(ce_ask_col), 0.0) if ce_ask_col else 0.0
        pe_bid = _safe_num(row.get(pe_bid_col), 0.0) if pe_bid_col else 0.0
        pe_ask = _safe_num(row.get(pe_ask_col), 0.0) if pe_ask_col else 0.0

        has_mid = (
            ce_bid > 0.0 and ce_ask >= ce_bid and ce_ask > 0.0
            and pe_bid > 0.0 and pe_ask >= pe_bid and pe_ask > 0.0
        )
        if has_mid:
            ce_px = (ce_bid + ce_ask) * 0.5
            pe_px = (pe_bid + pe_ask) * 0.5
            basis_label = "mid-price"
        else:
            ce_px = _safe_num(row.get(ce_ltp_col), 0.0)
            pe_px = _safe_num(row.get(pe_ltp_col), 0.0)
            if not (math.isfinite(ce_px) and math.isfinite(pe_px) and ce_px > 0.0 and pe_px > 0.0):
                continue
            basis_label = "LTP"

        syn_val = strike + carry * (ce_px - pe_px)
        if math.isfinite(syn_val) and syn_val > 0.0:
            candidates.append((strike, syn_val, basis_label))

    if not candidates:
        return unavailable

    ref = _safe_num(atm_strike, 0.0)
    if ref <= 0.0:
        ref = _safe_num(spot, 0.0)
    if ref > 0.0:
        candidates.sort(key=lambda item: (abs(item[0] - ref), item[0]))
        selected = candidates[:3]
    else:
        candidates.sort(key=lambda item: item[0])
        mid_idx = len(candidates) // 2
        lo = max(0, mid_idx - 1)
        selected = candidates[lo : lo + 3]

    syn_price = float(np.median([item[1] for item in selected]))
    basis_labels = {item[2] for item in selected}
    price_basis = next(iter(basis_labels)) if len(basis_labels) == 1 else "mixed"
    spot_val = _safe_num(spot, 0.0)
    syn_basis = round(syn_price - spot_val, 2) if spot_val > 0.0 else None
    ref_strike = selected[0][0]
    ref_strike_out = int(ref_strike) if float(ref_strike).is_integer() else round(ref_strike, 2)

    return {
        "price": round(syn_price, 2),
        "basis": syn_basis,
        "strike": ref_strike_out,
        "price_basis": price_basis,
        "strikes_used": len(selected),
    }


def _iv_pct(value) -> float | None:
    parsed = _safe_num(value, 0.0)
    if not math.isfinite(parsed) or parsed <= 0.0:
        return None
    return parsed * 100.0 if parsed <= 1.0 else parsed


def compute_iv_skew_metrics(
    df: pd.DataFrame,
    greeks_table: pd.DataFrame | None = None,
    spot: float = 0.0,
    atm_strike: float | None = None,
) -> dict:
    """Compute live option-IV skew (ATM PE-CE spread, 25D wing skew, smile slope).

    Convention:
      - ``wing_skew_25d = otm_put_iv_25d - otm_call_iv_25d`` (positive = downside
        put protection bid richer than upside calls).
      - ``atm_iv_skew = atm_pe_iv - atm_ce_iv``.
      - ``smile_slope = avg(otm_put_iv_25d, otm_call_iv_25d) - atm_avg_iv``
        (positive = wings priced above ATM, classic volatility smile).
    """
    empty = {
        "atm_ce_iv": None,
        "atm_pe_iv": None,
        "atm_iv_skew": None,
        "otm_put_iv_25d": None,
        "otm_call_iv_25d": None,
        "wing_skew_25d": None,
        "smile_slope": None,
        "skew_regime": "Unavailable",
    }
    if df is None or getattr(df, "empty", True):
        return empty

    strike_col = "StrikePrice" if "StrikePrice" in df.columns else ("strike" if "strike" in df.columns else None)
    ce_iv_col = "CE_IV" if "CE_IV" in df.columns else ("ce_iv" if "ce_iv" in df.columns else ("ceIV" if "ceIV" in df.columns else None))
    pe_iv_col = "PE_IV" if "PE_IV" in df.columns else ("pe_iv" if "pe_iv" in df.columns else ("peIV" if "peIV" in df.columns else None))
    if not strike_col or not ce_iv_col or not pe_iv_col:
        return empty

    rows = []
    for row in df.to_dict("records"):
        strike = _safe_num(row.get(strike_col), 0.0)
        if not math.isfinite(strike) or strike <= 0.0:
            continue
        rows.append((strike, _iv_pct(row.get(ce_iv_col)), _iv_pct(row.get(pe_iv_col))))
    if not rows:
        return empty
    rows.sort(key=lambda item: item[0])

    ref = _safe_num(atm_strike, 0.0)
    if ref <= 0.0:
        ref = _safe_num(spot, 0.0)
    if ref <= 0.0:
        ref = rows[len(rows) // 2][0]

    atm_row = min(rows, key=lambda item: abs(item[0] - ref))
    atm_k, atm_ce_iv, atm_pe_iv = atm_row
    atm_vals = [v for v in (atm_ce_iv, atm_pe_iv) if v is not None]
    atm_avg = sum(atm_vals) / len(atm_vals) if atm_vals else None
    atm_iv_skew = (
        round(atm_pe_iv - atm_ce_iv, 2)
        if atm_ce_iv is not None and atm_pe_iv is not None
        else None
    )

    delta_by_strike = {}
    if greeks_table is not None and not getattr(greeks_table, "empty", True):
        g_strike_col = "Strike" if "Strike" in greeks_table.columns else ("strike" if "strike" in greeks_table.columns else None)
        if g_strike_col:
            for g in greeks_table.to_dict("records"):
                gk = _safe_num(g.get(g_strike_col), 0.0)
                if gk > 0:
                    delta_by_strike[gk] = (
                        _safe_num(g.get("cDelta"), float("nan")),
                        _safe_num(g.get("pDelta"), float("nan")),
                    )

    put_25d_cands = []
    call_25d_cands = []
    for strike, ce_iv, pe_iv in rows:
        cd, pd_val = delta_by_strike.get(strike, (float("nan"), float("nan")))
        if pe_iv is not None and strike < atm_k and math.isfinite(pd_val) and -0.45 <= pd_val <= -0.05:
            put_25d_cands.append((abs(abs(pd_val) - 0.25), pe_iv))
        if ce_iv is not None and strike > atm_k and math.isfinite(cd) and 0.05 <= cd <= 0.45:
            call_25d_cands.append((abs(cd - 0.25), ce_iv))

    otm_put_iv = min(put_25d_cands, key=lambda x: x[0])[1] if put_25d_cands else None
    otm_call_iv = min(call_25d_cands, key=lambda x: x[0])[1] if call_25d_cands else None

    if otm_put_iv is None:
        otm_puts = [(strike, pe_iv) for strike, _, pe_iv in rows if strike < atm_k and pe_iv is not None]
        if otm_puts:
            idx = max(0, len(otm_puts) - min(2, len(otm_puts)))
            otm_put_iv = otm_puts[idx][1]
    if otm_call_iv is None:
        otm_calls = [(strike, ce_iv) for strike, ce_iv, _ in rows if strike > atm_k and ce_iv is not None]
        if otm_calls:
            idx = min(len(otm_calls) - 1, 1)
            otm_call_iv = otm_calls[idx][1]

    wing_skew_25d = (
        round(otm_put_iv - otm_call_iv, 2)
        if otm_put_iv is not None and otm_call_iv is not None
        else None
    )
    smile_slope = (
        round(((otm_put_iv + otm_call_iv) * 0.5) - atm_avg, 2)
        if otm_put_iv is not None and otm_call_iv is not None and atm_avg is not None
        else None
    )
    if wing_skew_25d is None:
        skew_regime = "Unavailable"
    elif wing_skew_25d >= 1.0:
        skew_regime = "Put Skew"
    elif wing_skew_25d <= -1.0:
        skew_regime = "Call Skew"
    else:
        skew_regime = "Flat"

    return {
        "atm_ce_iv": round(atm_ce_iv, 2) if atm_ce_iv is not None else None,
        "atm_pe_iv": round(atm_pe_iv, 2) if atm_pe_iv is not None else None,
        "atm_iv_skew": atm_iv_skew,
        "otm_put_iv_25d": round(otm_put_iv, 2) if otm_put_iv is not None else None,
        "otm_call_iv_25d": round(otm_call_iv, 2) if otm_call_iv is not None else None,
        "wing_skew_25d": wing_skew_25d,
        "smile_slope": smile_slope,
        "skew_regime": skew_regime,
    }


# ===========================================================================
# Greeks table (was independently recomputed in greeks_dashboard.py via its
# own bs_delta/bs_gamma/bs_theta/bs_vega calls over the same strike window
# oi_analysis.build_master_table_nse already prices)
# ===========================================================================

def _build_greeks_table(df: pd.DataFrame, spot: float, base_iv: float,
                          dte: int, lot_size: int,
                          use_live_iv: bool = True, q: float = 0.0,
                          oi_includes_lot_size: bool = False) -> pd.DataFrame:
    """Per-strike CE/PE Greeks + Net GEX over the full master chain, computed once.

    UPGRADE (was: single synthetic skew IV fed into both legs, so
    pGamma/pVega were literally aliased to the CE-side values — not an
    approximation, an exact identity, since BS gamma has no call/put branch
    and both legs got the same (S,K,T,r,sigma) inputs). Real CE/PE gamma
    divergence only exists if the two legs are priced off *different*
    IVs — i.e. the market's actual put/call skew. This now reads live
    CE_IV/PE_IV off the chain per strike and prices each leg's Greeks
    independently. Falls back to the old synthetic get_iv_skew() curve,
    per leg, whenever the live IV for that strike is missing/zero/NaN
    (illiquid far-OTM strikes commonly have no live IV yet) — so this
    degrades gracefully rather than raising or fabricating a number.
    Set use_live_iv=False to restore the exact prior symmetric-IV behavior
    if a downstream consumer needs numbers to stay bit-identical.
    """
    if df is None or df.empty:
        return pd.DataFrame(columns=[
            'Strike', 'cDelta', 'cGamma', 'cTheta', 'cVega',
            'pDelta', 'pGamma', 'pTheta', 'pVega',
            'netGEX', 'netVEX', 'netCEX',
            'iv', 'ce_iv', 'pe_iv',
        ])

    strike_col = 'strike' if 'strike' in df.columns else 'StrikePrice'
    ce_oi_col  = 'ce_oi'  if 'ce_oi'  in df.columns else 'CE_OI'
    pe_oi_col  = 'pe_oi'  if 'pe_oi'  in df.columns else 'PE_OI'
    ce_iv_col  = 'ce_iv'  if 'ce_iv'  in df.columns else 'CE_IV'
    pe_iv_col  = 'pe_iv'  if 'pe_iv'  in df.columns else 'PE_IV'

    strikes_arr = pd.to_numeric(df[strike_col], errors='coerce').to_numpy(dtype=np.float64)
    ce_oi_arr = pd.to_numeric(df[ce_oi_col], errors='coerce').fillna(0.0).to_numpy(dtype=np.float64)
    pe_oi_arr = pd.to_numeric(df[pe_oi_col], errors='coerce').fillna(0.0).to_numpy(dtype=np.float64)

    eff_base_iv = base_iv if base_iv > 0 else DEFAULT_BASE_IV
    skew_iv_arr = np.maximum(eff_base_iv + (-0.0002) * (strikes_arr - spot), _IV_SKEW_FLOOR)

    def _leg_iv_arr(col_name: str) -> np.ndarray:
        if not use_live_iv or col_name not in df.columns:
            return skew_iv_arr
        raw = pd.to_numeric(df[col_name], errors='coerce').to_numpy(dtype=np.float64)
        valid = np.isfinite(raw) & (raw > 0)
        normalized = np.where(raw > 1.0, raw / 100.0, raw)
        return np.where(valid, normalized, skew_iv_arr)

    ce_iv_arr = _leg_iv_arr(ce_iv_col)
    pe_iv_arr = _leg_iv_arr(pe_iv_col)
    t_arr = np.full(strikes_arr.shape, max(dte / 365.0, _MIN_T_YEARS), dtype=np.float64)
    r_param = ANNUAL_RISK_FREE_RATE

    c_d, c_g, c_t, c_v, _c_r, c_ch, c_vn = bs_greeks_vectorized(spot, strikes_arr, t_arr, r_param, q, ce_iv_arr, "CE")
    p_d, p_g, p_t, p_v, _p_r, p_ch, p_vn = bs_greeks_vectorized(spot, strikes_arr, t_arr, r_param, q, pe_iv_arr, "PE")
    # Callers pass `oi_includes_lot_size=True` when df comes from `master`
    # (build_master_table_nse already multiplies OI by lot_size).
    oi_lot_factor = 1.0 if oi_includes_lot_size else float(lot_size)
    scale = oi_lot_factor * spot / 1_000_000_000
    gex_arr = (ce_oi_arr * c_g - pe_oi_arr * p_g) * scale
    # bs_vanna is dDelta/dVol per 1.0 (100% vol); scale by 0.01 for per-1% IV move.
    vex_arr = (ce_oi_arr * c_vn - pe_oi_arr * p_vn) * scale * 0.01
    # bs_charm is dDelta/dT per year; divide by 365 for per-calendar-day decay.
    cex_arr = (ce_oi_arr * c_ch - pe_oi_arr * p_ch) * scale / 365.0

    return pd.DataFrame({
        'Strike': df[strike_col].to_numpy(),
        'cDelta': c_d, 'cGamma': c_g, 'cTheta': c_t, 'cVega': c_v,
        'pDelta': p_d, 'pGamma': p_g, 'pTheta': p_t, 'pVega': p_v,
        'netGEX': gex_arr,
        'netVEX': vex_arr,
        'netCEX': cex_arr,
        'iv': ce_iv_arr,
        'ce_iv': ce_iv_arr, 'pe_iv': pe_iv_arr,
    })


def _summarize_gex(
    greeks_table: pd.DataFrame,
    dte: int | None = None,
    spot: float | None = None,
) -> dict:
    """Roll per-strike netGEX/netVEX/netCEX up into a single dealer-exposure summary.

    Includes total GEX, Vanna Exposure (VEX), Charm Exposure (CEX), the
    cumulative-GEX flip strike (skipping near-zero wing strikes, linearly
    interpolated, nearest ``spot`` when provided), and the dominant gamma-pin
    strike (flagged ``pin_active`` inside the final two days to expiry).
    """
    if greeks_table is None or greeks_table.empty or "netGEX" not in greeks_table.columns:
        return {
            "total_gex": 0.0,
            "gex_regime": "unknown",
            "gamma_flip_strike": None,
            "total_vex": 0.0,
            "total_cex": 0.0,
            "pin_strike": None,
            "pin_active": False,
        }

    sorted_tbl = greeks_table.sort_values("Strike")
    total_gex = float(sorted_tbl["netGEX"].sum())
    total_vex = float(sorted_tbl["netVEX"].sum()) if "netVEX" in sorted_tbl.columns else 0.0
    total_cex = float(sorted_tbl["netCEX"].sum()) if "netCEX" in sorted_tbl.columns else 0.0

    # Canonical Gamma Flip (matches frontend findGammaFlipStrike):
    # - Skip near-zero wing strikes (|netGEX| < _GEX_FLIP_EPS) so a 0.0 -> -eps
    #   transition at the lowest deep-OTM put never triggers a fake flip.
    # - Track cumulative netGEX across active strikes and linearly interpolate
    #   every true sign crossing.
    # - Select the crossing nearest `spot` when provided (else the first).
    gex_flip_eps = 1e-6
    crossings: list[float] = []
    cum = 0.0
    prev_strike: float | None = None
    prev_cum: float | None = None
    for row_strike, row_gex in zip(
        sorted_tbl["Strike"].to_numpy(dtype=float),
        sorted_tbl["netGEX"].fillna(0.0).to_numpy(dtype=float),
    ):
        if not (math.isfinite(row_strike) and math.isfinite(row_gex)):
            continue
        if abs(row_gex) < gex_flip_eps:
            continue
        cum += row_gex
        if abs(cum) < gex_flip_eps:
            continue
        if prev_strike is not None and prev_cum is not None and prev_cum * cum < 0.0:
            ratio = abs(prev_cum) / (abs(prev_cum) + abs(cum))
            crossings.append(prev_strike + ratio * (row_strike - prev_strike))
        prev_strike = row_strike
        prev_cum = cum

    flip_strike = None
    if crossings:
        spot_num = _safe_num(spot, 0.0)
        if math.isfinite(spot_num) and spot_num > 0.0:
            flip_strike = round(min(crossings, key=lambda k: abs(k - spot_num)), 2)
        else:
            flip_strike = round(crossings[0], 2)

    pin_strike = None
    abs_gex = sorted_tbl["netGEX"].abs()
    if not abs_gex.empty and float(abs_gex.max()) > 0:
        pin_strike = float(sorted_tbl.loc[abs_gex.idxmax(), "Strike"])
    pin_active = bool(pin_strike is not None and dte is not None and int(dte) <= 2)

    return {
        "total_gex": round(total_gex, 4),   # ₹ billions, same convention as netGEX
        "gex_regime": "positive" if total_gex > 0 else "negative",
        "gamma_flip_strike": flip_strike,
        "total_vex": round(total_vex, 4),   # ₹ billions, dealer vanna exposure
        "total_cex": round(total_cex, 4),   # ₹ billions, dealer charm exposure
        "pin_strike": pin_strike,
        "pin_active": pin_active,
    }


# ===========================================================================
# Smart-money ranking (was inline inside dashboard_modules.render_smart_money
# / the now-deleted dashboard_intelligence.py duplicate)
# ===========================================================================

def _build_smart_money_top(df: pd.DataFrame, top_n: int = 4) -> pd.DataFrame:
    df_scores = df.copy()
    ce_vol = df_scores['CE_Volume'].fillna(0) if 'CE_Volume' in df_scores.columns else pd.Series(0, index=df_scores.index)
    pe_vol = df_scores['PE_Volume'].fillna(0) if 'PE_Volume' in df_scores.columns else pd.Series(0, index=df_scores.index)
    df_scores['CE_Score'] = ce_vol / df_scores['CE_OI'].replace(0, 1)
    df_scores['PE_Score'] = pe_vol / df_scores['PE_OI'].replace(0, 1)
    df_scores['Score'] = df_scores[['CE_Score', 'PE_Score']].max(axis=1)
    return df_scores.sort_values(by='Score', ascending=False).head(top_n)


def _build_vol_oi_ratios(df: pd.DataFrame) -> dict:
    """Return per-strike CE and PE volume/OI ratios for DecisionEngine volume confirmation.

    Keys are str(strike). Missing volume columns → empty dict (graceful degradation).
    Values: {'ce': float, 'pe': float, 'ce_vol': int, 'pe_vol': int}
    """
    out: dict = {}
    if df is None or df.empty:
        return out
    has_ce_vol = 'CE_Volume' in df.columns
    has_pe_vol = 'PE_Volume' in df.columns
    if not has_ce_vol and not has_pe_vol:
        return out
    n = len(df)

    def _col(name: str, present: bool = True) -> np.ndarray:
        if not present or name not in df.columns:
            return np.zeros(n)
        arr = np.array(pd.to_numeric(df[name], errors='coerce'), dtype=float)
        arr[~np.isfinite(arr)] = 0.0  # same contract as _safe_num
        return arr

    strike = _col('StrikePrice')
    ce_oi, pe_oi = _col('CE_OI'), _col('PE_OI')
    ce_vol, pe_vol = _col('CE_Volume', has_ce_vol), _col('PE_Volume', has_pe_vol)
    with np.errstate(divide='ignore', invalid='ignore'):
        ce_ratio = np.round(np.where(ce_oi > 0, ce_vol / ce_oi, 0.0), 4)
        pe_ratio = np.round(np.where(pe_oi > 0, pe_vol / pe_oi, 0.0), 4)
    for k, ce, pe, cv, pv in zip(
        strike.astype(np.int64).tolist(),
        ce_ratio.tolist(),
        pe_ratio.tolist(),
        ce_vol.astype(np.int64).tolist(),
        pe_vol.astype(np.int64).tolist(),
    ):
        out[str(k)] = {'ce': ce, 'pe': pe, 'ce_vol': cv, 'pe_vol': pv}
    return out


# ===========================================================================
# IV Rank + HV30  (replaces stubs in build_engine_result)
# ===========================================================================

def _compute_iv_rank_hv30(
    df_history: "pd.DataFrame | None",
    base_iv: float,
    atm_strike: float,
    iv_col: str = "CE_IV",
    spot_col: str = "Spot",
    strike_col: str = "StrikePrice",
    hv_window: int = 30,
    iv_rank_window: int = 252,
) -> tuple[float, float]:
    _iv_stub = 35.0
    _hv_stub = base_iv * 0.85 * 100.0

    if df_history is None or df_history.empty:
        return _iv_stub, _hv_stub

    iv_rank = _iv_stub
    try:
        if iv_col in df_history.columns:
            atm_rows = (
                df_history[df_history[strike_col] == atm_strike]
                if strike_col in df_history.columns
                else df_history
            )
            if not atm_rows.empty:
                iv_series = (
                    pd.to_numeric(atm_rows[iv_col], errors="coerce")
                    .dropna()
                    .astype(float)
                    .tail(iv_rank_window)
                )
                iv_series = iv_series[iv_series > 0]
                if not iv_series.empty and iv_series.max() < 2.0:
                    iv_series = iv_series * 100.0
                if len(iv_series) >= 2:
                    iv_lo = iv_series.min()
                    iv_hi = iv_series.max()
                    iv_now = iv_series.iloc[-1]
                    if iv_hi > iv_lo:
                        iv_rank = round((iv_now - iv_lo) / (iv_hi - iv_lo) * 100.0, 1)
    except Exception:
        pass

    hv30 = _hv_stub
    try:
        if spot_col in df_history.columns:
            spot_series = (
                df_history[spot_col].dropna().astype(float)
                .drop_duplicates().tail(hv_window + 1).reset_index(drop=True)
            )
            if len(spot_series) >= 5:
                log_returns = spot_series.pct_change().dropna().apply(
                    lambda r: math.log(1.0 + r) if r > -1 else 0.0
                )
                hv30 = round(float(log_returns.std(ddof=1)) * math.sqrt(252) * 100.0, 2)
    except Exception:
        pass

    return iv_rank, hv30


def compute_iv_percentile(
    df_history: "pd.DataFrame | None",
    atm_strike: float,
    iv_col: str = "CE_IV",
    strike_col: str = "StrikePrice",
    window: int = 252,
    min_samples: int = 5,
) -> float | None:
    """Compute true IV Percentile (% of prior samples below current ATM IV).

    Returns ``None`` when fewer than ``min_samples`` valid ATM observations are
    available instead of returning a fabricated stub.
    """
    if df_history is None or not isinstance(df_history, pd.DataFrame) or df_history.empty:
        return None
    if iv_col not in df_history.columns:
        return None
    try:
        atm_rows = (
            df_history[df_history[strike_col] == atm_strike]
            if strike_col in df_history.columns
            else df_history
        )
        if atm_rows.empty:
            return None
        iv_series = pd.to_numeric(atm_rows[iv_col], errors="coerce").dropna().tail(window)
        iv_series = iv_series[iv_series > 0]
        if len(iv_series) < min_samples:
            return None
        if float(iv_series.max()) < 2.0:
            iv_series = iv_series * 100.0
        current_iv = float(iv_series.iloc[-1])
        prior = iv_series.iloc[:-1]
        if prior.empty:
            return None
        below = int((prior < current_iv).sum())
        return round((below / len(prior)) * 100.0, 1)
    except Exception:
        return None


def detect_unusual_vol_oi(
    vol_oi_ratios: dict | None,
    *,
    min_ratio: float = 2.0,
    min_volume: int = 1000,
    top_n: int = 4,
) -> list[dict]:
    """Identify strikes where intraday volume heavily exceeds resting OI.

    Reuses the existing ``_build_vol_oi_ratios()`` output so no extra chain
    scan is needed. Filters tiny-volume strikes to avoid noisy illiquid alerts.
    """
    if not isinstance(vol_oi_ratios, dict) or not vol_oi_ratios:
        return []
    hits: list[dict] = []
    for strike_key, entry in vol_oi_ratios.items():
        if not isinstance(entry, dict):
            continue
        strike_num = _safe_num(strike_key, 0.0)
        if strike_num <= 0:
            continue
        for side, ratio_key, vol_key in (("CE", "ce", "ce_vol"), ("PE", "pe", "pe_vol")):
            ratio = _safe_num(entry.get(ratio_key), 0.0)
            vol = int(_safe_num(entry.get(vol_key), 0.0))
            if ratio >= min_ratio and vol >= min_volume:
                hits.append({
                    "strike": int(strike_num) if strike_num.is_integer() else round(strike_num, 2),
                    "type": side,
                    "ratio": round(ratio, 2),
                    "volume": vol,
                })
    hits.sort(key=lambda item: (item["ratio"], item["volume"]), reverse=True)
    return hits[:top_n]


def detect_vol_oi_churn(
    chain_rows: list[dict] | None,
    *,
    min_vol_oi_ratio: float = 1.5,
    min_volume: int = 1000,
    max_oi_chg_pct: float = 5.0,
    top_n: int = 4,
) -> list[dict]:
    """Identify high-volume, low-ΔOI strikes dominated by intraday churn.

    Complements ``detect_unusual_vol_oi``: high turnover paired with flat net
    open interest suggests scalpers recycling the same contracts rather than
    fresh institutional commitment.
    """
    if not chain_rows:
        return []
    hits: list[dict] = []
    for row in chain_rows:
        if not isinstance(row, dict):
            continue
        strike_num = _safe_num(row.get("strike"), 0.0)
        if strike_num <= 0:
            continue
        for side, prefix in (("CE", "ce"), ("PE", "pe")):
            oi = _safe_num(row.get(f"{prefix}OI"), 0.0)
            vol = int(_safe_num(row.get(f"{prefix}Vol"), 0.0))
            chg_oi = _safe_num(row.get(f"{prefix}ChgOI"), float("nan"))
            if oi <= 0 or vol < min_volume or not math.isfinite(chg_oi):
                continue
            vol_oi = vol / oi
            oi_chg_pct = abs(chg_oi) / oi * 100.0
            if vol_oi >= min_vol_oi_ratio and oi_chg_pct <= max_oi_chg_pct:
                hits.append({
                    "strike": int(strike_num) if strike_num.is_integer() else round(strike_num, 2),
                    "type": side,
                    "volOiRatio": round(vol_oi, 2),
                    "oiChgPct": round(oi_chg_pct, 2),
                    "volume": vol,
                })
    hits.sort(key=lambda item: (item["volOiRatio"], item["volume"]), reverse=True)
    return hits[:top_n]


def _median_float(values: list[float]) -> float:
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 1:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2.0


def _first_col(df: pd.DataFrame, *names: str) -> str | None:
    for name in names:
        if name in df.columns:
            return name
    return None


def assess_chain_quality(
    df_clean: pd.DataFrame | None,
    spot: float,
    *,
    min_strikes: int = 5,
    parity_min_pairs: int = 3,
    parity_consensus_ratio: float = 0.6,
    parity_cluster_tol: float = 0.05,
    parity_mismatch_tol: float = 0.05,
) -> dict:
    """Validate option-chain completeness and spot vs put-call parity across all brokers.

    Returns a non-blocking healthy result when ``df_clean`` is absent/empty so
    callers and unit tests that construct synthetic EngineResults without a
    chain DataFrame are unaffected.
    """
    base = {
        "checked": False,
        "healthy": True,
        "strike_count": 0,
        "paired_strikes": 0,
        "parity_spot": None,
        "spot_parity_mismatch_pct": None,
        "min_strikes_ok": True,
        "parity_ok": True,
        "issues": [],
        "summary": "",
    }
    if df_clean is None or not isinstance(df_clean, pd.DataFrame) or df_clean.empty:
        return base

    strike_col = _first_col(df_clean, "StrikePrice", "strike", "Strike")
    if strike_col is None:
        return base
    ce_ltp_col = _first_col(df_clean, "CE_LTP", "ce_ltp")
    pe_ltp_col = _first_col(df_clean, "PE_LTP", "pe_ltp")
    ce_oi_col = _first_col(df_clean, "CE_OI", "ce_oi")
    pe_oi_col = _first_col(df_clean, "PE_OI", "pe_oi")
    ce_vol_col = _first_col(df_clean, "CE_Volume", "ce_volume")
    pe_vol_col = _first_col(df_clean, "PE_Volume", "pe_volume")

    seen_strikes: set[float] = set()
    liquid_implied: list[float] = []
    all_implied: list[float] = []
    paired_strikes = 0

    for row in df_clean.to_dict("records"):
        strike = _safe_num(row.get(strike_col), 0.0)
        if strike <= 0:
            continue
        seen_strikes.add(strike)
        if ce_ltp_col is None or pe_ltp_col is None:
            continue
        ce_ltp = _safe_num(row.get(ce_ltp_col), 0.0)
        pe_ltp = _safe_num(row.get(pe_ltp_col), 0.0)
        if ce_ltp <= 0 or pe_ltp <= 0:
            continue
        paired_strikes += 1
        implied = strike + ce_ltp - pe_ltp
        if implied <= 0:
            continue
        all_implied.append(implied)
        ce_act = (
            (_safe_num(row.get(ce_oi_col), 0.0) if ce_oi_col else 0.0)
            + (_safe_num(row.get(ce_vol_col), 0.0) if ce_vol_col else 0.0)
        )
        pe_act = (
            (_safe_num(row.get(pe_oi_col), 0.0) if pe_oi_col else 0.0)
            + (_safe_num(row.get(pe_vol_col), 0.0) if pe_vol_col else 0.0)
        )
        if ce_act > 0 and pe_act > 0:
            liquid_implied.append(implied)

    strike_count = len(seen_strikes)
    min_strikes_ok = strike_count >= int(min_strikes)

    parity_spot = None
    candidates = liquid_implied if len(liquid_implied) >= parity_min_pairs else all_implied
    if len(candidates) >= parity_min_pairs:
        med = _median_float(candidates)
        if med > 0:
            agreeing = [v for v in candidates if abs(v - med) / med <= parity_cluster_tol]
            if (
                len(agreeing) >= parity_min_pairs
                and len(agreeing) >= len(candidates) * parity_consensus_ratio
            ):
                parity_spot = round(_median_float(agreeing), 2)

    spot_num = _safe_num(spot, 0.0)
    mismatch_pct = None
    parity_ok = True
    if parity_spot is not None and parity_spot > 0 and spot_num > 0:
        mismatch_pct = round(abs(parity_spot - spot_num) / parity_spot * 100.0, 2)
        parity_ok = (mismatch_pct / 100.0) < parity_mismatch_tol

    issues: list[str] = []
    messages: list[str] = []
    if not min_strikes_ok:
        issues.append(f"sparse_chain:{strike_count}_strikes")
        messages.append(f"Sparse option chain ({strike_count} strike{'s' if strike_count != 1 else ''})")
    if not parity_ok and parity_spot is not None and mismatch_pct is not None:
        issues.append(f"spot_parity_mismatch:{mismatch_pct:.1f}%")
        messages.append(
            f"Spot ₹{spot_num:,.2f} disagrees with option parity ₹{parity_spot:,.2f} ({mismatch_pct:.1f}%)"
        )

    return {
        "checked": True,
        "healthy": min_strikes_ok and parity_ok,
        "strike_count": strike_count,
        "paired_strikes": paired_strikes,
        "parity_spot": parity_spot,
        "spot_parity_mismatch_pct": mismatch_pct,
        "min_strikes_ok": min_strikes_ok,
        "parity_ok": parity_ok,
        "issues": issues,
        "summary": (
            f"{' · '.join(messages)} — directional decision degraded"
            if messages else ""
        ),
    }


def compute_expected_move(
    spot: float,
    atm: float,
    ce_premium: float,
    pe_premium: float,
    atm_iv: float,
    dte: float,
) -> dict | None:
    """Compute expiry Expected Move from ATM straddle pricing and 1σ IV.

    Prefers the market-priced ATM straddle (``CE + PE``) as the primary band
    and falls back to Black-Scholes 1σ (``spot * iv * sqrt(T)``) when either
    straddle leg is unavailable.
    """
    spot_val = _safe_num(spot, 0.0)
    if spot_val <= 0:
        return None
    atm_val = _safe_num(atm, spot_val)
    if atm_val <= 0:
        atm_val = spot_val
    ce_val = _safe_num(ce_premium, 0.0)
    pe_val = _safe_num(pe_premium, 0.0)
    iv_val = _safe_num(atm_iv, 0.0)
    if iv_val > 2.0:
        iv_val /= 100.0
    dte_val = max(_safe_num(dte, 0.0), 0.25)

    straddle = None
    straddle_pct = None
    straddle_lower = None
    straddle_upper = None
    if ce_val > 0 and pe_val > 0:
        straddle = round(ce_val + pe_val, 2)
        straddle_pct = round(straddle / spot_val * 100.0, 2)
        straddle_lower = round(max(0.0, atm_val - straddle), 2)
        straddle_upper = round(atm_val + straddle, 2)

    iv_1sd = None
    iv_1sd_pct = None
    iv_1sd_lower = None
    iv_1sd_upper = None
    if iv_val > 0:
        iv_1sd = round(spot_val * iv_val * math.sqrt(dte_val / 365.0), 2)
        iv_1sd_pct = round(iv_1sd / spot_val * 100.0, 2)
        iv_1sd_lower = round(max(0.0, spot_val - iv_1sd), 2)
        iv_1sd_upper = round(spot_val + iv_1sd, 2)

    if straddle is not None:
        basis = "straddle"
        move, move_pct, lower, upper = straddle, straddle_pct, straddle_lower, straddle_upper
    elif iv_1sd is not None:
        basis = "iv_1sd"
        move, move_pct, lower, upper = iv_1sd, iv_1sd_pct, iv_1sd_lower, iv_1sd_upper
    else:
        return None

    return {
        "basis": basis,
        "move": move,
        "movePct": move_pct,
        "lower": lower,
        "upper": upper,
        "straddle": straddle,
        "straddlePct": straddle_pct,
        "straddleLower": straddle_lower,
        "straddleUpper": straddle_upper,
        "iv1sd": iv_1sd,
        "iv1sdPct": iv_1sd_pct,
        "iv1sdLower": iv_1sd_lower,
        "iv1sdUpper": iv_1sd_upper,
    }
