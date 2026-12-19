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

console.log('Equity stock view contracts: passed');
