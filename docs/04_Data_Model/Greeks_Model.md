# Greeks Model

> **Product:** mTerminals
> **Architecture baseline:** 2026-08-08 implementation
> **Status:** Implemented and CI-enforced

## Primitives and units

| Primitive | Meaning and canonical unit |
|---|---|
| Delta | option-price change per underlying price unit; PE is signed negative |
| Gamma | delta change per underlying price unit |
| Theta | INR decay per day per lot in aggregate ATM displays |
| Vega | INR change per volatility point per lot in aggregate ATM displays |
| IV | annualized volatility in percentage points |
| Speed | `dGamma / dSpot` (closed-form in `oi.pricing.bs_speed`) |
| Zomma | `dGamma / dVol` (closed-form in `oi.pricing.bs_zomma`) |
| Color | `dGamma / dT` per calendar day (closed-form in `oi.pricing.bs_color`) |
| Vomma | `dVega / dVol` (closed-form in `oi.pricing.bs_vomma`) |
| Ultima | `dVomma / dVol` (closed-form in `oi.pricing.bs_ultima`) |

`ANNUAL_RISK_FREE_RATE` defaults to `0.07` and can be overridden via the
`RISK_FREE_RATE` environment variable (decimal or percentage within `[0, 30%]`).
All higher-order Greeks support arbitrary dividend yield `q` (including MCX
Black-76 with `q = r`) and are summarized in `oi.higher_order_greeks`.

Every set belongs to a symbol, expiry, strike, option side, observation time and
source. Broker-supplied Greeks remain broker-supplied after parsing. Canonical
engine calculations SHALL be labeled as calculated, not broker-observed.

## Exposure and availability

Delta and gamma exposure require positive OI, verified IV and a valid Greek.
Unavailable exposure is JSON `null`; a verified mathematical zero remains zero.
Whole-chain Stage-2 totals fail closed to null when any included row is
unverified.

Live Greeks and scenario-adjusted Greeks are separate namespaces and labels.
Scenario values SHALL NOT overwrite the live baseline or feed decisions back
into canonical market state.

The dashboard's ATM straddle theta metric is a modeled daily decay rate:
`max(0, -(call theta + put theta)) / ATM straddle premium × 100`. It uses
two-sided quote mid-prices when available and labels an LTP fallback. The
5%/day high-decay threshold is a UI heuristic, not a trade signal. A rising
rate label requires three distinct fresh snapshots; stale, partial, or
delayed feed/analytics data SHALL be shown as unavailable.

**Owner:** canonical analytics engine. **Approved consumers:** exporter,
Dashboard Greek views, strike detail, strategies and scenario engine.
