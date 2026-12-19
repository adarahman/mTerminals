import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(
  new URL('../Dashboard/commodity-prices.js', import.meta.url),
  'utf8',
);
const expirySelect = {
  disabled: true,
  options: [],
  replaceChildren(...options) {
    this.options = options;
  },
};
const fetchedSlots = [];
const quoteBySlot = {
  NEAR: '30-Jun-2026',
  NEXT: '31-Jul-2026',
  FAR: '31-Aug-2026',
};
const context = {
  window: {
    dashboardInstrumentMode: 'commodity',
    setTimeout,
    clearTimeout,
  },
  AbortController,
  document: {
    getElementById(id) {
      return id === 'commodity-futures-expiry' ? expirySelect : null;
    },
  },
  Option: class {
    constructor(text, value) {
      this.textContent = text;
      this.value = value;
      this.selected = false;
    }
  },
  URLSearchParams,
  fetch: async (url) => {
    const which = new URL(url, 'http://localhost').searchParams.get('which');
    fetchedSlots.push(which);
    return {
      status: 200,
      ok: true,
      json: async () => ({quote: {Expiry: quoteBySlot[which]}}),
    };
  },
};
vm.runInNewContext(`${source}\nglobalThis.CommodityPricesView = CommodityPricesView;`, context);

const view = new context.CommodityPricesView();
view.symbol = 'CRUDEOIL';
const refreshes = [];
view._refreshQuote = (symbol) => {
  refreshes.push({symbol, expiry: view.futureExpiry, which: view._futureSlot()});
};

await view._refreshFutureExpiries('CRUDEOIL');

assert.deepEqual(fetchedSlots.sort(), ['FAR', 'NEAR', 'NEXT']);
assert.deepEqual(
  expirySelect.options.map((option) => option.value),
  ['30-Jun-2026', '31-Jul-2026', '31-Aug-2026'],
);
assert.equal(expirySelect.disabled, false);
assert.equal(view.futureExpiry, '30-Jun-2026');

view.selectFutureExpiry('31-Jul-2026');
assert.equal(view.futureExpiry, '31-Jul-2026');
assert.deepEqual(refreshes.at(-1), {
  symbol: 'CRUDEOIL',
  expiry: '31-Jul-2026',
  which: 'NEXT',
});
view._refreshQuote = context.CommodityPricesView.prototype._refreshQuote.bind(view);

const equityData = {symbol: 'NIFTY', spot: 24800};
context._data = equityData;
context.window.dashboardInstrumentMode = 'equity';
view.applyLiveQuote({
  symbol: 'CRUDEOIL',
  quote: {LTP: 6000, Expiry: '31-Jul-2026'},
});
view._syncSharedQuoteContext();
view._renderSharedOptionChain({chain: {rows: []}});
view._toSharedDashboardData();
assert.equal(context._data, equityData);
assert.equal(view.latestQuote, null);

view.symbol = 'CRUDEOIL';
view.latestQuote = null;
view.latestChainPayload = null;
view.applyLiveQuote({
  symbol: 'SILVERM',
  quote: {
    Underlying: 'SILVERM',
    Contract: 'SILVERM30NOV26FUT',
    LTP: 146692,
  },
});
assert.equal(view.latestQuote, null);
const isolatedData = view._toSharedDashboardData();
assert.equal(isolatedData.symbol, 'CRUDEOIL');
assert.equal(isolatedData.spot, 0);
view.latestQuote = {
  Underlying: 'SILVERM',
  Contract: 'SILVERM30NOV26FUT',
  LTP: 146692,
};
view.latestChainPayload = {
  symbol: 'SILVERM',
  expiry: '30NOV2026',
  chain: {symbol: 'SILVERM', rows: [{strike: 146000, type: 'CE', ltp: 100}]},
};
const staleData = view._toSharedDashboardData();
assert.equal(staleData.spot, 0);
assert.equal(staleData.chain.length, 0);
view.symbol = 'SILVERM';
view.latestChainPayload = {
  symbol: 'SILVERM',
  expiry: '30NOV2026',
  chain: {
    spot: 146000,
    atm_strike: 146000,
    atm_iv: 55.46,
    rows: [
      {strike: 146000, type: 'CE', ltp: 300, net_change: 14.5, pct_change: 0.4, volume: 12, oi: 100},
      {strike: 146000, type: 'PE', ltp: 280, net_change: -8.25, pct_change: -0.3, volume: 15, oi: 120},
    ],
    greeks: [],
  },
};
const commodityData = view._toSharedDashboardData();
assert.equal(commodityData.atmIV, 55.46);
assert.equal(commodityData.risk.tradeGrade, 'Not rated');
assert.equal(commodityData.risk.ivRegime, '55.46%');
assert.equal(commodityData.decision.verdicts.atmIV, '55.46%');
assert.equal(commodityData.chain[0].ceChg, 14.5);
assert.equal(commodityData.chain[0].ceChgPct, 0.4);
assert.equal(commodityData.chain[0].peChg, -8.25);
assert.equal(commodityData.chain[0].peChgPct, -0.3);
view.symbol = 'CRUDEOIL';
view.latestQuote = null;
view.latestChainPayload = null;

