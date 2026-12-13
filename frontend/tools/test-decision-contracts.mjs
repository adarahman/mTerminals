import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as formattersMod from '../shared/modules/formatters.mjs';

const source = fs.readFileSync(new URL('../Dashboard/chain/chain-template.js', import.meta.url), 'utf8');
const panelsCss = fs.readFileSync(new URL('../styles/panels.css', import.meta.url), 'utf8');
const dashboardRenderer = fs.readFileSync(new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url), 'utf8');
const strategyView = fs.readFileSync(new URL('../Dashboard/strategy-view.js', import.meta.url), 'utf8');
const execView = fs.readFileSync(new URL('../Dashboard/exec-view.js', import.meta.url), 'utf8');

assert.match(source, /Evidence Confidence/, 'confidence must be labelled as evidence confidence');
assert.match(source, /dec\.evidenceCoverage/, 'decision view must consume backend evidence coverage');
assert.match(source, /dec\.contributors/, 'decision view must expose backend contributors');
assert.match(source, /decision-engine-evidence-factor-weight/,
  'decision evidence must show weights in a separate aligned column');
assert.match(source, /<span>Factor<\/span><span>Value<\/span><span>Weight<\/span>/,
  'decision evidence must use distinct factor, value, and weight columns');
assert.match(source, /role: 'confirmation'/,
  'confirmation factors must remain distinct from weighted directional contributors');
assert.match(source, /price_action_confirmation/,
  'decision evidence must expose the price-action confirmation factor');
assert.match(source, /volume_price_confirmation/,
  'decision evidence must expose the volume/price confirmation factor');
assert.match(source, /\['futures', 'Futures positioning', 22\]/,
  'decision detail must retain a visible futures-positioning row when evidence is missing');
assert.match(source, /dec\.degraded/, 'decision view must expose degraded state');
assert.match(source, /dec\.missingInputs/, 'decision view must expose missing inputs');
assert.match(source, /dec\.tradeability/, 'decision view must consume backend tradeability');
assert.match(source, /dec\.tradeabilityReason/, 'decision view must consume backend tradeability reason');
assert.match(source, /dec\.confirmationLevels/, 'decision view must consume backend confirmation levels');
assert.match(source, /id="topbar-vix"[^>]*>India VIX <b class="decision-vix-value">/,
  'top bar must display India VIX below the symbol price position');
assert.match(source, /d\.indiaVixChgPct/, 'top-bar India VIX display must read indiaVixChgPct');
assert.match(source, /decision-engine-evidence-columns">\s*<section class="decision-engine-evidence-factors"[\s\S]*<section class="decision-engine-evidence-context"/,
  'decision evidence popup must render factor elements on the left and context on the right');
assert.doesNotMatch(source, /<div class="decision-engine-evidence-title">Factors<\/div>/,
  'decision evidence popup must omit the redundant Factors section heading');
assert.match(panelsCss, /\.decision-flow-level-grid>div,\.decision-flow-walls>\.oic-build-row\{[^}]*padding:7px 10px;/,
  'Key Levels items (Max Pain, ATM, CE Wall, PE Wall) must share uniform boxed tile formatting');
assert.match(panelsCss, /\.max-pain-hover\.popover-open>\.max-pain-popover\{opacity:1;visibility:visible;pointer-events:auto;/,
  'Max Pain and CE/PE Wall popovers must open only when toggled via click (.popover-open)');
assert.match(panelsCss, /\.decision-flow-level-max-pain>\.max-pain-popover\{[^}]*width:100%;[^}]*min-height:104px;/,
  'Max Pain popover must span the full Key Levels width to cover CE/PE Wall rows cleanly');
assert.match(panelsCss, /\.wall-popover\{top:0;left:84px;right:0;width:auto;[^}]*min-height:100%;/,
  'CE/PE Wall click popovers must leave CE/PE Wall labels uncovered on the left while covering the right numbers region');
assert.doesNotMatch(panelsCss, /\.max-pain-hover:hover>\.max-pain-popover/,
  'Max Pain and CE/PE Wall popovers must not open on hover');
