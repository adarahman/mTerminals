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

assert.ok(template.includes("setDashboardInstrumentMode('equity')\">F&amp;O</button>"), 'existing equity mode button must be labeled F&O');
assert.ok(template.includes("setDashboardInstrumentMode('stock')\">Equity</button>"), 'new stock mode button must be labeled Equity');

const viewEl = {
  id: 'equity-stock-view',
  className: 'equity-stock-view',
  hidden: false,
  innerHTML: '',
  attrs: {},
  setAttribute(k, v) { this.attrs[k] = v; },
  querySelector() { return null; },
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

assert.ok(viewEl.innerHTML.includes('F&amp;O'));
assert.ok(viewEl.innerHTML.includes('Equity'));
assert.ok(viewEl.innerHTML.includes('Reliance Industries Limited'));
assert.ok(viewEl.innerHTML.includes('₹1,246.00'));
assert.ok(viewEl.innerHTML.includes('59.18%'));
assert.ok(viewEl.innerHTML.includes('17.60'));
assert.ok(viewEl.innerHTML.includes('Day Range'));
assert.ok(viewEl.innerHTML.includes('52-Week Range'));
assert.ok(viewEl.innerHTML.includes('eqs-news-slot'));
assert.ok(viewEl.innerHTML.includes('eqs-tech-slot'));
assert.ok(viewEl.innerHTML.includes('eqs-breadth-slot'));
assert.ok(viewEl.innerHTML.includes('id="eqs-tab-subcontext"'));
assert.ok(viewEl.innerHTML.includes('Latest News'));
assert.ok(viewEl.innerHTML.includes('Market Breadth'));
assert.ok(viewEl.innerHTML.includes('Sectoral Heatmap'));
assert.ok(ctx.eqs._renderSubContextHtml('financials').includes('Key Ratios'));
assert.ok(ctx.eqs._renderSubContextHtml('technical').includes('Pivot Points'));
viewEl.dataset = {};
ctx.eqs.activeTab = 'overview';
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
assert.ok(viewEl.innerHTML.includes('id="eqs-symbol-select"'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Indices">'));
assert.ok(viewEl.innerHTML.includes('<optgroup label="Stocks">'));

// Sub-filter sync: Equity -> F&O (fallback path without market-context helper)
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

// derivativeIndices (e.g. NIFTY MIDCAP SELECT with indexSymbol NIFTY MID SELECT) appears in Indices dropdown & resolves snapshot
ctx.window.marketBreadth = {
  latestPayload: {
    benchmarks: [{ index: 'NIFTY 50', indexSymbol: 'NIFTY 50', last: 25000, percentChange: 0.2 }],
    derivativeIndices: [{ index: 'NIFTY MIDCAP SELECT', indexSymbol: 'NIFTY MID SELECT', last: 12450.25, percentChange: 0.41 }],
    sectors: [],
  },
};
ctx.eqs.setSubFilter('indices');
assert.ok(viewEl.innerHTML.includes('<option value="NIFTY MIDCAP SELECT">NIFTY MIDCAP SELECT</option>'));
assert.equal(ctx.eqs._getIndexSnapshot('NIFTY MIDCAP SELECT')?.last, 12450.25);
assert.equal(ctx.eqs._getIndexSnapshot('NIFTY MID SELECT')?.index, 'NIFTY MIDCAP SELECT');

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

console.log('Equity stock view contracts: passed');
