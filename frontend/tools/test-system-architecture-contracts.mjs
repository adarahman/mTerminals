import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const marketContext = read('Dashboard/chain/market-context.js');
const renderer = [
  read('Dashboard/chain/chain-dense-renderer.js'),
  read('Dashboard/chain/chain-dashboard-renderer.js'),
  read('Dashboard/chain/chain-analytics-renderer.js'),
].join('\n');
const store = read('shared/stores/market-store.js');
const service = read('shared/services/data-service.js');
const server = read('../src/application/market_cycle.py');
const modal = read('Dashboard/modal-manager.js');
const chainView = read('Dashboard/chain/chain-view.js');
const uiControls = read('Dashboard/ui-controls.js');
const dashboardHtml = read('Dashboard/DashboardPro.html');
const storeContext = vm.createContext({ window: {} });
vm.runInContext(`${store}\nthis.MarketStore = MarketStore;`, storeContext);
const deltaStore = new storeContext.MarketStore();
deltaStore.ingest({
  type: 'full', version: 'NIFTY:EXP:1',
  payload: { chain: [{ strike: 24000, ceLTP: 100, ceOI: 500, temporary: true }] },
});
deltaStore.ingest({
  type: 'delta', baseVersion: 'NIFTY:EXP:1',
  payload: { chain: { _keyed: true, _key_field: 'strike', changed: [
    { strike: 24000, ceLTP: 101.5, _removed: ['temporary'] },
  ] } },
});
const patchedRow = deltaStore.state.chain[0];

const checks = [
  ['ticker rows have stable keys', !marketContext.includes('data-index-symbol="VIX"') && marketContext.includes('data-index-symbol="${backendSymbol}"')],
  ['symbol switch encodes once via URLSearchParams', marketContext.includes("params.set('symbol', requestedSymbol)") && !marketContext.includes("params.set('symbol', encodeURIComponent(")],
  ['routine ticker updates patch fields', marketContext.includes('function patchIndexTicker(d)') && marketContext.includes("value.textContent = fmtI(idx['Last Price'])")],
  ['ticker rebuild is structural only', marketContext.includes("expected.join('|') !== existing.join('|')")],
  ['live renderer avoids ticker outerHTML replacement', renderer.includes('patchIndexTicker(d)') && !renderer.includes('tickerEl.outerHTML = html')],
  ['full snapshots establish a wire baseline', server.includes('"type": "full"') && store.includes('this.baselineVersion = msg.version || null')],
  ['incompatible deltas are rejected', store.includes('msg.baseVersion !== this.baselineVersion') && store.includes("this.emit('baselineMismatch'")],
  ['baseline mismatch requests coherent recovery', service.includes("this.store.on('baselineMismatch'") && service.includes('this.wsManager.connect(undefined, true)')],
  ['market events carry metadata rather than snapshots', store.includes('messageType: msg && msg.type') && !store.includes("emit('market:update', this.state)")],
  ['semantic navigation events are published', chainView.includes("emit('range:change'") && renderer.includes("emit('expiry:change'") && modal.includes("emit('strike:select'")],
  ['jump rail follows the active workspace', uiControls.includes('_syncRailContext(next)') && dashboardHtml.includes('data-rail-destination="market"') && dashboardHtml.includes('data-rail-destination="analytics"')],
  ['jump rail keeps workspace jumps separate from utility actions', dashboardHtml.includes('rail-context-nav') && dashboardHtml.includes('rail-tools-menu') && dashboardHtml.includes('data-rail-destination="trade"')],
  ['collapsed Horizon and Trade icons are distinct', dashboardHtml.includes('decision-short-horizon-dock') && dashboardHtml.includes('aria-hidden="true">◷</span><strong>Horizon') && dashboardHtml.includes('aria-hidden="true">⇄</span><strong>Trade')],
  ['modal lifecycle is semantic and restores focus', modal.includes("emit('modal:open'") && modal.includes("emit('modal:close'") && modal.includes('requestAnimationFrame(() => invoker.focus())')],
  ['partial keyed deltas patch and remove row fields', patchedRow.ceLTP === 101.5 && patchedRow.ceOI === 500 && !('temporary' in patchedRow) && !('_removed' in patchedRow)],
  ['auxiliary store changes bypass full market rendering', store.includes("messageType: msg && msg.type") && service.includes("messageType === 'portfolio'") && service.includes("messageType === 'algoStatus'") && service.includes("messageType === 'indexQuotes'") && service.includes('window.patchIndexTicker(AppState.wsState)')],
];

