// ============================================================
// ui-controls.js
// Phase 1 bootstrap cleanup (see master optimization prompt, Task
// "Dashboard bootstrap cleanup"): dashboard.js is meant to hold ONLY app
// init/wiring/coordination now. UiControls is a self-contained "UI"
// subsystem (sticky-offset measurement, the auto-refresh timer tab strip,
// the range/velocity flyout, and section-jump nav) with no market-data
// opinions of its own — pulled out verbatim, same treatment ws-manager.js/
// market-store.js already got.
//
// Depends on $i (dom-utils.js, loaded earlier) and on the global
// startAutoRefresh(...) compatibility shim / app.data.timerMins that
// dashboard.js's App-bootstrap section defines — those are only touched
// from inside switchTimer(), which (like every other UI handler here)
// only ever runs after a user interaction, i.e. long after all scripts +
// dashboard.js's wiring have finished running. See DashboardPro.html
// script order.
// ============================================================

// ── STICKY HEADER STACK ──
// .sec-nav (#sec-nav-bar) and .top-bar (#sec-topbar) are stacked sticky
// elements, followed by .chain-right-panel further down. Their `top`
// offsets used to be hand-picked pixel guesses (62px / 116px) baked into
// the CSS, which silently drift out of sync whenever either bar's real
// height changes — e.g. the VIX pill wrapping the top-bar to two lines,
// or the risk/strategy nav buttons toggling visible — causing the bar
// below to overlap or leave a gap. This measures the actual rendered
// heights and feeds them back in as CSS custom properties so the offsets
// stay correct no matter what's currently showing.
const STICKY_GAP = 6; // matches .sec-nav / .top-bar margin-bottom
const STICKY_BASE_TOP = 8; // matches .sec-nav's own `top`

class UiControls {
  constructor() {
  const saved = typeof loadDashboardUiState === 'function' ? loadDashboardUiState() : {};
  this._initialRestoreSnapshot = saved && typeof saved === 'object' ? { ...saved } : {};
  this._navAndCardsRestored = false;
  this._modalAndScrollRestored = false;
  this._restoringUiState = false;
  this.dashboardDestination = saved.destination || 'home';
  this.marketSegment = saved.marketSegment || 'snapshot';
  this.analyticsSegment = ['overview', 'flow', 'institutional', 'advanced', 'validation'].includes(saved.analyticsSegment)
    ? saved.analyticsSegment
    : 'institutional';
  this.dashboardWorkspace = saved.dashboardWorkspace || 'positioning';
  this.marketAction = saved.marketAction || '';
  this._tradeReturnDestination = ['home', 'market', 'analytics'].includes(saved.tradeReturnDestination)
    ? saved.tradeReturnDestination
    : 'home';
  this._jumpReturnState = null;
  this._preservingJumpReturn = false;
  }

  clearJumpReturnState(){
  this._jumpReturnState = null;
  }

  _persistUiPatch(patch) {
  if (this._restoringUiState || typeof saveDashboardUiState !== 'function') return;
  saveDashboardUiState(patch);
  }

  _persistNavState() {
  this._persistUiPatch({
    destination: this.dashboardDestination || 'home',
    marketSegment: this.marketSegment || 'snapshot',
    analyticsSegment: this.analyticsSegment || 'overview',
    dashboardWorkspace: this.dashboardWorkspace || 'positioning',
    marketAction: this.marketAction || '',
    tradeReturnDestination: this._tradeReturnDestination || 'home',
  });
  }

  cancelPendingModalRestore() {
  this._modalAndScrollRestored = true;
  }

  applyPersistedNavBeforeData() {
  const saved = this._initialRestoreSnapshot || {};
  this._restoringUiState = true;
  try {
    if (saved.railCollapsed) {
      document.body.classList.add('rail-collapsed');
      const control = document.getElementById('rail-collapse-btn');
      if (control) {
        control.textContent = '›';
        control.setAttribute('aria-expanded', 'false');
        control.setAttribute('aria-label', 'Expand dashboard navigation');
        control.title = 'Expand navigation';
      }
    }
    this.switchDashboardDestination(this.dashboardDestination || 'home');
    if (saved.chainLedgerView && typeof setOptionChainLedgerView === 'function') {
      setOptionChainLedgerView(saved.chainLedgerView);
    }
    if (saved.tradePanels?.portfolioOpen && typeof togglePortfolioPanel === 'function') {
      const panel = $i('pt-portfolio-panel');
      if (panel && !panel.classList.contains('open')) togglePortfolioPanel();
    }
    if (saved.tradePanels?.orderOpen && typeof toggleOrderPanel === 'function') {
      const panel = $i('pt-order-panel');
      if (panel && !panel.classList.contains('open')) toggleOrderPanel({ preserveForm: true });
    }
  } finally {
    this._restoringUiState = false;
  }
  }

