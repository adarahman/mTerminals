"""Historical option-chain snapshot replay builder.

Assembles chronological frames from ``option_price_snapshots`` (and paired
``market_decision_snapshots``) enriched with per-frame PCR, OI walls,
Max Pain, Put-Call Parity synthetic futures, IV, and Black-Scholes Greeks.
"""

from __future__ import annotations

import json
import math
from datetime import datetime

import numpy as np
import pandas as pd

from backtest.snapshot_logger import load_option_price_snapshots
from oi.chain_metrics import compute_max_pain_from_oi, compute_synthetic_future
from oi.pricing import (
    ANNUAL_RISK_FREE_RATE,
    DEFAULT_BASE_IV,
    _MIN_T_YEARS,
    bs_greeks_vectorized,
    get_dividend_yield,
    solve_iv,
)


def _opt_float(value) -> float | None:
    if value is None:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _opt_int(value) -> int | None:
    parsed = _opt_float(value)
    return int(round(parsed)) if parsed is not None else None


def _parse_dte(expiry: str, snapshot_time: str) -> int:
    snap_date = None
    try:
        snap_date = datetime.fromisoformat(str(snapshot_time).replace("Z", "+00:00")).date()
    except ValueError:
        pass
    if snap_date is None:
        try:
            snap_date = pd.to_datetime(snapshot_time).date()
        except Exception:
            return 1
    for fmt in ("%d-%b-%Y", "%d%b%Y", "%Y-%m-%d", "%d-%B-%Y"):
        try:
            exp_date = datetime.strptime(str(expiry or "").strip().upper(), fmt).date()
            return max(0, (exp_date - snap_date).days)
        except ValueError:
            pass
    return 1


def _iv_pct_and_dec(raw_iv, ltp: float | None, spot: float, strike: int, t_years: float, opt_type: str, q: float) -> tuple[float | None, float]:
    val = _opt_float(raw_iv)
    if val is not None and val > 0.0:
        dec = val / 100.0 if val > 1.0 else val
        pct = dec * 100.0
        return round(pct, 2), dec
    if spot > 0.0 and ltp is not None and ltp > 0.0:
        solved = solve_iv(ltp, spot, float(strike), t_years, ANNUAL_RISK_FREE_RATE, opt_type=opt_type, q=q)
        return round(solved * 100.0, 2), solved
    return None, DEFAULT_BASE_IV