assert.match(panelsCss, /\.decision-engine-evidence-columns\{display:grid;grid-template-columns:minmax\(0,1\.08fr\) minmax\(0,\.92fr\)/,
  'decision evidence popup grid must allocate the left column to factors');
assert.match(panelsCss, /\.decision-engine-evidence-context\{padding-left:12px;border-left:1px solid var\(--border-2\);\}/,
  'decision evidence popup must place the column divider on the right-hand context column');
assert.doesNotMatch(dashboardRenderer, /renderDecisionActionBarHtml|decision-sticky-plan/, 'Home must not repeat the decision as a second summary block');
assert.match(source, /cas-unavailable/, 'NIFTY CAS must remain visible when the indicative value is unavailable');
assert.match(source, /casCoverageLabel/, 'unavailable CAS state must expose received constituent coverage');
assert.match(source, /cas\.reason !== 'outside_cas_window'/,
  'NIFTY CAS badge must stay hidden outside the auction window');
assert.doesNotMatch(source, /confidence\s*=\s*.*(?:pcr|oi_score|composite)/i,
  'frontend must not recompute decision confidence');
assert.match(source, /escapeHtml\(s\.text\)/,
  'active signal text must be escaped before insertion into the dashboard');
assert.match(source, /escapeHtml\(c\.label \|\| c\.key \|\| 'Evidence'\)/,
  'expanded contributor labels must be escaped before insertion');
assert.match(source, /data-signal-id=/,
  'active signals must expose their stable backend identity');
assert.match(source, /signalObservedAt/,
  'active signals must expose their observation time');
assert.match(source, /signalFreshness/,
  'active signals must show current feed freshness');
assert.match(dashboardRenderer, /d\.decision\.suggestedStrategy/,
  'strategy section must default to the Decision Engine recommendation');
assert.match(strategyView, /this\.selectionTouched = true/,
  'manual strategy selection must remain under user control');
assert.match(strategyView, /onclick="ptExecuteDecisionStrategy\(\)"/,
  'strategy-panel execution must submit the Decision Engine strategy');
assert.match(strategyView, /decision\.autoStrategy/,
  'strategy panel must identify the exact Engine Pick being executed');
assert.match(strategyView, /Payoff preview is for simulation/,
  'simulated payoff legs must be distinguished from the executable Engine Pick');
assert.doesNotMatch(strategyView, /Decision Engine pick ·/,
  'strategy panel must not repeat the Suggested Strategy leg/meta summary');
assert.doesNotMatch(strategyView, /ptExecuteLeg\(/,
  'simulated payoff legs must not bypass the Decision Engine execution path');

const analyticsRenderer = fs.readFileSync(new URL('../Dashboard/chain/chain-analytics-renderer.js', import.meta.url), 'utf8');
const simulatorView = fs.readFileSync(new URL('../Dashboard/simulator-view.js', import.meta.url), 'utf8');
const uiControls = fs.readFileSync(new URL('../Dashboard/ui-controls.js', import.meta.url), 'utf8');

assert.doesNotMatch(source, /dd-strategy-summary|Suggested Strategy/,
  'decision detail card and strategy dock must omit the Suggested Strategy summary card across all tabs');
assert.match(source, /sh\.oscillatingRange[\s\S]*short-horizon-osc/,
  'short horizon on Home must surface intraday oscillation context compactly');
assert.doesNotMatch(source, /render(?:NotableActivity|MixedSignals)Html/,
  'Active Signals at the bottom must be the single owner of live signal summaries');
assert.match(source, /aria-label="Active Signals"/,
  'Home must retain its consolidated Active Signals section');
assert.match(source, /class="dd-col-title active-signals-header"[\s\S]*class="signal-family-summary"/,
  'CE/PE and other evidence counts must share the Active Signals header');
assert.doesNotMatch(source, /class="signal-family-grid"/,
  'signal-family counts must not take extra rows above the active observations');
assert.match(panelsCss, /\.verdict:has\(\.short-horizon\)\{margin-bottom:0;padding-bottom:0;\}/,
  'intraday oscillation must not leave trailing verdict padding above Active Signals');
assert.match(panelsCss, /#decision-detail-dock \.decision-detail-card \.detail-body\{padding-top:0;\}/,
  'docked Active Signals must not add top padding above its heading');
assert.match(strategyView, /strategy-rationale/,
  'strategy panel must display strategy rationale text');
assert.match(strategyView, /strategy-grade-badge/,
  'strategy panel must display strategy grade badge when provided');
assert.match(strategyView, /parentWidth <= 28/,
  'strategy payoff canvas must skip sizing when its disclosure card is collapsed');
assert.match(simulatorView, /parentW <= 28/,
  'simulator GEX canvas must skip sizing when its disclosure card is collapsed');
assert.match(analyticsRenderer, /card\.id === 'strategy-simulator-card'[\s\S]*renderStratPayoff\(\)[\s\S]*simUpdate\(\)/,
  'expanding strategy-simulator-card must redraw payoff and simulator charts');
assert.match(uiControls, /'strategy-simulator-card'\s*:\s*'advanced'/,
  'secJump must route strategy-simulator-card to Analytics Signal analysis');
assert.doesNotMatch(uiControls, /'strategy-simulator-card'\s*:\s*'validation'/,
  'secJump must not route strategy-simulator-card to Analytics validation');
assert.match(dashboardRenderer, /id="workspace-advanced"[\s\S]*this\.buildStrategySimulatorCardHtml\(d\)/,
  'Strategy Payoff & Simulator card must render inside Analytics Signal analysis workspace');
const validationSectionMatch = dashboardRenderer.match(/<section id="workspace-validation"[\s\S]*?<\/section>/);
assert.ok(validationSectionMatch && !validationSectionMatch[0].includes('strategy-simulator-card'),
  'Analytics validation workspace must not render strategy-simulator-card');

// Behavioral test: regime explanation must not repeat price/OI changes shown as separate metrics
{
  const execCtx = vm.createContext({
    fmtN: formattersMod.fmtN,
    escapeHtml: formattersMod.escapeHtml,
    signColor: () => 'var(--text-tertiary)',
  });
  vm.runInContext(`${execView}\nthis.ExecView = ExecView;`, execCtx);
  const repeatedDescription =
    'Price and/or futures OI move too small to call a regime (price +0.11%, futures OI -0.05%).';
  const html = new execCtx.ExecView().buildMarketRegimeCard({
    marketRegime: {
      regime: 'Indeterminate',
      description: repeatedDescription,
      price_chg_pct: 0.11,
      fut_oi_chg_pct: -0.05,
    },
    smartMoneySummary: {
      bias: 'Neutral',
      summary: repeatedDescription,
      capitalConfirms: null,
    },
  });
  assert.match(html, /class="info-tip regime-state-tip" data-tip="Price or futures OI movement is below its regime threshold\." tabindex="0"/);
  assert.doesNotMatch(html, /class="story"[^>]*>Price or futures OI movement/,
    'indeterminate explanation should be available on hover, not repeated inline');
  assert.equal((html.match(/\+0\.11%/g) || []).length, 1,
    'price change should appear only in its dedicated metric');
  assert.equal((html.match(/-0\.05%/g) || []).length, 1,
    'futures OI change should appear only in its dedicated metric');
}

// Behavioral test: StrategyView renders rationale/grade/metadata and skips negative canvas sizing while collapsed
{
  const dom = {};
  const sizeCalls = [];
  const mkEl = (id, parentWidth = 0) => ({
    id,
    innerHTML: '',
    value: id === 'strat-strike-select' ? '' : '0',
    dataset: {},
    style: {},
    parentElement: { clientWidth: parentWidth },
    getAttribute: (k) => (k === 'data-h' ? '280' : null),
    getContext: () => ({
      clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
      fill() {}, stroke() {}, save() {}, restore() {}, setLineDash() {}, fillText() {},
      measureText: () => ({ width: 20 }), fillRect() {}, strokeRect() {}, roundRect() {},
    }),
  });
  let canvasParentWidth = 0;
  dom['strat-select'] = mkEl('strat-select');
  dom['strat-strike-select'] = mkEl('strat-strike-select');
  dom['strat-metrics'] = mkEl('strat-metrics');
  dom['strat-legs-row'] = mkEl('strat-legs-row');
  dom['strat-payoff-canvas'] = mkEl('strat-payoff-canvas', 0);
  const ctx = vm.createContext({
    ...formattersMod,
    document: {
      getElementById: (id) => {
        if (id === 'strat-payoff-canvas') dom[id].parentElement.clientWidth = canvasParentWidth;
        return dom[id] || null;
      },
    },
    window: {
      matchMedia: () => ({ matches: false }),
      devicePixelRatio: 1,
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    _selStratIdx: 0,
    _selStrike: null,
    _data: {
      symbol: 'NIFTY',
      expiry: '27-MAR-2099',
      expiryDates: ['27-MAR-2099'],
      spot: 24500,
      atm: 24500,
      lotSize: 75,
      dte: 4,
      atmIV: 14.5,
      strategies: [
        {
          name: 'Iron Condor',
          grade: 'A',
          rationale: 'High IV rank — sell 24400/24600 strangle with wings.',
          legs: [
            { type: 'PE', strike: 24400, action: 'SELL', lots: 1, ltp: 82 },
            { type: 'CE', strike: 24600, action: 'SELL', lots: 1, ltp: 78 },
          ],
        },
      ],
      decision: {
        executeRecommended: false,
        strategyCaution: 'Confidence below threshold',
        autoStrategy: {
          name: 'Iron Condor',
          netPremium: 120,
          maxProfit: 9000,
          ivRegime: 'HIGH',
          ivRank: 74,
          legs: [
            { type: 'PE', strike: 24400, action: 'SELL', lots: 1, ltp: 82 },
          ],
        },
      },
    },
    setHtmlIfChanged: (el, html) => { el.innerHTML = html; },
    sizeCanvasIfChanged: (canvas, w, h) => {
      sizeCalls.push([w, h]);
      return canvas.getContext('2d');
    },
    ptResolveStrategyExpiry: (exp) => exp || '27-MAR-2099',
    ptFmtExpiry: (exp) => exp || '',
    _populateStrikeDropdown: () => {},
    _legPnl: (leg, x, lot) => {
      const k = Number(leg.strike) || 0;
      const ltp = Number(leg.ltp) || 0;
      const intrinsic = String(leg.type).toUpperCase() === 'CE' ? Math.max(0, x - k) : Math.max(0, k - x);
      return (String(leg.action).toUpperCase() === 'BUY' ? intrinsic - ltp : ltp - intrinsic) * lot;
    },
    normCDF: (x) => 0.5 * (1 + Math.sign(x || 0) * 0.5),
  });
  vm.runInContext(`${strategyView}\nthis.StrategyView = StrategyView;`, ctx);
  const view = new ctx.StrategyView();
  view.renderStratPayoff();
  assert.equal(sizeCalls.length, 0, 'collapsed card must not size payoff canvas to negative width');
  assert.match(dom['strat-legs-row'].innerHTML, /Grade A/);
  assert.match(dom['strat-legs-row'].innerHTML, /High IV rank/);
  assert.doesNotMatch(dom['strat-legs-row'].innerHTML, /Decision Engine pick/);
  assert.doesNotMatch(dom['strat-legs-row'].innerHTML, /Net credit ₹120\.0/);

  canvasParentWidth = 628;
  view.renderStratPayoff();
  assert.deepEqual(sizeCalls, [[600, 280]], 'expanded card must size payoff canvas from live parent width');
  assert.doesNotMatch(dom['strat-legs-row'].innerHTML, /24,600\.00 CE/,
    'matching Payoff preview strategy must use autoStrategy legs instead of mismatched template legs');
  assert.match(dom['strat-legs-row'].innerHTML, /24,400\.00 PE/);

  // Grade em-dash placeholder must not render as "Grade —"
  ctx._data.strategies[0].grade = '—';
  view.renderStratPayoff();
  assert.doesNotMatch(dom['strat-legs-row'].innerHTML, /Grade —/);
}

// Behavioral test: secJump from Home -> strategy-simulator-card returns to Home on returnFromSecJump
{
  const simCard = {
    id: 'strategy-simulator-card',
    tagName: 'DETAILS',
    open: false,
    style: {},
    closest: () => null,
    getBoundingClientRect: () => ({ top: 180 }),
  };
  const jumpButton = {
    isConnected: false,
    focused: false,
    focus() { this.focused = true; },
  };
  const scrollCalls = [];
  const workspaces = ['positioning', 'flow', 'institutional', 'advanced', 'validation'].map((k) => ({
    dataset: { dashboardWorkspace: k },
    hidden: true,
  }));
  const uiCtx = vm.createContext({
    URLSearchParams,
    document: {
      documentElement: {},
      body: { dataset: {} },
      activeElement: jumpButton,
      getElementById: (id) => (id === 'strategy-simulator-card' ? simCard : null),
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '[data-dashboard-workspace]' ? workspaces : []),
    },
    window: {
      location: { search: '' },
      scrollY: 420,
      scrollTo(opts) { scrollCalls.push(opts); },
    },
    getComputedStyle: () => ({ getPropertyValue: () => '60' }),
    requestAnimationFrame: (fn) => fn(),
    setTimeout: () => {},
    updateStickyOffsets: () => {},
  });
  vm.runInContext(`${uiControls}\nthis.UiControls = UiControls;`, uiCtx);
  const ui = new uiCtx.UiControls();
  assert.equal(ui.dashboardDestination, 'home');

  jumpButton.isConnected = true;
  ui.secJump('strategy-simulator-card');
  assert.equal(ui.dashboardDestination, 'analytics');
  assert.equal(ui.analyticsSegment, 'advanced');
  assert.equal(simCard.open, true);

  // Live refresh re-applying current destination with _restoringUiState must preserve return state
  ui._restoringUiState = true;
  ui.switchDashboardDestination('analytics');
  ui._restoringUiState = false;

  assert.equal(ui.returnFromSecJump(), true);
  assert.equal(ui.dashboardDestination, 'home');
  assert.equal(simCard.open, false);
  assert.equal(jumpButton.focused, true);
  assert.equal(scrollCalls[scrollCalls.length - 1].top, 420);
  assert.equal(ui.returnFromSecJump(), false, 'second return must be a no-op once consumed');

  // Explicit manual tab switch clears pending return state
  ui.secJump('strategy-simulator-card');
  ui.switchDashboardDestination('market');
  assert.equal(ui.returnFromSecJump(), false);

  // Cross-tab jump from Home -> Advanced Analytics returns to Home on returnFromSecJump
  const advCard = {
    id: 'advanced-analytics-card',
    tagName: 'DETAILS',
    open: false,
    style: {},
    closest: () => null,
    getBoundingClientRect: () => ({ top: 180 }),
  };
  const advZone = {
    id: 'zone-advanced-analytics',
    tagName: 'DIV',
    style: {},
    closest: () => null,
    getBoundingClientRect: () => ({ top: 180 }),
  };
  uiCtx.document.getElementById = (id) => (
    id === 'zone-advanced-analytics' ? advZone : (id === 'advanced-analytics-card' ? advCard : null)
  );
  ui.switchDashboardDestination('home');
  ui.secJump('zone-advanced-analytics');
  assert.equal(ui.dashboardDestination, 'analytics');
  assert.equal(ui.returnFromSecJump(), true);
  assert.equal(ui.dashboardDestination, 'home');
  assert.equal(advCard.open, false);
}

// Home tab contracts: Currency omits empty simulator/risk-plan/VIX, mini-chart meta avoids overlap,
// commodity quote sync updates decision box, and risk-plan saves refresh Engine Pick state.
{
  const commodityView = fs.readFileSync(new URL('../Dashboard/commodity-prices.js', import.meta.url), 'utf8');
  const orderEntry = fs.readFileSync(new URL('../Dashboard/order-entry.js', import.meta.url), 'utf8');
  const responsiveCss = fs.readFileSync(new URL('../styles/responsive.css', import.meta.url), 'utf8');

  assert.match(commodityView, /_syncSharedQuoteContext\(\)[\s\S]*refreshDecisionBoxGuarded\(sharedData\)/,
    'commodity live quote sync must refresh Home decision panel');
  assert.match(orderEntry, /function ptSaveDecisionRiskPlan[\s\S]*renderStratPayoff\(\)/,
    'saving Home risk plan must refresh Execute Engine Pick button state');
  assert.match(source, /verdict-mini-chart-meta/,
    'mini chart metadata must live in a dedicated footer row below the SVG');
  assert.match(panelsCss, /\.verdict-mini-chart-meta\{/,
    'mini chart metadata footer must be styled in panels.css');
  assert.match(panelsCss, /\.dd-sig-list\{[^}]*max-height:\s*210px[^}]*overflow-y:\s*auto/,
    'Active Signals list on Home must stay height-bounded above Suggested Strategy');
  assert.match(responsiveCss, /@media \(max-width:900px\)[\s\S]*\.verdict-reason-hover>\.decision-engine-evidence\{left:auto;right:0;/,
    'mobile Decision Evidence popup must right-align so it stays inside the viewport');

  const tmplCtx = vm.createContext({
    ...formattersMod,
    URLSearchParams,
    Config: { api: { history: '/api/history' } },
    Logger: { warn() {} },
    fetch: async () => ({ ok: false, json: async () => [] }),
    window: {
      dashboardInstrumentMode: 'currency',
      matchMedia: () => ({ matches: false }),
      fetchMarketHistory: async () => [],
    },
    localStorage: { getItem: () => null },
    document: { getElementById: () => null },
    ChainView: function ChainView() {},
    activeAtm: (d) => d.atm || 0,
    computeNetGEX: () => 0,
    computeGammaFlip: () => null,
    getVisibleRangeGreeks: () => [],
    getFilteredChain: (d) => d.chain || [],
    computeRangeChainTotals: (rows) => {
      const ceOI = rows.reduce((s, r) => s + (r.ceOI || 0), 0);
      const peOI = rows.reduce((s, r) => s + (r.peOI || 0), 0);
      return { pcr: ceOI > 0 ? peOI / ceOI : null };
    },
    getThetaDecayMetric: () => ({ available: false }),
    robustPriceExtent: (vals) => ({ min: Math.min(...vals), max: Math.max(...vals) }),
    isBearBias: () => false,
    biasCls: () => '',
    renderIndexTicker: () => '',
    isFuturesReferenceVisible: () => false,
    CURRENCY_SYMBOLS: ['USDINR', 'EURINR', 'GBPINR', 'JPYINR'],
    app: { ui: {} },
  });
  vm.runInContext(`${source}\n${dashboardRenderer}\nthis.ChainView = ChainView;`, tmplCtx);
  const cv = new tmplCtx.ChainView();
  cv.renderSymbolOptions = () => '<option value="NIFTY">NIFTY</option>';
  cv.renderDataSourceOptions = () => '<option value="NSE_BSE">NSE/BSE API</option>';
  assert.equal(cv.buildStrategySimulatorCardHtml({ strategies: [], greeks: [] }), '',
    'Home must omit Strategy Payoff & Simulator when both strategies and greeks are empty');
  const currHtml = cv.renderDecisionBoxHtml({
    symbol: 'USDINR',
    _currencyPayload: true,
    spot: 86.42,
    chain: [],
    decision: { bias: 'NEUTRAL', tradeability: 'NO_TRADE', activeSignals: [] },
  });
  const currTopBarHtml = cv.renderTopBarHtml({
    symbol: 'USDINR',
    _currencyPayload: true,
    spot: 86.42,
    indiaVix: 14.25,
    indiaVixChgPct: -2.1,
  });
  assert.doesNotMatch(currHtml, /data-risk-plan/,
    'Currency Home must not render an open equity/option risk-plan form');
  assert.doesNotMatch(currHtml, /id="decision-engine-evidence"[\s\S]*India VIX/,
    'Currency Home Decision Evidence must omit Equity-only India VIX');
  assert.doesNotMatch(currTopBarHtml, /topbar-vix|India VIX/,
    'Currency top bar must omit Equity-only India VIX');
  assert.doesNotMatch(currHtml, /dd-strategy-jump|dd-strategy-summary|Suggested Strategy/,
    'Currency Home must not show Suggested Strategy summary or Payoff & Simulator jump button');

  // Equity mode keeps risk-plan, places India VIX below spot in top bar (not in popup),
  // puts factor elements on the left of the popup, and formats mini-chart meta row cleanly
  tmplCtx.window.dashboardInstrumentMode = 'equity';
  const eqTopBarHtml = cv.renderTopBarHtml({
    symbol: 'NIFTY',
    spot: 24800,
    spotChange: 120,
    spotChgPct: 0.49,
    lotSize: 75,
    indiaVix: 14.25,
    indiaVixChgPct: -2.1,
    decision: { verdicts: { vix: '14.25 — Calm volatility' } },
  });
  assert.match(eqTopBarHtml, /<span class="spot-block">[\s\S]*id="topbar-spot"[\s\S]*<span class="spot-meta-row">[\s\S]*id="topbar-vix"[^>]*>India VIX <b class="decision-vix-value">14\.25 <em class="decision-vix-chg down">▼2\.10%<\/em><\/b>/,
    'Equity top bar must display India VIX inside .spot-meta-row below #topbar-spot');
  const eqHtml = cv.renderDecisionBoxHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    indiaVix: 14.25,
    indiaVixChgPct: -2.1,
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
    decision: { bias: 'BULLISH', tradeability: 'CONDITIONAL', activeSignals: [] },
  });
  assert.doesNotMatch(eqHtml, /dd-strategy-summary|Suggested Strategy/,
    'Equity Home must omit the Suggested Strategy summary card');
  assert.match(eqHtml, /data-risk-plan/, 'Equity Home must render the per-trade risk plan');
  assert.doesNotMatch(eqHtml, /id="decision-engine-evidence"[\s\S]*India VIX/,
    'Equity Decision Evidence popup must not render India VIX after moving it below symbol price');
  assert.ok(
    eqHtml.indexOf('class="decision-engine-evidence-factors"') < eqHtml.indexOf('class="decision-engine-evidence-context"'),
    'Decision Evidence popup must place factor elements on the left before context',
  );
  assert.match(eqHtml, /verdict-mini-chart-meta/, 'Mini chart must render Vol/OI in .verdict-mini-chart-meta');

  // Key Levels Max Pain tile exposes above/below worth-zero premium summary tooltip
  const mpHtml = cv.renderDecisionBoxHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    maxPain: 24800,
    maxPainDetails: {
      strike: 24800,
      ceWorthlessAbove: 14200000,
      peWorthlessBelow: 18600000,
      totalWorthless: 32800000,
      premiumAdjusted: true,
    },
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
    decision: { bias: 'BULLISH', tradeability: 'CONDITIONAL', activeSignals: [] },
  });
  assert.match(mpHtml, /id="max-pain-breakdown" class="max-pain-popover" role="tooltip"/,
    'Max Pain tile must render a structured breakdown popover');
  assert.match(mpHtml, /<strong><button type="button" class="strike-link max-pain-strike-link" onclick="event\.stopPropagation\(\);openOptionChainAtStrike\(24800\)"[^>]*>24,800\.00<\/button><span class="max-pain-dir down"[^>]*>▼<\/span><\/strong>/,
    'Max Pain strike must open strike investigation while preserving downward ▼ sign');
  assert.match(mpHtml, /Max Pain · 24,800\.00[\s\S]*Premium-adjusted[\s\S]*Above \(≥ 24,800\.00\)[\s\S]*₹1\.42Cr[\s\S]*CE worth zero[\s\S]*Below \(≤ 24,800\.00\)[\s\S]*₹1\.86Cr[\s\S]*PE worth zero[\s\S]*Total worth zero[\s\S]*₹3\.28Cr/,
    'Max Pain structured popover must align Above/Below/Total worth-zero premium rows cleanly');
  const mpAboveHtml = cv.renderDecisionBoxHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    maxPain: 24800,
    maxPainDetails: {
      strike: 24800,
      ceWorthlessAbove: 21000000,
      peWorthlessBelow: 12000000,
      totalWorthless: 33000000,
      premiumAdjusted: true,
    },
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
    decision: { bias: 'BULLISH', tradeability: 'CONDITIONAL', activeSignals: [] },
  });
  assert.match(mpAboveHtml, /<strong><button type="button" class="strike-link max-pain-strike-link" onclick="event\.stopPropagation\(\);openOptionChainAtStrike\(24800\)"[^>]*>24,800\.00<\/button><span class="max-pain-dir up"[^>]*>▲<\/span><\/strong>/,
    'Max Pain value must show upward ▲ sign when above worth-zero premium is max');

  // Key Levels CE/PE walls surface capital-premium walls alongside OI walls
  const wallsHtml = cv.renderDecisionBoxHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    ceWall: 25000,
    peWall: 24600,
    capitalCeWallStrike: 24900,
    capitalPeWallStrike: 24700,
    chain: [
      { strike: 24600, ceOI: 10000, peOI: 1500000, ceLTP: 240, peLTP: 40, cePremiumLocked: 2400000, pePremiumLocked: 60000000 },
      { strike: 24700, ceOI: 20000, peOI: 900000, ceLTP: 180, peLTP: 110, cePremiumLocked: 3600000, pePremiumLocked: 99000000 },
      { strike: 24900, ceOI: 800000, peOI: 20000, ceLTP: 120, peLTP: 190, cePremiumLocked: 96000000, pePremiumLocked: 3800000 },
      { strike: 25000, ceOI: 1200000, peOI: 10000, ceLTP: 45, peLTP: 260, cePremiumLocked: 54000000, pePremiumLocked: 2600000 },
    ],
    decision: { bias: 'BULLISH', tradeability: 'CONDITIONAL', activeSignals: [] },
  });
  assert.match(wallsHtml, /class="wall-side-label info-tip-label">CE Wall<\/span>[\s\S]*class="wall-stack wall-stack--oi">[\s\S]*25,000\.00[\s\S]*▲12\.00L[\s\S]*class="wall-stack wall-stack--cap">[\s\S]*Cap<\/span><button[^>]*>24,900\.00<\/button>[\s\S]*₹9\.60Cr/,
    'CE Wall tile must stack OI strike/▲OI and Cap strike/₹premium in aligned columns');
  assert.match(wallsHtml, /class="wall-side-label info-tip-label">PE Wall<\/span>[\s\S]*class="wall-stack wall-stack--oi">[\s\S]*24,600\.00[\s\S]*▲15\.00L[\s\S]*class="wall-stack wall-stack--cap">[\s\S]*Cap<\/span><button[^>]*>24,700\.00<\/button>[\s\S]*₹9\.90Cr/,
    'PE Wall tile must stack OI strike/▲OI and Cap strike/₹premium in aligned columns');
  assert.match(wallsHtml, /id="ce-wall-breakdown" class="max-pain-popover wall-popover wall-popover--ce"[\s\S]*CE Wall · Resistance[\s\S]*OI vs Capital[\s\S]*OI Wall · 25,000\.00[\s\S]*12\.00L OI[\s\S]*₹5\.40Cr[\s\S]*Cap Wall · 24,900\.00[\s\S]*₹9\.60Cr/,
    'CE Wall click popover must cover full Key Levels width and display only CE details');
  assert.doesNotMatch(wallsHtml.match(/id="ce-wall-breakdown"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)?.[0] || '', /PE Wall|Support|24,600\.00|24,700\.00/,
    'CE Wall popover must not mix PE Wall figures');
  assert.match(wallsHtml, /id="pe-wall-breakdown" class="max-pain-popover wall-popover wall-popover--pe"[\s\S]*PE Wall · Support[\s\S]*OI vs Capital[\s\S]*OI Wall · 24,600\.00[\s\S]*15\.00L OI[\s\S]*₹6\.00Cr[\s\S]*Cap Wall · 24,700\.00[\s\S]*₹9\.90Cr/,
    'PE Wall click popover must cover full Key Levels width and display only PE details');

  // Mini chart right axis margin stays compact (36px) and symmetrically centered
  cv._miniChartHistory = [
    { t: Date.now() - 120000, o: 24790, h: 24810, l: 24785, c: 24800, p: 24800 },
    { t: Date.now() - 60000, o: 24800, h: 24830, l: 24795, c: 24825, p: 24825 },
  ];
  cv._miniChartContextKey = 'NIFTY|EQ|';
  cv._miniChartPrefsSignature = '1m|1D|candle';
  const miniSvgHtml = cv._buildMiniChartHtml({
    symbol: 'NIFTY',
    spot: 24825,
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
  });
  assert.match(miniSvgHtml, /<line x1="244" y1="6" x2="244" y2="84"/,
    'Mini chart axis divider must sit at PW=244 (36px right margin)');
  assert.match(miniSvgHtml, /<rect x="246" y="[^"]+" width="32" height="13"/,
    'Mini chart live price pill must be symmetrically inset inside the 36px right margin');
  assert.match(miniSvgHtml, /<text x="262" y="13"[^>]*text-anchor="middle"/,
    'Mini chart high/low axis labels must center on the right axis column');

  // Home glance chips: PCR falls back to filtered-chain totals when totalPCR
  // is omitted, and the GEX/chart-link chips stay hidden without greeks.
  const noGreeksChips = cv._buildGlanceChipsHtml({
    symbol: 'CRUDEOIL',
    spot: 6150,
    atm: 6150,
    chain: [{ strike: 6150, ceOI: 100, peOI: 200 }],
    greeks: [],
    optionsUnavailable: true,
    decision: { bias: 'BULLISH', confidence: 72, tradeability: 'CONDITIONAL' },
  });
  assert.match(noGreeksChips, /<span>PCR<\/span><strong>2\.00/,
    'glance chips must compute chain PCR fallback when totalPCR is omitted');
  assert.doesNotMatch(noGreeksChips, /Long gamma|Short gamma|Net gamma exposure/,
    'glance chips must omit the GEX chip when greeks are empty or optionsUnavailable');
  assert.doesNotMatch(noGreeksChips, /glance-chip--link/,
    'glance chips must hide the Greeks/GEX chart link when greeks are empty');

  // Glance chips put Theta above PCR and PCR to the left of Participation, with single-line Chart header
  const savedNetGex = tmplCtx.computeNetGEX;
  const savedTheta = tmplCtx.getThetaDecayMetric;
  const savedGreeks = tmplCtx.getVisibleRangeGreeks;
  tmplCtx.getVisibleRangeGreeks = () => [{ strike: 24800, cGamma: 0.001, pGamma: 0.001 }];
  tmplCtx.computeNetGEX = () => 1.25;
  tmplCtx.getThetaDecayMetric = () => ({ available: true, thetaPct: 0.8 });
  const orderedChips = cv._buildGlanceChipsHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    totalPCR: 1.15,
    oiChgPCR: 1.32,
    chain: [{ strike: 24800, ceOI: 100, peOI: 115, ceChgOI: 10, peChgOI: 25, ceVolChg: 10, peVolChg: 20 }],
    decision: { bias: 'BULLISH', confidence: 72, tradeability: 'CONDITIONAL' },
  });
  tmplCtx.computeNetGEX = savedNetGex;
  tmplCtx.getThetaDecayMetric = savedTheta;
  tmplCtx.getVisibleRangeGreeks = savedGreeks;
  const chipLabels = [...orderedChips.matchAll(/<div class="glance-chip[^"]*"[^>]*><span>([^<]+)<\/span>|<button type="button" class="glance-chip[^"]*"[^>]*><span>([^<]+)<\/span>/g)]
    .map(m => m[1] || m[2]);
  assert.deepEqual(chipLabels, ['Chart', 'Theta', 'GEX', 'PCR', 'Participation'],
    'Glance chips must place Chart header first, Theta above, and PCR left of Participation');
  assert.match(orderedChips, /<span>PCR<\/span><strong>1\.15 <em class="glance-pcr-shift up">▲0\.15<\/em> · ΔOI 1\.32<\/strong>/,
    'PCR badge must include directional PCR shift alongside PCR and ΔOI');
  const navCss = fs.readFileSync(new URL('../styles/navigation.css', import.meta.url), 'utf8');
  assert.match(navCss, /\.glance-chip--link\{[^}]*flex-direction:row;[^}]*justify-content:space-between;/,
    'Chart and Greeks / GEX link header must sit on a single horizontal row');
  assert.match(navCss, /\.gex-support-group\{[^}]*border:1px solid var\(--border\);[^}]*background:var\(--bg-1\);/,
    'Glance chips container must share the outer card frame of Key Levels');

  // activeMarketSegment defaults to 'snapshot' instead of 'overview'
  const marketOverviewNoSeg = cv.buildMarketOverviewHtml();
  assert.match(marketOverviewNoSeg, /data-segment-key="snapshot"[^>]*class="workspace-segment-link active"/,
    'buildMarketOverviewHtml fallback must select snapshot when ui.marketSegment is unset');
  assert.match(dashboardRenderer, /const activeMarketSegment = app\.ui\.marketSegment \|\| 'snapshot';/,
    'renderDashboard must fall back activeMarketSegment to snapshot instead of overview');
  assert.doesNotMatch(dashboardRenderer, /exec-section-wrap|renderExecutiveDashboard/,
    'dashboard renderer must not compute or patch dead #exec-section-wrap');

  // patchOuterHtmlIfChanged skips [hidden] workspace nodes unless patchHidden is set
  const domUtils = await import('../shared/modules/dom-utils.mjs');
  let builds = 0;
  const hiddenNode = {
    outerHTML: '<div id="hidden-card">old</div>',
    dataset: {},
    closest: (sel) => (sel === '[hidden]' ? { hidden: true } : null),
  };
  globalThis.document = {
    getElementById: (id) => (id === 'hidden-card' ? hiddenNode : null),
  };
  domUtils.patchOuterHtmlIfChanged('hidden-card', () => {
    builds += 1;
    return '<div id="hidden-card">new</div>';
  });
  assert.equal(builds, 0, 'patchOuterHtmlIfChanged must skip building HTML when ancestor is [hidden]');
  domUtils.patchOuterHtmlIfChanged('hidden-card', () => {
    builds += 1;
    return '<div id="hidden-card">forced</div>';
  }, { patchHidden: true });
  assert.equal(builds, 1, 'patchOuterHtmlIfChanged must build HTML when patchHidden: true');
  delete globalThis.document;
}