let resolveQuoteResponse;
context.fetch = () => new Promise((resolve) => {
  resolveQuoteResponse = resolve;
});
context.window.dashboardInstrumentMode = 'commodity';
const quoteRequest = view._refreshQuote('CRUDEOIL');
context.window.dashboardInstrumentMode = 'equity';
resolveQuoteResponse({
  status: 200,
  ok: true,
  json: async () => ({quote: {LTP: 6000, Expiry: '31-Jul-2026'}}),
});
await quoteRequest;
assert.equal(context._data, equityData);
assert.equal(view.latestQuote, null);

let resolveChainResponse;
context.fetch = () => new Promise((resolve) => {
  resolveChainResponse = resolve;
});
context.window.dashboardInstrumentMode = 'commodity';
const chainRequest = view._refreshOptionChain('CRUDEOIL');
context.window.dashboardInstrumentMode = 'equity';
resolveChainResponse({
  status: 200,
  ok: true,
  json: async () => ({
    expiry: '31-Jul-2026',
    chain: {rows: []},
    analysis: {},
  }),
});
await chainRequest;
assert.equal(context._data, equityData);
assert.equal(view.latestChainPayload, null);

const invCard = { hidden: true };
const invSummary = { textContent: '', dataset: {}, title: '' };
const invDetail = {
  hidden: true,
  children: [],
  replaceChildren(...nodes) { this.children = nodes; },
  appendChild(node) { this.children.push(node); },
};
const origGetEl = context.document.getElementById;
context.document.getElementById = (id) => ({
  'commodity-inventory-outlook': invCard,
  'commodity-inventory-summary': invSummary,
  'commodity-inventory-detail': invDetail,
}[id] ?? origGetEl(id));
context.document.createElement = () => ({
  children: [],
  append(...nodes) { this.children.push(...nodes); },
});
let inventoryFetches = 0;
context.window.dashboardInstrumentMode = 'commodity';
context.fetch = async () => {
  inventoryFetches += 1;
  return {
    status: 200,
    ok: true,
    json: async () => ({
      symbol: 'CRUDEOIL',
      report_date: '2026-11-27',
      release_date: '2026-12-02',
      actual: -2500,
      expected: -1000,
      previous: 1500,
      surprise: -1500,
      week_over_week_change: -4000,
      source: 'U.S. Energy Information Administration',
      outlook: 'Stocks fell more than expected',
    }),
  };
};
view.symbol = 'CRUDEOIL';
await view.refreshInventory();
await view.refreshInventory();
assert.equal(inventoryFetches, 1, 'warm client cache must avoid duplicate /api/commodities/inventory fetches');
assert.match(invSummary.textContent, /Published 02 Dec 2026/,
  'inventory summary must show publication date separately from the report week');
assert.ok(invDetail.children.some(row =>
  row.children?.[0]?.textContent === 'Published'
  && row.children[1]?.textContent === '02 Dec 2026'),
'inventory details must show the publication date');
assert.ok(invDetail.children.some(row =>
  row.children?.[0]?.textContent === 'Week ending'
  && row.children[1]?.textContent === '27 Nov 2026'),
'inventory details must retain the week-ending date');
assert.match(invSummary.textContent, /Positive/);
await view.refreshInventory(true);
assert.equal(inventoryFetches, 2, 'forced refresh must bypass warm client cache');

