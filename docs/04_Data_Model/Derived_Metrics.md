# Derived Metrics

> **Product:** mTerminals
> **Architecture baseline:** 2026-08-08 implementation
> **Status:** Implemented and CI-enforced

## Required metadata

Every shared metric SHALL define its name, owner, inputs, units,
timestamp/freshness, missing-input behavior, live/scenario semantics and
approved consumers. The payload `dataContract` publishes common units,
nullability, provenance and freshness ownership at the serialization boundary.

## Ownership matrix

| Family | Canonical owner | Missing behavior | Approved consumers |
|---|---|---|---|
| Option primitives | exporter/master table | null where optional | shared store and views |
| Capital metrics | `oi.capital_metrics` | Stage-1 skips unavailable in totals; Stage-2 fails closed | Dashboard and reports |
| Greeks/GEX | analytics engine | null when unverified | Dashboard, scenario, strategy |
| Institutional footprint | `oi.footprint_score` | absent/unknown, never identity inference | institutional views |
| Decision | `decision.DecisionEngine` | degraded WAIT with missing inputs | decision views and execution gate |
| Scenario | scenario engine | isolated from live namespace | simulator only |
| Synthetic Futures | `oi.chain_metrics.compute_synthetic_future` | `null` when paired CE/PE legs unavailable | top bar, focus context, `chainMeta`, chain replay |
| IV Skew & Term Structure | `oi.chain_metrics.compute_iv_skew_metrics`, `export_sections.build_iv_term_structure` | `null` per missing wing / `"Unavailable"` regime | Volatility card, IV Surface modal |
| Strategy Portfolio Greeks | `application.payload_builders.strategies.compute_strategy_greeks` | `null` when legs unpriceable | Strategy Payoff preview |
| Contrarian PCR Watch | `decision.signal_builder.verdict_pcr` | `"Normal"` when within `[0.50, 1.65]` | Decision active signals, PCR glance chip |

Templates and views SHALL format canonical values but SHALL NOT recompute shared
formulas, silently convert units, or use formatted strings as inputs. The same
label SHALL NOT represent different formulas or scopes.

## Advanced Option-Chain Derived Metrics

- **Synthetic Futures (`syntheticFuture`, `syntheticBasis`, `syntheticFutureDetails`):**
  Put-Call Parity forward estimate $F_{\text{syn}} = K + e^{rT}(C - P)$ taken as
  the median across up to 3 nearest near-ATM strikes. Prefers two-sided
  bid/ask mid-prices when valid and falls back to `LTP`; fails closed to `null`
  if paired legs are missing. Published per expiry in `chainMeta[expiry]`.
- **IV Skew & Term Structure (`ivSkewMetrics`, `ivTermStructure`):**
  `wingSkew25d` is `otm_put_iv_25d − otm_call_iv_25d` in percentage points
  (using live `pDelta ≈ -0.25` / `cDelta ≈ 0.25`, with strike-offset fallback),
  `smileSlope` is average 25Δ wing IV minus ATM IV, and `ivTermStructure` orders
  available expiries by ascending `dte` for Contango/Backwardation inspection.
- **Strategy Portfolio Greeks (`strategies[*].portfolioGreeks`):**
  Signed net `netDelta`, `netGamma`, `netTheta` (INR/day), `netVega` (INR per
  1% IV), and lot-scaled `lotDelta`, `lotTheta`, `lotVega` (`BUY = +1`,
  `SELL = −1`). Recomputed whenever `align_strategies_with_auto_strategy()`
  updates strategy legs.