  _isModalReadyForRestore(desc) {
  if (!desc || !desc.id) return true;
  const d = typeof _data !== 'undefined' ? _data : window.AppState?.wsState;
  const hasChain = Boolean(d && Array.isArray(d.chain) && d.chain.length > 0);
  switch (desc.id) {
    case 'option-chain-modal':
      return Boolean(document.getElementById('option-chain-table'));
    case 'oi-flow-modal':
    case 'iv-surface-modal':
    case 'greeks-dashboard-modal':
    case 'single-strike-detail-modal':
    case 'strike-detail-report-modal':
      return hasChain;
    case 'price-chart-modal':
      if (desc.kind === 'option') return hasChain;
      if (desc.kind === 'benchmark') {
        const bm = window.commodityPrices?.latestBenchmarks;
        return Boolean(bm && Object.keys(bm).length > 0);
      }
      return Boolean(d);
    default:
      return true;
  }
  }

  restoreAfterInitialRender() {
  const saved = this._initialRestoreSnapshot;
  if (!saved || (this._navAndCardsRestored && this._modalAndScrollRestored)) return;
  const dash = document.getElementById('dashboard');
  if (!dash || dash.style.display === 'none') return;

  this._restoringUiState = true;
  try {
    if (!this._navAndCardsRestored) {
      this._navAndCardsRestored = true;
      this.switchDashboardDestination(this.dashboardDestination || 'home');
      if (saved.velWin && typeof switchVelTab === 'function') {
        document.querySelectorAll('#vel-tabs-chain .tab-btn, #vel-tabs-side .tab-btn').forEach(btn => {
          btn.classList.toggle('active-vel', btn.textContent.trim() === `${saved.velWin}m`);
        });
      }
      if (saved.grkView && typeof document !== 'undefined') {
        document.querySelectorAll('#grk-tabs .tab-btn').forEach(btn => {
          const fn = btn.getAttribute('onclick') || '';
          btn.classList.toggle('active-grk', fn.includes(`'${saved.grkView}'`));
        });
      }
      if (saved.oiFlowMode) {
        const lbl = document.getElementById('oi-flow-label');
        if (lbl && typeof oiFlowLabel === 'function') lbl.textContent = oiFlowLabel(saved.oiFlowMode);
        document.querySelectorAll('#oi-flow-tabs .tab-btn').forEach(btn => {
          const fn = btn.getAttribute('onclick') || '';
          btn.classList.toggle('active-oif', fn.includes(`'${saved.oiFlowMode}'`));
        });
      }
      if (Array.isArray(saved.openDetails)) {
        saved.openDetails.forEach((id) => {
          const el = id ? document.getElementById(id) : null;
          if (el && el.tagName === 'DETAILS') {
            el.open = true;
          }
        });
      }
    }

    if (!this._modalAndScrollRestored) {
      const activeModal = saved.activeModal;
      if (activeModal && activeModal.id) {
        if (!this._isModalReadyForRestore(activeModal)) return;
        this._modalAndScrollRestored = true;
        if (typeof app !== 'undefined' && app.modal && typeof app.modal.restorePersistedModals === 'function') {
          app.modal.restorePersistedModals(activeModal, saved.modalStack, saved.optionChainScrollTop);
        }
      } else {
        this._modalAndScrollRestored = true;
        const y = Number(saved.scrollY);
        if (Number.isFinite(y) && y > 0 && !document.querySelector('.oc-modal.open')) {
          requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
        }
      }
    }
  } finally {
    this._restoringUiState = false;
  }
  }

