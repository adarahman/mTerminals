// ── order-entry.js ──────────────────────────────────────────────────────
// Split 2026-08-05 out of the old monolithic paper-trading.js. Owns
// #pt-order-panel end to end: the order form itself, the basket, the
// option-chain "quick order" popover, and strategy/decision-engine leg
// execution. Depends on paper-trading-shared.js (load it first) for
// constants/formatting, lot sizes, LTP-independent helpers, the order
// dispatch pipeline (ptDispatchOrder), and panel open/close mechanics.
// portfolio-tracker.js depends on this file for ptSyncFormFromWsState()
// (called from its renderPaperTradingPanel orchestrator) and for
// ptMountOrderPanel() (called from its ptMountPanel orchestrator).

// True once the user has explicitly changed the Symbol dropdown
// themselves — before that, renderPaperTradingPanel() is free to keep
// syncing it to whatever symbol the WS is actually streaming (see the
// mount-race bugfix below: the panel mounts on DOMContentLoaded, which
// fires before connectWebSocket()'s first tick, so at mount time there is
// no live symbol to prefill from yet).
let _ptSymbolTouched = false;
let _ptSymbolUniverseSig = '';
let _ptSymbolFilter = 'equity';
let PT_COMMODITY_SYMBOLS = [];
const PT_MCX_DATA = new Map();
let PT_MCX_REFRESH_TIMER = null;
let _ptMcxLoadSeq = 0;
let _ptMcxPreferredOverride = null;

function ptIsCommoditySymbol(symbol){
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return false;
  if (PT_COMMODITY_SYMBOLS.includes(sym)) return true;
  if (typeof COMMODITY_SYMBOLS !== 'undefined' && Array.isArray(COMMODITY_SYMBOLS) && COMMODITY_SYMBOLS.includes(sym)) return true;
  return Boolean(typeof window !== 'undefined' && window.commodityPrices && String(window.commodityPrices.symbol || '').toUpperCase() === sym);
}

function ptActiveChainContext(){
  const isCommodity = typeof window !== 'undefined' && window.dashboardInstrumentMode === 'commodity';
  if (isCommodity) {
    if (typeof _data !== 'undefined' && _data && (_data.instrumentMode === 'commodity' || _data.instrument === 'MCX_FUT')) {
      return _data;
    }
    if (typeof window !== 'undefined' && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function') {
      return window.commodityPrices._toSharedDashboardData();
    }
  }
  return (typeof _data !== 'undefined' && _data && _data.symbol) ? _data : (AppState.wsState || {});
}

// Mirrors the main dashboard symbol picker: consume the backend-supplied
// complete F&O universe, group indices and stocks, and preserve whichever
// value the order form currently owns. The small static list is only a
// first-paint fallback before fnoSymbols arrives on the live payload.
function ptPopulateOrderSymbols(fnoSymbols, preferredSymbol){
  const select = $i('pt-symbol');
  if(!select) return;
  const indices = Array.isArray(fnoSymbols && fnoSymbols.indices) ? fnoSymbols.indices : PT_KNOWN_SYMBOLS;
  const stocks = Array.isArray(fnoSymbols && fnoSymbols.stocks) ? fnoSymbols.stocks : [];
  const preferred = preferredSymbol || select.value || indices[0] || '';
  const isCommodityPreferred = ptIsCommoditySymbol(preferred);
  const normalizedIndices = (isCommodityPreferred || indices.includes(preferred) || stocks.includes(preferred))
    ? indices : [preferred, ...indices].filter(Boolean);
  const commodities = isCommodityPreferred && preferred && !PT_COMMODITY_SYMBOLS.includes(preferred)
    ? [preferred, ...PT_COMMODITY_SYMBOLS]
    : PT_COMMODITY_SYMBOLS;
  if (!_ptSymbolTouched && preferred) {
    _ptSymbolFilter = isCommodityPreferred ? 'commodities' : 'equity';
  }
  const signature = normalizedIndices.join('|') + '::' + stocks.join('|') + '::' + commodities.join('|');
  if(signature === _ptSymbolUniverseSig){
    if(preferred && Array.from(select.options).some(o=>o.value===preferred)) select.value=preferred;
    ptSetOrderSymbolFilter(_ptSymbolFilter, false);
    return;
  }
  _ptSymbolUniverseSig = signature;
  select.innerHTML = '';
  const appendGroup = (label, symbols) => {
    if(!symbols.length) return;
    const group = document.createElement('optgroup');
    group.label = label;
    symbols.forEach(sym=>group.appendChild(new Option(sym, sym)));
    select.appendChild(group);
  };
  appendGroup('Indices', normalizedIndices);
  appendGroup('Stocks', stocks);
  appendGroup('MCX Commodities', commodities);
  if(preferred && Array.from(select.options).some(o=>o.value===preferred)) select.value=preferred;
  ptSetOrderSymbolFilter(_ptSymbolFilter, false);
}

