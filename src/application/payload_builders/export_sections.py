"""Bounded sub-builders for export_dashboard_json.

These were inline blocks in application/dashboard/serializer.py's
export_dashboard_json(); they are moved here verbatim (same logic, same
inputs/outputs) so the main export function reads as orchestration. The
heavy per-panel builders (chain rows, signals, decision, greeks, …) already
live in application/payload_builders/* — these helpers cover the remaining
self-contained payload sections.
"""
import logging

from application.payload_builders.common import (
    integer as _to_int,
    nullable_rounded_number as _nullable_r,
    rounded_number as _r,
)
from application.payload_builders.market_rows import (
    build_bid_ask_map as _build_bid_ask_map,
    build_capital_map as _build_capital_map,
    build_chain_rows as _build_chain_rows,
)
from application.payload_builders.greeks import (
    build_greeks_rows as _greeks_rows_from_table,
)
from decision.types import T as _DECISION_T
from oi.footprint_score import compute_footprint_score
from oi.chain_metrics import compute_iv_skew_metrics, compute_synthetic_future
from market.expiry.service import make_expiry_manager

logger = logging.getLogger(__name__)


def format_synthetic_future_details(details: dict | None) -> dict | None:
    """Serialize raw synthetic-futures diagnostics into the shared UI shape."""
    if not isinstance(details, dict) or details.get("price") is None:
        return None
    return {
        "price": _nullable_r(details.get("price"), 2),
        "basis": _nullable_r(details.get("basis"), 2),
        "strike": details.get("strike"),
        "priceBasis": str(details.get("price_basis") or "unavailable"),
        "strikesUsed": _to_int(details.get("strikes_used", 0)),
    }


def format_iv_skew_metrics(skew_metrics: dict | None) -> dict:
    """Serialize raw IV-skew metrics into the shared UI camelCase shape."""
    src = skew_metrics if isinstance(skew_metrics, dict) else {}
    return {
        "atmCeIv": _nullable_r(src.get("atm_ce_iv"), 2),
        "atmPeIv": _nullable_r(src.get("atm_pe_iv"), 2),
        "atmIvSkew": _nullable_r(src.get("atm_iv_skew"), 2),
        "otmPutIv25d": _nullable_r(src.get("otm_put_iv_25d"), 2),
        "otmCallIv25d": _nullable_r(src.get("otm_call_iv_25d"), 2),
        "wingSkew25d": _nullable_r(src.get("wing_skew_25d"), 2),
        "smileSlope": _nullable_r(src.get("smile_slope"), 2),
        "skewRegime": str(src.get("skew_regime") or "Unavailable"),
    }


def classify_pcr_contrarian(pcr_value) -> str:
    """Classify Put-Call Ratio against shared contrarian extremes."""
    pcr_val = _nullable_r(pcr_value, 2)
    if pcr_val is None or pcr_val <= 0:
        return "Normal"
    if pcr_val >= _DECISION_T.PCR_CONTRARIAN_HIGH:
        return "Overbought"
    if pcr_val <= _DECISION_T.PCR_CONTRARIAN_LOW:
        return "Oversold"
    return "Normal"


