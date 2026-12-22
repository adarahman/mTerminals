import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(
  new URL('../Dashboard/market-breadth-view.js', import.meta.url),
  'utf8',
);

const panel = {
  id: 'market-breadth-panel',
  className: 'market-breadth-panel',
  hidden: false,
  innerHTML: '',
  attrs: {},
  setAttribute(k, v) { this.attrs[k] = v; },
};

const ctx = {
  escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  window: {
    dashboardInstrumentMode: 'stock',
  },
  document: {
    hidden: false,
    getElementById(id) { return id === 'market-breadth-panel' ? panel : null; },
    createElement() { return panel; },
  },
};

vm.runInNewContext(`${source}\nglobalThis.mb = window.marketBreadth;`, ctx);
const samplePayload = {
  updatedAt: 1700000000,
  source: 'NSE',
  stale: false,
  broad: { index: 'NSE Stocks Traded', percentChange: null, advances: 1811, declines: 1830, unchanged: 108, total: 3749, asOnDate: '18-Dec-2026 16:00:27' },
  benchmarks: [{ index: 'NIFTY 50', percentChange: 0.27, advances: 32, declines: 18, unchanged: 0 }],
  sectors: [
    { index: 'NIFTY PSU BANK', indexSymbol: 'NIFTY PSU BANK', label: 'PSU Bank', percentChange: 3.13, advances: 11, declines: 1, unchanged: 0 },
    { index: 'NIFTY REALTY', indexSymbol: 'NIFTY REALTY', label: 'Realty', percentChange: -1.83, advances: 2, declines: 8, unchanged: 0 },
  ],
  topRising: [{
    index: 'NIFTY PSU BANK',
    label: 'PSU Bank',
    percentChange: 3.13,
    advances: 11,
    declines: 1,
    unchanged: 0,
    drivers: [
      { symbol: 'BANKINDIA', pctChange: 4.35 },
      { symbol: 'BANKBARODA', pctChange: 4.07 },
      { symbol: 'PNB', pctChange: 3.36 },
    ],
  }],
  topDeclining: [{
    index: 'NIFTY REALTY',
    label: 'Realty',
    percentChange: -1.83,
    advances: 2,
    declines: 8,
    unchanged: 0,
    drivers: [
      { symbol: 'GODREJPROP', pctChange: -3.40 },
      { symbol: 'DLF', pctChange: -2.70 },
      { symbol: 'OBEROIRLTY', pctChange: -1.20 },
    ],
  }],
};

const switched = [];
const scrolled = [];
ctx.window.switchActiveIndex = (sym) => switched.push(sym);
ctx.window.scrollTo = (arg) => scrolled.push(arg);

ctx.mb.latestPayload = samplePayload;
ctx.mb._sectorDriversCache.set('NIFTY REALTY', {
  index: 'NIFTY REALTY', label: 'Realty', percentChange: -1.83, direction: 'down',
  drivers: [
    { symbol: 'GODREJPROP', pctChange: -3.40 },
    { symbol: 'DLF', pctChange: -2.70 },
    { symbol: 'OBEROIRLTY', pctChange: -1.20 },
    { symbol: 'LODHA', pctChange: -0.90 },
  ],
});
ctx.mb._sectorDriversCache.set('NIFTY PSU BANK', {
  index: 'NIFTY PSU BANK', label: 'PSU Bank', percentChange: 3.13, direction: 'up',
  drivers: [
    { symbol: 'BANKINDIA', pctChange: 4.35 },
    { symbol: 'BANKBARODA', pctChange: 4.07 },
    { symbol: 'PNB', pctChange: 3.36 },
    { symbol: 'SBIN', pctChange: 2.70 },
  ],
});
ctx.mb.render(samplePayload, panel);

assert.ok(panel.innerHTML.includes('Advances'));
assert.ok(panel.innerHTML.includes('Declines'));
assert.ok(panel.innerHTML.includes('Unchanged'));
assert.ok(panel.innerHTML.includes('1,811'));
assert.ok(panel.innerHTML.includes('1,830'));
assert.ok(panel.innerHTML.includes('108'));
assert.ok(panel.innerHTML.includes('3,749 traded'));
// Expanded by default and no expanded Top 3 Rise / Decline blocks.
assert.ok(panel.innerHTML.includes('<details class="mb-card mb-heatmap-details" open'));
assert.ok(!panel.innerHTML.includes('Top 3 Rising Sectors'));
assert.ok(!panel.innerHTML.includes('Top 3 Declining Sectors'));

// Clicking a declining sector reveals all declining scrips in a single line.
await ctx.mb.selectSector('NIFTY REALTY');
assert.ok(panel.innerHTML.includes('Declining scrips (4)'));
assert.ok(panel.innerHTML.includes('mb-drivers--line'));
assert.ok(panel.innerHTML.includes('GODREJPROP'));
assert.ok(panel.innerHTML.includes('LODHA'));

// Clicking a rising sector reveals all rising scrips.
await ctx.mb.selectSector('NIFTY PSU BANK');
assert.ok(panel.innerHTML.includes('Rising scrips (4)'));
assert.ok(panel.innerHTML.includes('BANKINDIA'));
assert.ok(panel.innerHTML.includes('SBIN'));

// Clicking a scrip switches dashboard to that symbol and scrolls to top.
ctx.mb.exploreSymbol('BANKBARODA');
assert.deepEqual(switched, ['BANKBARODA']);
assert.equal(scrolled.length, 1);

ctx.window.dashboardInstrumentMode = 'equity';
ctx.mb.syncVisibility();
assert.equal(panel.hidden, false, 'Unified Equity mode must show market breadth panel');

ctx.window.dashboardInstrumentMode = 'commodity';
ctx.mb.syncVisibility();
assert.equal(panel.hidden, true, 'Commodity mode must hide market breadth panel');

ctx.window.dashboardInstrumentMode = 'currency';
ctx.mb.syncVisibility();
assert.equal(panel.hidden, true, 'Currency mode must hide market breadth panel');

console.log('Market breadth contracts: passed');
