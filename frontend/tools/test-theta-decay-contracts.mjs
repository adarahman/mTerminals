import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(
  path.join(root, 'Dashboard/chain/chain-greeks.js'),
  'utf8',
);
const rendererSource = fs.readFileSync(
  path.join(root, 'Dashboard/chain/chain-dashboard-renderer.js'),
  'utf8',
);
const templateSource = fs.readFileSync(
  path.join(root, 'Dashboard/chain/chain-template.js'),
  'utf8',
);

function createHarness() {
  let now = 100000;
  const feedState = {
    status: 'LIVE',
    quality: 'FULL',
    pipelineDelayed: false,
    lastMessageAt: now,
  };
  const context = {
    window: {
      AppState: { feedState },
    },
    Config: { ws: { staleAfterMs: 30000 } },
    Date: { now: () => now },
    ChainView: function ChainView() {},
    computeNetGEX: () => 0,
    computeGammaFlip: () => null,
    fmtI: (value) => String(value),
    fmtN: (value, digits) => Number(value).toFixed(digits),
    resolveEquitySpotDisplay: (data) => ({
      spotChange: data.spotChange,
      spotChgPct: data.spotChgPct,
    }),
    getVisibleRangeGreeks: (data) => data.greeks || [],
    activeAtm: (data) => data.atm,
    escapeHtml: (value) => String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]),
  };
  vm.runInNewContext(source, context, { filename: 'chain-greeks.js' });
  vm.runInNewContext(rendererSource, context, { filename: 'chain-dashboard-renderer.js' });
  vm.runInNewContext(templateSource, context, { filename: 'chain-template.js' });

  const greek = { strike: 100, cTheta: -1, pTheta: -1 };
  const row = {
    strike: 100,
    ceBid: 9,
    ceAsk: 11,
    peBid: 19,
    peAsk: 21,
    ceLTP: 10,
    peLTP: 20,
  };
  const data = {
    symbol: 'TEST',
    expiry: '20-Nov-2026',
    chain: [row],
    greeks: [greek],
    atm: 100,
    spotChange: 1,
    spotChgPct: 0.1,
  };
  const metric = (greeks = [greek]) =>
    context.getThetaDecayMetric(greeks, 100, data);
  const renderChips = () => new context.ChainView()._buildGlanceChipsHtml(data);
  const setSnapshot = (timestamp) => {
    now = timestamp;
    feedState.lastMessageAt = timestamp;
  };
  return { data, feedState, greek, metric, renderChips, row, setSnapshot };
}

const baseline = createHarness();
const baselineMetric = baseline.metric();
assert.equal(baselineMetric.available, true);
assert.equal(baselineMetric.thetaPct.toFixed(1), '6.7');
assert.equal(baselineMetric.premiumBasis, 'mid-price');
const baselineChipsHtml = baseline.renderChips();
assert.match(baselineChipsHtml, /6\.7%\/day · fast decay/);
assert.match(baselineChipsHtml, /glance-chip--caution/,
  'glance chips should flag caution while modeled decay exceeds the fast-decay threshold');

const normalDecay = createHarness();
normalDecay.greek.cTheta = -0.3;
normalDecay.greek.pTheta = -0.3;
const normalChipsHtml = normalDecay.renderChips();
assert.doesNotMatch(normalChipsHtml, /glance-chip--caution/,
  'glance chips should not flag caution below the fast-decay threshold');
assert.doesNotMatch(normalChipsHtml, /fast decay/,
  'glance chips should not label normal modeled decay as fast');

const fallback = createHarness();
fallback.row.ceBid = 0;
fallback.row.ceAsk = 0;
fallback.row.peBid = 0;
fallback.row.peAsk = 0;
assert.equal(fallback.metric().premiumBasis, 'LTP proxy (mid-price unavailable)');

const trend = createHarness();
trend.setSnapshot(100000);
trend.metric();
trend.row.ceBid = 9;
trend.row.ceAsk = 11;
trend.row.peBid = 18.5;
trend.row.peAsk = 20.5;
trend.setSnapshot(103000);
trend.metric();
trend.row.peBid = 18;
trend.row.peAsk = 20;
trend.setSnapshot(106000);
const trendMetric = trend.metric();
assert.equal(trendMetric.rising, true);
const trendRepeatMetric = trend.metric();
assert.equal(trendRepeatMetric.rising, true);

const stale = createHarness();
stale.feedState.status = 'STALE';
const staleMetric = stale.metric();
assert.equal(staleMetric.available, false);
assert.match(staleMetric.reason, /Live market snapshot is unavailable or stale/);
assert.doesNotMatch(stale.renderChips(), /<span>Theta<\/span>/,
  'glance chips must omit the Theta chip when the live snapshot is stale');

const missingGreek = createHarness();
missingGreek.greek.cTheta = null;
const missingMetric = missingGreek.metric();
assert.equal(missingMetric.available, false);
assert.match(missingMetric.reason, /ATM call\/put theta is unavailable/);

console.log('PASS  theta decay metric, live-state gates, LTP fallback and trend');