// Partial failure resilience: if NEAR & NEXT succeed while FAR fails/times out,
// keep valid contracts instead of locking the dropdown to "Futures unavailable".
const ngView = new context.CommodityPricesView();
ngView.symbol = 'NATURALGAS';
ngView._refreshQuote = () => {};
context.window.dashboardInstrumentMode = 'commodity';
context.fetch = async (url) => {
  const which = new URL(url, 'http://localhost').searchParams.get('which');
  if (which === 'FAR') throw new Error('Simulated timeout');
  const map = { NEAR: '28-Dec-2026', NEXT: '25-Jan-2027' };
  return {
    status: 200,
    ok: true,
    json: async () => ({ quote: { Expiry: map[which] } }),
  };
};
await ngView._refreshFutureExpiries('NATURALGAS');
assert.deepEqual(
  expirySelect.options.map((option) => option.value),
  ['28-Dec-2026', '25-Jan-2027'],
);
assert.equal(expirySelect.disabled, false);

// Fallback endpoint recovery: when all 3 /quote slots fail or return 404,
// fall back to /api/commodities/futures-expiries so valid MCX contracts load.
const fallbackView = new context.CommodityPricesView();
fallbackView.symbol = 'NATURALGAS';
fallbackView._refreshQuote = () => {};
context.fetch = async (url) => {
  if (url.includes('/api/commodities/futures-expiries')) {
    return {
      status: 200,
      ok: true,
      json: async () => ({
        contracts: [
          { which: 'NEAR', expiry: '28-Dec-2026' },
          { which: 'NEXT', expiry: '25-Jan-2027' },
          { which: 'FAR', expiry: '23-Feb-2027' },
        ],
      }),
    };
  }
  return {
    status: 404,
    ok: false,
    json: async () => ({ error: 'No live MCX quote available for NATURALGAS.' }),
  };
};
await fallbackView._refreshFutureExpiries('NATURALGAS');
assert.deepEqual(
  expirySelect.options.map((option) => option.value),
  ['28-Dec-2026', '25-Jan-2027', '23-Feb-2027'],
);
assert.equal(expirySelect.disabled, false);

// Self-heal if initial expiry fetch failed ("Futures unavailable") and a live
// quote subsequently delivers Expiry while background retry fills NEXT/FAR.
const healView = new context.CommodityPricesView();
healView.symbol = 'NATURALGAS';
healView.futureExpiries = [];
healView.futureExpiry = '';
expirySelect.disabled = true;
healView.futureExpiryRetryAfter.set('NATURALGAS', Date.now() + 60000);
healView._ensureFutureExpiriesFromQuote('NATURALGAS', {
  Underlying: 'NATURALGAS',
  Contract: 'NATURALGAS28DEC26FUT',
  Expiry: '28-Dec-2026',
});
assert.equal(expirySelect.disabled, false);
assert.equal(expirySelect.options[0].value, '28-Dec-2026');
assert.equal(expirySelect.options[0].textContent, 'NATURALGAS28DEC26FUT');

// Strategy & signal persistence: _refreshOptionChain must not throw when
// #commodity-chain-status is absent, must preserve valid strategies/signals
// across consecutive polls (including transiently empty rows), and must map
// activeSignals + ceSignal/peSignal cleanly.
const pollView = new context.CommodityPricesView();
pollView.symbol = 'CRUDEOIL';
pollView.expiry = '';
pollView.latestQuote = {
  Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL30JUN26FUT',
  LTP: 6000, Expiry: '30-Jun-2026', LotSize: 100, PctChange: 1.1,
};
context.window.dashboardInstrumentMode = 'commodity';
const sampleChainPayload = {
  provider: 'SMARTAPI',
  symbol: 'CRUDEOIL',
  expiry: '30JUN2026',
  expiries: ['30JUN2026'],
  chain: {
    spot: 6000,
    atm_strike: 6000,
    strike_step: 50,
    lot_size: 100,
    rows: [
      { strike: 5950, type: 'CE', oi: 200, oi_change: -20, ltp: 95, net_change: 8, volume: 40 },
      { strike: 5950, type: 'PE', oi: 900, oi_change: 150, ltp: 32, net_change: -4, volume: 120 },
      { strike: 6000, type: 'CE', oi: 800, oi_change: 50, ltp: 62, net_change: -5, volume: 200 },
      { strike: 6000, type: 'PE', oi: 1100, oi_change: 220, ltp: 60, net_change: -6, volume: 250 },
    ],
    row_signals: {
      '5950': { ceSignal: 'Short Covering', peSignal: 'Writing BuildUp' },
      '6000': { ceSignal: 'Writing BuildUp', peSignal: 'Writing BuildUp' },
    },
    active_signals: [
      { id: 'regime:long build-up', text: 'MCX futures regime: Long Build-up', severity: 'ok' },
      { id: 'strike:6000:pe:writing buildup', text: 'Strike 6000 PE writing (Writing BuildUp)', severity: 'ok' },
    ],
    strategies: [
      { name: 'Iron Condor', grade: 'B', rationale: 'Range setup', legs: [], netCredit: 20 },
    ],
    suggested_strategy: 'Iron Condor',
    auto_strategy: { name: 'Iron Condor', legs: [{ action: 'SELL', strike: 6000, type: 'CE', ltp: 62 }] },
  },
  analysis: {
    verdict: 'BULLISH',
    bias_strength: 'MODERATE',
    confidence: 72,
    put_call_oi_ratio: 1.4,
    active_signals: [
      { id: 'regime:long build-up', text: 'MCX futures regime: Long Build-up', severity: 'ok' },
      { id: 'strike:6000:pe:writing buildup', text: 'Strike 6000 PE writing (Writing BuildUp)', severity: 'ok' },
    ],
  },
};
context.fetch = async () => ({
  status: 200,
  ok: true,
  json: async () => sampleChainPayload,
});
await pollView._refreshOptionChain('CRUDEOIL');
const sharedAfterPoll1 = pollView._toSharedDashboardData();
assert.equal(sharedAfterPoll1.strategies.length, 1);
assert.equal(sharedAfterPoll1.decision.suggestedStrategy, 'Iron Condor');
assert.equal(sharedAfterPoll1.decision.activeSignals.length, 2);
assert.equal(sharedAfterPoll1.chain[1].peSignal, 'Writing BuildUp');

