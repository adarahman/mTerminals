import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const miniChart = fs.readFileSync(
  path.join(root, 'Dashboard/chain/chain-mini-chart.js'), 'utf8');

const checks = [
  ['mini chart maps 3m, 5m, 30m, and 2h intervals accurately', miniChart.includes("'3m': 3 * 60 * 1000") && miniChart.includes("'5m': 5 * 60 * 1000") && miniChart.includes("'30m': 30 * 60 * 1000") && miniChart.includes("'2h': 2 * 60 * 60 * 1000")],
  ['live ticks use a fixed interval bucket timestamp', miniChart.includes('bucketStart = Math.floor(Date.now() / intervalMs) * intervalMs')],
  ['ticks inside the active bucket update the candle in place', miniChart.includes('last.t === bucketStart') && miniChart.includes('last.c = spotNum')],
  ['a new candle is appended only after the bucket advances', miniChart.includes('last.t < bucketStart')],
  ['mini chart renders 5M/15M/1H/1D timeframe switch pills matching non-F&O', miniChart.includes("['5m', '15m', '1h', '1d']") && miniChart.includes('eqs-chart-tf-group') && miniChart.includes('data-mini-range=') && miniChart.includes('setMiniChartRange(')],
  ['mini chart timeframe switch clears windowKey and stays out of modal click trigger', miniChart.includes('windowKey = null') && miniChart.includes('.eqs-chart-tf-group')],
  ['mini chart exposes Expected Move (straddle / 1σ IV) overlay levels', miniChart.includes('function resolveExpectedMove(') && miniChart.includes('emUpper:') && miniChart.includes('emLower:')],
  ['mini chart provides symmetric ±% price frame toggle (Auto, ±1%, ±2%, ±5%)', miniChart.includes('setMiniChartPriceFrame') && !miniChart.includes('±0.5%') && miniChart.includes('±1%') && miniChart.includes('±2%') && miniChart.includes('±5%')],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} mini-chart interval checks passed.`);
