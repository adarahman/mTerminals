import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as formattersMod from '../shared/modules/formatters.mjs';

const templateSource = fs.readFileSync(new URL('../Dashboard/chain/chain-template.js', import.meta.url), 'utf8');
const miniChartSource = fs.readFileSync(new URL('../Dashboard/chain/chain-mini-chart.js', import.meta.url), 'utf8');
const source = `${templateSource}\n${miniChartSource}`;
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
assert.match(source, /\['futures', 'Futures positioning'\]/,
  'decision detail must retain a visible futures-positioning row when evidence is missing');
assert.match(source, /dec\.degraded/, 'decision view must expose degraded state');
assert.match(source, /dec\.missingInputs/, 'decision view must expose missing inputs');
assert.match(source, /dec\.tradeability/, 'decision view must consume backend tradeability');
assert.match(source, /dec\.tradeabilityReason/, 'decision view must consume backend tradeability reason');
assert.match(source, /dec\.confirmationLevels/, 'decision view must consume backend confirmation levels');
assert.match(source, /id="topbar-vix"[^>]*><span class="idx-pill-sym">India VIX<\/span><b class="decision-vix-value">/,
  'top market ticker bar must display India VIX');
assert.match(source, /d\.indiaVixChgPct/, 'top-bar India VIX display must read indiaVixChgPct');
assert.match(source, /decision-engine-evidence-columns">\s*<section class="decision-engine-evidence-factors"[\s\S]*<section class="decision-engine-evidence-context"/,
  'decision evidence popup must render factor elements on the left and context on the right');
assert.doesNotMatch(source, /<div class="decision-engine-evidence-title">Factors<\/div>/,
  'decision evidence popup must omit the redundant Factors section heading');
assert.doesNotMatch(source, /class="decision-evidence-top"/,
  'top Decision Engine card must not duplicate the weighted evidence factor rows shown in #decision-engine-evidence');
assert.match(source, /class="decision-engine-critical-grid"[\s\S]*<span>Action<\/span>[\s\S]*<span>Net Score<\/span>[\s\S]*<span>Readiness<\/span>/,
  'Decision Engine card must always display critical Action, Net Score, and Readiness tiles in a 3-column grid');
assert.match(panelsCss, /\.decision-flow-level-grid>div,\.decision-flow-walls>\.oic-build-row\{[^}]*padding:7px 10px;/,
  'Key Levels items (Max Pain, ATM, CE Wall, PE Wall) must share uniform boxed tile formatting');
assert.match(panelsCss, /\.max-pain-hover\.popover-open>\.max-pain-popover\{opacity:1;visibility:visible;pointer-events:auto;/,
  'Max Pain and CE/PE Wall popovers must open only when toggled via click (.popover-open)');
assert.match(panelsCss, /\.decision-flow-level-max-pain>\.max-pain-popover\{[^}]*width:100%;[^}]*min-height:104px;/,
  'Max Pain popover must span the full Key Levels width to cover CE/PE Wall rows cleanly');
assert.match(panelsCss, /\.wall-popover\{top:0;left:0;right:0;width:auto;[^}]*min-height:100%;/,
  'CE/PE Wall click popovers must span the walls container cleanly');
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
assert.match(source, /<details class="short-horizon-details"[\s\S]*<summary class="short-horizon-summary-bar"[\s\S]*<div class="short-horizon-primary-row">[\s\S]*short-horizon-horizon-pill[\s\S]*shHoverPopoverHtml/,
  'short horizon must be collapsible with 5-15m horizon in second row below title and hover message breakdown');
assert.match(source, /class="short-horizon-hover-popover"/,
  'short horizon message hover breakdown popover must be defined');
assert.match(source, /Minute Impulse &amp; VWAP[\s\S]*1m Move[\s\S]*2m Move[\s\S]*3m Move[\s\S]*Fut vs VWAP/,
  'expanded Short Horizon column 1 must show non-duplicated minute impulse and VWAP metrics');
assert.doesNotMatch(source, /class="short-horizon-osc-kicker">Momentum &amp; Flow</,
  'expanded Short Horizon body must not repeat Momentum & Flow summary already in the header');
assert.match(source, /class="short-horizon-layout"[\s\S]*short-horizon-primary-column[\s\S]*short-horizon-osc-column[\s\S]*short-horizon-context-column/,
  'expanded Short Horizon must use the 2-column primary+osc layout with full-width signals footer');
assert.doesNotMatch(source, /short-horizon-three-grid/,
  'expanded Short Horizon must not use the old cramped 3-column outer grid');
assert.match(panelsCss, /\.short-horizon-layout\{[\s\S]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1\.25fr\)/,
  'Short Horizon layout must allocate balanced 2-column widths above the full-width context band');
assert.match(panelsCss, /\.short-horizon-context-column\{[\s\S]*grid-column:1\/-1;/,
  'Signals & Track Record footer band must span the full Short Horizon width');
const rendererSrc = fs.readFileSync(new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url), 'utf8');
assert.match(rendererSrc, /id="decision-overview-dock"[\s\S]*id="decision-strategy-dock"[\s\S]*id="decision-confirmation-dock"[\s\S]*id="decision-short-horizon-dock"/,
  'short horizon dock must render below mini chart (overview), strategy/context, and confirmation docks');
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

  // Switching to Strategy & Simulator while already inside Analytics swaps in place without scrolling or saving jump return state
  ui.switchDashboardWorkspace('advanced');
  const scrollsBeforeSim = scrollCalls.length;
  simCard.open = false;
  uiCtx.document.getElementById = (id) => (
    id === 'strategy-simulator-card' ? simCard : (id === 'zone-advanced-analytics' ? advZone : (id === 'advanced-analytics-card' ? advCard : null))
  );
  ui.secJump('strategy-simulator-card');
  assert.equal(ui.dashboardDestination, 'analytics');
  assert.equal(ui.analyticsSegment, 'advanced');
  assert.equal(simCard.open, true);
  assert.equal(ui.returnFromSecJump(), false, 'in-Analytics Strategy & Simulator switch must not create jump return state');
  assert.equal(scrollCalls.length, scrollsBeforeSim, 'in-Analytics Strategy & Simulator switch must not scroll past tabs');
}