def build_extra_chains(extra_chains, EXPIRY, spot):
    """Build per-expiry chain rows + summary metadata for the multi-expiry
    store. Returns a dict keyed by expiry string (chain rows) and
    ``__meta__{expiry}`` (summary metrics); the caller merges it into
    chains_by_expiry. Mirrors the inline block previously in
    export_dashboard_json (lines 199-269)."""
    additions = {}
    for exp_str, tup in extra_chains.items():
        try:
            ex_df_clean, ex_master, ex_ctx, ex_dte = tup
            ex_ba = _build_bid_ask_map(ex_df_clean)
            ex_atm = _to_int(ex_ctx.get("atm", 0))
            if ex_atm == 0:
                ex_spot = _r(ex_ctx.get("spot", spot), 2)
                valid_strikes = ex_master.loc[ex_master["strike"] > 0, "strike"]
                if not valid_strikes.empty and ex_spot > 0:
                    ex_atm = _to_int(valid_strikes.iloc[(valid_strikes - ex_spot).abs().argmin()])
            ex_capital_map = _build_capital_map(compute_footprint_score(ex_ctx.get("capital_metrics")))
            ex_rows = _build_chain_rows(ex_master, ex_atm, ex_ba, ex_capital_map)
            # extra_chains entries don't run the volume-change snapshot
            # pass (that's only computed for the primary chain) — keep
            # the fields present so the frontend shape stays consistent.
            for row in ex_rows:
                row["ceVolChg"] = 0
                row["peVolChg"] = 0
            additions[exp_str] = ex_rows

            # --- per-expiry summary metrics (atm, walls, pcr, iv, straddle) ---
            ex_ce_oi = _to_int(ex_master["ce_oi"].fillna(0).sum())
            ex_pe_oi = _to_int(ex_master["pe_oi"].fillna(0).sum())
            atm_row = next((r for r in ex_rows if r["atm"]), None)
            # Per-expiry Greeks (same source as the primary chain's
            # "greeks" array) — also used below as the fallback source
            # for the four ATM Greeks scalars.
            ex_greeks = _greeks_rows_from_table(ex_ctx.get("greeks_table"))
            ex_greeks_atm = next((g for g in ex_greeks if g["strike"] == ex_atm), None)
            ex_spot_val = _r(ex_ctx.get("spot", spot), 2)
            ex_syn = ex_ctx.get("synthetic_future_details") or compute_synthetic_future(
                ex_df_clean,
                spot=ex_spot_val,
                atm_strike=ex_atm,
                dte=ex_dte,
            )
            ex_skew = ex_ctx.get("iv_skew_metrics") or compute_iv_skew_metrics(
                ex_df_clean,
                greeks_table=ex_ctx.get("greeks_table"),
                spot=ex_spot_val,
                atm_strike=ex_atm,
            )
            additions[f"__meta__{exp_str}"] = {
                "expiry": exp_str,
                "dte": _to_int(ex_dte),
                "atm": ex_atm,
                "syntheticFuture": _nullable_r(ex_ctx.get("synthetic_future", ex_syn.get("price")), 2),
                "syntheticBasis": _nullable_r(ex_ctx.get("synthetic_basis", ex_syn.get("basis")), 2),
                "wingSkew25d": _nullable_r(ex_skew.get("wing_skew_25d"), 2),
                "atmIvSkew": _nullable_r(ex_skew.get("atm_iv_skew"), 2),
                "atmCeIV": atm_row["ceIV"] if atm_row else None,
                "atmPeIV": atm_row["peIV"] if atm_row else None,
                "atmIV": _nullable_r((atm_row["ceIV"] + atm_row["peIV"]) / 2, 2)
                          if atm_row and atm_row["ceIV"] is not None and atm_row["peIV"] is not None else None,
                "straddle": _r((atm_row["ceLTP"] + atm_row["peLTP"]), 2) if atm_row else 0,
                "ceWall": _to_int(ex_ctx.get("ce_wall", 0)),
                "peWall": _to_int(ex_ctx.get("pe_wall", 0)),
                "maxPain": _to_int(ex_ctx.get("max_pain", 0)),
                "totalPCR": _r(ex_pe_oi / ex_ce_oi, 2) if ex_ce_oi else 0,
                # Per-expiry Greeks — same shape/calc as the primary
                # chain's "greeks" array. Without this the Greeks tab
                # and Greek-ATM (moneyness) chart had nothing to switch
                # to and silently kept showing the default expiry.
                "greeks": ex_greeks,
                # ATM Greeks scalars (the "ATM Greeks" card) — prefer
                # this expiry's own context value if the caller set one
                # (mirrors how the primary payload reads atm_delta/etc
                # from ctx_dict), otherwise fall back to this expiry's
                # own ATM-strike row from ex_greeks so the card is never
                # just frozen on the default expiry's numbers.
                "atmDelta": _r(ex_ctx.get("atm_delta", ex_greeks_atm["cDelta"] if ex_greeks_atm else 0.5), 4),
                "atmGamma": _r(ex_ctx.get("atm_gamma", ex_greeks_atm["cGamma"] if ex_greeks_atm else 0.0), 4),
                "atmTheta": _r(ex_ctx.get("atm_theta", ex_greeks_atm["cTheta"] if ex_greeks_atm else 0.0), 4),
                "atmVega": _r(ex_ctx.get("atm_vega", ex_greeks_atm["cVega"] if ex_greeks_atm else 0.0), 4),
            }
        except Exception as _ec_err:
            logger.warning(f"[export_dashboard_json] extra_chains build failed for {exp_str}: {_ec_err}")
    return additions