// Behavioral test for ModalManager return stack: Option Chain -> Strike Detail -> Option Chart -> Back -> Back -> Home
{
  const mkNode = (id, extra = {}) => {
    const classes = new Set();
    const attrs = {};
    const node = {
      id,
      hidden: false,
      style: {},
      children: [],
      parentNode: null,
      isConnected: true,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      hasAttribute: (k) => k in attrs,
      appendChild: (child) => { child.parentNode = node; node.children.push(child); },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      contains: () => false,
      ...extra,
    };
    return node;
  };
  const nodes = {
    'option-chain-modal': mkNode('option-chain-modal'),
    'option-chain-modal-body': mkNode('option-chain-modal-body'),
    'option-chain-table': mkNode('option-chain-table'),
    'chain-summary-card': mkNode('chain-summary-card'),
    'single-strike-detail-modal': mkNode('single-strike-detail-modal'),
    'price-chart-modal': mkNode('price-chart-modal'),
    'price-chart-context-grid': mkNode('price-chart-context-grid'),
  };
  const bodyClasses = new Set();
  const modalCtx = vm.createContext({
    document: {
      activeElement: null,
      body: {
        classList: {
          add: (...c) => c.forEach((x) => bodyClasses.add(x)),
          remove: (...c) => c.forEach((x) => bodyClasses.delete(x)),
        },
      },
      getElementById: (id) => nodes[id] || null,
      querySelector: (sel) => (sel === '.oc-modal.open'
        ? Object.values(nodes).find((n) => n.classList.contains('open')) || null
        : null),
      addEventListener() {},
      removeEventListener() {},
    },
    window: { AppState: { wsState: { symbol: 'NIFTY', expiry: '10-Dec-2026', chain: [] } } },
    AppState: { wsState: { symbol: 'NIFTY', expiry: '10-Dec-2026', chain: [] } },
    app: {
      chain: { chainTableOpen: false, patchTopBarAndDecision() {} },
      strikeDetail: { render: () => true, clear() {} },
    },
    priceChart: {
      settings: { range: '5m' },
      setContext() {},
      ensureMounted() {},
      addTick() {},
      hydrateRange() {},
      render() {},
      _getContext: () => ({ instrument: 'OPT' }),
    },
    _data: { symbol: 'NIFTY', expiry: '10-Dec-2026', chain: [] },
    requestAnimationFrame: (fn) => fn(),
    setInterval: () => 0,
    clearInterval: () => {},
  });
  modalCtx.window.eventBus = { emit() {} };
  vm.runInContext(`${modal}\nthis.ModalManager = ModalManager;`, modalCtx);
  const mm = new modalCtx.ModalManager();
  modalCtx._strikeDetailReportEscHandler = () => {};

  mm.openOptionChainModal();
  const openedChain = nodes['option-chain-modal'].classList.contains('open');
  mm.openStrikeDetailReportModal(25800);
  const openedStrike = nodes['single-strike-detail-modal'].classList.contains('open')
    && !nodes['option-chain-modal'].classList.contains('open');
  mm.openOptionChartModal('NIFTY', '10-Dec-2026', 25800, 'CE', 120);
  const openedChart = nodes['price-chart-modal'].classList.contains('open');
  mm.closePriceChartModal();
  const backToStrike = nodes['single-strike-detail-modal'].classList.contains('open')
    && !nodes['price-chart-modal'].classList.contains('open');
  mm.closeStrikeDetailReportModal();
  const backToChain = nodes['option-chain-modal'].classList.contains('open')
    && !nodes['single-strike-detail-modal'].classList.contains('open');
  mm.closeOptionChainModal();
  const backToHome = !nodes['option-chain-modal'].classList.contains('open');

  checks.push([
    'closing nested modals from Option Chain returns step-by-step to Option Chain before Home',
    openedChain && openedStrike && openedChart && backToStrike && backToChain && backToHome,
  ]);
}

