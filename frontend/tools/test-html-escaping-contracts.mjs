import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as formattersMod from '../shared/modules/formatters.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
let total = 0;
function check(name, fn) {
  total++;
  try {
    fn();
    console.log(`PASS  ${name}`);
    passed++;
  } catch (error) {
    console.log(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

const PAYLOAD = '<img src=x onerror=alert(1)>"\'';
const HOSTILE_CLASS = 'up" onmouseover="alert(1)';

// --- FII/DII renderer: backend payload must never become markup ----------
function loadFiiDii() {
  const hosts = {};
  const context = vm.createContext({
    document: {
      readyState: 'complete',
      getElementById(id) { return (hosts[id] ||= { innerHTML: '' }); },
      querySelector: () => null,
      addEventListener() {},
      documentElement: {},
    },
    getComputedStyle() { return { getPropertyValue: () => '#fff' }; },
    window: { addEventListener() {} },
    addEventListener() {},
    console,
  });
  Object.assign(context, formattersMod);
  vm.runInContext(read('Dashboard/fiidii-report.js'), context);
  return { context, hosts };
}

check('FII/DII OI rows escape names and trends and sanitise class suffixes', () => {
  const { context, hosts } = loadFiiDii();
  context.fdRenderOI([
    { name: PAYLOAD, pct: 40, colorVar: '--green', trend: PAYLOAD, dir: HOSTILE_CLASS },
  ]);
  const html = hosts.fdOiRows.innerHTML;
  assert.ok(!html.includes('<img'), 'raw <img> reached the markup');
  assert.ok(!html.includes('" onmouseover'), 'class attribute was broken out of');
  assert.ok(html.includes('&lt;img'), 'payload should appear escaped');
});

check('FII/DII sector heatmap escapes sector, tag and stock fields', () => {
  const { context, hosts } = loadFiiDii();
  context.fdRenderSectors([
    {
      name: PAYLOAD, tag: PAYLOAD, cls: HOSTILE_CLASS,
      stocks: [{ n: PAYLOAD, v: PAYLOAD, dir: HOSTILE_CLASS }],
    },
  ]);
  const html = hosts.fdHeatGrid.innerHTML;
  assert.ok(!html.includes('<img'), 'raw <img> reached the markup');
  assert.ok(!html.includes('" onmouseover'), 'class attribute was broken out of');
});

check('FII/DII net flow tooltip escapes hovered date labels', () => {
  const { context, hosts } = loadFiiDii();
  context.fdUpdateReport({
    flow: { dates: [PAYLOAD], fii: [1250], dii: [-400] },
  });
  context.fdRenderFlowTooltip(0, 300);
  const html = hosts.fdFlowTooltip.innerHTML;
  assert.ok(!html.includes('<img'), 'raw <img> reached the flow tooltip');
  assert.ok(html.includes('&lt;img'), 'escaped date should render in flow tooltip');
  assert.ok(html.includes('+1,250 Cr') && html.includes('-400 Cr') && html.includes('+850 Cr'));
});

check('FII/DII _fdCssVar resolves scoped .fd-report custom properties', () => {
  const reportScope = { __vars: { '--fd-violet': '#9585f8', '--fd-dii': '#F4B740' } };
  const context = vm.createContext({
    document: {
      readyState: 'complete',
      getElementById: () => ({ innerHTML: '' }),
      querySelector: (sel) => (sel === '.fd-report' ? reportScope : null),
      addEventListener() {},
      documentElement: { __vars: {} },
    },
    getComputedStyle: (el) => ({ getPropertyValue: (k) => (el?.__vars?.[k] || '') }),
    window: { addEventListener() {} },
    addEventListener() {},
    console,
  });
  Object.assign(context, formattersMod);
  vm.runInContext(read('Dashboard/fiidii-report.js'), context);
  assert.equal(context._fdCssVar('--fd-violet'), '#9585f8');
  assert.equal(context._fdCssVar('--fd-dii'), '#F4B740');
});

check('FII/DII ratio gauge and participant OI share uniform FII/DII palette', () => {
  const vars = {
    '--fd-violet': '#9585f8',
    '--fd-dii': '#F4B740',
    '--info-strong': '#4DABF7',
    '--fd-grey': '#6C757D',
  };
  const hosts = {};
  const context = vm.createContext({
    document: {
      readyState: 'complete',
      getElementById(id) { return (hosts[id] ||= { innerHTML: '' }); },
      querySelector: () => null,
      addEventListener() {},
      documentElement: {},
    },
    getComputedStyle: () => ({ getPropertyValue: (k) => vars[k] || '' }),
    window: { addEventListener() {} },
    addEventListener() {},
    console,
  });
  Object.assign(context, formattersMod);
  vm.runInContext(read('Dashboard/fiidii-report.js'), context);
  context.fdRenderRatioBar(24.2);
  context.fdUpdateReport({
    oi: [
      { name: 'FII', pct: 20.9, trend: 'NET SHORT', dir: 'down' },
      { name: 'PRO', pct: 19.8, trend: 'NET SHORT', dir: 'down' },
      { name: 'RETAIL', pct: 48.3, trend: 'NET LONG', dir: 'up' },
      { name: 'DII', pct: 11.0, trend: 'NET LONG', dir: 'up' },
    ],
  });
  assert.ok(hosts.fdRatioBar.innerHTML.includes('color:#9585f8'));
  const oiHtml = hosts.fdOiRows.innerHTML;
  assert.ok(oiHtml.includes('background:#9585f8') && oiHtml.includes('background:#F4B740'));
});

check('FII/DII renderers still show ordinary values unchanged', () => {
  const { context, hosts } = loadFiiDii();
  context.fdRenderOI([{ name: 'FII', pct: 50, colorVar: '--green', trend: '+1.2%', dir: 'up' }]);
  assert.ok(hosts.fdOiRows.innerHTML.includes('>FII<'));
  assert.ok(hosts.fdOiRows.innerHTML.includes('fd-up'));
  assert.ok(hosts.fdOiRows.innerHTML.includes('+1.2%'));
});

// --- Other templates: guard against raw interpolations returning ---------
check('backend strings in algo-status and strategy picker are escaped', () => {
  const algo = read('Dashboard/algo-status.js');
  assert.ok(algo.includes('escapeHtml(guard.trip_reason)'));
  assert.ok(algo.includes("escapeHtml(status.symbol || '—')"));
  const renderer = read('Dashboard/chain/chain-dashboard-renderer.js');
  assert.ok(renderer.includes("escapeHtml(s.name || ('Strategy ' + (i + 1)))"));
});

// --- market-context timers: idempotent, stoppable, hidden-tab aware -------
function loadMarketContext(window, intervals) {
  const listeners = window.__listeners || (window.__listeners = []);
  const document = {
    hidden: false,
    getElementById: () => null,
    querySelector: () => null,
    addEventListener(type, fn) { listeners.push(['document', type, fn]); },
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l[0] === 'document' && l[1] === type && l[2] === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  window.addEventListener = (type, fn) => listeners.push(['window', type, fn]);
  window.removeEventListener = (type, fn) => {
    const i = listeners.findIndex((l) => l[0] === 'window' && l[1] === type && l[2] === fn);
    if (i >= 0) listeners.splice(i, 1);
  };
  const context = vm.createContext({
    window, document, console,
    setInterval(fn, ms) { const id = intervals.nextId++; intervals.live.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.live.delete(id); },
    fetch: async () => ({ ok: false }),
    escapeHtml: (v) => String(v),
  });
  vm.runInContext(read('Dashboard/chain/market-context.js'), context);
  return { context, listeners };
}

check('market-context timers do not stack when the module loads twice', () => {
  const window = {};
  const intervals = { live: new Map(), nextId: 1 };
  const first = loadMarketContext(window, intervals);
  assert.equal(intervals.live.size, 2, 'expected two pollers after first load');
  loadMarketContext(window, intervals);
  assert.equal(intervals.live.size, 2, 'second load must replace, not add');
  assert.equal(
    first.listeners.filter((l) => l[1] === 'pagehide').length, 1,
    'pagehide handler should be registered once');
});

check('market-context timers stop on pagehide and resume from the page cache', () => {
  const window = {};
  const intervals = { live: new Map(), nextId: 1 };
  const { listeners } = loadMarketContext(window, intervals);
  const pagehide = listeners.find((l) => l[1] === 'pagehide')[2];
  const pageshow = listeners.find((l) => l[1] === 'pageshow')[2];
  pagehide();
  assert.equal(intervals.live.size, 0, 'pollers must stop on pagehide');
  pageshow({ persisted: false });
  assert.equal(intervals.live.size, 0, 'a fresh load handles its own start');
  pageshow({ persisted: true });
  assert.equal(intervals.live.size, 2, 'bfcache restore restarts both pollers');
});

check('broker-health poll is 5 s and skips hidden tabs', () => {
  const window = {};
  const intervals = { live: new Map(), nextId: 1 };
  loadMarketContext(window, intervals);
  const periods = [...intervals.live.values()].map((t) => t.ms).sort((a, b) => a - b);
  assert.deepEqual(periods, [5000, 30000]);
  const src = read('Dashboard/chain/market-context.js');
  assert.ok(/document\.hidden \|\| timers\.statusInFlight/.test(src));
});

check('renderIndexTicker escapes symbol markup and avoids inline JS string interpolation', () => {
  const window = {};
  const intervals = { live: new Map(), nextId: 1 };
  const { context } = loadMarketContext(window, intervals);
  Object.assign(context, formattersMod);
  context.requestAnimationFrame = () => {};
  context.isFuturesReferenceVisible = () => false;
  const html = context.renderIndexTicker({
    symbol: 'NIFTY',
    allIndices: [{ BackendSymbol: "BAD'\"<img>", Symbol: PAYLOAD, 'Last Price': 100, '% Change': 1.2 }],
  });
  assert.ok(!html.includes('<img'), 'raw <img> reached index ticker markup');
  assert.ok(!html.includes("switchActiveIndex('BAD") && !html.includes("openEquityTickerChart('BAD"), 'symbol must not interpolate into inline JS string');
  assert.ok(html.includes('openEquityTickerChart(this.dataset.indexSymbol,'));
  const filteredHtml = context.renderIndexTicker({
    symbol: 'NIFTY',
    allIndices: [
      { BackendSymbol: 'BANKNIFTY', Symbol: 'BANKNIFTY', 'Last Price': 52000, '% Change': 0.5 },
      { BackendSymbol: 'SENSEX', Symbol: 'SENSEX', 'Last Price': 80000, '% Change': 0.2 },
      { BackendSymbol: 'FINNIFTY', Symbol: 'FINNIFTY', 'Last Price': 24000, '% Change': 0.3 },
      { BackendSymbol: 'BANKEX', Symbol: 'BANKEX', 'Last Price': 58000, '% Change': 0.1 },
      { BackendSymbol: 'SENSEX50', Symbol: 'S&P BSE SENSEX 50', 'Last Price': 26000, '% Change': 0.1 },
    ],
  });
  assert.ok(filteredHtml.includes('data-index-symbol="SENSEX"'), 'SENSEX pill must remain fixed in equity ticker');
  assert.ok(filteredHtml.includes('data-index-symbol="BANKNIFTY"') && !filteredHtml.includes('data-index-symbol="FINNIFTY"'), 'equity ticker shows a single selected NSE index pill');
  assert.ok(['BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'].every((k) => filteredHtml.includes(`value="${k}"`)), 'NSE index selector must include non-active NSE indices');
  assert.ok(filteredHtml.includes('data-benchmark="DOW"') && !filteredHtml.includes('data-benchmark="DAX"'), 'equity ticker shows a single selected world index pill');
  assert.ok(filteredHtml.includes('data-benchmark="USDINR"') && !filteredHtml.includes('data-benchmark="DXY"'), 'equity ticker shows a single selected FX/DXY pill');
  assert.ok(['DOW', 'SPX', 'NASDAQ', 'DAX', 'FTSE', 'CAC', 'SX5E', 'NIKKEI', 'HSI'].every((k) => filteredHtml.includes(`value="${k}"`)), 'world index selector must include all major indices');
  assert.ok(['DXY', 'USDINR', 'EURINR', 'GBPINR', 'JPYINR', 'AUDINR', 'CADINR', 'CHFINR', 'SGDINR'].every((k) => filteredHtml.includes(`value="${k}"`)), 'FX selector must include Dollar Index and all INR spot rates');
  context.setNseIndexPin('FINNIFTY');
  context.setWorldIndexPin('DAX');
  context.setFxBenchmarkPin('DXY');
  const pinnedDaxDxyHtml = context.renderIndexTicker({
    symbol: 'BANKNIFTY',
    allIndices: [
      { BackendSymbol: 'SENSEX', Symbol: 'SENSEX', 'Last Price': 80000, '% Change': 0.2 },
      { BackendSymbol: 'FINNIFTY', Symbol: 'FINNIFTY', 'Last Price': 24000, '% Change': 0.3 },
    ],
  });
  assert.ok(pinnedDaxDxyHtml.includes('data-index-symbol="SENSEX"') && pinnedDaxDxyHtml.includes('data-index-symbol="FINNIFTY"') && !pinnedDaxDxyHtml.includes('data-index-symbol="BANKNIFTY"') && pinnedDaxDxyHtml.includes('data-benchmark="DAX"') && pinnedDaxDxyHtml.includes('data-benchmark="DXY"') && !pinnedDaxDxyHtml.includes('data-benchmark="DOW"') && !pinnedDaxDxyHtml.includes('data-benchmark="USDINR"'), 'selecting FINNIFTY, DAX, and DXY replaces only their respective NSE, world index, and FX slots while keeping SENSEX fixed');
  context.window._globalBenchmarks = { WTI: { price: 87.5 }, DAX: { price: 25973.9, change: 101.5, change_pct: 0.39 } };
  const commodityWithDaxHtml = context.renderIndexTicker({ symbol: 'CRUDEOIL', allIndices: [] });
  assert.ok(commodityWithDaxHtml.includes('data-benchmark="WTI"') && commodityWithDaxHtml.includes('data-benchmark="BRENT"') && commodityWithDaxHtml.includes('data-benchmark="DAX"') && !commodityWithDaxHtml.includes('data-benchmark="DOW"'), 'shared ticker keeps pinned commodity benchmarks and shows only the selected world index');
  delete context.window._globalBenchmarks;
  context.setNseIndexPin('BANKNIFTY');
  context.setWorldIndexPin('DOW');
  context.setFxBenchmarkPin('USDINR');
  assert.ok(!filteredHtml.includes('BANKEX'), 'BANKEX must be omitted from equity ticker');
  assert.ok(!filteredHtml.includes('SENSEX50') && !filteredHtml.includes('SENSEX 50'), 'SENSEX50 must be omitted from equity ticker');
  const navCss = read('styles/navigation.css');
  assert.match(navCss, /\.index-ticker\{[^}]*flex-wrap:nowrap/, 'index ticker must keep its carousel on one compact line');
  assert.ok(filteredHtml.includes('Previous tickers') && filteredHtml.includes('Next tickers') && filteredHtml.includes('ticker-page-item'), 'ticker carousel must page through pairs of visible ticker controls');
});

check('algo-status renders Auto-trade feed and escapes dynamic fields', () => {
  const algoSrc = read('Dashboard/algo-status.js');
  assert.ok(algoSrc.includes('return banner + rowsHtml + guardDetail + execDetail + historyDetail + caps;'));
  const context = vm.createContext({
    window: { addEventListener() {} },
    document: { addEventListener() {}, getElementById: () => null },
    escapeHtml: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    ptEscAttr: (v) => context.escapeHtml(v),
    _reconClearKillToast: () => {},
  });
  vm.runInContext(algoSrc, context);
  const html = context.buildAlgoStatusHtml({
    symbol: PAYLOAD,
    liveTradingEnabled: false,
    killSwitchActive: true,
    accountGuard: { trip_reason: PAYLOAD, consecutive_drawdowns: 1, max_consecutive_drawdowns: 3 },
    autoExecutor: {
      enabled: true,
      history: [{ ts: Date.now() / 1000, symbol: PAYLOAD, side: 'BUY', strike: 25000, instrument_type: 'CE', qty_lots: 1, status: 'rejected', reason: PAYLOAD }],
    },
  });
  assert.ok(html.includes('Auto-trade feed'), 'historyDetail section must be rendered');
  assert.ok(!html.includes('<img'), 'raw <img> reached algo-status markup');
});

check('DataService file-load and refresh methods avoid removed Phase 6 globals', () => {
  const ds = read('shared/services/data-service.js');
  for (const removed of ['_timerMins', '_fsaHandle', '_legacyFile', '_autoRefreshTimer', '_countdownTimer']) {
    assert.ok(!ds.includes(removed), `data-service.js must not reference removed global ${removed}`);
  }
});

check('live symbol changes render the parsed WebSocket payload directly', () => {
  const ds = read('shared/services/data-service.js');
  assert.ok(ds.includes('this.renderPayload(AppState.wsState)'));
  assert.ok(!ds.includes('parseAndRender(JSON.stringify(AppState.wsState))'));
  assert.ok(ds.includes('renderPayload(d)'));
});

check('collapsed analytics cards skip template construction until opened', () => {
  const renderer = read('Dashboard/chain/chain-analytics-renderer.js');
  for (const id of ['volatility-card', 'probability-card', 'scenario-analysis-card', 'advanced-analytics-card']) {
    assert.ok(renderer.includes(`'${id}': () =>`), `${id} must have a lazy render builder`);
  }
  assert.equal((renderer.match(/shouldSkip: \(el\) => !el\.open/g) || []).length, 4);
  assert.ok(renderer.includes("document.addEventListener('toggle'"));
});

check('Option Snapshot hot headlines patch their text nodes on each tick', () => {
  const template = read('Dashboard/chain/chain-template.js');
  const renderer = read('Dashboard/chain/chain-analytics-renderer.js');
  const oiFlow = read('Dashboard/oi-flow-view.js');
  for (const marker of [
    'data-live-chain-pcr', 'data-live-chain-net-oi',
    'data-live-chain-pcr-change', 'data-live-chain-net-chg-oi',
  ]) {
    assert.ok(template.includes(marker), `${marker} must be present in the snapshot markup`);
  }
  for (const marker of ['data-live-capital-flow', 'data-capital-flow-available']) {
    assert.ok(oiFlow.includes(marker), `${marker} must be present in the Capital Flow markup`);
  }
  assert.ok(renderer.includes('function patchChainSummaryHeadlines'));
  assert.ok(renderer.includes('const summaryChain = chainSummaryVisible ? getFilteredChainForRange(_data, _summaryRange) : null;'));
  assert.ok(renderer.includes('patchChainSummaryHeadlines(chainSummaryCard, summaryChain)'));
  assert.ok(renderer.includes('getCapitalFlowSnapshotSummary(chain, _data)'));
});

check('opening Option Snapshot details refreshes their bodies immediately', () => {
  const renderer = read('Dashboard/chain/chain-analytics-renderer.js');
  assert.ok(renderer.includes('function _syncOpenSnapshotCardBodies(container, d, chainInput = null)'));
  assert.ok(renderer.includes("document.addEventListener('toggle'"));
  assert.ok(renderer.includes('_syncOpenSnapshotCardBodies(summaryCard, _data)'));
});

check('gen_html.mjs replaces every bundled CSS and JS tag from DashboardPro.html', () => {
  const html = read('Dashboard/DashboardPro.html');
  const gen = read('gen_html.mjs');
  const cssBlock = gen.match(/cssBlock:\s*(\/[\s\S]*?\/),/)[1];
  const jsBlock = gen.match(/jsBlock:\s*(\/[\s\S]*?\/),/)[1];
  const cssRegex = eval(cssBlock);
  const jsRegex = eval(jsBlock);
  const out = html
    .replace(cssRegex, '<link rel="stylesheet" href="dashboard.bundle.css">')
    .replace(jsRegex, '<script defer src="dashboard.bundle.1.js"></script><script defer src="dashboard.bundle.2.js"></script>');
  assert.ok(!out.includes('../styles/'), 'no unbundled stylesheet links may remain in generated HTML');
  assert.ok(!out.includes('commodity-prices.js'), 'no unbundled local script tags may remain in generated HTML');
  assert.ok(out.includes('<title>Qderiv SFatima</title>'), 'page title must survive CSS bundle replacement');
});

console.log(`\n${passed}/${total} HTML-escaping and timer contract checks passed.`);
if (process.exitCode) process.exit(process.exitCode);
