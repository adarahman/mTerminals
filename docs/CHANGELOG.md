# Architecture Changelog

## Unreleased

### Institutional Option-Chain Refinement, Checklist & Risk Normalization

- **Persistent Daily IV/HV Store (`oi.vol_history`):** Added
  `runtime/cache/daily_vol_history.json` persistence (up to 252 daily ATM IV &
  spot rows per symbol) wired into `AnalyticsSnapshotService` and
  `build_engine_result`, plus real `HV30` computation from cached
  `runtime/cache/market_history/*_EQ_CASH_1D_*.json` bars so live snapshots no
  longer fall back to `ivRank=35.0` / `hv30=0.85×IV` / `ivPercentile=None`.
- **Event Calendar & Spread-Backed Risk Meters (`oi.event_calendar`, `risk.risk_meters`):**
  Added optional `runtime/cache/market_events.json` lookup for proactive Vega /
  event-crush alerts (`event:upcoming-vega-crush`) and upgraded `Liquidity Risk`
  and `Event Risk` meters to incorporate live near-ATM bid-ask spreads and
  imminent scheduled events (retaining lot-size / DTE fallbacks when absent).
- **Pre-Trade Checklist & Vol/OI Churn (`decision.signal_builder`, `oi.chain_metrics`, `chain-template.js`):**
  Added explicit advisory `preTradeChecklist` (3-of-4 alignment: Price Action,
  OI Shift unwind+build, Futures OI Expansion excluding short covering, and
  Volatility Confirmation), `detect_vol_oi_churn()` (`flow:vol-oi-churn`
  advisory for high Vol/OI with flat ΔOI), and `oi:wall-migration-call/put`
  compromise warnings, plus a compact Pre-Trade Checklist row in the UI
  confirmation card.
- **VEX/CEX Unit Normalization & FII/Pro Advisories (`oi.chain_metrics`, `decision.decision_engine`, `volatility-view.js`):**
  Fixed double `lot_size` scaling when `_build_greeks_table` reads pre-scaled
  `master` OI via explicit `oi_includes_lot_size=True`, normalized `netVEX`
  per 1% IV (`× 0.01`) and `netCEX` per calendar day (`÷ 365`), updated UI
  labels/tooltips, and wired `fiiDiiSentiment` advisories
  (`fii:participant-divergence`, `fii:retail-trap-watch`) for FII/Pro vs.
  Client positioning conflicts.
- **Scenario P&L Strategy Sync (`scenario-analysis-view.js`, `strategy-view.js`):**
  Updated the Scenario P&L card to evaluate the currently selected strategy's
  shifted legs (lot-adjusted ₹ P&L reusing `_legPnl`) across `−3%…+3%`, falling
  back to the 1-unit long ATM straddle only when no strategy legs exist.
- **Regression Coverage:** Added `src/tests/test_option_chain_gaps.py` and
  updated `frontend/tools/test-scenario-contracts.mjs`.

### Quantitative, Microstructure, Frontier & Bedrock Option-Chain Layers

- **Quick-Win Signals (`oi.quant_signals`, `8c3e609`):** Added India VIX vs.
  ATM straddle pricing (`vixStraddle`), round-number anchoring
  (`roundNumberAnchors`), expiry-day 0DTE final-hour STT trap & deep-ITM
  unwinding detector (`expirySttRisk`), and margin-call cascade signature
  (`marginCascade`).
- **Breeden-Litzenberger RND (`oi.rnd`, `2f140c7`):** Added smoothed implied
  risk-neutral PDF extraction, skewness, excess kurtosis, tail-fatness,
  bimodality detection, `P(>Spot)`, percentiles, and an inline SVG PDF chart in
  the IV Surface modal.
- **Live WS Depth & Microstructure (`tick_aggregator.py`, `oi.microstructure`, `b57c63e`):**
  Forwarded normalized bid/ask/total depth on WS deltas, added
  snapshot-approximated quote-rule/tick-rule aggressive volume, and added
  chain-wide book imbalance and spread-widening summary.
- **Dispersion & Microstructure Heuristics (`oi.dispersion`, `application.dispersion_cache`, `acfe9ea`):**
  Added index-vs-heavyweight IV dispersion with non-blocking 120s constituent
  refresh, implied correlation proxy, heuristic flush-window COB cluster
  detection (`cobPrints`), one-sided liquidity-pull detection, and quote-churn
  rate tracking.
- **Decision Engine Advisory Wiring & Delta Buffer (`314e406`, `78888a9`):**
  Retained rolling recent `cobPrints` (max 10) in `market-store.js` and added
  non-mutating advisory `ActiveSignals` for STT trap, margin cascade, bimodal
  RND, liquidity pull, VIX-straddle divergence, dispersion pin, high VPIN, PCA
  regime shift, margin-relief wings, var-swap strip, and static arbitrage.
- **Currency Top-Bar Layout Fix (`95fc706`):** Fixed `.currency-topbar`
  flex/wrapping rules, populated `#expirySelect` on currency chain refresh,
  removed duplicate caret icon, and enabled wrapping on `.gv-hub .metric-strip`.