// Analytics tab contracts: Conviction Gauge raw chain adaptation, Vol/OI summary without slider,
// Analytics in-tab scroll & reload persistence, and non-equity FII/DII & volatility formatting.
{
  const convictionSrc = fs.readFileSync(new URL('../Dashboard/conviction-gauge.js', import.meta.url), 'utf8');
  const chainViewModelsSrc = fs.readFileSync(new URL('../Dashboard/chain/chain-view-models.js', import.meta.url), 'utf8');
  const simulatorSrc = fs.readFileSync(new URL('../Dashboard/simulator-view.js', import.meta.url), 'utf8');
  const volatilitySrc = fs.readFileSync(new URL('../Dashboard/volatility-view.js', import.meta.url), 'utf8');

  // 1. Conviction Gauge Pillar 3 reads raw d.chain fields (ceOI/peOI/ceSignal/peSignal)
  const cgCtx = vm.createContext({
    ...formattersMod,
    chainCombinedSignal: () => ({ cls: '', label: '' }),
    spClass: () => '',
    activeAtm: (d) => d.atm || 0,
    getFilteredChain: (d) => d.chain || [],
    getVisibleRangeGreeks: (d) => d.greeks || [],
    computeGammaFlip: () => null,
  });
  vm.runInContext(`${chainViewModelsSrc}\n${convictionSrc}\nthis.computeConvictionGauge = computeConvictionGauge;`, cgCtx);
  const gauge = cgCtx.computeConvictionGauge({
    spot: 24500,
    atm: 24500,
    totalPCR: 1.1,
    oiChgPCR: 1.1,
    greeks: [],
    chain: [
      { strike: 24500, ceOI: 100, peOI: 500, ceSignal: 'Writing BuildUp', peSignal: 'Put Buying' },
      { strike: 24550, ceOI: 100, peOI: 500, ceSignal: 'Writing BuildUp', peSignal: 'Put Buying' },
    ],
  });
  assert.equal(gauge.pillars[2].vote, -1,
    'Smart Money Lean pillar must read ceOI/peOI/ceSignal/peSignal from raw chain rows');

  // 2. SimulatorView updates #oi-flow-block-summary even when #sim-spot-slider and greeks are absent
  const summaryNode = { innerHTML: '' };
  const voiGridNode = { innerHTML: '' };
  const simCtx = vm.createContext({
    ...formattersMod,
    INST_NEAR_BAND_STRIKES: 4,
    INST_THRESHOLDS: {
      near: { oiMult: 1.5, volRatioMax: 20, blockVal: 1.5 },
      far: { oiMult: 2.0, volRatioMax: 25, blockVal: 2.0 },
    },
    instBandFor: () => 'near',
    marketStructureLabels: () => [],
    smartMoneyBadge: () => ({ dot: '', label: 'RETAIL', color: '' }),
    setHtmlIfChanged: (el, html) => { el.innerHTML = html; },
    _data: {
      symbol: 'USDINR',
      spot: 86.42,
      atm: 86.5,
      strikeStep: 0.25,
      greeks: [],
      volOiRatios: { '86.5': { ce: 2.1, pe: 0.4 } },
      chain: [{ strike: 86.5, ceOI: 10000, peOI: 8000 }],
    },
    document: {
      hidden: false,
      getElementById: (id) => (
        id === 'oi-flow-block-summary' ? summaryNode : id === 'sdt-voi-grid' ? voiGridNode : null
      ),
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout: (fn) => fn(),
  });
  vm.runInContext(`${simulatorSrc}\nthis.SimulatorView = SimulatorView;`, simCtx);
  const sim = new simCtx.SimulatorView();
  sim.simInit();
  assert.match(summaryNode.innerHTML, /High turnover<\/small><strong>1<\/strong>/,
    'Vol/OI summary must update from chain rows when simulator slider and greeks are absent');

  // 3. Analytics reload does not hijack Home, and in-tab segment switch does not scroll overview off-screen
  const scrollLog = [];
  const zones = {
    'zone-capital-flow': { id: 'zone-capital-flow', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 180 }) },
    'zone-institutional': { id: 'zone-institutional', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 180 }) },
  };
  const workspaces = ['flow', 'institutional', 'advanced', 'validation'].map((k) => ({
    dataset: { dashboardWorkspace: k },
    hidden: true,
  }));
  const uiCtx = vm.createContext({
    URLSearchParams,
    loadDashboardUiState: () => ({ destination: 'home', analyticsSegment: 'flow', openDetails: ['strategy-simulator-card'] }),
    saveDashboardUiState: () => {},
    document: {
      documentElement: {},
      body: { dataset: {}, classList: { add() {}, toggle() {} } },
      activeElement: null,
      getElementById: (id) => zones[id] || null,
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === '[data-dashboard-workspace]' ? workspaces : []),
    },
    window: { location: { search: '' }, scrollY: 0, scrollTo(opts) { scrollLog.push(opts); } },
    getComputedStyle: () => ({ getPropertyValue: () => '60' }),
    requestAnimationFrame: (fn) => fn(),
    setTimeout: () => {},
    updateStickyOffsets: () => {},
  });
  vm.runInContext(`${uiControls}\nthis.UiControls = UiControls;`, uiCtx);
  const ui = new uiCtx.UiControls();
  ui.applyPersistedNavBeforeData();
  assert.equal(ui.dashboardDestination, 'home',
    'open strategy-simulator-card in saved.openDetails must not hijack destination from home on reload');
  ui.switchDashboardDestination('analytics');
  scrollLog.length = 0;
  ui.secJump('zone-institutional');
  assert.equal(ui.analyticsSegment, 'institutional');
  assert.equal(scrollLog.length, 0,
    'switching Analytics segments in-place must not scroll .analytics-overview off-screen');

  // 4. Non-equity FII/DII copy and missing Volatility metric formatting
  const execCtx = vm.createContext({
    ...formattersMod,
    signColor: () => 'var(--text-tertiary)',
    window: { dashboardInstrumentMode: 'commodity' },
  });
  vm.runInContext(`${execView}\nthis.ExecView = ExecView;`, execCtx);
  const fiiHtml = new execCtx.ExecView().buildFiiDiiSummaryCard({ instrumentMode: 'commodity', fiiDiiBias: {} });
  assert.match(fiiHtml, /Equity only/, 'commodity Analytics must mark FII/DII as Equity only');
  assert.doesNotMatch(fiiHtml, /openFiiDiiModal|Tier 3/, 'commodity Analytics must not link equity FII/DII modal or leak Tier 3');

  const volCtx = vm.createContext({
    ...formattersMod,
    ChainView: function ChainView() {},
  });
  vm.runInContext(`${volatilitySrc}\nthis.ChainView = ChainView;`, volCtx);
  const volHtml = new volCtx.ChainView().buildVolatilityHtml({});
  assert.doesNotMatch(volHtml, /—%/, 'missing IV/HV/Skew metrics must render "—" rather than "—%"');
  assert.match(volHtml, /<details class="card" id="volatility-card" open>/, 'Volatility card must open by default');

  const scenarioSrc = fs.readFileSync(new URL('../Dashboard/scenario-analysis-view.js', import.meta.url), 'utf8');
  assert.match(scenarioSrc, /<details class="card" id="scenario-analysis-card" open>/, 'Scenario P&L card must open by default');
  assert.match(dashboardRenderer, /id="workspace-validation"[\s\S]*class="validation-research-grid"[\s\S]*buildVolatilityHtml[\s\S]*buildScenarioAnalysisHtml/,
    'Risk validation workspace must group Volatility and Scenario P&L in a two-column grid');

  // 5. Clicking Risk validation expands both Volatility and Scenario P&L cards even if collapsed
  const volCardMock = { id: 'volatility-card', tagName: 'DETAILS', open: false };
  const scenCardMock = { id: 'scenario-analysis-card', tagName: 'DETAILS', open: false };
  const valZoneMock = { id: 'zone-confirmation', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 180 }) };
  const origGetById = uiCtx.document.getElementById;
  uiCtx.document.getElementById = (id) => (
    id === 'zone-confirmation' ? valZoneMock
      : id === 'volatility-card' ? volCardMock
      : id === 'scenario-analysis-card' ? scenCardMock
      : origGetById(id)
  );
  ui.secJump('zone-confirmation');
  assert.equal(volCardMock.open, true, 'Risk validation jump must expand Volatility card');
  assert.equal(scenCardMock.open, true, 'Risk validation jump must expand Scenario P&L card');

  const advCardMock2 = { id: 'advanced-analytics-card', tagName: 'DETAILS', open: false };
  const simCardMock2 = { id: 'strategy-simulator-card', tagName: 'DETAILS', open: false };
  const advZoneMock2 = { id: 'zone-advanced-analytics', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 180 }) };
  uiCtx.document.getElementById = (id) => (
    id === 'zone-advanced-analytics' ? advZoneMock2
      : id === 'advanced-analytics-card' ? advCardMock2
      : id === 'strategy-simulator-card' ? simCardMock2
      : origGetById(id)
  );
  ui.secJump('zone-advanced-analytics');
  assert.equal(advCardMock2.open, true, 'Signal analysis jump must expand Advanced Analytics card');
  assert.equal(simCardMock2.open, true, 'Signal analysis jump must expand Strategy Payoff & Simulator card');
}

console.log('Decision contracts passed');
