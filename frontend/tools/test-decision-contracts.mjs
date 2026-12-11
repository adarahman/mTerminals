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
assert.match(source, /<small>India VIX<\/small><strong class="decision-vix-value">\$\{vixPopupHtml\}/,
  'decision evidence popup must display India VIX value and change info with the summary metrics');
assert.match(source, /d\.indiaVixChgPct/, 'decision evidence popup must read indiaVixChgPct');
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

assert.match(source, /dd-strategy-summary/,
  'decision detail card must surface suggested strategy summary');
assert.match(source, /matchedLegsMatchAuto/,
  'decision detail card must never render a strategy rationale whose legs contradict autoStrategy.legs');
assert.match(source, /secJump\('strategy-simulator-card'\)/,
  'decision detail strategy summary must jump to Strategy Payoff & Simulator');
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
assert.ok(source.indexOf('aria-label="Active Signals"') < source.indexOf('${strategySummaryHtml}'),
  'Suggested Strategy must appear below Active Signals');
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
assert.match(uiControls, /homeTargets\s*=\s*new Set\(\['strategy-simulator-card'\]\)/,
  'secJump must keep strategy-simulator-card within the Home tab');
assert.doesNotMatch(uiControls, /'strategy-simulator-card'\s*:\s*'validation'/,
  'secJump must not route strategy-simulator-card to Analytics validation');
assert.match(dashboardRenderer, /id="decision-detail-dock"[^>]*>\$\{this\.buildStrategySimulatorCardHtml\(d\)\}/,
  'Strategy Payoff & Simulator card must render in Home decision-detail-dock');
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
    isConnected: true,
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
      querySelector: (sel) => (sel === '.dd-strategy-jump' ? jumpButton : null),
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

  ui.secJump('strategy-simulator-card');
  assert.equal(ui.dashboardDestination, 'home');
  assert.equal(simCard.open, true);

  // Live refresh re-applying current destination with _restoringUiState must preserve return state
  ui._restoringUiState = true;
  ui.switchDashboardDestination('home');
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

console.log('Decision contracts passed');