  updateStickyOffsets(){
  const root = document.documentElement.style;
  const topBar = $i('sec-topbar');

  // The vertical nav rail (#sec-nav-bar) is now a fixed left-edge stripe,
  // not stacked above the top-bar, and the index ticker no longer has its
  // own row (it's inline inside the top-bar) — so the top-bar just sits
  // near the top of the viewport instead of being pushed down by either.
  const topBarTop = STICKY_BASE_TOP;
  root.setProperty('--topbar-top', topBarTop + 'px');

  const topBarH = topBar ? topBar.getBoundingClientRect().height : 44;
  const panelTop = topBarTop + topBarH + STICKY_GAP;
  root.setProperty('--panel-top', panelTop + 'px');
  const decisionPanel = document.getElementById('sec-decision');
  const isTradeDest = document.body?.dataset?.dashboardDestination === 'trade';
  const topAnchors = [
    topBar,
    document.getElementById('decision-engine-card'),
    document.getElementById('decision-detail-dock'),
    decisionPanel,
    document.querySelector?.('.market-header-instrument-row'),
    document.querySelector?.('.market-header-grid'),
  ].filter(el => el && typeof el.getBoundingClientRect === 'function' && el.getBoundingClientRect().height > 0);
  const maxAnchorBottom = topAnchors.reduce(
    (max, el) => Math.max(max, el.getBoundingClientRect().bottom),
    panelTop
  );
  const tradeWorkspaceTop = Math.max(
    panelTop + STICKY_GAP,
    Math.ceil(maxAnchorBottom) + STICKY_GAP
  );
  root.setProperty('--trade-workspace-top', `${tradeWorkspaceTop}px`);
  if (document.body?.classList) {
    const viewportH = typeof window !== 'undefined' ? (window.innerHeight || 0) : 0;
    const useFlowScroll = Boolean(isTradeDest && viewportH > 0 && tradeWorkspaceTop > viewportH * 0.58);
    document.body.classList.toggle('trade-flow-scroll', useFlowScroll);
  }

  // The old standalone `.head` bar above the chain table was removed
  // (see DashboardPro.html), so there is no local header height to add
  // to the sticky <thead> offset anymore. Force --head-h to 0 instead of
  // leaving it at a stale/default non-zero value — that stale value is
  // what was pushing the sticky thead down into the middle of the table
  // body instead of sitting flush above row 1.
  root.setProperty('--head-h', '0px');
}

  switchTimer(mins,el){
  app.data.timerMins=mins;
  document.querySelectorAll('[id^="timer-btn-"]').forEach(b=>b.classList.remove('active-range'));
  if(el) el.classList.add('active-range');
  startAutoRefresh(mins);
}

  toggleControlSidebar(){
  const el=$i('ctrl-sidebar');
  if(!el) return;
  const opening = !el.classList.contains('open');
  el.classList.toggle('open');
  if(opening){
    // Panel is no longer docked next to a fixed top-right toggle — that
    // button moved into the left #sec-nav-bar rail as "Range/Vel", so
    // position the flyout right next to wherever that button actually is
    // (its section-nav position can shift slightly depending on which
    // sec-btn-* items are visible) instead of a stale hardcoded spot.
    const proxyBtn = $i('ctrl-sidebar-toggle-btn');
    const btn = proxyBtn && proxyBtn.offsetParent ? proxyBtn : $i('rail-tools-toggle');
    if(btn){
      const r = btn.getBoundingClientRect();
      const vw = window.innerWidth, vh = window.innerHeight;
      // Give it a minimum offset from the nav rail so it never hugs the
      // literal edge (r.right is tiny for the narrow left rail, which was
      // pinning the panel flush against x≈80px — reading as clipped/cut-off
      // text and making it look like a stray row glued under whatever
      // section happened to be at that scroll position instead of a
      // floating flyout next to its own toggle button).
      const EDGE_MARGIN = 16;
      let left = Math.max(r.right + 8, EDGE_MARGIN);
      let top  = r.top;
      // Clamp so the panel can't render partially off-screen once its
      // max-width expands (measure after the 'open' class is applied).
      requestAnimationFrame(()=>{
        const pw = el.offsetWidth || 320;
        const ph = el.offsetHeight || 60;
        if(left + pw > vw - 8) left = Math.max(EDGE_MARGIN, vw - pw - 8);
        if(top + ph > vh - 8) top = Math.max(EDGE_MARGIN, vh - ph - 8);
        el.style.left = left + 'px';
        el.style.top  = top + 'px';
      });
      el.style.left = left + 'px';
      el.style.top  = top + 'px';
    }
  }
  }

