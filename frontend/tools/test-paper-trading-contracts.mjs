import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const shared = fs.readFileSync(new URL('../Dashboard/paper-trading-shared.js', import.meta.url), 'utf8');
const tracker = fs.readFileSync(new URL('../Dashboard/portfolio-tracker.js', import.meta.url), 'utf8');
const paperTradingCss = fs.readFileSync(new URL('../styles/paper-trading.css', import.meta.url), 'utf8');
const priceChartCss = fs.readFileSync(new URL('../PriceChart/pc-order-panel.css', import.meta.url), 'utf8');

assert.match(shared, /client_order_id/, 'paper submissions need durable client identity');
assert.match(shared, /function ptCalcCharges\(premium, qtyLots, lotSize, side, includeBrokerage = true\)/,
  'charge calculation must support excluding per-order brokerage from later fills');
assert.match(shared, /payload\.live \? 'l' : 'p'/,
  'every live and paper submission must receive a bounded mode-specific identity');
assert.match(shared, /status:'SUBMITTED'/, 'submitted lifecycle state must be explicit');
assert.match(shared, /else if\(row\.order_type === 'LIMIT'\)\{\s*row\.status = 'PENDING';/,
  'unconfirmed LIMIT orders must remain visibly pending rather than timing out');
assert.match(shared, /portfolio\.funds/, 'paper funds must consume the backend account snapshot');
assert.match(tracker, /SIMULATION ONLY/, 'paper fill assumptions must be visible');
assert.match(tracker, /SIM FILLED/, 'paper fills must not resemble exchange confirmations');
assert.match(tracker, /SIM REJECTED/, 'paper rejection lifecycle must be explicit');
assert.match(tracker, /No added slippage or artificial delay/, 'simulation assumptions must document slippage and delay');
assert.match(tracker, /data-modify-order-id=/, 'pending paper LIMIT orders must expose a modify action');
assert.match(tracker, /sendWsMessage\('modify_order'/, 'the modify action must update the existing order');
assert.match(tracker, /const modifyTd = !isTimeout && !p\.live && p\.order_type === 'LIMIT'/,
  'local pending paper LIMIT placeholders must expose the modify action before confirmation');
assert.match(tracker, /_ptPending\.find\(item => String\(item\.id \|\| item\.client_order_id\)/,
  'the modify action must resolve the selected unconfirmed local order');
assert.match(tracker, /data-repeat-order-id/, 'order history must expose a repeat action for submitted orders');
assert.match(tracker, /ptRepeatOrder\(repeatButton\.dataset\.repeatOrderId\)/,
  'repeat action must use the selected historical order');
assert.match(paperTradingCss, /#pt-portfolio-panel #pt-orders-table th:last-child,#pt-portfolio-panel #pt-orders-table td:last-child\{position:sticky;right:0/,
  'order repeat action must remain visible while scrolling the order log horizontally');
const orderEntry = fs.readFileSync(new URL('../Dashboard/order-entry.js', import.meta.url), 'utf8');
const priceChart = fs.readFileSync(new URL('../PriceChart/price-chart-engine.js', import.meta.url), 'utf8');
assert.match(orderEntry, /window\.ptRepeatOrder = ptRepeatOrder/,
  'historical repeat action must be wired into Order Entry');
assert.match(orderEntry, /Order copied from history — review details, then click Place Order/,
  'repeating an order must prefill for review rather than submit immediately');
assert.doesNotMatch(orderEntry, /pt-repeat-row|ptGetRepeatConfig/,
  'repeat controls must live in order history, not the new-order form');
assert.doesNotMatch(orderEntry, /sendWsMessage\('place_basket_order'/,
  'UI must not expose an unhandled basket submission path');
assert.doesNotMatch(orderEntry, /data-value="(?:SL|SL-M|TSL|GTT)"/,
  'UI must expose only paper order types implemented by the backend');
assert.match(orderEntry, /Bulk live strategy blocked/,
  'multi-leg live strategies must fail closed until basket confirmation is atomic');
assert.match(orderEntry, /function ptMonthlyFuturesExpiries/,
  'futures orders must derive monthly expiries separately from weekly options');
assert.match(orderEntry, /if\(instype === 'FUT'\) expiries = ptMonthlyFuturesExpiries/,
  'FUT expiry selector must use only monthly futures dates');
assert.match(orderEntry, /qtyInput\.placeholder = isCash \? 'Shares \/ units' : 'Units'/,
  'cash and derivative quantity fields must be presented in units');
assert.match(orderEntry, /Quantity must be a multiple of lot size/,
  'derivative unit quantities must be validated against their lot size');
assert.match(orderEntry, /LTP: Loading.*symbol/,
  'changing the order symbol must visibly load its live feed');
assert.match(orderEntry, /AppState\.wsState\.future/,
  'FUT LTP must use the canonical futures price field');
assert.match(orderEntry, /const liveLtp = ptResolveLtp\(symbol, instrument_type, expiry, Number\(strike\)\)/,
  'strategy execution must reprice each displayed leg from the live chain');
assert.match(orderEntry, /if\(decision\.executeRecommended !== true[\s\S]*?decision\.executionEligible === true/,
  'Decision Engine strategy execution must fail closed unless a canonical recommendation or completed risk plan is eligible');
assert.match(orderEntry, /Strategy not sent — no displayed leg has a live priceable contract/,
  'strategy execution must report complete failure instead of false success');
assert.match(tracker, /if\(_ptLiveMode\).*Live square-off blocked/s,
  'paper positions must never generate real square-off orders');
assert.match(tracker, /LIVE FUNDS · PAPER POSITIONS/,
  'portfolio must identify its mixed live-funds and paper-position sources');
assert.match(tracker, /ptResolveBrokerExitLtp[\s\S]*if\(isLimit\)[\s\S]*price\.value = \(Math\.round\(ltp \* 20\) \/ 20\)\.toFixed\(2\)/,
  'switching position exit from Market to Limit must populate the current market price snapped to 0.05');
assert.match(tracker, /data-live-exit-price[^>]*min="0\.05" step="0\.05"/,
  'position exit limit price input must step in 0.05 increments from a 0.05 base');
assert.match(tracker, /data-live-price type="number" min="0\.05" step="0\.05"/,
  'live order modify limit price input must step in 0.05 increments');
assert.match(tracker, /function ptOpenOrderForBrokerPosition[\s\S]*data-live-exit-type[\s\S]*order_type:\s*rowOrderType/,
  'Order button on a broker position row must carry over selected Market/Limit order type and price');
assert.match(paperTradingCss, /#pt-portfolio-panel #pt-live-positions-table th:last-child,#pt-portfolio-panel #pt-live-positions-table td:last-child\{position:sticky;right:0;[^}]*overflow:visible;/,
  'broker position action column must stay sticky-visible on the right edge without clipping the Exit button');
assert.match(tracker, /function _ptBrokerTradeCharges\(trades\)/,
  'broker trade-book fills must receive brokerage once per order id');
assert.match(tracker, /const c = tradeCharges\[i\]/,
  'each displayed broker fill must show its allocated per-order charge breakdown');
assert.match(shared, /Estimated value:/,
  'live confirmation must show the estimated order value');
assert.match(shared, /totalUnits/,
  'live confirmation must show lot-adjusted total units');
assert.match(orderEntry, /const qty_units = Number\(\$i\('pt-qty'\)\.value\)/,
  'paper order form must accept unit quantities');
assert.match(orderEntry, /qty_units \/ lotSize/,
  'paper order form must convert valid units to internal lots');
assert.match(orderEntry, /pt-qp-qty.*placeholder="Units"/s,
  'quick order must label its quantity input in units');
assert.match(orderEntry, /id="pt-qp-ordtype-toggle"[^>]*role="group"[\s\S]*data-value="MARKET"[\s\S]*data-value="LIMIT"/,
  'quick order popover must use MARKET/LIMIT click-toggle buttons instead of a visible dropdown');
assert.match(paperTradingCss, /#pt-quick-popover #pt-qp-ordtype-toggle \.pt-toggle-btn\.active\{background:linear-gradient\(135deg,#2563eb,#3b82f6\); color:#fff;\}/,
  'quick order popover MARKET/LIMIT toggle must style its active button with high-contrast text');
assert.match(tracker, /Number\(o\.qty_lots\) \* lotSize/,
  'paper order table must display lot-adjusted unit quantities');
assert.match(tracker, /Number\(p\.net_qty_lots\) \* lotSize/,
  'paper positions table must display lot-adjusted net units');
assert.match(tracker, /New quantity in units:/,
  'paper order modification must request units');
assert.match(priceChart, /id="pc-order-buy"[\s\S]*id="pc-order-sell"[\s\S]*ptOpenOrderFormForSpec/,
  'Price Chart Buy and Sell links must open the unified Order Entry form');
assert.match(orderEntry, /const quantity = Number\(payload\.quantity\)/,
  'Price Chart order submission must convert units at the paper order boundary');
assert.match(orderEntry, /ptSyncQuantityStep\(qtyInput,\s*lot/,
  'main order form must sync quantity min/step with lot size');
assert.match(orderEntry, /ptSyncQuantityStep\(qpQty,\s*lot/,
  'quick buy/sell popover must sync quantity min/step with lot size');
assert.match(orderEntry, /ptShowOrderPanelPreservingForm[\s\S]*trade-panel-foreground/,
  'Order Entry opened from modals must stack cleanly in the foreground');
assert.match(tracker, /data-live-quantity type="number" min="'\+ptEscAttr\(String\(liveStep\)\)\+'" step="'\+ptEscAttr\(String\(liveStep\)\)/,
  'live broker order quantity modify input must step by lot size when known');
assert.match(paperTradingCss, /#pt-quick-popover\{[^}]*width:min\(340px/,
  'quick buy/sell popover must use standard readable width');
assert.match(paperTradingCss, /#pt-quick-popover\{[^}]*max-height:calc\(100vh - 24px\)[^}]*overflow-y:auto/,
  'quick buy/sell popover must stay within the viewport and scroll when needed');
assert.match(orderEntry, /const anchorRect = evt\.currentTarget\.getBoundingClientRect\(\)/,
  'quick order popover must position relative to the clicked LTP cell');
assert.match(orderEntry, /if\(rect\.height <= below\) top = anchorRect\.bottom \+ gap;[\s\S]*else if\(rect\.height <= above\)/,
  'quick order popover must choose the visible side of its LTP anchor');
assert.match(orderEntry, /<details class="pt-qp-depth">/,
  'quick order popover must keep optional market depth collapsed by default');
assert.match(orderEntry, /class="pt-qp-depth-chev"/,
  'quick order market depth summary must show an expand/collapse chevron indicator');
assert.match(priceChartCss, /\.pc-order-link\.pc-buy[\s\S]*\.pc-order-link\.pc-sell/,
  'Price Chart header must style plain Buy and Sell links cleanly');
assert.match(orderEntry, /ptRenderMarketDepthHtml[\s\S]*class="pt-qp-depth"/,
  'quick buy/sell popover must render live Market Depth ladder');
assert.match(priceChart, /host\.querySelector\('#pc-order-panel'\)[\s\S]*orderHost\.replaceChildren\(orderPanel\)/,
  'Price Chart header links must mount into the modal header host');
const strikeDetail = fs.readFileSync(new URL('../Dashboard/strike-detail-report-view.js', import.meta.url), 'utf8');
assert.match(strikeDetail, /Market Depth[\s\S]*_depthLeg\('CALL', row, 'ce'\)/,
  'Strike Detail modal must render Top-5 Market Depth for CALL and PUT');

{
  const ctx = vm.createContext({
    window: { addEventListener() {} },
    Logger: { warn() {} },
    escapeHtml: (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  });
  vm.runInContext(shared, ctx);
  const input = { min: '1', step: '1', value: '1' };
  const step1 = ctx.ptSyncQuantityStep(input, 65, { resetIfUntouched: true, touched: false });
  assert.equal(step1, 65);
  assert.equal(input.min, '65');
  assert.equal(input.step, '65');
  assert.equal(input.value, '65');

  input.value = '130';
  const step2 = ctx.ptSyncQuantityStep(input, 30, { resetIfUntouched: true, touched: true });
  assert.equal(step2, 30);
  assert.equal(input.min, '30');
  assert.equal(input.step, '30');
  assert.equal(input.value, '130');

  const step3 = ctx.ptSyncQuantityStep(input, null);
  assert.equal(step3, 1);
  assert.equal(input.min, '1');
  assert.equal(input.step, '1');

  const depth = ctx.ptResolveOptionDepth({
    ceBid: 100.5, ceBidQty: 65, ceAsk: 101.0, ceAskQty: 130,
    ceTotalBidQty: 6500, ceTotalAskQty: 7800,
    ceDepth: {
      buy: [{ price: 100.5, qty: 65, orders: 2 }, { price: 100.0, qty: 130, orders: 4 }],
      sell: [{ price: 101.0, qty: 130, orders: 3 }],
    },
  }, 'CE');
  assert.equal(depth.buy.length, 2);
  assert.equal(ctx.ptFormatDepthSummary(depth), 'Bid 100.50 ×65 / Ask 101.00 ×130');
  const html = ctx.ptRenderMarketDepthHtml(depth, { compact: true, clickablePrices: true });
  assert.match(html, /data-depth-price="100\.50" data-depth-side="SELL" title="Sell at 100\.50 \(limit\)"/);
  assert.match(html, /data-depth-price="101\.00" data-depth-side="BUY" title="Buy at 101\.00 \(limit\)"/);
  assert.match(ctx.ptRenderMarketDepthHtml(null), /No live bid\/ask depth/);
  assert.equal(typeof ctx.ptBindDepthOrderClicks, 'function', 'shared helper must expose ptBindDepthOrderClicks');

  // Authoritative lot-size contract: no hardcoded FINNIFTY=65 fallback; fail closed until backend responds
  assert.doesNotMatch(shared, /PT_LOT_SIZE_HARDCODED_FALLBACK/,
    'frontend must not carry a hardcoded lot-size fallback table');
  assert.equal(ctx.ptGetLotSize('FINNIFTY'), null,
    'FINNIFTY must fail closed (null) before /api/lot-sizes or live payload resolves it');
  assert.equal(ctx.ptGetLotSize('UNKNOWN_FO_SYM'), null,
    'unknown symbols must fail closed (null)');
  ctx.ptSetAuthoritativeLotSize('FINNIFTY', 60);
  assert.equal(ctx.ptGetLotSize('FINNIFTY'), 60);
  assert.equal(ctx.ptUnitsPerLot('FINNIFTY', 'CE'), 60);
  assert.equal(ctx.ptUnitsPerLot('FINNIFTY', 'INDEX'), 1);
}

// Trade Tab audit invariants:
assert.doesNotMatch(paperTradingCss, /10020|10040|2147483/,
  'Trade panels must use semantic z-index tokens so toasts and critical dialogs are never buried');
assert.doesNotMatch(shared, /2147483647/,
  'live confirm overlay must rely on --z-critical-modal instead of inline max z-index');
assert.match(shared, /Paper order \$\{status\.toLowerCase\(\)\}/,
  'paper order results must not claim broker acceptance');
assert.match(shared, /else if\(row\.resolved\)/,
  'already-resolved orders must not flip to TIMEOUT after 10s');
assert.match(tracker, /\.filter\(p=>!p\.live && p\.ts >= _ptOrdersResetAt\*1000\)/,
  'live orders must never appear in the Paper Book pending rows');
assert.match(tracker, /\(_ptBrokerRealisedTotal\|\|0\)\+\(_ptBrokerUnrealisedTotal\|\|0\)-\(_ptBrokerEstimatedCharges\|\|0\)/,
  'Live Positions Net P&L header must include both realised and unrealised P&L minus charges');
assert.match(tracker, /const orderCharge = isCompleted\s*\?\s*_ptBrokerTradeCharge/,
  'Live Orders table must only compute charges on completed orders');
assert.match(tracker, /step > 1 && quantity % step !== 0/,
  'live broker order modification must validate lot-size alignment');
assert.doesNotMatch(orderEntry, /onclick="ptQuickSubmit/,
  'quick-order popover must attach handlers safely without inline JS interpolation');
assert.match(orderEntry, /_ptMcxLoadSeq/,
  'MCX order-entry loader must discard stale out-of-order responses');
assert.match(orderEntry, /!Number\.isFinite\(limit_price\)\s*\|\|\s*limit_price\s*<=\s*0/,
  'LIMIT orders must reject non-positive limit prices client-side');

// Trade tab top-grid visibility: --trade-workspace-top must clear the full visible header grid,
// scroll to top when entering Trade, and fall back to flow scroll on short/stacked viewports.
{
  const uiControlsSrc = fs.readFileSync(new URL('../Dashboard/ui-controls.js', import.meta.url), 'utf8');
  const cssProps = {};
  const bodyClasses = new Set();
  const scrollCalls = [];
  const viewportHeight = 900;
  const secDecisionRect = { height: 0, bottom: 0 };
  const engineRect = { height: 210, bottom: 280 };
  const headerGridRect = { height: 278, bottom: 286 };
  const body = {
    dataset: { dashboardDestination: 'home' },
    classList: {
      toggle(cls, force) {
        if (force) bodyClasses.add(cls);
        else bodyClasses.delete(cls);
      },
      contains: (cls) => bodyClasses.has(cls),
    },
  };
  let ui = null;
  const uiCtx = vm.createContext({
    URLSearchParams,
    $i: (id) => (id === 'sec-topbar' ? { getBoundingClientRect: () => ({ height: 112, bottom: 174 }) } : null),
    requestAnimationFrame: (fn) => fn(),
    updateStickyOffsets: () => ui && ui.updateStickyOffsets(),
    window: {
      innerHeight: viewportHeight,
      location: { search: '' },
      scrollTo(opts) { scrollCalls.push(opts); },
    },
    document: {
      documentElement: { style: { setProperty: (k, v) => { cssProps[k] = v; } } },
      body,
      getElementById: (id) => {
        if (id === 'sec-topbar') return { getBoundingClientRect: () => ({ height: 112, bottom: 174 }) };
        if (id === 'decision-engine-card') return { getBoundingClientRect: () => engineRect };
        if (id === 'decision-detail-dock') return { getBoundingClientRect: () => ({ height: 210, bottom: 280 }) };
        if (id === 'sec-decision') return { getBoundingClientRect: () => secDecisionRect };
        return null;
      },
      querySelector: (sel) => (sel === '.market-header-grid' ? { getBoundingClientRect: () => headerGridRect } : null),
      querySelectorAll: () => [],
    },
  });
  vm.runInContext(`${uiControlsSrc}\nthis.UiControls = UiControls;`, uiCtx);
  uiCtx.window.innerHeight = 900;
  ui = new uiCtx.UiControls();
  ui.switchDashboardDestination('trade');
  assert.equal(scrollCalls[0]?.top, 0, 'opening Trade tab must scroll to top so top grid is never clipped');
  assert.equal(cssProps['--trade-workspace-top'], '292px',
    '--trade-workspace-top must clear the full visible top grid rather than only #sec-topbar');
  assert.equal(bodyClasses.has('trade-flow-scroll'), false);

  // Short viewport where stacked top grid exceeds 58% of viewport height -> unlocks flow scroll
  uiCtx.window.innerHeight = 450;
  ui.updateStickyOffsets();
  assert.equal(bodyClasses.has('trade-flow-scroll'), true,
    'short/stacked viewports must enable trade-flow-scroll so neither top grid nor Trade panel is truncated');

  ui.switchDashboardDestination('home');
  assert.equal(bodyClasses.has('trade-flow-scroll'), false,
    'leaving Trade must clear trade-flow-scroll');
}
assert.match(paperTradingCss, /body\.trade-flow-scroll\[data-dashboard-destination="trade"\] #pt-portfolio-panel\.oc-modal\.open\{[\s\S]*position:static;/,
  'trade-flow-scroll CSS fallback must flow #pt-portfolio-panel cleanly below the top grid');

console.log('Paper trading contracts passed');