// Subsequent poll with transiently empty rows must not overwrite valid strategies/signals.
context.fetch = async () => ({
  status: 200,
  ok: true,
  json: async () => ({
    provider: 'SMARTAPI',
    symbol: 'CRUDEOIL',
    expiry: '30JUN2026',
    expiries: ['30JUN2026'],
    chain: { rows: [] },
    analysis: {},
  }),
});
await pollView._refreshOptionChain('CRUDEOIL');
const sharedAfterEmptyPoll = pollView._toSharedDashboardData();
assert.equal(sharedAfterEmptyPoll.strategies.length, 1, 'Transient empty poll must preserve cached strategies');
assert.equal(sharedAfterEmptyPoll.decision.activeSignals.length, 2, 'Transient empty poll must preserve active signals');

// Second healthy poll with requestedExpiry === expiry must not throw ReferenceError on status.
context.fetch = async () => ({
  status: 200,
  ok: true,
  json: async () => sampleChainPayload,
});
await pollView._refreshOptionChain('CRUDEOIL');
const sharedAfterPoll2 = pollView._toSharedDashboardData();
assert.equal(sharedAfterPoll2.strategies[0].name, 'Iron Condor');
assert.equal(sharedAfterPoll2.decision.activeSignals.length, 2);
if (pollView.chainRetryTimer !== null) {
  clearTimeout(pollView.chainRetryTimer);
  pollView.chainRetryTimer = null;
}

