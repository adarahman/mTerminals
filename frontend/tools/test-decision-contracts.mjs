import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../Dashboard/chain/chain-template.js', import.meta.url), 'utf8');
const dashboardRenderer = fs.readFileSync(new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url), 'utf8');
const strategyView = fs.readFileSync(new URL('../Dashboard/strategy-view.js', import.meta.url), 'utf8');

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
assert.match(strategyView, /payoff preview below is for simulation/,
  'simulated payoff legs must be distinguished from the executable Engine Pick');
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
assert.match(uiControls, /'strategy-simulator-card'\s*:\s*'validation'/,
  'secJump must route strategy-simulator-card to the validation workspace');

// Behavioral test: StrategyView renders rationale/grade/metadata and skips negative canvas sizing while collapsed
{
  const dom = {};
  const sizeCalls = [];
  const mkEl = (id, parentWidth = 0) => ({
    id,
    innerHTML: '',
    value: '0',
    dataset: {},
    style: {},
    parentElement: { clientWidth: parentWidth },
    getAttribute: (k) => (k === 'data-h' ? '280' : null),
    getContext: () => ({
      clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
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
  const formatters = fs.readFileSync(new URL('../shared/utils/formatters.js', import.meta.url), 'utf8');
  const ctx = vm.createContext({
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
    fmtI: (v) => String(Math.round(v)),
    fmtN: (v, d = 2) => Number(v).toFixed(d),
    normCDF: (x) => 0.5 * (1 + Math.sign(x || 0) * 0.5),
  });
  vm.runInContext(formatters, ctx);
  vm.runInContext(`${strategyView}\nthis.StrategyView = StrategyView;`, ctx);
  const view = new ctx.StrategyView();
  view.renderStratPayoff();
  assert.equal(sizeCalls.length, 0, 'collapsed card must not size payoff canvas to negative width');
  assert.match(dom['strat-legs-row'].innerHTML, /Grade A/);
  assert.match(dom['strat-legs-row'].innerHTML, /High IV rank/);
  assert.match(dom['strat-legs-row'].innerHTML, /Net credit ₹120\.0/);

  canvasParentWidth = 628;
  view.renderStratPayoff();
  assert.deepEqual(sizeCalls, [[600, 280]], 'expanded card must size payoff canvas from live parent width');
}

console.log('Decision contracts passed');
