import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const helpers = read('Dashboard/chain/chain-helpers.js');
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

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} system architecture checks passed.`);
