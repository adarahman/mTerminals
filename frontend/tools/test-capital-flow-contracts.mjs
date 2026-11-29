import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const flow = read('Dashboard/oi-flow-view.js');
const chainTemplate = read('Dashboard/chain/chain-template.js');
const dashboardRenderer = read('Dashboard/chain/chain-dashboard-renderer.js');
const strike = read('Dashboard/strike-detail-report-view.js');
const exec = read('Dashboard/exec-view.js');
const backend = read('../src/application/dashboard/serializer.py');
const capital = read('../src/oi/capital_metrics.py');
const panelsCss = read('styles/panels.css');
const layoutCss = read('styles/layout.css');

const checks = [
  ['Option Chain and OI Flow actions live in the Option Snapshot header', chainTemplate.includes('class="oi-snap-center-actions"') && chainTemplate.includes("nativeChartMode='chg';openOIDashboardModal()") && !dashboardRenderer.includes('data-market-key="oi-flow"') && !dashboardRenderer.includes('data-market-key="option-chain"')],
  ['flow is explicitly day-session scope', flow.includes('Day-session ΔOI × LTP · visible range')],
  ['flow and concentration remain separate', flow.includes('capital-flow-section') && exec.includes('Capital Concentration')],
  ['Option Snapshot presents OI, Chg OI, and Capital Flow in a three-card row', chainTemplate.includes('buildCapitalFlowSnapshotHtml(chain,d,disclosureState.oiSummary)') && panelsCss.includes('.oi-snap-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))')],
  ['Capital Context sits below Snapshot flow totals with hover descriptions', flow.includes('capital-context-mini') && flow.includes("'positioned premium'") && flow.includes("'session activity'") && flow.includes("'exposure scale, not cash deployed'")],
  ['Capital Flow is removed as a Market subtab', !dashboardRenderer.includes('data-market-key="capital"') && !dashboardRenderer.includes('data-market-segment="capital"')],
  ['Institutional Crux, Capital Concentration, and Smart Money use a three-column grid', dashboardRenderer.includes('class="institutional-research-grid"') && dashboardRenderer.includes('buildInstitutionalActivitySummaryCard(d)') && dashboardRenderer.includes('buildCapitalConcentrationCard(d)') && dashboardRenderer.includes('this.buildProbabilityHtml(d)') && layoutCss.includes('.institutional-research-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))') && exec.includes('<details class="oic-ledger-wrap">') && exec.includes('<button type="button" class="oic-action oic-ledger-report" onclick="event.preventDefault();event.stopPropagation();openInstitutionalStrikeReportModal()"') && !exec.includes('<details class="oic-ledger-wrap" open')],
  ['Stage-1 foundation is visible', ['Premium locked','Premium turnover','Gross strike notional'].every((x) => flow.includes(x))],
  ['large values use lakh-crore scaling', flow.includes("a>=1e12") && flow.includes("lakh Cr")],
  ['gross notional is distinguished from deployed premium', flow.includes('Gross strike notional') && flow.includes('not cash deployed')],
  ['flow interpretation avoids transaction claims', flow.includes('not proof of fresh buying') && flow.includes('not proof of fresh writing')],
  ['day-session flow is separated from intraday velocity', flow.includes('Capital Flow is day-session') && flow.includes('separate intraday velocity')],
  ['visible concentration context is provided', flow.includes('holds ${fmtN(topCapitalPct,1)}% of visible premium locked')],
  ['per-strike premium share is shown in the concentration table', exec.includes('capital-concentration-share') && exec.includes('s.capitalLocked/totalCapital*100') && exec.includes('Premium locked')],
  ['wall strikes are labeled in the concentration rows with side colors', exec.includes('capital-concentration-wall-label ce') && exec.includes('capital-concentration-wall-label pe') && panelsCss.includes('.capital-concentration-row.ce-wall>.strike-link') && panelsCss.includes('.capital-concentration-row.pe-wall>.strike-link') && !exec.includes('capital-wall-owner')],
  ['print layout keeps Capital Flow together', panelsCss.includes('@media print') && panelsCss.includes('break-inside:avoid-page')],
  ['monetary units and lot contract are visible', flow.includes('OI is already lot-scaled') && flow.includes('turnover alone converts raw volume contracts')],
  ['Stage-2 units and availability are qualified', strike.includes('Stage-2 exposures require verified live Greeks') && strike.includes('Delta spot-notional')],
  ['nullable Stage-2 values cross JSON boundary', backend.includes('"netGammaExposureCapital": _nullable_r') && backend.includes('"netDeltaExposureCapital": _nullable_r')],
  ['missing Greeks are masked canonically', capital.includes('ce_greeks_valid') && capital.includes('.where(ce_greeks_valid)')],
  ['only raw volume receives lot-size conversion', capital.includes('out["ce_volume"] * lot_size * out["ce_ltp"]') && !capital.includes('out["ce_oi"] * lot_size')],
  ['FII/DII is labeled cash market', exec.includes('FII / DII Cash Flow') && exec.includes('Cash market')],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} Capital Flow contracts passed.`);
