import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const sync = read('Dashboard/chain/chain-controls.js');
const template = read('Dashboard/chain/chain-template.js');
const commodityPrices = read('Dashboard/commodity-prices.js');
const dashboardHtml = read('Dashboard/DashboardPro.html');
const styles = read('styles/panels.css');
const commodityStyles = read('styles/commodity-prices.css');
const paperStyles = read('styles/paper-trading.css');
const modalManager = read('Dashboard/modal-manager.js');
const orderEntry = read('Dashboard/order-entry.js');
const build = read('build.mjs');
const spec = read('../docs/01_Product_Architecture/PDS-02_Option_Chain.md');
const rangeTabs = read('shared/modules/range-tabs.mjs');
const chainView = read('Dashboard/chain/chain-view.js');
const chainDepth = read('Dashboard/chain/chain-depth.js');
const denseRenderer = read('Dashboard/chain/chain-dense-renderer.js');
const dataService = read('shared/services/data-service.js');
const analyticsRenderer = read('Dashboard/chain/chain-analytics-renderer.js');
const dashboardRenderer = read('Dashboard/chain/chain-dashboard-renderer.js');
const server = read('../src/server/cli_args.py');

const checks = [
  ['standalone Option Chain page is not built', !build.includes('OptionChain/option-chain.html')],
  ['strike navigation stays in dashboard', sync.includes('openStrikeDetailReportModal(n)') && !sync.includes('window.open(')],
  ['chain header no longer advertises a duplicate full page', !template.includes('Open full option chain')],
  ['snapshot header centers Option Chain and OI Flow actions beside range dropdown',
    template.includes('class="oi-snap-center-actions"') &&
    template.includes("onclick=\"app.ui.markMarketAction('option-chain');openOptionChainModal()\"") &&
    template.includes('aria-label="Open the full Option Chain"') &&
    template.includes("onclick=\"app.ui.markMarketAction('oi-flow');app.oiFlow.nativeChartMode='chg';openOIDashboardModal()\"") &&
    template.includes('data-summary-range-select') &&
    template.includes('buildRangeSelectOptionsHtml(_summaryRange)') &&
    template.includes('Option Chain <span aria-hidden="true">↗</span>') &&
    template.indexOf('class="oi-snap-center-actions"') <
      template.indexOf('class="oi-snap-header-actions"', template.indexOf('class="oi-snap-center-actions"')) &&
    sync.includes('openOptionChainModal')],
  ['Market subtabs do not duplicate Option Chain or OI Flow', !dashboardHtml.includes('id="oi-flow-open-btn"') && dashboardRenderer.includes('data-fno-tab="market"') && !template.includes('oi-snap-flow-link')],
  ['live ticks preserve an open range dropdown', analyticsRenderer.includes("document.activeElement.matches('[data-summary-range-select]')") && analyticsRenderer.includes("document.activeElement.matches('[data-option-chain-range-select]')") && analyticsRenderer.includes('return rangeSelectOpen ||')],
  ['metric views use a Price Chart-style context rail while All columns stays dense', dashboardHtml.includes('id="option-chain-focus-grid"') && dashboardHtml.includes('id="option-chain-context"') && modalManager.includes("chainLedgerView==='all'") && modalManager.includes("layout.classList.toggle('dense-all',allColumns)") && sync.includes('renderOptionChainContext(_data)') && styles.includes('.option-chain-focus-grid.dense-all .option-chain-context{display:none;}')],
  ['range selection releases the live-tick guard before recalculation', chainView.includes("el.matches('[data-option-chain-range-select]')") && chainView.includes('el.blur();') && chainView.indexOf('el.blur();') < chainView.indexOf('if(_data) _rerenderChainPanels();')],
  ['LTP cells restore Buy Sell quick order', template.includes("ptOpenQuickOrder(event") && template.includes('class="pt-ltp-click"') && template.includes('Buy or sell')],
  ['LTP chart shortcut has its own grid slot beside the price', template.includes('class="oc-ltp-chart-btn"') && styles.includes('.oc-ltp-cell{display:grid;grid-template-columns:16px minmax(0,1fr);column-gap:3px;align-items:start;min-width:0}') && styles.includes('.oc-ledger-table td.ltp .oc-ltp-cell:not(.commodity) > button{grid-column:2;min-width:0;width:auto;padding:2px 4px}') && styles.includes('.oc-ltp-chart-btn{grid-column:1;grid-row:1;align-self:start;')],
  ['LTP change displays available or derived percentage in parentheses', template.includes('const previousLtp = currentLtp - priceChange;') && template.includes('return (priceChange / previousLtp) * 100;') && template.includes('const percentValue = chgPct != null && Number.isFinite(Number(chgPct))') && template.includes("const percentSuffix = percentChange === 'Percent change unavailable' ? '' : ` (${percentChange})`;") && template.includes('title="${percentChange}">') && template.includes('${percentSuffix}</small>')],
  ['LTP cells show price and change without a third depth line', template.includes('<strong>${fmtN(ltp, 2)}</strong>${changeHtml}</button>') && !template.includes('oc-ltp-depth') && !template.includes('fmtBestAskLine') && !styles.includes('.oc-ledger-table td.ltp .oc-ltp-depth')],
  ['Depth views show only total bid and ask quantities', (() => {
    const formatterStart = template.indexOf('const fmtDepthCell = (row, side) => {');
    const formatterEnd = template.indexOf('const ceWallStrike =', formatterStart);
    const formatter = template.slice(formatterStart, formatterEnd);
    const boxStart = chainDepth.indexOf('RightPanelView.prototype.buildDepthBoxHtml =');
    const boxEnd = chainDepth.indexOf('RightPanelView.prototype.rpBar =', boxStart);
    const depthBox = chainDepth.slice(boxStart, boxEnd);
    return formatter.includes("row[p + 'TotalBidQty']") &&
      formatter.includes("row[p + 'TotalAskQty']") &&
      !formatter.includes("row[p + 'Bid']") &&
      !formatter.includes("row[p + 'Ask']") &&
      template.includes('Bid total / Ask total') &&
      depthBox.includes('depthRow.ce.totalBidQty != null') &&
      depthBox.includes('Bid ${formatTotal(totBid)}') &&
      depthBox.includes('Ask ${formatTotal(totAsk)}') &&
      !depthBox.includes('quoteLine') &&
      !depthBox.includes('depthRow.ce.bid') &&
      !depthBox.includes('depthRow.pe.ask') &&
      styles.includes('.oc-ledger-table[data-view="depth"] col:not(.c-strike):not(.c-depth),') &&
      styles.includes('.oc-ledger-table[data-view="depth"] th:not(.strike):not(.depth),') &&
      styles.includes('.oc-ledger-table[data-view="depth"] td:not(.strike):not(.depth){display:none;}') &&
      styles.includes('.oc-ledger-table[data-view="depth"] td.strike small,') &&
      styles.includes('.oc-ledger-table[data-view="depth"] .oc-strike-badges{display:none;}');
  })()],
  ['ATM strike is clearly framed by high-contrast vertical rails', styles.includes('.oc-ledger-row.atm td.strike{border-left:3px solid var(--warn);border-right:3px solid var(--warn);background:color-mix(in srgb,var(--warn) 8%,#171b24);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--warn) 40%,transparent)}') && styles.includes('.oc-ledger-row.atm td.strike button strong{color:var(--warn);font-weight:800}')],
  ['LTP Buy Sell popup stays visible above the chain modal', paperStyles.includes('z-index:calc(var(--z-modal) + 2)') && modalManager.includes("quickOrder.style.display = 'none'") && read('Dashboard/paper-trading-shared.js').includes("e.target.closest('.pt-ltp-click')")],
  ['Chain LTP popup opens offline from the displayed dashboard selection', orderEntry.includes('if(!pop) return;') && orderEntry.includes('const chainData = ptActiveChainContext();') && orderEntry.includes("return (typeof _data !== 'undefined' && _data && _data.symbol) ? _data : (AppState.wsState || {});") && !orderEntry.includes('if(!pop || !AppState.wsState) return;')],
  ['Chain LTP LIMIT input overrides the collapsed two-column field width', orderEntry.includes("priceInput.style.width = '100%'") && orderEntry.includes("priceInput.style.minWidth = '100%'") && orderEntry.includes("priceInput.style.flex = '1 1 100%'") && orderEntry.includes("priceRow.style.display = resolved === 'LIMIT' ? 'flex' : 'none'")],
  ['Greek view places Depth at the far left before IV', dashboardHtml.includes('data-chain-view="positioning"') && dashboardHtml.indexOf('data-chain-view="greeks"') < dashboardHtml.indexOf('data-chain-view="depth"') && dashboardHtml.indexOf('data-chain-view="depth"') < dashboardHtml.indexOf('data-chain-view="all"') && !dashboardHtml.includes('data-chain-view="activity"') && sync.includes("allowed.add('depth')") && template.indexOf('<th class="oc-metric depth">Depth') < template.indexOf('<th class="oc-metric activity positioning greeks">IV') && template.includes('<col class="c-depth"><col class="c-sig">') && template.indexOf('<td class="oc-metric depth">') < template.indexOf('<td class="oc-metric positioning signal">') && styles.includes('.oc-ledger-table[data-view="greeks"] .oc-metric:not(.greeks):not(.depth){display:none;}') && styles.includes('.oc-ledger-table[data-view="greeks"] .c-ltp{width:13%}') && styles.includes('.oc-ledger-table[data-view="greeks"] .c-depth{width:14%}') && styles.includes('.oc-ledger-table[data-view="greeks"] .c-delta{width:10.25%}') && !styles.includes('.oc-ledger-table[data-view="greeks"] .c-depth{display:none;}') && template.includes('Delta <small>PE / CE</small>') && template.includes('Gamma <small>PE / CE</small>') && !template.includes('oc-ledger-greeks')],
  ['all option-chain tabs share readable typography while positioning keeps balanced columns', styles.includes('font-family:var(--font-mono);font-size:11px;font-variant-numeric:tabular-nums') && styles.includes('.oc-ledger-table[data-view="positioning"]{min-width:0;}') && !styles.includes('.oc-ledger-table[data-view="positioning"]{min-width:0;font-size:') && styles.includes('.oc-native-scroll:has(.oc-ledger-table[data-view="positioning"]){overflow-x:hidden;}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-sig{width:8%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-vol{width:6%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-iv{width:7%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-prem{width:8%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-ltp{width:12%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-strike{width:12%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-oi{width:12%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-chg{width:13%}') && styles.includes('.oc-ledger-table[data-view="positioning"] .c-capital{width:10%}') && styles.includes('.oc-ledger-table[data-view="positioning"] td.strike button{padding:3px 4px}') && styles.includes('.oc-ledger-table td.structure{color:var(--warn);font-size:inherit;font-weight:700}')],
  ['All view keeps Strike sticky and above scrolling cells', styles.includes('.oc-native-scroll:has(.oc-ledger-table[data-view="all"]){overflow-x:auto;}') && styles.includes('.oc-ledger-table[data-view="all"] th.strike{position:sticky;left:0;z-index:12;background:#171b24;}') && styles.includes('.oc-ledger-table[data-view="all"] td.strike{position:sticky;left:0;z-index:11;background:#171b24;box-shadow:4px 0 8px rgba(0,0,0,.35);}') && styles.includes('.oc-ledger-table[data-view="all"] .oc-ledger-row.atm td.strike{z-index:11;')],
  ['All view balances columns and keeps LTP text beside its chart icon', styles.includes('.oc-ledger-table[data-view="all"]{min-width:1400px;}') && styles.includes('.oc-ledger-table[data-view="all"] .c-depth{width:7.75%}') && styles.includes('.oc-ledger-table[data-view="all"] .c-ltp{width:7.5%}') && styles.includes('.oc-ledger-table[data-view="all"] .c-prem{width:5.5%}') && styles.includes('.oc-ledger-table[data-view="all"] .c-capital{width:7.5%}') && styles.includes('.oc-ledger-table[data-view="all"] .c-struct{width:7.5%}') && styles.includes('.oc-ledger-table[data-view="all"] th,\n.oc-ledger-table[data-view="all"] td{padding-left:4px;padding-right:4px}') && styles.includes('.oc-ledger-table[data-view="all"] td.depth .side-value{padding-left:3px;padding-right:3px}') && styles.includes('.oc-ledger-table[data-view="all"] td.ltp .oc-ltp-cell:not(.commodity) > button{text-align:left}')],
  ['Positioning and Greeks LTP chart icons stay close to price', styles.includes('.oc-ledger-table[data-view="positioning"] .oc-ltp-cell:not(.commodity),\n.oc-ledger-table[data-view="greeks"] .oc-ltp-cell:not(.commodity){grid-template-columns:minmax(0,1fr) 16px;column-gap:4px}') && styles.includes('.oc-ledger-table[data-view="positioning"] td.ltp .oc-ltp-cell:not(.commodity) > button,\n.oc-ledger-table[data-view="greeks"] td.ltp .oc-ltp-cell:not(.commodity) > button{grid-column:1}') && styles.includes('.oc-ledger-table[data-view="positioning"] .oc-ltp-chart-btn,\n.oc-ledger-table[data-view="greeks"] .oc-ltp-chart-btn{grid-column:2}')],
  ['commodity mode does not hide Greeks ledger columns', !commodityStyles.includes('.oc-ledger-table .oc-metric.greeks{display:none')],
  ['commodity decision card displays ATM IV and uses confirmation levels instead of implying a missing trigger', template.includes("const isCommodity = d.instrument === 'MCX_FUT'") && template.includes('confirmationLevels.belowSupport != null || confirmationLevels.aboveResistance != null') && !template.includes('missing trigger') && commodityPrices.includes("atmIV: Number.isFinite(atmIV) ? `${atmIV.toFixed(2)}%` : undefined")],
  ['dashboard CE/PE identity matches the ledger palette', styles.includes('.strike-link.ce{color:var(--ce);}') && styles.includes('.strike-link.pe{color:var(--pe);}') && styles.includes('.oi-snap-sides .ce{color:var(--ce);background:color-mix') && styles.includes('.oi-snap-sides .pe{color:var(--pe);background:color-mix')],
  ['dense ledger separates CE/PE identity from price direction', styles.includes('--oc-ce:var(--ce);--oc-pe:var(--pe)') && styles.includes('.oc-ledger-stack .ce{color:var(--oc-ce)}') && styles.includes('.oc-ledger-stack .pe{color:var(--oc-pe)}') && styles.includes('td.ltp.ce strong{color:var(--oc-ce)}') && styles.includes('td.ltp.pe strong{color:var(--oc-pe)}')],
  ['positioning LTP and Strike prices share the body typeface while LTP changes stay compact', styles.includes('.oc-ledger-table td.ltp strong{display:block;font-family:inherit;font-size:inherit;font-weight:500}') && styles.includes('.oc-ledger-table td.strike button strong{display:block;font-family:inherit;font-size:inherit;font-weight:500}') && styles.includes('.oc-ledger-table td.ltp small{display:block;margin-top:2px;font-size:8px;color:var(--text-tertiary)}') && styles.includes('.oc-ledger-table td.strike small{display:block;margin-top:2px;font-size:9px;color:var(--text-tertiary)}')],
  ['ledger signal styles match the generated signal classes', ['sig-strongbull','sig-strongbear','sig-mixed','sig-bull','sig-bear'].every(signalClass => styles.includes(`.oc-ledger-signal.${signalClass}`))],
  ['composite signal is the leftmost ledger column', template.indexOf('<col class="c-sig">') < template.indexOf('<col class="c-ltp">') && template.indexOf('<th class="oc-metric positioning">Signal') < template.indexOf('<th class="ce">CE LTP') && template.indexOf('<td class="oc-metric positioning signal">') < template.indexOf("renderLtpCell('ce', r)")],
  ['snapshot exposes CE and PE totals separately', ['CE OI','PE OI','CE ΔOI','PE ΔOI'].every(label => template.includes(label))],
  ['Option Snapshot CE/PE balance bar renders above CE/PE details',
    template.includes('class="oi-snap-balance"') &&
    template.indexOf('class="oi-snap-balance"') < template.indexOf('class="oi-snap-sides"') &&
    template.indexOf('class="oi-snap-balance"', template.indexOf('oi-snap-card--change')) <
      template.indexOf('class="oi-snap-sides"', template.indexOf('oi-snap-card--change')) &&
    styles.includes('.oi-snap-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:stretch;') &&
    styles.includes('.oi-snap-details-body{display:flex;flex-direction:column;flex:1;')],
  ['Chg OI Summary retains 5m, 15m, and 30m OI flow windows', template.includes('const hasOiChangeDetails = chain.length > 0;') && template.includes('[5,15,30]') && template.includes('class="oi-snap-inline-grid three"') && template.includes('Net OI flow and velocity')],
  ['Positioning ledger includes Capital Flow PE/CE', template.includes('class="c-capital"') && template.includes('Capital Flow <small>') && template.includes("'PE / CE'") && template.includes('r.peCapitalFlow') && template.includes('r.ceCapitalFlow')],
  ['Positioning ledger includes paired Volume, IV, and Premium metrics in both modes', template.includes('<td class="oc-metric activity positioning">') && template.includes('<th class="oc-metric activity positioning">Volume <small>PE / CE</small></th>') && template.includes('<th class="oc-metric activity positioning greeks">IV <small>PE / CE</small></th>') && template.includes('<th class="oc-metric activity positioning">Premium ₹ <small>PE / CE</small></th>') && template.includes('formatLtpAmount(chg)') && template.includes('formatLtpPercent(percentValue)') && !styles.includes('body.commodity-mode .oc-ledger-table')],
  ['unified positioning columns place PE LTP right of Strike across all modes',
    template.indexOf('<th class="oc-metric activity positioning greeks">IV <small>PE / CE</small></th><th class="oc-metric activity positioning">Premium ₹') < template.indexOf('<th class="ce">CE LTP <small>change</small></th>') &&
    template.indexOf('<th class="ce">CE LTP <small>change</small></th>') < template.indexOf('<th class="strike">Strike') &&
    template.indexOf('<th class="strike">Strike') < template.indexOf('<th class="pe">PE LTP <small>change</small></th>') &&
    template.indexOf('<th class="pe">PE LTP <small>change</small></th>') < template.indexOf('<th class="oc-metric positioning">Open Int') &&
    template.includes('<col class="c-ltp"><col class="c-strike"><col class="c-ltp">') &&
    template.indexOf("renderLtpCell('ce', r)") < template.indexOf('<td class="strike">') &&
    template.indexOf('<td class="strike">') < template.indexOf("renderLtpCell('pe', r)") &&
    !commodityStyles.includes('.commodity-chain-table')],
  ['net OI is the sole positioning headline', template.includes('<small>Net OI · PE−CE</small>') && template.includes('<small>Net ΔOI · PE−CE</small>') && !template.includes('<small>Total OI</small>') && !template.includes('Net positioning · PE−CE')],
  ['PCR change uses ratio precision instead of OI units', template.includes('const signedPcrDelta') && template.includes('signedPcrDelta(pcrShift)')],
  ['structure column uses shared per-strike classifier', template.includes('marketStructureLabels(chain') && template.includes('structureByStrike[Number(r.strike)]')],
  ['ATM ±5 is the fallback and the selected frontend range persists independently of backend analytics width', rangeTabs.includes('CHAIN_RANGE_FALLBACK = 5') && rangeTabs.includes('CHAIN_RANGE_STORAGE_KEY') && chainView.includes('this.chainRange = RANGE_TAB_DEFAULT') && chainView.includes('localStorage.setItem(CHAIN_RANGE_STORAGE_KEY') && server.includes('default=15')],
  ['PDS permits paired bilateral stacks', spec.includes('paired bilateral PE/CE stacks')],
  ['dense-chain refreshView is coalesced inside scheduleRender rather than updateDashboard',
    (() => {
      const updStart = dataService.indexOf('updateDashboard(');
      const schedStart = dataService.indexOf('scheduleRender(');
      assert.ok(updStart > 0 && schedStart > updStart);
      const updSlice = dataService.slice(updStart, schedStart);
      const schedSlice = dataService.slice(schedStart);
      return !updSlice.includes('chainDense.refreshView') && schedSlice.includes('chainDense.refreshView');
    })()],
  ['dense-chain patches changed strikes in place and skips unchanged payload fingerprints',
    (() => {
      function mkRow(id, html) {
        const row = {
          id,
          html,
          style: { display: html.includes('display:none') ? 'none' : '' },
          parent: null,
          replaceWith(next) {
            if (!this.parent) return;
            const idx = this.parent.children.indexOf(this);
            if (idx >= 0) {
              next.parent = this.parent;
              this.parent.children[idx] = next;
            }
          },
        };
        return row;
      }
      function parseTrs(html) {
        const matches = [...html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g)];
        return matches.map((m) => {
          const attrs = m[1] || '';
          const idMatch = attrs.match(/id="([^"]+)"/);
          return mkRow(idMatch ? idMatch[1] : '', m[0]);
        });
      }
      const tbody = {
        dataset: {},
        children: [],
        _innerSetCount: 0,
        set innerHTML(html) {
          this._innerSetCount += 1;
          this.children = parseTrs(html).map((r) => {
            r.parent = tbody;
            return r;
          });
        },
        querySelector(sel) {
          if (!sel.startsWith('#')) return null;
          const id = sel.slice(1);
          return this.children.find((c) => c.id === id) || null;
        },
        querySelectorAll(sel) {
          if (sel === 'tr.grk-row') return this.children.filter((c) => c.id.startsWith('grk-row-'));
          return [];
        },
      };
      const chainScrollEl = { scrollTop: 120 };
      const ctx = {
        window: { dashboardInstrumentMode: 'equity' },
        AppState: { lastGreeks: [], selectedDepthStrike: null },
        _greeksVisible: false,
        _centerChainOnATM: false,
        $i: (id) => (id === 'chain-scroll' ? chainScrollEl : null),
        requestAnimationFrame: () => {},
        app: { chain: { sizeAndScrollChain: () => {} } },
        document: {
          getElementById(id) { return id === 'tbody' ? tbody : null; },
          querySelectorAll() { return []; },
          createElement(tag) {
            if (tag === 'table') {
              const parsedTbody = { children: [] };
              return {
                tBodies: [parsedTbody],
                set innerHTML(html) { parsedTbody.children = parseTrs(html); },
              };
            }
            return {};
          },
        },
        buildChainRowViewModel: (r) => ({ strike: r.strike, ceLtp: r.ce.ltp }),
        renderChainRowTemplate: (vm) => `<tr data-s="${vm.strike}"><td>${vm.ceLtp}</td></tr><tr id="grk-row-${vm.strike}" class="grk-row" style="display:none;"></tr>`,
        renderExpiryOptions: () => {},
        mapPayloadToRows: (p) => p.chain.map((r) => ({ strike: r.strike, ce: { ltp: r.ceLTP, oi: r.ceOI }, pe: { ltp: r.peLTP, oi: r.peOI } })),
        filterRowsByRange: (rows) => rows,
        updateHeader: () => {},
        renderRightPanel: () => {},
        setStatus: () => {},
      };
      vm.runInNewContext(`function ChainDenseView() {}\n${denseRenderer}\nglobalThis.ChainDenseView = ChainDenseView;`, ctx);
      const view = new ctx.ChainDenseView();
      ctx.buildRowsHtml = (rows) => view.buildRowsHtml(rows);
      view.velocityWindowMin = 5;
      view.buildRowsHtml([
        { strike: 100, ce: { ltp: 50, oi: 1000 }, pe: { ltp: 10, oi: 500 } },
        { strike: 200, ce: { ltp: 20, oi: 1200 }, pe: { ltp: 40, oi: 800 } },
      ]);
      const strike100MainBefore = tbody.children[0];
      const strike200MainBefore = tbody.children[2];
      tbody.children[1].style.display = '';
      view.buildRowsHtml([
        { strike: 100, ce: { ltp: 50, oi: 1000 }, pe: { ltp: 10, oi: 500 } },
        { strike: 200, ce: { ltp: 25, oi: 1200 }, pe: { ltp: 40, oi: 800 } },
      ]);
      const strike100Preserved = tbody.children[0] === strike100MainBefore;
      const strike200Patched = tbody.children[2] !== strike200MainBefore && tbody.children[2].html.includes('25');
      const grk100StayedOpen = tbody.children[1].style.display === '';
      const noFullRebuildOnPatch = tbody._innerSetCount === 1;

      let buildCalls = 0;
      const origBuild = view.buildRowsHtml.bind(view);
      view.buildRowsHtml = (rows) => { buildCalls += 1; return origBuild(rows); };
      const samplePayload = {
        symbol: 'NIFTY',
        expiry: '15-Dec',
        lastUpdated: '10:00:00',
        spot: 25800,
        totalPCR: 1.0,
        maxPain: 25800,
        chain: [
          { strike: 100, ceLTP: 50, peLTP: 10, ceOI: 1000, peOI: 500 },
          { strike: 200, ceLTP: 25, peLTP: 40, ceOI: 1200, peOI: 800 },
        ],
        greeks: [],
      };
      view.refreshView(samplePayload);
      view.refreshView(samplePayload);
      return strike100Preserved && strike200Patched && grk100StayedOpen && noFullRebuildOnPatch && buildCalls === 1;
    })()],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} Option Chain contract checks passed.`);