- **MCX Commodity Black-76 Parity (`fc6dbcc`, `6e0b512`, `6eafcb4`, `89185f1`):**
  Wired RND (exact Black-76 with `q = r`), microstructure (including full depth
  quantities), round-number anchoring, 3rd-order Greeks, SVI fit, var-swap
  strip, rough-vol Hurst proxy, margin-relief wings, and tick friction scan into
  `commodity_chain_analytics.py` and `commodity-prices.js`.
- **Frontier Surface Modeling (`6e0b512`, `f6cadde`, `6eafcb4`, `fb2d864`):**
  Added closed-form `Speed`/`Zomma`/`Color`/`Vomma`/`Ultima` Greeks in
  `oi.pricing` + `oi.higher_order_greeks`, static butterfly/calendar arbitrage
  scan, `StickyRegimeTracker`, 4-leg box-spread implied rate
  (`oi.surface_checks`), Gatheral SVI calibration + `1/K²` var-swap strip
  (`oi.svi`), and rolling SVD/PCA surface factors (`oi.surface_pca`).
- **Bedrock Proxies & AF Helper (`89185f1`, `78888a9`):** Added
  `oi.bedrock_metrics` covering rough-vol skew power-law Hurst proxy,
  snapshot-approximated VPIN & Kyle's Lambda, SPAN margin-relief tail-wing
  detector, `₹0.05` tick-friction scan, and NSE corporate-action Adjustment
  Factor helper.
- **Meta Hypothesis, Progressive Disclosure & Rate Config (`05a8b78`):** Added
  `oi.meta_summary` (Primary Hypothesis + Goodhart `crowdedTrap` flag),
  collapsed-by-default **Advanced Quant Lab** drawer in `volatility-view.js`,
  and `RISK_FREE_RATE` env override in `oi.pricing`.

### Advanced Option Chain Analytics

- **Synthetic Futures & Put-Call Parity:** Added
  `oi.chain_metrics.compute_synthetic_future()` (`F_syn = K + e^{rT}(C - P)`),
  exposed `syntheticFuture` / `syntheticBasis` on dashboard and `chainMeta`
  payloads, and surfaced live `SYN` top-bar and Focus Context readouts.
- **Price Chart OI Overlays:** Added `PriceChartEngine.setOiLevels()`,
  `ChartRenderer.drawOiLevels()`, `#pc-oi-quick` / `#pc-oi-toggle` controls,
  live `CE Wall`, `PE Wall`, `Max Pain`, and `Gamma Flip` overlays on
  `EQ` / `MCX_FUT` price charts, and matching in-range OI lines + compact
  indications (`Syn`, `Put/Call Skew`, `PCR Overbought/Oversold`, `γFlip`) on
  the Decision Engine mini chart (`_buildMiniChartHtml`).
- **IV Smile, 25Δ Wing Skew & Term Structure:** Added
  `compute_iv_skew_metrics()` and `build_iv_term_structure()`, plus an inline
  SVG IV Smile curve and Contango/Backwardation Term Structure panel in the
  IV Surface modal (`buildIvSurfaceHtml`) and Volatility card.
- **Strategy Portfolio Greeks & Contrarian PCR:** Added
  `compute_strategy_greeks()` (`portfolioGreeks` on strategy cards + live
  Strategy Payoff strip) and non-breaking `pcrContrarian` extreme sentiment
  alerts (`Overbought` ≥ 1.65, `Oversold` ≤ 0.50).
- **Unified Commodity (`MCX_FUT`) Parity:** Reused the shared helpers
  (`compute_synthetic_future()`, `compute_iv_skew_metrics()`,
  `build_iv_term_structure()`, `compute_strategy_greeks()`,
  `classify_pcr_contrarian()`, `format_synthetic_future_details()`,
  `format_iv_skew_metrics()`, plus shared `patchTopBarSynSegment()` and
  `CommodityPricesView._toSharedDashboardData()`) across MCX chains without
  duplicating formulas per segment.
- **Interactive Historical Option-Chain Replay:** Enriched
  `snapshot_logger.py` with `ce_chg_oi`/`pe_chg_oi`/`ce_iv`/`pe_iv`, added
  `backtest/chain_replay.py` + `GET /api/chain-replay`, and added the
  **Chain Replay** timeline scrubber tab in `frontend/Dashboard/backtest-view.js`.

### Current documentation alignment

- Reviewed the active documentation entry points against the post-v1.6.0
  repository on 2026-08-31.
- Distinguished dated audits and preserved project snapshots from current
  implementation guidance.
- Replaced active `backend/` and `ws_server_live.py` guidance with the current
  `src/` entry point, composition root, paper-trading and capital-metric paths.
- Clarified the difference between the product release in `VERSION` and the
  independently maintained Python distribution metadata.

### Earlier unreleased manifest maintenance

- Replaced the stale byte-size inventory with a package-level documentation
  manifest aligned to the post-v1.6.0 repository.
- Added CI enforcement for recursive file totals, package counts, required root
  documents and transient metadata exclusion.

## 2026-08-08 — mTerminals v1.6.0 architecture conformance

