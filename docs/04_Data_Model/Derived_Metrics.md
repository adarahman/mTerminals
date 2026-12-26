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
| Quick-Win Quant Signals | `oi.quant_signals` | `null` / `available: false` per missing input | Volatility Hub (Quant Lab), Decision advisory signals |
| Implied Distribution (RND) | `oi.rnd.compute_implied_distribution` | `available: false` when `< 5` strikes | IV Surface PDF chart, Quant Lab, MCX, Decision advisory |
| Microstructure & COB Heuristics | `oi.microstructure`, `market.quotes.tick_aggregator` | `available: false` / `snapshot_approx` label | Quant Lab, WS delta (`cobPrints`), MCX |
| Index Dispersion | `oi.dispersion`, `application.dispersion_cache` | `available: false` when `< 3` constituents or `< 20%` weight | Quant Lab, Decision advisory (Equity indices only) |
| Higher-Order Greeks (3rd-order) | `oi.higher_order_greeks`, `oi.pricing` | `available: false` when chain/spot invalid | Quant Lab, MCX |
| Surface Checks & Box Rate | `oi.surface_checks` | `available: false` / `"Warming Up"` | Quant Lab, Decision advisory |
| SVI Fit & Var-Swap Strip | `oi.svi` | `available: false` when `< 6` / `< 3` strikes | Quant Lab, MCX, Decision advisory |
| IV Surface PCA | `oi.surface_pca.IvSurfacePcaTracker` | `pcaReady: false` until 6 snapshots | Quant Lab, Decision advisory |
| Bedrock Proxies & AF Helper | `oi.bedrock_metrics` | `available: false` / `snapshot_approx` label | Quant Lab, MCX (subset), Decision advisory |
| Meta Hypothesis & Trap Flag | `oi.meta_summary.compute_meta_hypothesis` | `"Balanced / No Strong Vol Edge"` | Volatility Hub header bar, Quant Lab alert badge |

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

## Quantitative, Microstructure, Frontier & Bedrock Layers

### 1. Quick-Win Quant Signals (`oi.quant_signals`)
- **`vixStraddle` (`compute_vix_straddle_comparison`):** Brenner-Subrahmanyam
  ATM straddle implied IV vs. 30-day India VIX (`vixDailyPct = VIX / √252`,
  `vixHorizonPct`, `ivToVixRatio`, `regime`). Equity/Index only.
- **`roundNumberAnchors` (`compute_round_number_anchoring`):** Major/minor
  psychological strike tiers (using `market.instruments.strike_intervals`),
  magnet-zone flag, nearest distance, and OI clustering ratio vs. non-round
  strikes. Equity + MCX.
- **`expirySttRisk` (`compute_expiry_stt_risk`):** Expiry-day final-hour
  (`14:30–15:30 IST`) STT exercise-trap indicator (using
  `execution.charges.NSE_OPTIONS_CHARGE_RATES["sttSellRate"]`) and deep-ITM
  unwinding-wave detector. Equity/Index only (uses fractional intraday `dte`).
- **`marginCascade` (`compute_margin_cascade_signal`):** Synchronized
  multi-strike OTM short-covering / unwinding paired with an intraday India VIX
  spike (exchange-agnostic proxy for SPAN/peak-margin liquidation cascades).

### 2. Implied Probability Distribution (`oi.rnd`)
- **`impliedDistribution` (`compute_implied_distribution`):** Selects liquid
  OTM IVs, fits a regularized cubic smoothing spline (PCHIP fallback), re-prices
  Black-76 calls on a uniform grid, and applies Breeden-Litzenberger
  `q(K) = e^{rT} ∂²C/∂K²`. Outputs `impliedMean`, `impliedStd`,
  `impliedSkewness`, `impliedExcessKurtosis`, `tailFatness`,
  `bimodalityCoefficient`, `isBimodal` + `modes`, `probAboveSpot`,
  `probBelowSpot`, percentiles (`p10`–`p90`), `rawNegativeMassPct`, and
  downsampled `points`. Rendered as an inline SVG PDF chart in the IV Surface
  modal. Equity + MCX (exact Black-76 with `q = r`).

### 3. Live WS Depth & Microstructure (`market.quotes.tick_aggregator`, `oi.microstructure`)
- `TickAggregator` forwards normalized top-of-book and total depth
  (`ceBid`/`ceAsk`/`ceBidQty`/`ceAskQty`/`ceTotalBidQty`/`ceTotalAskQty` and
  `pe*`) via `market.depth.extract_quote_depth()`, tracks Lee-Ready quote-rule /
  tick-rule aggressive volume (`AggBuyVol`/`AggSellVol`/`AggDelta`, tagged
  `snapshot_approx_quote_rule`), tracks `get_quote_churn_per_min()`, and emits
  rolling `cobPrints` (straddle, strangle, vertical, 2:1 ratio spread — tagged
  `flush_co_movement_approx`).
- `frontend/shared/stores/market-store.js` (`applyDelta`) retains the 10 most
  recent `cobPrints` clusters across WS delta updates.
- **`microstructure` (`compute_chain_microstructure`):** Near-ATM CE/PE book
  imbalance, average relative spread %, spread-widening flag, aggressive flow
  totals, and `liquidityPull` (`detect_liquidity_pull`, tagged
  `depth_snapshot_pull_approx`). Equity + MCX (spreads & book imbalance).