// Regression test: clicking Strategy & Simulator from Signal analysis must not kick back to Analytics Overview
{
  const jumps = [];
  const workspaces = [];
  const advWorkspace = { dataset: {} };
  const fnoCtx = vm.createContext({
    ChainView: function ChainView() {},
    URLSearchParams,
    document: {
      body: { dataset: { dashboardDestination: 'analytics' } },
      getElementById: (id) => (id === 'workspace-advanced' ? advWorkspace : null),
      querySelector: () => null,
    },
    window: {
      dashboardInstrumentMode: 'equity',
      secJump: (target) => {
        jumps.push(target);
        if (target === 'strategy-simulator-card') fnoCtx.app.ui.analyticsSegment = 'advanced';
      },
    },
    app: {
      ui: {
        analyticsSegment: 'advanced',
        switchDashboardWorkspace: (w) => {
          workspaces.push(w);
          fnoCtx.app.ui.analyticsSegment = w;
        },
      },
    },
  });
  vm.runInContext(`${dashboardRenderer}\nthis.FnoHomeView = FnoHomeView;`, fnoCtx);
  const view = new fnoCtx.FnoHomeView();
  fnoCtx.window.fnoHomeView = view;
  view.analyticsFocus = 'advanced';
  view.selectWorkspaceSubContext('analytics', 'simulator');
  assert.equal(view.analyticsFocus, 'simulator');
  assert.deepEqual(jumps, ['strategy-simulator-card'], 'clicking Strategy & Simulator from Signal analysis must call secJump');
  assert.deepEqual(workspaces, [], 'must not redirect to Analytics overview when switching from Signal analysis to Strategy & Simulator');
  view.selectWorkspaceSubContext('analytics', 'advanced');
  assert.equal(view.analyticsFocus, 'advanced');
  assert.equal(jumps[1], 'zone-advanced-analytics');
}

