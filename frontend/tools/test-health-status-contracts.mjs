import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';
import * as formattersMod from '../shared/modules/formatters.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const dataService = read('shared/services/data-service.js');
const template = read('Dashboard/chain/chain-template.js');
const marketContext = read('Dashboard/chain/market-context.js');
const styles = read('styles/navigation.css');
const httpAppPy = read('../src/server/http_app.py');
const healthPy = read('../src/server/health.py');
const cliArgs = read('../src/server/cli_args.py');

const checks = [
  ['backend exposes health route', httpAppPy.includes('add_get("/health", routes.health)')],
  ['health covers transport and market freshness', healthPy.includes('"websocket"') && healthPy.includes('"marketFeed"') && healthPy.includes('ageSeconds')],
  ['health reports delayed analytics separately', healthPy.includes('"analyticsPipeline"') && cliArgs.includes('pipeline-timeout-seconds')],
  ['dashboard keeps analytics delay separate from market status', dataService.includes("messageType === 'pipelineStatus'") && dataService.includes('Pipeline health is supplementary')],
  ['analytics delay does not flash in the visible Feed reason', dataService.includes("reason: prev.reason === prev.pipelineReason ? '' : prev.reason") && dataService.includes('pipelineDetail')],
  ['dashboard renders a visible feed status', template.includes('id="feed-status-pill"') && template.includes('class="feed-row"')],
  ['data-source dropdown sits below the feed status', template.includes('feed-status-pill" id="feed-status-pill"') && template.includes('id="dataSourceSelect"')],
  ['provider indicative quotes still refresh the picker', template.includes('patchProviderIndicativeQuotes') && template.includes('indicativePrice') && dataService.includes("messageType === 'providerIndicativeQuotes'")],
  ['futures reference disappears at 15:15 IST', marketContext.includes("timeZone: 'Asia/Kolkata'") && marketContext.includes('minute < 15') && marketContext.includes('isFuturesReferenceVisible') && template.includes('isFuturesReferenceVisible()') && /setInterval\(\(\) => \{[^}]*refreshFuturesReferenceVisibility\(\);[^}]*\}, 30000\)/.test(marketContext)],
  ['CAS price renders in normal #topbar-spot with no separate badge', !template.includes('id="cas-indicative-badge"') && marketContext.includes('resolveEquitySpotDisplay') && template.includes('resolveEquitySpotDisplay(d)')],
  ['provider status is a tiny borderless readout', styles.includes('.data-source-status-pill') && styles.includes('border:0;background:transparent;padding:0')],
  ['feed capsule has stable two-column rows', styles.includes('.feed-row{display:grid;grid-template-columns:1fr auto') && styles.includes('.feed-health-pill{min-width:150px;}')],
  ['feed capsule keeps its reserved height', styles.includes('min-height:58px')],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}

// Behavioral checks for CAS price display in #topbar-spot (same place as normal price)
{
  const context = vm.createContext({
    window: {
      dashboardInstrumentMode: 'equity',
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false }),
    },
    document: {
      hidden: false,
      getElementById: () => null,
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame() {},
    setInterval: () => 1,
    clearInterval() {},
    console,
    isBearBias: () => false,
    renderIndexTicker: () => '',
    isFuturesReferenceVisible: () => true,
  });
  context.window.window = context.window;
  Object.assign(context, formattersMod);
  vm.runInContext(read('Dashboard/chain/market-context.js'), context);
  vm.runInContext(`function ChainView() {}`, context);
  vm.runInContext(read('Dashboard/chain/chain-template.js'), context);
  vm.runInContext(`${read('shared/stores/market-store.js')}\nthis.MarketStore = MarketStore;`, context);

  const view = new context.ChainView();
  view.renderSymbolOptions = () => '';
  view.renderDataSourceOptions = () => '';

  const casHtml = view.renderTopBarHtml({
    symbol: 'NIFTY',
    spot: 25838,
    spotChange: 0,
    spotChgPct: 0,
    future: 25838,
    futureChgPct: 0.2,
    basis: 0,
    lotSize: 65,
    casIndicative: { status: 'live', value: 25741.5, change: 93, chgPct: 0.36, source: 'SMARTAPI CAS indicative', asOf: '2026-12-04T15:24:05+05:30' },
  });
  const casOk = casHtml.includes('id="topbar-spot"')
    && casHtml.includes('25,741.50')
    && !casHtml.includes('25,838.00</span>')
    && !casHtml.includes('cas-indicative-badge')
    && casHtml.includes('+93')
    && casHtml.includes('0.36%');
  console.log(`${casOk ? 'PASS' : 'FAIL'}  CAS price renders inside #topbar-spot with no separate badge`);
  if (!casOk) failed++;

  const normalHtml = view.renderTopBarHtml({
    symbol: 'NIFTY',
    spot: 25700,
    spotChange: 50,
    spotChgPct: 0.2,
    future: 25750,
    futureChgPct: 0.25,
    basis: 50,
    lotSize: 65,
    casIndicative: { status: 'unavailable', reason: 'outside_cas_window', value: null },
  });
  const normalOk = normalHtml.includes('25,700.00') && !normalHtml.includes('cas-indicative-badge');
  console.log(`${normalOk ? 'PASS' : 'FAIL'}  normal price renders inside #topbar-spot outside CAS window`);
  if (!normalOk) failed++;

  const store = new context.MarketStore();
  store.ingest({
    type: 'full',
    version: 1,
    payload: {
      symbol: 'NIFTY',
      spot: 25838,
      casIndicative: { status: 'live', value: 25741.5, source: 'SMARTAPI CAS indicative' },
    },
  });
  store.ingest({
    type: 'delta',
    baseVersion: 1,
    payload: { spot: 25749.25, spotChange: 100.75, spotChgPct: 0.39 },
  });
  const deltaOk = store.state.casIndicative.value === 25749.25 && store.state.casIndicative.chgPct === 0.39;
  console.log(`${deltaOk ? 'PASS' : 'FAIL'}  delta WS spot ticks update live broker CAS price`);
  if (!deltaOk) failed++;
}

if (failed) process.exit(1);
console.log(`\n${checks.length + 3}/${checks.length + 3} health/feed-status checks passed.`);
