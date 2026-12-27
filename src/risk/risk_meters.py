"""
risk/risk_meters.py
--------------------
Risk-meter summary computed once per EngineResult pass: seven 0-100
gauges (Delta, Gamma, Vega, Theta, Liquidity, Event, Concentration risk)
derived from the ATM Greeks, lot size, DTE, and total PCR.

Moved from engine.py (Step 4c of the v4 migration plan). Pure move +
rename only: no behavioral changes, no signature changes.
"""

from __future__ import annotations

__all__ = [
    "_build_risk_meters",
]


# ===========================================================================
# Risk meters (was inline inside dashboard_modules.render_risk_dashboard)
# ===========================================================================

def _build_risk_meters(
    atm_delta: float,
    atm_gamma: float,
    base_iv: float,
    atm_theta: float,
    lot_size: int,
    dte: int,
    pcr: float,
    *,
    spread_pct: float | None = None,
    spread_widening: bool = False,
    upcoming_event_active: bool = False,
) -> list[dict]:
    if spread_pct is not None and spread_pct >= 0:
        liq_pct = int(min(max(spread_pct * 15.0, 10.0), 100.0))
        if spread_widening:
            liq_pct = int(min(max(liq_pct, 75), 100))
    else:
        liq_pct = 60 if lot_size > 100 else 25

    event_pct = 85 if dte <= 3 else 55 if dte <= 7 else 30
    if upcoming_event_active:
        event_pct = max(event_pct, 90)

    return [
        {'name': "Delta Risk",     'pct': int(min(abs(atm_delta) * 100, 100))},
        {'name': "Gamma Risk",     'pct': int(min(abs(atm_gamma) * 100_000, 100))},
        {'name': "Vega Risk",      'pct': int(min(base_iv * 333, 100))},
        {'name': "Theta Decay",    'pct': int(min(abs(atm_theta) * 5, 100))},
        {'name': "Liquidity Risk", 'pct': liq_pct},
        {'name': "Event Risk",     'pct': event_pct},
        {'name': "Concentration",  'pct': int(min(40 / max(pcr, 0.5), 90))},
    ]