// Home tab contracts: Currency omits empty simulator/risk-plan/VIX, mini-chart meta avoids overlap,
// commodity quote sync updates decision box, and risk-plan saves refresh Engine Pick state.
{
  const commodityView = fs.readFileSync(new URL('../Dashboard/commodity-prices.js', import.meta.url), 'utf8');
  const orderEntry = fs.readFileSync(new URL('../Dashboard/order-entry.js', import.meta.url), 'utf8');
  const responsiveCss = fs.readFileSync(new URL('../styles/responsive.css', import.meta.url), 'utf8');

  assert.match(commodityView, /_syncSharedQuoteContext\(\)[\s\S]*refreshDecisionBoxGuarded\(sharedData\)/,
    'commodity live quote sync must refresh Home decision panel');
  assert.doesNotMatch(commodityView, /renderMarketHeaderHtml\([^)]+\)\}\$\{decisionParts\.supportingHtml\}/,
    'commodity dashboard render must not append a duplicate supportingHtml Short Horizon section after renderMarketHeaderHtml');
  assert.match(orderEntry, /function ptSaveDecisionRiskPlan[\s\S]*renderStratPayoff\(\)/,
    'saving Home risk plan must refresh Execute Engine Pick button state');
  assert.match(source, /verdict-mini-chart-meta/,
    'mini chart metadata must live in a dedicated footer row below the SVG');
  assert.match(panelsCss, /\.verdict-mini-chart-meta\{/,
    'mini chart metadata footer must be styled in panels.css');
  assert.match(panelsCss, /\.dd-sig-list\{[^}]*max-height:\s*210px[^}]*overflow-y:\s*auto/,
    'Active Signals list on Home must stay height-bounded above Suggested Strategy');
  assert.match(responsiveCss, /@media \(max-width:900px\)[\s\S]*\.verdict-reason-hover>\.decision-engine-evidence\{left:0;right:0;width:auto;/,
    'mobile Decision Evidence popup must span inside the card so it stays inside the viewport');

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
  assert.match(eqTopBarHtml, /class="topbar-marketline"[\s\S]*id="topbar-vix"[^>]*><span class="idx-pill-sym">India VIX<\/span><b class="decision-vix-value">14\.25 <em class="decision-vix-chg down">▼2\.10%<\/em><\/b>/,
    'Equity top market ticker bar must display India VIX alongside market indices');
  assert.doesNotMatch(eqTopBarHtml, /<span class="spot-meta-row">[\s\S]*id="topbar-vix"/,
    'Equity spot meta row must keep only symbol/contract facts without India VIX');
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

  // Sticky mini-chart meta preserves last non-empty metadata across partial live ticks for the same contract
  const fullMetaHtml = cv._buildMiniChartHtml({
    symbol: 'NIFTY',
    spot: 24810,
    dayOpen: 24750,
    dayHigh: 24840,
    dayLow: 24730,
    syntheticBasis: 12.5,
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
  });
  assert.match(fullMetaHtml, /Syn \+12\.5/, 'full snapshot populates mini-chart indications');
  const partialMetaHtml = cv._buildMiniChartHtml({
    symbol: 'NIFTY',
    spot: 24815,
    chain: [],
  });
  assert.match(partialMetaHtml, /verdict-mini-chart-meta-left[\s\S]*Syn \+12\.5[\s\S]*verdict-mini-chart-ranges[\s\S]*mc-range-52w[\s\S]*mc-range-day[\s\S]*24,840/,
    'partial tick for same contract keeps Vol/OI + indications in left column beside top-right 52W then Day Range lines');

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
    'Max Pain chart hover must render a structured breakdown popover');
  assert.match(mpHtml, /Max Pain · 24,800\.00[\s\S]*class="max-pain-dir down"[^>]*>▼<\/span>[\s\S]*Premium-adjusted[\s\S]*Above \(≥ 24,800\.00\)[\s\S]*₹1\.42Cr[\s\S]*CE worth zero[\s\S]*Below \(≤ 24,800\.00\)[\s\S]*₹1\.86Cr[\s\S]*PE worth zero[\s\S]*Total worth zero[\s\S]*₹3\.28Cr/,
    'Max Pain structured popover must align Above/Below/Total worth-zero premium rows and downward ▼ sign cleanly');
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
  assert.match(mpAboveHtml, /Max Pain · 24,800\.00[\s\S]*class="max-pain-dir up"[^>]*>▲<\/span>/,
    'Max Pain popover must show upward ▲ sign when above worth-zero premium is max');

  // Key Levels CE/PE walls expose full OI vs Capital details in chart-hover popovers without separate boxes below chart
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
  assert.doesNotMatch(wallsHtml, /class="verdict-mini-chart-levels"|class="decision-flow-level-grid"|class="decision-flow-walls"/,
    'Separate CE Wall / PE Wall / Max Pain boxes below mini chart must be removed');
  assert.match(wallsHtml, /id="ce-wall-breakdown" class="max-pain-popover wall-popover wall-popover--ce"[\s\S]*CE Wall · Resistance[\s\S]*OI vs Capital[\s\S]*OI Wall · 25,000\.00[\s\S]*12\.00L OI[\s\S]*₹5\.40Cr[\s\S]*Cap Wall · 24,900\.00[\s\S]*₹9\.60Cr/,
    'CE Wall hover popover must display only CE details');
  assert.doesNotMatch(wallsHtml.match(/id="ce-wall-breakdown"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)?.[0] || '', /PE Wall|Support|24,600\.00|24,700\.00/,
    'CE Wall popover must not mix PE Wall figures');
  assert.match(wallsHtml, /id="pe-wall-breakdown" class="max-pain-popover wall-popover wall-popover--pe"[\s\S]*PE Wall · Support[\s\S]*OI vs Capital[\s\S]*OI Wall · 24,600\.00[\s\S]*15\.00L OI[\s\S]*₹6\.00Cr[\s\S]*Cap Wall · 24,700\.00[\s\S]*₹9\.90Cr/,
    'PE Wall hover popover must display only PE details');

  // Mini chart delegates rendering to ChartRenderer on a responsive <canvas> and hosts deduplicated Key Levels
  cv._miniChartHistory = [
    { t: Date.now() - 120000, o: 24790, h: 24810, l: 24785, c: 24800, p: 24800 },
    { t: Date.now() - 60000, o: 24800, h: 24830, l: 24795, c: 24825, p: 24825 },
  ];
  cv._miniChartContextKey = 'NIFTY|EQ|';
  cv._miniChartPrefsSignature = '1m|1D|candle';
  const miniCanvasHtml = cv._buildMiniChartHtml({
    symbol: 'NIFTY',
    spot: 24825,
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
  });
  assert.match(miniCanvasHtml, /class="verdict-mini-chart-stage"[\s\S]*<canvas id="verdict-mini-chart-canvas"/,
    'Mini chart must render a responsive ChartRenderer canvas inside .verdict-mini-chart-stage');
  assert.doesNotMatch(miniCanvasHtml, /<svg/,
    'Mini chart must use main ChartRenderer canvas instead of a separate custom SVG implementation');
  assert.equal(cv._miniChartRenderState.series.length, 3,
    'Mini chart state must preserve shared history plus live candle for ChartRenderer');
  assert.equal(cv._miniChartRenderState.series.at(-1).c, 24825,
    'Mini chart latest candle must reflect live spot price');

  // Mini chart prepares in-range OI key levels and compact indication chips
  const miniRichHtml = cv._buildMiniChartHtml({
    symbol: 'NIFTY',
    spot: 24825,
    ceWall: 24840,
    peWall: 24790,
    maxPain: 24810,
    syntheticBasis: 24.5,
    pcrContrarian: 'Overbought',
    ivSkewMetrics: { wingSkew25d: 2.4 },
    greeks: [{ strike: 24800, netGEX: 1.0 }],
    chain: [{ strike: 24800, ceOI: 1000, peOI: 1200, ceVol: 500, peVol: 600 }],
  });
  assert.deepEqual(
    {
      ceWall: cv._miniChartRenderState.oiLevels.ceWall,
      peWall: cv._miniChartRenderState.oiLevels.peWall,
      maxPain: cv._miniChartRenderState.oiLevels.maxPain,
    },
    { ceWall: 24840, peWall: 24790, maxPain: 24810 },
    'Mini chart render state must pass CE Wall, PE Wall, and Max Pain into ChartRenderer.drawOiLevels',
  );
  assert.match(miniRichHtml, /class="verdict-mini-chart-indications"[\s\S]*Syn \+24\.5[\s\S]*Put Skew \+2\.4%[\s\S]*PCR Overbought/,
    'Mini chart must show compact Synthetic Basis, Skew, and Contrarian PCR indications');
  assert.match(mpHtml, /id="verdict-mini-chart"[\s\S]*class="verdict-mini-chart-popovers"[\s\S]*id="max-pain-breakdown"/,
    'Max Pain breakdown popup must live inside the Chart card popover host');
  assert.match(wallsHtml, /id="verdict-mini-chart"[\s\S]*class="verdict-mini-chart-popovers"[\s\S]*id="ce-wall-breakdown"[\s\S]*id="pe-wall-breakdown"/,
    'CE/PE Wall breakdown popups must live inside the Chart card popover host');
  assert.match(wallsHtml, /<div class="decision-flow-label">Market Context<\/div>/,
    'Strategy dock column must hold Market Context without duplicating Key Levels boxes');
  const dashboardJs = fs.readFileSync(new URL('../Dashboard/dashboard.js', import.meta.url), 'utf8');
  assert.match(dashboardJs, /closest\('#verdict-mini-chart-canvas'\)[\s\S]*findOiLevelAtPoint/,
    'Hovering near OI levels on the mini chart canvas must trigger key-level breakdown popups');

  // Mini chart keeps full 1D session bars (no 55-bar close-up crop) as an exact unzoom of Main Chart
  const sessionStartMs = Date.UTC(2026, 11, 15, 3, 45); // 09:15 IST
  const fullDayBars = Array.from({ length: 70 }, (_, idx) => ({
    t: sessionStartMs + idx * 60000,
    o: 24750 + idx,
    h: 24755 + idx,
    l: 24745 + idx,
    c: 24752 + idx,
    p: 24752 + idx,
  }));
  const fullDayWindowPts = tmplCtx.resolveUnzoomedChartPoints(fullDayBars, { range: '1m', windowKey: '1D', type: 'candle' }, 'EQ');
  assert.equal(fullDayWindowPts.length, 70,
    'Mini chart 1D unzoomed view must preserve all 70 session candles instead of cropping to 55');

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
  assert.match(noGreeksChips, /glance-chip-subline[^>]*>PCR 2\.00/,
    'glance chips must fold chain PCR fallback into the Participation badge');
  assert.doesNotMatch(noGreeksChips, /Long gamma|Short gamma|Net gamma exposure/,
    'glance chips must omit the GEX chip when greeks are empty or optionsUnavailable');
  assert.doesNotMatch(noGreeksChips, /glance-chip--link/,
    'glance chips must hide the Greeks/GEX chart link when greeks are empty');

  // Glance chips merge Theta+GEX into one Greeks chip, with PCR folded into Participation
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
  assert.deepEqual(chipLabels, ['Chart', 'Greeks', 'Participation'],
    'Glance chips must place Chart header first, merge Theta+GEX into Greeks, and fold PCR into Participation');
  assert.match(orderedChips, /<span>Greeks<\/span><strong>Long gamma · 1\.25B<small class="glance-chip-sub glance-chip-subline">Straddle θ 0\.8%\/day<\/small><\/strong>/,
    'Greeks badge must show GEX headline with straddle theta on the sub-line');

  // Whole-chain gexSummary takes precedence over visible-range helpers on Home Overview
  const savedNetGex2 = tmplCtx.computeNetGEX;
  const savedFlip2 = tmplCtx.computeGammaFlip;
  const savedGreeks2 = tmplCtx.getVisibleRangeGreeks;
  tmplCtx.computeNetGEX = () => 9.99;
  tmplCtx.computeGammaFlip = () => ({ strike: 24500 });
  tmplCtx.getVisibleRangeGreeks = () => [{ strike: 24800, netGEX: 9.99 }];
  const summaryChips = cv._buildGlanceChipsHtml({
    symbol: 'NIFTY',
    spot: 24800,
    atm: 24800,
    chain: [{ strike: 24800, ceOI: 100, peOI: 115 }],
    gexSummary: { totalGex: -2.5, gammaFlipStrike: 24900 },
  });
  tmplCtx.computeNetGEX = savedNetGex2;
  tmplCtx.computeGammaFlip = savedFlip2;
  tmplCtx.getVisibleRangeGreeks = savedGreeks2;
  assert.match(summaryChips, /Short gamma · -2\.50B · Flip 24,?900/,
    'Home Greeks chip must prefer whole-chain gexSummary totalGex and gammaFlipStrike');
  assert.match(summaryChips, /whole chain/,
    'Home Greeks chip tooltip must state whole-chain scope when gexSummary is used');
  assert.match(orderedChips, /glance-chip-subline[^>]*>PCR 1\.15 <em class="glance-pcr-shift up">▲0\.15<\/em> · ΔOI 1\.32/,
    'Participation badge must carry PCR shift alongside PCR and ΔOI on its second line');
  const navCss = fs.readFileSync(new URL('../styles/navigation.css', import.meta.url), 'utf8');
  assert.match(navCss, /\.glance-chip--link\{[^}]*flex-direction:row;[^}]*justify-content:space-between;/,
    'Chart and Greeks / GEX link header must sit on a single horizontal row');
  assert.match(navCss, /\.gex-support-group\{[^}]*border:1px solid var\(--border\);[^}]*background:var\(--bg-1\);/,
    'Glance chips container must share the outer card frame of Key Levels');

  // Currency mode Home glance chips render CDS chain context cleanly
  const savedMode = tmplCtx.window.dashboardInstrumentMode;
  tmplCtx.window.dashboardInstrumentMode = 'currency';
  const currencyChips = cv._buildGlanceChipsHtml({
    symbol: 'USDINR',
    spot: 84.5,
    atm: 84.5,
    chain: [{ strike: 84.5, ceOI: 1000, peOI: 1500 }],
  });
  tmplCtx.window.dashboardInstrumentMode = savedMode;
  assert.match(currencyChips, /CDS Chain[\s\S]*PCR 1\.50/,
    'Currency mode Home Market Context must display CDS chain OI and PCR summary');

  // activeMarketSegment defaults to '' (full Market view) until a segment pill is clicked
  const marketOverviewNoSeg = cv.buildMarketOverviewHtml();
  assert.doesNotMatch(marketOverviewNoSeg, /class="workspace-segment-link active"/,
    'buildMarketOverviewHtml fallback must not pre-select a segment when ui.marketSegment is unset');
  assert.match(dashboardRenderer, /const activeMarketSegment = app\.ui\.marketSegment \|\| '';/,
    'renderDashboard must leave activeMarketSegment empty for full Market view until clicked');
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

  // 6. Active Signals timeline keeps latest alert at top and scrolls inside the Decision Engine row height
  const navCss = fs.readFileSync(new URL('../styles/navigation.css', import.meta.url), 'utf8');
  assert.match(navCss, /@media \(min-width:1025px\)\{[\s\S]*grid-template-rows:auto auto auto;/,
    'Desktop Row 1 grid height must track Topbar / Decision Engine content height');
  assert.match(navCss, /#decision-detail-dock\{contain:size;\}/,
    'Active Signals dock must use size containment so scrollable signals never inflate Row 1');
  assert.match(navCss, /#decision-detail-dock \.dd-sig-list\{[^}]*overflow-y:auto;/,
    'Active Signals list must scroll vertically inside the Row 1 grid cell');

  const tplCtx = vm.createContext({
    ChainView: function ChainView() {},
    escapeHtml: formattersMod.escapeHtml,
    fmtI: formattersMod.fmtI,
    fmtN: formattersMod.fmtN,
  });
  const mergeFnMatch = source.match(/ChainView\.prototype\._mergeActiveSignalTimeline = function[\s\S]*?\n\};/);
  assert.ok(mergeFnMatch, '_mergeActiveSignalTimeline helper must exist in chain-template.js');
  vm.runInContext(mergeFnMatch[0], tplCtx);
  const view = new tplCtx.ChainView();
  const basePayload = { symbol: 'NIFTY', expiry: '15-Dec-2026', decision: { decisionTimestamp: '2026-12-14T10:00:00+05:30' } };
  const t1 = view._mergeActiveSignalTimeline(basePayload, [
    { id: 'sig:old', text: 'Older signal', severity: 'info', observedAt: '2026-12-14T10:00:00+05:30' },
  ]);
  assert.deepEqual(Array.from(t1.signals, s => s.id), ['sig:old']);

  const t2 = view._mergeActiveSignalTimeline(
    { symbol: 'NIFTY', expiry: '15-Dec-2026', decision: { decisionTimestamp: '2026-12-14T10:05:00+05:30' } },
    [
      { id: 'sig:new', text: 'Latest alert', severity: 'warn', observedAt: '2026-12-14T10:05:00+05:30' },
    ],
  );
  assert.deepEqual(Array.from(t2.signals, s => s.id), ['sig:new', 'sig:old'],
    'latest signal alert must appear at the top while older alerts stay below');
  assert.equal(t2.signals[0].isCurrent, true);
  assert.equal(t2.signals[1].isCurrent, false);

  // State flips on the same logical slot replace in-place rather than leaving OLD duplicates
  const t3 = view._mergeActiveSignalTimeline(
    { symbol: 'NIFTY', expiry: '15-Dec-2026', decision: { decisionTimestamp: '2026-12-14T10:06:00+05:30' } },
    [
      { id: 'confirmation:price-action:confirms', text: 'Price action confirms directional bias', severity: 'ok', observedAt: '2026-12-14T10:06:00+05:30' },
      { id: 'oi-velocity:ce:24800:writing', text: 'CE Writing at 24800 (+18%) — resistance building', severity: 'warn', observedAt: '2026-12-14T10:06:00+05:30' },
    ],
  );
  assert.deepEqual(
    Array.from(t3.signals.filter(s => s.isCurrent), s => s.id),
    ['confirmation:price-action:confirms', 'oi-velocity:ce:24800:writing'],
  );
  const t4 = view._mergeActiveSignalTimeline(
    { symbol: 'NIFTY', expiry: '15-Dec-2026', decision: { decisionTimestamp: '2026-12-14T10:07:00+05:30' } },
    [
      { id: 'confirmation:price-action:conflicts', text: 'Price action conflicts with directional bias', severity: 'warn', observedAt: '2026-12-14T10:07:00+05:30' },
      { id: 'oi-velocity:ce:24800:unwinding', text: 'CE Unwinding at 24800 (-18%) — resistance weakening', severity: 'ok', observedAt: '2026-12-14T10:07:00+05:30' },
    ],
  );
  assert.equal(
    t4.signals.filter(s => s.id.startsWith('confirmation:price-action:')).length,
    1,
    'state flip on price-action must replace previous state in place',
  );
  assert.equal(
    t4.signals.filter(s => s.id.startsWith('oi-velocity:ce:24800:')).length,
    1,
    'action flip on strike OI velocity must replace previous state in place',
  );
  assert.equal(t4.signals[0].id, 'confirmation:price-action:conflicts');

  const t5 = view._mergeActiveSignalTimeline(
    { symbol: 'CRUDEOIL', expiry: '20-JUL-2026', decision: { decisionTimestamp: '2026-12-14T10:08:00+05:30' } },
    [{ id: 'fut-opt-div:bullish futures + bearish options', text: 'Capital Flow diverges: Bullish Futures + Bearish Options', severity: 'warn', observedAt: '2026-12-14T10:08:00+05:30' }],
  );
  assert.equal(t5.signals.length, 1);
  const t6 = view._mergeActiveSignalTimeline(
    { symbol: 'CRUDEOIL', expiry: '20-JUL-2026', decision: { decisionTimestamp: '2026-12-14T10:09:00+05:30' } },
    [{ id: 'capital-conf:confirmed bearish', text: 'Capital Flow: Confirmed Bearish', severity: 'warn', observedAt: '2026-12-14T10:09:00+05:30' }],
  );
  assert.equal(t6.signals.length, 1, 'capital-conf and fut-opt-div must share one slot');
  assert.equal(t6.signals[0].id, 'capital-conf:confirmed bearish');
  assert.equal(
    t6.signals[0].text,
    'Capital Flow: Bearish from Divergence',
    'transitioning from divergence to bearish must display Bearish from Divergence',
  );
  const t7 = view._mergeActiveSignalTimeline(
    { symbol: 'CRUDEOIL', expiry: '20-JUL-2026', decision: { decisionTimestamp: '2026-12-14T10:10:00+05:30' } },
    [{ id: 'capital-conf:confirmed bearish', text: 'Capital Flow: Confirmed Bearish', severity: 'warn', observedAt: '2026-12-14T10:10:00+05:30' }],
  );
  assert.equal(
    t7.signals[0].text,
    'Capital Flow: Bearish from Divergence',
    'steady bearish poll must preserve Bearish from Divergence during the same streak',
  );
  const t8 = view._mergeActiveSignalTimeline(
    { symbol: 'CRUDEOIL', expiry: '20-JUL-2026', decision: { decisionTimestamp: '2026-12-14T10:11:00+05:30' } },
    [{ id: 'capital-conf:confirmed bullish', text: 'Capital Flow: Confirmed Bullish', severity: 'ok', observedAt: '2026-12-14T10:11:00+05:30' }],
  );
  assert.equal(t8.signals[0].text, 'Capital Flow: Confirmed Bullish');
  assert.match(source, /const currentSigs = sigs\.filter\(signal => signal && signal\.isCurrent !== false\)/,
    'header family chips and observation count must count only live current signals, not OLD rows');

  // 7. Institutional Activity Crux aligns Strongest and BIAS direction with leg buildup signals
  const cruxCtx = vm.createContext({
    ...formattersMod,
    instBandFor: () => 'near',
    signColor: () => 'var(--text-tertiary)',
    window: { dashboardInstrumentMode: 'commodity' },
  });
  vm.runInContext(`${execView}\nthis.ExecView = ExecView;`, cruxCtx);
  const execInstance = new cruxCtx.ExecView();

  const buyingCeCruxHtml = execInstance.buildInstitutionalActivitySummaryCard({
    atm: 7100,
    greeks: [{ strike: 7000 }, { strike: 7100 }],
    footprintRanked: [{ strike: 7100, footprintScore: 98, dominantSide: 'CE' }],
    chain: [{
      strike: 7100, ceOI: 5000, peOI: 2000, ceChgOI: 1200, peChgOI: 100,
      ceSignal: 'Buying BuildUp', peSignal: '',
    }],
  });
  assert.match(buyingCeCruxHtml, /oic-strongest-sig" style="color:var\(--pos\);">Buying<\/span><strong style="color:var\(--pos\);">98<\/strong>/,
    'CE Buying BuildUp strongest score must render bullish (--pos) with Buying tag');
  assert.match(buyingCeCruxHtml, /b-green[\s\S]*CE-led \(bullish tilt\)/,
    'CE Buying BuildUp ranked strikes must show bullish tilt, not bearish tilt');
  assert.match(buyingCeCruxHtml, /Buying BuildUp · ΔOI/,
    'Near-ATM leader must include the leg buildup state');

  const writingCeCruxHtml = execInstance.buildInstitutionalActivitySummaryCard({
    atm: 7100,
    greeks: [{ strike: 7000 }, { strike: 7100 }],
    footprintRanked: [{ strike: 7100, footprintScore: 98, dominantSide: 'CE' }],
    chain: [{
      strike: 7100, ceOI: 5000, peOI: 2000, ceChgOI: 1200, peChgOI: 100,
      ceSignal: 'Writing BuildUp', peSignal: '',
    }],
  });
  assert.match(writingCeCruxHtml, /oic-strongest-sig" style="color:var\(--neg\);">Writing<\/span><strong style="color:var\(--neg\);">98<\/strong>/,
    'CE Writing BuildUp strongest score must render bearish (--neg) with Writing tag');
  assert.match(writingCeCruxHtml, /b-red[\s\S]*CE-heavy \(bearish tilt\)/,
    'CE Writing BuildUp ranked strikes must show bearish tilt');

  const neutralCeCruxHtml = execInstance.buildInstitutionalActivitySummaryCard({
    atm: 7100,
    greeks: [{ strike: 7000 }, { strike: 7100 }],
    footprintRanked: [{ strike: 7100, footprintScore: 98, dominantSide: 'CE' }],
    chain: [{ strike: 7100, ceOI: 5000, peOI: 2000, ceChgOI: 0, peChgOI: 0, ceSignal: '', peSignal: '' }],
  });
  assert.match(neutralCeCruxHtml, /<strong style="color:var\(--text-primary\);">98<\/strong>/,
    'Neutral/unclassified CE footprint score must not render red (--neg)');
  assert.match(neutralCeCruxHtml, /b-blue[\s\S]*CE-dominant \(activity\)/,
    'Neutral CE activity must not falsely claim bearish tilt');

  // 8. chainCombinedSignal / ceBias / peBias properly classify Buying BuildUp and Long Unwinding
  const chainHelpersSrc = fs.readFileSync(new URL('../Dashboard/chain/chain-helpers.js', import.meta.url), 'utf8');
  const chCtx = vm.createContext({ _chainRange: 10 });
  vm.runInContext(`${chainHelpersSrc}\nthis.chainCombinedSignal = chainCombinedSignal;`, chCtx);
  assert.equal(chCtx.chainCombinedSignal('Buying BuildUp', '').label, 'Bullish');
  assert.equal(chCtx.chainCombinedSignal('Buying BuildUp', 'Writing BuildUp').label, 'Strong Bullish');
  assert.equal(chCtx.chainCombinedSignal('Writing BuildUp', 'Buying BuildUp').label, 'Strong Bearish');
  assert.equal(chCtx.chainCombinedSignal('Long Unwinding', 'Short Covering').label, 'Strong Bearish');

  // 9. Institutional Full Report modal renders qualified strikes from chain footprintScore or footprintRanked fallback
  const simViewSrc = fs.readFileSync(new URL('../Dashboard/simulator-view.js', import.meta.url), 'utf8');
  const sdtRowsEl = { innerHTML: '' };
  const sdtStatEls = {
    'sdt-rows': sdtRowsEl,
    'sdt-stat-atm': { textContent: '' },
    'sdt-stat-spot': { textContent: '', previousElementSibling: { classList: { contains: () => false } } },
    'sdt-stat-totaloi': { textContent: '' },
    'sdt-stat-pcr': { textContent: '', style: {} },
  };
  const fullReportSimCtx = vm.createContext({
    ...formattersMod,
    instBandFor: (strike, atm, step) => Math.round(Math.abs(strike - atm) / (step || 50)) <= 4 ? 'near' : 'far',
    INST_THRESHOLDS: { near: { oiMult: 1.5, volRatioMax: 40 }, far: { oiMult: 2, volRatioMax: 40 } },
    smartMoneyBadge: () => ({ dot: '🟢', label: 'ACC', color: 'var(--green)' }),
    marketStructureLabels: () => ({}),
    setHtmlIfChanged: (el, html) => { el.innerHTML = html; },
    document: { getElementById: (id) => sdtStatEls[id] || null },
    window: { dashboardInstrumentMode: 'commodity' },
    _data: {
      atm: 7100,
      spot: 7110,
      strikeStep: 50,
      volOiRatios: { '7100': { ce: 1.2, pe: 0.8 } },
      footprintRanked: [{ strike: 7100, footprintScore: 98, dominantSide: 'CE' }],
      chain: [{
        strike: 7100, ceOI: 5000, peOI: 2000, ceChgOI: 1200, peChgOI: 100, ceIV: 28, peIV: 30,
      }],
    },
  });
  vm.runInContext(`${simViewSrc}\nthis.SimulatorView = SimulatorView;`, fullReportSimCtx);
  const fullReportSimInst = new fullReportSimCtx.SimulatorView();
  fullReportSimInst.simRenderTable([], 7110, 28);
  assert.match(sdtRowsEl.innerHTML, /data-strike="7100"/,
    'Full report modal must populate qualified strikes even when footprintScore is supplied via footprintRanked fallback');

  // 10. patchTopBarAndDecision symbol switch moves the fresh detail card without duplicating it
  assert.match(dashboardRenderer, /const freshDetail = document\.querySelector\?\.\('#sec-decision #decision-detail-card'\);[\s\S]*detailDock\.replaceChildren\(freshDetail\);/,
    'symbol switch must dock the fresh #decision-detail-card rather than re-attaching the stale card');
  assert.match(dashboardRenderer, /if \(!symbolChanged\) this\.refreshDecisionBoxGuarded\(d\);/,
    'symbol switch must not run a duplicate refreshDecisionBoxGuarded pass on the same tick');
  assert.match(dashboardRenderer, /h\+=this\.renderMarketHeaderHtml\(d, isBear, decisionHtml\);\s*this\._lastTopBarSymbol = d\.symbol;/,
    'renderDashboard must record _lastTopBarSymbol so the next same-symbol tick patches in place');
  assert.match(source, /String\(rawPayload\.symbol \|\| ''\)\.toUpperCase\(\) === String\(d\.symbol \|\| ''\)\.toUpperCase\(\)/,
    'mini-chart history hydration callback must not revert a switched symbol using stale _data');

  // 11. Decision Engine Historical Experience strip + popover + escaping contract
  const histCtx = vm.createContext({
    ...formattersMod,
    ChainView: function ChainView() {},
    window: { dashboardInstrumentMode: 'equity' },
    document: { createElement: () => ({ innerHTML: '', content: { querySelector: () => null } }) },
    localStorage: { getItem: () => null, setItem: () => {} },
    _shCal: {},
    app: { ui: {} },
  });
  vm.runInContext(`${source}\n${dashboardRenderer}\nthis.ChainView = ChainView;`, histCtx);
  const histCv = new histCtx.ChainView();
  const sampleD = {
    symbol: 'NIFTY',
    dte: 4,
    marketRegime: { regime: 'Long Unwinding' },
  };
  const sampleDec = {
    actionType: 'SPREAD_BEAR',
    bias: 'BEARISH',
    confidence: 52,
    market: { regime: 'Long Unwinding' },
    activeSignals: [{ id: 'wall:pe', text: 'PE wall nearby' }],
  };
  const q = histCv._extractHistoricalSetupQuery(sampleD, sampleDec);
  assert.equal(q.cacheKey, 'NIFTY|SPREAD_BEAR|BEARISH|Long Unwinding|2+|40-59|wall:pe|');

  histCv._histExp = {
    [q.cacheKey]: {
      available: true,
      symbol: 'NIFTY',
      historyWindow: { tradingDays: 28, minuteBars: 7838 },
      match: {
        label: 'SPREAD_BEAR · <img src=x onerror=alert(1)>',
        exactLabel: 'SPREAD_BEAR · Long Unwinding',
        spells: 4,
        days: 3,
      },
      spotOutcomes: {
        '15m': { winRatePct: 44.2, meanSignedPts: -10.73 },
        '60m': { winRatePct: 30.6, meanSignedPts: -27.02 },
        eod: { winRatePct: 22.5, meanSignedPts: -56.7 },
      },
      strategyOutcomes: {
        eod: { winRatePct: 0.0, meanPts: -5.62 },
      },
      modifiers: [
        { tone: 'caution', label: 'PE Wall <script>', detail: '38.1% win @ +15m' },
      ],
      recentAnalogues: [
        { date: '2026-12-17', time: '11:42', spot: 25570.45, spot15mPts: -51.05, spotEodPts: -92.1, strategyEodPts: -2.8 },
      ],
      verdict: {
        tone: 'caution" onmouseover="alert(1)',
        headline: 'Caution <b>test</b>: 44% win (-10.7 pts) @ +15m',
        summary: 'Matched 4 spell(s)',
      },
    },
  };
  const histHtml = histCv._buildHistoricalExperienceHtml(sampleD, sampleDec);
  assert.match(histHtml, /decision-history-strip--neutral/,
    'hostile verdict tone must be sanitized to safe neutral class');
  assert.ok(!histHtml.includes('onmouseover="alert'),
    'hostile verdict tone must not break out of class attribute');
  histCv._histExp[q.cacheKey].verdict.tone = 'caution';
  const cautionHistHtml = histCv._buildHistoricalExperienceHtml(sampleD, sampleDec);
  assert.match(cautionHistHtml, /decision-history-strip--caution/,
    'clean caution verdict tone must render caution strip modifier');
  assert.ok(!histHtml.includes('<img') && !histHtml.includes('<script') && !histHtml.includes('<b>test'),
    'historical experience markup must escape all backend strings');
  assert.match(histHtml, /id="decision-history-popover"/,
    'historical experience popover must be mounted for hover/click inspection');
  assert.match(histHtml, /2026-12-17 11:42/,
    'recent similar historical instances must render in popover');

  // 12. Trap Warning must not be duplicated in both Decision Engine and Active Signals
  assert.ok(!source.includes('decision-engine-trap-pill'),
    'Decision Engine card must not duplicate the Trap Warning banner already rendered in Active Signals');
  assert.match(source, /<div class="dd-trap">[\s\S]*?<span class="lbl">Trap Warning<\/span>/,
    'Active Signals card must retain the canonical Trap Warning banner');
  assert.ok(!panelsCss.includes('.decision-engine-trap-pill'),
    'removed .decision-engine-trap-pill rule must not linger in panels.css');

  // 13. Toggling off an active Analytics sub-context must stay on Analytics overview (never jump to Market)
  {
    const wsEls = ['positioning', 'flow', 'institutional', 'advanced', 'validation'].map((name) => ({
      dataset: { dashboardWorkspace: name },
      hidden: true,
    }));
    const ovCtx = vm.createContext({
      URLSearchParams,
      window: { scrollTo: () => {}, location: { search: '' } },
      document: {
        body: { dataset: { dashboardDestination: 'analytics' } },
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: (sel) => (sel === '[data-dashboard-workspace]' ? wsEls : []),
      },
      requestAnimationFrame: () => {},
      loadDashboardUiState: () => ({ destination: 'analytics', analyticsSegment: 'institutional' }),
      saveDashboardUiState: () => {},
      updateStickyOffsets: () => {},
    });
    vm.runInContext(`${uiControls}\nthis.UiControls = UiControls;`, ovCtx);
    const ovUi = new ovCtx.UiControls();
    ovUi.switchDashboardWorkspace('overview');
    assert.equal(ovUi.dashboardDestination, 'analytics', 'switchDashboardWorkspace("overview") must stay on analytics, not redirect to market');
    assert.equal(ovUi.analyticsSegment, 'overview');
    assert.ok(wsEls.filter((el) => el.dataset.dashboardWorkspace !== 'positioning').every((el) => !el.hidden),
      'Analytics overview must reveal all four analytics workspaces');
    assert.equal(wsEls.find((el) => el.dataset.dashboardWorkspace === 'positioning').hidden, true,
      'Market positioning workspace must remain hidden on Analytics overview');
  }

  // 14. Click-to-review Signal Builder message history & append-only event log
  {
    const logFnMatch = source.match(/ChainView\.prototype\.getActiveSignalLog = function[\s\S]*?\n\};/);
    assert.ok(logFnMatch, 'getActiveSignalLog helper must exist in chain-template.js');
    const logCtx = vm.createContext({
      ChainView: function ChainView() {},
      escapeHtml: formattersMod.escapeHtml,
    });
    vm.runInContext(`${mergeFnMatch[0]}\n${logFnMatch[0]}`, logCtx);
    const logView = new logCtx.ChainView();
    logView._mergeActiveSignalTimeline(
      { symbol: 'NIFTY', expiry: '20-JAN-2027', decision: { decisionTimestamp: '2026-12-21T10:00:00+05:30' } },
      [{ id: 'confirmation:price-action:confirms', text: 'Price action confirms bullish setup', severity: 'ok', observedAt: '2026-12-21T10:00:00+05:30' }],
    );
    logView._mergeActiveSignalTimeline(
      { symbol: 'NIFTY', expiry: '20-JAN-2027', decision: { decisionTimestamp: '2026-12-21T10:01:00+05:30' } },
      [{ id: 'confirmation:price-action:conflicts', text: 'Price action conflicts with bearish spike', severity: 'warn', observedAt: '2026-12-21T10:01:00+05:30' }],
    );
    logView._mergeActiveSignalTimeline(
      { symbol: 'NIFTY', expiry: '20-JAN-2027', decision: { decisionTimestamp: '2026-12-21T10:02:00+05:30' } },
      [],
    );
    const snap = logView.getActiveSignalLog('NIFTY::20-JAN-2027');
    assert.equal(snap.symbol, 'NIFTY');
    assert.equal(snap.expiry, '20-JAN-2027');
    assert.equal(snap.events.length, 3, 'append-only log must retain NEW, FLIPPED, and CLEARED events');
    assert.equal(snap.events[0].eventType, 'CLEARED');
    assert.equal(snap.events[1].eventType, 'FLIPPED');
    assert.equal(snap.events[1].previousText, 'Price action confirms bullish setup');
    assert.equal(snap.events[2].eventType, 'NEW');
    assert.equal(snap.currentSlotIds.size, 0, 'cleared slot must no longer be in currentSlotIds');
    // Verify snapshot isolation from future mutations
    snap.events[0].text = 'MUTATED';
    assert.notEqual(logView.getActiveSignalLog('NIFTY::20-JAN-2027').events[0].text, 'MUTATED',
      'getActiveSignalLog must return defensive copies so frozen modal stays immutable');
    // Verify ring-buffer cap at 200 events
    for (let i = 0; i < 210; i++) {
      logView._mergeActiveSignalTimeline(
        { symbol: 'NIFTY', expiry: '20-JAN-2027', decision: { decisionTimestamp: '2026-12-21T10:05:00+05:30' } },
        [{ id: `burst:${i}`, text: `Burst signal ${i}`, severity: 'info', observedAt: '2026-12-21T10:05:00+05:30' }],
      );
    }
    assert.equal(logView.getActiveSignalLog('NIFTY::20-JAN-2027').events.length, 200,
      'append-only signal event log must cap at 200 entries');

    assert.match(source, /class="dd-sig-review-btn"/, 'Active Signals header must expose a Review button');
    assert.match(source, /data-signal-slot="/, 'Active Signals rows must expose data-signal-slot');
    assert.match(dashboardRenderer, /ChainView\._signalReviewDelegated/, 'click/keydown delegation must be bound at document level so tick replacements never drop listeners');
    assert.match(dashboardRenderer, /\.dd-sig-review-btn:hover/, 'detailInteractionActive must protect Review button from replacement mid-click');
    assert.match(dashboardRenderer, /liveDetail\.replaceWith\(freshDetail\)[\s\S]*?_bindDecisionDetailGuard\(\)/, 'refreshDecisionBoxGuarded must re-bind after replacing #decision-detail-card');
    assert.match(dashboardRenderer, /app\.modal\.notifySignalHistoryUpdate\(\)/, 'refreshDecisionBoxGuarded must notify the frozen modal of incoming events');

    const dashboardHtml = fs.readFileSync(new URL('../Dashboard/DashboardPro.html', import.meta.url), 'utf8');
    const modalMgr = fs.readFileSync(new URL('../Dashboard/modal-manager.js', import.meta.url), 'utf8');
    const dashboardJs = fs.readFileSync(new URL('../Dashboard/dashboard.js', import.meta.url), 'utf8');
    assert.match(dashboardHtml, /id="signal-history-modal"/, 'DashboardPro.html must declare #signal-history-modal');
    assert.match(modalMgr, /openSignalHistoryModal\(opts = \{\}\)/, 'ModalManager must expose openSignalHistoryModal');
    assert.match(modalMgr, /st\.frozen = true;/, 'Signal History modal must open frozen by default');
    assert.match(modalMgr, /\$\{esc\(ev\.text \|\| ''\)\}/, 'modal must escape signal message text');
    assert.match(modalMgr, /\$\{esc\(ev\.previousText\)\}/, 'modal must escape previous signal text');
    assert.match(dashboardJs, /window\.openSignalHistoryModal\s*=/, 'dashboard.js must expose window.openSignalHistoryModal');
  }
}

console.log('Decision contracts passed');