  toggleNavigationRail(button){
  const collapsed = document.body.classList.toggle('rail-collapsed');
  if(collapsed){
    document.querySelectorAll('#sec-nav-bar > .rail-tools-menu[open]').forEach(menu=>{
      menu.open = false;
    });
  }
  const control = button || document.getElementById('rail-collapse-btn');
  if(control){
    control.textContent = collapsed ? '›' : '‹';
    control.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    control.setAttribute('aria-label', collapsed ? 'Expand dashboard navigation' : 'Collapse dashboard navigation');
    control.title = collapsed ? 'Expand navigation' : 'Collapse navigation';
  }
  this._persistUiPatch({ railCollapsed: collapsed });
  requestAnimationFrame(()=>{
    updateStickyOffsets();
    if(window.resizeGreeksMoneynessChart) resizeGreeksMoneynessChart('greeksChart');
  });
  }

  _expandAnalyticsWorkspaceCards(segment) {
  const cardsBySegment = {
    institutional: ['probability-card'],
    advanced: ['advanced-analytics-card', 'strategy-simulator-card'],
    validation: ['volatility-card', 'scenario-analysis-card'],
  };
  (cardsBySegment[segment] || []).forEach((cardId) => {
    const card = document.getElementById(cardId);
    if (card && card.tagName === 'DETAILS') card.open = true;
  });
  }

