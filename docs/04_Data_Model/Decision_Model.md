# Decision Model

> **Product:** mTerminals
> **Architecture baseline:** 2026-08-08 implementation
> **Status:** Implemented and CI-enforced

## Canonical object

A decision exposes bias and strength, action/type, confidence, trade grade,
evidence contributors, active signals, warnings, important levels, strategy,
execution recommendation, timestamp, state version and degraded-input flags.
Confidence is bounded evidence confidence, not a probability of profit.

## Provenance and safety

`decisionTimestamp` and `stateVersion` bind the decision to one exported market
state. `evidenceCoverage`, `contributors`, and `missingInputs` explain its data
quality. Missing critical evidence forces `degraded=true`, disables execution,
and produces a WAIT/caution outcome. UI visibility does not affect decision
state and the frontend SHALL NOT recompute confidence.

Live decision output is derived only from canonical live analytics. Scenario
adjustments remain isolated and cannot mutate the decision baseline.

## Current model policy

All instruments (Equity, Commodities, Currency) share the same core intraday
directional weights, normalized over the currently available active factors so
missing optional inputs reduce `evidenceCoverage` (and therefore confidence)
without distorting directional composite strength:

- OI velocity: 22%
- Futures positioning: 22%
- PCR positioning: 20%
- Capital flow: 16%
- Combined market bias: 15%
- Max-pain gravity: 5% (active only when `DTE <= 2`; context-only `0%` earlier)
- Oversold + OI Support: situational 8% allocation only when `RSI <= 30` triggers
  (scaling core weights to 92%); `0%` weight outside oversold conditions so
  normal sessions are not diluted.

These factors form the directional composite. Price-action and volume/price
confirmation remain bounded confidence adjustments, not additional weighted
votes. IV, Greeks, expiry, liquidity and the per-trade risk plan continue to
guide strategy selection or block execution rather than add directional weight.

Smart-money turnover/OI ranking remains descriptive. It is excluded from both
the directional composite and confidence because the available data does not
identify whether trades were buyer- or seller-initiated. Promote it only if
aggressor-side data and out-of-sample validation become available.

## Historical validation data

Each exported decision is archived with its timestamp, expiry, spot, and the
near-ATM option-chain prices, volume, and OI used at that tick. The archive
retains the configured decision-history window and feeds the historical option
fill replay. New confirmation outputs can be checked against later underlying
movement with:

```bash
PYTHONPATH=src .venv/bin/python -m backtest.confirmation_validation NIFTY --horizon-minutes 5
```

This reports descriptive forward outcomes for price-action and volume/price
confirmations. It does not recalculate every weighted input or establish
strategy profitability; older decisions without archived chain history cannot
be reconstructed retroactively. Samples are spaced at the selected horizon to
reduce overlap. The report marks history `insufficient_history` until it has at
least 200 non-overlapping outcomes across 20 sessions and at least 100
directional samples for each confirmation factor. These are review minimums,
not proof that the model is profitable or calibrated.

**Owner:** `decision.DecisionEngine`. **Approved consumers:** decision view,
strategy presentation, guarded automation, snapshot replay and backtests.