### 4. Index vs. Constituent Dispersion (`oi.dispersion`, `application.dispersion_cache`)
- **`dispersion` (`compute_index_dispersion`):** Free-float-weighted average
  constituent ATM IV vs. index ATM IV, dispersion spread, IV ratio,
  weight-adjusted implied correlation proxy `ρ_imp`, and regime label.
- `application.dispersion_cache.get_cached_constituent_ivs()` refreshes the top
  6 weighted NSE constituents on a non-blocking daemon thread (120s TTL).
  Equity indices only.

### 5. Higher-Order Greeks, Surface Calibration & PCA
- **`higherOrderGreeks` (`oi.higher_order_greeks`, `oi.pricing`):** Closed-form
  `bs_speed`, `bs_zomma`, `bs_color`, `bs_vomma`, and `bs_ultima` (supporting
  arbitrary `q`, including Black-76 with `q = r`), plus OI-weighted dealer
  exposures. Equity + MCX.
- **`staticArbitrage` (`oi.surface_checks.scan_static_arbitrage`):** Discrete
  butterfly convexity violations (unequal-spacing aware) and calendar
  total-variance inversions across `ivTermStructure`.
- **`stickyRegime` (`StickyRegimeTracker`):** Tracks `Sticky-Strike` vs.
  `Sticky-Delta` vs. `Hybrid` shifts across spot moves (`≥ 0.1%`).
- **`boxSpreadRate` (`compute_box_spread_rate`):** Implied annualized
  financing rate from liquid 4-leg box pairs and bps spread vs.
  `ANNUAL_RISK_FREE_RATE` (env-configurable via `RISK_FREE_RATE`, default
  `0.07`).
- **`sviFit` (`oi.svi.fit_svi_smile`):** Gatheral raw SVI calibration
  (`scipy.optimize.minimize` L-BFGS-B), RMSE in IV %, and Durrleman butterfly
  no-arbitrage check (`g(k) >= 0`). Equity + MCX.
- **`varSwapStrip` (`oi.svi.detect_variance_swap_strip`):** `1/K²`-weighted
  OTM wing breadth detector for uniform cross-wing variance-swap hedging.
  Equity + MCX.
- **`surfacePca` (`oi.surface_pca.IvSurfacePcaTracker`):** Rolling SVD/PCA on
  moneyness-normalized IV curves tracking Level, Slope, Curvature, `PC1–PC3`
  explained variance %, z-scores, and `regimeShift` (`|z| ≥ 2.0`).

### 6. Bedrock Proxies & Corporate Action Helper (`oi.bedrock_metrics`)
- **`roughVol` (`compute_rough_vol_hurst`):** Log-log skew power-law exponent
  `α` and implied Hurst proxy (`H ≈ α + 0.5`) across multi-expiry term skew.
  Equity + MCX.
- **`flowToxicity` (`FlowToxicityTracker`):** Snapshot-approximated
  equal-volume-bucket **VPIN** and **Kyle's Lambda** (spot pts per 1,000 units
  of net signed volume). Equity only.
- **`marginReliefWings` (`detect_margin_relief_wings`):** Flags ultra-deep OTM
  cheap-premium OI spikes alongside near-ATM writing (probable SPAN
  margin-relief wing hedges). Equity + MCX.
- **`tickFriction` (`compute_tick_friction_scan`):** `₹0.05` tick-size floor %,
  spread-in-ticks, tight 1–2 tick count, and high-friction (`≥ 5%`) legs.
  Equity + MCX.
- **`compute_corporate_action_adjustment()`:** NSE F&O Adjustment Factor (`AF`)
  calculator for extraordinary dividends (`≥ 2%` rule), bonus ratios, and
  stock splits.

### 7. Meta Hypothesis, Decision Advisories & Progressive Disclosure UI
- **`metaHypothesis` (`oi.meta_summary.compute_meta_hypothesis`):** Distills
  the active stack into one primary hypothesis, active alert count, and a
  `crowdedTrap` (Goodhart / squeeze risk) flag when ≥ 2 retail-consensus cues
  align.
- **Advisory-only `ActiveSignals` (`decision.decision_engine.emit_quant_advisory_signals`):**
  Emits `expiry:stt-trap`, `risk:margin-cascade`, `vol:rnd-bimodal`,
  `flow:liquidity-pull`, `vol:vix-straddle`, `vol:dispersion`,
  `flow:vpin-high`, `vol:pca-shift`, `risk:margin-relief-wings`,
  `flow:varswap-strip`, and `vol:surface-arb` without modifying calibrated
  `bias`, `confidence`, or weighted directional scores.
- **Volatility Hub UI (`frontend/Dashboard/volatility-view.js`):** Renders the
  **Primary Hypothesis** bar at the top and places the deep quantitative
  strips inside a collapsed-by-default **Advanced Quant Lab** `<details>` drawer
  with active alert count.

### Explicit External-Feed Boundaries
The following institutional mechanics require feeds outside retail broker APIs
and are intentionally **not** fabricated:
- NSE co-location tick-by-tick (TBT) matching-engine queue priority,
  penny-jumping, sub-ms atomic grid refreshes, and exchange COB trade tags.
- Exact microsecond Hawkes sweep calibration.
- Live NCL 16-scenario SPAN risk arrays and ad-hoc intraday ELM circulars.
- Live GIFT Nifty offshore feed and private OTC structured-note barrier levels.
- Curated primary-market event calendars (MSCI/FTSE/Nifty rejigs, IPO lock-ins,
  promoter pledges, buyback windows).
