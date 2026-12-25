import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(
  new URL('../Dashboard/equity-stock-view.js', import.meta.url),
  'utf8',
);
const template = fs.readFileSync(
  new URL('../Dashboard/chain/chain-template.js', import.meta.url),
  'utf8',
);
const homeRenderer = fs.readFileSync(
  new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url),
  'utf8',
);

assert.ok(template.includes("setDashboardInstrumentMode('equity')\">Equity</button>"), 'unified top-level mode button must be labeled Equity');
assert.ok(!template.includes("setDashboardInstrumentMode('stock')\">Equity</button>"), 'separate top-level stock mode button must be removed');
assert.ok(template.includes("setFnoSubFilter('indices')\">F&amp;O Index</button>"), 'Equity must expose F&O Index sub-filter');
assert.ok(template.includes("setFnoSubFilter('stocks')\">F&amp;O Stocks</button>"), 'Equity must expose F&O Stocks sub-filter');
assert.ok(template.includes('placeholder="Search any scrip…"'), 'Equity header must expose inline Search any scrip box');
assert.ok(!template.includes("setFnoSubFilter('others')"), 'Confusing Others pill must be removed');

const viewEl = {
  id: 'equity-stock-view',
  className: 'equity-stock-view',
  hidden: false,
  innerHTML: '',
  attrs: {},
  setAttribute(k, v) { this.attrs[k] = v; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
};
const dashboardEl = {
  style: { display: 'none' },
  appendChild() {},
};

const ctx = {
  escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  window: { dashboardInstrumentMode: 'stock' },
  document: {
    hidden: false,
    getElementById(id) {
      if (id === 'equity-stock-view') return viewEl;
      if (id === 'dashboard') return dashboardEl;
      return null;
    },
    querySelector() { return null; },
    createElement() { return viewEl; },
  },
};

vm.runInNewContext(`${source}\nglobalThis.eqs = window.equityStockView;`, ctx);
ctx.eqs.render({
  symbol: 'RELIANCE',
  companyName: 'Reliance Industries Limited',
  isin: 'INE002A01018',
  macro: 'Energy',
  sector: 'Oil Gas & Consumable Fuels',
  basicIndustry: 'Refineries & Marketing',
  index: 'Nifty 50',
  ltp: 1246.0,
  change: 2.0,
  pctChange: 0.16,
  open: 1247.9,
  high: 1261.0,
  low: 1239.2,
  prevClose: 1244.0,
  vwap: 1251.47,
  yearHigh: 1611.8,
  yearLow: 1152.2,
  priceBand: '1119.60-1368.40',
  volume: 14151721,
  tradedValue: 17710454279.87,
  marketCap: 16861543247612,
  freeFloatCap: 8308525435260.81,
  deliveryQty: 8375506,
  deliveryPct: 59.18,
  pe: 17.6,
  sectorPe: 17.6,
  dailyVol: 1.51,
  annualVol: 28.85,
  faceValue: 10,
  applicableMargin: 12.96,
  lastUpdated: '18-Dec-2026 16:00:00',
});

assert.ok(viewEl.innerHTML.includes('F&amp;O Index'));
assert.ok(viewEl.innerHTML.includes('F&amp;O Stocks'));
assert.ok(viewEl.innerHTML.includes('Search any scrip…'));
assert.ok(viewEl.innerHTML.includes('Equity'));
assert.ok(viewEl.innerHTML.includes('Reliance Industries Limited'));
assert.ok(viewEl.innerHTML.includes('₹1,246.00'));
assert.ok(viewEl.innerHTML.includes('59.18%'));
assert.ok(viewEl.innerHTML.includes('17.60'));
assert.ok(viewEl.innerHTML.includes('openMarketInvestigation?.(\'spot\')') && viewEl.innerHTML.includes('class="eqs-ltp" role="button"'), 'Equity stock price must open Spot Market Depth investigation');
assert.ok(!viewEl.innerHTML.includes('eqs-bidask-btn'), 'Equity stock view must omit redundant Bid / Ask button now that price is clickable');
assert.ok(viewEl.innerHTML.includes('id="eqs-chart-card"'), 'Equity Overview must include Price Chart card');
assert.ok(viewEl.innerHTML.includes('id="eqs-price-chart-canvas"'), 'Equity Overview must include price chart canvas');
assert.ok(viewEl.innerHTML.includes('mc-range-52w') && viewEl.innerHTML.includes('mc-range-day'), 'Equity chart must show 52W and Day Range in top-right corner');
assert.ok(
  viewEl.innerHTML.indexOf('mc-range-52w') < viewEl.innerHTML.indexOf('mc-range-day'),
  'Equity chart Line 1 must be 52W H/L before Line 2 Open/Low/High',
);
assert.ok(
  viewEl.innerHTML.indexOf('class="eqs-tabs-row"') < viewEl.innerHTML.indexOf('id="eqs-overview-hero-slot"'),
  'Equity Overview/Financials/Technical tabs must sit above chart',
);
assert.ok(
  viewEl.innerHTML.indexOf('id="eqs-overview-hero-slot"') < viewEl.innerHTML.indexOf('id="eqs-news-slot"'),
  'Equity chart and metrics must sit above Overview news/breadth content',
);
assert.ok(viewEl.innerHTML.includes('eqs-news-slot'));
assert.ok(viewEl.innerHTML.includes('eqs-tech-slot'));
assert.ok(viewEl.innerHTML.includes('eqs-breadth-slot'));
assert.ok(viewEl.innerHTML.includes('id="eqs-tab-subcontext"'));
assert.ok(viewEl.innerHTML.includes('Chart'));
assert.ok(viewEl.innerHTML.includes('Latest News'));
assert.ok(!ctx.eqs._renderSubContextHtml('overview').includes('Market Breadth'), 'Cash Overview must not own Market Breadth');
assert.ok(!ctx.eqs._renderSubContextHtml('overview').includes('Sectoral Heatmap'), 'Cash Overview must not own Sectoral Heatmap');
assert.ok(homeRenderer.includes("{ key: 'breadth', label: 'Market Breadth', target: 'fno-breadth-slot' }") && homeRenderer.includes("{ key: 'heatmap', label: 'Sectoral Heatmap', target: 'fno-breadth-slot' }"), 'Cash Market context must own Market Breadth and Sectoral Heatmap');
assert.ok(ctx.eqs._renderSubContextHtml('financials').includes('Key Ratios'));
assert.ok(ctx.eqs._renderSubContextHtml('technical').includes('Pivot Points'));
viewEl.dataset = {};
assert.ok(viewEl.innerHTML.includes('id="eqs-chart-card-secondary"'), 'Equity Chart must include secondary compare card for 2-Col Grid');
ctx.eqs.activeTab = 'overview';
ctx.eqs.toggleSubContext('chart');
assert.ok(ctx.eqs._renderSubContextHtml('overview').includes('2-Col Grid'), 'Equity Chart sub-context must expose 2-Col Grid toggle');
ctx.eqs.toggleChartTwoCol();
assert.equal(viewEl.dataset.eqsChartLayout, '2col');
ctx.eqs.toggleChartTwoCol();
assert.equal(viewEl.dataset.eqsChartLayout, '1col');
ctx.eqs.toggleSubContext('chart');
ctx.eqs.toggleSubContext('news');
assert.equal(viewEl.dataset.eqsSubctx, 'news');
ctx.eqs.toggleSubContext('news');
assert.equal(viewEl.dataset.eqsSubctx, '');
ctx.eqs.activeTab = 'financials';
ctx.eqs.toggleSubContext('statements');
assert.equal(viewEl.dataset.eqsSubctx, 'statements');
ctx.eqs.activeTab = 'overview';
assert.equal(ctx.eqs._getActiveSubContext('overview'), '');
assert.equal(ctx.eqs._getActiveSubContext('financials'), 'statements');
const rerenderedHost = {
  dataset: { fnoTab: 'overview', eqsSubctx: 'ma', fnoSubctx: 'ma' },
  querySelector() { return null; },
  querySelectorAll() { return []; },
};
ctx.eqs.activeTab = 'financials';
ctx.eqs._syncRenderedSubContext(rerenderedHost);
assert.equal(rerenderedHost.dataset.fnoTab, 'financials', 'Rerendered panels must use the active tab from EquityStockView');
assert.equal(rerenderedHost.dataset.eqsSubctx, 'statements', 'Rerendered panels must use the active financial sub-context');
assert.equal(rerenderedHost.dataset.fnoSubctx, 'statements', 'Cash and F&O selectors must stay synchronized');
ctx.eqs.subContextByTab.technical = 'pivots';
ctx.eqs.activeTab = 'technical';
ctx.eqs._syncRenderedSubContext(rerenderedHost);
assert.equal(rerenderedHost.dataset.fnoTab, 'technical', 'Technical rerenders must use the active tab from EquityStockView');
assert.equal(rerenderedHost.dataset.eqsSubctx, 'pivots', 'Rerendered panels must use the active technical sub-context');
assert.ok(
  fs.readFileSync(new URL('../Dashboard/equity-financials-view.js', import.meta.url), 'utf8').includes('_syncRenderedPanelContext?.(contextHost)'),
  'Financial panel rerenders must resync through the active Home context owner',
);
assert.ok(
  fs.readFileSync(new URL('../Dashboard/technical-analysis-view.js', import.meta.url), 'utf8').includes('_syncRenderedPanelContext?.(grid)'),
  'Technical panel rerenders must resync through the active Home context owner',
);
const makeSlot = (hidden = true) => ({
  hidden,
  innerHTML: 'panel content',
  querySelector() { return null; },
  querySelectorAll() { return []; },
});
const transitionSlots = {
  overview: makeSlot(),
  metrics: makeSlot(false),
  news: makeSlot(),
  financials: makeSlot(),
  technicalSlot: makeSlot(),
  technical: makeSlot(),
  breadth: makeSlot(),
};
const transitionSubcontext = { innerHTML: '' };
const transitionButtons = ['overview', 'financials', 'technical'].map((key) => ({
  dataset: { eqsTab: key },
  selected: false,
  classList: { toggle(_name, active) { this.button.selected = active; }, button: null },
  setAttribute(name, value) { this[name] = value; },
}));
transitionButtons.forEach((button) => { button.classList.button = button; });
const transitionHost = {
  dataset: {},
  querySelector(selector) {
    if (selector.includes('#fno-tab-subcontext') || selector.includes('#eqs-tab-subcontext')) return transitionSubcontext;
    if (selector === '#eqs-overview-hero-slot') return transitionSlots.overview;
    if (selector === '#fno-equity-metrics-slot') return transitionSlots.metrics;
    if (selector === '#eqs-news-slot') return transitionSlots.news;
    if (selector.includes('#fno-financials-slot') || selector.includes('#eqs-financials-slot')) return transitionSlots.financials;
    if (selector === '#eqs-tech-slot') return transitionSlots.technicalSlot;
    if (selector === '#home-technical-analysis') return transitionSlots.technical;
    if (selector.includes('#fno-breadth-slot') || selector.includes('#eqs-breadth-slot')) return transitionSlots.breadth;
    return null;
  },
  querySelectorAll(selector) {
    return selector.startsWith('.eqs-tabs button') ? transitionButtons : [];
  },
};
const originalGetElementById = ctx.document.getElementById;
ctx.document.getElementById = (id) => id === 'equity-stock-view' ? transitionHost : originalGetElementById(id);
ctx.eqs.setTab('technical');
assert.equal(transitionHost.dataset.fnoTab, 'technical');
assert.equal(transitionSlots.technical.hidden, false, 'Technical tab must show the Technical panel');
assert.equal(transitionSlots.financials.hidden, true, 'Technical tab must hide the Financials panel');
ctx.eqs.toggleSubContext('indicators');
assert.equal(transitionHost.dataset.eqsSubctx, 'indicators', 'Technical sub-context click must update the visible host');
transitionHost.dataset.fnoTab = 'overview';
transitionHost.dataset.eqsSubctx = 'news';
transitionHost.dataset.fnoSubctx = 'news';
ctx.eqs._syncRenderedSubContext(transitionHost);
assert.deepEqual(
  [transitionHost.dataset.fnoTab, transitionHost.dataset.eqsSubctx, transitionHost.dataset.fnoSubctx],
  ['technical', 'indicators', 'indicators'],
  'Delayed Technical rerender must restore the selected Technical sub-context',
);
ctx.eqs.setTab('financials');
assert.equal(transitionSlots.technical.hidden, true, 'Financials tab must hide the Technical panel');
assert.equal(transitionSlots.financials.hidden, false, 'Financials tab must show the Financials panel');
ctx.eqs.toggleSubContext('statements');
transitionHost.dataset.fnoTab = 'technical';
transitionHost.dataset.eqsSubctx = 'pivots';
transitionHost.dataset.fnoSubctx = 'pivots';
ctx.eqs._syncRenderedSubContext(transitionHost);
assert.deepEqual(
  [transitionHost.dataset.fnoTab, transitionHost.dataset.eqsSubctx, transitionHost.dataset.fnoSubctx],
  ['financials', 'statements', 'statements'],
  'Delayed Financials rerender must restore the selected Financials sub-context',
);
ctx.eqs.setTab('overview');
assert.equal(transitionSlots.overview.hidden, false, 'Overview tab must show the Overview panel');
assert.equal(transitionSlots.financials.hidden, true, 'Overview tab must hide the Financials panel');
ctx.document.getElementById = originalGetElementById;
assert.ok(viewEl.innerHTML.includes('id="eqs-symbol-select"'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Indices">'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Stocks">'));

// Sub-filter sync: Equity -> F&O (fallback path without market-context helper)
ctx.window.dashboardInstrumentMode = 'equity';
ctx.eqs.setSubFilter('indices');
assert.equal(ctx.eqs.subFilter, 'indices');
assert.equal(ctx.window.fnoSubFilter, 'indices');
assert.ok(viewEl.innerHTML.includes('data-subfilter="indices" class="active"'));
assert.ok(!viewEl.innerHTML.includes('data-subfilter="stocks" class="active"'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Indices">'));
assert.ok(!viewEl.innerHTML.includes('<optgroup label="Stocks">'));
assert.ok(viewEl.innerHTML.includes('<option value="RELIANCE" selected hidden>RELIANCE</option>'));

ctx.eqs.setSubFilter('stocks');
assert.equal(ctx.eqs.subFilter, 'stocks');
assert.equal(ctx.window.fnoSubFilter, 'stocks');
assert.ok(viewEl.innerHTML.includes('data-subfilter="stocks" class="active"'));
assert.ok(!viewEl.innerHTML.includes('data-subfilter="indices" class="active"'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Stocks">'));
assert.ok(!viewEl.innerHTML.includes('<optgroup label="Indices">'));
assert.ok(viewEl.innerHTML.includes('value="" placeholder="Search stock…"'));
ctx.window.dashboardInstrumentMode = 'stock';

// derivativeIndices (e.g. NIFTY MIDCAP SELECT with indexSymbol NIFTY MID SELECT) appears in Indices dropdown & resolves snapshot
ctx.window.marketBreadth = {
  latestPayload: {
    benchmarks: [{ index: 'NIFTY 50', indexSymbol: 'NIFTY 50', last: 25000, percentChange: 0.2, open: 24950, high: 25100, low: 24880, yearHigh: 26277.35, yearLow: 21743.65 }],
    derivativeIndices: [{ index: 'NIFTY MIDCAP SELECT', indexSymbol: 'NIFTY MID SELECT', last: 12450.25, percentChange: 0.41, open: 12400, high: 12500, low: 12350, yearHigh: 13200, yearLow: 10900 }],
    sectors: [],
  },
};
ctx.eqs.setSubFilter('indices');
assert.ok(viewEl.innerHTML.includes('<option value="NIFTY MIDCAP SELECT">NIFTY MIDCAP SELECT</option>'));
assert.equal(ctx.eqs._getIndexSnapshot('NIFTY MIDCAP SELECT')?.last, 12450.25);
assert.equal(ctx.eqs._getIndexSnapshot('NIFTY MID SELECT')?.index, 'NIFTY MIDCAP SELECT');
ctx.eqs.symbol = 'NIFTY 50';
ctx.eqs.render(null);
assert.ok(!viewEl.innerHTML.includes('eqs-bidask-btn'), 'Equity index view must omit Bid / Ask button');
assert.ok(viewEl.innerHTML.includes('id="eqs-chart-card"'), 'Equity index view must include Price Chart card');
assert.ok(viewEl.innerHTML.includes('mc-range-52w') && viewEl.innerHTML.includes('mc-range-day'), 'Equity index chart must show 52W and Day Range when breadth includes OHLC');
assert.ok(viewEl.innerHTML.includes('26,277.35'));
assert.ok(!viewEl.innerHTML.includes('₹26,277.35'), 'Equity index chart must not show rupee prefix');
assert.equal(ctx.eqs._getChartSymbol('NIFTY 50'), 'NIFTY');
ctx.eqs.symbol = 'RELIANCE';

// Verify modal-manager routes stock-mode chart modal to EquityStockView symbol and omits Futures Bid/Ask
const modalSrc = fs.readFileSync(
  new URL('../Dashboard/modal-manager.js', import.meta.url),
  'utf8',
);
assert.ok(modalSrc.includes("const isStock=window.dashboardInstrumentMode==='stock';"), 'openPriceChartModal must handle stock mode');
assert.ok(modalSrc.includes('window.equityStockView._getChartSymbol'), 'openPriceChartModal must resolve Equity chart symbol');
assert.ok(modalSrc.includes('isCashEquity:true'), 'Equity chart modal must render cash equity context without Futures Bid/Ask');
assert.ok(modalSrc.includes('const hasFut = !isCashEquity'), 'updateEquityTickerChartContext must suppress Futures Bid/Ask in cash equity mode');
assert.ok(modalSrc.includes('const spotSymbol = isStock'), 'Spot market depth modal must resolve Equity stock symbol in stock mode');

// Sub-filter sync: market-context.js <-> EquityStockView & mode switching
const marketContext = fs.readFileSync(
  new URL('../Dashboard/chain/market-context.js', import.meta.url),
  'utf8',
);
const storage = new Map();
const localStorageStub = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => { storage.set(k, String(v)); },
  removeItem: (k) => { storage.delete(k); },
};
const openedEquitySymbols = [];
const switchedFnoSymbols = [];
const mcWindow = {
  dashboardInstrumentMode: 'equity',
  fnoSubFilter: 'all',
  AppState: { wsState: { symbol: 'NIFTY', fnoSymbols: { indices: ['NIFTY', 'BANKNIFTY'], stocks: ['RELIANCE', 'TCS'] } } },
  addEventListener() {},
  equityStockView: {
    symbol: 'RELIANCE',
    subFilter: 'all',
    open(sym) {
      openedEquitySymbols.push(sym);
      if (sym) this.symbol = sym;
    },
    close() {},
  },
  marketBreadth: { syncVisibility() {} },
};
const mcCtx = {
  window: mcWindow,
  localStorage: localStorageStub,
  CURRENCY_SYMBOLS: ['USDINR'],
  COMMODITY_SYMBOLS: ['CRUDEOIL'],
  DASHBOARD_MODE_STORAGE_KEY: 'dashboard.mode',
  COMMODITY_SYMBOL_STORAGE_KEY: 'dashboard.commoditySymbol',
  COMMON_SYMBOLS: ['NIFTY'],
  _wsUrl: 'ws://localhost:8765/ws?symbol=NIFTY',
  URLSearchParams,
  AppState: mcWindow.AppState,
  app: {
    data: {
      switchSymbol(sym) {
        switchedFnoSymbols.push(sym);
        return true;
      },
    },
    chain: {
      _lastTopBarSymbol: 'NIFTY',
      renderDashboard() {},
      renderSymbolOptions(active, fnoSymbols) {
        const sf = mcWindow.fnoSubFilter;
        if (sf === 'indices') return `<optgroup label="Indices">${fnoSymbols.indices.join(',')}</optgroup>`;
        if (sf === 'stocks') return `<optgroup label="Stocks">${fnoSymbols.stocks.join(',')}</optgroup>`;
        return `<optgroup label="Indices">${fnoSymbols.indices.join(',')}</optgroup><optgroup label="Stocks">${fnoSymbols.stocks.join(',')}</optgroup>`;
      },
    },
  },
  document: {
    body: { classList: { toggle() {} }, append() {} },
    addEventListener() {},
    getElementById() { return null; },
    querySelectorAll() { return []; },
  },
  setInterval: () => 0,
  clearInterval: () => {},
  setTimeout: () => 0,
  clearTimeout: () => {},
  requestAnimationFrame(fn) { return fn; },
};
vm.runInNewContext(marketContext, mcCtx);

// F&O Indices -> Equity keeps Indices only and maps NIFTY -> NIFTY 50
mcWindow.setFnoSubFilter('indices');
assert.equal(mcWindow.fnoSubFilter, 'indices');
assert.equal(mcWindow.equityStockView.subFilter, 'indices');
assert.equal(storage.get('dashboard.fnoSubFilter'), 'indices');
assert.equal(storage.get('dashboard.equitySubFilter'), 'indices');

mcWindow.setDashboardInstrumentMode('stock');
assert.equal(mcWindow.equityStockView.subFilter, 'indices');
assert.equal(openedEquitySymbols.at(-1), 'NIFTY 50');

// Simulate Equity switching to Stocks (TCS) -> F&O keeps Stocks only and switches F&O to TCS
mcWindow.equityStockView.subFilter = 'stocks';
mcWindow.equityStockView.symbol = 'TCS';
mcWindow.setDashboardInstrumentMode('equity');
assert.equal(mcWindow.fnoSubFilter, 'stocks');
assert.equal(storage.get('dashboard.fnoSubFilter'), 'stocks');
assert.equal(storage.get('dashboard.equitySubFilter'), 'stocks');
assert.equal(switchedFnoSymbols.at(-1), 'TCS');

// Simulate F&O (BANKNIFTY) -> Equity retains BANKNIFTY mapped to NIFTY BANK
mcWindow.AppState.wsState.symbol = 'BANKNIFTY';
mcWindow.fnoSubFilter = 'indices';
mcWindow.equityStockView.subFilter = 'stocks';
mcWindow.setDashboardInstrumentMode('stock');
assert.equal(mcWindow.equityStockView.subFilter, 'indices');
assert.equal(storage.get('dashboard.equitySubFilter'), 'indices');
assert.equal(openedEquitySymbols.at(-1), 'NIFTY BANK');

// Non-F&O Equity index (NIFTY PHARMA) does not trigger invalid F&O switch
const switchCountBefore = switchedFnoSymbols.length;
mcWindow.equityStockView.symbol = 'NIFTY PHARMA';
mcWindow.setDashboardInstrumentMode('equity');
assert.equal(switchedFnoSymbols.length, switchCountBefore);

// Equity F&O index alias (NIFTY BANK) maps back to BANKNIFTY
mcWindow.setDashboardInstrumentMode('stock');
mcWindow.equityStockView.symbol = 'NIFTY BANK';
mcWindow.AppState.wsState.symbol = 'NIFTY';
mcWindow.setDashboardInstrumentMode('equity');
assert.equal(switchedFnoSymbols.at(-1), 'BANKNIFTY');

// Verify renderSymbolOptions respects fnoSubFilter in chain-template.js
const tmplCtx = {
  window: { fnoSubFilter: 'indices' },
  ChainView: function ChainView() {},
  COMMON_SYMBOLS: ['NIFTY', 'RELIANCE'],
  CURRENCY_SYMBOLS: ['USDINR'],
  COMMODITY_SYMBOLS: ['CRUDEOIL'],
};
vm.runInNewContext(template.slice(0, template.indexOf('const DATA_SOURCE_FALLBACK')), tmplCtx);
const chainView = new tmplCtx.ChainView();
const universe = { indices: ['NIFTY', 'BANKNIFTY'], stocks: ['RELIANCE', 'TCS'] };
const idxOpts = chainView.renderSymbolOptions('RELIANCE', universe, 'equity');
assert.ok(idxOpts.includes('<optgroup label="Indices">'));
assert.ok(!idxOpts.includes('<optgroup label="Stocks">'));
tmplCtx.window.fnoSubFilter = 'stocks';
const stkOpts = chainView.renderSymbolOptions('NIFTY', universe, 'equity');
assert.ok(stkOpts.includes('<optgroup label="Stocks">'));
assert.ok(!stkOpts.includes('<optgroup label="Indices">'));

// Verify F&O Technical Analysis renders sub-context pills under timeframe selector and Equity hides them
const taSource = fs.readFileSync(
  new URL('../Dashboard/technical-analysis-view.js', import.meta.url),
  'utf8',
);
const taStorage = new Map();
const taCtx = {
  escapeHtml: ctx.escapeHtml,
  window: {},
  localStorage: {
    getItem: (k) => (taStorage.has(k) ? taStorage.get(k) : null),
    setItem: (k, v) => { taStorage.set(k, String(v)); },
  },
};
vm.runInNewContext(taSource, taCtx);
const makeTaContainer = (insideEquity) => {
  const listeners = new Map();
  const shellEl = { dataset: {} };
  const detailsEl = { tagName: 'DETAILS', open: false };
  const pillEls = ['summary', 'indicators', 'ma', 'pivots', 'matrix'].map((key) => ({
    dataset: { taSubctxKey: key },
    classes: new Set(),
    attrs: {},
    classList: {
      toggle(cls, on) { if (on) this._set.add(cls); else this._set.delete(cls); },
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(evt, fn) { listeners.set(`${key}:${evt}`, fn); },
  }));
  pillEls.forEach((p) => { p.classList._set = p.classes; });
  return {
    innerHTML: '',
    listeners,
    shellEl,
    detailsEl,
    pillEls,
    closest(sel) { return insideEquity && sel.includes('#equity-stock-view') ? {} : null; },
    querySelector(sel) {
      if (sel === '.ta-shell') return shellEl;
      if (sel === '.ta-matrix-details') return detailsEl;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.ta-subctx-pill[data-ta-subctx-key]' || sel === '[data-ta-subctx-key]') return pillEls;
      return [];
    },
  };
};
const sampleTaData = {
  timeframes: [{ timeframe: '1d', close: 24500, trend: 'Bullish', summary: { overall: { label: 'Buy', score: 0.5, buy: 1, neutral: 0, sell: 0 }, indicators: { label: 'Buy', score: 0.5, buy: 1, neutral: 0, sell: 0 }, movingAverages: { label: 'Buy', score: 0.5, buy: 1, neutral: 0, sell: 0 } } }],
};
const fnoTaHost = makeTaContainer(false);
taCtx.window.renderFullTechnicalAnalysis(fnoTaHost, sampleTaData);
assert.ok(fnoTaHost.innerHTML.includes('class="ta-subctx-strip"'), 'F&O TA must show sub-context pills');
assert.ok(fnoTaHost.innerHTML.indexOf('class="ta-tf-strip"') < fnoTaHost.innerHTML.indexOf('class="ta-subctx-strip"'), 'sub-context strip must appear under timeframe selector');
assert.ok(fnoTaHost.innerHTML.includes('Pivot Points'));
assert.ok(fnoTaHost.innerHTML.includes('All Timeframes'));
fnoTaHost.listeners.get('pivots:click')();
assert.equal(fnoTaHost.shellEl.dataset.taSubctx, 'pivots');
assert.equal(JSON.parse(taStorage.get('technicalAnalysisView.v2') || '{}').subContext, undefined);
fnoTaHost.listeners.get('pivots:click')();
assert.equal(fnoTaHost.shellEl.dataset.taSubctx, '');
fnoTaHost.listeners.get('matrix:click')();
assert.equal(fnoTaHost.shellEl.dataset.taSubctx, 'matrix');
assert.equal(fnoTaHost.detailsEl.open, true);

const eqTaHost = makeTaContainer(true);
taCtx.window.renderFullTechnicalAnalysis(eqTaHost, sampleTaData);
assert.ok(!eqTaHost.innerHTML.includes('class="ta-subctx-strip"'), 'Equity TA must not duplicate sub-context strip');
assert.equal(eqTaHost.shellEl.dataset.taSubctx, undefined);

const fnoHomeTaHost = makeTaContainer(false);
fnoHomeTaHost.closest = (sel) => (sel.includes('data-fno-home-tabs="true"') ? {} : null);
taCtx.window.renderFullTechnicalAnalysis(fnoHomeTaHost, sampleTaData);
assert.ok(!fnoHomeTaHost.innerHTML.includes('class="ta-subctx-strip"'), 'F&O Home TA must not duplicate sub-context strip when tab row owns it');
assert.equal(fnoHomeTaHost.shellEl.dataset.taSubctx, undefined);

// Verify F&O Home tab bar (Overview / Financials / Technical) & per-tab sub-context in chain-dashboard-renderer.js
const rendererSource = fs.readFileSync(
  new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url),
  'utf8',
);
const fnoStorage = new Map();
const fnoSubctxEl = { innerHTML: '' };
const fnoFinSlot = { hidden: true, innerHTML: '' };
const fnoBreadthSlot = { hidden: true, dataset: {} };
const fnoChartRangesEl = { innerHTML: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
const fnoGrid = {
  dataset: {},
  querySelector(sel) {
    if (sel === '#fno-tab-subcontext') return fnoSubctxEl;
    if (sel === '#fno-financials-slot') return fnoFinSlot;
    return null;
  },
  querySelectorAll() { return []; },
};
let loadedFinArgs = null;
let syncedTaArgs = null;
const fnoCtx = {
  ChainView: function ChainView() {},
  escapeHtml: ctx.escapeHtml,
  localStorage: {
    getItem: (k) => (fnoStorage.has(k) ? fnoStorage.get(k) : null),
    setItem: (k, v) => { fnoStorage.set(k, String(v)); },
  },
  window: {
    dashboardInstrumentMode: 'equity',
    AppState: { wsState: { symbol: 'NIFTY' } },
    marketBreadth: ctx.window.marketBreadth,
    equityFinancialsView: {
      cache: new Map(),
      lastSymbol: null,
      load(sym, force, slot) { loadedFinArgs = { sym, force, slot }; },
      render() {},
    },
    syncHomeTechnicalAnalysis(arg) { syncedTaArgs = arg; },
  },
  document: {
    getElementById(id) {
      if (id === 'fno-financials-slot') return fnoFinSlot;
      if (id === 'fno-breadth-slot') return fnoBreadthSlot;
      return null;
    },
    querySelector(sel) {
      if (sel === '#dashboard > .market-header-grid') return fnoGrid;
      if (sel === '#verdict-mini-chart .verdict-mini-chart-ranges') return fnoChartRangesEl;
      return null;
    },
  },
  isBearBias: () => false,
};
vm.runInNewContext(rendererSource.slice(0, rendererSource.indexOf('ChainView.prototype.patchDecisionSupplementalDocks')), fnoCtx);
const fnoHome = fnoCtx.window.fnoHomeView;
assert.equal(fnoHome.activeTab, 'overview', 'F&O Home must default to Overview tab');
const overviewTabsHtml = fnoHome.renderTabsRowHtml('NIFTY');
assert.ok(overviewTabsHtml.includes('Overview'));
assert.ok(overviewTabsHtml.includes('Financials'));
assert.ok(overviewTabsHtml.includes('Technical'));
assert.ok(overviewTabsHtml.includes('Chart &amp; Horizon'));
assert.ok(overviewTabsHtml.includes('Levels'));
assert.ok(overviewTabsHtml.includes('Confirmation'));
assert.ok(!overviewTabsHtml.includes('data-fno-subctx-key="horizon"'), 'Redundant Short Horizon pill must be removed');
assert.ok(overviewTabsHtml.includes('Latest News'));

fnoHome.toggleSubContext('levels');
assert.equal(fnoGrid.dataset.fnoTab, 'overview');
assert.equal(fnoGrid.dataset.fnoSubctx, 'levels');
fnoHome.toggleSubContext('levels');
assert.equal(fnoGrid.dataset.fnoSubctx, '');

fnoHome.setTab('financials');
assert.equal(fnoGrid.dataset.fnoTab, 'financials');
assert.equal(fnoFinSlot.hidden, false);
assert.ok(fnoSubctxEl.innerHTML.includes('Individual stocks only'));
assert.ok(fnoFinSlot.innerHTML.includes('individual stocks'));

fnoHome.sync({ symbol: 'RELIANCE' });
assert.ok(fnoSubctxEl.innerHTML.includes('Key Ratios'));
assert.ok(fnoSubctxEl.innerHTML.includes('Statements'));
assert.equal(loadedFinArgs?.sym, 'RELIANCE');
assert.equal(loadedFinArgs?.slot, fnoFinSlot);

fnoHome.toggleSubContext('dividends');
assert.equal(fnoGrid.dataset.fnoSubctx, 'dividends');

fnoHome.setTab('technical');
assert.equal(fnoGrid.dataset.fnoTab, 'technical');
assert.equal(fnoFinSlot.hidden, true);
assert.ok(fnoSubctxEl.innerHTML.includes('Summary'));
assert.ok(fnoSubctxEl.innerHTML.includes('Pivot Points'));
assert.ok(fnoSubctxEl.innerHTML.includes('All Timeframes'));
assert.equal(syncedTaArgs?.symbol, 'RELIANCE');
assert.equal(fnoHome._getActiveSubContext('financials', 'RELIANCE'), 'dividends');

fnoHome.setTab('overview');
fnoHome.toggleSubContext('chart');
assert.equal(fnoGrid.dataset.fnoSubctx, 'chart');
assert.ok(!fnoSubctxEl.innerHTML.includes('2-Col Grid'), 'F&O Chart & Horizon must not render extra 2-Col Grid pill');
fnoHome.toggleSubContext('chart');
fnoHome.setTab('financials');
fnoHome.toggleSubContext('statements');
fnoGrid.dataset.fnoTab = 'overview';
fnoGrid.dataset.fnoSubctx = 'chart';
fnoHome._syncRenderedPanelContext(fnoGrid);
assert.equal(fnoGrid.dataset.fnoTab, 'financials', 'Financials rerender must preserve the F&O Home tab owner');
assert.equal(fnoGrid.dataset.fnoSubctx, 'statements', 'Financials rerender must restore the active F&O Home sub-context');
assert.ok(fnoSubctxEl.innerHTML.includes('Statements'), 'Financials rerender must keep Financials context pills visible');
fnoGrid.dataset.fnoCashOnly = 'true';
fnoCtx.document.body = { dataset: { dashboardDestination: 'market' } };
fnoCtx.app = { ui: { marketSegment: 'heatmap', analyticsSegment: 'overview' } };
let equityOwnerSyncCalls = 0;
fnoCtx.window.equityStockView = {
  _syncRenderedSubContext() { equityOwnerSyncCalls += 1; },
};
fnoHome._syncRenderedPanelContext(fnoGrid);
assert.equal(equityOwnerSyncCalls, 0, 'Market workspace must keep F&O Home as the context owner for cash-only grids');
assert.equal(fnoGrid.dataset.fnoSubctx, 'heatmap', 'Market workspace must preserve the selected Heatmap context');
assert.equal(fnoBreadthSlot.hidden, false, 'Market workspace must show Breadth and Heatmap content in cash-only grids');
assert.equal(fnoBreadthSlot.dataset.breadthFilter, 'heatmap', 'Market Heatmap selection must filter the shared Breadth panel');
assert.ok(fnoSubctxEl.innerHTML.includes('Market Breadth') && fnoSubctxEl.innerHTML.includes('Sectoral Heatmap'), 'Market context must expose both Breadth and Heatmap pills');
assert.ok(!rendererSource.includes('id="fno-ranges-slot"'), 'F&O must integrate ranges inside chart instead of a separate #fno-ranges-slot bar');
fnoHome.patchRanges({ symbol: 'NIFTY', spot: 25000, dayOpen: 24960, dayHigh: 25120, dayLow: 24890 });
assert.ok(fnoChartRangesEl.innerHTML.includes('52W'), 'Line 1 must show 52W High/Low');
assert.ok(fnoChartRangesEl.innerHTML.includes('26,277.35'), 'Chart 52W Range must resolve NIFTY -> NIFTY 50 yearHigh');
assert.ok(fnoChartRangesEl.innerHTML.includes('25,120.00'), 'Chart Day Range must use live WS dayHigh');
assert.ok(fnoChartRangesEl.innerHTML.indexOf('mc-range-52w') < fnoChartRangesEl.innerHTML.indexOf('mc-range-day'), '52W High/Low line must come before Open/Low/High line');
assert.ok(fnoChartRangesEl.innerHTML.indexOf('24,960.00') < fnoChartRangesEl.innerHTML.indexOf('24,890.00') && fnoChartRangesEl.innerHTML.indexOf('24,890.00') < fnoChartRangesEl.innerHTML.indexOf('25,120.00'), 'Line 2 must be ordered Open · Low · High');
assert.ok(!fnoChartRangesEl.innerHTML.includes('₹25,120.00'), 'Index ranges must not show rupee prefix');
const fallbackDayHtml = fnoHome.renderChartRangesHtml({ symbol: 'RELIANCE', spot: 1250 }, { open: 1245, high: 1260, low: 1240 });
assert.ok(fallbackDayHtml.includes('₹1,260.00'), 'Chart Day Range must fall back to chartMeta.dayRange with rupee prefix for stocks');
fnoHome._rangeCache.set('RELIANCE', {
  macro: 'Energy',
  sector: 'Oil Gas & Consumable Fuels',
  basicIndustry: 'Refineries & Marketing',
  index: 'NIFTY 50',
  isin: 'INE002A01018',
});
const stockTagsHtml = fnoHome.renderSymbolTagsHtml('RELIANCE');
assert.ok(stockTagsHtml.includes('Energy') && stockTagsHtml.includes('Oil Gas &amp; Consumable Fuels'), 'F&O stock must render Equity-style sector tags');
assert.ok(!stockTagsHtml.includes('INE002A01018'), 'ISIN must not be duplicated in tag pills once shown below symbol name');
assert.equal(fnoHome.renderSymbolIsinText('RELIANCE'), 'INE002A01018', 'Stock ISIN must resolve for display directly below symbol name');
assert.equal(fnoHome.renderSymbolIsinText('NIFTY'), '', 'Index must not render an ISIN');
assert.ok(rendererSource.includes('id="fno-symbol-isin"'), 'Unified cash dashboard must render #fno-symbol-isin below symbol name');
assert.ok(template.includes('id="fno-symbol-isin"'), 'F&O topbar must render #fno-symbol-isin below symbol name');
fnoHome._rangeCache.set('TCS', {
  macro: 'Information Technology',
  sector: 'Information Technology',
  basicIndustry: 'Computers - Software & Consulting',
  index: 'NIFTY 50',
  isin: 'INE467B01029',
});
const tcsTagsHtml = fnoHome.renderSymbolTagsHtml('TCS');
assert.equal((tcsTagsHtml.match(/Information Technology/g) || []).length, 1, 'Duplicate macro/sector tags must be deduplicated');
assert.ok(fnoHome.renderSymbolTagsHtml('NIFTY').includes('NSE Index'), 'F&O index must render NSE Index tag');

// Verify cold-boot Equity render preserves .commodity-news when .market-header-grid does not exist yet
{
  const newsNode = {
    parentNode: null,
    hidden: false,
    removed: false,
    remove() {
      this.removed = true;
      this.parentNode = null;
    },
  };
  let newsInDom = true;
  const newsSlotEl = {
    hidden: false,
    appendChild(node) {
      node.parentNode = this;
      node.removed = false;
      newsInDom = true;
    },
  };
  const coldViewEl = {
    id: 'equity-stock-view',
    className: 'equity-stock-view',
    hidden: false,
    innerHTML: '',
    dataset: {},
    setAttribute() {},
    querySelector(sel) {
      if (sel === '#eqs-news-slot') return newsSlotEl;
      return null;
    },
  };
  const fallbackSlotEl = {
    children: [],
    contains(n) { return this.children.includes(n); },
    appendChild(node) {
      this.children.push(node);
      node.parentNode = this;
      node.removed = false;
      newsInDom = true;
    },
  };
  const coldCtx = {
    escapeHtml: ctx.escapeHtml,
    window: { dashboardInstrumentMode: 'stock' },
    document: {
      hidden: false,
      getElementById(id) {
        if (id === 'dashboard') return dashboardEl;
        if (id === 'equity-stock-view') return coldViewEl;
        if (id === 'commodity-dashboard-slot') return fallbackSlotEl;
        return null;
      },
      querySelector(sel) {
        if (sel === '.commodity-news') return newsInDom ? newsNode : null;
        return null;
      },
      createElement() { return coldViewEl; },
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.eqs = window.equityStockView;`, coldCtx);
  coldCtx.eqs.render({ symbol: 'RELIANCE', ltp: 1246 });
  assert.equal(newsNode.parentNode, newsSlotEl, 'First cold-boot Equity render must dock news card into #eqs-news-slot');
  // Simulate container.innerHTML wipe during second render when headerGrid is absent
  const origReturn = coldCtx.eqs._returnSharedPanels.bind(coldCtx.eqs);
  coldCtx.eqs._returnSharedPanels = (clearKey = true) => {
    origReturn(clearKey);
    if (newsNode.parentNode === newsSlotEl) newsInDom = false;
  };
  coldCtx.eqs.render({ symbol: 'RELIANCE', ltp: 1248 });
  assert.equal(newsInDom, true, 'News card must survive repeated cold-boot Equity renders without .market-header-grid');
  assert.equal(newsNode.parentNode, newsSlotEl, 'News card must re-dock into #eqs-news-slot after re-render');
  coldCtx.eqs.close();
  assert.equal(newsNode.parentNode, fallbackSlotEl, 'Closing Equity without .market-header-grid must restore news card to #commodity-dashboard-slot');
}

// CSS cascade contract: base .eqs-chart-card must precede .eqs-chart-card--secondary so the Compare chart stays hidden unless 2-Col Grid is active.
const equityFinCss = fs.readFileSync(
  new URL('../styles/equity-financials.css', import.meta.url),
  'utf8',
);
const baseCardIdx = equityFinCss.indexOf('.eqs-chart-card {');
const secCardIdx = equityFinCss.indexOf('.eqs-chart-card--secondary {');
assert.ok(baseCardIdx >= 0 && secCardIdx > baseCardIdx, '.eqs-chart-card must be declared before .eqs-chart-card--secondary');

// Context tab order contract: Overview | Market | Technical | Analytics | Financials in both Equity and F&O.
const eqTabOrder = ['overview', 'market', 'technical', 'analytics', 'financials'].map((t) => viewEl.innerHTML.indexOf(`data-eqs-tab="${t}"`));
assert.ok(eqTabOrder.every((idx, i) => idx >= 0 && (i === 0 || idx > eqTabOrder[i - 1])), 'Equity tabs must follow Overview | Market | Technical | Analytics | Financials');
const fnoRendererSrc = fs.readFileSync(
  new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url),
  'utf8',
);
const fnoTabsRowSrc = fnoRendererSrc.slice(fnoRendererSrc.indexOf('renderTabsRowHtml('));
const fnoTabOrder = ['overview', 'market', 'technical', 'analytics', 'financials'].map((t) => fnoTabsRowSrc.indexOf(`data-fno-tab="${t}"`));
assert.ok(fnoTabOrder.every((idx, i) => idx >= 0 && (i === 0 || idx > fnoTabOrder[i - 1])), 'F&O tabs must follow Overview | Market | Technical | Analytics | Financials');
assert.ok(fnoRendererSrc.includes('data-fno-cash-only="true"'), 'Unified cash mode must render inside #dashboard > .market-header-grid');

// Commodity mode context bar contract: Overview | Market | Technical | Analytics (no Financials), MCX Market targets, Technical sync.
fnoCtx.window.dashboardInstrumentMode = 'commodity';
fnoCtx.window.commodityActiveSymbol = 'CRUDEOIL';
fnoCtx.document.body = { dataset: { dashboardDestination: 'home' } };
syncedTaArgs = null;
fnoHome.setTab('financials');
assert.equal(fnoGrid.dataset.fnoTab, 'overview', 'Commodity mode must coerce Financials tab to Overview');
const commodityTabsHtml = fnoHome.renderTabsRowHtml('CRUDEOIL');
assert.ok(commodityTabsHtml.includes('data-fno-tab="overview"'));
assert.ok(commodityTabsHtml.includes('data-fno-tab="market"'));
assert.ok(commodityTabsHtml.includes('data-fno-tab="technical"'));
assert.ok(commodityTabsHtml.includes('data-fno-tab="analytics"'));
assert.ok(!commodityTabsHtml.includes('data-fno-tab="financials"'), 'Commodity mode must omit Financials tab');
assert.ok(commodityTabsHtml.includes('Chart &amp; Horizon'));
assert.ok(commodityTabsHtml.includes('Levels'));
assert.ok(commodityTabsHtml.includes('Confirmation'));
assert.ok(commodityTabsHtml.includes('Latest News'));
const commodityMarketItems = fnoHome._getSubContextItems('market', 'CRUDEOIL');
assert.equal(commodityMarketItems.find((i) => i.key === 'pulse')?.target, 'commodity-market-pulse-section');
assert.equal(commodityMarketItems.find((i) => i.key === 'snapshot')?.target, 'commodity-option-chain');
fnoHome.setTab('technical');
assert.equal(fnoGrid.dataset.fnoTab, 'technical');
assert.equal(syncedTaArgs?.symbol, 'CRUDEOIL', 'Commodity Technical tab must sync Technical Analysis for active commodity');
assert.ok(fnoSubctxEl.innerHTML.includes('Pivot Points'));
assert.ok(fnoSubctxEl.innerHTML.includes('All Timeframes'));
fnoCtx.document.body.dataset.dashboardDestination = 'analytics';
fnoHome._applyState(fnoGrid, 'CRUDEOIL');
assert.ok(fnoSubctxEl.innerHTML.includes('Participation'));
assert.ok(fnoSubctxEl.innerHTML.includes('Strategy &amp; Simulator'));
assert.ok(fnoSubctxEl.innerHTML.includes('Risk validation'));
const analyticsItems = fnoHome._getSubContextItems('analytics', 'CRUDEOIL');
assert.equal(analyticsItems.find((i) => i.key === 'simulator')?.target, 'strategy-simulator-card');
const simOrder = ['flow', 'institutional', 'advanced', 'simulator', 'validation'].map((k) => analyticsItems.findIndex((i) => i.key === k));
assert.ok(simOrder.every((idx, i) => idx >= 0 && (i === 0 || idx > simOrder[i - 1])), 'Analytics pills must follow Participation | Institutional | Signal analysis | Strategy & Simulator | Risk validation');
fnoCtx.document.body.dataset.dashboardDestination = 'market';
fnoHome._applyState(fnoGrid, 'CRUDEOIL');
assert.ok(fnoSubctxEl.innerHTML.includes('Market Pulse'));
assert.ok(fnoSubctxEl.innerHTML.includes('Option Snapshot'));
assert.ok(!equityFinCss.includes('body.commodity-mode .fno-home-tabs-row,'),
  'Commodity mode must display .fno-home-tabs-row');
assert.ok(equityFinCss.includes('body[data-dashboard-destination]:not([data-dashboard-destination="home"]) #fno-equity-metrics-slot'),
  'Equity metrics grid must stay hidden outside Home (e.g. Trade, Chain, Market, Analytics)');
assert.ok(
  equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid > .commodity-news')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid > #home-technical-analysis')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid #eqs-overview-hero-slot')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid #eqs-news-slot')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid #fno-breadth-slot')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid #fno-symbol-tags')
  && equityFinCss.includes('body[data-dashboard-destination="trade"] .market-header-grid #fno-symbol-intro'),
  'Trade context must hide non-trade analysis, news, breadth, tags, and intro panels');

// Brief instrument introduction contracts: indices, commodities, currencies, and stocks (fallback + profile + expand toggle + escaping).
assert.ok(fnoHome.renderSymbolIntroHtml('NIFTY', 'equity').includes('50 large-cap Indian companies'), 'Index must render a brief introduction');
assert.ok(fnoHome.renderSymbolIntroHtml('CRUDEOIL', 'commodity').includes('100 barrels'), 'MCX commodity must render a brief introduction');
assert.ok(fnoHome.renderSymbolIntroHtml('UNKNOWNCOMM', 'commodity').includes('MCX-listed commodity futures contract'), 'Unknown commodity must fall back to a generic MCX introduction');
assert.ok(fnoHome.renderSymbolIntroHtml('USDINR', 'currency').includes('USD 1,000'), 'CDS currency pair must render a brief introduction');
assert.ok(fnoHome.renderSymbolIntroHtml('CHFINR', 'currency').includes('Swiss Franc'), 'Secondary currency pair must render a brief introduction');
assert.ok(fnoHome.renderSymbolIntroHtml('CADJPY', 'currency').includes('NSE CDS'), 'Unknown currency must fall back to a generic CDS introduction');
const relFallbackIntro = fnoHome.renderSymbolIntroHtml('RELIANCE', 'equity', {
  companyName: 'Reliance Industries Limited',
  source: 'NSE',
  sector: 'Oil Gas & Consumable Fuels',
  basicIndustry: 'Refineries & Marketing',
  index: 'NIFTY 50',
  marketCap: 16861543247612,
});
assert.ok(relFallbackIntro.includes('Reliance Industries Limited') && relFallbackIntro.includes('large-cap NSE-listed company') && relFallbackIntro.includes('Refineries &amp; Marketing'), 'Stock without profile summary must synthesize a crisp fallback introduction');
const longDesc = 'Reliance <Industries> Limited operates integrated energy, refining, petrochemicals, digital services, and organized retail businesses across India and global markets, serving millions of consumers and enterprise customers every single day.';
fnoHome._profileCache.set('RELIANCE', { description: longDesc });
const relProfileHtml = fnoHome.renderSymbolIntroHtml('RELIANCE', 'equity');
assert.ok(relProfileHtml.includes('Reliance &lt;Industries&gt; Limited'), 'Profile introduction must HTML-escape untrusted text');
assert.ok(relProfileHtml.includes('fno-intro-toggle') && relProfileHtml.includes('data-intro-symbol="RELIANCE"') && relProfileHtml.includes('More'), 'Long profile introduction must show a More toggle');
fnoHome._expandedIntroSymbol = 'RELIANCE';
assert.ok(fnoHome.renderSymbolIntroHtml('RELIANCE', 'equity').includes('is-expanded') && fnoHome.renderSymbolIntroHtml('RELIANCE', 'equity').includes('Less'), 'Expanded introduction must render is-expanded class and Less toggle');
fnoHome._expandedIntroSymbol = '';
fnoHome._profileCache.delete('RELIANCE');

console.log('Equity stock view contracts: passed');