### Audit closure

- Preserved the 2026-08-07 PDS-01 audit as an explicitly superseded historical
  record and published a current PDS-01 v1.3 compliance audit.
- Traced and dispositioned all 22 historical P0/P1/P2 findings against current
  source, leaving no open P0/P1 contract violation.
- Added CI checks tying audit closure claims to implementation evidence and
  documented triggers for the two residual performance optimizations.

### Diagram conformance

- Rebuilt all nine architecture diagrams against the implemented v1.5 system.
- Added coherent baseline recovery, session overlays, execution gates, complete
  D-00–D-19 layout, context restoration and live/scenario separation.
- Added CI checks for diagram presence, Mermaid fencing and critical
  architecture relationships.

### Engineering conformance

- Completed all nine engineering standards against the shipped repository and
  current v1.5.0 release line.
- Added a focused Python correctness lint gate without forcing a broad legacy
  formatting rewrite.
- Added CI-enforced engineering contracts covering builds, tests, operations,
  logging, ignored artifacts, supply-chain checks and version guidance.

### Data-model conformance

- Published a versioned, machine-readable payload contract for identity, units,
  nullability, provenance and freshness ownership.
- Completed the feed, option, Greeks, capital, institutional, decision and
  derived-metric model specifications against the shipped implementation.
- Added CI enforcement for all seven data-model contracts and critical unit,
  baseline, missing-value and decision-provenance invariants.

### UI system conformance

- Replaced remaining loaded clickable text controls with labeled native buttons.
- Added accessible questions, units and fallback descriptions to every shipped canvas.
- Added CI-enforced UI-system contracts for color, typography, layout, tables,
  motion, modals, responsive behavior and documentation status.
- Recorded implementation status across the complete UI-system package.

### System architecture conformance

- Added versioned full/delta baselines with automatic coherent recovery.
- Converted semantic market/navigation/modal events to compact payloads.
- Added CI-enforced backend dependency direction and frontend architecture contracts.
- Documented canonical unit boundaries and implementation status across the
  complete system-architecture package.

## 2026-08-08 — mTerminals v1.5.0 architecture release

- Published the complete architecture package baseline and the corrected
  Dashboard implementation audit.
- Improved Strike Detail context and dedicated Option Chain handoff.

## 2026-08-08 — mTerminals v1.4.1 OI-history performance fix

- Bounded live OI-velocity history to 35 minutes, removed duplicate per-tick
  appends, and preserved the former multi-million-row file as a legacy archive.

## 2026-08-08 — mTerminals v1.4.0 operational readiness

- Added a fail-fast deployment preflight for required broker settings, runtime
  storage writability, HTTP port availability and live-trading visibility.
- Added a repeatable post-start health smoke command.
- Added tested backup, checksum, restore and incident-response procedures.

## 2026-08-08 — mTerminals v1.3.0 supply-chain hardening

- Pinned official GitHub Actions to immutable release commit SHAs and upgraded
  them to Node 24-compatible major releases.
- Added blocking high-severity npm and Python vulnerability audit gates.
- Raised vulnerable `aiohttp` and build-tool minimum versions.
- Added bounded weekly Dependabot updates for Actions, npm and Python.
- Added a contract test preventing floating Action tags or missing audit gates.

## 2026-08-08 — mTerminals v1.2.0 observability

- Added default JSON backend logs with an explicit operational field allowlist.
- Expanded credential redaction across standard logging and SmartAPI/logzero
  handlers.
- Added structured WebSocket lifecycle and deduplicated health-transition
  events without logging high-frequency market ticks.
- Added deterministic tests for credential redaction, JSON formatting and
  transition deduplication.
- Added a payload-free `/metrics` endpoint for WebSocket, reconnect, pipeline,
  stale-feed, recovery and process-uptime telemetry.

## 2026-08-08 — mTerminals v1.1.0 production hardening

- Added `GET /health` as the operational health contract for the HTTP
  service, connected Dashboard WebSocket clients, market session, canonical
  payload freshness and SmartAPI overlay state.
- Added explicit Dashboard feed states and reasons for connecting,
  recovering, partial, stale and disconnected operation.
- Added deterministic WebSocket recovery coverage for disconnect,
  reconnect, stale detection and recovery to live data.
- Fixed obsolete reconnect timers replacing a newer healthy socket.
- Added CI gates for health/feed-status and reconnect/recovery contracts.
- Added deployment verification, rollback guidance and a v1.1.0 release
  checklist to the engineering documentation.

## 2026-08-07 — Complete Architecture Package 1.0

- Added master index and package guide.
- Added PDS-00 through PDS-08.
- Included completed Dashboard PDS-01 v1.1.
- Added system, information, navigation, component, rendering, event, state,
  data-flow, dependency and metric-ownership architecture.
- Added UI standards.
- Added data model contracts.
- Added engineering standards.
- Added Mermaid architecture diagrams.
- Aligned package to current mTerminals frontend/backend project structure.
- Explicitly documented current-to-target rendering migration rather than
  claiming the current outerHTML hot path is already field-level.