def build_chain_replay(
    symbol: str,
    *,
    start: str | None = None,
    end: str | None = None,
    expiry: str | None = None,
    max_frames: int = 300,
    db_path: str | None = None,
) -> dict:
    """Load and enrich chronological option-chain frames for interactive replay."""
    sym = str(symbol or "").strip().upper()
    df = load_option_price_snapshots(sym, start=start, end=end, db_path=db_path)
    if df is None or df.empty:
        return {
            "symbol": sym,
            "expiries": [],
            "selectedExpiry": expiry or None,
            "frameCount": 0,
            "frames": [],
        }

    expiries = sorted({str(e) for e in df["expiry"].dropna().unique() if str(e).strip()})
    selected_expiry = expiry if (expiry and expiry in expiries) else None
    if selected_expiry is None and expiries:
        counts = df.groupby("expiry")["snapshot_time"].nunique()
        selected_expiry = str(counts.idxmax())

    scoped = df[df["expiry"].astype(str) == selected_expiry].copy() if selected_expiry else df.copy()
    timestamps = list(dict.fromkeys(scoped["snapshot_time"].astype(str).tolist()))
    if max_frames > 0 and len(timestamps) > max_frames:
        # Uniform stride preserving both the first and final frame.
        indices = sorted({
            int(round(i * (len(timestamps) - 1) / (max_frames - 1)))
            for i in range(max_frames)
        })
        timestamps = [timestamps[i] for i in indices]

    q = get_dividend_yield(sym)
    frames = []
    prev_oi_by_strike: dict[int, tuple[int, int]] = {}

    for ts in timestamps:
        slice_df = scoped[scoped["snapshot_time"].astype(str) == ts].sort_values("strike")
        if slice_df.empty:
            continue
        records = slice_df.to_dict("records")
        exp_str = str(records[0].get("expiry") or selected_expiry or "")
        spot = _opt_float(records[0].get("spot")) or 0.0
        dte = _parse_dte(exp_str, ts)
        t_years = max(dte / 365.0, _MIN_T_YEARS)

        strikes_raw = [int(r["strike"]) for r in records]
        atm = min(strikes_raw, key=lambda k: abs(k - spot)) if (strikes_raw and spot > 0) else (strikes_raw[len(strikes_raw) // 2] if strikes_raw else 0)

        ce_oi_map: dict[int, int] = {}
        pe_oi_map: dict[int, int] = {}
        ce_ltp_map: dict[int, float] = {}
        pe_ltp_map: dict[int, float] = {}
        ce_iv_decs: list[float] = []
        pe_iv_decs: list[float] = []
        ce_iv_pcts: list[float | None] = []
        pe_iv_pcts: list[float | None] = []
        syn_rows = []

        for r in records:
            k = int(r["strike"])
            c_oi = _opt_int(r.get("ce_oi")) or 0
            p_oi = _opt_int(r.get("pe_oi")) or 0
            c_ltp = _opt_float(r.get("ce_ltp"))
            p_ltp = _opt_float(r.get("pe_ltp"))
            ce_oi_map[k] = c_oi
            pe_oi_map[k] = p_oi
            if c_ltp is not None and c_ltp > 0:
                ce_ltp_map[k] = c_ltp
            if p_ltp is not None and p_ltp > 0:
                pe_ltp_map[k] = p_ltp
            syn_rows.append({"StrikePrice": k, "CE_LTP": c_ltp or 0.0, "PE_LTP": p_ltp or 0.0})

            c_iv_pct, c_iv_dec = _iv_pct_and_dec(r.get("ce_iv"), c_ltp, spot, k, t_years, "C", q)
            p_iv_pct, p_iv_dec = _iv_pct_and_dec(r.get("pe_iv"), p_ltp, spot, k, t_years, "P", q)
            ce_iv_pcts.append(c_iv_pct)
            pe_iv_pcts.append(p_iv_pct)
            ce_iv_decs.append(c_iv_dec)
            pe_iv_decs.append(p_iv_dec)

        strikes_arr = np.asarray(strikes_raw, dtype=np.float64)
        t_arr = np.full(strikes_arr.shape, t_years, dtype=np.float64)
        c_d, c_g, c_t, c_v, *_ = bs_greeks_vectorized(
            spot, strikes_arr, t_arr, ANNUAL_RISK_FREE_RATE, q, np.asarray(ce_iv_decs, dtype=np.float64), "CE"
        )
        p_d, p_g, p_t, p_v, *_ = bs_greeks_vectorized(
            spot, strikes_arr, t_arr, ANNUAL_RISK_FREE_RATE, q, np.asarray(pe_iv_decs, dtype=np.float64), "PE"
        )

        total_ce_oi = sum(ce_oi_map.values())
        total_pe_oi = sum(pe_oi_map.values())
        total_pcr = round(total_pe_oi / total_ce_oi, 2) if total_ce_oi > 0 else None

        ce_cands = [k for k in strikes_raw if spot <= 0 or k >= spot]
        pe_cands = [k for k in strikes_raw if spot <= 0 or k <= spot]
        ce_wall = max(ce_cands, key=lambda k: ce_oi_map.get(k, 0)) if ce_cands and any(ce_oi_map.get(k, 0) > 0 for k in ce_cands) else (max(strikes_raw, key=lambda k: ce_oi_map.get(k, 0)) if total_ce_oi > 0 else None)
        pe_wall = max(pe_cands, key=lambda k: pe_oi_map.get(k, 0)) if pe_cands and any(pe_oi_map.get(k, 0) > 0 for k in pe_cands) else (max(strikes_raw, key=lambda k: pe_oi_map.get(k, 0)) if total_pe_oi > 0 else None)
        max_pain = compute_max_pain_from_oi(
            strikes_raw, ce_oi_map, pe_oi_map, ce_ltp=ce_ltp_map or None, pe_ltp=pe_ltp_map or None
        )
        syn_res = compute_synthetic_future(pd.DataFrame(syn_rows), spot=spot, atm_strike=atm, dte=dte)

        decision_summary = None
        raw_dec = records[0].get("decision_json")
        if isinstance(raw_dec, str) and raw_dec.strip():
            try:
                dec = json.loads(raw_dec)
                decision_summary = {
                    "bias": dec.get("bias"),
                    "confidence": dec.get("confidence"),
                    "actionType": dec.get("actionType"),
                    "action": dec.get("action"),
                }
            except Exception:
                decision_summary = None

        frame_rows = []
        next_oi_by_strike: dict[int, tuple[int, int]] = {}
        for idx, r in enumerate(records):
            k = int(r["strike"])
            c_oi = _opt_int(r.get("ce_oi"))
            p_oi = _opt_int(r.get("pe_oi"))
            prev_c, prev_p = prev_oi_by_strike.get(k, (None, None))
            ce_delta_oi = (c_oi - prev_c) if (c_oi is not None and prev_c is not None) else None
            pe_delta_oi = (p_oi - prev_p) if (p_oi is not None and prev_p is not None) else None
            if c_oi is not None and p_oi is not None:
                next_oi_by_strike[k] = (c_oi, p_oi)
            frame_rows.append({
                "strike": k,
                "atm": k == atm,
                "ceLTP": _opt_float(r.get("ce_ltp")),
                "peLTP": _opt_float(r.get("pe_ltp")),
                "ceOI": c_oi,
                "peOI": p_oi,
                "ceChgOI": _opt_int(r.get("ce_chg_oi")),
                "peChgOI": _opt_int(r.get("pe_chg_oi")),
                "ceDeltaOi": ce_delta_oi,
                "peDeltaOi": pe_delta_oi,
                "ceVol": _opt_int(r.get("ce_volume")),
                "peVol": _opt_int(r.get("pe_volume")),
                "ceIV": ce_iv_pcts[idx],
                "peIV": pe_iv_pcts[idx],
                "cDelta": round(float(c_d[idx]), 4) if spot > 0 else None,
                "pDelta": round(float(p_d[idx]), 4) if spot > 0 else None,
                "cGamma": round(float(c_g[idx]), 5) if spot > 0 else None,
                "cTheta": round(float(c_t[idx]), 2) if spot > 0 else None,
                "pTheta": round(float(p_t[idx]), 2) if spot > 0 else None,
                "cVega": round(float(c_v[idx]), 2) if spot > 0 else None,
            })
        prev_oi_by_strike = next_oi_by_strike

        frames.append({
            "timestamp": ts,
            "expiry": exp_str,
            "dte": dte,
            "spot": round(spot, 2) if spot > 0 else None,
            "atm": atm,
            "totalPCR": total_pcr,
            "ceWall": ce_wall,
            "peWall": pe_wall,
            "maxPain": max_pain,
            "syntheticFuture": syn_res.get("price"),
            "decision": decision_summary,
            "rows": frame_rows,
        })

    return {
        "symbol": sym,
        "expiries": expiries,
        "selectedExpiry": selected_expiry,
        "frameCount": len(frames),
        "frames": frames,
    }
