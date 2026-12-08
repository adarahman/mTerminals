import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as modules from '../shared/modules/index.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const pureFiles = [
  'shared/modules/logger.mjs',
  'shared/modules/event-bus.mjs',
  'shared/modules/formatters.mjs',
  'shared/modules/dom-utils.mjs',
  'shared/modules/metrics.mjs',
  'shared/modules/smart-money.mjs',
  'shared/modules/market-structure.mjs',
  'shared/modules/dashboard-thresholds.mjs',
  'shared/modules/range-tabs.mjs',
  'shared/modules/index.mjs',
];

for (const file of pureFiles) {
  const src = read(file);
  assert.ok(!/\bwindow\.[a-zA-Z0-9_]+\s*=/.test(src), `${file} must use explicit ES exports instead of mutating window.* globals`);
  assert.match(src, /\bexport\s+/, `${file} must declare ES module exports`);
}

for (const legacyFile of [
  'shared/logger.js',
  'shared/utils/event-bus.js',
  'shared/utils/formatters.js',
  'shared/utils/dom-utils.js',
  'Dashboard/chain/metrics.js',
  'engines/smart-money.js',
  'engines/market-structure.js',
  'Dashboard/dashboard-thresholds.js',
  'Dashboard/range-tabs.js',
]) {
  assert.ok(!fs.existsSync(path.join(root, legacyFile)), `${legacyFile} should remain removed once migrated to shared/modules`);
}

const bus = new modules.EventBus();
let busSeen = null;
const unsub = bus.on('ping', (p) => { busSeen = p; });
bus.emit('ping', 42);
assert.equal(busSeen, 42);
unsub();
bus.emit('ping', 99);
assert.equal(busSeen, 42);
assert.equal(modules.INST_THRESHOLDS.near.oiMult, 1.75);
assert.equal(modules.CHAIN_RANGE_FALLBACK, 5);
assert.ok(modules.buildRangeSelectOptionsHtml(10).includes('<option value="10" selected>'));

const dashboardJs = read('Dashboard/dashboard.js');
for (const retiredShim of ["'_wsReconnectTimer'", "'_pcrVisible'", "'_selectedExpiry'"]) {
  assert.ok(!dashboardJs.includes(retiredShim), `${retiredShim} shim should remain retired from dashboard.js`);
}

assert.equal(modules.escapeHtml('<b title="x">\'&'), '&lt;b title=&quot;x&quot;&gt;&#39;&amp;');
assert.equal(modules.fmtCrLK(12_500_000), '1.25Cr');
assert.equal(modules.fmtN(12.345, 2), '12.35');
assert.deepEqual(
  modules.smartMoneyBadge(true, true, 500, 10_000, 1.5, { volRatioMax: 2 }),
  { dot: '🟢', label: 'ACC', color: 'var(--green)' },
);
assert.equal(modules.instBandFor(25_200, 25_000, 50), 'near');
assert.equal(modules.computeNetGEX([{ netGEX: 2.5 }, { netGEX: -1.0 }]), 1.5);
assert.deepEqual(
  modules.computeRangeChainTotals([{ ceOI: 200, peOI: 300 }, { ceOI: 300, peOI: 700 }]),
  { totalCe: 500, totalPe: 1000, pcr: 2 },
);

const buildSrc = read('build.mjs');
assert.ok(buildSrc.includes('shared/modules/core-bridge.mjs'), 'build.mjs must bundle the ES module core bridge');
assert.ok(buildSrc.includes('shared/modules/legacy-bridge.mjs'), 'build.mjs must bundle the ES module legacy bridge');

console.log('PASS  pure helper modules use explicit ES exports without window.* writes');
console.log('PASS  superseded classic copies removed with single source of truth');
console.log('PASS  retired unused window shims (_wsReconnectTimer, _pcrVisible, _selectedExpiry)');
console.log('PASS  ES module exports compute formatters, classifiers, thresholds, range tabs, and bus cleanly');
console.log('\n4/4 ES module boundary checks passed.');
