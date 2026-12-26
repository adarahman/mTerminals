"""
oi/higher_order_greeks.py
-------------------------
ATM and OI-weighted aggregate 3rd-order / cross-Greeks summary built on the
exact Black-Scholes-Merton / Black-76 closed-form derivatives in ``oi.pricing``:
- Speed  (dGamma / dSpot)
- Zomma  (dGamma / dVol)
- Color  (dGamma / dTime per calendar day)
- Vomma  (dVega  / dVol, aka Volga)
- Ultima (dVomma / dVol)
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

from oi.pricing import (
    ANNUAL_RISK_FREE_RATE,
    DEFAULT_BASE_IV,
    bs_color,
    bs_speed,
    bs_ultima,
    bs_vomma,
    bs_zomma,
)

__all__ = ["compute_higher_order_greeks_summary"]


def _num(value: Any, default: float | None = None) -> float | None:
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if math.isnan(parsed) or math.isinf(parsed):
        return default
    return parsed


def _iv_dec(raw: Any, fallback: float) -> float:
    val = _num(raw)
    if val is None or val <= 0.0:
        return fallback
    if val > 2.0:
        val /= 100.0
    return max(0.01, min(val, 5.0))


def compute_higher_order_greeks_summary(
    chain_rows: Sequence[Mapping[str, Any]],
    *,
    spot: float,
    dte: float,
    lot_size: int = 1,
    base_iv: float = DEFAULT_BASE_IV,
    risk_free_rate: float = ANNUAL_RISK_FREE_RATE,
    dividend_yield: float = 0.0,
) -> dict[str, Any]:
    """Compute ATM 3rd-order Greeks and OI-weighted dealer exposures."""
    empty: dict[str, Any] = {
        "available": False,
        "atmStrike": None,
        "atmSpeed": None,
        "atmZomma": None,
        "atmColor": None,
        "atmVomma": None,
        "atmUltima": None,
        "totalSpeedExp": None,
        "totalZommaExp": None,
        "totalColorExp": None,
        "totalVommaExp": None,
        "totalUltimaExp": None,
        "strikesUsed": 0,
    }
    spot_val = _num(spot, 0.0) or 0.0
    if spot_val <= 0.0 or not chain_rows:
        return empty

    dte_val = max(_num(dte, 0.0) or 0.0, 0.05)
    t_years = dte_val / 365.0
    fb_iv = _iv_dec(base_iv, DEFAULT_BASE_IV)
    lot = max(int(lot_size or 1), 1)

    parsed_rows = []
    for row in chain_rows:
        k = _num(row.get("strike"))
        if k is None or k <= 0.0:
            continue
        ce_oi = max(_num(row.get("ceOI"), 0.0) or 0.0, 0.0)
        pe_oi = max(_num(row.get("peOI"), 0.0) or 0.0, 0.0)
        ce_iv = _iv_dec(row.get("ceIV"), fb_iv)
        pe_iv = _iv_dec(row.get("peIV"), fb_iv)
        parsed_rows.append((k, ce_oi, pe_oi, ce_iv, pe_iv))

    if not parsed_rows:
        return empty

    # Call minus Put dealer-sign convention matching existing netGEX (CE - PE).
    tot_speed = 0.0
    tot_zomma = 0.0
    tot_color = 0.0
    tot_vomma = 0.0
    tot_ultima = 0.0
    # Scale into ₹ Cr / readable units: OI is already in underlying qty on NSE;
    # multiply by spot^2 / 1e9 for GEX-comparable normalized sensitivity.
    scale_s2 = (spot_val * spot_val) / 1e9
    scale_s1 = spot_val / 1e9

    for k, ce_oi, pe_oi, ce_iv, pe_iv in parsed_rows:
        if ce_oi > 0:
            tot_speed += ce_oi * bs_speed(spot_val, k, t_years, risk_free_rate, ce_iv, dividend_yield) * scale_s2
            tot_zomma += ce_oi * bs_zomma(spot_val, k, t_years, risk_free_rate, ce_iv, dividend_yield) * scale_s2 * 0.01
            tot_color += ce_oi * bs_color(spot_val, k, t_years, risk_free_rate, ce_iv, dividend_yield) * scale_s2
            tot_vomma += ce_oi * bs_vomma(spot_val, k, t_years, risk_free_rate, ce_iv, dividend_yield) * scale_s1 * 1e-4
            tot_ultima += ce_oi * bs_ultima(spot_val, k, t_years, risk_free_rate, ce_iv, dividend_yield) * scale_s1 * 1e-6
        if pe_oi > 0:
            tot_speed -= pe_oi * bs_speed(spot_val, k, t_years, risk_free_rate, pe_iv, dividend_yield) * scale_s2
            tot_zomma -= pe_oi * bs_zomma(spot_val, k, t_years, risk_free_rate, pe_iv, dividend_yield) * scale_s2 * 0.01
            tot_color -= pe_oi * bs_color(spot_val, k, t_years, risk_free_rate, pe_iv, dividend_yield) * scale_s2
            tot_vomma -= pe_oi * bs_vomma(spot_val, k, t_years, risk_free_rate, pe_iv, dividend_yield) * scale_s1 * 1e-4
            tot_ultima -= pe_oi * bs_ultima(spot_val, k, t_years, risk_free_rate, pe_iv, dividend_yield) * scale_s1 * 1e-6

    atm_k, _, _, atm_ce_iv, atm_pe_iv = min(parsed_rows, key=lambda item: abs(item[0] - spot_val))
    atm_iv = 0.5 * (atm_ce_iv + atm_pe_iv)

    return {
        "available": True,
        "atmStrike": int(round(atm_k)) if abs(atm_k - round(atm_k)) < 1e-6 else round(atm_k, 2),
        # Per-1% move / per-1% vol units where appropriate for human readability.
        "atmSpeed": round(bs_speed(spot_val, atm_k, t_years, risk_free_rate, atm_iv, dividend_yield) * spot_val * lot, 6),
        "atmZomma": round(bs_zomma(spot_val, atm_k, t_years, risk_free_rate, atm_iv, dividend_yield) * 0.01 * lot, 6),
        "atmColor": round(bs_color(spot_val, atm_k, t_years, risk_free_rate, atm_iv, dividend_yield) * lot, 6),
        "atmVomma": round(bs_vomma(spot_val, atm_k, t_years, risk_free_rate, atm_iv, dividend_yield) * 1e-4 * lot, 4),
        "atmUltima": round(bs_ultima(spot_val, atm_k, t_years, risk_free_rate, atm_iv, dividend_yield) * 1e-6 * lot, 4),
        "totalSpeedExp": round(tot_speed, 4),
        "totalZommaExp": round(tot_zomma, 4),
        "totalColorExp": round(tot_color, 4),
        "totalVommaExp": round(tot_vomma, 4),
        "totalUltimaExp": round(tot_ultima, 4),
        "strikesUsed": len(parsed_rows),
    }