// Decision guard regression: if #decision-detail-card begins inside #sec-decision
// before docking, refreshDecisionBoxGuarded must still place #decision-detail-card
// inside #decision-detail-dock instead of detaching/losing it when swapping #sec-decision.
const rendererSrc = fs.readFileSync(
  new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url),
  'utf8',
);
function mkNode(id, initialChildren = []) {
  const node = {
    id,
    isConnected: true,
    parentNode: null,
    children: [],
    appendChild(child) {
      if (child.parentNode && child.parentNode.children) {
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentNode && child.parentNode.children) {
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      }
      child.parentNode = this;
      this.children.unshift(child);
      return child;
    },
    remove() {
      if (this.parentNode && this.parentNode.children) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      }
      this.parentNode = null;
      this.isConnected = false;
    },
    replaceWith(next) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        next.parentNode = this.parentNode;
        this.parentNode.children.splice(idx, 1, next);
      }
      this.parentNode = null;
      this.isConnected = false;
    },
    querySelector(sel) {
      if (sel === `#${this.id}`) return this;
      for (const ch of this.children) {
        const hit = ch.querySelector?.(sel);
        if (hit) return hit;
      }
      return null;
    },
    querySelectorAll() { return []; },
    contains(target) {
      return target === this || this.children.some((c) => c.contains?.(target));
    },
  };
  initialChildren.forEach((c) => node.appendChild(c));
  return node;
}
const rootEl = mkNode('root');
const nestedDetail = mkNode('decision-detail-card');
const secDecEl = mkNode('sec-decision', [nestedDetail]);
const dockEl = mkNode('decision-detail-dock');
rootEl.appendChild(secDecEl);
rootEl.appendChild(dockEl);
Object.defineProperty(secDecEl, 'outerHTML', {
  get() { return '<div id="sec-decision"></div>'; },
  set() {
    nestedDetail.isConnected = false;
    const replacement = mkNode('sec-decision');
    secDecEl.replaceWith(replacement);
  },
});
const guardStart = rendererSrc.indexOf('ChainView.prototype.refreshDecisionBoxGuarded');
const guardEnd = rendererSrc.indexOf('\n};\n', guardStart) + 4;
const guardCtx = {
  window: {},
  document: {
    activeElement: null,
    getElementById(id) { return rootEl.querySelector(`#${id}`); },
    querySelector() { return null; },
    createElement() {
      const tplDetail = mkNode('decision-detail-card');
      const tplDecision = mkNode('sec-decision', [tplDetail]);
      return {
        set innerHTML(_) {},
        content: {
          querySelector(sel) {
            return sel === '#sec-decision' ? tplDecision
              : sel === '#decision-detail-card' ? tplDetail : null;
          },
        },
      };
    },
  },
};
vm.runInNewContext(
  `function ChainView() {};\n${rendererSrc.slice(guardStart, guardEnd)}\nglobalThis.ChainView = ChainView;`,
  guardCtx,
);
const guardView = new guardCtx.ChainView();
guardView.renderDecisionBoxHtml = () => '<div id="sec-decision"><section id="decision-detail-card"></section></div>';
guardView.splitDecisionBoxHtml = (html) => ({ supportingHtml: html, decisionEngineHtml: '' });
guardView.patchDecisionSupplementalDocks = () => {};
guardView.refreshDecisionBoxGuarded({});
assert.ok(dockEl.querySelector('#decision-detail-card'), '#decision-detail-card must survive in #decision-detail-dock');