{
  const uiControlsSrc = fs.readFileSync(
    new URL('../Dashboard/ui-controls.js', import.meta.url),
    'utf8',
  );
  const zones = {
    'zone-capital-flow': { id: 'zone-capital-flow', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 100 }) },
    'zone-institutional': { id: 'zone-institutional', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 100 }) },
    'zone-advanced-analytics': { id: 'zone-advanced-analytics', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 100 }) },
    'zone-confirmation': { id: 'zone-confirmation', tagName: 'DIV', style: {}, closest: () => null, getBoundingClientRect: () => ({ top: 100 }) },
    'advanced-analytics-card': { id: 'advanced-analytics-card', tagName: 'DETAILS', open: false },
  };
  const workspaces = ['flow', 'institutional', 'advanced', 'validation'].map((k) => ({
    dataset: { dashboardWorkspace: k },
    hidden: true,
  }));
  const segButtons = ['flow', 'institutional', 'advanced', 'validation'].map((k) => {
    const cls = new Set();
    return {
      dataset: { segmentKey: k },
      attrs: {},
      classList: { toggle: (name, on) => (on ? cls.add(name) : cls.delete(name)), contains: (name) => cls.has(name) },
      setAttribute(name, val) { this.attrs[name] = val; },
      removeAttribute(name) { delete this.attrs[name]; },
    };
  });
  const uiCtx = vm.createContext({
    URLSearchParams,
    document: {
      documentElement: {},
      body: { dataset: {} },
      getElementById: (id) => zones[id] || null,
      querySelectorAll: (sel) => {
        if (sel === '[data-dashboard-workspace]') return workspaces;
        if (sel === '.analytics-research-nav [data-segment-key]') return segButtons;
        return [];
      },
    },
    window: { location: { search: '' }, scrollY: 0, scrollTo() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '60' }),
    requestAnimationFrame: () => {},
    setTimeout: () => {},
    updateStickyOffsets: () => {},
  });
  vm.runInContext(`${uiControlsSrc}\nthis.UiControls = UiControls;`, uiCtx);
  const ui = new uiCtx.UiControls();

  ui.secJump('zone-capital-flow');
  const flowOk = ui.analyticsSegment === 'flow' && !workspaces[0].hidden && workspaces[1].hidden;
  ui.secJump('zone-institutional');
  const instOk = ui.analyticsSegment === 'institutional' && !workspaces[1].hidden && workspaces[0].hidden;
  ui.secJump('zone-advanced-analytics');
  const advOk = ui.analyticsSegment === 'advanced' && !workspaces[2].hidden && zones['advanced-analytics-card'].open === true;
  ui.secJump('zone-confirmation');
  const valOk = ui.analyticsSegment === 'validation' && !workspaces[3].hidden && segButtons[3].attrs['aria-current'] === 'step';

  checks.push([
    'analytics segment tabs switch workspaces via secJump without missing target map',
    flowOk && instOk && advOk && valOk,
  ]);
}

{
  const appStateSrc = read('shared/state/app-state.js');
  const normCtx = vm.createContext({ window: {} });
  vm.runInContext(`${appStateSrc}\n${store}\nthis.AppState = AppState; this.MarketStore = MarketStore;`, normCtx);
  const s = new normCtx.MarketStore();
  normCtx.AppState.bindMarketStore(s);

  let emittedSnap = null;
  s.on('change', (snap) => { emittedSnap = snap; });

  const snap1 = s.ingest({
    type: 'full',
    version: 'V1',
    payload: {
      symbol: ' nifty ',
      spot: '25000.5',
      chain: [{ strike: 25000, ceLTP: 120, peLTP: 110, ceOI: 1000, peOI: 1200 }],
      greeks: [{ strike: 25000, netGex: 2.5 }],
    },
  });
  const boundaryNormalized = snap1.symbol === 'NIFTY' && snap1.spot === 25000.5;
  const frozenVersioned = Object.isFrozen(snap1)
    && Object.isFrozen(snap1.chain)
    && Object.isFrozen(snap1.greeks)
    && snap1._snapshotVersion === 1
    && emittedSnap === snap1;

  // Foreign spike delta must be clamped at WS store ingest boundary before emit.
  const snap2 = s.ingest({
    type: 'delta',
    baseVersion: 'V1',
    payload: { spot: 145000 },
  });
  const spikeBlockedAtBoundary = snap2.spot === 25000.5
    && snap2._snapshotVersion === 2
    && normCtx.AppState.wsState === snap2;

  const noDirectTotalGexMutation = !/\b(?:d|_data)\.totalGEX\s*=[^=]/.test(renderer);

  checks.push([
    'MarketStore normalizes and freezes versioned snapshots at WS boundary',
    boundaryNormalized && frozenVersioned,
  ]);
  checks.push([
    'foreign price ticks are sanitized at MarketStore ingest before AppState projection reads them',
    spikeBlockedAtBoundary,
  ]);
  checks.push([
    'renderers project immutable snapshots without mutating d.totalGEX or _data.totalGEX',
    noDirectTotalGexMutation && service.includes('setProjectedData('),
  ]);
}

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} system architecture checks passed.`);
