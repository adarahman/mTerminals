// ============================================================
// modal-manager.js
// Extracted verbatim from panels-views.js, which had grown into five
// unrelated classes stapled into one 2200+ line file (OiFlowView,
// ExecView, StrategyView, SimulatorView, ModalManager). This is a pure
// code-motion split — ModalManager's body is byte-identical to what was
// previously the last class in panels-views.js — no behavior change.
//
// ModalManager is the single instance (app.modal, constructed in
// dashboard.js) that owns open/close + Escape-key handling for the native
// full-screen dashboard modals. The global shim layer keeps every
// existing onclick="..." attribute in DashboardPro.html and every
// cross-file bare call (data-service.js, dashboard-panels.js) working
// unchanged after this split — see dashboard.js's shim block for the
// full list.
//
// LOAD ORDER: must load after panels-views.js's other four classes are no
// longer a dependency (ModalManager doesn't reference them directly) but
// must load before dashboard.js, since dashboard.js's App constructor does
// `new ModalManager()`. See DashboardPro.html script order.
// ============================================================

class ModalManager {
  constructor() {
    this._activeModal = null;
    this._activeCloseFn = null;
    this._activeReopenFn = null;
    this._modalStack = [];
    this._transitioningModal = false;
    this._restoringModal = false;
    this._modalInvokers = new WeakMap();
    this._modalKeyHandlers = new WeakMap();
    this._modalBackdropHandlers = new WeakMap();
    this._modalDescriptors = new WeakMap();
    const uiSaved = typeof loadDashboardUiState === 'function' ? loadDashboardUiState() : {};
    const savedScrollTop = Number(uiSaved.optionChainScrollTop);
    this._optionChainScrollTop = uiSaved.optionChainScrollTop != null && Number.isFinite(savedScrollTop)
      ? savedScrollTop
      : undefined;
  }

  _persistModalState(){
  if (typeof saveDashboardUiState !== 'function') return;
  if (typeof app !== 'undefined' && app.ui && app.ui._restoringUiState) return;
  const activeModal = this._activeModal
    ? (this._modalDescriptors.get(this._activeModal) || { id: this._activeModal.id || null })
    : null;
  const modalStack = this._modalStack
    .map((entry) => this._modalDescriptors.get(entry.modal) || (entry.modal ? { id: entry.modal.id || null } : null))
    .filter((entry) => entry && entry.id);
  saveDashboardUiState({ activeModal, modalStack });
  }

  restorePersistedModals(activeModal, modalStack = [], savedChainScrollTop = null){
  const sequence = [...(Array.isArray(modalStack) ? modalStack : []), activeModal]
    .filter((entry) => entry && entry.id);
  if (!sequence.length) return;
  sequence.forEach((desc) => this._openByDescriptor(desc, savedChainScrollTop));
  this._persistModalState();
  }

  _openByDescriptor(desc, savedChainScrollTop = null){
  switch (desc.id) {
    case 'option-chain-modal':
      if (savedChainScrollTop != null && Number.isFinite(Number(savedChainScrollTop))) {
        this._optionChainScrollTop = Number(savedChainScrollTop);
      }
      this.openOptionChainModal();
      return;
    case 'oi-flow-modal':
      this.openOIDashboardModal();
      return;
    case 'price-chart-modal':
      if (desc.kind === 'ticker') {
        this.openEquityTickerChart(desc.symbol, desc.price, desc.pct);
      } else if (desc.kind === 'benchmark') {
        this.openBenchmarkChartModal(desc.benchmarkKey);
      } else if (desc.kind === 'option') {
        this.openOptionChartModal(desc.symbol, desc.expiry, desc.strike, desc.optType, desc.ltp, desc.change, desc.changePct);
      } else {
        this.openPriceChartModal();
      }
      return;
    case 'greeks-dashboard-modal':
      this.openGreeksModal();
      return;
    case 'fiidii-dashboard-modal':
      this.openFiiDiiModal();
      return;
    case 'iv-surface-modal':
      this.openIvSurfaceModal();
      return;
    case 'strat-payoff-modal':
      this.openStratPayoffModal();
      return;
    case 'strat-payoff-chart-modal':
      this.openStratPayoffChartModal();
      return;
    case 'sim-gex-modal':
      this.openSimGexModal();
      return;
    case 'simulator-focus-modal':
      this.openSimulatorFocusModal();
      return;
    case 'vol-oi-velocity-modal':
      this.openVolOiVelocityModal();
      return;
    case 'single-strike-detail-modal':
      if (desc.mode === 'spot' || desc.mode === 'options') this.openMarketInvestigation(desc.mode, desc.strike);
      else if (desc.mode === 'futures') this.openFuturesDetailReportModal();
      else if (Number.isFinite(Number(desc.strike))) this.openStrikeDetailReportModal(desc.strike);
      return;
    case 'strike-detail-report-modal':
      this.openInstitutionalStrikeReportModal();
      return;
    case 'greeks-chart-modal':
      this.openGreeksChartModal();
      return;
  }
  }