// P1 #2: _pollQuoteIfNeeded skips REST polling while WS quote is fresh,
// reports STALE and recovers via REST when stale, and respects 30s REST context cadence.
{
  const pollStatus = { dataset: {}, textContent: '', title: '' };
  const pollPill = { dataset: {}, textContent: '', title: '' };
  let restRefreshCalls = 0;
  const scheduledIntervals = [];
  const pollCtx = {
    document: {
      hidden: false,
      getElementById(id) {
        if (id === 'commodity-price-status') return pollStatus;
        return null;
      },
      querySelector(sel) {
        if (sel === '.data-source-status-pill') return pollPill;
        return null;
      },
      querySelectorAll() { return []; },
    },
    AbortController,
    URLSearchParams,
    Option: context.Option,
    window: {
      dashboardInstrumentMode: 'commodity',
      setInterval(fn, ms) { scheduledIntervals.push(ms); return scheduledIntervals.length; },
      clearInterval() {},
      setTimeout() { return 1; },
      clearTimeout() {},
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.CommodityPricesView = CommodityPricesView;`, pollCtx);
  const pollView = new pollCtx.CommodityPricesView();
  pollView.symbol = 'CRUDEOIL';
  pollView.latestQuote = { Symbol: 'CRUDEOIL', LTP: 6050 };
  pollView._refreshQuote = async () => {
    restRefreshCalls += 1;
    pollView.lastRestQuoteAt = Date.now();
    return true;
  };
  pollView.refresh = async () => {};
  pollView.refreshNews = () => {};
  pollView.refreshInventory = () => {};
  pollView.refreshBenchmarks = () => {};
  pollView._loadCommoditySymbols = () => {};
  pollView._bindInventoryToggle = () => {};
  pollView._restoreCachedSymbolView = () => {};
  pollView.renderDashboard = () => {};

  // 1. Fresh WS + recent REST context -> skips REST call completely
  pollView.lastLiveQuoteAt = Date.now() - 1500;
  pollView.lastRestQuoteAt = Date.now() - 2000;
  await pollView._pollQuoteIfNeeded('CRUDEOIL');
  assert.equal(restRefreshCalls, 0, 'fresh WS tick must suppress redundant REST polling');

  // 2. Fresh WS + expired REST context (>= 30s) -> performs low-cadence FiveMinute context refresh
  pollView.lastLiveQuoteAt = Date.now() - 1000;
  pollView.lastRestQuoteAt = Date.now() - 31000;
  await pollView._pollQuoteIfNeeded('CRUDEOIL');
  assert.equal(restRefreshCalls, 1, 'expired REST context (>30s) should trigger low-cadence context refresh');

  // 3. Stale WS and stale REST (>= 12s) -> marks feed STALE and runs REST recovery
  pollView.lastLiveQuoteAt = Date.now() - 15000;
  pollView.lastRestQuoteAt = Date.now() - 15000;
  await pollView._pollQuoteIfNeeded('CRUDEOIL');
  assert.equal(restRefreshCalls, 2, 'stale WS feed must trigger REST stale-feed recovery');
  assert.equal(pollStatus.textContent, 'STALE');
  assert.equal(pollStatus.dataset.tone, 'stale');
  assert.equal(pollPill.textContent, 'STALE');

  // 4. open() no longer schedules 1000ms quote or benchmark intervals
  pollView.open('CRUDEOIL');
  assert.ok(!scheduledIntervals.includes(1000), `open() must not schedule 1000ms polling (got ${scheduledIntervals.join(',')})`);
  assert.ok(scheduledIntervals.includes(5000), `open() must schedule 5000ms fallback/benchmark polling (got ${scheduledIntervals.join(',')})`);

  // 5. _toSharedDashboardData projects unified advanced analytics fields for commodities
  pollView.latestQuote = { Symbol: 'CRUDEOIL', LTP: 6010, LotSize: 100, Expiry: '20NOV2026' };
  pollView.latestAnalysis = { verdict: 'BULLISH', confidence: 72, put_call_oi_ratio: 1.82 };
  pollView.latestChainPayload = {
    symbol: 'CRUDEOIL',
    expiry: '20NOV2026',
    analysis: pollView.latestAnalysis,
    chain: {
      symbol: 'CRUDEOIL',
      spot: 6010,
      atm_strike: 6000,
      atm_iv: 32.0,
      lot_size: 100,
      synthetic_future: 6018.5,
      synthetic_basis: 8.5,
      synthetic_future_details: { price: 6018.5, basis: 8.5, strike: 6000, priceBasis: 'LTP', strikesUsed: 3 },
      iv_skew_metrics: { atmCeIv: 31.0, atmPeIv: 33.0, atmIvSkew: 2.0, otmPutIv25d: 38.0, otmCallIv25d: 31.5, wingSkew25d: 6.5, smileSlope: 2.75, skewRegime: 'Put Skew' },
      iv_term_structure: [{ expiry: '20NOV2026', dte: 15, atmIV: 32.0, isPrimary: true }],
      pcr_contrarian: 'Overbought',
      strategies: [{ name: 'Bull Call Spread', legs: [], portfolioGreeks: { netDelta: 12.5, netTheta: -25.0, netVega: 18.0, netGamma: 0.04, riskProfile: 'Theta− / Vega+' } }],
      rows: [
        { type: 'CE', strike: 6000, oi: 500, ltp: 120, iv: 31.0 },
        { type: 'PE', strike: 6000, oi: 910, ltp: 105, iv: 33.0 },
      ],
    },
  };
  const shared = pollView._toSharedDashboardData();
  assert.equal(shared.syntheticFuture, 6018.5);
  assert.equal(shared.syntheticBasis, 8.5);
  assert.equal(shared.syntheticFutureDetails?.strike, 6000);
  assert.equal(shared.ivSkewMetrics?.wingSkew25d, 6.5);
  assert.equal(shared.ivTermStructure?.length, 1);
  assert.equal(shared.pcrContrarian, 'Overbought');
  assert.equal(shared.strategies[0]?.portfolioGreeks?.netDelta, 12.5);
}

// 6. Commodity market session hours (winter 09:00-23:55 IST, summer 09:00-23:30 IST) and MARKET CLOSED status
{
  const marketContextSrc = fs.readFileSync(
    new URL('../Dashboard/chain/market-context.js', import.meta.url),
    'utf8',
  );
  const mcCtx = vm.createContext({
    window: {
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false }),
    },
    document: {
      body: { classList: { toggle() {} } },
      getElementById: () => null,
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    setInterval: () => 1,
    clearInterval() {},
    Intl,
    Date,
  });
  mcCtx.window.window = mcCtx.window;
  vm.runInContext(marketContextSrc, mcCtx);

  // Winter session (Dec 16, 2026): opens 09:00 IST, closes 23:55 IST
  assert.equal(mcCtx.getCommodityMarketCloseLabel(new Date('2026-12-16T12:00:00+05:30')), '23:55');
  assert.equal(mcCtx.getCommodityIntradayExitTime(new Date('2026-12-16T12:00:00+05:30')), '23:40');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-16T08:59:00+05:30')), 'MARKET_CLOSED');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-16T09:00:00+05:30')), 'OPEN');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-16T20:53:00+05:30')), 'OPEN');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-16T23:55:00+05:30')), 'OPEN');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-16T23:56:00+05:30')), 'MARKET_CLOSED');

  // Summer session (Jul 15, 2026, US DST): opens 09:00 IST, closes 23:30 IST
  assert.equal(mcCtx.getCommodityMarketCloseLabel(new Date('2026-07-15T12:00:00+05:30')), '23:30');
  assert.equal(mcCtx.getCommodityIntradayExitTime(new Date('2026-07-15T12:00:00+05:30')), '23:15');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-07-15T23:30:00+05:30')), 'OPEN');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-07-15T23:31:00+05:30')), 'MARKET_CLOSED');

  // Weekends
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-19T14:00:00+05:30')), 'MARKET_CLOSED');
  assert.equal(mcCtx.getCommodityMarketSession(new Date('2026-12-20T14:00:00+05:30')), 'MARKET_CLOSED');

  // CommodityPricesView reports MARKET CLOSED (never STALE or LIVE) when closed
  const closedStatus = { dataset: {}, textContent: '', title: '' };
  const closedSourcePill = { dataset: { status: 'available' }, textContent: 'AVAILABLE', title: '' };
  const closedCtx = {
    document: {
      hidden: false,
      getElementById(id) { return id === 'commodity-price-status' ? closedStatus : null; },
      querySelector(sel) { return sel === '.data-source-status-pill' ? closedSourcePill : null; },
      querySelectorAll() { return []; },
    },
    AbortController,
    URLSearchParams,
    Option: context.Option,
    window: {
      dashboardInstrumentMode: 'commodity',
      setInterval() { return 1; },
      clearInterval() {},
      setTimeout() { return 1; },
      clearTimeout() {},
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.CommodityPricesView = CommodityPricesView;`, closedCtx);
  const closedView = new closedCtx.CommodityPricesView();
  closedView.symbol = 'CRUDEOIL';
  closedView.latestQuote = { Symbol: 'CRUDEOIL', LTP: 6050 };
  closedView._applyMarketSessionMetadata({
    marketSession: 'MARKET_CLOSED',
    sessionHours: { open: '09:00', close: '23:55', season: 'winter' },
  });
  closedView.lastLiveQuoteAt = Date.now() - 30000;
  closedView.lastRestQuoteAt = Date.now() - 30000;
  await closedView._pollQuoteIfNeeded('CRUDEOIL');
  assert.equal(closedStatus.textContent, 'MARKET CLOSED');
  assert.equal(closedStatus.dataset.status, 'market-closed');
  assert.equal(closedStatus.dataset.tone, 'closed');
  assert.match(closedStatus.title, /09:00 IST.*23:55 IST/);
  assert.equal(closedSourcePill.textContent, 'AVAILABLE');
}

{
  // Per-expiry cache isolation + live WS updates for NEXT contract
  const cacheCtx = {
    COMMODITY_SYMBOLS: ['CRUDEOIL', 'SILVER', 'NATURALGAS', 'GOLD'],
    window: {
      dashboardInstrumentMode: 'commodity',
      setInterval() { return 1; },
      clearInterval() {},
      setTimeout,
      clearTimeout,
    },
    AbortController,
    URLSearchParams,
    Option: context.Option,
    document: {
      hidden: false,
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.CommodityPricesView = CommodityPricesView;`, cacheCtx);
  const view = new cacheCtx.CommodityPricesView();
  assert.equal(view.wsStaleThresholdMs, 6000);
  assert.equal(view.fallbackPollIntervalMs, 2000);

  view.symbol = 'CRUDEOIL';
  view.futureExpiries = [
    { which: 'NEAR', expiry: '18-Dec-2026' },
    { which: 'NEXT', expiry: '19-Jan-2027' },
  ];
  view.futureExpiry = '19-Jan-2027';
  view._refreshQuote = () => {};

  // A NEAR tick arriving while NEXT is selected must not overwrite NEXT's latestQuote.
  view.applyLiveQuote({
    symbol: 'CRUDEOIL',
    provider: 'KOTAK',
    quote: {
      Contract: 'CRUDEOIL18DEC26FUT',
      Underlying: 'CRUDEOIL',
      Expiry: '18-Dec-2026',
      LTP: 7453,
      FutSource: 'KOTAK_WS',
    },
  });
  assert.equal(view.latestQuote, null);

  // A NEXT tick updates latestQuote and populates per-expiry cache.
  view.applyLiveQuote({
    symbol: 'CRUDEOIL',
    provider: 'KOTAK',
    quote: {
      Contract: 'CRUDEOIL19JAN27FUT',
      Underlying: 'CRUDEOIL',
      Expiry: '19-Jan-2027',
      LTP: 7441,
      FutSource: 'KOTAK_WS',
    },
  });
  assert.equal(view.latestQuote?.LTP, 7441);
  assert.equal(view.latestQuote?.Contract, 'CRUDEOIL19JAN27FUT');

  // Switching symbol back to SILVER and then back to CRUDEOIL preserves NEXT quote.
  view.applyLiveQuote({
    symbol: 'SILVER',
    provider: 'KOTAK',
    quote: {
      Contract: 'SILVER05MAR27FUT',
      Underlying: 'SILVER',
      Expiry: '05-Mar-2027',
      LTP: 150101,
      FutSource: 'KOTAK_WS',
    },
  });
  assert.equal(view._getCachedQuote('CRUDEOIL', '19-Jan-2027')?.quote?.LTP, 7441);
}

// Verify news resolves the active scrip across equity, currency, and commodity segments.
{
  const newsRequests = [];
  const statusEl = { textContent: '' };
  const toggleEl = { hidden: true, textContent: '', dataset: {}, addEventListener() {} };
  const listEl = {
    children: [],
    classList: { toggle() {} },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelectorAll() { return this.children; },
  };
  const invEl = { hidden: false };
  const mkNode = () => ({
    textContent: '',
    href: '',
    target: '',
    rel: '',
    children: [],
    appendChild(child) { this.children.push(child); },
  });
  const newsCtx = {
    window: {
      dashboardInstrumentMode: 'equity',
      commodityActiveSymbol: 'CRUDEOIL',
      currencyActiveSymbol: 'USDINR',
      currencyRates: { symbol: 'EURINR' },
      AppState: { wsState: { symbol: 'RELIANCE' } },
      location: { origin: 'http://localhost' },
      setInterval() { return 1; },
      clearInterval() {},
      setTimeout() { return 1; },
      clearTimeout() {},
    },
    URL,
    AbortController,
    URLSearchParams,
    Option: context.Option,
    fetch: async (url) => {
      newsRequests.push(String(url));
      const sym = new URL(url, 'http://localhost').searchParams.get('symbol');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          symbol: sym,
          source: 'Google News',
          updated_at: 1700000000,
          items: [{ title: `${sym} story`, url: 'https://example.com/a', source: 'Wire' }],
        }),
      };
    },
    document: {
      hidden: false,
      createDocumentFragment() {
        return { children: [], appendChild(c) { this.children.push(c); } };
      },
      createElement: mkNode,
      getElementById(id) {
        if (id === 'commodity-news-status') return statusEl;
        if (id === 'commodity-news-list') return listEl;
        if (id === 'commodity-news-toggle') return toggleEl;
        if (id === 'commodity-inventory-outlook') return invEl;
        return null;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.newsView = window.commodityPrices;`, newsCtx);
  const nv = newsCtx.newsView;
  assert.equal(nv.getActiveNewsSymbol(), 'RELIANCE');
  await nv.refreshNews();
  assert.equal(newsRequests.at(-1), '/api/commodities/news?symbol=RELIANCE');
  assert.ok(statusEl.textContent.startsWith('RELIANCE · 1 recent story'));

  newsCtx.window.dashboardInstrumentMode = 'currency';
  assert.equal(nv.getActiveNewsSymbol(), 'EURINR');
  await nv.refreshNews();
  assert.equal(newsRequests.at(-1), '/api/commodities/news?symbol=EURINR');
  assert.ok(statusEl.textContent.startsWith('EURINR · 1 recent story'));

  nv._placeInventoryOutlook();
  assert.equal(invEl.hidden, true);

  newsCtx.window.dashboardInstrumentMode = 'commodity';
  nv.symbol = 'GOLD';
  assert.equal(nv.getActiveNewsSymbol(), 'GOLD');
  await nv.refreshNews();
  assert.equal(newsRequests.at(-1), '/api/commodities/news?symbol=GOLD');
  assert.ok(statusEl.textContent.startsWith('GOLD · 1 recent story'));
}

console.log('Commodity futures expiry selection: passed');