function ptSetOrderSymbolFilter(filter, selectVisibleScript = true){
  if (!['equity', 'commodities'].includes(filter)) return;
  _ptSymbolFilter = filter;
  const select = $i('pt-symbol');
  const buttons = document.querySelectorAll('#pt-symbol-filters [data-symbol-filter]');
  buttons.forEach(button => {
    const active = button.dataset.symbolFilter === filter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (!select) return;
  Array.from(select.querySelectorAll('optgroup')).forEach(group => {
    group.hidden = filter === 'commodities'
      ? group.label !== 'MCX Commodities'
      : group.label === 'MCX Commodities';
  });
  if (selectVisibleScript && (select.selectedOptions[0]?.parentElement?.hidden
      || (filter === 'commodities') !== ptIsCommoditySymbol(select.value))) {
    const firstVisible = Array.from(select.options).find(option => !option.parentElement?.hidden);
    if (firstVisible) {
      select.value = firstVisible.value;
      select.dispatchEvent(new Event('change'));
    }
  }
}
window.ptSetOrderSymbolFilter = ptSetOrderSymbolFilter;

// Builds #pt-order-panel's DOM and wires every control inside it. Called
// once by portfolio-tracker.js's ptMountPanel() orchestrator (which also
// calls ptMountSharedHosts() and ptMountPortfolioPanel() — see that file).
// Styling for #pt-order-panel/#pt-quick-popover/.pt-toast/#pt-live-confirm-*
// lives in styles/paper-trading.css (was runtime-injected here via a
// <style> tag).
//
// The toggle button itself is not created here — it's the static
// #pt-order-toggle-btn "Order" sec-btn in the left #sec-nav-bar rail
// (DashboardPro.html). Split 2026-08-04 from a single combined "Paper"
// button/panel (itself relocated 2026-08-02 from a floating fixed
// bottom-right button) into two: Order GUI (this panel) and Portfolio
// Tracker (P&L, Fund, positions, trade log — portfolio-tracker.js).
// toggleOrderPanel() (below) opens this panel next to its rail button.
function ptIsFnoEquitySymbol(symbol){
  const sym = String(symbol || '').trim().toUpperCase();
  if(!sym) return true;
  const universe = window.AppState?.wsState?.fnoSymbols;
  if(!universe || (!Array.isArray(universe.indices) && !Array.isArray(universe.stocks))) return true;
  const indices = (universe.indices || []).map(s => String(s || '').trim().toUpperCase());
  const stocks = (universe.stocks || []).map(s => String(s || '').trim().toUpperCase());
  return indices.includes(sym) || stocks.includes(sym);
}
function ptIsIndexSymbolForOrder(symbol){
  const sym = String(symbol || '').trim().toUpperCase();
  const indices = (window.AppState?.wsState?.fnoSymbols?.indices || [])
    .map(s => String(s || '').trim().toUpperCase());
  return indices.includes(sym) || ['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','NIFTYNXT50','SENSEX','BANKEX','SENSEX50'].includes(sym);
}
function ptMountOrderPanel(){
  const depthWasOpen = Boolean(document.getElementById('pt-order-depth-panel') && !document.getElementById('pt-order-depth-panel').hidden);
  document.getElementById('pt-order-panel')?.remove();
  const existingDepthPanel = document.getElementById('pt-order-depth-panel');
  if (existingDepthPanel) existingDepthPanel.hidden = !depthWasOpen;
  const orderPanel = document.createElement('div');
  orderPanel.id = 'pt-order-panel';
  orderPanel.setAttribute('role', 'dialog');
  orderPanel.setAttribute('aria-labelledby', 'pt-panel-title');
  orderPanel.innerHTML = `
    <h4 class="pt-order-header"><span id="pt-panel-title">Order Entry</span> <button type="button" class="pt-order-depth-link" onclick="ptToggleOrderDepth()" aria-expanded="false" aria-controls="pt-order-depth-panel">Bid / Ask</button><span class="pt-mode-control"><span id="pt-mode-label" class="pt-mode-label">PAPER TRADING</span><button type="button" id="pt-mode-toggle" class="pt-mode-toggle paper" onclick="ptToggleLiveMode()" title="Enable live trading mode" aria-label="Switch to live trading">Switch to Live</button></span> <button type="button" class="pt-close" onclick="ptClosePanel('pt-order-panel','pt-order-toggle-btn')" aria-label="Close order panel">✕</button></h4>
    <div class="pt-mode-notice" id="pt-mode-notice" role="status">Paper trading · simulated orders only</div>
    <div class="pt-section pt-order-form">
      <div class="pt-symbol-filters" id="pt-symbol-filters" role="group" aria-label="Filter scripts">
        <button type="button" class="pt-symbol-filter active" data-symbol-filter="equity" aria-pressed="true" onclick="ptSetOrderSymbolFilter('equity')">Equity</button>
        <button type="button" class="pt-symbol-filter" data-symbol-filter="commodities" aria-pressed="false" onclick="ptSetOrderSymbolFilter('commodities')">Commodities</button>
      </div>
      <div class="pt-row">
        <select id="pt-symbol"></select>
        <div class="pt-toggle-group pt-asset-toggle" id="pt-asset-toggle" role="group" aria-label="Instrument class">
          <button type="button" class="pt-toggle-btn" data-value="EQ">EQ</button>
          <button type="button" class="pt-toggle-btn" data-value="FUT">FUT</button>
          <button type="button" class="pt-toggle-btn active" data-value="OPT">OPT</button>
        </div>
        <select id="pt-asset-class" style="display:none;"><option value="EQ">EQ</option><option value="FUT">FUT</option><option value="OPT" selected>OPT</option></select>
        <select id="pt-instype" style="display:none;">
          <option value="CE" selected>CE</option><option value="PE">PE</option>
          <option value="FUT">FUT</option><option value="EQ">EQ</option><option value="INDEX">EQ</option>
        </select>
      </div>
      <div class="pt-row pt-option-type-row" id="pt-option-type-row">
        <div class="pt-toggle-group" id="pt-option-type-toggle" role="group" aria-label="Option type">
          <button type="button" class="pt-toggle-btn pt-toggle-ce active" data-value="CE">CE</button>
          <button type="button" class="pt-toggle-btn pt-toggle-pe" data-value="PE">PE</button>
        </div>
      </div>
      <div class="pt-row">
        <select id="pt-expiry"><option value="">Expiry…</option></select>
        <select id="pt-strike"><option value="">Strike…</option></select>
      </div>
      <div class="pt-row">
        <div class="pt-toggle-group" id="pt-side-toggle" role="group" aria-label="Side">
          <button type="button" class="pt-toggle-btn pt-toggle-buy active" data-value="BUY">BUY</button>
          <button type="button" class="pt-toggle-btn pt-toggle-sell" data-value="SELL">SELL</button>
        </div>
        <select id="pt-side" style="display:none;"><option value="BUY">BUY</option><option value="SELL">SELL</option></select>
        <input id="pt-qty" type="number" min="1" step="1" value="1" placeholder="Units">
      </div>
      <div id="pt-lotsize-hint" class="pt-order-hint">Quantity in units</div>
      <div class="pt-row">
        <div class="pt-toggle-group" id="pt-ordtype-toggle" role="group" aria-label="Order type">
          <button type="button" class="pt-toggle-btn active" data-value="MARKET">MARKET</button>
          <button type="button" class="pt-toggle-btn" data-value="LIMIT">LIMIT</button>
        </div>
        <select id="pt-ordtype" style="display:none;">
          <option value="MARKET">MARKET</option><option value="LIMIT">LIMIT</option>
        </select>
      </div>
      <div class="pt-row" id="pt-limitprice-row">
        <input id="pt-limitprice" type="number" min="0.05" step="0.05" placeholder="Limit price" disabled>
      </div>
      <div id="pt-ltp-hint" class="pt-order-hint pt-order-ltp">LTP: —</div>
      <div class="pt-row" id="pt-submit-row">
        <button type="button" class="mt-btn-primary" id="pt-submit-btn" style="flex:2" onclick="ptSubmitOrder()">Place Order</button>
      </div>
      <div id="pt-err"></div>
    </div>
  `;
  document.body.appendChild(orderPanel);
  let depthPanel = document.getElementById('pt-order-depth-panel');
  if (!depthPanel) {
    depthPanel = document.createElement('aside');
    depthPanel.id = 'pt-order-depth-panel';
    depthPanel.className = 'pt-order-depth-panel';
    depthPanel.hidden = true;
    depthPanel.setAttribute('aria-label', 'Bid and ask market depth');
    document.body.appendChild(depthPanel);
  }

  const initialCommodity = typeof window !== 'undefined' && window.dashboardInstrumentMode === 'commodity';
  const initialSymbol = initialCommodity
    ? (window.commodityActiveSymbol || window.commodityPrices?.symbol || 'CRUDEOIL')
    : (AppState.wsState && AppState.wsState.symbol);
  if (initialCommodity && initialSymbol && !PT_COMMODITY_SYMBOLS.includes(String(initialSymbol).toUpperCase())) {
    PT_COMMODITY_SYMBOLS.push(String(initialSymbol).toUpperCase());
  }
  ptPopulateOrderSymbols(AppState.wsState && AppState.wsState.fnoSymbols, initialSymbol);
  fetch('/api/commodities/symbols', { cache: 'no-store' }).then(response => response.ok ? response.json() : null)
    .then(payload => {
      if (!Array.isArray(payload?.symbols)) return;
      PT_COMMODITY_SYMBOLS = payload.symbols.map(value => String(value).toUpperCase()).sort();
      _ptSymbolUniverseSig = '';
      const prevSym = $i('pt-symbol')?.value;
      const targetSym = (!_ptSymbolTouched && window.dashboardInstrumentMode === 'commodity')
        ? (window.commodityActiveSymbol || window.commodityPrices?.symbol || PT_COMMODITY_SYMBOLS[0])
        : prevSym;
      ptPopulateOrderSymbols(AppState.wsState && AppState.wsState.fnoSymbols, targetSym);
      const nextSym = $i('pt-symbol')?.value;
      if (nextSym && (nextSym !== prevSym || (ptIsCommoditySymbol(nextSym) && $i('pt-expiry')?.disabled))) {
        _ptQuantityTouched = false;
        $i('pt-asset-class')?.dispatchEvent(new Event('change'));
        ptRefreshExpiryStrikeOptions();
        ptUpdateLotSizeHint();
      }
    }).catch(() => {});

  function ptUpdateOrdTypeFields(){
    const isLimit = $i('pt-ordtype').value === 'LIMIT';
    $i('pt-limitprice-row').style.display = isLimit ? '' : 'none';
    $i('pt-limitprice').disabled = !isLimit;
  }
  $i('pt-ordtype').onchange = ()=>{
    ptUpdateOrdTypeFields();
    ptUpdateLtpHint();
  };
  // Click-toggle groups for Side (BUY/SELL) and Order Type (MARKET/LIMIT):
  // clicking a button sets the paired hidden <select>'s value, updates
  // which button shows as active, and dispatches a real 'change' event so
  // the existing onchange handler above (and anything else reading
  // $i('pt-side')/$i('pt-ordtype').value) keeps working exactly as if the
  // user had picked it from the dropdown.
  function ptWireToggleGroup(groupId, selectId){
    const group = $i(groupId);
    if(!group) return;
    group.addEventListener('click', (e)=>{
      const btn = e.target.closest('.pt-toggle-btn');
      if(!btn || btn.classList.contains('active')) return;
      group.querySelectorAll('.pt-toggle-btn').forEach(b=>b.classList.toggle('active', b===btn));
      const sel = $i(selectId);
      sel.value = btn.dataset.value;
      sel.dispatchEvent(new Event('change'));
    });
  }
  function ptUpdateAssetClassUi(){
    const symbol = $i('pt-symbol')?.value;
    const isCommodity = ptIsCommoditySymbol(symbol);
    const isNonFnoStock = !isCommodity && !ptIsFnoEquitySymbol(symbol);
    const isIndex = !isCommodity && ptIsIndexSymbolForOrder(symbol);
    const eqBtn = $i('pt-asset-toggle')?.querySelector('[data-value="EQ"]');
    const futBtn = $i('pt-asset-toggle')?.querySelector('[data-value="FUT"]');
    const optBtn = $i('pt-asset-toggle')?.querySelector('[data-value="OPT"]');
    if(eqBtn){
      eqBtn.disabled = isCommodity;
      eqBtn.title = isCommodity
        ? 'MCX commodities trade FUT and OPT contracts'
        : isIndex
          ? 'Cash/Spot index (paper trading only; qty in units)'
          : 'Cash equity spot order (qty in shares)';
    }
    if(futBtn){
      futBtn.disabled = isNonFnoStock;
      futBtn.title = isNonFnoStock ? 'FUT is available for F&O symbols and commodities only' : '';
    }
    if(optBtn){
      optBtn.disabled = isNonFnoStock;
      optBtn.title = isNonFnoStock ? 'OPT is available for F&O symbols and commodities only' : '';
    }
    if(isCommodity && $i('pt-asset-class').value === 'EQ'){
      $i('pt-asset-class').value = 'FUT';
      $i('pt-asset-toggle')?.querySelectorAll('.pt-toggle-btn').forEach(b => b.classList.toggle('active', b === futBtn));
    } else if(isNonFnoStock && $i('pt-asset-class').value !== 'EQ'){
      $i('pt-asset-class').value = 'EQ';
      $i('pt-asset-toggle')?.querySelectorAll('.pt-toggle-btn').forEach(b => b.classList.toggle('active', b === eqBtn));
    }
    const assetClass = $i('pt-asset-class').value;
    const optionRow = $i('pt-option-type-row');
    const instype = $i('pt-instype');
    optionRow.style.display = assetClass === 'OPT' ? '' : 'none';
    if(assetClass === 'OPT'){
      const activeOption = $i('pt-option-type-toggle').querySelector('.pt-toggle-btn.active');
      instype.value = activeOption ? activeOption.dataset.value : 'CE';
    } else if(assetClass === 'FUT'){
      instype.value = 'FUT';
    } else {
      // Cash stocks submit true EQ orders (NSE/BSE); indices remain INDEX for paper-only spot.
      instype.value = isIndex ? 'INDEX' : 'EQ';
    }
    instype.dispatchEvent(new Event('change'));
    ptUpdateLotSizeHint();
  }
  ptWireToggleGroup('pt-side-toggle', 'pt-side');
  ptWireToggleGroup('pt-asset-toggle', 'pt-asset-class');
  ptWireToggleGroup('pt-option-type-toggle', 'pt-instype');
  ptWireToggleGroup('pt-ordtype-toggle', 'pt-ordtype');
  $i('pt-asset-class').onchange = ptUpdateAssetClassUi;
  $i('pt-instype').onchange = ptRefreshExpiryStrikeOptions;
  $i('pt-expiry').onchange  = ptRefreshStrikeOptions;
  $i('pt-strike').onchange  = ptUpdateLtpHint;
  ['pt-symbol','pt-expiry','pt-strike','pt-instype'].forEach(id => $i(id)?.addEventListener('change', ptRefreshOrderDepthWindow));
  $i('pt-symbol').onchange  = ()=>{
    _ptSymbolTouched = true;
    _ptQuantityTouched = false;
    const symbol = $i('pt-symbol').value;
    ptUpdateAssetClassUi();
    ptUpdateLotSizeHint();
    if(!ptIsCommoditySymbol(symbol)){
      if(AppState.wsState && AppState.wsState.symbol !== symbol && typeof onSymbolPicked === 'function'){
        const ltpHint = $i('pt-ltp-hint');
        if(ltpHint) ltpHint.textContent = 'LTP: Loading ' + symbol + '…';
        onSymbolPicked(symbol);
      } else {
        ptUpdateLtpHint();
      }
    }
  };
  $i('pt-qty').addEventListener('input', ()=>{
    _ptQuantityTouched = true;
    ptUpdateLotSizeHint();
  });

  // Prefill symbol/expiry/ATM strike from whatever the dashboard is
  // currently showing, so the common case (order the ATM strike on the
  // active scrip/expiry) needs zero typing — and populate the expiry/
  // strike <select>s from real chain data instead of leaving them as
  // free-typed text boxes.
  if(initialSymbol && Array.from($i('pt-symbol').options).some(o=>o.value===initialSymbol)) {
    $i('pt-symbol').value = initialSymbol;
  }
  ptRefreshExpiryStrikeOptions();
  ptRefreshLotSizes();
  ptUpdateLotSizeHint();
  ptUpdateOrdTypeFields();
  ptUpdateAssetClassUi();
}

function toggleOrderPanel(options){
  const preserveForm = Boolean(options && options.preserveForm);
  const orderPanel = document.getElementById('pt-order-panel');
  const portfolioPanel = document.getElementById('pt-portfolio-panel');
  const portfolioOpen = Boolean(portfolioPanel && portfolioPanel.classList.contains('open'));
  const hiddenBehindPortfolio = Boolean(
    portfolioOpen && orderPanel && orderPanel.classList.contains('open')
    && !orderPanel.classList.contains('trade-panel-foreground')
  );
  if (!preserveForm && orderPanel && (!orderPanel.classList.contains('open') || hiddenBehindPortfolio)) {
    const dashboardPicker = document.getElementById('symbolSelect');
    const commodityDashboard = window.dashboardInstrumentMode === 'commodity';
    const selectedSymbol = String(
      commodityDashboard
        ? (window.commodityActiveSymbol || dashboardPicker?.value || '')
        : (dashboardPicker?.value || AppState.wsState?.symbol || '')
    ).trim().toUpperCase();
    ptSetOrderSymbolFilter(commodityDashboard ? 'commodities' : 'equity', false);
    const orderPicker = document.getElementById('pt-symbol');
    if (selectedSymbol && orderPicker) {
      if (commodityDashboard && !PT_COMMODITY_SYMBOLS.includes(selectedSymbol)) {
        PT_COMMODITY_SYMBOLS.push(selectedSymbol);
        _ptSymbolUniverseSig = '';
      }
      if (!Array.from(orderPicker.options).some(option => option.value === selectedSymbol)) {
        ptPopulateOrderSymbols(AppState.wsState && AppState.wsState.fnoSymbols, selectedSymbol);
        ptSetOrderSymbolFilter(commodityDashboard ? 'commodities' : 'equity', false);
      }
      const changedSymbol = orderPicker.value !== selectedSymbol;
      orderPicker.value = selectedSymbol;
      _ptSymbolTouched = true;
      if (changedSymbol || commodityDashboard) _ptQuantityTouched = false;
      $i('pt-asset-class')?.dispatchEvent(new Event('change'));
      ptRefreshExpiryStrikeOptions();
      ptRefreshLotSizes();
      ptUpdateLotSizeHint();
      ptUpdateLtpHint();
    }
  }

  if (hiddenBehindPortfolio && orderPanel) {
    ptSyncToggleBtnActive('pt-order-panel', 'pt-order-toggle-btn');
    ptPositionPanelNear('pt-order-panel', 'pt-order-toggle-btn');
  } else {
    ptTogglePanelNear('pt-order-panel', 'pt-order-toggle-btn');
  }

  /*
   * Order is launched from inside the Trade/Portfolio panel.
   * Keep Portfolio open behind it, but always raise Order Entry
   * above Portfolio so the form cannot be hidden underneath.
   */
  if (orderPanel && orderPanel.classList.contains('open')) {
    if (portfolioPanel) {
      portfolioPanel.classList.add('trade-panel-background');
    }

    orderPanel.classList.add('trade-panel-foreground');
    if (document.querySelector('#price-chart-modal.open')) {
      ptPositionPanelNear('pt-order-panel', 'price-chart-order-host');
    }
  } else {
    ptToggleOrderDepth(false);
    orderPanel?.classList.remove('trade-panel-foreground');
    portfolioPanel?.classList.remove('trade-panel-background');
  }
}
window.toggleOrderPanel = toggleOrderPanel;

function ptOrderDepthSnapshot(){
  const symbol = String($i('pt-symbol')?.value || '').toUpperCase();
  const expiry = String($i('pt-expiry')?.value || '');
  const strike = Number($i('pt-strike')?.value);
  const side = String($i('pt-instype')?.value || '').toUpperCase();
  let rows = [];
  if(ptIsCommoditySymbol(symbol)){
    const cached = PT_MCX_DATA.get(symbol)?.chains || {};
    const key = Object.keys(cached).find(value => value === expiry || ptNormalizeExpiry(value) === ptNormalizeExpiry(expiry));
    rows = (key && cached[key]?.chain?.rows) || [];
  } else {
    const ctx = ptActiveChainContext();
    const chains = ctx?.chains || {};
    const key = Object.keys(chains).find(value => value === expiry || ptNormalizeExpiry(value) === ptNormalizeExpiry(expiry));
    rows = (key && chains[key]) || ctx?.chain || [];
  }
  const row = Number.isFinite(strike) ? rows.find(item => Number(item.strike) === strike) : null;
  let depth = row && (side === 'CE' || side === 'PE') ? ptResolveOptionDepth(row, side) : null;
  if(!depth){
    const ctx = ptActiveChainContext();
    const ctxSym = String(ctx?.symbol || '').toUpperCase();
    const quote = ptIsCommoditySymbol(symbol) ? PT_MCX_DATA.get(symbol)?.quotes?.[expiry] : null;
    const raw = quote?.depth || quote?.Depth || (ctxSym === symbol ? (ctx?.futureDepth || ctx?.depth) : null);
    if(raw) depth = ptNormalizeDepth(raw, raw);
  }
  return { symbol, expiry, strike, side, depth };
}

function ptPositionOrderDepthWindow(){
  const panel = $i('pt-order-depth-panel');
  const order = $i('pt-order-panel');
  if(!panel || panel.hidden || !order) return;
  const rect = order.getBoundingClientRect();
  const width = Math.min(360, window.innerWidth - 24);
  const gap = 10;
  let left;
  let top = Math.max(12, rect.top);
  if(window.innerWidth <= 900){
    left = 12;
    top = Math.max(12, rect.top - Math.min(320, window.innerHeight * .38) - gap);
    if(top + 120 > rect.top) top = 12;
    panel.style.width = `calc(100vw - 24px)`;
    panel.style.maxHeight = `min(38dvh, 320px)`;
  } else {
    left = rect.right + gap + width <= window.innerWidth - 8
      ? rect.right + gap
      : Math.max(8, rect.left - width - gap);
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `calc(100dvh - ${Math.max(16, top + 16)}px)`;
  }
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}
window.addEventListener('resize', ptPositionOrderDepthWindow);

function ptRefreshOrderDepthWindow(){
  const panel = $i('pt-order-depth-panel');
  if(!panel || panel.hidden) return;
  const { symbol, expiry, strike, side, depth } = ptOrderDepthSnapshot();
  const title = [symbol, expiry, Number.isFinite(strike) ? fmtI(strike) : '', side].filter(Boolean).join(' · ');
  const safeTitle = typeof ptEscAttr === 'function' ? ptEscAttr(title) : String(title || '');
  const nextHtml = `<div class="pt-order-depth-header"><strong>Bid / Ask Depth</strong><span>${safeTitle || 'Select an option contract'}</span><button type="button" onclick="ptToggleOrderDepth(false)" aria-label="Close bid and ask depth">×</button></div>${depth ? ptRenderMarketDepthHtml(depth, { clickablePrices: true }) : '<div class="mt-depth-empty">Select a CE or PE contract with live chain data to view bid and ask levels.</div>'}`;
  if(panel.dataset.depthHtmlSig !== nextHtml){
    panel.dataset.depthHtmlSig = nextHtml;
    panel.innerHTML = nextHtml;
    panel.querySelectorAll('[data-depth-price]').forEach(button => button.addEventListener('click', () => {
      const targetSide = button.dataset.depthSide === 'SELL' ? 'SELL' : 'BUY';
      const sideBtn = document.querySelector(`#pt-side-toggle [data-value="${targetSide}"]`);
      if(sideBtn && !sideBtn.classList.contains('active')) sideBtn.click();
      else if($i('pt-side')){
        $i('pt-side').value = targetSide;
        $i('pt-side').dispatchEvent(new Event('change'));
      }
      const price = $i('pt-limitprice');
      if(price){ price.value = button.dataset.depthPrice || ''; price.disabled = false; }
      const limitBtn = document.querySelector('#pt-ordtype-toggle [data-value="LIMIT"]');
      if(limitBtn && !limitBtn.classList.contains('active')) limitBtn.click();
      else if($i('pt-ordtype')){
        $i('pt-ordtype').value = 'LIMIT';
        $i('pt-ordtype').dispatchEvent(new Event('change'));
      }
    }));
  }
  panel.hidden = false;
  panel.style.display = 'block';
  ptPositionOrderDepthWindow();
}

function ptToggleOrderDepth(force){
  const panel = $i('pt-order-depth-panel');
  const button = document.querySelector('.pt-order-depth-link');
  if(!panel) return;
  const open = force == null ? panel.hidden : Boolean(force);
  panel.hidden = !open;
  panel.style.display = open ? 'block' : 'none';
  button?.setAttribute('aria-expanded', String(open));
  if(open) ptRefreshOrderDepthWindow();
}
window.ptToggleOrderDepth = ptToggleOrderDepth;
window.ptRefreshOrderDepthWindow = ptRefreshOrderDepthWindow;

// Rebuilds the expiry <select> (and, via ptRefreshStrikeOptions, the
// strike <select>) from live chain data instead of requiring manual
// typing. Only the symbol the backend is actually streaming
// (AppState.wsState.symbol) has expiry/strike data available client-side; for
// any other symbol picked in pt-symbol the dropdowns are left disabled
// with a note, since there's no chain to source options from.
function ptMonthlyFuturesExpiries(wsState){
  if(!wsState) return [];
  const available = Array.from(new Set([
    ...(Array.isArray(wsState.expiryDates) ? wsState.expiryDates : []),
    ...Object.keys(wsState.chains || {}),
  ]));
  const months = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
  const parsed = available.map(value => {
    const match = String(value).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if(!match) return null;
    const month = months[match[2].toLowerCase()];
    if(month == null) return null;
    const date = new Date(Number(match[3]), month, Number(match[1]));
    return Number.isNaN(date.getTime()) ? null : { value, date };
  }).filter(Boolean).sort((a,b) => a.date-b.date);
  const today = new Date();
  today.setHours(0,0,0,0);
  const lastByMonth = new Map();
  parsed.forEach(item => {
    if(item.date >= today) lastByMonth.set(`${item.date.getFullYear()}-${item.date.getMonth()}`, item);
  });
  return Array.from(lastByMonth.values()).sort((a,b) => a.date-b.date).slice(0,3).map(item => item.value);
}

function ptRefreshExpiryStrikeOptions(){
  const instype = $i('pt-instype').value;
  const symbol  = $i('pt-symbol').value;
  const expSel  = $i('pt-expiry');
  const needsExpiry = instype === 'CE' || instype === 'PE' || instype === 'FUT';
  const needsStrike = instype === 'CE' || instype === 'PE';

  if (ptIsCommoditySymbol(symbol)) {
    ptLoadMcxOrderData(symbol, instype);
    return;
  }

  const sameSymbol = AppState.wsState && AppState.wsState.symbol === symbol;
  const chainStore = (sameSymbol && AppState.wsState.chains) || {};
  let expiries = Object.keys(chainStore);
  if(!expiries.length && sameSymbol && (AppState.wsState.expiry || (AppState.wsState._activeExpiry))) {
    expiries = [AppState.wsState._primaryExpiry || AppState.wsState.expiry];
  }
  if(instype === 'FUT') expiries = ptMonthlyFuturesExpiries(sameSymbol ? AppState.wsState : null);

  const prevExpiry = expSel.value;
  expSel.innerHTML = '';
  if(!needsExpiry){
    expSel.appendChild(new Option('N/A', ''));
    expSel.disabled = true;
  } else if(!expiries.length){
    expSel.appendChild(new Option('No data — switch to ' + (symbol||'this symbol') + ' first', ''));
    expSel.disabled = true;
  } else {
    expSel.disabled = false;
    expiries.forEach(exp=> expSel.appendChild(new Option(exp, exp)));
    const selectedExpiry = (typeof app !== 'undefined' && app.chain && app.chain.selectedExpiry) || null;
    expSel.value = expiries.includes(prevExpiry) ? prevExpiry
      : (expiries.includes(selectedExpiry) ? selectedExpiry : expiries[0]);
  }
  $i('pt-strike').disabled = !needsStrike;
  ptRefreshStrikeOptions();
}

async function ptLoadMcxOrderData(symbol, requestedType = $i('pt-instype')?.value){
  if (!symbol || !ptIsCommoditySymbol(symbol)) return;
  const seq = ++_ptMcxLoadSeq;
  const override = (_ptMcxPreferredOverride && _ptMcxPreferredOverride.symbol === symbol)
    ? _ptMcxPreferredOverride
    : null;
  const data = PT_MCX_DATA.get(symbol) || { quotes: {}, chains: {} };
  PT_MCX_DATA.set(symbol, data);
  const expirySelect = $i('pt-expiry');
  const strikeSelect = $i('pt-strike');
  const prevExpiry = override?.expiry || (expirySelect ? expirySelect.value : '');
  const prevStrike = override?.strike != null ? String(override.strike) : (strikeSelect ? strikeSelect.value : '');
  const hint = $i('pt-ltp-hint');
  const activeMcxView = typeof window !== 'undefined' ? window.commodityPrices : null;
  if (activeMcxView && String(activeMcxView.symbol || '').toUpperCase() === symbol) {
    if (activeMcxView.latestQuote?.Expiry && activeMcxView.latestQuote?.LTP != null) {
      data.quotes[activeMcxView.latestQuote.Expiry] = activeMcxView.latestQuote;
      if (activeMcxView.latestQuote.LotSize && typeof ptSetAuthoritativeLotSize === 'function') {
        ptSetAuthoritativeLotSize(symbol, activeMcxView.latestQuote.LotSize);
      }
    }
    if (activeMcxView.latestChainPayload?.expiry) {
      data.chains[activeMcxView.latestChainPayload.expiry] = activeMcxView.latestChainPayload;
    }
  }
  if (hint) hint.textContent = `LTP: Loading ${symbol} MCX…`;
  try {
    const contracts = await Promise.all(['NEAR','NEXT','FAR'].map(async which => {
      const response = await fetch(`/api/commodities/quote?symbol=${encodeURIComponent(symbol)}&which=${which}`, { cache: 'no-store' });
      if (!response.ok) return null;
      const payload = await response.json();
      const quote = payload.quote;
      if (quote?.LotSize && typeof ptSetAuthoritativeLotSize === 'function') {
        ptSetAuthoritativeLotSize(symbol, quote.LotSize);
      }
      return quote?.Expiry ? { expiry: quote.Expiry, which, quote } : null;
    }));
    if (seq !== _ptMcxLoadSeq || $i('pt-symbol')?.value !== symbol) return;
    data.contracts = contracts.filter(Boolean);
    contracts.filter(Boolean).forEach(contract => { data.quotes[contract.expiry] = contract.quote; });
    let expiries = Array.from(new Set(contracts.filter(Boolean).map(contract => contract.expiry)));
    if (requestedType === 'CE' || requestedType === 'PE') {
      const response = await fetch(`/api/commodities/option-chain?symbol=${encodeURIComponent(symbol)}`, { cache: 'no-store' });
      if (seq !== _ptMcxLoadSeq || $i('pt-symbol')?.value !== symbol) return;
      if (response.ok) {
        const firstChain = await response.json();
        expiries = firstChain.expiries || [];
        if (firstChain.expiry) data.chains[firstChain.expiry] = firstChain;
        if (firstChain.chain?.lot_size && typeof ptSetAuthoritativeLotSize === 'function') {
          ptSetAuthoritativeLotSize(symbol, firstChain.chain.lot_size);
        }
      }
    }
    if (override?.expiry && requestedType !== 'INDEX' && requestedType !== 'EQ') {
      const normOverExp = ptNormalizeExpiry(override.expiry);
      if (!expiries.some(e => e === override.expiry || (normOverExp && ptNormalizeExpiry(e) === normOverExp))) {
        expiries = [override.expiry, ...expiries];
      }
    }
    const isCashType = requestedType === 'INDEX' || requestedType === 'EQ';
    expirySelect.replaceChildren(...(isCashType ? [new Option('N/A','')] : expiries.map(expiry => new Option(expiry, expiry))));
    expirySelect.disabled = isCashType || !expiries.length;
    if (expiries.length) {
      const preferredExpiry = (activeMcxView && String(activeMcxView.symbol || '').toUpperCase() === symbol)
        ? (requestedType === 'FUT' ? activeMcxView.futureExpiry : activeMcxView.expiry)
        : '';
      const normPrev = ptNormalizeExpiry(prevExpiry);
      const normPref = ptNormalizeExpiry(preferredExpiry);
      const matchPrev = expiries.find(e => e === prevExpiry || (normPrev && ptNormalizeExpiry(e) === normPrev));
      const matchPref = expiries.find(e => e === preferredExpiry || (normPref && ptNormalizeExpiry(e) === normPref));
      expirySelect.value = matchPrev || matchPref || expiries[0];
    }
    if (requestedType === 'CE' || requestedType === 'PE') {
      const expiry = expirySelect.value;
      if (expiry && !data.chains[expiry]) {
        const response = await fetch(`/api/commodities/option-chain?symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(expiry)}`, { cache: 'no-store' });
        if (seq !== _ptMcxLoadSeq || $i('pt-symbol')?.value !== symbol) return;
        if (response.ok) data.chains[expiry] = await response.json();
      }
      const rows = data.chains[expiry]?.chain?.rows || [];
      const strikes = Array.from(new Set(rows.map(row => Number(row.strike)).filter(Number.isFinite))).sort((a,b)=>a-b);
      if (override?.strike != null && Number.isFinite(Number(override.strike)) && !strikes.includes(Number(override.strike))) {
        strikes.push(Number(override.strike));
        strikes.sort((a,b)=>a-b);
      }
      strikeSelect.replaceChildren(...strikes.map(strike => new Option(String(strike), String(strike))));
      strikeSelect.disabled = !strikes.length;
      if (strikes.length) {
        if (prevStrike && strikes.includes(Number(prevStrike))) {
          strikeSelect.value = String(Number(prevStrike));
        } else {
          const near = data.quotes[expiry]?.LTP || data.chains[expiry]?.chain?.spot;
          strikeSelect.value = String(near ? strikes.reduce((a,b)=>Math.abs(b-near)<Math.abs(a-near)?b:a) : strikes[0]);
        }
      }
    } else {
      strikeSelect.replaceChildren(new Option('N/A',''));
      strikeSelect.disabled = true;
    }
    if (_ptMcxPreferredOverride === override) _ptMcxPreferredOverride = null;
  } catch (_) {
    if (hint) hint.textContent = `LTP: MCX data unavailable for ${symbol}`;
  }
  ptUpdateLotSizeHint();
  ptUpdateLtpHint();
  ptRefreshOrderDepthWindow();
  if (PT_MCX_REFRESH_TIMER === null) {
    PT_MCX_REFRESH_TIMER = window.setInterval(async () => {
      const panel = $i('pt-order-panel');
      if (document.hidden || !panel?.classList.contains('open')) return;
      const symbolNow = $i('pt-symbol')?.value;
      if (!ptIsCommoditySymbol(symbolNow)) return;
      const current = PT_MCX_DATA.get(symbolNow);
      const expiryNow = $i('pt-expiry')?.value;
      const quote = current?.quotes?.[expiryNow];
      if (quote) {
        const which = current.contracts?.find(item => item.expiry === expiryNow)?.which || 'NEAR';
        try {
          const response = await fetch(`/api/commodities/quote?symbol=${encodeURIComponent(symbolNow)}&which=${which}`, { cache: 'no-store' });
          if (response.ok) {
            const payload = await response.json();
            if (payload.quote && current.quotes[expiryNow]) {
              current.quotes[expiryNow] = payload.quote;
              ptUpdateLtpHint();
            }
          }
        } catch (_) {}
      }
      const instrumentType = $i('pt-instype')?.value;
      if ((instrumentType === 'CE' || instrumentType === 'PE')
          && Date.now() - (current.chainUpdatedAt || 0) >= 10000
          && !current.chainRefreshPending) {
        current.chainRefreshPending = true;
        try {
          const response = await fetch(`/api/commodities/option-chain?symbol=${encodeURIComponent(symbolNow)}&expiry=${encodeURIComponent(expiryNow)}`, { cache: 'no-store' });
          if (response.ok && $i('pt-symbol')?.value === symbolNow && $i('pt-expiry')?.value === expiryNow) {
            current.chains[expiryNow] = await response.json();
            current.chainUpdatedAt = Date.now();
            ptUpdateLtpHint();
          }
        } catch (_) {
        } finally {
          current.chainRefreshPending = false;
        }
      }
    }, 1500);
  }
}

function ptRefreshStrikeOptions(){
  const instype = $i('pt-instype').value;
  const symbol = $i('pt-symbol').value;
  if (ptIsCommoditySymbol(symbol)) {
    ptLoadMcxOrderData(symbol, instype);
    return;
  }
  const strikeSel = $i('pt-strike');
  if(instype !== 'CE' && instype !== 'PE'){
    strikeSel.innerHTML = '';
    strikeSel.appendChild(new Option('N/A', ''));
    ptUpdateLtpHint();
    return;
  }
  const expiry = $i('pt-expiry').value;
  const sameSymbol = AppState.wsState && AppState.wsState.symbol === symbol;
  let rows = [];
  if(sameSymbol){
    if(AppState.wsState.chains && AppState.wsState.chains[expiry]) rows = AppState.wsState.chains[expiry];
    else if(expiry && expiry === AppState.wsState.expiry) rows = AppState.wsState.chain || [];
  }
  const prevStrike = strikeSel.value;
  strikeSel.innerHTML = '';
  if(!rows.length){
    strikeSel.appendChild(new Option('No strikes — pick an expiry', ''));
    ptUpdateLtpHint();
    return;
  }
  const strikes = rows.map(r=>r.strike).sort((a,b)=>a-b);
  strikes.forEach(sk=> strikeSel.appendChild(new Option(fmtI(sk), sk)));
  const atm = sameSymbol ? activeAtm(AppState.wsState) : null;
  const keep = strikes.map(String).includes(prevStrike) ? prevStrike
    : (atm && strikes.includes(atm) ? String(atm) : String(strikes[0]));
  strikeSel.value = keep;
  ptUpdateLtpHint();
}

// Looks up the live LTP for whatever the form currently has selected and
// (a) shows it in the "LTP:" hint line, and (b) auto-fills the limit
// price field so LIMIT orders don't require the price to be typed by
// hand. Only overwrites the price if the user hasn't already typed
// something different from the last value we auto-filled, so manual
// overrides aren't clobbered on the next tick.
let _ptLastAutoLimit = null;
// Shared LTP lookup, usable both by the main panel form (via ptFindLiveLtp,
// which reads the pt-* <select> values) and by the quick popover / strategy
// leg execution (which have their own symbol/expiry/strike already in
// hand). Centralizing this means every order path checks price
// availability the same way instead of each guessing independently.
function ptResolveLtp(symbol, instrument_type, expiry, strike){
  if (ptIsCommoditySymbol(symbol)) {
    const normExp = ptNormalizeExpiry(expiry);
    const data = PT_MCX_DATA.get(symbol);
    if (data) {
      if (instrument_type === 'FUT') {
        const directQuote = data.quotes[expiry]
          || Object.entries(data.quotes || {}).find(([k]) => normExp && ptNormalizeExpiry(k) === normExp)?.[1];
        if (Number(directQuote?.LTP) > 0) return Number(directQuote.LTP);
      } else {
        const optionType = String(instrument_type || '').toUpperCase();
        const chainPayload = data.chains[expiry]
          || Object.entries(data.chains || {}).find(([k]) => normExp && ptNormalizeExpiry(k) === normExp)?.[1];
        const contract = (chainPayload?.chain?.rows || []).find(item =>
          Number(item.strike) === Number(strike)
          && String(item.type || '').toUpperCase() === optionType
        );
        if (Number(contract?.ltp) > 0) return Number(contract.ltp);
      }
    }
    const activeCtx = ptActiveChainContext();
    if (activeCtx && String(activeCtx.symbol || '').toUpperCase() === String(symbol || '').toUpperCase()) {
      if (instrument_type === 'FUT') {
        const ctxExp = ptNormalizeExpiry(activeCtx.futureExpiry || '');
        if ((!normExp || !ctxExp || normExp === ctxExp) && Number(activeCtx.spot) > 0) {
          return Number(activeCtx.spot);
        }
      } else if ((instrument_type === 'CE' || instrument_type === 'PE') && expiry && strike != null && !isNaN(strike)) {
        const ctxChains = activeCtx.chains || {};
        const matchedKey = Object.keys(ctxChains).find(k => k === expiry || (normExp && ptNormalizeExpiry(k) === normExp));
        const rows = (matchedKey && ctxChains[matchedKey])
          || ((!normExp || ptNormalizeExpiry(activeCtx.expiry) === normExp) ? (activeCtx.chain || []) : []);
        const row = rows.find(r => Number(r.strike) === Number(strike));
        if (row) {
          const v = instrument_type === 'CE' ? row.ceLTP : row.peLTP;
          if (v !== null && v !== undefined && !isNaN(v) && Number(v) > 0) return Number(v);
        }
      }
    }
    return null;
  }
  if(!AppState.wsState) return null;
  const sameSymbol = AppState.wsState.symbol === symbol;
  if(instrument_type === 'INDEX' || instrument_type === 'EQ'){
    const cached = AppState.wsState.indexQuotes && AppState.wsState.indexQuotes[symbol];
    return parseFloat(sameSymbol ? AppState.wsState.spot : (cached && cached.spot)) || null;
  }
  if(!sameSymbol) return null;
  if(instrument_type === 'FUT') return parseFloat(AppState.wsState.futLTP || AppState.wsState.future || AppState.wsState.spot) || null;
  if(!expiry || strike == null || isNaN(strike)) return null;
  let rows = (AppState.wsState.chains && AppState.wsState.chains[expiry]) ? AppState.wsState.chains[expiry]
    : (expiry === AppState.wsState.expiry ? (AppState.wsState.chain||[]) : []);
  const row = rows.find(r=>r.strike===strike);
  if(!row) return null;
  const v = instrument_type==='CE' ? row.ceLTP : row.peLTP;
  return (v === null || v === undefined || isNaN(v)) ? null : v;
}

function ptFindLiveLtp(){
  const instype = $i('pt-instype').value;
  const symbol  = $i('pt-symbol').value;
  const expiry  = $i('pt-expiry').value;
  const strike  = parseFloat($i('pt-strike').value);
  return ptResolveLtp(symbol, instype, expiry, strike);
}

let _ptQuantityTouched = false;

// The form accepts exchange units. Derivative quantities must be exact
// multiples of the resolved lot size; the paper engine still receives lots.
function ptKnownLotSizeForSymbol(symbol){
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return null;
  const cached = typeof ptGetLotSize === 'function' ? ptGetLotSize(sym) : null;
  if (cached != null) return cached;
  if (ptIsCommoditySymbol(sym)) {
    const mcxData = PT_MCX_DATA.get(sym);
    const mcxLot = Number(
      Object.values(mcxData?.quotes || {}).find(q => Number(q?.LotSize) > 0)?.LotSize
      || Object.values(mcxData?.chains || {}).find(c => Number(c?.chain?.lot_size) > 0)?.chain?.lot_size
      || (typeof window !== 'undefined' && window.commodityPrices && String(window.commodityPrices.symbol || '').toUpperCase() === sym
        ? (window.commodityPrices.latestChainPayload?.chain?.lot_size || window.commodityPrices.latestQuote?.LotSize)
        : 0)
    );
    if (Number.isInteger(mcxLot) && mcxLot > 0) {
      if (typeof ptSetAuthoritativeLotSize === 'function') ptSetAuthoritativeLotSize(sym, mcxLot);
      return mcxLot;
    }
  }
  return null;
}

function ptUpdateLotSizeHint(){
  const hint = $i('pt-lotsize-hint');
  if(!hint) return;
  const qtyInput = $i('pt-qty');
  const instrumentType = $i('pt-instype').value;
  const isCash = instrumentType === 'INDEX' || instrumentType === 'EQ';
  const symbol = $i('pt-symbol').value;
  const lot = ptUnitsPerLot(symbol, instrumentType, ptKnownLotSizeForSymbol(symbol));
  hint.style.display = '';
  if(qtyInput) qtyInput.placeholder = isCash ? 'Shares / units' : 'Units';
  if(lot == null){
    ptSyncQuantityStep(qtyInput, null);
    hint.textContent = 'Quantity in units · lot size resolving…';
    return;
  }
  ptSyncQuantityStep(qtyInput, lot, { resetIfUntouched: true, touched: _ptQuantityTouched });
  const units = Number(qtyInput.value);
  if(isCash){
    hint.textContent = Number.isInteger(units) && units > 0 ? units + ' units' : 'Enter a positive whole number of units';
    return;
  }
  if(!Number.isInteger(units) || units <= 0){
    hint.textContent = 'Enter units in multiples of ' + lot;
    return;
  }
  if(units % lot !== 0){
    hint.textContent = 'Quantity must be a multiple of lot size ' + lot;
    return;
  }
  const lots = units / lot;
  hint.textContent = 'Lot size: ' + lot + ' units · ' + lots + ' lot' + (lots === 1 ? '' : 's');
}

function ptUpdateLtpHint(){
  const ltp = ptFindLiveLtp();
  const hint = $i('pt-ltp-hint');
  if(hint) hint.textContent = 'LTP: ' + (ltp!=null ? ptFmtN(ltp,2) : '—');
  const priceInput = $i('pt-limitprice');
  const type = $i('pt-ordtype').value;
  if(priceInput && ltp!=null && type==='LIMIT'){
    const cur = priceInput.value;
    if(cur === '' || parseFloat(cur) === _ptLastAutoLimit){
      priceInput.value = ltp;
      _ptLastAutoLimit = ltp;
    }
  }
}

// Reads and validates the single-leg MARKET/LIMIT order form.
function ptGatherOrderFromForm(){
  const symbol = $i('pt-symbol').value;
  const instrument_type = $i('pt-instype').value;
  const expiry = $i('pt-expiry').value.trim();
  const strikeRaw = $i('pt-strike').value;
  const strike = strikeRaw === '' ? null : parseFloat(strikeRaw);
  const side = $i('pt-side').value;
  const qty_units = Number($i('pt-qty').value);
  const lotSize = ptUnitsPerLot(symbol, instrument_type, ptKnownLotSizeForSymbol(symbol));
  const qty_lots = Number.isInteger(qty_units) && lotSize != null && qty_units % lotSize === 0
    ? qty_units / lotSize : null;
  const order_type = $i('pt-ordtype').value;
  const limitRaw = $i('pt-limitprice').value;
  const limit_price = limitRaw === '' ? null : parseFloat(limitRaw);

  if((instrument_type === 'CE' || instrument_type === 'PE') && (!expiry || strike === null)){
    return { error: 'Expiry + strike required for CE/PE' };
  }
  if(!Number.isInteger(qty_units) || qty_units <= 0){
    return { error: 'Quantity must be a positive whole number of units' };
  }
  if(lotSize == null){
    return { error: 'Lot size is still resolving for this symbol' };
  }
  if(qty_lots == null){
    return { error: 'Quantity must be a multiple of ' + lotSize + ' units (one lot)' };
  }
  if(order_type === 'LIMIT'
     && (limit_price === null || !Number.isFinite(limit_price) || limit_price <= 0)){
    return { error: 'Positive limit price required for LIMIT orders' };
  }
  if(order_type !== 'MARKET' && order_type !== 'LIMIT'){
    return { error: `${order_type} is not supported by the paper simulator` };
  }

  // This is the actual fix for "price not picking, order being rejected":
  // MARKET orders never carry a client-side price (the server is meant to
  // price the fill off its own latest tick) — but if the option chain
  // simply hasn't delivered an LTP yet for this exact expiry/strike (fresh
  // page load, symbol just switched, illiquid/far strike, or a mismatch
  // between the selected symbol and what the backend is currently
  // streaming), the order was going out anyway and coming back rejected
  // with no clear reason. Catch that here, before it's sent, with an
  // explanation instead of a silent round-trip failure.
  if(order_type === 'MARKET' && ptFindLiveLtp() == null){
    return { error: 'No live price yet for this instrument — order not sent. Wait a moment for the next tick, or switch to LIMIT and enter a price.' };
  }

  // No client-side price is ever sent for MARKET orders — the WS handler
  // in ws_server_live.py is expected to price the fill off the SAME tick's
  // option chain / futures / spot LTP server-side (per place_order()'s
  // current_ltp param), so the panel only sends order intent.
  //
  const order = { symbol, instrument_type, expiry, strike, side, qty_lots, order_type, limit_price };
  return { order };
}

function ptSubmitOrder(){
  const errEl = $i('pt-err');
  errEl.style.color = 'var(--neg,#e74c3c)';
  errEl.textContent = '';
  const { order, error } = ptGatherOrderFromForm();
  if(error){ errEl.textContent = error; return; }
  ptDispatchOrder(order, errEl, $i('pt-submit-btn'));
}

function ptShowOrderPanelPreservingForm(){
  const orderPanel = $i('pt-order-panel');
  const portfolioPanel = $i('pt-portfolio-panel');
  if(!orderPanel) return;
  const hiddenBehindPortfolio = Boolean(
    portfolioPanel && portfolioPanel.classList.contains('open')
    && orderPanel.classList.contains('open')
    && !orderPanel.classList.contains('trade-panel-foreground')
  );
  if(!orderPanel.classList.contains('open') || hiddenBehindPortfolio){
    toggleOrderPanel({ preserveForm: true });
    return;
  }
  if(portfolioPanel && portfolioPanel.classList.contains('open')){
    portfolioPanel.classList.add('trade-panel-background');
  }
  orderPanel.classList.add('trade-panel-foreground');
  if(typeof ptPositionPanelNear === 'function'){
    const chartOpen = Boolean(document.querySelector('#price-chart-modal.open'));
    ptPositionPanelNear('pt-order-panel', chartOpen ? 'price-chart-order-host' : 'pt-order-toggle-btn');
  }
}

function ptOpenOrderFormForSpec(spec){
  if(!spec || !spec.symbol){
    ptToast('Contract details are unavailable for ordering', 'err');
    return false;
  }
  const symbol = String(spec.symbol || '').trim().toUpperCase();
  const isCommodity = ptIsCommoditySymbol(symbol) || String(spec.exchange || '').toUpperCase() === 'MCX';
  if(Number(spec.lot_size) > 0 && typeof ptSetAuthoritativeLotSize === 'function'){
    ptSetAuthoritativeLotSize(symbol, Number(spec.lot_size));
  }
  ptSetOrderSymbolFilter(isCommodity ? 'commodities' : 'equity', false);
  const symbolSelect = $i('pt-symbol');
  if(!symbolSelect) return false;
  if(isCommodity && !Array.from(symbolSelect.options).some(option => option.value === symbol)){
    if (!PT_COMMODITY_SYMBOLS.includes(symbol)) PT_COMMODITY_SYMBOLS.push(symbol);
    _ptSymbolUniverseSig = '';
    ptPopulateOrderSymbols(AppState.wsState && AppState.wsState.fnoSymbols, symbol);
    ptSetOrderSymbolFilter('commodities', false);
  }
  if(!Array.from(symbolSelect.options).some(option => option.value === symbol)){
    const targetLabel = isCommodity ? 'MCX Commodities' : 'Stocks';
    let targetGroup = Array.from(symbolSelect.querySelectorAll('optgroup'))
      .find(group => group.label === targetLabel)
      || Array.from(symbolSelect.querySelectorAll('optgroup'))
        .find(group => !group.hidden);
    if(!targetGroup){
      targetGroup = document.createElement('optgroup');
      targetGroup.label = targetLabel;
      symbolSelect.appendChild(targetGroup);
    }
    targetGroup.appendChild(new Option(symbol, symbol));
  }
  const rawInst = String(spec.instrument_type || 'CE').trim().toUpperCase();
  const assetClass = (rawInst === 'INDEX' || rawInst === 'EQ') ? 'EQ'
    : (rawInst === 'FUT' ? 'FUT' : 'OPT');
  const resolvedInst = assetClass === 'EQ'
    ? (ptIsIndexSymbolForOrder(symbol) ? 'INDEX' : 'EQ')
    : (assetClass === 'FUT' ? 'FUT' : (rawInst === 'PE' ? 'PE' : 'CE'));
  const targetExpiry = String(spec.expiry || '').trim();
  if(isCommodity){
    _ptMcxPreferredOverride = {
      symbol,
      expiry: targetExpiry,
      strike: assetClass === 'OPT' && spec.strike != null && !isNaN(Number(spec.strike)) ? Number(spec.strike) : null,
    };
  }
  symbolSelect.value = symbol;
  _ptSymbolTouched = true;
  $i('pt-asset-class').value = assetClass;
  $i('pt-asset-toggle').querySelectorAll('.pt-toggle-btn').forEach(button => {
    button.classList.toggle('active', button.dataset.value === assetClass);
  });
  if(assetClass === 'OPT'){
    $i('pt-instype').value = resolvedInst;
    $i('pt-option-type-toggle').querySelectorAll('.pt-toggle-btn').forEach(button => {
      button.classList.toggle('active', button.dataset.value === resolvedInst);
    });
  } else {
    $i('pt-instype').value = resolvedInst;
  }
  const eqBtn = $i('pt-asset-toggle')?.querySelector('[data-value="EQ"]');
  if(eqBtn){
    eqBtn.disabled = isCommodity;
    eqBtn.title = isCommodity ? 'MCX commodities trade FUT and OPT contracts' : '';
  }
  const optionRow = $i('pt-option-type-row');
  if(optionRow) optionRow.style.display = assetClass === 'OPT' ? '' : 'none';

  symbolSelect.dispatchEvent(new Event('change'));

  const expirySelect = $i('pt-expiry');
  if(targetExpiry && assetClass !== 'EQ'){
    const normTarget = typeof ptNormalizeExpiry === 'function' ? ptNormalizeExpiry(targetExpiry) : targetExpiry;
    const matchedExp = Array.from(expirySelect.options).find(option =>
      option.value === targetExpiry || (normTarget && typeof ptNormalizeExpiry === 'function' && ptNormalizeExpiry(option.value) === normTarget)
    );
    if(matchedExp){
      expirySelect.value = matchedExp.value;
      delete expirySelect.dataset.prefilled;
    } else {
      expirySelect.appendChild(new Option(targetExpiry, targetExpiry));
      expirySelect.value = targetExpiry;
      expirySelect.dataset.prefilled = '1';
    }
    expirySelect.disabled = false;
  }
  if(!isCommodity){
    ptRefreshStrikeOptions();
  }

  const strikeSelect = $i('pt-strike');
  if(assetClass === 'OPT' && spec.strike != null && !isNaN(Number(spec.strike))){
    const strikeNum = Number(spec.strike);
    const matchedStrike = Array.from(strikeSelect.options).find(option => Number(option.value) === strikeNum);
    if(matchedStrike){
      strikeSelect.value = matchedStrike.value;
    } else {
      strikeSelect.appendChild(new Option(fmtI(strikeNum), String(strikeNum)));
      strikeSelect.value = String(strikeNum);
    }
    strikeSelect.disabled = false;
  }

  const side = String(spec.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  $i('pt-side').value = side;
  $i('pt-side-toggle').querySelectorAll('.pt-toggle-btn').forEach(button => {
    button.classList.toggle('active', button.dataset.value === side);
  });

  const lotSize = ptUnitsPerLot(symbol, resolvedInst, spec.lot_size || ptKnownLotSizeForSymbol(symbol));
  if(spec.requireLotSize && lotSize == null){
    ptToast('Cannot prefill order until its lot size is resolved', 'err');
    return false;
  }
  let qtyUnits = null;
  if(Number.isInteger(Number(spec.qty_units)) && Number(spec.qty_units) > 0){
    qtyUnits = Number(spec.qty_units);
  } else if(Number.isInteger(Number(spec.qty_lots)) && Number(spec.qty_lots) > 0 && lotSize != null){
    qtyUnits = Number(spec.qty_lots) * lotSize;
  } else if(lotSize != null){
    qtyUnits = lotSize;
  }
  if(qtyUnits != null && qtyUnits > 0){
    $i('pt-qty').value = qtyUnits;
    _ptQuantityTouched = true;
  } else {
    _ptQuantityTouched = false;
  }

  const rawOrderType = String(spec.order_type || '').toUpperCase();
  const orderType = rawOrderType === 'LIMIT' ? 'LIMIT' : 'MARKET';
  $i('pt-ordtype').value = orderType;
  $i('pt-ordtype-toggle').querySelectorAll('.pt-toggle-btn').forEach(button => {
    button.classList.toggle('active', button.dataset.value === orderType);
  });
  $i('pt-limitprice').value = spec.limit_price != null && Number(spec.limit_price) > 0
    ? String(spec.limit_price)
    : '';
  $i('pt-ordtype').dispatchEvent(new Event('change'));
  ptUpdateLotSizeHint();
  ptUpdateLtpHint();
  ptShowOrderPanelPreservingForm();

  const error = $i('pt-err');
  if(error){
    error.style.color = 'var(--text-muted,#888)';
    error.textContent = spec.notice || 'Contract prefilled — review side, qty & price, then click Place Order.';
  }
  if(spec.toastMessage) ptToast(spec.toastMessage, 'ok');
  return true;
}
window.ptOpenOrderFormForSpec = ptOpenOrderFormForSpec;

function ptRepeatOrder(orderId){
  const orders = (AppState.wsState && AppState.wsState.orders) || [];
  const order = orders.find(item => String(item.id || item.order_id || item.client_order_id) === String(orderId));
  if(!order){
    ptToast('Order details are no longer available — refresh the order log', 'err');
    return;
  }
  const orderType = String(order.order_type || '').toUpperCase();
  if(!['MARKET', 'LIMIT'].includes(orderType)){
    ptToast('Only MARKET and LIMIT orders can be repeated from the Order GUI', 'err');
    return;
  }
  ptOpenOrderFormForSpec({
    symbol: order.symbol,
    instrument_type: order.instrument_type,
    expiry: order.expiry,
    strike: order.strike,
    side: order.side,
    qty_lots: order.qty_lots,
    lot_size: order.lot_size,
    order_type: orderType,
    limit_price: orderType === 'LIMIT' ? order.limit_price : null,
    requireLotSize: true,
    notice: 'Order copied from history — review details, then click Place Order to submit again.',
    toastMessage: 'Order copied to Order Entry for review',
  });
}
window.ptRepeatOrder = ptRepeatOrder;

// Opens a small BUY/SELL popover anchored to the LTP cell that was
// clicked in the option chain, so an order can be placed against that
// exact strike without ever touching the main panel's dropdowns. The
// popover host (#pt-quick-popover) plus its click-away/Escape dismissal
// are mounted once by paper-trading-shared.js's ptMountSharedHosts().
function ptOpenQuickOrder(evt, strike, instrument_type, ltp){
  evt.stopPropagation();
  const anchorRect = evt.currentTarget.getBoundingClientRect();
  const pop = $i('pt-quick-popover');
  if(!pop) return;
  const chainData = ptActiveChainContext();
  const wsState = AppState.wsState || {};
  const isCommodityMode = window.dashboardInstrumentMode === 'commodity'
    || chainData.instrumentMode === 'commodity'
    || chainData.instrument === 'MCX_FUT';
  const symbol = isCommodityMode
    ? (chainData.symbol || window.commodityActiveSymbol || $i('symbolSelect')?.value || '')
    : (wsState.symbol || chainData.symbol || $i('symbolSelect')?.value || '');
  const activeSelectedExpiry = (typeof app !== 'undefined' && app.chain && app.chain.selectedExpiry) || null;
  const expiry = isCommodityMode
    ? (chainData.expiry || window.commodityPrices?.expiry || activeSelectedExpiry || '')
    : (wsState._activeExpiry || activeSelectedExpiry || chainData.expiry || wsState.expiry || '');
  if (symbol && Number(chainData.lotSize) > 0 && typeof ptSetAuthoritativeLotSize === 'function') {
    ptSetAuthoritativeLotSize(symbol, chainData.lotSize);
  }
  const liveMode = window.ptIsLiveMode && window.ptIsLiveMode();
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const activeRows = (expiry && chainData.chains && Array.isArray(chainData.chains[expiry]))
    ? chainData.chains[expiry]
    : (Array.isArray(chainData.chain) ? chainData.chain : []);
  const strikeRow = activeRows.find(r => Number(r.strike) === Number(strike)) || null;
  const quickDepth = ptResolveOptionDepth(strikeRow, instrument_type);
  const depthSummaryText = ptFormatDepthSummary(quickDepth);
  const depthHtml = ptRenderMarketDepthHtml(quickDepth, { compact: true, clickablePrices: true });
  pop.innerHTML = `
    <div class="pt-qp-hdr"><span>${esc(symbol)} ${fmtI(strike)} ${esc(instrument_type)}</span><div class="pt-qp-hdr-actions"><button type="button" class="pt-qp-chart" title="Open option price chart">📈 Chart</button><button type="button" class="pt-qp-close" onclick="$i('pt-quick-popover').style.display='none'" aria-label="Close quick order">✕</button></div></div>
    <div class="pt-qp-mode-row"><span id="pt-qp-mode-label">${liveMode ? 'LIVE TRADING' : 'PAPER TRADING'}</span><button type="button" id="pt-qp-mode-toggle" class="pt-mode-toggle ${liveMode ? 'live' : 'paper'}" onclick="ptToggleLiveMode()" title="${liveMode ? 'Switch back to paper trading' : 'Enable live trading mode'}" aria-label="${liveMode ? 'Switch to paper trading' : 'Switch to live trading'}">${liveMode ? 'Switch to Paper' : 'Switch to Live'}</button></div>
    <div class="pt-qp-ltp">LTP: ${ltp!=null ? ptFmtN(ltp,2) : '—'} &nbsp;|&nbsp; ${esc(expiry||'—')}</div>
    <div class="pt-qp-row">
      <input id="pt-qp-qty" type="number" min="1" step="1" value="1" placeholder="Units">
      <div class="pt-toggle-group" id="pt-qp-ordtype-toggle" role="group" aria-label="Order type">
        <button type="button" class="pt-toggle-btn active" data-value="MARKET" aria-pressed="true">MARKET</button>
        <button type="button" class="pt-toggle-btn" data-value="LIMIT" aria-pressed="false">LIMIT</button>
      </div>
      <select id="pt-qp-ordtype" style="display:none;"><option value="MARKET">MARKET</option><option value="LIMIT">LIMIT</option></select>
    </div>
    <div id="pt-qp-lotsize-hint" class="pt-qp-lotsize-hint"></div>
    <div class="pt-qp-row" id="pt-qp-pricerow" style="display:none;">
      <input id="pt-qp-price" type="number" min="0.05" step="0.05" placeholder="Limit price" value="${ltp!=null?esc(ltp):''}">
    </div>
    <details class="pt-qp-depth">
      <summary><span class="pt-qp-depth-title">Market Depth</span><span class="pt-qp-depth-sum">${esc(depthSummaryText)}</span><span class="pt-qp-depth-chev" aria-hidden="true">▸</span></summary>
      ${depthHtml}
    </details>
    <div class="pt-qp-btns">
      <button type="button" class="pt-qp-buy">BUY</button>
      <button type="button" class="pt-qp-sell">SELL</button>
    </div>
  `;
  const chartBtn = pop.querySelector('.pt-qp-chart');
  if (chartBtn) chartBtn.onclick = () => openOptionChartModal(symbol, expiry, Number(strike), instrument_type, ltp != null ? Number(ltp) : null);
  const buyBtn = pop.querySelector('.pt-qp-buy');
  if (buyBtn) buyBtn.onclick = () => ptQuickSubmit('BUY', strike, instrument_type, expiry);
  const sellBtn = pop.querySelector('.pt-qp-sell');
  if (sellBtn) sellBtn.onclick = () => ptQuickSubmit('SELL', strike, instrument_type, expiry);
  const priceRow = $i('pt-qp-pricerow');
  const priceInput = $i('pt-qp-price');
  // The common quick-order field rule sets width:0 for side-by-side fields.
  // Make this single-field row explicit so LIMIT's price input can render.
  priceRow.style.display = 'none';
  priceRow.style.flexWrap = 'wrap';
  priceInput.style.flex = '1 1 100%';
  priceInput.style.width = '100%';
  priceInput.style.minWidth = '100%';
  const qpOrdTypeSelect = $i('pt-qp-ordtype');
  const qpOrdTypeToggle = $i('pt-qp-ordtype-toggle');
  const syncQuickOrderType = (nextType) => {
    const resolved = String(nextType || '').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
    qpOrdTypeSelect.value = resolved;
    qpOrdTypeToggle?.querySelectorAll('.pt-toggle-btn').forEach((btn) => {
      const active = btn.dataset.value === resolved;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    priceRow.style.display = resolved === 'LIMIT' ? 'flex' : 'none';
    // LIMIT adds a price row. Re-clamp using the expanded popup's actual
    // height so its Buy/Sell buttons don't end up below the viewport.
    if (pop._ptQpKeepInViewport) pop._ptQpKeepInViewport();
  };
  qpOrdTypeSelect.onchange = (e) => syncQuickOrderType(e.target.value);
  qpOrdTypeToggle?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pt-toggle-btn');
    if (!btn || btn.classList.contains('active')) return;
    syncQuickOrderType(btn.dataset.value);
  });
  pop.querySelectorAll('[data-depth-price]').forEach(btn => {
    btn.onclick = () => {
      const targetSide = btn.dataset.depthSide === 'SELL' ? 'SELL' : 'BUY';
      priceInput.value = btn.dataset.depthPrice || '';
      syncQuickOrderType('LIMIT');
      buyBtn?.classList.toggle('is-depth-selected', targetSide === 'BUY');
      sellBtn?.classList.toggle('is-depth-selected', targetSide === 'SELL');
      (targetSide === 'SELL' ? sellBtn : buyBtn)?.focus?.({ preventScroll: true });
    };
  });
  // Same lot-size/total-qty hint and stepping as the main panel, keyed off the
  // symbol this popover was opened for (not the main panel's pt-symbol, which
  // may point at a different scrip).
  const qpQty = $i('pt-qp-qty');
  let qpQtyTouched = false;
  function ptQpUpdateLotSizeHint(){
    const lot = ptUnitsPerLot(symbol, instrument_type, ptKnownLotSizeForSymbol(symbol));
    ptSyncQuantityStep(qpQty, lot, { resetIfUntouched: true, touched: qpQtyTouched });
    if(lot == null){
      $i('pt-qp-lotsize-hint').textContent = 'Quantity in units · lot size resolving…';
      return;
    }
    const units = Number(qpQty.value);
    if(!Number.isInteger(units) || units <= 0 || units % lot !== 0){
      $i('pt-qp-lotsize-hint').textContent = 'Enter units in multiples of lot size ' + lot;
      return;
    }
    const lots = units / lot;
    $i('pt-qp-lotsize-hint').textContent = 'Lot size: ' + lot + ' units · ' + lots + ' lot' + (lots === 1 ? '' : 's');
  }
  qpQty.addEventListener('input', ()=>{
    qpQtyTouched = true;
    ptQpUpdateLotSizeHint();
  });
  ptQpUpdateLotSizeHint();
  const pad = 12;
  pop.style.display = 'block';
  pop.classList.toggle('live-mode', !!liveMode);
  pop._ptQpKeepInViewport = function(){
    const rect = pop.getBoundingClientRect();
    const gap = 8;
    const below = window.innerHeight - anchorRect.bottom - pad - gap;
    const above = anchorRect.top - pad - gap;
    const maxLeft = window.innerWidth - rect.width - pad;
    const maxTop = window.innerHeight - rect.height - pad;
    const left = Math.max(pad, Math.min(anchorRect.left, maxLeft));
    let top = pad;
    if(rect.height <= below) top = anchorRect.bottom + gap;
    else if(rect.height <= above) top = anchorRect.top - rect.height - gap;
    else top = Math.max(pad, Math.min(anchorRect.top, maxTop));
    pop.style.left = left + 'px';
    pop.style.top = Math.max(pad, Math.min(top, maxTop)) + 'px';
  };
  pop._ptQpKeepInViewport();
  pop.querySelector('.pt-qp-depth')?.addEventListener('toggle', () => pop._ptQpKeepInViewport());
}
window.ptOpenQuickOrder = ptOpenQuickOrder;

function ptQuickSubmit(side, strike, instrument_type, expiry){
  const qty_units = Number($i('pt-qp-qty').value);
  const chainData = ptActiveChainContext();
  const wsState = AppState.wsState || {};
  const isCommodityMode = window.dashboardInstrumentMode === 'commodity'
    || chainData.instrumentMode === 'commodity'
    || chainData.instrument === 'MCX_FUT';
  const symbol = isCommodityMode
    ? (chainData.symbol || window.commodityActiveSymbol || $i('symbolSelect')?.value || '')
    : (wsState.symbol || chainData.symbol || $i('symbolSelect')?.value || '');
  const lotSize = ptUnitsPerLot(symbol, instrument_type, chainData.lotSize || ptKnownLotSizeForSymbol(symbol));
  const qty_lots = Number.isInteger(qty_units) && lotSize != null && qty_units % lotSize === 0
    ? qty_units / lotSize : null;
  const order_type = $i('pt-qp-ordtype').value;
  const limitRaw = $i('pt-qp-price').value;
  const limit_price = limitRaw === '' ? null : parseFloat(limitRaw);
  if(!Number.isInteger(qty_units) || qty_units <= 0){ ptToast('Quantity must be a positive whole number of units', 'err'); return; }
  if(lotSize == null){ ptToast('Lot size is still resolving for this symbol', 'err'); return; }
  if(qty_lots == null){ ptToast('Quantity must be a multiple of lot size ' + lotSize + ' units', 'err'); return; }
  if(order_type==='LIMIT' && (limit_price===null || !Number.isFinite(limit_price) || limit_price <= 0)){ ptToast('Positive limit price required', 'err'); return; }
  // Same guard as the main panel: don't send a MARKET order the backend
  // has no price to fill, re-checked live (not the possibly-stale LTP the
  // popover was opened with) since some time may have passed while typing.
  if(order_type==='MARKET' && ptResolveLtp(symbol, instrument_type, expiry, strike) == null){
    ptToast('No live price yet for this strike — order not sent', 'err');
    return;
  }
  const payload = {
    symbol, instrument_type, expiry, strike, side,
    qty_lots, order_type, limit_price
  };
  ptDispatchOrder(payload, null);
  $i('pt-quick-popover').style.display = 'none';
}
window.ptQuickSubmit = ptQuickSubmit;

// Price Chart's compact order strip resolves its visible CALL/PUT choice
// to a concrete active-expiry CE/PE contract before handing it here. Route
// that contract through the same validated paper/live dispatch path as the
// main Order Entry and option-chain quick-order controls.
window.pcPlaceOrder = function(payload){
  const instrument_type = payload.instrument_type;
  const limit_price = payload.orderType === 'MARKET' ? null : payload.price;
  const quantity = Number(payload.quantity);
  const lotSize = ptUnitsPerLot(payload.symbol, instrument_type, ptKnownLotSizeForSymbol(payload.symbol));
  const qty_lots = Number.isInteger(quantity) && quantity > 0 && lotSize != null && quantity % lotSize === 0
    ? quantity / lotSize : null;
  if(!payload.expiry || !Number.isFinite(Number(payload.strike)) || !['CE','PE'].includes(instrument_type)){
    ptToast('No valid CALL/PUT contract is selected', 'err');
    return;
  }
  if(lotSize == null){
    ptToast('Lot size is still resolving for this symbol', 'err');
    return;
  }
  if(qty_lots == null){
    ptToast('Quantity must be a positive multiple of lot size ' + lotSize + ' units', 'err');
    return;
  }
  if(payload.orderType === 'MARKET' && ptResolveLtp(payload.symbol, instrument_type, payload.expiry, Number(payload.strike)) == null){
    ptToast('No live option price yet — order not sent', 'err');
    return;
  }
  if(payload.orderType === 'LIMIT' && (!Number.isFinite(Number(limit_price)) || Number(limit_price) <= 0)){
    ptToast('Enter a positive option limit price', 'err');
    return;
  }
  ptDispatchOrder({
    symbol: payload.symbol,
    instrument_type,
    expiry: payload.expiry,
    strike: Number(payload.strike),
    side: payload.side,
    qty_lots,
    order_type: payload.orderType,
    limit_price: payload.orderType === 'MARKET' ? null : Number(limit_price),
  }, null);
};

// Calendar-spread legs are labeled "NEAR"/"FAR" (see the leg pill display
// and the Order/Trade Log's Expiry column) rather than a real date — that's
// fine for display, but it's exactly why "current LTP required, FAR and
// NEAR both" MARKET orders were getting rejected: the label "FAR"/"NEAR"
// was being sent as-is in the order payload and used as-is for the live
// LTP lookup, and neither the option chain (AppState.wsState.chain/.chains) nor
// the backend engine has any entry keyed by the literal string "FAR" or
// "NEAR" — only real "DD-Mon-YYYY" dates. This resolves the label to an
// actual expiry date (nearest available for NEAR, farthest available for
// FAR) before it's ever used for pricing or sent to the server. Real date
// strings pass through untouched.
function ptResolveStrategyExpiry(expiry){
  if(!expiry) return expiry;
  const norm = String(expiry).trim().toUpperCase();
  if (typeof window !== 'undefined' && window.dashboardInstrumentMode === 'commodity') {
    const mcxExpiries = Array.isArray(window.commodityPrices?.latestChainPayload?.expiries)
      ? window.commodityPrices.latestChainPayload.expiries
      : (typeof _data !== 'undefined' && _data?.expiry ? [_data.expiry] : []);
    if (!mcxExpiries.length) return expiry;
    if (norm === 'NEAR' || norm === 'FAR') {
      return norm === 'NEAR' ? mcxExpiries[0] : mcxExpiries[mcxExpiries.length - 1];
    }
    const normInput = ptNormalizeExpiry(expiry);
    const matched = mcxExpiries.find(e => e === expiry || (normInput && ptNormalizeExpiry(e) === normInput));
    return matched || mcxExpiries[0];
  }
  if(!AppState.wsState) return expiry;
  // Execution can only use expiries whose chains are actually loaded and
  // priceable. expiryDates also contains distant calendar dates that the
  // live payload does not carry, so using its last entry for FAR produced
  // an order the server could never price.
  const loadedDates = Object.keys(AppState.wsState.chains || {});
  const dates = loadedDates.length ? loadedDates
    : ((AppState.wsState.expiryDates && AppState.wsState.expiryDates.length)
      ? AppState.wsState.expiryDates : []);
  if(!dates.length) return expiry;
  // renderExpiryOptions() builds the expiry <select> by iterating
  // expiryDates in the order the backend sends them — i.e. chronological,
  // nearest first — so first/last here mirrors that same assumption.
  if(norm === 'NEAR' || norm === 'FAR'){
    return norm === 'NEAR' ? dates[0] : dates[dates.length - 1];
  }
  // BUGFIX: real "DD-Mon-YYYY" dates used to be passed straight through
  // untouched on the assumption that a real date is always safe to send
  // as-is. That's false once you account for where these dates come
  // from: _data.strategies is a client-cached strategy suggestion,
  // generated once and re-rendered on every tick without being
  // regenerated — so s.expiry/l.expiry can go stale the moment the
  // front-month expiry rolls (e.g. "24-Jun" is still sitting in a cached
  // suggestion after 24-Jun has actually expired). Sending that straight
  // to the backend gets a hard REJECTED ("abrupt expiry") instead of
  // trading the leg at all, while the live expiry (e.g. "14-Jul") the
  // user actually sees on the chain works fine. Guard against that by
  // checking the date is still one of the currently listed expiries;
  // if it's rolled off, fall back to the nearest live expiry instead of
  // trusting a contract the live chain no longer recognizes.
  if(!dates.includes(expiry)){
    return dates[0];
  }
  return expiry;
}

// Lets the Strategy Payoff panel place orders too — one leg, or the whole
// strategy at once. Both route through ptDispatchOrder() so toasts,
// pending rows, and the portfolio/orders refresh behave exactly like an
// order placed from the main panel or the option-chain quick popover.
// No client-side LTP is sent for MARKET orders here either — same reason
// as ptSubmitOrder(): the server prices the fill off its own latest tick.
//
// BUGFIX: this used to let any exception from ptDispatchOrder() (or the
// renderPaperTradingPanel() call buried at the end of _ptSendOrderNow())
// propagate straight out. That's fine for a single order, but multi-leg
// callers fire several ptExecuteLeg() calls back-to-back in one JS turn —
// the Decision Engine box's "Execute" button chains them with semicolons
// in one onclick, and ptExecuteStrategy() below chains them in a
// .forEach() — and in both cases an uncaught throw on leg N aborts every
// leg after it with no error surfaced, which looked exactly like "only
// the first leg executed." Wrapping the body here means one bad leg can
// never silently swallow the rest of a batch.
function ptExecuteLeg(symbol, expiry, strike, instrument_type, side, lots, ltp){
  try {
    if(!symbol){ ptToast('No active symbol — cannot execute leg', 'err'); return false; }
    const liveLtp = ptResolveLtp(symbol, instrument_type, expiry, Number(strike));
    if(!(liveLtp > 0)){
      ptToast('No live price for this leg — order not sent', 'err');
      return false;
    }
    const payload = {
      symbol, instrument_type, expiry, strike, side,
      qty_lots: lots || 1, order_type: 'MARKET', limit_price: null,
    };
    return ptDispatchOrder(payload, null) === true;
  } catch(e) {
    Logger.error('paper-trading', 'ptExecuteLeg failed', {symbol, expiry, strike, instrument_type, side, lots, ltp}, e);
    ptToast((side||'') + ' ' + (strike||'') + ' ' + (instrument_type||'') + ' — leg failed to send, see console', 'err');
    return false;
  }
}
window.ptExecuteLeg = ptExecuteLeg;

function ptExecuteStrategy(){
  if(_ptLiveMode){
    ptToast('Bulk live strategy blocked — confirm and place each leg individually', 'err');
    return;
  }
  const stratSel = document.getElementById('strat-select');
  const strikeSel = document.getElementById('strat-strike-select');
  if(!stratSel || !_data) return;
  const strats = _data.strategies || [];
  const s = strats[parseInt(stratSel.value) || 0];
  if(!s || !(s.legs || []).length) return;

  // Same strike-shift logic renderStratPayoff() uses, so what gets
  // executed matches exactly what the payoff chart / leg pills show.
  const atm = _data.atm || _data.spot || _data.spotPrice || 0;
  const selectedStrike = strikeSel && strikeSel.value ? parseFloat(strikeSel.value) : atm;
  const offset = selectedStrike - (atm || selectedStrike);
  const symbol = _data.symbol || '';
  const expiry = s.expiry || _data.expiry || '';

  const legs = s.legs;
  let sent = 0, skipped = 0;
  legs.forEach(l=>{
    const strike = (l.strike || atm) + offset;
    // Prefer the leg's own expiry (calendar spreads) over the blanket
    // strategy-level expiry — see the matching note in renderStratPayoff() —
    // then resolve NEAR/FAR labels to a real date (ptResolveStrategyExpiry)
    // so the order actually carries something the engine can price.
    const legExpiry = ptResolveStrategyExpiry(l.expiry || expiry);
    if(ptExecuteLeg(symbol, legExpiry, strike, (l.type||'').toUpperCase(), l.action, l.lots || 1, parseFloat(l.ltp))) sent++;
    else skipped++;
  });
  if(sent) ptToast('Sent ' + sent + ' leg' + (sent===1?'':'s') + (skipped?' · '+skipped+' skipped':'') + ' — ' + (s.name || 'Strategy'), skipped?'warn':'ok');
  else ptToast('Strategy not sent — no displayed leg has a live priceable contract', 'err');
}
window.ptExecuteStrategy = ptExecuteStrategy;

// Decision Engine box's "▶ Execute" button — same idea as ptExecuteStrategy()
// above (re-read the live source of legs at click time, execute each
// through the now fail-safe ptExecuteLeg()), just sourced from
// _data.decision.autoStrategy instead of the Strategy Payoff panel's
// selected strategy. No strike-shift offset here since the decision box
// has no strike picker of its own — legs execute at the strikes shown.
function ptExecuteDecisionStrategy(){
  if(_ptLiveMode){
    ptToast('Bulk live strategy blocked — confirm and place each leg individually', 'err');
    return;
  }
  if(!_data){ ptToast('No live data yet — nothing to execute', 'err'); return; }
  const decision = _data.decision || {};
  const userRiskPlanReady = window.ptDecisionRiskPlanReady
    ? window.ptDecisionRiskPlanReady(decision) : false;
  if(decision.executeRecommended !== true
      && !(decision.executionEligible === true && userRiskPlanReady)){
    const reason = decision.strategyCaution || decision.tradeabilityReason || 'Decision Engine does not recommend execution';
    ptToast('Decision strategy not sent — ' + reason, 'err');
    return;
  }
  const auto = decision.autoStrategy || {};
  const legs = auto.legs || [];
  if(!legs.length){ ptToast('No strategy legs to execute', 'err'); return; }
  const symbol = _data.symbol || '';
  let sent = 0, skipped = 0;
  legs.forEach(l=>{
    const ltp = parseFloat(l.ltp);
    const legExpiry = ptResolveStrategyExpiry(l.expiry || auto.expiry || _data.expiry || '');
    if(ptExecuteLeg(symbol, legExpiry, l.strike||0, (l.type||'').toUpperCase(), l.action, l.lots||1, ltp)) sent++;
    else skipped++;
  });
  if(sent) ptToast('Executing ' + sent + ' leg' + (sent===1?'':'s') + ' — ' + (auto.name || 'Strategy'), 'ok');
  else ptToast('No legs had a live price — nothing sent', 'err');
}
window.ptExecuteDecisionStrategy = ptExecuteDecisionStrategy;

// The explicit per-trade plan is local to the user's browser and scoped to
// the exact symbol/expiry/action/strike. It can enable only the user-triggered
// strategy path above; backend automatic execution still requires the
// canonical executeRecommended flag, which remains false until a server-side
// risk-plan workflow exists.
const PT_RISK_PLAN_AUTOFILL_KEY = 'mterminals-risk-plan-autofill-v1';

function ptFormatRiskExampleLevel(value){
  const n = Number(value);
  if(!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN', {
    maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
  });
}

function ptIsRiskPlanAutoFillEnabled(){
  try { return localStorage.getItem(PT_RISK_PLAN_AUTOFILL_KEY) === 'true'; }
  catch (_) { return false; }
}

function ptSetRiskPlanAutoFillEnabled(enabled){
  try { localStorage.setItem(PT_RISK_PLAN_AUTOFILL_KEY, enabled ? 'true' : 'false'); }
  catch (_) { /* Storage may be disabled. */ }
}

function ptComputeAutoRiskPlan(data, decision){
  const d = data || _data || {};
  const dec = decision || d.decision || {};
  const auto = dec.autoStrategy && typeof dec.autoStrategy === 'object' ? dec.autoStrategy : {};
  const levels = dec.confirmationLevels && typeof dec.confirmationLevels === 'object' ? dec.confirmationLevels : {};
  const bias = String(dec.bias || d.compositeBias || '').toUpperCase();
  const isBull = bias === 'BULLISH';
  const isBear = bias === 'BEARISH';
  const isCommodity = d.instrument === 'MCX_FUT' || window.dashboardInstrumentMode === 'commodity';
  const spot = Number(d.spot) || 0;
  const atm = Number(d.atm) || (typeof activeAtm === 'function' ? Number(activeAtm(d)) : 0) || Math.round(spot);
  const peWall = d.peWall != null && Number.isFinite(Number(d.peWall)) ? Number(d.peWall) : (levels.belowSupport != null ? Number(levels.belowSupport) : null);
  const ceWall = d.ceWall != null && Number.isFinite(Number(d.ceWall)) ? Number(d.ceWall) : (levels.aboveResistance != null ? Number(levels.aboveResistance) : null);
  const lotSizeNum = Number(d.lotSize);
  const lotSize = Number.isFinite(lotSizeNum) && lotSizeNum > 0 ? lotSizeNum : 50;
  const netPrem = Number(auto.netPremium);
  const explicitMaxLoss = Number(auto.maxLoss);
  const isCredit = Number.isFinite(netPrem) && netPrem > 0;
  const perLotRisk = Number.isFinite(explicitMaxLoss) && explicitMaxLoss > 0
    ? explicitMaxLoss
    : Number.isFinite(netPrem) && netPrem !== 0
      ? Math.max(100, Math.abs(netPrem) * lotSize * (isCredit ? 1.5 : 0.5))
      : Math.max(500, (spot > 0 ? spot * 0.005 : 35) * lotSize);

  const wsState = typeof AppState !== 'undefined' ? AppState.wsState : null;
  const fundSummary = typeof window.ptComputeFundSummary === 'function' ? window.ptComputeFundSummary(wsState) : null;
  const availableFund = fundSummary && Number.isFinite(Number(fundSummary.fund)) && Number(fundSummary.fund) > 0
    ? Number(fundSummary.fund)
    : (typeof PT_STARTING_CAPITAL === 'number' ? PT_STARTING_CAPITAL : 500000);
  const riskBudget = availableFund * 0.015;
  const confidence = Number(dec.confidence) || 0;
  const dte = Number(d.dte);
  const rawLots = perLotRisk > 0 ? Math.max(1, Math.min(5, Math.floor(riskBudget / perLotRisk) || 1)) : 1;
  const positionSizeLots = String((dte === 0 || confidence < 55) ? 1 : rawLots);
  const maximumLoss = String(Math.max(100, Math.round(perLotRisk * Number(positionSizeLots))));

  const invalidation = isBull
    ? (peWall != null ? `Spot below ${ptFormatRiskExampleLevel(peWall)} (PE wall)` : atm ? `Spot below ${ptFormatRiskExampleLevel(atm)}` : 'Spot breaks intraday support')
    : isBear
      ? (ceWall != null ? `Spot above ${ptFormatRiskExampleLevel(ceWall)} (CE wall)` : atm ? `Spot above ${ptFormatRiskExampleLevel(atm)}` : 'Spot breaks intraday resistance')
      : (peWall != null && ceWall != null
        ? `Spot breaks ${ptFormatRiskExampleLevel(peWall)}–${ptFormatRiskExampleLevel(ceWall)} range`
        : atm ? `Spot breaks outside ${ptFormatRiskExampleLevel(atm)} straddle band` : 'Spot breaks intraday range');

  const target = isBull && ceWall != null
    ? `target ${ptFormatRiskExampleLevel(ceWall)} (CE wall)`
    : isBear && peWall != null
      ? `target ${ptFormatRiskExampleLevel(peWall)} (PE wall)`
      : isCredit ? 'target 50% credit' : 'target 1.5x risk';
  const commodityExitTime = typeof getCommodityIntradayExitTime === 'function' ? getCommodityIntradayExitTime() : '23:15';
  const exitTime = isCommodity ? commodityExitTime : (dte === 0 ? '15:00' : '15:15');
  const exitPlan = `Stop at invalidation or ₹${ptFormatRiskExampleLevel(maximumLoss)}; ${target}; exit by ${exitTime}`;
  const lotHint = Number.isFinite(lotSizeNum) && lotSizeNum > 0
    ? `1 (${lotSizeNum.toLocaleString('en-IN')} qty/lot)`
    : '1 lot';

  return { invalidation, positionSizeLots, maximumLoss, exitPlan, lotHint };
}

function ptLegacyDecisionRiskPlanKey(decision, context = {}){
  const d = decision || {};
  return ['mterminals-risk-plan-v1', context.symbol || _data?.symbol || '', context.expiry || _data?.expiry || '',
    d.actionType || '', d.suggestedStrike == null ? '' : d.suggestedStrike].join(':');
}

function ptDecisionRiskPlanKey(decision, context = {}){
  if(context.key) return context.key;
  const symbol = String(context.symbol || _data?.symbol || '').trim().toUpperCase();
  const expiry = String(context.expiry || _data?.expiry || '').trim().toUpperCase() || 'DEFAULT';
  return ['mterminals-risk-plan-v1', symbol, expiry].join(':');
}

function ptGetDecisionRiskPlan(decision, context = {}){
  try {
    const stableKey = ptDecisionRiskPlanKey(decision, context);
    let raw = localStorage.getItem(stableKey);
    if(!raw){
      const legacyKey = ptLegacyDecisionRiskPlanKey(decision, context);
      if(legacyKey !== stableKey) raw = localStorage.getItem(legacyKey);
    }
    const value = JSON.parse(raw || '{}');
    const lots = Number(value.positionSizeLots);
    const loss = Number(value.maximumLoss);
    const complete = Boolean(String(value.invalidation || '').trim())
      && Number.isInteger(lots) && lots > 0
      && Number.isFinite(loss) && loss > 0
      && Boolean(String(value.exitPlan || '').trim());
    const missing = [];
    if(!String(value.invalidation || '').trim()) missing.push('Invalidation point');
    if(!Number.isInteger(lots) || lots <= 0) missing.push('Position size');
    if(!Number.isFinite(loss) || loss <= 0) missing.push('Maximum loss');
    if(!String(value.exitPlan || '').trim()) missing.push('Exit plan');
    return {...value, complete, missing};
  } catch (_) { return {complete:false}; }
}

function ptResolveDecisionRiskPlan(data, decision, context = {}){
  const saved = ptGetDecisionRiskPlan(decision, context);
  const autoFillOn = ptIsRiskPlanAutoFillEnabled();
  if(!autoFillOn) return saved;
  if(saved.complete && saved.source === 'manual') return saved;
  const algo = ptComputeAutoRiskPlan(data, decision);
  const next = {
    invalidation: algo.invalidation,
    positionSizeLots: algo.positionSizeLots,
    maximumLoss: algo.maximumLoss,
    exitPlan: algo.exitPlan,
    source: 'algo',
  };
  try {
    localStorage.setItem(ptDecisionRiskPlanKey(decision, context), JSON.stringify(next));
  } catch (_) { /* Storage may be disabled. */ }
  return ptGetDecisionRiskPlan(decision, context);
}

function ptDecisionRiskPlanReady(decision){
  return ptGetDecisionRiskPlan(decision).complete === true;
}

function ptSaveDecisionRiskPlan(input, source = 'manual'){
  // Use the form containing the edited field. Commodity and primary
  // dashboards can temporarily leave more than one decision surface in the
  // document, so selecting the first plan globally can save against a
  // different symbol/expiry and make the user's invalidation look lost.
  const box = input?.closest?.('[data-risk-plan]')
    || document.activeElement?.closest?.('[data-risk-plan]')
    || document.querySelector('[data-risk-plan]');
  if(!box || !_data) return;
  const decision = _data.decision || {};
  const plan = { source };
  box.querySelectorAll('[data-risk-field]').forEach(field => { plan[field.dataset.riskField] = field.value.trim(); });
  const context = {symbol: box.dataset.riskSymbol, expiry: box.dataset.riskExpiry, key: box.dataset.riskPlanKey};
  const key = box.dataset.riskPlanKey || ptDecisionRiskPlanKey(decision, context);
  try { localStorage.setItem(key, JSON.stringify(plan)); }
  catch (_) { /* Storage may be disabled; execution remains blocked. */ }
  const saved = ptGetDecisionRiskPlan(decision, context);
  const heading = box.querySelector('.decision-risk-plan-heading > strong');
  const summary = box.querySelector('.decision-risk-plan-state');
  const status = box.querySelector('.decision-risk-plan-status');
  const setupEligible = box.dataset.executionEligible === 'true';
  if(heading) heading.textContent = saved.complete ? 'Per-trade risk plan' : 'Before entry: complete your risk plan';
  if(summary) summary.textContent = saved.complete ? (setupEligible ? 'Complete' : 'Plan complete · setup blocked') : 'Required';
  const verdict = box.closest('.verdict')?.querySelector('.verdict-tradeability')
    || document.querySelector('.verdict-tradeability');
  if(verdict && saved.complete){
    verdict.textContent = setupEligible ? 'PAPER READY' : 'CONDITIONAL';
    verdict.classList.remove('tradeable', 'no-trade');
    verdict.classList.add('conditional');
  } else if(verdict && !saved.complete){
    verdict.textContent = verdict.dataset.defaultLabel || 'CONDITIONAL';
    verdict.classList.remove('tradeable', 'no-trade', 'conditional');
    verdict.classList.add(verdict.dataset.defaultClass || 'conditional');
  }
  if(status) status.textContent = saved.complete
    ? (setupEligible
      ? (saved.source === 'algo'
        ? 'Auto-filled by risk algo (1.5% capital cap). Review or edit anytime; user-triggered paper strategy is available.'
        : 'Saved for this setup. The user-triggered paper strategy is available.')
      : `${saved.source === 'algo' ? 'Auto-filled by risk algo' : 'Saved'}. Setup blocked: ${box.dataset.blockingReason || 'another readiness check is failing.'}`)
    : 'Complete all four fields to enable the user-triggered paper strategy action.';
  if(typeof window.renderStratPayoff === 'function' && document.getElementById('strat-select')){
    window.renderStratPayoff();
  }
}

function ptFillDecisionRiskPlanExample(trigger, source = 'manual'){
  const box = trigger?.closest?.('[data-risk-plan]')
    || document.querySelector('[data-risk-plan]');
  if(!box) return;
  const computed = _data ? ptComputeAutoRiskPlan(_data, _data.decision || {}) : null;
  let firstInput = null;
  box.querySelectorAll('[data-risk-field]').forEach((input) => {
    const fieldName = input.dataset.riskField;
    const val = (computed && computed[fieldName]) || input.dataset.riskExample || '';
    if(val) input.value = val;
    if(!firstInput) firstInput = input;
  });
  if(firstInput) ptSaveDecisionRiskPlan(firstInput, source);
}

function ptToggleDecisionRiskPlanAutoFill(trigger){
  const next = !ptIsRiskPlanAutoFillEnabled();
  ptSetRiskPlanAutoFillEnabled(next);
  const box = trigger?.closest?.('[data-risk-plan]')
    || document.querySelector('[data-risk-plan]');
  if(box){
    const btn = box.querySelector('.decision-risk-plan-autofill-btn');
    if(btn){
      btn.classList.toggle('active', next);
      btn.setAttribute('aria-pressed', next ? 'true' : 'false');
      btn.textContent = next ? 'Auto-fill: ON' : 'Auto-fill: OFF';
    }
    if(next) ptFillDecisionRiskPlanExample(trigger, 'algo');
  }
}

window.ptDecisionRiskPlanKey = ptDecisionRiskPlanKey;
window.ptGetDecisionRiskPlan = ptGetDecisionRiskPlan;
window.ptResolveDecisionRiskPlan = ptResolveDecisionRiskPlan;
window.ptComputeAutoRiskPlan = ptComputeAutoRiskPlan;
window.ptIsRiskPlanAutoFillEnabled = ptIsRiskPlanAutoFillEnabled;
window.ptDecisionRiskPlanReady = ptDecisionRiskPlanReady;
window.ptSaveDecisionRiskPlan = ptSaveDecisionRiskPlan;
window.ptFillDecisionRiskPlanExample = ptFillDecisionRiskPlanExample;
window.ptToggleDecisionRiskPlanAutoFill = ptToggleDecisionRiskPlanAutoFill;

// BUGFIX: the symbol/expiry/strike/LTP sync below used to live AFTER the
// `if(!wsState.portfolio) return;` guard in the orchestrator, which meant
// NONE of it ever ran until the backend started sending {type:"portfolio",...}
// messages. That message type needs separate wiring into
// ws_server_live.py (see the note above sendWsMessage() in
// paper-trading-shared.js) and may not be hooked up yet — but the option
// chain (which is what actually drives the expiry/strike dropdowns)
// arrives via a completely different, already-working WS message stream.
// So this sync must not be blocked on `portfolio` existing at all — only
// portfolio-tracker.js's P&L/positions/orders rendering genuinely needs
// it. Called directly from portfolio-tracker.js's renderPaperTradingPanel()
// orchestrator, before that guard.
function ptSyncFormFromWsState(wsState){
  // BUGFIX: pt-symbol is prefilled from AppState.wsState.symbol at mount time, but
  // ptMountPanel() runs on DOMContentLoaded — before connectWebSocket()'s
  // first tick — so AppState.wsState.symbol is usually still unknown then and the
  // dropdown silently falls back to whatever's first in PT_LOT_SIZES
  // (NIFTY). Nothing ever re-synced it once the real symbol arrived, so if
  // the backend was actually streaming e.g. BANKNIFTY the form stayed
  // pinned to NIFTY forever and expiry/strike lookups never matched.
  const symSel = $i('pt-symbol');
  const prevSymbol = symSel ? symSel.value : '';
  const isCommodityMode = typeof window !== 'undefined' && window.dashboardInstrumentMode === 'commodity';
  const activeModeSymbol = isCommodityMode
    ? (window.commodityActiveSymbol || window.commodityPrices?.symbol || '')
    : wsState.symbol;
  if (isCommodityMode && !_ptSymbolTouched) {
    _ptSymbolFilter = 'commodities';
  }
  const preferredSymbol = !_ptSymbolTouched ? activeModeSymbol : (symSel && symSel.value);
  ptPopulateOrderSymbols(wsState.fnoSymbols, preferredSymbol);
  if(symSel && !_ptSymbolTouched && activeModeSymbol && symSel.value !== activeModeSymbol
     && Array.from(symSel.options).some(o=>o.value===activeModeSymbol)){
    symSel.value = activeModeSymbol;
  }
  const symbolChanged = Boolean(symSel && symSel.value && symSel.value !== prevSymbol);
  if (symbolChanged) {
    _ptQuantityTouched = false;
    $i('pt-asset-class')?.dispatchEvent(new Event('change'));
    ptRefreshExpiryStrikeOptions();
  }

  // BUGFIX: this used to check `!$i('pt-expiry').options.length`, which is
  // never true once the placeholder option ("Expiry…" / "No data — switch
  // to symbol first") has been added — i.e. always, right after mount. That
  // made the dropdown get stuck showing the placeholder forever whenever
  // the panel mounted before the very first WS tick arrived (the common
  // case on page load), since nothing ever re-triggered the refresh once
  // real chain data showed up. Instead: re-populate whenever the select is
  // still in its "disabled/no data" state AND live data that actually
  // matches the form's current symbol has since become available.
  const expSel = $i('pt-expiry');
  const instypeNow = $i('pt-instype') ? $i('pt-instype').value : '';
  const needsExpiryNow = instypeNow === 'CE' || instypeNow === 'PE' || instypeNow === 'FUT';
  const curSymbol = symSel ? symSel.value : '';
  const equityReady = wsState.symbol === curSymbol
    && ((wsState.chains && Object.keys(wsState.chains).length) || wsState.expiry);
  const commodityReady = ptIsCommoditySymbol(curSymbol)
    && typeof window !== 'undefined' && window.commodityPrices
    && String(window.commodityPrices.symbol || '').toUpperCase() === curSymbol
    && Boolean(window.commodityPrices.latestChainPayload || window.commodityPrices.latestQuote);
  if(expSel && (expSel.disabled || expSel.dataset.prefilled === '1') && needsExpiryNow && (equityReady || commodityReady)){
    const keepExp = expSel.value;
    const keepStrike = $i('pt-strike')?.value;
    delete expSel.dataset.prefilled;
    ptRefreshExpiryStrikeOptions();
    if(keepExp && Array.from(expSel.options).some(o => o.value === keepExp)){
      expSel.value = keepExp;
      ptRefreshStrikeOptions();
    }
    const strikeSel = $i('pt-strike');
    if(strikeSel && keepStrike && Array.from(strikeSel.options).some(o => o.value === keepStrike)){
      strikeSel.value = keepStrike;
    }
  }
  ptUpdateLotSizeHint();
  ptUpdateLtpHint();
  ptRefreshOrderDepthWindow();
}