  // Defensive guard shared by every open*Modal() method below: closes any
  // other .oc-modal that's still marked 'open' before opening this one.
  // Every modal already closes itself via its own close*Modal()/Escape
  // handler, so in normal use this is a no-op — but if two "expand"
  // triggers ever fire back to back without a close in between (e.g. a
  // fast double-click, or a future modal added without wiring its own
  // close call first), this is what stops a second full-screen overlay
  // from silently stacking on top of the first instead of replacing it
  // (which reads as "both panels expanded, one of them blank" — the
  // first modal isn't actually empty, it's just hidden behind the
  // second).
  _openModal(modal, closeFn, options){
  if(!modal) return;

  let invoker = document.activeElement && document.activeElement !== document.body
    ? document.activeElement : null;

  // Keep a return stack when drilling down from one full-screen modal (e.g.
  // Option Chain -> Strike Detail or Option Chart) so Back/Escape returns to
  // the parent modal rather than dropping directly to the home screen.
  const existingIdx = this._modalStack.findIndex(entry => entry.modal === modal);
  if(existingIdx >= 0){
    this._modalStack.splice(existingIdx);
  }
  if(this._activeModal && this._activeModal !== modal && typeof this._activeCloseFn === 'function'){
    const parentModal = this._activeModal;
    const parentInvoker = this._modalInvokers.get(parentModal) || null;
    if(!this._restoringModal && typeof this._activeReopenFn === 'function'){
      this._modalStack.push({
        modal: parentModal,
        reopenFn: this._activeReopenFn,
        invoker: parentInvoker,
        returnFocusTo: invoker && parentModal.contains(invoker) ? invoker : null,
      });
    }
    if(invoker && parentModal.contains(invoker)){
      invoker = parentInvoker;
    }
    this._transitioningModal = true;
    try {
      this._activeCloseFn();
    } finally {
      this._transitioningModal = false;
    }
  }

  if(!this._restoringModal && invoker && invoker.isConnected) this._modalInvokers.set(modal, invoker);
  if(!(typeof app !== 'undefined' && app.ui && app.ui._restoringUiState)){
    if(typeof app !== 'undefined' && app.ui && typeof app.ui.cancelPendingModalRestore === 'function'){
      app.ui.cancelPendingModalRestore();
    }
  }

  this._activeModal = modal;
  this._activeCloseFn = typeof closeFn === 'function' ? closeFn : null;
  this._activeReopenFn = options && typeof options.reopenFn === 'function' ? options.reopenFn : null;
  this._modalDescriptors.set(modal, (options && options.persistDescriptor) || { id: modal.id || null });
  this._persistModalState();
  // These analytical surfaces are full-page focus workspaces, not popup
  // dialogs. Keep the existing ids/open functions for compatibility while
  // exposing the correct navigation semantics to assistive technology.
  // True dialog overlays (e.g. .u-modal-overlay popups like Backtest)
  // pass {dialog:true} to keep role=dialog/aria-modal=true instead.
  const asDialog = !!(options && options.dialog);
  modal.setAttribute('role', asDialog ? 'dialog' : 'region');
  modal.setAttribute('aria-modal', asDialog ? 'true' : 'false');
  modal.classList.add('open');
  document.body.classList.add('focus-workspace-open');
  if(window.eventBus) window.eventBus.emit('modal:open', { id: modal.id || null });

  const oldKeyHandler = this._modalKeyHandlers.get(modal);
  if(oldKeyHandler) modal.removeEventListener('keydown', oldKeyHandler);
  const oldBackdropHandler = this._modalBackdropHandlers.get(modal);
  if(oldBackdropHandler) modal.removeEventListener('click', oldBackdropHandler);

  const panel = modal.querySelector('.oc-modal-panel') || modal;
  if(!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');

  const focusableSelector = [
    'button:not([disabled])', 'a[href]', 'input:not([disabled])',
    'select:not([disabled])', 'textarea:not([disabled])', 'iframe',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  const keyHandler = (e) => {
    if(e.key === 'Escape'){
      const quickOrder = document.getElementById('pt-quick-popover');
      if(quickOrder && quickOrder.style.display !== 'none'){
        e.preventDefault();
        e.stopPropagation();
        quickOrder.style.display = 'none';
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if(typeof closeFn === 'function') closeFn();
      return;
    }
    if(e.key !== 'Tab') return;
    const focusables = Array.from(modal.querySelectorAll(focusableSelector))
      .filter(el => !el.hidden && el.offsetParent !== null);
    if(!focusables.length){
      e.preventDefault();
      panel.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if(e.shiftKey && document.activeElement === first){
      e.preventDefault(); last.focus();
    } else if(!e.shiftKey && document.activeElement === last){
      e.preventDefault(); first.focus();
    }
  };
  modal.addEventListener('keydown', keyHandler);
  this._modalKeyHandlers.set(modal, keyHandler);

  const backdropHandler = (e) => {
    if(e.target !== modal || !modal.classList.contains('open')) return;
    if(typeof closeFn === 'function') closeFn();
  };
  modal.addEventListener('click', backdropHandler);
  this._modalBackdropHandlers.set(modal, backdropHandler);

  requestAnimationFrame(() => {
    const preferred = modal.querySelector('.oc-modal-back') || modal.querySelector(focusableSelector);
    (preferred || panel).focus();
  });
}

  _closeModal(modal){
  if(!modal) return;
  modal.classList.remove('open');
  if(!document.querySelector('.oc-modal.open')){
    document.body.classList.remove('focus-workspace-open');
  }
  if(window.eventBus) window.eventBus.emit('modal:close', { id: modal.id || null });

  const keyHandler = this._modalKeyHandlers.get(modal);
  if(keyHandler) modal.removeEventListener('keydown', keyHandler);
  this._modalKeyHandlers.delete(modal);

  const backdropHandler = this._modalBackdropHandlers.get(modal);
  if(backdropHandler) modal.removeEventListener('click', backdropHandler);
  this._modalBackdropHandlers.delete(modal);

  if(this._activeModal === modal){
    this._activeModal = null;
    this._activeCloseFn = null;
    this._activeReopenFn = null;
  }

  if(this._transitioningModal) return;
  this._persistModalState();

  const invoker = this._modalInvokers.get(modal);
  this._modalInvokers.delete(modal);

  if(this._modalStack.length){
    const prev = this._modalStack.pop();
    if(prev && typeof prev.reopenFn === 'function'){
      this._restoringModal = true;
      try {
        prev.reopenFn();
      } finally {
        this._restoringModal = false;
      }
      this._persistModalState();
      if(prev.modal && prev.invoker && prev.invoker.isConnected){
        this._modalInvokers.set(prev.modal, prev.invoker);
      }
      if(prev.returnFocusTo && prev.returnFocusTo.isConnected){
        requestAnimationFrame(() => prev.returnFocusTo.focus());
      }
      return;
    }
  }

  if(invoker && invoker.isConnected){
    requestAnimationFrame(() => invoker.focus());
  }
}

  openOptionChainModal(){
  var modal = document.getElementById('option-chain-modal');
  var host = document.getElementById('option-chain-modal-body');
  if(!modal || !host) return;
  const isCommodity = window.dashboardInstrumentMode === 'commodity';
  const payload = (isCommodity && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function')
    ? (typeof window.commodityPrices._projectSharedData === 'function'
      ? window.commodityPrices._projectSharedData(window.commodityPrices._toSharedDashboardData())
      : window.commodityPrices._toSharedDashboardData())
    : (typeof _data !== 'undefined' && _data
      ? _data
      : ((window.AppState && AppState.wsState) || null));
  var table = document.getElementById('option-chain-table');
  if(!table && isCommodity && window.commodityPrices && typeof window.commodityPrices._renderSharedOptionChain === 'function'){
    window.commodityPrices._renderSharedOptionChain();
    table = document.getElementById('option-chain-table');
  }
  if(!table && payload && typeof app !== 'undefined' && app.chain && typeof app.chain.buildOptionChainTableHtml === 'function'){
    const hasRows = Array.isArray(payload.chain) && payload.chain.length > 0;
    if(hasRows){
      const template = document.createElement('template');
      template.innerHTML = app.chain.buildOptionChainTableHtml(payload, true).trim();
      const built = template.content.firstElementChild;
      if(built){
        built.hidden = false;
        built._syncedPayload = payload;
        built._syncedRange = typeof _chainRange !== 'undefined' ? _chainRange : '';
        host.querySelector?.('[data-oc-empty]')?.remove?.();
        host.appendChild(built);
        table = built;
      }
    }
  }
  if(table){
    host.querySelector?.('[data-oc-empty]')?.remove?.();
    table.hidden = false;
    host.appendChild(table);
    if(typeof app !== 'undefined' && app.chain) {
      app.chain.chainTableOpen = true;
      if(typeof app.chain.syncOptionChainTable === 'function' && payload){
        app.chain.syncOptionChainTable(payload);
      }
    }
    if(typeof setOptionChainLedgerView === 'function' && typeof app !== 'undefined' && app.chain){
      setOptionChainLedgerView(app.chain.chainLedgerView || 'positioning');
    }
  } else {
    const emptyMsg = window.dashboardInstrumentMode === 'stock'
      ? 'No option chain available for this cash stock.'
      : 'Awaiting option-chain data…';
    if(!host.querySelector?.('[data-oc-empty]')){
      host.innerHTML = `<div class="oic-empty" data-oc-empty="true">${emptyMsg}</div>`;
    } else {
      const el = host.querySelector('[data-oc-empty]');
      if(el) el.textContent = emptyMsg;
    }
  }
  if(payload && typeof this.renderOptionChainContext === 'function'){
    this.renderOptionChainContext(payload);
  } else {
    this._updateOptionChainContext();
  }
  this._openModal(modal, () => this.closeOptionChainModal(), {
    reopenFn: () => this.openOptionChainModal(),
  });
  const scroll = table && table.querySelector('.oc-native-scroll');
  if(scroll){
    if(Number.isFinite(this._optionChainScrollTop)){
      const savedTop = this._optionChainScrollTop;
      requestAnimationFrame(() => { scroll.scrollTop = savedTop; });
    } else if(typeof centerOptionChainOnAtm === 'function'){
      requestAnimationFrame(() => { centerOptionChainOnAtm('auto'); });
    }
  }
  if(!modal._ocNavWired){
    modal._ocNavWired = true;
    modal.addEventListener('keydown', (e) => {
      if(!modal.classList.contains('open')) return;
      const tag = e.target && e.target.tagName;
      if(tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const rows = Array.from(modal.querySelectorAll('#option-chain-table .oc-ledger-row'));
      if(!rows.length) return;
      if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){
        e.preventDefault();
        const curIdx = rows.findIndex((r) => r.classList.contains('focused'));
        const atmIdx = Math.max(0, rows.findIndex((r) => r.classList.contains('atm')));
        const baseIdx = curIdx >= 0 ? curIdx : atmIdx;
        const nextIdx = e.key === 'ArrowDown'
          ? Math.min(rows.length - 1, baseIdx + 1)
          : Math.max(0, baseIdx - 1);
        rows.forEach((r) => r.classList.remove('focused'));
        rows[nextIdx].classList.add('focused');
        rows[nextIdx].scrollIntoView({ block: 'nearest' });
      } else if(e.key === 'a' || e.key === 'A' || e.key === 'Home'){
        e.preventDefault();
        if(typeof centerOptionChainOnAtm === 'function') centerOptionChainOnAtm('smooth');
      } else if(e.key === 'Enter'){
        const focused = modal.querySelector('#option-chain-table .oc-ledger-row.focused');
        if(focused && e.target.closest('button') == null && typeof openOptionChainAtStrike === 'function'){
          e.preventDefault();
          openOptionChainAtStrike(focused.dataset.strike);
        }
      }
    });
  }
}

  _updateOptionChainContext(){
  if(typeof _data === 'undefined' || !_data) return;
  this.renderOptionChainContext(_data);
}

  // Shared right-pane card set for the Option Chain and Price Chart
  // modals — one renderer so the two panes can never drift apart again.
  // Card order is load-bearing: updatePriceChartLiveContext() patches
  // cards[0] (primary price), cards[1] (futures reference) and cards[2]
  // (positioning rows) by index, so keep primary → futures → positioning
  // first in that order.
  _futureDepthCardBodyHtml(d, esc, num){
  const raw = d && (d.futureDepth || d.depth);
  const norm = typeof window.ptNormalizeDepth === 'function' ? window.ptNormalizeDepth(raw, raw) : null;
  const hasBidAsk = norm && (norm.bidPrice != null || norm.askPrice != null || (norm.buy && norm.buy.length) || (norm.sell && norm.sell.length));
  if (!hasBidAsk) {
    return `<div class="focus-context-row"><span>Best Bid</span><b>—</b></div>
      <div class="focus-context-row"><span>Best Ask</span><b>—</b></div>
      <small>Awaiting live futures market depth</small>`;
  }
  const qtyText = (q) => q != null && Number.isFinite(Number(q)) && Number(q) > 0 ? ` × ${Math.round(Number(q)).toLocaleString('en-IN')}` : '';
  const bidTxt = norm.bidPrice != null ? `₹${num(norm.bidPrice, 2)}${qtyText(norm.bidQty)}` : '—';
  const askTxt = norm.askPrice != null ? `₹${num(norm.askPrice, 2)}${qtyText(norm.askQty)}` : '—';
  const crossed = norm.bidPrice != null && norm.askPrice != null && Number(norm.askPrice) < Number(norm.bidPrice);
  const spread = norm.bidPrice != null && norm.askPrice != null && !crossed ? Number(norm.askPrice) - Number(norm.bidPrice) : null;
  const depthTime = Number(d.futureDepthReceivedAt);
  const depthAge = Number.isFinite(depthTime) && depthTime > 0 ? Math.max(0, Math.floor((Date.now() - depthTime) / 1000)) : null;
  const depthStatus = depthAge == null ? 'Depth receipt time unavailable'
    : `${depthAge > 15 ? 'Stale · ' : ''}Received ${depthAge}s ago · ${d.futureDepthSource || 'Unknown source'}`;
  const totBid = norm.totalBidQty != null ? norm.totalBidQty : (norm.buy || []).reduce((s, r) => s + (r.qty || 0), 0);
  const totAsk = norm.totalAskQty != null ? norm.totalAskQty : (norm.sell || []).reduce((s, r) => s + (r.qty || 0), 0);
  const totalBook = totBid + totAsk;
  const bidPct = totalBook > 0 ? Math.round((totBid / totalBook) * 100) : null;
  const spreadRow = `<div class="focus-context-row"><span>Spread${bidPct != null ? ' · Book' : ''}</span><b>${spread != null ? `₹${num(spread, 2)}` : '—'}${bidPct != null ? ` · ${esc(`${bidPct}% Bid`)}` : ''}</b></div>`;
  const ratioBar = bidPct != null
    ? `<div class="mt-depth-bar" aria-label="Futures bid ask ratio"><i class="buy" style="width:${bidPct}%"></i><i class="sell" style="width:${100 - bidPct}%"></i></div>`
    : '';
  return `<div class="focus-context-row"><span>Best Bid</span><b class="positive">${esc(bidTxt)}</b></div>
    <div class="focus-context-row"><span>Best Ask</span><b class="negative">${esc(askTxt)}</b></div>
    ${spreadRow}${ratioBar}${d.instrument === 'MCX_FUT' ? `<small>${esc(crossed ? 'Crossed book · spread unavailable' : depthStatus)}</small>` : ''}`;
}

  _focusContextCardsHtml(d, options = {}){
  const omitChartLevels = Boolean(options && options.omitChartLevels);
  if (window.dashboardInstrumentMode === 'currency' && window.currencyRates) {
    d = window.currencyRates.projectPayload(d || {});
  }
  const dec=d.decision||{};
  const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,c=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
  const num=(v,digits=2)=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
    ? Number(v).toLocaleString('en-IN',{maximumFractionDigits:digits}) : '—';
  const signed=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
    ? `${Number(v)>=0?'+':''}${num(v,2)}` : '—';
  const bias=String(dec.bias||'WAIT').toUpperCase();
  const tone=bias.includes('BULL')?'bull':bias.includes('BEAR')?'bear':'neutral';
  const isCommodity=d.instrument==='MCX_FUT';
  const isCurrency=d.instrument==='CDS_FUT';
  const isFutures=isCommodity||isCurrency;
  const decisionBadge=`<div class="focus-context-decision ${tone}" data-fc="decision">
        <span class="focus-context-label">Decision engine</span>
        <strong>${esc(dec.bias||'WAIT')} · ${num(dec.confidence,0)}%</strong>
      </div>`;
  return `
    <section class="focus-context-card focus-context-primary" data-fc="primary">
      <div class="focus-context-head">
        <div>
          <span class="focus-context-label">${isCommodity?'Selected futures price':'Underlying'}</span>
          <strong>${esc(d.symbol)} <em>${isCommodity?'MCX FUT':isCurrency?'CDS FUT':'SPOT'}</em></strong>
        </div>
        ${decisionBadge}
      </div>
      <div class="focus-context-price-row">
        ${(()=>{const disp=(!isCommodity&&!isCurrency&&typeof resolveEquitySpotDisplay==='function')?resolveEquitySpotDisplay(d):d;return `<div class="focus-context-price">₹${num(disp.spot,2)}</div>
        <small class="focus-context-change ${Number(disp.spotChgPct)>=0?'positive':'negative'}">${signed(disp.spotChange)} · ${signed(disp.spotChgPct)}%</small>`;})()}
      </div>
    </section>
    <section class="focus-context-card" data-fc="futures">
      <div class="focus-context-futures-head"><span class="focus-context-label">${isCommodity?'Futures contract':'Futures reference'}</span></div>
      <strong>${esc(isCommodity?(d.futureContract||d.futureExpiry):(d.futuresExpiry||'NEAR'))}${isCommodity?'':` · ₹${num(isFutures?d.spot:d.future,2)}`}</strong>
      ${isCommodity?'':`<div class="focus-context-row"><span>Basis</span><b>${signed(d.basis)}</b></div>
      <div class="focus-context-row"><span>Syn Fut</span><b>${d.syntheticFuture!=null?`₹${num(d.syntheticFuture,2)}`:'—'}</b></div>
      <div class="focus-context-row"><span>Syn Basis</span><b>${d.syntheticBasis!=null?signed(d.syntheticBasis):'—'}</b></div>
      <small>${esc(d.futSignal||'Awaiting positioning')}</small>`}
    </section>
    <section class="focus-context-card" data-fc="positioning">
      <span class="focus-context-label">Positioning</span>
      <div class="focus-context-row"><span>OI PCR</span><b>${num(d.totalPCR,2)}</b></div>
      <div class="focus-context-row"><span>ΔOI PCR</span><b>${num(d.oiChgPCR,2)}</b></div>
      ${omitChartLevels ? '' : `<div class="focus-context-row"><span>Max pain</span><b>₹${num(d.maxPain,0)}</b></div>`}
    </section>
    ${omitChartLevels ? '' : `<section class="focus-context-card" data-fc="walls">
      <span class="focus-context-label">Key walls</span>
      <div class="focus-context-row"><span>CE resistance</span><b class="negative">₹${num(d.ceWall,0)}</b></div>
      <div class="focus-context-row"><span>PE support</span><b class="positive">₹${num(d.peWall,0)}</b></div>
    </section>`}
    <section class="focus-context-card" data-fc="volatility">
      <span class="focus-context-label">Volatility</span>
      <div class="focus-context-row"><span>ATM IV</span><b>${num(d.atmIV,2)}%</b></div>
      <div class="focus-context-row"><span>IV Rank</span><b>${num(d.ivRank,0)}</b></div>
      <div class="focus-context-row"><span>India VIX</span><b>${num(d.indiaVix,2)}</b></div>
    </section>
    ${(window.dashboardInstrumentMode !== 'stock' && (isCommodity || isCurrency || d.futureDepth || (Number(d.future) > 0))) ? `<section class="focus-context-card" data-fc="future-depth">
      <div class="focus-context-futures-head"><span class="focus-context-label">Futures Bid / Ask</span><button type="button" class="focus-context-depth-btn" onclick="openFuturesDetailReportModal()" title="Open Top-5 Bid/Ask depth &amp; Futures Investigation">5-Level →</button></div>
      <div class="focus-context-depth-body">${this._futureDepthCardBodyHtml(d, esc, num)}</div>
    </section>` : ''}`;
  }

  renderOptionChainContext(d){
  const host=document.getElementById('option-chain-context-grid');
  const layout=document.getElementById('option-chain-focus-grid');
  if(!host||!layout||!d)return;
  const allColumns=typeof app!=='undefined' && app.chain && app.chain.chainLedgerView==='all';
  layout.classList.toggle('dense-all',allColumns);
  host.innerHTML=this._focusContextCardsHtml(d);
  const meta=document.getElementById('option-chain-expiry-meta');
  if(meta){
    const chainRange=(typeof _chainRange!=='undefined')?_chainRange:null;
    const rangeText=Number(chainRange)===9999?'All strikes'
      :Number.isFinite(Number(chainRange))?'ATM ±'+Number(chainRange):'—';
    const dte=Number.isFinite(Number(d.dte))?`${Number(d.dte)}d`:'—';
    meta.textContent=`${d.expiry||'—'} · ${dte} · ${rangeText}`;
  }
}

  closeOptionChainModal(){
  var modal = document.getElementById('option-chain-modal');
  var table = document.getElementById('option-chain-table');
  var card = document.getElementById('chain-summary-card');
  if(table){
    const scroll = table.querySelector('.oc-native-scroll');
    this._optionChainScrollTop = scroll ? scroll.scrollTop : 0;
    if (typeof saveDashboardUiState === 'function') {
      saveDashboardUiState({ optionChainScrollTop: this._optionChainScrollTop });
    }
    table.hidden = true;
    if(card) card.appendChild(table);
  }
  if(typeof app !== 'undefined' && app.chain) app.chain.chainTableOpen = false;
  if(modal) this._closeModal(modal);
}

  openOIDashboardModal(){
  var modal = document.getElementById('oi-flow-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeOIDashboardModal());
  app.oiFlow.renderNativeChart(app.oiFlow.nativeChartMode || 'oi');
}

  closeOIDashboardModal(){
  var modal = document.getElementById('oi-flow-modal');
  if(modal) this._closeModal(modal);
}

  openPriceChartModal(){
  var modal=document.getElementById('price-chart-modal');
  if(!modal)return;
  const isCommodity=window.dashboardInstrumentMode==='commodity';
  const isCurrency=window.dashboardInstrumentMode==='currency';
  const isStock=window.dashboardInstrumentMode==='stock';
  const commodityView=window.commodityPrices;
  const currentData=typeof _data!=='undefined'?_data:null;
  const commodityData=isCommodity&&commodityView?commodityView._toSharedDashboardData():currentData;
  const stockSymbol=isStock&&window.equityStockView
    ? (typeof window.equityStockView._getChartSymbol==='function'
      ? window.equityStockView._getChartSymbol(window.equityStockView.symbol)
      : window.equityStockView.symbol)
    : '';
  const context=isCommodity
    ? {
      symbol:commodityView?.symbol||currentData?.symbol,
      instrument:'MCX_FUT',
      expiry:commodityView?.futureExpiry||'',
    }
    : isCurrency
    ? {
      symbol:window.currencyRates?.symbol||currentData?.symbol,
      instrument:'CDS_FUT',
      expiry:window.currencyRates?.futuresExpiry||'NEAR',
    }
    : isStock && stockSymbol
    ? {
      symbol:stockSymbol,
      instrument:'EQ',
      expiry:'',
    }
    : {
      symbol:(AppState.wsState&&AppState.wsState.symbol)||currentData?.symbol,
      instrument:'EQ',
      expiry:'',
    };
  priceChart.setContext(context);
  if(typeof priceChart.setOiLevels==='function'){
    priceChart.setOiLevels(!isCurrency&&!isStock?this._extractPriceChartOiLevels(commodityData):null);
  }
  this._openModal(modal,()=>this.closePriceChartModal(),{
    persistDescriptor:{id:'price-chart-modal',kind:'spot'},
  });
  priceChart.ensureMounted();
  const orderPanel=document.getElementById('pc-order-panel');
  if(orderPanel) orderPanel.hidden=isCurrency||isStock;
  const title=modal.querySelector('.oc-modal-title');
  if(title) title.textContent=isCommodity?'📈 Commodity Price Chart':isCurrency?'📈 Currency Price Chart':isStock?`📈 ${stockSymbol} Price Chart`:'📈 Price Chart';
  const commodityPrice=Number(commodityData?.spot);
  if(isCommodity&&Number.isFinite(commodityPrice)&&commodityPrice>0){
    priceChart.addTick(commodityPrice,Date.now(),null,context);
  }
  if(isCurrency&&window.currencyRates?.latestQuote?.LTP!=null){
    priceChart.addTick(window.currencyRates.latestQuote.LTP,Date.now(),null,context);
  }
  if(isStock && stockSymbol){
    const eqv=window.equityStockView;
    const isIdx=Boolean(eqv&&typeof eqv._isIndexSymbol==='function'&&eqv._isIndexSymbol(eqv.symbol));
    const idxSnap=isIdx&&typeof eqv._getIndexSnapshot==='function'?eqv._getIndexSnapshot(eqv.symbol):null;
    const eqQuote=!isIdx&&eqv&&eqv.latestQuote&&eqv.latestQuote.symbol===eqv.symbol?eqv.latestQuote:null;
    const livePrice=isIdx?Number(idxSnap?.last):Number(eqQuote?.ltp);
    const livePct=isIdx?Number(idxSnap?.percentChange):Number(eqQuote?.pctChange);
    if(Number.isFinite(livePrice)&&livePrice>0){
      priceChart.addTick(livePrice,Date.now(),null,context);
    }
    this.updateEquityTickerChartContext(stockSymbol,livePrice,livePct,{isCashEquity:true});
  } else {
    this.renderPriceChartContext(commodityData);
  }
  priceChart.hydrateRange(priceChart.settings.range);
  if(priceChart._windowHistoryRange&&priceChart._windowHistoryRange!==priceChart.settings.range){
    priceChart.hydrateRange(priceChart._windowHistoryRange);
  }
  requestAnimationFrame(()=>priceChart.render(true));
}

  openEquityTickerChart(symbol,price,changePct){
  const key=String(symbol||'').trim().toUpperCase();
  if(!key)return;
  const modal=document.getElementById('price-chart-modal');
  if(!modal)return;
  const context={symbol:key,instrument:'EQ',expiry:''};
  const lastPrice=Number(price);
  const pct=Number(changePct);
  priceChart.setContext(context);
  if(typeof priceChart.setOiLevels==='function') priceChart.setOiLevels(null);
  this._openModal(modal,()=>this.closePriceChartModal(),{
    persistDescriptor:{id:'price-chart-modal',kind:'ticker',symbol:key,price:lastPrice,pct},
  });
  priceChart.ensureMounted();
  const orderPanel=document.getElementById('pc-order-panel');
  if(orderPanel) orderPanel.hidden=true;
  const title=modal.querySelector('.oc-modal-title');
  if(title) title.textContent=`📈 ${key} Price Chart`;
  if(Number.isFinite(lastPrice)&&lastPrice>0){
    priceChart.addTick(lastPrice,Date.now(),null,context);
  }
  this.updateEquityTickerChartContext(key,lastPrice,pct);
  priceChart.hydrateRange(priceChart.settings.range);
  if(priceChart._windowHistoryRange&&priceChart._windowHistoryRange!==priceChart.settings.range){
    priceChart.hydrateRange(priceChart._windowHistoryRange);
  }
  requestAnimationFrame(()=>priceChart.render(true));
}

  openOptionChartModal(symbol,expiry,strike,optType,ltp,change,changePct){
  const ws=window.AppState&&AppState.wsState;
  const currentData=typeof _data!=='undefined'?_data:null;
  const isCommodity=window.dashboardInstrumentMode==='commodity';
  const isCurrency=window.dashboardInstrumentMode==='currency';
  const modeData=isCommodity&&window.commodityPrices
    ? window.commodityPrices._toSharedDashboardData()
    : isCurrency&&window.currencyRates
      ? window.currencyRates.projectPayload(ws||{})
      : (ws||currentData);
  const sym=String(symbol||(modeData&&modeData.symbol)||(currentData&&currentData.symbol)||'NIFTY').trim().toUpperCase();
  const exp=String(expiry||(modeData&&(modeData._activeExpiry||modeData.expiry))||(currentData&&currentData.expiry)||'').trim().toUpperCase();
  const strikeNum=Number(strike);
  const side=String(optType||'').trim().toUpperCase();
  if(!sym||!exp||!Number.isFinite(strikeNum)||strikeNum<=0||!['CE','PE'].includes(side))return;
  const pop=document.getElementById('pt-quick-popover');
  if(pop) pop.style.display='none';
  const modal=document.getElementById('price-chart-modal');
  if(!modal)return;
  const liveVal=Number(ltp);
  const context={symbol:sym,instrument:'OPT',expiry:exp,strike:strikeNum,optType:side};
  priceChart.setContext(context);
  if(typeof priceChart.setOiLevels==='function') priceChart.setOiLevels(null);
  this._openModal(modal,()=>this.closePriceChartModal(),{
    persistDescriptor:{id:'price-chart-modal',kind:'option',symbol:sym,expiry:exp,strike:strikeNum,optType:side,ltp:liveVal,change,changePct},
  });
  priceChart.ensureMounted();
  const orderPanel=document.getElementById('pc-order-panel');
  if(orderPanel) orderPanel.hidden=true;
  const title=modal.querySelector('.oc-modal-title');
  const strikeLabel=strikeNum.toLocaleString('en-IN');
  if(title) title.textContent=`📈 ${sym} ${strikeLabel} ${side} · ${exp}`;
  if(Number.isFinite(liveVal)&&liveVal>0){
    priceChart.addTick(liveVal,Date.now(),null,context);
  }
  this.updateOptionChartContext(modeData||currentData,context,{ltp:liveVal,change,changePct});
  priceChart.hydrateRange(priceChart.settings.range);
  if(priceChart._windowHistoryRange&&priceChart._windowHistoryRange!==priceChart.settings.range){
    priceChart.hydrateRange(priceChart._windowHistoryRange);
  }
  requestAnimationFrame(()=>priceChart.render(true));
}

  updateOptionChartContext(d,ctxOverride=null,fallback=null){
  const host=document.getElementById('price-chart-context-grid');
  if(!host)return;
  if(!host.dataset) host.dataset={};
  host.dataset.contextKind='option';
  host.dataset.liveContextKey='';
  const ctx=ctxOverride||(window.priceChart&&window.priceChart._getContext?window.priceChart._getContext():null);
  if(!ctx||ctx.instrument!=='OPT')return;
  const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const num=(v,digits=2)=>v!=null&&v!==''&&Number.isFinite(Number(v))
    ? Number(v).toLocaleString('en-IN',{minimumFractionDigits:digits,maximumFractionDigits:digits}) : '—';
  const signed=(v,digits=2)=>v!=null&&v!==''&&Number.isFinite(Number(v))
    ? `${Number(v)>=0?'+':''}${num(v,digits)}` : '—';
  const rows=(d&&d.chains&&d.chains[ctx.expiry])||(d&&d.chain)||[];
  const row=rows.find(r=>Number(r.strike)===Number(ctx.strike))||{};
  const prefix=ctx.optType==='CE'?'ce':'pe';
  const ltp=row[`${prefix}LTP`]??(fallback&&fallback.ltp);
  const chg=row[`${prefix}Chg`]??(fallback&&fallback.change);
  const chgPct=row[`${prefix}ChgPct`]??(fallback&&fallback.changePct);
  const oi=row[`${prefix}OI`];
  const chgOi=row[`${prefix}ChgOI`];
  const iv=row[`${prefix}IV`];
  const vol=row[`${prefix}Vol`];
  const tone=chg==null&&chgPct==null?'':(Number(chg??chgPct)>=0?'positive':'negative');
  const oppSide=ctx.optType==='CE'?'PE':'CE';
  const oppPrefix=oppSide==='CE'?'ce':'pe';
  const oppLtp=row[`${oppPrefix}LTP`];
  host.innerHTML=`
    <section class="focus-context-card focus-context-primary" data-fc="primary">
      <div class="focus-context-head">
        <div>
          <span class="focus-context-label">Option Contract</span>
          <strong>${esc(ctx.symbol)} ${esc(Number(ctx.strike).toLocaleString('en-IN'))} <em>${esc(ctx.optType)}</em></strong>
        </div>
      </div>
      <div class="focus-context-price-row">
        <div class="focus-context-price">₹${num(ltp,2)}</div>
        <small class="focus-context-change ${tone}">${signed(chg,2)}${chgPct!=null&&Number.isFinite(Number(chgPct))?` · ${signed(chgPct,2)}%`:''}</small>
      </div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">Contract Specs</span>
      <div class="focus-context-row"><span>Expiry</span><b>${esc(ctx.expiry)}</b></div>
      <div class="focus-context-row"><span>Underlying spot</span><b>₹${num(d&&d.spot,2)}</b></div>
      <div class="focus-context-row"><span>IV</span><b>${iv!=null?`${num(iv,2)}%`:'—'}</b></div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">Positioning</span>
      <div class="focus-context-row"><span>OI</span><b>${num(oi,0)}</b></div>
      <div class="focus-context-row"><span>ΔOI</span><b>${signed(chgOi,0)}</b></div>
      <div class="focus-context-row"><span>Volume</span><b>${num(vol,0)}</b></div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">Switch Side</span>
      <div class="focus-context-row"><span>${oppSide} LTP</span><b>₹${num(oppLtp,2)}</b></div>
      <button type="button" class="benchmark-switch-btn" onclick="openOptionChartModal('${esc(ctx.symbol)}','${esc(ctx.expiry)}',${Number(ctx.strike)},'${oppSide}',${oppLtp!=null&&Number.isFinite(Number(oppLtp))?Number(oppLtp):'null'})"><span>Open ${esc(Number(ctx.strike).toLocaleString('en-IN'))} ${oppSide}</span><span><b>₹${num(oppLtp,2)}</b></span></button>
    </section>`;
}

  updateEquityTickerChartContext(symbol,price,changePct,options={}){
  const isCashEquity=Boolean(options&&options.isCashEquity)||window.dashboardInstrumentMode==='stock';
  const host=document.getElementById('price-chart-context-grid');
  if(!host)return;
  if(!host.dataset) host.dataset={};
  host.dataset.contextKind='ticker';
  host.dataset.liveContextKey='';
  const esc=value=>String(value==null?'—':value).replace(/[&<>"']/g,char=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[char]);
  const value=Number(price);
  const pct=Number(changePct);
  const tone=!Number.isFinite(pct)?'':pct>=0?'positive':'negative';
  const priceText=Number.isFinite(value)&&value>0
    ? `₹${value.toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}` : '—';
  const changeText=Number.isFinite(pct)?`${pct>=0?'+':''}${pct.toFixed(2)}%`:'—';
  const updated=new Date().toLocaleTimeString('en-IN',{
    timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',
  });
  const currentSnapshot = typeof _data !== 'undefined' && _data ? _data : (window.AppState?.wsState || null);
  const matchingSym = currentSnapshot && String(currentSnapshot.symbol || '').toUpperCase() === String(symbol || '').toUpperCase();
  const hasFut = !isCashEquity && Boolean(matchingSym && (currentSnapshot.futureDepth || Number(currentSnapshot.future) > 0));
  const num=(v,digits=2)=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
    ? Number(v).toLocaleString('en-IN',{maximumFractionDigits:digits}) : '—';
  const signed=(v,digits=2)=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
    ? `${Number(v)>=0?'+':''}${num(v,digits)}` : '—';
  host.innerHTML=`
    <section class="focus-context-card focus-context-primary" data-fc="primary">
      <div class="focus-context-head"><div><span class="focus-context-label">Equity index</span><strong>${esc(symbol)} <em>SPOT</em></strong></div></div>
      <div class="focus-context-price-row"><div class="focus-context-price">${priceText}</div><small class="focus-context-change ${tone}">${changeText}</small></div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">Quote Status</span>
      <div class="focus-context-row"><span>Feed</span><b>Index ticker</b></div>
      <div class="focus-context-row"><span>Updated</span><b>${esc(updated)} IST</b></div>
      <div class="focus-context-row"><span>Refresh</span><b>Live feed</b></div>
    </section>
    ${hasFut ? `<section class="focus-context-card" data-fc="futures">
      <div class="focus-context-futures-head"><span class="focus-context-label">Futures reference</span></div>
      <strong>${esc(currentSnapshot.futuresExpiry || 'NEAR')} · ₹${num(currentSnapshot.future, 2)}</strong>
      <div class="focus-context-row"><span>Basis</span><b>${signed(currentSnapshot.basis)}</b></div>
      <div class="focus-context-row"><span>Syn Fut</span><b>${currentSnapshot.syntheticFuture != null ? `₹${num(currentSnapshot.syntheticFuture, 2)}` : '—'}</b></div>
    </section>
    <section class="focus-context-card" data-fc="future-depth">
      <div class="focus-context-futures-head"><span class="focus-context-label">Futures Bid / Ask</span><button type="button" class="focus-context-depth-btn" onclick="openFuturesDetailReportModal()" title="Open Top-5 Bid/Ask depth &amp; Futures Investigation">5-Level →</button></div>
      <div class="focus-context-depth-body">${this._futureDepthCardBodyHtml(currentSnapshot, esc, num)}</div>
    </section>` : ''}`;
}

  openBenchmarkChartModal(benchmarkKey){
  const key = String(benchmarkKey || '').trim().toUpperCase();
  const specs = window.GLOBAL_BENCHMARK_SPECS || {};
  if(!specs[key])return;
  const modal=document.getElementById('price-chart-modal');
  if(!modal)return;
  const context={symbol:key,instrument:'BENCHMARK',expiry:''};
  priceChart.setContext(context);
  this._openModal(modal,()=>this.closePriceChartModal(),{
    persistDescriptor:{id:'price-chart-modal',kind:'benchmark',benchmarkKey:key},
  });
  priceChart.ensureMounted();
  const orderPanel=document.getElementById('pc-order-panel');
  if(orderPanel) orderPanel.hidden=true;
  const title=modal.querySelector('.oc-modal-title');
  if(title) title.textContent=specs[key].modalTitle||'📈 World Market Chart';
  const benchmarks=window._globalBenchmarks||(window.commodityPrices&&window.commodityPrices.latestBenchmarks)||{};
  const quote=benchmarks[key];
  const livePrice=quote&&Number(quote.price);
  if(Number.isFinite(livePrice)&&livePrice>0){
    priceChart.addTick(livePrice,Date.now(),null,context);
  }
  priceChart.hydrateRange(priceChart.settings.range);
  if(priceChart._windowHistoryRange&&priceChart._windowHistoryRange!==priceChart.settings.range){
    priceChart.hydrateRange(priceChart._windowHistoryRange);
  }
  this.updateBenchmarkChartLiveContext(key,benchmarks);
  requestAnimationFrame(()=>priceChart.render(true));
}

  updateBenchmarkChartLiveContext(activeKey,benchmarks){
  const host=document.getElementById('price-chart-context-grid');
  if(!host)return;
  if(!host.dataset) host.dataset={};
  host.dataset.contextKind='benchmark';
  host.dataset.liveContextKey='';
  const map=benchmarks||{};
  const specs=window.GLOBAL_BENCHMARK_SPECS||{};
  const activeSpec=specs[activeKey]||{label:activeKey,unit:'USD',decimals:2};
  const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,c=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
  const fmtVal=(k,v)=>typeof formatBenchmarkPrice==='function'
    ? formatBenchmarkPrice(k,v,{compactIndex:false})
    : '—';
  const fmtSigned=(v,digits=2)=>v!=null&&v!==''&&Number.isFinite(Number(v))
    ? `${Number(v)>=0?'+':''}${Number(v).toFixed(digits)}`
    : '—';
  const q=map[activeKey]||{};
  const dec=activeSpec.decimals??2;
  const pct=Number(q.change_pct);
  const tone=!Number.isFinite(pct)?'':pct>=0?'positive':'negative';
  const asOf=q.as_of
    ? new Date(q.as_of).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit'})
    : '—';
  const feedText=q.feed?`${q.feed}${q.source?` · ${q.source}`:''}`:'Benchmark feed';
  const refreshLabel=window.dashboardInstrumentMode==='commodity'?'Every 1s':'Every 3s';
  const fxKeys=window.FX_BENCHMARK_KEYS||[];
  const worldKeys=window.WORLD_INDEX_KEYS||[];
  const commodityKeys=window.COMMODITY_BENCHMARK_KEYS||[];
  const switcherKeys=fxKeys.includes(activeKey)
    ? fxKeys
    : worldKeys.includes(activeKey)
      ? worldKeys
      : (commodityKeys.length?commodityKeys:Object.keys(specs));
  const switcherHtml=switcherKeys.map((k)=>{
    const item=map[k];
    const itemSpec=specs[k]||{label:k};
    const active=k===activeKey?' active':'';
    const priceTxt=fmtVal(k,item&&item.price);
    const pctNum=item&&Number(item.change_pct);
    const pctTxt=Number.isFinite(pctNum)?`${pctNum>=0?'+':''}${pctNum.toFixed(2)}%`:'—';
    const pctCls=!Number.isFinite(pctNum)?'':pctNum>=0?'positive':'negative';
    return `<button type="button" class="benchmark-switch-btn${active}" onclick="openBenchmarkChartModal('${k}')"><span>${esc(itemSpec.label)}</span><span><b>${priceTxt}</b> <small class="${pctCls}">${pctTxt}</small></span></button>`;
  }).join('');
  const categoryLabel=activeSpec.unit==='DXY'
    ? 'US Dollar Index'
    : activeSpec.unit==='INR'
      ? 'INR Currency Spot'
      : activeSpec.unit==='INDEX'
        ? 'Global Equity Index'
        : 'World Benchmark (USD)';
  const switcherTitle=fxKeys.includes(activeKey)
    ? 'Currency & Dollar Index'
    : worldKeys.includes(activeKey)
      ? 'World Indices'
      : 'World Market';
  host.innerHTML=`
    <section class="focus-context-card focus-context-primary" data-fc="primary">
      <div class="focus-context-head">
        <div>
          <span class="focus-context-label">${categoryLabel}</span>
          <strong>${esc(activeSpec.label||activeKey)} <em>${esc(activeKey)}</em></strong>
        </div>
      </div>
      <div class="focus-context-price-row">
        <div class="focus-context-price">${fmtVal(activeKey,q.price)}</div>
        <small class="focus-context-change ${tone}">${fmtSigned(q.change,dec)} · ${fmtSigned(q.change_pct,2)}%</small>
      </div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">Feed Status</span>
      <div class="focus-context-row"><span>Source</span><b>${esc(feedText)}</b></div>
      <div class="focus-context-row"><span>Updated</span><b>${esc(asOf)} IST</b></div>
      <div class="focus-context-row"><span>Refresh</span><b>${refreshLabel}</b></div>
    </section>
    <section class="focus-context-card">
      <span class="focus-context-label">${switcherTitle}</span>
      <div style="display:grid;gap:6px;">${switcherHtml}</div>
    </section>`;
}

  _extractPriceChartOiLevels(d){
  if(!d||typeof d!=='object') return null;
  const flip = typeof computeGammaFlip==='function' && Array.isArray(d.greeks) && d.greeks.length
    ? computeGammaFlip(d.greeks, d.atm)
    : null;
  const em = typeof resolveExpectedMove==='function' ? resolveExpectedMove(d) : null;
  return {
    symbol: d.symbol||'',
    expiry: d.expiry||'',
    ceWall: d.ceWall,
    peWall: d.peWall,
    maxPain: d.maxPain,
    gammaFlip: flip && flip.strike!=null ? flip.strike : null,
    emUpper: em ? em.upper : null,
    emLower: em ? em.lower : null,
  };
}

  renderPriceChartContext(d){
  const activeCtx=window.priceChart&&window.priceChart._getContext?window.priceChart._getContext():null;
  const host=document.getElementById('price-chart-context-grid');
  if(activeCtx&&activeCtx.instrument==='OPT'){
    window.priceChart.setMarketMeta?.(null);
    this.updateOptionChartContext(d,activeCtx);
    return;
  }
  if(activeCtx&&activeCtx.instrument==='BENCHMARK'){
    window.priceChart.setMarketMeta?.(null);
    return;
  }
  if(host && host.dataset?.contextKind==='ticker') return;
  if(activeCtx && activeCtx.symbol && d && d.symbol
      && String(activeCtx.symbol).toUpperCase()!==String(d.symbol).toUpperCase()) return;
  if(window.priceChart&&typeof window.priceChart.setOiLevels==='function'){
    window.priceChart.setOiLevels(activeCtx&&activeCtx.instrument==='CDS_FUT'?null:this._extractPriceChartOiLevels(d));
  }
  window.priceChart?.setMarketMeta?.(d);
  if(!host||!d)return;
  if(!host.dataset) host.dataset={};
  const hasFut = Boolean(d.futureDepth || Number(d.future) > 0 || d.instrument === 'MCX_FUT' || d.instrument === 'CDS_FUT') ? '1' : '0';
  const liveKey=activeCtx?`${activeCtx.instrument}|${activeCtx.symbol}|${activeCtx.expiry}|${hasFut}`:`EQ|${d.symbol||''}|${d.expiry||''}|${hasFut}`;
  if(host.dataset.contextKind==='spot' && host.dataset.liveContextKey===liveKey && typeof host.querySelector==='function' && host.querySelector('.focus-context-card')){
    this.updatePriceChartLiveContext(d);
    return;
  }
  host.dataset.contextKind='spot';
  host.dataset.liveContextKey=liveKey;
  const omitChartLevels = !activeCtx || ['EQ', 'MCX_FUT'].includes(activeCtx.instrument);
  host.innerHTML=this._focusContextCardsHtml(d, { omitChartLevels });
}

    updatePriceChartLiveContext(d){
    const activeCtx=window.priceChart&&window.priceChart._getContext?window.priceChart._getContext():null;
    if(activeCtx&&activeCtx.instrument==='OPT'){
      window.priceChart.setMarketMeta?.(null);
      this.updateOptionChartContext(d,activeCtx);
      return;
    }
    if(activeCtx&&activeCtx.instrument==='BENCHMARK'){
      window.priceChart.setMarketMeta?.(null);
      return;
    }
    if(window.priceChart&&typeof window.priceChart.setOiLevels==='function'){
      window.priceChart.setOiLevels(activeCtx&&activeCtx.instrument==='CDS_FUT'?null:this._extractPriceChartOiLevels(d));
    }
    window.priceChart?.setMarketMeta?.(d);
    const host=document.getElementById('price-chart-context-grid');
    if(!host||!d)return;
    const num=(v,digits=2)=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
      ? Number(v).toLocaleString('en-IN',{maximumFractionDigits:digits}) : '—';
    const signed=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))
      ? `${Number(v)>=0?'+':''}${num(v,2)}` : '—';
    const isCommodity=d.instrument==='MCX_FUT';
    const isFutures=isCommodity||d.instrument==='CDS_FUT';
    const cards=host.querySelectorAll('.focus-context-card');
    const primary=cards[0];
    if(!primary)return;
    const disp=(!isFutures&&typeof resolveEquitySpotDisplay==='function')?resolveEquitySpotDisplay(d):d;
    const price=primary.querySelector('.focus-context-price');
    if(price) price.textContent=`₹${num(disp.spot,2)}`;
    const change=primary.querySelector('.focus-context-change');
    if(change){
      change.className=`focus-context-change ${disp.spotChgPct==null?'':Number(disp.spotChgPct)>=0?'positive':'negative'}`;
      change.textContent=`${signed(disp.spotChange)} · ${signed(disp.spotChgPct)}%`;
    }
    const reference=cards[1]?.querySelector('strong');
    if(reference){
      const expiry=isCommodity?d.futureExpiry:(d.futuresExpiry||'NEAR');
      const referencePrice=isFutures?d.spot:d.future;
      reference.textContent=isCommodity
        ? (d.futureContract||expiry||'—')
        : `${expiry||'—'} · ₹${num(referencePrice,2)}`;
    }
    const futuresRows=cards[1]?.querySelectorAll('.focus-context-row b');
    if(!isCommodity && futuresRows?.length>=3){
      futuresRows[0].textContent=signed(d.basis);
      futuresRows[1].textContent=d.syntheticFuture!=null?`₹${num(d.syntheticFuture,2)}`:'—';
      futuresRows[2].textContent=d.syntheticBasis!=null?signed(d.syntheticBasis):'—';
    }
    const positioningRows=cards[2]?.querySelectorAll('.focus-context-row b');
    if(positioningRows?.length>=3){
      positioningRows[0].textContent=num(d.totalPCR,2);
      positioningRows[1].textContent=num(d.oiChgPCR,2);
      positioningRows[2].textContent=`₹${num(d.maxPain,0)}`;
    }
    // Walls + volatility cards share the same card set as the chain pane —
    // keep their rows live too so the pane never shows stale strikes.
    const wallRows=host.querySelector('[data-fc="walls"]')?.querySelectorAll('.focus-context-row b');
    if(wallRows?.length>=2){
      wallRows[0].textContent=`₹${num(d.ceWall,0)}`;
      wallRows[1].textContent=`₹${num(d.peWall,0)}`;
    }
    const volRows=host.querySelector('[data-fc="volatility"]')?.querySelectorAll('.focus-context-row b');
    if(volRows?.length>=3){
      volRows[0].textContent=`${num(d.atmIV,2)}%`;
      volRows[1].textContent=num(d.ivRank,0);
      volRows[2].textContent=num(d.indiaVix,2);
    }
    const decision=host.querySelector('[data-fc="decision"]');
    if(decision){
      const dec=d.decision||{};
      const bias=String(dec.bias||'WAIT').toUpperCase();
      const tone=bias.includes('BULL')?'bull':bias.includes('BEAR')?'bear':'neutral';
      decision.className=`focus-context-decision ${tone}`;
      const strong=decision.querySelector('strong');
      if(strong) strong.textContent=`${dec.bias||'WAIT'} · ${num(dec.confidence,0)}%`;
    }
    const depthBody=host.querySelector('[data-fc="future-depth"] .focus-context-depth-body');
    if(depthBody){
      const esc=v=>String(v==null?'—':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
      depthBody.innerHTML=this._futureDepthCardBodyHtml(d,esc,num);
    }
}

  openCommodityPricesModal(symbol){
  var modal=document.getElementById('commodity-prices-modal');
  if(!modal)return;
  this._openModal(modal,()=>this.closeCommodityPricesModal());
  if(window.commodityPrices) window.commodityPrices.open(symbol);
  }

  closeCommodityPricesModal(){
  if(window.commodityPrices) window.commodityPrices.close();
  this._closeModal(document.getElementById('commodity-prices-modal'));
  }

  closePriceChartModal(){
  var modal=document.getElementById('price-chart-modal');
  if(modal)this._closeModal(modal);
  // Rebuild the preview immediately so it adopts the chart window/range
  // the user just selected, even when the market is closed and no new
  // tick would otherwise trigger a dashboard refresh.
  if(window.dashboardInstrumentMode==='commodity'){
    window.commodityPrices?._syncSharedQuoteContext?.();
    return;
  }
  if(app.chain && typeof app.chain.patchTopBarAndDecision==='function' && typeof _data!=='undefined' && _data){
    app.chain.patchTopBarAndDecision(_data);
  }
}

  // ── GREEKS / GEX MODAL ──
  // Unlike the OI Dashboard modal above, this isn't an iframe to a
  // separate document — the full Greeks/GEX table (renderGreeksGex() in
  // ChainView) already renders straight into #grkgex-content/#grkgex-footer,
  // which now live inside this modal's markup in DashboardPro.html. Closed
  // modals are not rendered on live ticks; opening refreshes from the latest
  // canonical state immediately, avoiding hidden table rebuilds.
  openGreeksModal(){
  var modal = document.getElementById('greeks-dashboard-modal');
  if(!modal) return;
  const isCommodity = window.dashboardInstrumentMode === 'commodity';
  const payload = (isCommodity && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function')
    ? (typeof window.commodityPrices._projectSharedData === 'function'
      ? window.commodityPrices._projectSharedData(window.commodityPrices._toSharedDashboardData())
      : window.commodityPrices._toSharedDashboardData())
    : (typeof _data !== 'undefined' && _data
      ? _data
      : ((window.AppState && AppState.wsState) || null));
  if(!payload){
    if(typeof ptToast === 'function'){
      ptToast('No Greeks / GEX data available for the selected instrument yet.', 'err');
    }
    return;
  }
  this._openModal(modal, () => this.closeGreeksModal());
  document.addEventListener('keydown', _greeksEscHandler);
  // Refresh immediately on open too, in case something changed the
  // underlying data without a live tick firing in between (e.g. a
  // paste-load or an expiry switch made while the modal was closed).
  if(window.renderGreeksGex) renderGreeksGex(_grkView, payload);
}

  closeGreeksModal(){
  var modal = document.getElementById('greeks-dashboard-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _greeksEscHandler);
}

  _greeksEscHandler(e){
  if(e.key === 'Escape') closeGreeksModal();
}

  // ── FII / DII MODAL ──
  // Same treatment as the Greeks modal above for the table
  // (#fiidii-modal-content, kept continuously current by ExecView.
  // renderFiiDiiModal() via _rerenderChainPanels regardless of open
  // state) — opening is purely a visibility toggle for that part. Also
  // refreshed right here on open in case something changed the underlying
  // data without a live tick firing in between.
  //
  // The flow/ratio/OI/sector panels below the table (.fd-report, merged
  // in from the old standalone FII-DII.html — see fiidii-report.js) are
  // NOT kept current in the background the way the table is: they're fed by their own WebSocket to /dashboard-relay
  // rather than the main dashboard tick, so FiiDiiReportFeed.connect()/
  // disconnect() start and stop that connection here, on actual open/
  // close, instead of leaving a second live socket running for the whole
  // page lifetime whether or not anyone's looking at this modal.
  openFiiDiiModal(){
  var modal = document.getElementById('fiidii-dashboard-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeFiiDiiModal());
  document.addEventListener('keydown', _fiidiiEscHandler);
  if(app.data.store.state && app.exec.renderFiiDiiModal) app.exec.renderFiiDiiModal(app.data.store.state);
  if(window.FiiDiiReportFeed) FiiDiiReportFeed.connect();
}

  closeFiiDiiModal(){
  var modal = document.getElementById('fiidii-dashboard-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _fiidiiEscHandler);
  if(window.FiiDiiReportFeed) FiiDiiReportFeed.disconnect();
}

  _fiidiiEscHandler(e){
  if(e.key === 'Escape') closeFiiDiiModal();
}

  // ── IV SURFACE MODAL ──
  // Plain in-page markup (#iv-surface-content) is refreshed only while the
  // modal is visible, plus once immediately on open. openIvSurfaceModal()
  // was already being called by
  // buildIvAlertsHtml()'s "Full Surface →" button, but this method itself
  // (and closeIvSurfaceModal/_ivSurfaceEscHandler) had never actually been
  // written, so that button threw a ReferenceError — root-cause fixed here.
  openIvSurfaceModal(){
  var modal = document.getElementById('iv-surface-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeIvSurfaceModal());
  document.addEventListener('keydown', _ivSurfaceEscHandler);
  if(typeof app !== 'undefined' && app.chain && app.chain.renderIvSurfaceModal) app.chain.renderIvSurfaceModal();
}

  closeIvSurfaceModal(){
  var modal = document.getElementById('iv-surface-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _ivSurfaceEscHandler);
}

  _ivSurfaceEscHandler(e){
  if(e.key === 'Escape') closeIvSurfaceModal();
}

  // ── STRATEGY PAYOFF EXPAND MODAL ──
  // Unlike the Greeks/FII-DII/IV-Surface modals above (which wrap a
  // separate content block that's kept current independent of the modal's
  // open state), this modal wraps a second canvas
  // (#strat-payoff-canvas-modal) that renderStratPayoff() already paints
  // in the same pass as the inline card's canvas (see
  // _drawPayoffOnCanvas in panels-views.js) — so opening this is purely a
  // visibility toggle, same chrome/Esc/backdrop behavior as the others.
  // Still call renderStratPayoff() once on open in case a tick landed
  // while the modal was closed and the canvas element didn't exist yet
  // for _drawPayoffOnCanvas to find.
  openStratPayoffModal(){
  var modal = document.getElementById('strat-payoff-modal');
  var host = document.getElementById('strategy-focus-host');
  var section = document.getElementById('sec-strats');
  if(!modal || !host || !section) return;
  host.appendChild(section);
  var canvas = section.querySelector('#strat-payoff-canvas');
  if(canvas) canvas.setAttribute('data-h','500');
  this._openModal(modal, () => this.closeStratPayoffModal());
  document.addEventListener('keydown', _stratPayoffEscHandler);
  if(window.renderStratPayoff) renderStratPayoff();
}

  closeStratPayoffModal(){
  var modal = document.getElementById('strat-payoff-modal');
  if(!modal) return;
  var section = document.getElementById('sec-strats');
  var grid = document.querySelector('#strategy-simulator-card .strategy-simulator-grid');
  if(section && grid){
    var canvas = section.querySelector('#strat-payoff-canvas');
    if(canvas) canvas.removeAttribute('data-h');
    grid.insertBefore(section, grid.firstElementChild);
  }
  this._closeModal(modal);
  document.removeEventListener('keydown', _stratPayoffEscHandler);
  if(window.renderStratPayoff) requestAnimationFrame(() => renderStratPayoff());
}

  _stratPayoffEscHandler(e){
  if(e.key === 'Escape') closeStratPayoffModal();
}

  openStratPayoffChartModal(){
  var modal = document.getElementById('strat-payoff-chart-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeStratPayoffChartModal());
  document.addEventListener('keydown', _stratPayoffChartEscHandler);
  if(window.renderStratPayoff) requestAnimationFrame(() => renderStratPayoff());
}

  closeStratPayoffChartModal(){
  var modal = document.getElementById('strat-payoff-chart-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _stratPayoffChartEscHandler);
}

  _stratPayoffChartEscHandler(e){
  if(e.key === 'Escape') closeStratPayoffChartModal();
}

  // ── SIMULATOR GEX CHART EXPAND MODAL ──
  // Same treatment as the Strategy Payoff expand modal just above: wraps
  // a second canvas (#sim-gex-canvas-modal) that simRenderGEXChart()
  // already paints in the same pass as the inline card's canvas (see
  // _drawGexOnCanvas in panels-views.js). simUpdate() re-runs the whole
  // simulator calc (stats/regime/GEX chart together), so call that on
  // open rather than the chart draw alone, in case the modal canvas
  // didn't exist yet for the last tick's draw to find.
  openSimGexModal(){
  var modal = document.getElementById('sim-gex-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeSimGexModal());
  document.addEventListener('keydown', _simGexEscHandler);
  if(window.simUpdate) simUpdate();
}

  closeSimGexModal(){
  var modal = document.getElementById('sim-gex-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _simGexEscHandler);
}

  _simGexEscHandler(e){
  if(e.key === 'Escape') closeSimGexModal();
}

  // ── FULL INSTITUTIONAL F&O SIMULATOR WORKSPACE ──
  // Move the canonical live subtree instead of cloning it. This preserves
  // slider state and prevents duplicate element ids from splitting updates.
  openSimulatorFocusModal(){
  var modal=document.getElementById('simulator-focus-modal');
  var host=document.getElementById('simulator-focus-host');
  var section=document.getElementById('sec-simulator');
  if(!modal||!host||!section)return;
  host.appendChild(section);
  var canvas=section.querySelector('#sim-gex-canvas');
  if(canvas)canvas.setAttribute('data-h','320');
  this._openModal(modal,()=>this.closeSimulatorFocusModal());
  if(window.simUpdate)requestAnimationFrame(()=>simUpdate());
}

  closeSimulatorFocusModal(){
  var modal=document.getElementById('simulator-focus-modal');
  var section=document.getElementById('sec-simulator');
  var grid=document.querySelector('#strategy-simulator-card .strategy-simulator-grid');
  if(section&&grid){
    var canvas=section.querySelector('#sim-gex-canvas');
    if(canvas)canvas.setAttribute('data-h','180');
    grid.appendChild(section);
  }
  if(modal)this._closeModal(modal);
  if(window.simUpdate)requestAnimationFrame(()=>simUpdate());
}

  // ── VOL/OI VELOCITY CHART EXPAND MODAL ──
  // Same treatment as the Strategy Payoff/Net GEX expand modals above:
  // #sdt-voi-grid is repainted by simRenderVolGrid() in the same tick
  // pass as every other simulator panel regardless of whether this modal
  // is open, so it's already current the instant it opens — call
  // simUpdate() on open anyway in case the modal's copy of the element
  // didn't exist yet for the last tick to find (mirrors openSimGexModal).
  openVolOiVelocityModal(){
  var modal = document.getElementById('vol-oi-velocity-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeVolOiVelocityModal());
  document.addEventListener('keydown', _volOiVelocityEscHandler);
  if(window.simInit) simInit();
  else if(window.simUpdate) simUpdate();
}

  closeVolOiVelocityModal(){
  var modal = document.getElementById('vol-oi-velocity-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _volOiVelocityEscHandler);
}

  _volOiVelocityEscHandler(e){
  if(e.key === 'Escape') closeVolOiVelocityModal();
}

  // ── STRIKE DETAIL REPORT MODAL ──
  // A strike is mandatory: this report investigates one canonical live
  // chain row, while the existing shell continues to own focus/Escape/back.
  openStrikeDetailReportModal(strike){
  var modal = document.getElementById('single-strike-detail-modal');
  var n = Number(strike);
  if(!modal || !Number.isFinite(n)) return false;
  if(!app.strikeDetail.render(n)) return false;
  this._selectMarketInvestigationTab('options', n);
  if(window.eventBus) window.eventBus.emit('strike:select', { strike: n, source: 'strike-detail' });
  this._openModal(modal, () => this.closeStrikeDetailReportModal(), {
    reopenFn: () => this.openStrikeDetailReportModal(n),
    persistDescriptor: { id: 'single-strike-detail-modal', strike: n },
  });
  document.addEventListener('keydown', _strikeDetailReportEscHandler);
  return true;
}

  _selectMarketInvestigationTab(tab, strike){
    const nav = document.getElementById('market-investigation-tabs');
    if(!nav) return;
    this._marketInvestigationTab = tab;
    clearInterval(this._marketSpotTimer);
    clearInterval(this._marketFuturesTimer);
    if(strike != null) this._marketInvestigationStrike = Number(strike);
    const futurePicker = document.getElementById('market-investigation-future');
    const summary = document.getElementById('market-investigation-contract-summary');
    if(summary){
      summary.hidden = false;
      if(tab === 'spot') summary.textContent = '';
    }
    if(futurePicker){
      futurePicker.hidden = tab !== 'futures';
      futurePicker.value = this._marketFutureSlot || 'NEAR';
      futurePicker.onchange = () => {
        this._marketFutureSlot = futurePicker.value;
        this._renderMarketInvestigation('futures');
      };
    }
    const picker = document.getElementById('market-investigation-strike');
    if(picker){
      picker.hidden = tab !== 'options';
      if(tab === 'options'){
        const d = typeof _data !== 'undefined' && _data ? _data : {};
        picker.replaceChildren();
        for(const row of d.chain || []){
          const option = document.createElement('option');
          option.value = row.strike;
          option.textContent = 'Strike ' + row.strike;
          picker.append(option);
        }
        picker.value = String(this._marketInvestigationStrike ?? d.atm);
        picker.onchange = () => {
          this._marketInvestigationStrike = Number(picker.value);
          this._renderMarketInvestigation('options');
        };
      }
    }
    const isStock = window.dashboardInstrumentMode === 'stock';
    for(const button of nav.querySelectorAll('[data-market-tab]')){
      button.hidden = isStock && button.dataset.marketTab !== 'spot';
      button.setAttribute('aria-selected', String(button.dataset.marketTab === tab));
      button.onclick = () => this._renderMarketInvestigation(button.dataset.marketTab);
    }
  }

  _renderMarketInvestigation(tab){
    const root = document.getElementById('strike-detail-report-content');
    if(!root) return false;
    const isStock = window.dashboardInstrumentMode === 'stock';
    const activeTab = isStock ? 'spot' : tab;
    this._selectMarketInvestigationTab(activeTab);
    const d = typeof _data !== 'undefined' && _data ? _data : {};
    if(activeTab === 'futures') return this._renderFutureContractInvestigation(root, d);
    if(activeTab === 'options'){
      const rows = d.chain || [];
      const selected = this._marketInvestigationStrike ?? Number(d.atm);
      const row = rows.find(r => Number(r.strike) === selected)
        || rows.find(r => Number(r.strike) === Number(d.atm)) || rows[0];
      if(!row){
        app.strikeDetail.viewMode = 'spot';
        root.textContent = 'No option chain available for this symbol.';
        return false;
      }
      this._marketInvestigationStrike = Number(row.strike);
      const picker = document.getElementById('market-investigation-strike');
      if(picker) picker.value = String(row.strike);
      return app.strikeDetail.render(Number(row.strike));
    }
    const spotSymbol = isStock
      ? String(window.equityStockView?.symbol || window.stockActiveSymbol || d.symbol || '').trim().toUpperCase()
      : String(d.symbol || '').trim().toUpperCase();
    app.strikeDetail.viewMode = 'spot';
    app.strikeDetail.selectedStrike = null;
    const title = document.querySelector('#single-strike-detail-modal .oc-modal-title');
    if(title) title.textContent = isStock ? 'Spot Market Depth' : 'Market Investigation';
    const summary = document.getElementById('market-investigation-contract-summary');
    const esc = (v) => typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? '');
    const fmt = (v, dec = 2) => {
      const n = Number(v);
      return Number.isFinite(n) ? n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : '—';
    };
    const metric = (label, value) => `<div class="sdr-metric"><span>${esc(label)}</span><strong>${value == null || value === '' ? '—' : esc(value)}</strong></div>`;
    const renderSpotSummary = (ltpVal = null, asOfText = '') => {
      if (!summary) return;
      summary.hidden = false;
      const ltpNum = Number(ltpVal);
      const ltpStr = Number.isFinite(ltpNum) && ltpNum > 0 ? `₹${fmt(ltpNum, 2)}` : '—';
      summary.innerHTML = `<span class="mis-primary">${esc(spotSymbol || '—')} · Spot market depth</span>`
        + `<span class="mis-spot">Spot LTP ${ltpStr}</span>`
        + (asOfText ? `<span class="mis-meta">${esc(asOfText)}</span>` : '');
    };
    renderSpotSummary(null, '');
    root.replaceChildren();
    const body = document.createElement('div');
    body.className = 'sdr-empty';
    body.textContent = 'Loading spot depth…';
    root.append(body);
    const refresh = async () => {
      if(this._marketInvestigationTab !== 'spot' || !body.isConnected) return;
      try{
        const response = await fetch('/api/history?' + new URLSearchParams({spotQuote:'1', symbol:spotSymbol}));
        if(!response.ok) throw new Error('Quote unavailable');
        const quote = await response.json();
        if(!body.isConnected || this._marketInvestigationTab !== 'spot') return;
        const ltpNum = Number(quote.ltp);
        const asOfText = 'Retrieved ' + new Date().toLocaleTimeString('en-IN');
        renderSpotSummary(Number.isFinite(ltpNum) && ltpNum > 0 ? ltpNum : null, asOfText);
        const depth = typeof window.ptNormalizeDepth === 'function'
          ? window.ptNormalizeDepth(quote.depth, quote.depth)
          : null;
        const spread = depth && depth.bidPrice != null && depth.askPrice != null ? Math.max(0, depth.askPrice - depth.bidPrice) : null;
        const spreadPct = spread != null && ltpNum > 0 ? (spread / ltpNum) * 100 : null;
        const totBid = depth && depth.totalBidQty != null ? depth.totalBidQty : (depth?.buy || []).reduce((s, r) => s + (r.qty || 0), 0);
        const totAsk = depth && depth.totalAskQty != null ? depth.totalAskQty : (depth?.sell || []).reduce((s, r) => s + (r.qty || 0), 0);
        const totalBook = totBid + totAsk;
        const bidShare = totalBook > 0 ? Math.round((totBid / totalBook) * 100) : null;
        const bookBias = bidShare == null ? '—' : bidShare >= 58 ? 'Buyer-heavy book' : bidShare <= 42 ? 'Seller-heavy book' : 'Balanced book';
        const depthHtml = typeof window.ptRenderMarketDepthHtml === 'function'
          ? window.ptRenderMarketDepthHtml(depth, { compact: false, clickablePrices: true })
          : '<div class="mt-depth-empty">Depth unavailable.</div>';
        body.className = '';
        body.innerHTML = `<section class="sdr-section"><h3>Market Depth <span class="sdr-qualifier">Top-5 bid / ask &amp; order-book imbalance · click Ask to Buy / Bid to Sell</span></h3>`
          + `<div class="sdr-grid sdr-grid-4" style="margin-bottom:10px;">`
          + metric('Best Bid', depth && depth.bidPrice != null ? `₹${fmt(depth.bidPrice, 2)}${depth.bidQty ? ` × ${fmt(depth.bidQty, 0)}` : ''}` : null)
          + metric('Best Ask', depth && depth.askPrice != null ? `₹${fmt(depth.askPrice, 2)}${depth.askQty ? ` × ${fmt(depth.askQty, 0)}` : ''}` : null)
          + metric('Bid / Ask Spread', spread != null ? `₹${fmt(spread, 2)}${spreadPct != null ? ` (${fmt(spreadPct, 3)}%)` : ''}` : null)
          + metric('Order Book Read', bidShare != null ? `${bidShare}% Bid · ${bookBias}` : bookBias)
          + `</div>${depthHtml}</section>`;
        if (typeof window.ptBindDepthOrderClicks === 'function') {
          window.ptBindDepthOrderClicks(body, { symbol: spotSymbol, instrument_type: 'EQ' });
        }
      }catch(error){
        if(body.isConnected){
          body.className = 'sdr-empty';
          body.textContent = 'Spot depth unavailable.';
        }
      }
    };
    refresh();
    clearInterval(this._marketSpotTimer);
    this._marketSpotTimer = setInterval(refresh, 10000);
    return true;
  }

  _renderFutureContractInvestigation(root, snapshot){
    app.strikeDetail.viewMode = 'futures-picker';
    app.strikeDetail.selectedStrike = null;
    const title = document.querySelector('#single-strike-detail-modal .oc-modal-title');
    if(title) title.textContent = 'Market Investigation';
    const commodity = window.dashboardInstrumentMode === 'commodity';
    const d = commodity && window.commodityPrices?._toSharedDashboardData
      ? window.commodityPrices._toSharedDashboardData() : snapshot;
    const slot = this._marketFutureSlot || 'NEAR';
    root.replaceChildren();
    const body = document.createElement('div');
    body.textContent = 'Loading futures contract…';
    root.append(body);
    const refresh = async () => {
      if(!body.isConnected || this._marketInvestigationTab !== 'futures') return;
      try{
        const params = new URLSearchParams({futuresQuotes:'1', symbol:d.symbol || '', commodity:commodity ? '1' : '0'});
        const response = await fetch('/api/history?' + params);
        if(!response.ok) throw new Error('Futures quote unavailable');
        const data = await response.json();
        if(!body.isConnected || this._marketInvestigationTab !== 'futures') return;
        const picker = document.getElementById('market-investigation-future');
        if(picker) for(const option of picker.options){
          const contract = data.contracts?.[option.value];
          const name = option.value[0] + option.value.slice(1).toLowerCase();
          option.textContent = name + (contract?.expiry ? ' · ' + contract.expiry : '');
        }
        const contract = data.contracts?.[slot];
        const summary = document.getElementById('market-investigation-contract-summary');
        body.replaceChildren();
        if(!contract){
          if(summary) summary.textContent = slot + ' · Unavailable';
          body.textContent = 'This futures contract is unavailable from the current data source.';
          return;
        }
        if(summary){
          const fmt = value => value == null ? '—' : Number(value).toLocaleString('en-IN', {maximumFractionDigits:2});
          summary.textContent = contract.contract + ' · ' + (contract.expiry || '—')
            + ' · LTP ₹' + fmt(contract.ltp) + ' · Change ' + fmt(contract.change)
            + (contract.pctChange == null ? '' : ' (' + fmt(contract.pctChange) + '%)')
            + ' · Lot ' + fmt(contract.lotSize) + ' · ' + contract.source;
        }
        app.strikeDetail.renderFutures({
          Contract:contract.contract, Expiry:contract.expiry, LTP:contract.ltp,
          Change:contract.change, PctChange:contract.pctChange, Open:contract.open,
          High:contract.high, Low:contract.low, PrevClose:contract.prevClose,
          LotSize:contract.lotSize, Spot:contract.spot, Basis:contract.basis,
          Volume:contract.volume, OI:contract.oi, Depth:contract.depth, FutSource:contract.source
        }, body);
      }catch(error){ if(body.isConnected) body.textContent = 'Futures quote unavailable.'; }
    };
    refresh();
    this._marketFuturesTimer = setInterval(refresh, 15000);
    return true;
  }

  openMarketInvestigation(tab = 'spot', strike){
    const modal = document.getElementById('single-strike-detail-modal');
    if(!modal) return false;
    this._selectMarketInvestigationTab(tab, strike);
    this._renderMarketInvestigation(tab);
    this._openModal(modal, () => this.closeStrikeDetailReportModal(), {
      reopenFn: () => this.openMarketInvestigation(tab, strike),
      persistDescriptor: {id:'single-strike-detail-modal', mode:tab, strike},
    });
    document.addEventListener('keydown', _strikeDetailReportEscHandler);
    return true;
  }

  openFuturesDetailReportModal(){
  return this.openMarketInvestigation('futures');
}

  closeStrikeDetailReportModal(){
  clearInterval(this._marketSpotTimer);
  clearInterval(this._marketFuturesTimer);
  this._marketInvestigationTab = null;
  var modal = document.getElementById('single-strike-detail-modal');
  if(!modal) return;
  this._closeModal(modal);
  app.strikeDetail.clear();
  document.removeEventListener('keydown', _strikeDetailReportEscHandler);
}

  _strikeDetailReportEscHandler(e){
  if(e.key === 'Escape') closeStrikeDetailReportModal();
}

  openInstitutionalStrikeReportModal(){
  var modal = document.getElementById('strike-detail-report-modal');
  if(!modal) return false;
  this._openModal(modal, () => this.closeInstitutionalStrikeReportModal());
  if(window.simInit) simInit();
  else if(window.simUpdate) simUpdate();
  return true;
}

  closeInstitutionalStrikeReportModal(){
  var modal = document.getElementById('strike-detail-report-modal');
  if(modal) this._closeModal(modal);
}

  // ── GREEKS BY MONEYNESS CHART EXPAND MODAL ──
  // Same treatment as the Strategy Payoff / Net GEX expand modals above,
  // just Chart.js-based instead of a manual canvas draw: #greeksChart-modal
  // is a second Chart.js instance (ensureGreeksChart('greeksChart-modal')
  // in chart-legend.js) kept current by updateGreeksMoneynessChart() on
  // every render/live tick regardless of open state, so opening this is
  // purely a visibility toggle — same chrome/Esc/backdrop behavior as
  // every other modal here. Re-run the chart update once on open anyway,
  // in case a tick landed before this modal's canvas existed in the DOM
  // for that pass to find (mirrors openSimGexModal/openVolOiVelocityModal
  // re-calling simUpdate() for the same reason).
  openGreeksChartModal(){
  var modal = document.getElementById('greeks-chart-modal');
  if(!modal) return;
  this._openModal(modal, () => this.closeGreeksChartModal());
  document.addEventListener('keydown', _greeksChartEscHandler);
  if(app.data.store.state && window.updateGreeksMoneynessChart){
    window.updateGreeksMoneynessChart(app.data.store.state, true);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (window.resizeGreeksMoneynessChart) {
      window.resizeGreeksMoneynessChart('greeksChart-modal');
    }
  }));
}

  closeGreeksChartModal(){
  var modal = document.getElementById('greeks-chart-modal');
  if(!modal) return;
  this._closeModal(modal);
  document.removeEventListener('keydown', _greeksChartEscHandler);
}

  _greeksChartEscHandler(e){
  if(e.key === 'Escape') closeGreeksChartModal();
}

  // ── SIGNAL BUILDER MESSAGE REVIEW MODAL ──
  // Opens on a frozen snapshot of ChainView's append-only signal event log so
  // live broadcasts never yank scroll position or overwrite text while reading.
  _ensureSignalHistoryState(){
  if(!this._signalHistoryState){
    this._signalHistoryState = {
      frozen: true,
      severity: 'all',
      mode: 'all',
      search: '',
      slotKey: '',
      signalId: '',
      snapshot: null,
      snapshotSeq: 0,
      snapshotAt: '',
    };
  }
  return this._signalHistoryState;
}

  _bindSignalHistoryControls(modal){
  if(!modal || modal.dataset.sigHistoryBound === '1') return;
  modal.dataset.sigHistoryBound = '1';
  modal.addEventListener('click', (e) => {
    const sevBtn = e.target?.closest?.('[data-sig-sev]');
    if(sevBtn){
      const st = this._ensureSignalHistoryState();
      st.severity = sevBtn.dataset.sigSev || 'all';
      this._renderSignalHistoryModal();
      return;
    }
    const modeBtn = e.target?.closest?.('[data-sig-mode]');
    if(modeBtn){
      const st = this._ensureSignalHistoryState();
      st.mode = modeBtn.dataset.sigMode || 'all';
      this._renderSignalHistoryModal();
      return;
    }
    if(e.target?.closest?.('#sig-history-load-new')){
      this.refreshSignalHistoryModal();
      return;
    }
    if(e.target?.closest?.('#sig-history-freeze-toggle')){
      this.toggleSignalHistoryFreeze();
      return;
    }
    if(e.target?.closest?.('#sig-history-slot-clear')){
      const st = this._ensureSignalHistoryState();
      st.slotKey = '';
      st.signalId = '';
      this._renderSignalHistoryModal();
    }
  });
  const searchEl = modal.querySelector('#sig-history-search');
  if(searchEl){
    searchEl.addEventListener('input', () => {
      const st = this._ensureSignalHistoryState();
      st.search = searchEl.value || '';
      this._renderSignalHistoryModal();
    });
  }
}

  _getCurrentSignalLog(){
  if(typeof app === 'undefined' || !app.chain || typeof app.chain.getActiveSignalLog !== 'function'){
    return { scopeKey: '', symbol: '', expiry: '', latestEventSeq: 0, currentSlotIds: new Map(), events: [] };
  }
  return app.chain.getActiveSignalLog();
}

  _captureSignalHistorySnapshot(){
  const st = this._ensureSignalHistoryState();
  const log = this._getCurrentSignalLog();
  st.snapshot = log;
  st.snapshotSeq = Number(log.latestEventSeq) || 0;
  st.snapshotAt = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return log;
}

  openSignalHistoryModal(opts = {}){
  const modal = document.getElementById('signal-history-modal');
  if(!modal) return;
  const st = this._ensureSignalHistoryState();
  st.frozen = true;
  st.slotKey = String((opts && opts.slotKey) || '').trim();
  st.signalId = String((opts && opts.signalId) || '').trim();
  st.severity = 'all';
  st.mode = 'all';
  st.search = '';
  const searchEl = modal.querySelector('#sig-history-search');
  if(searchEl) searchEl.value = '';
  this._bindSignalHistoryControls(modal);
  this._captureSignalHistorySnapshot();
  this._renderSignalHistoryModal();
  this._openModal(modal, () => this.closeSignalHistoryModal(), { dialog: true });
}

  closeSignalHistoryModal(){
  const modal = document.getElementById('signal-history-modal');
  if(modal) this._closeModal(modal);
}

  refreshSignalHistoryModal(){
  this._captureSignalHistorySnapshot();
  this._renderSignalHistoryModal();
}

  toggleSignalHistoryFreeze(){
  const st = this._ensureSignalHistoryState();
  st.frozen = !st.frozen;
  if(!st.frozen){
    this._captureSignalHistorySnapshot();
  }
  this._renderSignalHistoryModal();
}

  notifySignalHistoryUpdate(){
  const modal = document.getElementById('signal-history-modal');
  if(!modal || !modal.classList.contains('open')) return;
  const st = this._ensureSignalHistoryState();
  const latest = this._getCurrentSignalLog();
  if(!st.frozen){
    st.snapshot = latest;
    st.snapshotSeq = Number(latest.latestEventSeq) || 0;
    st.snapshotAt = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    this._renderSignalHistoryModal();
    return;
  }
  this._updateSignalHistoryPendingBadge(modal, st, latest);
}

  _updateSignalHistoryPendingBadge(modal, st, latest){
  const loadBtn = modal.querySelector('#sig-history-load-new');
  if(!loadBtn) return;
  const snapScope = st.snapshot?.scopeKey || '';
  const sameScope = !snapScope || !latest.scopeKey || snapScope === latest.scopeKey;
  const pending = sameScope
    ? Math.max(0, (Number(latest.latestEventSeq) || 0) - (Number(st.snapshotSeq) || 0))
    : (Array.isArray(latest.events) ? latest.events.length : 0);
  if(st.frozen && pending > 0){
    loadBtn.hidden = false;
    loadBtn.textContent = sameScope ? `Load ${pending} new` : 'Load latest symbol';
  } else {
    loadBtn.hidden = true;
  }
}

  _renderSignalHistoryModal(){
  const modal = document.getElementById('signal-history-modal');
  if(!modal) return;
  const esc = typeof escapeHtml === 'function'
    ? escapeHtml
    : (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const st = this._ensureSignalHistoryState();
  const snap = st.snapshot || this._captureSignalHistorySnapshot();
  const events = Array.isArray(snap.events) ? snap.events : [];
  const currentSlotIds = snap.currentSlotIds instanceof Map ? snap.currentSlotIds : new Map();

  const scopeEl = modal.querySelector('#sig-history-scope');
  if(scopeEl){
    const parts = [snap.symbol, snap.expiry].filter(Boolean);
    scopeEl.textContent = parts.length ? parts.join(' · ') : '';
    scopeEl.hidden = !parts.length;
  }
  const statusEl = modal.querySelector('#sig-history-status');
  if(statusEl){
    statusEl.textContent = st.frozen ? `Frozen @ ${st.snapshotAt || '—'}` : 'Live';
    statusEl.classList.toggle('is-frozen', st.frozen);
    statusEl.classList.toggle('is-live', !st.frozen);
  }
  const freezeBtn = modal.querySelector('#sig-history-freeze-toggle');
  if(freezeBtn){
    freezeBtn.textContent = st.frozen ? 'Resume Live' : 'Freeze View';
  }
  modal.querySelectorAll('[data-sig-sev]').forEach((btn) => {
    btn.classList.toggle('is-active', (btn.dataset.sigSev || 'all') === st.severity);
  });
  modal.querySelectorAll('[data-sig-mode]').forEach((btn) => {
    btn.classList.toggle('is-active', (btn.dataset.sigMode || 'all') === st.mode);
  });
  const slotPill = modal.querySelector('#sig-history-slot-pill');
  const slotLabel = modal.querySelector('#sig-history-slot-label');
  if(slotPill && slotLabel){
    if(st.slotKey){
      slotPill.hidden = false;
      slotLabel.textContent = `Filtered to: ${st.slotKey}`;
    } else {
      slotPill.hidden = true;
      slotLabel.textContent = '';
    }
  }

  const query = String(st.search || '').trim().toLowerCase();
  const filtered = events.filter((ev) => {
    if(!ev) return false;
    if(st.slotKey && ev.slotKey !== st.slotKey) return false;
    if(st.severity !== 'all' && String(ev.severity || 'info') !== st.severity) return false;
    const isLiveNow = ev.eventType !== 'CLEARED' && currentSlotIds.get(ev.slotKey) === ev.id;
    if(st.mode === 'current' && !isLiveNow) return false;
    if(st.mode === 'changes' && ev.eventType === 'NEW' && !ev.previousText) return false;
    if(query){
      const hay = `${ev.text || ''} ${ev.previousText || ''} ${ev.id || ''} ${ev.slotKey || ''}`.toLowerCase();
      if(!hay.includes(query)) return false;
    }
    return true;
  });

  // Deduplicate "Current Only" so each active slot appears once with its latest text.
  const displayed = st.mode === 'current'
    ? (() => {
        const seen = new Set();
        return filtered.filter((ev) => {
          if(seen.has(ev.slotKey)) return false;
          seen.add(ev.slotKey);
          return true;
        });
      })()
    : filtered;

  const metaEl = modal.querySelector('#sig-history-meta');
  if(metaEl){
    metaEl.textContent = `Showing ${displayed.length} of ${events.length} buffered signal event${events.length === 1 ? '' : 's'} (up to 200 kept per symbol/expiry).`;
  }

  const listEl = modal.querySelector('#sig-history-list');
  if(listEl){
    if(!displayed.length){
      listEl.innerHTML = `<div class="sig-history-empty">${events.length ? 'No signals match the active filters.' : 'No signal builder events captured for this instrument yet.'}</div>`;
    } else {
      const sevLabel = (sev) => sev === 'warn' ? 'WARNING' : sev === 'ok' ? 'CONFIRM' : 'INFO';
      const sevIcon = (sev) => sev === 'warn' ? '⚠' : sev === 'ok' ? '✓' : '·';
      listEl.innerHTML = displayed.map((ev) => {
        const sev = ev.severity === 'warn' || ev.severity === 'ok' ? ev.severity : 'info';
        const isLiveNow = ev.eventType !== 'CLEARED' && currentSlotIds.get(ev.slotKey) === ev.id;
        const timeStr = ev.observedAt
          ? new Date(ev.observedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          : '';
        const typeLabel = String(ev.eventType || 'NEW').toUpperCase();
        return `
        <article class="sig-history-item is-${sev}${ev.eventType === 'CLEARED' ? ' is-cleared' : ''}">
          <div class="sig-history-item-head">
            <span class="sig-history-sev is-${sev}">${sevIcon(sev)} ${sevLabel(sev)}</span>
            <span class="sig-history-event is-${esc(typeLabel.toLowerCase())}">${esc(typeLabel)}</span>
            <span class="sig-history-state${isLiveNow ? ' is-live' : ''}">${isLiveNow ? 'CURRENT' : 'PAST'}</span>
            ${timeStr ? `<span class="sig-history-time">${esc(timeStr)}</span>` : ''}
          </div>
          <div class="sig-history-text">${esc(ev.text || '')}</div>
          ${ev.previousText ? `<div class="sig-history-prev"><span>Previous:</span> ${esc(ev.previousText)}</div>` : ''}
          <div class="sig-history-id">${esc(ev.id || ev.slotKey || '')}</div>
        </article>`;
      }).join('');
    }
  }

  this._updateSignalHistoryPendingBadge(modal, st, this._getCurrentSignalLog());
}
}
