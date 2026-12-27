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
  // Always enter Market and Analytics showing all subcontexts until a pill is clicked.
  this.marketSegment = '';
  this.analyticsSegment = 'overview';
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
    dashboardWorkspace: this.dashboardWorkspace || 'positioning',
    marketAction: this.marketAction || '',
    tradeReturnDestination: this._tradeReturnDestination || 'home',
  });
  }

  _syncRailContext(destination = this.dashboardDestination) {
  const nav = document.getElementById('rail-context-nav');
  const heading = document.getElementById('rail-context-heading');
  if (!nav) return;
  const homeView = window.dashboardInstrumentMode === 'stock'
    ? window.equityStockView
    : window.fnoHomeView;
  const homeTab = homeView?._effectiveTab?.(homeView.activeTab) || homeView?.activeTab || 'overview';
  const homeSub = homeView?._getActiveSubContext?.(homeTab) || '';
  const homeKeys = new Set(
    (homeView?._getSubContextItems?.(homeTab, homeView.symbol) || [])
      .filter((item) => !item.disabled)
      .map((item) => item.key),
  );
  const labels = {
    home: `Home · ${homeTab[0].toUpperCase()}${homeTab.slice(1)}`,
    market: 'Market sections',
    analytics: 'Analytics sections',
    trade: 'Trade actions',
  };
  const available = ['home', 'market', 'analytics', 'trade'].includes(destination);
  nav.hidden = !available;
  nav.setAttribute('aria-label', labels[destination] || 'Workspace sections');
  if (heading) heading.textContent = labels[destination] || 'Workspace sections';
  nav.querySelectorAll('[data-rail-destination]').forEach((button) => {
    const modeMismatch = button.dataset.railMode === 'equity'
      && window.dashboardInstrumentMode === 'commodity';
    const homeTabMismatch = destination === 'home'
      && button.dataset.railHomeTab
      && button.dataset.railHomeTab !== homeTab;
    const unavailableHomeContext = Boolean(homeView) && destination === 'home'
      && button.dataset.railHomeTab === homeTab
      && !homeKeys.has(button.dataset.railContextKey);
    button.hidden = button.dataset.railDestination !== destination
      || modeMismatch || homeTabMismatch || unavailableHomeContext;
    const active = (destination === 'market'
        && button.dataset.railContextKey
        && button.dataset.railContextKey === this.marketSegment)
      || (destination === 'analytics'
        && button.dataset.railContextKey
        && button.dataset.railContextKey === this.analyticsSegment)
      || (destination === 'home'
        && button.dataset.railHomeTab === homeTab
        && button.dataset.railContextKey === homeSub);
    button.classList.toggle('active', Boolean(active));
    if (active) button.setAttribute('aria-current', 'location');
    else button.removeAttribute('aria-current');
  });
  }

  selectHomeContext(tab, key) {
  const view = window.dashboardInstrumentMode === 'stock'
    ? window.equityStockView
    : window.fnoHomeView;
  if (!view) return;
  if (this.dashboardDestination !== 'home') this.switchDashboardDestination('home');
  if (view.activeTab !== tab) view.setTab(tab);
  const current = view._getActiveSubContext?.(tab) || '';
  if (current !== key) view.toggleSubContext(key);
  this._syncRailContext('home');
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
  this._syncRailContext(next);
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
  const showFilteredMarketSegment = Boolean(this.marketSegment && this.marketSegment !== 'overview');
  document.querySelectorAll('[data-market-segment]').forEach(segment=>{
    const segKey = segment.dataset.marketSegment;
    const matchesFiltered = this.marketSegment === segKey
      || (segKey === 'breadth' && this.marketSegment === 'heatmap');
    segment.hidden = next !== 'market' || (showFilteredMarketSegment && !matchesFiltered);
    if(segKey === 'breadth' && segment.dataset){
      if(next === 'market' && (this.marketSegment === 'breadth' || this.marketSegment === 'heatmap')){
        segment.dataset.breadthFilter = this.marketSegment;
      }else{
        delete segment.dataset.breadthFilter;
      }
    }
  });
  document.querySelectorAll('.market-segment-nav [data-market-key]').forEach(button=>{
    const active = Boolean(showFilteredMarketSegment && button.dataset.marketKey === this.marketSegment)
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
      (!this.marketSegment || this.marketSegment === 'overview' || this.marketSegment === 'pulse') &&
      document.getElementById('sec-greeks-moneyness')?.open &&
      window.resizeGreeksMoneynessChart
    ){
      resizeGreeksMoneynessChart('greeksChart');
    }

    if(next === 'analytics' && (!this.analyticsSegment || this.analyticsSegment === 'overview' || this.analyticsSegment === 'advanced')){
      const simCard = document.getElementById('strategy-simulator-card');
      if(simCard && simCard.open){
        if(window.renderStratPayoff) window.renderStratPayoff();
        if(window.simInit) window.simInit();
        else if(window.simUpdate) window.simUpdate();
      }
    }

    // Hidden workspaces/segments skip live-tick patching; sync newly revealed
    // containers immediately so switching tabs never shows stale data.
    if(!this._restoringUiState){
      if(next === 'home'){
        const activeMode = window.dashboardInstrumentMode || 'equity';
        const hasLiveData = typeof _data !== 'undefined' && Boolean(_data);
        const grid = document.querySelector?.('#dashboard > .market-header-grid');
        if(activeMode === 'equity' && hasLiveData){
          if(!grid || grid.dataset?.fnoCashOnly === 'true'){
            if(typeof window.renderDashboard === 'function') window.renderDashboard(_data);
            else if(typeof app !== 'undefined' && app.chain && typeof app.chain.renderDashboard === 'function') app.chain.renderDashboard(_data);
          }else{
            if(typeof window._rerenderChainPanels === 'function') window._rerenderChainPanels();
            window.fnoHomeView?._loadTabContent?.(_data);
          }
        }else if(activeMode === 'stock' && window.equityStockView){
          if(window.equityStockView.activeTab === 'overview'){
            window.equityStockView._loadEquityChart?.(window.equityStockView.symbol);
          }
        }
      }else if(next === 'market' || next === 'analytics'){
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
  if(next === 'positioning' && this.marketSegment === 'overview'){
    this.marketSegment = '';
  }

  const destination =
    next === 'positioning'
      ? 'market'
      : 'analytics';

  this.switchDashboardDestination(destination, invoker);
  }

  markMarketAction(action){
  const allowed = new Set(['option-chain','oi-flow','greeks-gex']);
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
  const prevAnalyticsFocus = (typeof window !== 'undefined' && window.fnoHomeView?.analyticsFocus) || '';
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
  const preSimCard = id === 'strategy-simulator-card' ? document.getElementById('strategy-simulator-card') : null;
  const preSimOpen = preSimCard && preSimCard.tagName === 'DETAILS' ? Boolean(preSimCard.open) : null;
  this._preservingJumpReturn = true;
  try {
    if(marketSegmentByTarget[id]){
      this.marketSegment = marketSegmentByTarget[id];
      this.marketAction = '';
      this.switchDashboardWorkspace('positioning');
    } else if(workspaceByTarget[id]){
      if(preSimCard && preSimCard.tagName === 'DETAILS') preSimCard.open = true;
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
  document.querySelectorAll('#rail-context-nav [data-rail-jump]').forEach(button=>{
    const active = button.dataset.railJump === resolvedId;
    button.classList.toggle('active', active);
    if(active) button.setAttribute('aria-current', 'location');
    else button.removeAttribute('aria-current');
  });
  // Tier-3 targets (e.g. iv-hv-skew-detail-card) are <details class="card">
  // elements, collapsed by default — scrolling to a closed disclosure with
  // no visible content defeats the point of "jump to section". Force it
  // open first (covers both the target itself being a <details> and it
  // being nested inside one).
  const analyticsSegmentTargets = new Set([
    'zone-capital-flow',
    'zone-institutional',
    'zone-advanced-analytics',
    'strategy-simulator-card',
    'zone-confirmation'
  ]);
  const detailsEl = el.tagName==='DETAILS'
    ? el
    : (el.closest('details') || (id === 'zone-advanced-analytics' ? document.getElementById('advanced-analytics-card') : null));
  const prevDetailsOpen = detailsEl
    ? (detailsEl === preSimCard && preSimOpen !== null ? preSimOpen : Boolean(detailsEl.open))
    : null;
  if(detailsEl) detailsEl.open = true;
  if(
    analyticsSegmentTargets.has(id)
    && id !== 'strategy-simulator-card'
    && !(prevDestination !== 'analytics' && id === 'zone-advanced-analytics')
  ){
    this._expandAnalyticsWorkspaceCards(workspaceByTarget[id]);
  }

  // Switching between Analytics sub-segments while already on Analytics
  // swaps the visible workspace in place beneath .analytics-overview —
  // scrolling past .analytics-overview would push the 01-04 step nav
  // off-screen under the sticky topbar.
  if(analyticsSegmentTargets.has(id) && prevDestination === 'analytics'){
    this._jumpReturnState = null;
    if(detailsEl && detailsEl.id === 'strategy-simulator-card' && typeof requestAnimationFrame === 'function'){
      requestAnimationFrame(()=>{
        if(window.renderStratPayoff) window.renderStratPayoff();
        if(window.simInit) window.simInit();
        else if(window.simUpdate) window.simUpdate();
      });
    }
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
      analyticsFocus: prevAnalyticsFocus,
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
  if(typeof window !== 'undefined' && window.fnoHomeView){
    window.fnoHomeView.analyticsFocus = ret.analyticsFocus || '';
  }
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
  const wsInput = document.getElementById('loader-ws-input');
  const wsUrlLabel = document.getElementById('ws-url-label');
  const wsConnectBtn = document.getElementById('loader-ws-connect');
  const wsResetBtn = document.getElementById('loader-ws-reset');
  const fileBtn = document.getElementById('loader-file-btn');
  const fileInput = document.getElementById('file-input');

  const defaultWs = (typeof Config !== 'undefined' && Config.ws && Config.ws.url) ? Config.ws.url : '';
  if (wsUrlLabel && defaultWs) wsUrlLabel.textContent = defaultWs;
  if (wsInput && defaultWs) wsInput.value = defaultWs;

  wsConnectBtn?.addEventListener('click', () => {
    const next = String(wsInput?.value || '').trim();
    if (!next || typeof connectWebSocket !== 'function') return;
    if (wsUrlLabel) wsUrlLabel.textContent = next;
    connectWebSocket(next);
  });
  wsInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      wsConnectBtn?.click();
    }
  });
  wsResetBtn?.addEventListener('click', () => {
    if (!defaultWs) return;
    if (wsInput) wsInput.value = defaultWs;
    if (wsUrlLabel) wsUrlLabel.textContent = defaultWs;
    if (typeof connectWebSocket === 'function') connectWebSocket(defaultWs);
  });
  fileBtn?.addEventListener('click', () => fileInput?.click());
})();

(() => {
  const menu = document.getElementById('backend-control-menu');
  const backendAction = document.getElementById('backend-control-action');
  const backendOpenBtn = document.getElementById('backend-control-open-btn');
  const backendStatus = document.getElementById('backend-control-status');
  const backendMessage = document.getElementById('backend-control-message');
  const modal = document.getElementById('backend-control-modal');
  const modalClose = document.getElementById('backend-control-modal-close');
  const modalStatusPill = document.getElementById('backend-modal-status-pill');
  const modalLogBadge = document.getElementById('backend-modal-log-badge');
  const modalMsg = document.getElementById('backend-modal-message');
  const modalStartBtn = document.getElementById('backend-modal-start-btn');
  const modalStopBtn = document.getElementById('backend-modal-stop-btn');
  const backendBroker = document.getElementById('backend-control-broker');
  const backendCredWrap = document.getElementById('backend-control-cred-wrap');
  const backendCredField = document.getElementById('backend-control-cred-field');
  const backendCredFields = document.getElementById('backend-control-cred-fields');
  const backendCredSave = document.getElementById('backend-control-cred-save');
  const backendLog = document.getElementById('backend-control-log');
  const mobileMode = document.getElementById('backend-mobile-mode');
  const mobileStartBtn = document.getElementById('backend-mobile-start-btn');
  const mobileStopBtn = document.getElementById('backend-mobile-stop-btn');
  const mobileStatus = document.getElementById('backend-mobile-status');
  const mobileMsg = document.getElementById('backend-mobile-msg');
  const loaderBox = document.getElementById('loader-control-box');
  const loaderStatus = document.getElementById('loader-control-status');
  const loaderStartBtn = document.getElementById('loader-start-btn');
  const loaderSettingsBtn = document.getElementById('loader-settings-btn');
  const loaderBrowseBtn = document.getElementById('loader-browse-btn');
  const loaderMsg = document.getElementById('loader-control-msg');
  const loaderDeck = document.getElementById('loader-deck');
  const engineStateText = document.getElementById('engine-state-text');

  if (!menu || !backendAction || !backendStatus || !backendMessage) return;

  const BROKER_LABELS = {
    SMARTAPI: 'Angel One (SmartAPI)',
    UPSTOX: 'Upstox',
    KITE: 'Zerodha (Kite)',
    SHOONYA: 'Shoonya',
    BREEZE: 'ICICI Direct (Breeze)',
    KOTAK: 'Kotak Neo',
    PAYTM: 'Paytm Money',
    GROWW: 'Groww',
    NSE_BSE: 'NSE/BSE public data',
  };

  let launcherAvailable = null;
  let backendRunning = false;
  let backendBusy = false;
  let backendRefreshing = false;
  let mobileBusy = false;
  let wasReady = false;
  let brokerSchema = null;
  let configuredMap = {};
  let activeBroker = '';
  let userPickedBroker = false;
  let brokersPopulated = false;
  let logTimer = null;
  let logIntervalMs = 0;

  function openBackendModal() {
    if (!modal) return;
    modal.hidden = false;
    modal.classList.add('open');
    refreshBackendLog();
    refreshMobileStatus();
    scheduleLogPoll(backendRunning ? 750 : 2000);
    modal.querySelector('.backend-modal-panel')?.focus?.();
  }

  function closeBackendModal() {
    if (!modal) return;
    modal.classList.remove('open');
    modal.hidden = true;
    backendOpenBtn?.focus?.();
  }

  backendOpenBtn?.addEventListener('click', openBackendModal);
  loaderSettingsBtn?.addEventListener('click', openBackendModal);
  modalClose?.addEventListener('click', closeBackendModal);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeBackendModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && modal.classList.contains('open')) closeBackendModal();
  });

  function preferredDailyKey(fields) {
    const match = (fields || []).find(([k]) => /SESSION|ACCESS_TOKEN/i.test(k));
    return (match && match[0]) || ((fields && fields[0] && fields[0][0]) || '');
  }

  function renderCredInputs(broker, selectedKey, disabled) {
    if (!backendCredFields || !brokerSchema) return;
    const fields = brokerSchema[broker] || [];
    const visible = selectedKey === '__ALL__' ? fields : fields.filter(([k]) => k === selectedKey);
    const cfg = configuredMap[broker] || {};
    backendCredFields.dataset.single = visible.length === 1 ? 'true' : 'false';
    backendCredFields.replaceChildren();
    visible.forEach(([key, label]) => {
      const group = document.createElement('div');
      group.className = 'backend-cred-item';
      const lbl = document.createElement('label');
      lbl.textContent = label;
      const pill = document.createElement('span');
      pill.className = `backend-cred-pill ${cfg[key] ? 'set' : 'missing'}`;
      pill.textContent = cfg[key] ? 'Saved' : 'Missing';
      lbl.appendChild(pill);
      const row = document.createElement('div');
      row.className = 'backend-modal-cred-row';
      const input = document.createElement('input');
      input.type = 'password';
      input.autocomplete = 'off';
      input.dataset.credKey = key;
      input.disabled = Boolean(disabled);
      input.placeholder = cfg[key] ? 'New value (keeps saved if blank)' : 'Enter value';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'backend-modal-btn-ghost';
      toggle.textContent = 'Show';
      toggle.onclick = () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggle.textContent = show ? 'Hide' : 'Show';
      };
      row.append(input, toggle);
      group.append(lbl, row);
      backendCredFields.appendChild(group);
    });
  }

  function collectCredInputs() {
    if (!backendCredFields) return {};
    const out = {};
    backendCredFields.querySelectorAll('input[data-cred-key]').forEach((input) => {
      const val = String(input.value || '').trim();
      if (val) out[input.dataset.credKey] = val;
    });
    return out;
  }

  function clearCredInputs() {
    backendCredFields?.querySelectorAll('input[data-cred-key]').forEach((input) => {
      input.value = '';
    });
  }

  function syncCredFields(broker, locked) {
    if (!backendCredField || !brokerSchema) return;
    const fields = brokerSchema[broker] || [];
    if (backendCredWrap) backendCredWrap.hidden = !fields.length;
    if (!fields.length) {
      backendCredField.replaceChildren();
      backendCredFields?.replaceChildren();
      return;
    }
    const prev = backendCredField.value;
    const cfg = configuredMap[broker] || {};
    backendCredField.replaceChildren();
    fields.forEach(([key, label]) => {
      backendCredField.appendChild(new Option(`${label}${cfg[key] ? ' (saved)' : ' (missing)'}`, key));
    });
    if (fields.length > 1) backendCredField.appendChild(new Option('All fields', '__ALL__'));
    const nextKey = Array.from(backendCredField.options).some((o) => o.value === prev)
      ? prev
      : preferredDailyKey(fields);
    backendCredField.value = nextKey;
    const cfgSig = fields.map(([key]) => `${key}:${cfg[key] ? 1 : 0}`).join(',');
    const changed = backendCredFields?.dataset.broker !== broker
      || backendCredFields?.dataset.selected !== nextKey;
    const needsRender = changed || backendCredFields?.dataset.cfgSig !== cfgSig;
    if (needsRender && (changed || !Object.keys(collectCredInputs()).length)) {
      renderCredInputs(broker, nextKey, locked);
      if (backendCredFields) {
        backendCredFields.dataset.broker = broker;
        backendCredFields.dataset.selected = nextKey;
        backendCredFields.dataset.cfgSig = cfgSig;
      }
    } else {
      backendCredFields?.querySelectorAll('input[data-cred-key]').forEach((input) => {
        input.disabled = Boolean(locked);
      });
    }
  }

  let brokerHealthMap = {};

  function healthIcon(status) {
    const st = String(status || '').toUpperCase();
    if (st === 'AVAILABLE') return '🟢';
    if (st === 'POLLING') return '🔵';
    if (st === 'AUTH_FAILED' || st === 'SESSION_EXPIRED') return '🟡';
    if (st === 'API_UNAVAILABLE') return '🔴';
    return '⚪';
  }

  function populateBrokers(state, locked) {
    if (state.brokers) brokerSchema = state.brokers;
    if (state.configured) configuredMap = state.configured;
    if (!brokerSchema || !backendBroker) return;
    const ids = Object.keys(brokerSchema);
    if (!brokersPopulated) {
      backendBroker.replaceChildren();
      ids.forEach((id) => backendBroker.appendChild(new Option(BROKER_LABELS[id] || id, id)));
    }
    if (document.activeElement !== backendBroker) {
      Array.from(backendBroker.options).forEach((option) => {
        const id = option.value;
        const label = BROKER_LABELS[id] || id;
        const health = brokerHealthMap[id];
        if (!health) {
          option.textContent = label;
          option.title = label;
          return;
        }
        const st = String(health.status || 'unknown').toUpperCase();
        option.textContent = `${healthIcon(st)} ${label}`;
        option.title = `${label} · ${st}${health.error ? ` — ${health.error}` : ''}`;
      });
    }
    if (!brokersPopulated || (!userPickedBroker && document.activeElement !== backendBroker)) {
      if (state.broker && ids.includes(state.broker)) backendBroker.value = state.broker;
    }
    if (!brokersPopulated && state.broker) activeBroker = state.broker;
    brokersPopulated = true;
    const targetBroker = userPickedBroker ? activeBroker : (backendBroker.value || activeBroker || state.broker || ids[0]);
    syncCredFields(targetBroker, locked);
  }

  async function refreshBrokerHealthMap() {
    try {
      const response = await fetch('/api/broker-health', { cache: 'no-store' });
      if (!response.ok) return;
      const body = await response.json();
      if (body && body.providers && typeof body.providers === 'object') {
        brokerHealthMap = body.providers;
      }
    } catch (_) {}
  }

  function classifyLogLine(line) {
    const s = String(line || '');
    if (/(?:\b0\s+errors?\b|\berror(?:_count|s)?\s*[:=]\s*(?:0|none|false)\b|\bfailed\s*[:=]\s*0\b)/i.test(s)) {
      return '';
    }
    if (/\b(traceback|exception|error|fatal|critical|failed)\b/i.test(s)) return 'error';
    if (/\b(warning|warn|retry|retrying|timeout)\b/i.test(s)) return 'warn';
    if (/\b(ready|started|connected|listening|healthy)\b/i.test(s)) return 'ok';
    return '';
  }

  async function refreshBackendLog() {
    if (!launcherAvailable || !backendLog) return;
    try {
      const response = await fetch('/api/log-tail', { cache: 'no-store' });
      if (!response.ok) return;
      const result = await response.json();
      const lines = Array.isArray(result.lines) ? result.lines : [];
      const text = lines.join('\n') || 'Waiting for backend startup…';
      let errCount = 0;
      let warnCount = 0;
      const levels = lines.map((line) => {
        const lvl = classifyLogLine(line);
        if (lvl === 'error') errCount += 1;
        else if (lvl === 'warn') warnCount += 1;
        return lvl;
      });
      const stick = backendLog.scrollHeight - backendLog.scrollTop - backendLog.clientHeight < 40;
      if (backendLog.dataset.logSig !== text) {
        backendLog.dataset.logSig = text;
        const frag = document.createDocumentFragment();
        (lines.length ? lines : [text]).forEach((line, idx) => {
          const span = document.createElement('span');
          span.className = lines.length && levels[idx] ? `log-line log-line--${levels[idx]}` : 'log-line';
          span.textContent = line || ' ';
          frag.appendChild(span);
        });
        backendLog.replaceChildren(frag);
        if (stick) backendLog.scrollTop = backendLog.scrollHeight;
      }
      backendLog.classList.toggle('has-error', errCount > 0);
      if (modalLogBadge) {
        modalLogBadge.className = `loader-log-badge${errCount > 0 ? ' error' : warnCount > 0 ? ' warn' : lines.length ? ' ok' : ''}`;
        modalLogBadge.textContent = errCount > 0
          ? `${errCount} error${errCount === 1 ? '' : 's'}${warnCount > 0 ? ` · ${warnCount} warn` : ''}`
          : warnCount > 0
            ? `${warnCount} warn`
            : lines.length ? `${lines.length} lines` : 'Idle';
      }
    } catch (_) {}
  }

  function scheduleLogPoll(ms) {
    if (logTimer && logIntervalMs === ms) return;
    if (logTimer) window.clearInterval(logTimer);
    logIntervalMs = ms;
    logTimer = window.setInterval(refreshBackendLog, ms);
  }

  async function sendControlRequest(path, payload) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Service request failed (${response.status}).`);
    return result;
  }

  async function refreshMobileStatus() {
    if (!launcherAvailable || !mobileStatus) return;
    try {
      const response = await fetch('/api/mobile/status', { cache: 'no-store' });
      if (!response.ok) return;
      const s = await response.json();
      const running = Boolean(s.running);
      mobileStatus.className = `loader-log-badge${running ? ' ok' : s.error ? ' error' : ''}`;
      mobileStatus.textContent = running ? `Running (${s.mode})` : 'Stopped';
      if (mobileStartBtn) mobileStartBtn.disabled = mobileBusy || running;
      if (mobileStopBtn) mobileStopBtn.disabled = mobileBusy || !running;
      if (mobileMode) {
        mobileMode.disabled = mobileBusy || running;
        if (running && s.mode) mobileMode.value = s.mode;
      }
      if (mobileMsg) mobileMsg.textContent = s.error || '';
    } catch (_) {}
  }

  async function runMobileAction(action) {
    if (mobileBusy) return;
    mobileBusy = true;
    try {
      await sendControlRequest(`/api/mobile/${action}`, { mode: mobileMode?.value || 'expo' });
    } catch (error) {
      if (mobileMsg) mobileMsg.textContent = error.message;
    } finally {
      mobileBusy = false;
      await refreshMobileStatus();
    }
  }

  async function refreshBackendStatus() {
    if (backendRefreshing || launcherAvailable === false) return;
    backendRefreshing = true;
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      if (response.status === 404) {
        // Running directly against `python -m main` without the launcher.
        launcherAvailable = false;
        menu.hidden = true;
        if (loaderBox) loaderBox.hidden = true;
        return;
      }
      if (!response.ok) throw new Error(`Backend status request failed (${response.status}).`);
      const state = await response.json();
      if (!state || typeof state.running !== 'boolean' || !state.brokers) {
        launcherAvailable = false;
        menu.hidden = true;
        if (loaderBox) loaderBox.hidden = true;
        return;
      }
      launcherAvailable = true;
      menu.hidden = false;
      if (loaderBox) loaderBox.hidden = false;

      backendRunning = Boolean(state.running);
      const isReady = Boolean(state.ready);
      const isDegraded = Boolean(isReady && state.degraded);
      const locked = backendRunning || backendBusy;
      if (backendRunning && isReady) {
        await refreshBrokerHealthMap();
      } else {
        brokerHealthMap = {};
      }
      if (!userPickedBroker) activeBroker = state.broker || activeBroker;
      populateBrokers(state, locked);

      [backendBroker, backendCredField, backendCredSave].forEach((el) => {
        if (el) el.disabled = locked;
      });
      if (modalStartBtn) modalStartBtn.disabled = locked;
      if (modalStopBtn) modalStopBtn.disabled = !backendRunning || backendBusy;
      if (loaderStartBtn) {
        loaderStartBtn.disabled = locked;
        loaderStartBtn.textContent = backendRunning
          ? (isReady ? (isDegraded ? 'Live (Slow)' : 'Backend Ready') : 'Starting…')
          : 'Start Backend';
      }

      const healthTitle = isDegraded ? (state.healthReason || 'Backend is live but degraded.') : '';
      const statusText = isDegraded ? 'Degraded' : isReady ? 'Ready' : backendRunning ? 'Starting' : 'Stopped';
      backendStatus.textContent = statusText;
      backendStatus.dataset.state = isDegraded ? 'degraded' : isReady ? 'ready' : backendRunning ? 'starting' : 'stopped';
      backendStatus.title = healthTitle;
      if (modalStatusPill) {
        modalStatusPill.className = `loader-log-badge${isDegraded ? ' warn' : isReady ? ' ok' : state.error ? ' error' : ''}`;
        modalStatusPill.textContent = isDegraded ? 'Live · Degraded' : isReady ? 'Backend Ready' : backendRunning ? 'Starting…' : 'Stopped';
        modalStatusPill.title = healthTitle;
      }
      if (loaderStatus) {
        loaderStatus.textContent = isDegraded
          ? `Backend live (degraded) — ${state.healthReason || 'connecting…'}`
          : isReady
            ? 'Backend ready — live stream active'
            : backendRunning
              ? 'Starting backend…'
              : 'Backend stopped';
      }
      if (loaderDeck) {
        loaderDeck.dataset.state = isReady ? (isDegraded ? 'starting' : 'ready') : backendRunning ? 'starting' : 'stopped';
      }
      if (engineStateText) {
        engineStateText.textContent = isDegraded ? 'Degraded' : isReady ? 'Ready' : backendRunning ? 'Starting…' : state.error ? 'Error' : 'Stopped';
      }

      backendAction.hidden = false;
      backendAction.querySelector('strong').textContent = backendRunning ? 'Stop' : 'Start';
      backendAction.setAttribute('aria-label', `${backendRunning ? 'Stop' : 'Start'} backend`);
      backendAction.title = `${backendRunning ? 'Stop' : 'Start'} backend`;
      backendAction.disabled = backendBusy;

      const modalOpen = Boolean(modal && modal.classList.contains('open'));
      if (modalOpen || (backendRunning && !isReady) || state.error) {
        refreshBackendLog();
        scheduleLogPoll(backendRunning && !isReady ? 750 : 2000);
      } else if (logTimer) {
        window.clearInterval(logTimer);
        logTimer = null;
        logIntervalMs = 0;
      }

      if (state.error) {
        backendMessage.textContent = state.error;
        if (modalMsg) modalMsg.textContent = state.error;
        if (loaderMsg) loaderMsg.textContent = state.error;
      } else if (!backendBusy) {
        backendMessage.textContent = '';
        if (modalMsg && !modalMsg.textContent.endsWith('✓')) modalMsg.textContent = '';
        if (loaderMsg && !loaderMsg.textContent.endsWith('✓')) loaderMsg.textContent = '';
      }

      // Same-origin connection: avoid tearing down an already open/connecting socket.
      if (isReady && !wasReady) {
        const wsState = (typeof app !== 'undefined' && app.dataService?.wsManager?.ws?.readyState);
        const alreadyActive = wsState === 0 || wsState === 1;
        if (!alreadyActive) {
          const connectFn = (typeof app !== 'undefined' && app.dataService && typeof app.dataService.connectWebSocket === 'function')
            ? () => app.dataService.connectWebSocket()
            : (typeof connectWebSocket === 'function' ? () => connectWebSocket() : null);
          if (connectFn) connectFn();
        }
      }
      wasReady = isReady;
    } catch (error) {
      if (launcherAvailable) {
        backendStatus.textContent = 'Offline';
        backendStatus.dataset.state = 'stopped';
        backendAction.disabled = true;
        backendAction.hidden = true;
        backendMessage.textContent = error.message;
        if (modalStatusPill) { modalStatusPill.className = 'loader-log-badge error'; modalStatusPill.textContent = 'Offline'; }
        if (modalMsg) modalMsg.textContent = error.message;
        if (loaderStatus) loaderStatus.textContent = 'Control server offline';
        if (loaderMsg) loaderMsg.textContent = error.message;
        if (loaderDeck) loaderDeck.dataset.state = 'stopped';
        if (engineStateText) engineStateText.textContent = 'Offline';
      }
    } finally {
      backendRefreshing = false;
    }
  }

  backendBroker?.addEventListener('change', () => {
    activeBroker = backendBroker.value;
    userPickedBroker = true;
    syncCredFields(activeBroker, backendRunning || backendBusy);
  });
  backendCredField?.addEventListener('change', () => {
    const broker = backendBroker?.value || activeBroker;
    renderCredInputs(broker, backendCredField.value, backendRunning || backendBusy);
    if (backendCredFields) {
      backendCredFields.dataset.broker = broker;
      backendCredFields.dataset.selected = backendCredField.value;
    }
  });
  backendCredSave?.addEventListener('click', async () => {
    const broker = backendBroker?.value || activeBroker;
    const creds = collectCredInputs();
    const keys = Object.keys(creds);
    if (!broker || !keys.length) {
      if (modalMsg) modalMsg.textContent = 'Enter at least one value to save.';
      return;
    }
    if (modalMsg) modalMsg.textContent = 'Saving credentials…';
    try {
      const state = await sendControlRequest('/api/credentials', { broker, credentials: creds });
      userPickedBroker = false;
      activeBroker = state.broker || broker;
      clearCredInputs();
      if (state.configured) configuredMap = state.configured;
      populateBrokers(state, backendRunning || backendBusy);
      if (modalMsg) modalMsg.textContent = `Updated ${keys.join(', ')} ✓`;
    } catch (error) {
      if (modalMsg) modalMsg.textContent = error.message;
    }
  });

  async function triggerStart(showModal) {
    if (backendBusy) return;
    backendBusy = true;
    backendAction.disabled = true;
    if (modalStartBtn) modalStartBtn.disabled = true;
    if (loaderStartBtn) loaderStartBtn.disabled = true;
    const broker = backendBroker?.value || activeBroker || undefined;
    const credentials = collectCredInputs();
    if (modalMsg) modalMsg.textContent = 'Starting backend…';
    if (loaderMsg) loaderMsg.textContent = 'Starting backend…';
    if (showModal) openBackendModal();
    try {
      await sendControlRequest('/api/start', { symbol: 'NIFTY', broker, credentials });
      if (broker) {
        try { localStorage.setItem('dashboard.dataSource', String(broker).toUpperCase()); } catch (_) {}
        if (typeof app !== 'undefined' && app.dataService && app.dataService.wsManager && typeof Config !== 'undefined') {
          try {
            const wsUrl = new URL(app.dataService.wsManager.url || Config.ws.url);
            wsUrl.searchParams.set('dataSource', String(broker).toUpperCase());
            app.dataService.wsManager.url = wsUrl.toString();
          } catch (_) {}
        }
      }
      userPickedBroker = false;
      clearCredInputs();
      await refreshBackendStatus();
      await refreshBackendLog();
    } catch (error) {
      if (modalMsg) modalMsg.textContent = error.message;
      if (loaderMsg) loaderMsg.textContent = error.message;
    } finally {
      backendBusy = false;
      backendAction.disabled = false;
      if (modalStartBtn) modalStartBtn.disabled = false;
      if (loaderStartBtn) loaderStartBtn.disabled = false;
      await refreshBackendStatus();
    }
  }

  async function triggerStop(msgEl) {
    if (backendBusy) return;
    if (!window.confirm('Stop the mTerminals backend? The dashboard will stay open.')) return;
    backendBusy = true;
    backendAction.disabled = true;
    if (modalStopBtn) modalStopBtn.disabled = true;
    if (msgEl) msgEl.textContent = 'Stopping backend…';
    try {
      await sendControlRequest('/api/stop', {});
      wasReady = false;
      await refreshBackendStatus();
    } catch (error) {
      if (msgEl) msgEl.textContent = error.message;
    } finally {
      backendBusy = false;
      backendAction.disabled = false;
      if (modalStopBtn) modalStopBtn.disabled = false;
      await refreshBackendStatus();
    }
  }

  backendAction.addEventListener('click', () => {
    if (!backendRunning) triggerStart(true);
    else triggerStop(backendMessage);
  });
  modalStartBtn?.addEventListener('click', () => triggerStart(false));
  modalStopBtn?.addEventListener('click', () => triggerStop(modalMsg));
  loaderStartBtn?.addEventListener('click', () => triggerStart(true));
  mobileStartBtn?.addEventListener('click', () => runMobileAction('start'));
  mobileStopBtn?.addEventListener('click', () => runMobileAction('stop'));

  loaderBrowseBtn?.addEventListener('click', () => {
    const loader = document.getElementById('loader');
    const dashboard = document.getElementById('dashboard');
    if (loader) loader.style.display = 'none';
    if (dashboard) {
      dashboard.style.display = 'block';
      if (!dashboard.children.length && typeof app !== 'undefined' && app.chain && typeof app.chain.renderDashboard === 'function') {
        let savedSym = 'NIFTY';
        try {
          const s = String(localStorage.getItem('dashboard.equitySymbol') || '').trim().toUpperCase();
          if (s) savedSym = s;
        } catch (_) {}
        try {
          app.chain.renderDashboard({
            symbol: savedSym,
            expiry: '',
            spot: null,
            atm: null,
            prevClose: null,
            chain: [],
            greeks: [],
            signals: [],
            strategies: [],
            futures: null,
            feedStatus: 'DISCONNECTED',
          });
        } catch (err) {
          console.error('[offline-shell]', err);
        }
      }
      if (!dashboard.children.length) {
        dashboard.innerHTML = '<section class="load-zone engine-deck" data-state="stopped" style="margin-top:16px;"><div class="engine-deck-head"><div class="engine-deck-titles"><h1 class="load-title">Dashboard offline</h1><p class="load-sub">No live feed connected yet. Use <strong>Broker / Logs</strong> in the left rail to configure credentials and start the backend.</p></div></div></section>';
      }
      if (typeof window.updateStickyOffsets === 'function') {
        requestAnimationFrame(() => window.updateStickyOffsets());
      }
    }
    if (menu && !document.body.classList.contains('rail-collapsed')) {
      menu.open = true;
    }
  });

  refreshBackendStatus().then(() => {
    if (launcherAvailable) window.setInterval(refreshBackendStatus, 2000);
  });
})();