  switchDashboardDestination(name, invoker){
  const allowed = new Set(['home','market','chain','analytics','trade']);
  const next = allowed.has(name) ? name : 'home';
  const prevDestination = this.dashboardDestination || document.body.dataset.dashboardDestination || 'home';
  if(!this._restoringUiState && !this._preservingJumpReturn){
    this._jumpReturnState = null;
  }
  if(next === 'trade' && prevDestination !== 'trade' && prevDestination !== 'chain'){
    this._tradeReturnDestination = prevDestination;
  }

  this.dashboardDestination = next;
  document.body.dataset.dashboardDestination = next;
  if(next === 'home' && (
    window.dashboardInstrumentMode === 'stock'
    || window.fnoHomeView?._effectiveTab?.() === 'technical'
  )) window.syncHomeTechnicalAnalysis?.();
  if(next === 'trade' && prevDestination !== 'trade' && !this._restoringUiState && !this._preservingJumpReturn && typeof window !== 'undefined' && typeof window.scrollTo === 'function'){
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
  window.ptPlaceDecisionRiskPlanForDestination?.();
  this._persistNavState();

  if(prevDestination === 'trade' && next !== 'trade'){
    const portfolioPanel = $i('pt-portfolio-panel');
    const orderPanel = $i('pt-order-panel');
    if(portfolioPanel?.classList.contains('open')) ptClosePanel('pt-portfolio-panel', 'pt-toggle-btn');
    else if(orderPanel?.classList.contains('open')) ptClosePanel('pt-order-panel', 'pt-order-toggle-btn');
  }

  /*
   * Desktop information architecture
   *
   * Home
   *   Decision anchor and live market header.
   *
   * Market
   *   Market Research landing with pulse and snapshot segments.
   *
   * Analytics
   *   Analytics Research landing with participation, institutional and validation segments.
   *
   * Each analytical workspace has one primary destination. The same DOM is
   * reused; nothing is recomputed.
   */
  const visibleByDestination = {
    home: [],
    market: ['positioning'],
    chain: [],
    analytics: this.analyticsSegment && this.analyticsSegment !== 'overview'
      ? [this.analyticsSegment]
      : ['flow', 'institutional', 'advanced', 'validation'],
    trade: []
  };

  const visible = new Set(visibleByDestination[next]);

  document.querySelectorAll('[data-dashboard-workspace]').forEach(section=>{
    section.hidden = !visible.has(section.dataset.dashboardWorkspace);
  });
  document.querySelectorAll('[data-market-segment]').forEach(segment=>{
    segment.hidden = next !== 'market' || this.marketSegment !== segment.dataset.marketSegment;
  });
  document.querySelectorAll('.market-segment-nav [data-market-key]').forEach(button=>{
    const active = button.dataset.marketKey === this.marketSegment
      || button.dataset.marketKey === this.marketAction;
    button.classList.toggle('active', active);
    if(button.dataset.marketAction){
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.removeAttribute('aria-current');
    }else if(active){
      button.setAttribute('aria-current', 'page');
    }else{
      button.removeAttribute('aria-current');
    }
  });

  document.querySelectorAll('[data-primary-nav]').forEach(button=>{
    const active = button.dataset.primaryNav === next
      || (button.dataset.primaryNav === 'home' && (next === 'market' || next === 'analytics'));
    button.classList.toggle('primary-active', active);
    if(active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  window.fnoHomeView?._applyState?.(document.querySelector('#dashboard > .market-header-grid'));
  document.querySelectorAll('.analytics-research-nav [data-segment-key]').forEach(button=>{
    const active = button.dataset.segmentKey === this.analyticsSegment;
    button.classList.toggle('active', active);
    if(active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  if(next === 'analytics' && !this._restoringUiState && !this._preservingJumpReturn){
    this._expandAnalyticsWorkspaceCards(this.analyticsSegment);
  }

  if(invoker) invoker.focus({preventScroll:true});

  requestAnimationFrame(()=>{
    updateStickyOffsets();
    if(next === 'trade' && window.ptPositionPanelNear){
      window.ptPositionPanelNear('pt-order-panel', 'pt-order-toggle-btn');
    }

    if(
      visible.has('positioning') &&
      this.marketSegment === 'pulse' &&
      document.getElementById('sec-greeks-moneyness')?.open &&
      window.resizeGreeksMoneynessChart
    ){
      resizeGreeksMoneynessChart('greeksChart');
    }

    if(next === 'analytics' && this.analyticsSegment === 'advanced'){
      const simCard = document.getElementById('strategy-simulator-card');
      if(simCard && simCard.open){
        if(window.renderStratPayoff) window.renderStratPayoff();
        if(window.simInit) window.simInit();
        else if(window.simUpdate) window.simUpdate();
      }
    }

    // Hidden workspaces/segments skip live-tick patching; sync newly revealed
    // containers immediately so switching tabs never shows stale data.
    if((next === 'market' || next === 'analytics') && !this._restoringUiState){
      if(window.dashboardInstrumentMode === 'commodity' && window.commodityPrices && next === 'market'){
        const pulseSection = document.querySelector('#commodity-dashboard-slot [data-market-segment="pulse"]');
        if(pulseSection && !pulseSection.hidden && typeof window.commodityPrices._renderSharedMarketPulse === 'function'){
          window.commodityPrices._renderSharedMarketPulse();
        }
      }
      if(typeof window._rerenderChainPanels === 'function' && typeof _data !== 'undefined' && _data){
        window._rerenderChainPanels();
      }
    }
  });
  }

  returnFromTrade(){
  if(this.dashboardDestination !== 'trade') return;
  const dest = ['home', 'market', 'analytics'].includes(this._tradeReturnDestination)
    ? this._tradeReturnDestination
    : 'home';
  const button = document.querySelector(`[data-primary-nav="${dest}"]`);
  this.switchDashboardDestination(dest, button || undefined);
  if(dest === 'home'){
    document.querySelectorAll('#sec-nav-bar .sec-btn[onclick*="secJump"]').forEach(b => b.classList.remove('active'));
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
  }

  /*
   * Compatibility router for existing section jumps.
   * Old analytical names remain valid internally, but they now resolve
   * into the correct primary desktop destination.
   */
  switchDashboardWorkspace(name, invoker){
  if(name === 'overview'){
    this.analyticsSegment = 'overview';
    this.switchDashboardDestination('analytics', invoker);
    return;
  }
  const allowed = new Set([
    'positioning',
    'flow',
    'institutional',
    'advanced',
    'validation'
  ]);

  const next = allowed.has(name) ? name : 'positioning';
  this.dashboardWorkspace = next;
  if(next !== 'positioning') this.analyticsSegment = next;
  if(next === 'positioning' && (!this.marketSegment || this.marketSegment === 'overview')){
    this.marketSegment = 'snapshot';
  }

  const destination =
    next === 'positioning'
      ? 'market'
      : 'analytics';

  this.switchDashboardDestination(destination, invoker);
  }

  markMarketAction(action){
  const allowed = new Set(['option-chain','oi-flow']);
  if(!allowed.has(action)) return;
  this.marketAction = action;
  this._persistNavState();
  }

  scrollExpandedCardIntoView(card){
  if(!card) return;
  const offsetPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-top')) || 60;
  const targetY = card.getBoundingClientRect().top + window.scrollY - offsetPx - 8;
  window.scrollTo({top:Math.max(0,targetY),behavior:'smooth'});
  }

  secJump(id){
  const prevDestination = this.dashboardDestination || 'home';
  const prevWorkspace = this.dashboardWorkspace || 'positioning';
  const prevAnalyticsSegment = this.analyticsSegment || 'overview';
  const prevMarketSegment = this.marketSegment || 'snapshot';
  const prevMarketAction = this.marketAction || '';
  const prevScrollY = typeof window !== 'undefined' ? Math.max(0, Math.round(window.scrollY || 0)) : 0;
  const prevInvoker = typeof document !== 'undefined' && document.activeElement && document.activeElement !== document.body
    ? document.activeElement
    : null;
  const marketSegmentByTarget = {
    'zone-structure':'pulse',
    'zone-market-snapshot':'snapshot',
    'commodity-market-pulse-section':'pulse',
    'commodity-option-chain':'snapshot'
  };
  const workspaceByTarget = {
    'zone-capital-flow':'flow',
    'zone-institutional':'institutional',
    'zone-advanced-analytics':'advanced',
    'strategy-simulator-card':'advanced',
    'zone-confirmation':'validation',
    'volatility-card':'validation',
    'scenario-analysis-card':'validation'
  };
  this._preservingJumpReturn = true;
  try {
    if(marketSegmentByTarget[id]){
      this.marketSegment = marketSegmentByTarget[id];
      this.marketAction = '';
      this.switchDashboardWorkspace('positioning');
    } else if(workspaceByTarget[id]){
      if(typeof window !== 'undefined' && window.fnoHomeView){
        window.fnoHomeView.analyticsFocus = id === 'strategy-simulator-card'
          ? 'simulator'
          : id === 'zone-advanced-analytics'
            ? 'advanced'
            : '';
      }
      this.switchDashboardWorkspace(workspaceByTarget[id]);
    }
  } finally {
    this._preservingJumpReturn = false;
  }
  this._persistNavState();
  const segmentNavSelector = marketSegmentByTarget[id]
    ? '.market-segment-nav'
    : workspaceByTarget[id]
      ? '.analytics-research-nav'
      : null;
  const activeSegmentKey = marketSegmentByTarget[id] || workspaceByTarget[id];
  if(segmentNavSelector){
    document.querySelectorAll(`${segmentNavSelector} [data-segment-key]`).forEach(button=>{
      const active = button.dataset.segmentKey === activeSegmentKey;
      button.classList.toggle('active', active);
      if(active) button.setAttribute('aria-current', workspaceByTarget[id] ? 'step' : 'page');
      else button.removeAttribute('aria-current');
    });
  }
  let el=document.getElementById(id)
    || document.getElementById(id.replace(/-static$/,''))
    || document.getElementById(id+'-static');
  if(!el) return;

  // Switching between Market sub-segments (Market Pulse / Option Snapshot)
  // while already on the Market destination swaps the visible panel in place
  // beneath .market-overview — scrolling past .market-overview would push the
  // segment tabs themselves off-screen under the sticky topbar.
  if(marketSegmentByTarget[id] && prevDestination === 'market'){
    return;
  }
  
  const resolvedId=el.id;
  // Tier-3 targets (e.g. iv-hv-skew-detail-card) are <details class="card">
  // elements, collapsed by default — scrolling to a closed disclosure with
  // no visible content defeats the point of "jump to section". Force it
  // open first (covers both the target itself being a <details> and it
  // being nested inside one).
  const analyticsSegmentTargets = new Set([
    'zone-capital-flow',
    'zone-institutional',
    'zone-advanced-analytics',
    'zone-confirmation'
  ]);
  const detailsEl = el.tagName==='DETAILS'
    ? el
    : (el.closest('details') || (id === 'zone-advanced-analytics' ? document.getElementById('advanced-analytics-card') : null));
  const prevDetailsOpen = detailsEl ? Boolean(detailsEl.open) : null;
  if(detailsEl) detailsEl.open = true;
  if(analyticsSegmentTargets.has(id) && !(prevDestination !== 'analytics' && id === 'zone-advanced-analytics')){
    this._expandAnalyticsWorkspaceCards(workspaceByTarget[id]);
  }

  // Switching between Analytics sub-segments while already on Analytics
  // swaps the visible workspace in place beneath .analytics-overview —
  // scrolling past .analytics-overview would push the 01-04 step nav
  // off-screen under the sticky topbar.
  if(analyticsSegmentTargets.has(id) && prevDestination === 'analytics'){
    this._jumpReturnState = null;
    return;
  }

  if(this.dashboardDestination !== prevDestination || (detailsEl && detailsEl.id === 'strategy-simulator-card')){
    const invokerSelector = id === 'strategy-simulator-card'
      ? '.dd-strategy-jump'
      : id === 'zone-advanced-analytics'
        ? '.decision-confirmation-chip'
        : id === 'zone-capital-flow'
          ? '.glance-chip--action'
          : null;
    this._jumpReturnState = {
      destination: prevDestination,
      dashboardWorkspace: prevWorkspace,
      analyticsSegment: prevAnalyticsSegment,
      marketSegment: prevMarketSegment,
      marketAction: prevMarketAction,
      scrollY: prevScrollY,
      detailsId: detailsEl && detailsEl.id ? detailsEl.id : null,
      prevDetailsOpen,
      invoker: prevInvoker,
      invokerSelector,
    };
  }
  if(detailsEl && detailsEl.id === 'strategy-simulator-card' && typeof requestAnimationFrame === 'function'){
    requestAnimationFrame(()=>{
      if(window.renderStratPayoff) window.renderStratPayoff();
      if(window.simUpdate) window.simUpdate();
    });
  }

  // Scroll manually instead of scrollIntoView({block:'start'}) — that
  // aligns the target's top edge with the viewport's top edge, which is
  // exactly where the sticky .top-bar (position:sticky, ~44px+padding,
  // z-index:997) sits, so the section's own heading was landing right
  // underneath it. --panel-top is already the live-measured height of
  // everything sticky-stacked above the scrolling content (see
  // updateStickyOffsets() above), so reuse it here as the scroll offset
  // instead of a second hardcoded guess that could drift out of sync
  // with it.
  const offsetPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-top')) || 60;
  const EXTRA_GAP = 8;
  const targetY = el.getBoundingClientRect().top + window.scrollY - offsetPx - EXTRA_GAP;
  window.scrollTo({top: Math.max(0, targetY), behavior:'smooth'});
  
  // Update nav buttons
  document.querySelectorAll('#sec-nav-bar .sec-btn:not(#sticky-refresh-btn)').forEach(b=>{
    const fn=b.getAttribute('onclick')||'';
    const btnId=(fn.match(/secJump\('([^']+)'\)/)||[])[1]||'';
    const base=s=>s.replace(/-static$/,'');
    b.classList.toggle('active', base(btnId)===base(resolvedId));
  });
  
  el.style.outline='2px solid rgba(51,154,240,0.5)';
  el.style.outlineOffset='2px';
  setTimeout(()=>{el.style.outline='';el.style.outlineOffset='';},900);
}

  /**
   * Returns from a cross-destination secJump (e.g. Home -> Analytics
   * Strategy Payoff & Simulator) back to the originating destination,
   * restoring scroll position, focus, and any disclosure card opened by
   * the jump.
   */
  returnFromSecJump(){
  const ret = this._jumpReturnState;
  if(!ret) return false;
  this._jumpReturnState = null;

  if(ret.detailsId && (ret.prevDetailsOpen === false || ret.detailsId === 'strategy-simulator-card')){
    const detailsEl = document.getElementById(ret.detailsId);
    if(detailsEl && detailsEl.tagName === 'DETAILS'){
      detailsEl.open = false;
    }
  }

  this.dashboardWorkspace = ret.dashboardWorkspace || 'positioning';
  this.analyticsSegment = ['flow', 'institutional', 'advanced', 'validation'].includes(ret.analyticsSegment)
    ? ret.analyticsSegment
    : 'institutional';
  this.marketSegment = ret.marketSegment || 'snapshot';
  this.marketAction = ret.marketAction || '';
  if(this.dashboardDestination !== (ret.destination || 'home')){
    this.switchDashboardDestination(ret.destination || 'home');
  }

  if(ret.destination === 'analytics'){
    document.querySelectorAll('.analytics-research-nav [data-segment-key]').forEach(button=>{
      const active = button.dataset.segmentKey === ret.analyticsSegment;
      button.classList.toggle('active', active);
      if(active) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
  }

  const restorePositionAndFocus = () => {
    if(Number.isFinite(ret.scrollY) && typeof window !== 'undefined' && typeof window.scrollTo === 'function'){
      window.scrollTo({ top: Math.max(0, ret.scrollY), behavior: 'auto' });
    }
    const invokerTarget = (ret.invoker && ret.invoker.isConnected)
      ? ret.invoker
      : (ret.invokerSelector && typeof document.querySelector === 'function'
        ? document.querySelector(ret.invokerSelector)
        : null);
    if(invokerTarget && typeof invokerTarget.focus === 'function'){
      try { invokerTarget.focus({ preventScroll: true }); } catch (_) {}
    }
  };

  if(typeof requestAnimationFrame === 'function'){
    requestAnimationFrame(restorePositionAndFocus);
  } else {
    restorePositionAndFocus();
  }
  return true;
  }

}

(() => {
  const menu = document.getElementById('backend-control-menu');
  const backendAction = document.getElementById('backend-control-action');
  const backendReturn = document.getElementById('backend-control-return');
  const backendStatus = document.getElementById('backend-control-status');
  const backendMessage = document.getElementById('backend-control-message');
  const portValue = new URLSearchParams(window.location.search).get('controlPort');
  const controlPort = Number(portValue);

  if (!menu || !backendAction || !backendReturn || !backendStatus || !backendMessage ||
      !/^\d{1,5}$/.test(portValue || '') || controlPort < 1 || controlPort > 65535) return;

  menu.hidden = false;
  const apiUrl = `${window.location.protocol}//${window.location.hostname}:${controlPort}/api`;
  backendReturn.href = `${window.location.protocol}//${window.location.hostname}:${controlPort}/`;
  let backendRunning = false;
  let backendBusy = false;
  let backendRefreshing = false;

  async function refreshBackendStatus() {
    if (backendRefreshing) return;
    backendRefreshing = true;
    try {
      const response = await fetch(`${apiUrl}/status`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Backend status request failed (${response.status}).`);
      const state = await response.json();
      backendRunning = Boolean(state.running);
      backendStatus.textContent = state.ready ? 'Ready' : backendRunning ? 'Starting' : 'Stopped';
      backendStatus.dataset.state = state.ready ? 'ready' : backendRunning ? 'starting' : 'stopped';
      backendAction.hidden = false;
      backendReturn.hidden = backendRunning;
      backendAction.querySelector('strong').textContent = backendRunning ? 'Stop' : 'Start';
      backendAction.setAttribute('aria-label', `${backendRunning ? 'Stop' : 'Start'} backend`);
      backendAction.title = `${backendRunning ? 'Stop' : 'Start'} backend`;
      backendAction.disabled = backendBusy;
      if (state.error) backendMessage.textContent = state.error;
      else if (!backendBusy) backendMessage.textContent = '';
    } catch (error) {
      backendStatus.textContent = 'Offline';
      backendStatus.dataset.state = 'stopped';
      backendAction.disabled = true;
      backendAction.hidden = true;
      backendReturn.hidden = false;
      backendMessage.textContent = error.message;
    } finally {
      backendRefreshing = false;
    }
  }

  async function sendControlRequest(path, payload) {
    const response = await fetch(`${apiUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Service request failed (${response.status}).`);
    return result;
  }

  backendAction.addEventListener('click', async () => {
    if (backendBusy) return;
    const start = !backendRunning;
    if (!start && !window.confirm('Stop the mTerminals backend? The dashboard will stay open.')) return;
    backendBusy = true;
    backendAction.disabled = true;
    backendMessage.textContent = start ? 'Starting backend…' : 'Stopping backend…';
    try {
      await sendControlRequest(start ? '/start' : '/stop', start ? { symbol: 'NIFTY' } : {});
      await refreshBackendStatus();
    } catch (error) {
      backendMessage.textContent = error.message;
    } finally {
      backendBusy = false;
      backendAction.disabled = false;
      await refreshBackendStatus();
    }
  });

  refreshBackendStatus();
  window.setInterval(refreshBackendStatus, 2000);
})();