def build_iv_term_structure(payload: dict, chain_meta: dict) -> list[dict]:
    """Assemble sorted cross-expiry ATM IV & skew points for term-structure display."""
    points = []
    seen = set()
    primary_expiry = str(payload.get("expiry") or "")
    primary_skew = (payload.get("ivSkewMetrics") or {}) if isinstance(payload.get("ivSkewMetrics"), dict) else {}
    if primary_expiry:
        seen.add(primary_expiry)
        points.append({
            "expiry": primary_expiry,
            "dte": _to_int(payload.get("dte")),
            "atmIV": _nullable_r(payload.get("atmIV"), 2),
            "atmCeIV": _nullable_r(payload.get("atmCeIV"), 2),
            "atmPeIV": _nullable_r(payload.get("atmPeIV"), 2),
            "straddle": _nullable_r(payload.get("straddle"), 2),
            "wingSkew25d": _nullable_r(primary_skew.get("wingSkew25d"), 2),
            "isPrimary": True,
        })
    for exp_str, meta in (chain_meta or {}).items():
        if not exp_str or exp_str in seen or not isinstance(meta, dict):
            continue
        seen.add(exp_str)
        points.append({
            "expiry": str(exp_str),
            "dte": _to_int(meta.get("dte")),
            "atmIV": _nullable_r(meta.get("atmIV"), 2),
            "atmCeIV": _nullable_r(meta.get("atmCeIV"), 2),
            "atmPeIV": _nullable_r(meta.get("atmPeIV"), 2),
            "straddle": _nullable_r(meta.get("straddle"), 2),
            "wingSkew25d": _nullable_r(meta.get("wingSkew25d"), 2),
            "isPrimary": False,
        })
    points.sort(key=lambda item: (item["dte"], item["expiry"]))
    return points


def build_vol_oi_ratios(chain_rows, lot_size: int = 1):
    """Per-strike volume/OI ratios (Simulator support field).

    `chain_rows` carries `ceVol`/`peVol` in contracts and `ceOI`/`peOI` in
    lot-scaled underlying quantity. Pass `lot_size` to convert volume into
    quantity so the ratio is dimensionless and matches `_build_vol_oi_ratios`.
    """
    scale = max(1, _to_int(lot_size) or 1)
    vol_oi_ratios = {}
    for row in chain_rows:
        sk = row["strike"]
        ce_oi = row.get("ceOI", 0) or 0
        pe_oi = row.get("peOI", 0) or 0
        ce_vol = row.get("ceVol", 0) or 0
        pe_vol = row.get("peVol", 0) or 0
        vol_oi_ratios[str(sk)] = {
            "ce": _r((ce_vol * scale) / ce_oi, 3) if ce_oi else 0.0,
            "pe": _r((pe_vol * scale) / pe_oi, 3) if pe_oi else 0.0,
            "ce_vol": ce_vol,
            "pe_vol": pe_vol,
        }
    return vol_oi_ratios


def apply_expiry_context(payload, expiry_dates, EXPIRY):
    """Attach ExpiryManager context (current/near/monthly/far) to payload.

    Mirrors the inline block previously in export_dashboard_json (lines
    564-585): captures the actually-fetched expiry/dte before Em's update
    overwrites them, then restores, so manual expiry switches survive the
    per-tick recompute.
    """
    try:
        em = make_expiry_manager(expiry_dates or [EXPIRY])
        # Capture the actually-fetched expiry/dte BEFORE the update below —
        # ExpiryManager's own "current" bucket is computed independently as
        # the nearest calendar expiry from expiry_dates, with no awareness
        # of which expiry EXPIRY was actually resolved to this tick.
        _actual_expiry = payload["expiry"]
        _actual_dte = payload.get("dte")
        payload.update(em.to_json_payload())
        payload["expiry"] = _actual_expiry
        if _actual_dte is not None:
            payload["dte"] = _actual_dte
    except Exception as _em_err:
        logger.warning(f"[export_dashboard_json] ExpiryManager failed ({_em_err}) — expiryContext omitted")
        payload["expiryDates"] = expiry_dates or [EXPIRY]
        payload["expiryContext"] = None
    return payload
