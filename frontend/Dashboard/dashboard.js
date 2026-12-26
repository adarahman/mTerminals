// ============================================================
// dashboard.js
// Phase 1 bootstrap cleanup (see master optimization prompt, Task
// "Dashboard bootstrap cleanup"), extended by Phase 4 (Task "Introduce
// Panel Manager").
//
// This file is now an APPLICATION BOOTSTRAP ONLY: it creates the app's
// module instances, registers them with a PanelManager (panel-manager.js
// / dashboard-panels.js), exposes the legacy global compatibility shims
// that old inline onclick="..." markup and cross-module code call by
// their pre-refactor bare names, and registers the app's global (window/
// document) event listeners. It holds no DOM utilities, no UI-subsystem
// logic, no state/websocket logic, and no chain/expiry/index domain logic
// of its own anymore — all of that has been extracted into dedicated
// files, same treatment ws-manager.js/market-store.js/formatters.js
// already got:
//
//   dom-utils.js       — $i, err, setHtmlIfChanged, sizeCanvasIfChanged
//   ui-controls.js     — UiControls (sticky offsets, timer tabs, range/vel
//                        flyout, section-jump nav)
//   data-service.js    — DataService (WS/file/paste loading, auto-refresh,
//                        MarketStore/WSManager wiring, render scheduling)
//   chain-helpers.js   — shared option-chain calculations/formatting
//   market-context.js  — index ticker, symbol/source and expiry state
//                        (activeAtm, applyExpirySelection, getFilteredChain,
//                        ceBias/peBias/combinedSignal/biasCls/pcrCls,
//                        parseExpiryDate/sortExpiryDates, findGammaFlipStrike,
//                        velMiniCell, oiFlowLabel, renderIndexTicker,
//                        switchActiveIndex/onSymbolPicked/fetchSymbolList,
//                        moveExpirySelectIntoTopBar, mojibake repair, etc.)
//   formatters.js      — fmt/fmtN/fmtK/fmtI/sClr/ceOiChgClr/sign/dirClass/cell
//   panel-manager.js   — Panel base class + PanelManager registry
//                        (register/refresh/resize/destroy)
//   dashboard-panels.js — the six Panel subclasses (PriceChart,
//                        OptionChain, OiDashboard, PaperTrading,
//                        DecisionBox, MarketBreadth) registered below
//
// All of the above must load before this file — see DashboardPro.html
// script order.
// ============================================================

class App {
  constructor() {
    this.ui = new UiControls();
    this.data = new DataService();
    this.chain = new ChainView();
    this.oiFlow = new OiFlowView();
    this.exec = new ExecView();
    this.strategy = new StrategyView();
    this.simulator = new SimulatorView();
    this.strikeDetail = new StrikeDetailReportView();
    this.modal = new ModalManager();
    this.chainDense = new ChainDenseView();      // canonical mapped rows for dashboard drill-downs

    // ── Panel Manager (Phase 4) ──
    // Registers the six panels named in the task against the view
    // instances constructed above. Each Panel subclass is a thin wrapper
    // (see dashboard-panels.js) — none of the classes above changed to
    // accommodate this; PanelManager just gives the app one registry to
    // refresh/resize/destroy through instead of the caller needing to
    // know which of app.chain/app.chainDense/app.oiFlow/app.modal/... to
    // reach for.
    this.panelManager = new PanelManager();
    this.panelManager.register(new OptionChainPanel());
    this.panelManager.register(new PaperTradingPanel());
    this.panelManager.register(new DecisionBoxPanel());
    this.panelManager.register(new MarketBreadthPanel());
  }
}

const app = new App();
const panelManager = app.panelManager;
window.panelManager = panelManager;

// ── Legacy global compatibility shims ──
// The dashboard's inline HTML (onclick="...") and the functions below still
// call these by their original bare names. The shims transparently forward
// reads/writes/calls to the new class instances so none of that legacy
// markup or cross-function code had to change.
window.updateStickyOffsets = (...args) => app.ui.updateStickyOffsets(...args);
window.switchTimer = (...args) => app.ui.switchTimer(...args);
window.toggleControlSidebar = (...args) => app.ui.toggleControlSidebar(...args);
window.toggleNavigationRail = (...args) => app.ui.toggleNavigationRail(...args);

/**
 * Primary desktop product navigation.
 *
 * This is intentionally only a presentation/router layer. Existing
 * dashboard sections, modals and trading panels remain authoritative.
 */
window.desktopPrimaryNav = function(name, button) {
  app.ui.cancelPendingModalRestore();
  switch (name) {
    case 'home':
      app.ui.switchDashboardDestination('home', button);
      if (typeof ptClosePanel === 'function') {
        if (document.getElementById('pt-order-panel')?.classList.contains('open')) {
          ptClosePanel('pt-order-panel', 'pt-order-toggle-btn');
        }
        if (document.getElementById('pt-portfolio-panel')?.classList.contains('open')) {
          ptClosePanel('pt-portfolio-panel', 'pt-toggle-btn');
        }
      }
      if (app.modal && typeof app.modal._activeCloseFn === 'function') {
        app.modal._modalStack.length = 0;
        app.modal._activeCloseFn();
      }
      document.querySelectorAll('#sec-nav-bar .sec-btn[onclick*="secJump"]').forEach((b) => b.classList.remove('active'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      break;

    case 'market':
      app.ui.switchDashboardDestination('market', button);
      break;

    case 'chain':
      app.ui.switchDashboardDestination('chain', button);

      if (window.dashboardInstrumentMode === 'commodity') {
        if (typeof openOptionChainModal === 'function') {
          openOptionChainModal();
          break;
        }
      }

      if (typeof openOptionChainModal === 'function') {
        openOptionChainModal();
      }
      break;

    case 'analytics':
      app.ui.switchDashboardDestination('analytics', button);

      requestAnimationFrame(() => {
        const overview = document.querySelector('.analytics-overview');
        if (overview) {
          const offset =
            parseFloat(
              getComputedStyle(document.documentElement)
                .getPropertyValue('--panel-top')
            ) || 60;

          const y =
            overview.getBoundingClientRect().top +
            window.scrollY -
            offset -
            8;

          window.scrollTo({
            top: Math.max(0, y),
            behavior: 'smooth'
          });
        }
      });
      break;

    case 'trade':
      app.ui.switchDashboardDestination('trade', button);

      if (typeof togglePortfolioPanel === 'function') {
        const portfolioPanel = document.getElementById('pt-portfolio-panel');
        if (portfolioPanel && !portfolioPanel.classList.contains('open')) {
          togglePortfolioPanel();
        }
      }
      break;
  }
};

function organizeDesktopDestinationOwnership() {
  /*
   * TRADE
   *   Portfolio
   *   Order
   *
   * ANALYTICS / STRATEGY & RISK
   *   Backtest
   */

  /* ----------------------------------------------------------
   * TRADE → ORDER
   *
   * #pt-panel-title belongs to ORDER ENTRY itself, so it must
   * NOT be used as the Trade/Portfolio mounting target.
   * ---------------------------------------------------------- */
  const orderButton = document.getElementById('pt-order-toggle-btn');
  const portfolioPanel = document.getElementById('pt-portfolio-panel');
  const portfolioHeader =
    portfolioPanel?.querySelector('.pt-portfolio-header');

  if (orderButton && portfolioPanel && portfolioHeader) {
    let tradeActions =
      portfolioPanel.querySelector('#trade-context-actions');

    if (!tradeActions) {
      tradeActions = document.createElement('div');
      tradeActions.id = 'trade-context-actions';
      tradeActions.className = 'trade-context-actions';
      tradeActions.setAttribute('aria-label', 'Trade actions');
    }

    if (tradeActions.parentElement !== portfolioHeader) {
      portfolioHeader.insertBefore(
        tradeActions,
        portfolioHeader.children[1] ?? null
      );
    }

    if (orderButton.parentElement !== tradeActions) {
      tradeActions.appendChild(orderButton);
    }
  }

  /* Backtest stays available from the Jumprail Tools list. */
}

let desktopOwnershipFrame = 0;

function scheduleDesktopDestinationOwnership() {
  if (desktopOwnershipFrame) return;

  desktopOwnershipFrame = requestAnimationFrame(() => {
    desktopOwnershipFrame = 0;
    organizeDesktopDestinationOwnership();
  });
}

document.addEventListener(
  'DOMContentLoaded',
  scheduleDesktopDestinationOwnership
);

new MutationObserver(scheduleDesktopDestinationOwnership).observe(
  document.documentElement,
  { childList: true, subtree: true }
);

window.switchDashboardDestination = (...args) => app.ui.switchDashboardDestination(...args);
window.switchDashboardWorkspace = (...args) => app.ui.switchDashboardWorkspace(...args);
window.secJump = (...args) => app.ui.secJump(...args);
window.connectWebSocket = (...args) => app.data.connectWebSocket(...args);
window.beginSymbolSwitch = (...args) => app.data.beginSymbolSwitch(...args);
window.endSymbolSwitch = (...args) => app.data.endSymbolSwitch(...args);
window.setBrokerFeed = (...args) => app.data.setBrokerFeed(...args);
window.toggleBrokerFeed = () => {
  const button = document.getElementById('broker-feed-toggle');
  const running = !button || button.dataset.running !== 'false';
  if (running && !confirm('Stop all market ticks, polling, analytics, and dashboard broadcasts for every open dashboard? The server will remain available for restart.')) return;
  app.data.setBrokerFeed(!running);
};
window.updateDashboard = (...args) => app.data.updateDashboard(...args);
window.scheduleRender = (...args) => app.data.scheduleRender(...args);
window.triggerFile = (...args) => app.data.triggerFile(...args);
window.handleFile = (...args) => app.data.handleFile(...args);
window.triggerPaste = (...args) => app.data.triggerPaste(...args);
window.loadFromPaste = (...args) => app.data.loadFromPaste(...args);
window._readAndRender = (...args) => app.data._readAndRender(...args);
window.refreshDashboardFromExport = (...args) => app.data.refreshDashboardFromExport(...args);
window.startAutoRefresh = (...args) => app.data.startAutoRefresh(...args);
window.parseAndRender = (...args) => app.data.parseAndRender(...args);
window.renderPayload = (...args) => app.data.renderPayload(...args);
window.doStickyRefresh = (...args) => app.data.doStickyRefresh(...args);
// renderDashboard / _rerenderChainPanels / patchTopBarAndDecision now
// route through the OptionChain panel (dashboard-panels.js) instead of
// calling app.chain directly — same three granularities (full rebuild /
// expiry-switch incremental / per-tick top-bar+decision patch), same
// arguments, same effect; every existing bare-name call site (chain-
// view.js's switchChainRange/switchVelTab, data-service.js's render
// scheduling, etc.) keeps working unchanged.
window.renderDashboard = (...args) => panelManager.get('optionChain').refresh(...args);
window.updateStickyNav = (...args) => app.chain.updateStickyNav(...args);
window.switchChainRange = (...args) => app.chain.switchChainRange(...args);
window.switchSummaryRange = (...args) => app.chain.switchSummaryRange(...args);
window.switchVelTab = (...args) => app.chain.switchVelTab(...args);
window.renderVelocity = (...args) => app.chain.renderVelocity(...args);
window.switchGrkTab = (...args) => app.chain.switchGrkTab(...args);
window.renderGreeksGex = (...args) => app.chain.renderGreeksGex(...args);
window.onExpiryChange = (...args) => app.chain.onExpiryChange(...args);
window._rerenderChainPanels = (...args) => panelManager.get('optionChain').refreshIncremental(...args);
window.patchTopBarAndDecision = (...args) => panelManager.get('optionChain').patch(...args);
window.buildOiTopMoversStrip = (...args) => app.oiFlow.buildOiTopMoversStrip(...args);
window.buildOiFlowRows = (...args) => app.oiFlow.buildOiFlowRows(...args);
window.buildOiFlowSummaryHtml = (...args) => app.oiFlow.buildOiFlowSummaryHtml(...args);
window.switchOiFlowTab = (...args) => app.oiFlow.switchOiFlowTab(...args);
window.switchNativeOiFlowChart = (...args) => app.oiFlow.switchNativeChart(...args);
window.setNativeOiVelocity = (...args) => app.oiFlow.setNativeVelocity(...args);
window.switchNativeOiFlowView = (...args) => app.oiFlow.switchNativeView(...args);
window.onStrategyPicked = (...args) => app.strategy.selectStrategy(...args);
window.buildFiiDiiCard = (...args) => app.exec.buildFiiDiiCard(...args);
window.buildFiiDiiSummaryCard = (...args) => app.exec.buildFiiDiiSummaryCard(...args);
window.progress = (...args) => app.exec.progress(...args);
window.signal = (...args) => app.exec.signal(...args);
window.renderStratPayoff = (...args) => app.strategy.renderStratPayoff(...args);
window._afterRenderStratPayoff = (...args) => app.strategy._afterRenderStratPayoff(...args);
window._populateStrikeDropdown = (...args) => app.strategy._populateStrikeDropdown(...args);
window.simInit = (...args) => app.simulator.simInit(...args);
window.simUpdate = (...args) => app.simulator.simUpdate(...args);
window.simRenderGEXChart = (...args) => app.simulator.simRenderGEXChart(...args);
window.simRenderVolGrid = (...args) => app.simulator.simRenderVolGrid(...args);
window.resetScenario = (...args) => app.simulator.resetScenario(...args);
window.renderStrikeDetailReport = (...args) => app.strikeDetail.render(...args);
window.openOptionChainModal = (...args) => app.modal.openOptionChainModal(...args);
window.closeOptionChainModal = (...args) => app.modal.closeOptionChainModal(...args);
window.openOIDashboardModal = (...args) => app.modal.openOIDashboardModal(...args);
window.closeOIDashboardModal = (...args) => app.modal.closeOIDashboardModal(...args);
window.openPriceChartModal = (...args) => app.modal.openPriceChartModal(...args);
window.openEquityTickerChart = (...args) => app.modal.openEquityTickerChart(...args);
window.openOptionChartModal = (...args) => app.modal.openOptionChartModal(...args);
window.openBenchmarkChartModal = (...args) => app.modal.openBenchmarkChartModal(...args);
window.closePriceChartModal = (...args) => app.modal.closePriceChartModal(...args);
window.openCommodityPricesModal = (symbol) => {
  const hub = document.getElementById('modals-hub-modal');
  if (hub && hub.classList.contains('open') && typeof app !== 'undefined' && app.modal?.closeModalsHubModal) {
    app.modal.closeModalsHubModal();
  }
  if (symbol) {
    const normalized = String(symbol).toUpperCase();
    if (typeof persistCommoditySymbol === 'function') persistCommoditySymbol(normalized);
    else window.commodityActiveSymbol = normalized;
  }
  window.setDashboardInstrumentMode('commodity');
};
window.closeCommodityPricesModal = () => window.setDashboardInstrumentMode('equity');
window.openGreeksModal = (...args) => app.modal.openGreeksModal(...args);
window.closeGreeksModal = (...args) => app.modal.closeGreeksModal(...args);
window._greeksEscHandler = (...args) => app.modal._greeksEscHandler(...args);
window.openFiiDiiModal = (...args) => app.modal.openFiiDiiModal(...args);
window.closeFiiDiiModal = (...args) => app.modal.closeFiiDiiModal(...args);
window._fiidiiEscHandler = (...args) => app.modal._fiidiiEscHandler(...args);
window.openIvSurfaceModal = (...args) => app.modal.openIvSurfaceModal(...args);
window.closeIvSurfaceModal = (...args) => app.modal.closeIvSurfaceModal(...args);
window._ivSurfaceEscHandler = (...args) => app.modal._ivSurfaceEscHandler(...args);
window.openStratPayoffModal = (...args) => app.modal.openStratPayoffModal(...args);
window.closeStratPayoffModal = (...args) => app.modal.closeStratPayoffModal(...args);
window._stratPayoffEscHandler = (...args) => app.modal._stratPayoffEscHandler(...args);
window.openSimulatorFocusModal = (...args) => app.modal.openSimulatorFocusModal(...args);
window.closeSimulatorFocusModal = (...args) => app.modal.closeSimulatorFocusModal(...args);
window.openVolOiVelocityModal = (...args) => app.modal.openVolOiVelocityModal(...args);
window.closeVolOiVelocityModal = (...args) => app.modal.closeVolOiVelocityModal(...args);
window._volOiVelocityEscHandler = (...args) => app.modal._volOiVelocityEscHandler(...args);
window.openStrikeDetailReportModal = (...args) => app.modal.openStrikeDetailReportModal(...args);
window.openFuturesDetailReportModal = (...args) => app.modal.openFuturesDetailReportModal(...args);
window.openMarketInvestigation = (...args) => app.modal.openMarketInvestigation(...args);
window.closeStrikeDetailReportModal = (...args) => app.modal.closeStrikeDetailReportModal(...args);
window._strikeDetailReportEscHandler = (...args) => app.modal._strikeDetailReportEscHandler(...args);
window.openInstitutionalStrikeReportModal = (...args) => app.modal.openInstitutionalStrikeReportModal(...args);
window.closeInstitutionalStrikeReportModal = (...args) => app.modal.closeInstitutionalStrikeReportModal(...args);
window.openGreeksChartModal = (...args) => app.modal.openGreeksChartModal(...args);
window.closeGreeksChartModal = (...args) => app.modal.closeGreeksChartModal(...args);
window._greeksChartEscHandler = (...args) => app.modal._greeksChartEscHandler(...args);
window.openSignalHistoryModal = (...args) => app.modal.openSignalHistoryModal(...args);
window.closeSignalHistoryModal = (...args) => app.modal.closeSignalHistoryModal(...args);
window.openModalsHubModal = (...args) => app.modal.openModalsHubModal(...args);
window.closeModalsHubModal = (...args) => app.modal.closeModalsHubModal(...args);
window._modalsHubEscHandler = (...args) => app.modal._modalsHubEscHandler(...args);
window.openFromModalsHub = (...args) => app.modal.openFromModalsHub(...args);

// ── Canonical option-chain row mapping and expiry population. The
// dense in-dashboard table, its right analytics panel, and their
// currentRange/velocityWindowMin/selectedDepthStrike state have all been
// removed — see ChainView.buildChainSummaryHtml() for
// the compact snapshot card that replaced them.
window.mapPayloadToRows = (...args) => app.chainDense.mapPayloadToRows(...args);
window.buildVelocityLookup = (...args) => app.chainDense.buildVelocityLookup(...args);
window.renderExpiryOptions = (...args) => app.chainDense.renderExpiryOptions(...args);
window.refreshView = (...args) => panelManager.get('optionChain').refreshDense(...args);

// _fsaHandle / _legacyFile / _autoRefreshTimer / _countdownTimer /
// _renderScheduled / _lastRenderedSymbol: removed (Phase 6 — remaining-
// globals cleanup). All were only ever read/written from inside
// DataService's own methods, which now use this.fsaHandle / this.legacyFile
// / this.autoRefreshTimer / this.countdownTimer / this.renderScheduled /
// this.lastRenderedSymbol directly — no other file ever touched these, so
// the shims had no external consumer left.
Object.defineProperty(window, '_data', {
  configurable: true,
  get() { return app.data.getProjectedData ? app.data.getProjectedData() : app.data.data; },
  set(v) {
    if (app.data.setProjectedData) {
      app.data.setProjectedData(v);
    } else {
      app.data.data = v;
    }
  },
});
// _timerMins: removed (Phase 6 — remaining-globals cleanup). DataService
// (data-service.js) now reads/writes this.timerMins on itself directly,
// and UiControls.switchTimer (ui-controls.js) writes app.data.timerMins
// explicitly — no code reads window._timerMins anymore.
Object.defineProperty(window, '_ws', {
  configurable: true,
  get() { return app.data.wsManager.ws; },
  set(v) { app.data.wsManager.ws = v; },
});
// _wsState: removed (Phase 6 — remaining-globals cleanup). Every former
// reader/writer now goes straight through app.data.store.state (the
// MarketStore this shim used to proxy to) or, inside DataService's own
// rAF-scheduled render, a genuine local const — no code reads
// window._wsState anymore, so the shim itself was pure global pollution
// with no consumer left. Same MarketStore instance (app.data.store),
// same data, just no window property in between.
Object.defineProperty(window, '_wsUrl', {
  configurable: true,
  get() { return app.data.wsManager.url; },
  set(v) { app.data.wsManager.url = v; },
});
Object.defineProperty(window, '_velWin', {
  configurable: true,
  get() { return app.chain.velWin; },
  set(v) { app.chain.velWin = v; },
});
Object.defineProperty(window, '_grkView', {
  configurable: true,
  get() { return app.chain.grkView; },
  set(v) { app.chain.grkView = v; },
});
Object.defineProperty(window, '_chainRange', {
  configurable: true,
  get() { return app.chain.chainRange; },
  set(v) { app.chain.chainRange = v; },
});
Object.defineProperty(window, '_summaryRange', {
  configurable: true,
  get() { return app.chain.summaryRange; },
  set(v) { app.chain.summaryRange = v; },
});
Object.defineProperty(window, '_selStrike', {
  configurable: true,
  get() { return app.chain.selStrike; },
  set(v) { app.chain.selStrike = v; },
});
Object.defineProperty(window, '_expiryViewCache', {
  configurable: true,
  get() { return app.chain.expiryViewCache; },
  set(v) { app.chain.expiryViewCache = v; },
});
Object.defineProperty(window, '_oiFlowMode', {
  configurable: true,
  get() { return app.oiFlow.oiFlowMode; },
  set(v) { app.oiFlow.oiFlowMode = v; },
});
Object.defineProperty(window, '_selStratIdx', {
  configurable: true,
  get() { return app.strategy.selStratIdx; },
  set(v) { app.strategy.selStratIdx = v; },
});
Object.defineProperty(window, '_simSpotOverride', {
  configurable: true,
  get() { return app.simulator.simSpotOverride; },
  set(v) { app.simulator.simSpotOverride = v; },
});
Object.defineProperty(window, '_simIvOverride', {
  configurable: true,
  get() { return app.simulator.simIvOverride; },
  set(v) { app.simulator.simIvOverride = v; },
});
Object.defineProperty(window, '_simVelOverride', {
  configurable: true,
  get() { return app.simulator.simVelOverride; },
  set(v) { app.simulator.simVelOverride = v; },
});
Object.defineProperty(window, '_simDealerOverride', {
  configurable: true,
  get() { return app.simulator.simDealerOverride; },
  set(v) { app.simulator.simDealerOverride = v; },
});
Object.defineProperty(window, '_simState', {
  configurable: true,
  get() { return app.simulator.simState; },
  set(v) { app.simulator.simState = v; },
});

// ── GLOBAL EVENT REGISTRATION ──

window.addEventListener('load', updateStickyOffsets);
window.addEventListener('resize', updateStickyOffsets);
// Panel-level resize hooks. Kept as a separate listener
// rather than folded into updateStickyOffsets above so a panel's resize
// concern stays owned by its panel, not by UiControls.
window.addEventListener('resize', () => panelManager.resizeAll());

// ── INIT ──
window.addEventListener('load', function(){
  const msg = document.getElementById('err-msg');
  if(msg) msg.textContent = '📂 Click "Open file" to load nifty_dashboard.json — auto-refresh every 5 min starts automatically.';
});

// Click on the dark backdrop (outside the panel) also closes it.
document.addEventListener('DOMContentLoaded', function(){
  // The vertical desktop rail can afford to keep Context expanded. Below
  // the compact breakpoint the rail becomes a horizontal block above the
  // dashboard; leaving five context buttons open there consumed roughly a
  // third of a 768px-high viewport before any analysis was visible. Start
  // both disclosure groups collapsed on compact screens while preserving
  // their one-click access and the user's state after that first paint.
  if(window.matchMedia('(max-width: 900px)').matches){
    document.getElementById('rail-tools-menu')?.removeAttribute('open');
  }
  var oiModal = document.getElementById('oi-flow-modal');
  if(oiModal) oiModal.addEventListener('click', function(e){
    if(e.target === oiModal) closeOIDashboardModal();
  });
  var priceModal=document.getElementById('price-chart-modal');
  if(priceModal) priceModal.addEventListener('click',function(e){
    if(e.target===priceModal) closePriceChartModal();
  });
  var greeksModal = document.getElementById('greeks-dashboard-modal');
  if(greeksModal){
    greeksModal.addEventListener('click', function(e){
      if(e.target === greeksModal) closeGreeksModal();
    });
  }
});

// Escape closes the topmost non-modal popup/panel. Full-screen modals own
// Escape inside ModalManager and mark that event handled, preventing one
// keypress from also closing a panel underneath the modal.
function _closeLevelPopovers({ keepPinned = false } = {}) {
  document.querySelectorAll('.max-pain-hover.popover-open').forEach((node) => {
    if (keepPinned && node.dataset.popoverPinned === 'true') return;
    node.classList.remove('popover-open');
    node.setAttribute('aria-expanded', 'false');
    delete node.dataset.popoverPinned;
    delete node.dataset.canvasHover;
  });
}

function _openLevelPopover(levelWrap, { pinned = false, canvasHover = false } = {}) {
  if (!levelWrap) return;
  _closeLevelPopovers({ keepPinned: !pinned });
  if (!pinned && document.querySelector('.max-pain-hover[data-popover-pinned="true"]')) return;
  levelWrap.classList.add('popover-open');
  levelWrap.setAttribute('aria-expanded', 'true');
  if (pinned) levelWrap.dataset.popoverPinned = 'true';
  if (canvasHover) levelWrap.dataset.canvasHover = 'true';
}

function _toggleLevelPopover(levelWrap) {
  const isPinnedOpen = levelWrap.classList.contains('popover-open')
    && levelWrap.dataset.popoverPinned === 'true';
  _closeLevelPopovers();
  if (!isPinnedOpen) {
    _openLevelPopover(levelWrap, { pinned: true });
  }
}

document.addEventListener('mouseover', function(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const levelWrap = target.closest('.max-pain-hover');
  if (!levelWrap) return;
  const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  if (related && levelWrap.contains(related)) return;
  _openLevelPopover(levelWrap, { pinned: false });
});

document.addEventListener('mouseout', function(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const levelWrap = target.closest('.max-pain-hover');
  if (levelWrap) {
    const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (related && levelWrap.contains(related)) return;
    if (levelWrap.dataset.popoverPinned !== 'true' && levelWrap.dataset.canvasHover !== 'true') {
      levelWrap.classList.remove('popover-open');
      levelWrap.setAttribute('aria-expanded', 'false');
    }
    return;
  }
  const miniCanvas = target.closest('#verdict-mini-chart-canvas');
  if (miniCanvas) {
    const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (related && miniCanvas.closest('#verdict-mini-chart')?.contains(related)
        && related.closest('.max-pain-popover, .max-pain-hover')) {
      return;
    }
    document.querySelectorAll('.max-pain-hover[data-canvas-hover="true"]').forEach((node) => {
      if (node.dataset.popoverPinned === 'true') return;
      node.classList.remove('popover-open');
      node.setAttribute('aria-expanded', 'false');
      delete node.dataset.canvasHover;
    });
    return;
  }
  const mainCanvas = target.closest('#price-chart-canvas');
  if (mainCanvas) {
    const pop = document.getElementById('pc-oi-level-popover');
    if (pop) pop.hidden = true;
  }
});

const _LEVEL_POPOVER_ID_BY_KEY = {
  maxPain: 'max-pain-breakdown',
  ceWall: 'ce-wall-breakdown',
  peWall: 'pe-wall-breakdown',
};

function _syncMainChartOiLevelPopover(mainCanvas, clientX, clientY) {
  const wrap = mainCanvas?.closest('.pc-chart-wrap');
  const renderer = typeof window !== 'undefined' && window.priceChart && window.priceChart.chartRenderer;
  if (!wrap || !renderer || typeof renderer.findOiLevelAtPoint !== 'function') return;
  const rect = mainCanvas.getBoundingClientRect();
  const match = renderer.findOiLevelAtPoint(clientX - rect.left, clientY - rect.top, 8);
  let pop = document.getElementById('pc-oi-level-popover');
  const sourceId = match ? _LEVEL_POPOVER_ID_BY_KEY[match.key] : null;
  const sourceEl = sourceId ? document.getElementById(sourceId) : null;
  if (!match || !sourceEl) {
    if (pop) pop.hidden = true;
    return;
  }
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'pc-oi-level-popover';
    pop.className = 'max-pain-popover pc-oi-level-popover';
    pop.setAttribute('role', 'tooltip');
    wrap.appendChild(pop);
  }
  pop.className = `max-pain-popover pc-oi-level-popover${match.key === 'ceWall' ? ' wall-popover--ce' : match.key === 'peWall' ? ' wall-popover--pe' : ''}`;
  pop.innerHTML = sourceEl.innerHTML;
  pop.querySelector('.wall-popover-close')?.remove();
  const maxTop = Math.max(8, mainCanvas.clientHeight - 130);
  const posY = Math.max(8, Math.min(maxTop, match.ly - 12));
  pop.style.left = `${Math.round(Math.max(10, (match.bx || 8) + (match.bw || 64) + 10))}px`;
  pop.style.top = `${Math.round(posY)}px`;
  pop.hidden = false;
}

document.addEventListener('mousemove', function(e) {
  const target = e.target instanceof Element ? e.target : null;
  const mainCanvas = target ? target.closest('#price-chart-canvas') : null;
  if (mainCanvas) {
    _syncMainChartOiLevelPopover(mainCanvas, e.clientX, e.clientY);
    return;
  }
  const miniCanvas = target ? target.closest('#verdict-mini-chart-canvas') : null;
  if (!miniCanvas) return;
  const renderer = typeof app !== 'undefined' && app.chain && app.chain._miniChartRenderer;
  if (!renderer) return;
  const rect = miniCanvas.getBoundingClientRect();
  const mouseX = e.clientX - rect.left;
  const mouseY = e.clientY - rect.top;
  const nearest = typeof renderer.findOiLevelAtPoint === 'function'
    ? renderer.findOiLevelAtPoint(mouseX, mouseY, 9)
    : null;
  const chartBox = miniCanvas.closest('#verdict-mini-chart');
  if (!chartBox) return;
  if (nearest && _LEVEL_POPOVER_ID_BY_KEY[nearest.key]) {
    const levelWrap = chartBox.querySelector(`.max-pain-hover[data-level-key="${nearest.key}"]`);
    if (levelWrap) {
      miniCanvas.style.cursor = 'pointer';
      _openLevelPopover(levelWrap, { pinned: false, canvasHover: true });
      return;
    }
  }
  miniCanvas.style.cursor = '';
  chartBox.querySelectorAll('.max-pain-hover[data-canvas-hover="true"]').forEach((node) => {
    if (node.dataset.popoverPinned === 'true') return;
    node.classList.remove('popover-open');
    node.setAttribute('aria-expanded', 'false');
    delete node.dataset.canvasHover;
  });
});

document.addEventListener('click', function(e){
  const openEvidence = document.querySelector('.verdict-reason-hover.evidence-open');
  if(openEvidence && !openEvidence.contains(e.target)){
    openEvidence.classList.remove('evidence-open');
    openEvidence.querySelector('.verdict-tradeability')?.setAttribute('aria-expanded', 'false');
  }

  const target = e.target instanceof Element ? e.target : null;
  if (target && target.closest('.wall-popover-close')) {
    _closeLevelPopovers();
    return;
  }
  const levelWrap = target ? target.closest('.max-pain-hover') : null;
  if (levelWrap) {
    if (target.closest('.strike-link, .max-pain-popover')) return;
    _toggleLevelPopover(levelWrap);
    return;
  }

  _closeLevelPopovers();
});

document.addEventListener('keydown', function(e){
  if (e.defaultPrevented) return;

  if (e.key === 'Enter' || e.key === ' ') {
    const target = e.target instanceof Element ? e.target : null;
    const levelWrap = target && target.classList.contains('max-pain-hover') ? target : null;
    if (levelWrap) {
      e.preventDefault();
      _toggleLevelPopover(levelWrap);
      return;
    }
  }

  if (e.key !== 'Escape') return;

  if (document.querySelector('.max-pain-hover.popover-open')) {
    e.preventDefault();
    _closeLevelPopovers();
    return;
  }

  const openEvidence = document.querySelector('.verdict-reason-hover.evidence-open');
  if(openEvidence){
    e.preventDefault();
    openEvidence.classList.remove('evidence-open');
    openEvidence.querySelector('.verdict-tradeability')?.setAttribute('aria-expanded', 'false');
    return;
  }

  const liveConfirm = document.getElementById('pt-live-confirm-overlay');
  if(liveConfirm && liveConfirm.classList.contains('open')){
    e.preventDefault();
    document.getElementById('pt-live-confirm-no')?.click();
    return;
  }

  const quickOrder = document.getElementById('pt-quick-popover');
  if(quickOrder && quickOrder.style.display !== 'none'){
    e.preventDefault();
    quickOrder.style.display = 'none';
    return;
  }

  const orderDepth = document.getElementById('pt-order-depth-panel');
  if(orderDepth && !orderDepth.hidden && typeof ptToggleOrderDepth === 'function'){
    e.preventDefault();
    ptToggleOrderDepth(false);
    return;
  }

  const dismissers = [
    ['algo-panel', () => document.getElementById('algo-panel')?.classList.remove('open')],
    ['ctrl-sidebar', () => document.getElementById('ctrl-sidebar')?.classList.remove('open')],
    ['pt-order-panel', () => ptClosePanel('pt-order-panel','pt-order-toggle-btn')],
    ['pt-portfolio-panel', () => ptClosePanel('pt-portfolio-panel','pt-toggle-btn')],
  ];
  const active = dismissers.find(([id]) => document.getElementById(id)?.classList.contains('open'));
  if(active){
    e.preventDefault();
    active[1]();
    return;
  }

  // The Option Chain ledger is an inline report, not an .oc-modal. Escape
  // should still return the user to its compact dashboard summary.
  const chainCard = document.getElementById('chain-summary-card');
  const chainTable = chainCard && chainCard.querySelector('.oc-native-chain');
  if(chainTable && !chainTable.hidden){
    e.preventDefault();
    const header = chainCard.querySelector('.nav-card-header');
    if(header && typeof toggleOptionChainSnapshot === 'function'){
      toggleOptionChainSnapshot(header);
    } else {
      chainTable.hidden = true;
    }
    return;
  }

  // Cross-destination or in-tab inline jumps (e.g. Home -> Analytics
  // Simulator) have no modal overlay of their own; Escape returns the user
  // to their prior position once any open modal is closed.
  const hasOpenModal = Boolean(
    document.querySelector('.oc-modal.open, .u-modal-overlay.open')
    || (typeof app !== 'undefined' && app.modal && app.modal._activeModal)
  );
  if(!hasOpenModal){
    if(typeof app !== 'undefined' && app.ui && typeof app.ui.returnFromSecJump === 'function'){
      if(app.ui.returnFromSecJump()){
        e.preventDefault();
        return;
      }
    }
    const simCard = document.getElementById('strategy-simulator-card');
    if(simCard && simCard.open && (document.body.dataset.dashboardDestination || 'home') === 'analytics'){
      e.preventDefault();
      simCard.open = false;
      return;
    }
  }
});

// ── AUTO-CONNECT ON LOAD ──
window.addEventListener('DOMContentLoaded', function(){
  const lbl = $i('ws-url-label');
  if(lbl) lbl.textContent = _wsUrl;
  panelManager.initAll();
  if(typeof app.ui.applyPersistedNavBeforeData === 'function'){
    app.ui.applyPersistedNavBeforeData();
  }
  connectWebSocket();

  let scrollSaveTimer = 0;
  const persistWindowScroll = () => {
    if(app.ui._restoringUiState || document.querySelector('.oc-modal.open')) return;
    if(typeof saveDashboardUiState === 'function'){
      saveDashboardUiState({ scrollY: Math.max(0, Math.round(window.scrollY || 0)) });
    }
  };
  window.addEventListener('scroll', () => {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(persistWindowScroll, 150);
  }, { passive: true });
  document.addEventListener('toggle', (event) => {
    if(app.ui._restoringUiState) return;
    const target = event.target;
    const railMenus = ['rail-tools-menu', 'backend-control-menu']
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    if(target && railMenus.includes(target)){
      const list = target.querySelector('.rail-tools-list')
        || document.querySelector(`.rail-tools-popover[data-owner="${target.id}"]`);
      const summary = target.querySelector(':scope > summary');
      const shouldFloat = target.open && document.body.classList.contains('rail-collapsed')
        && window.matchMedia('(min-width: 901px)').matches;
      if(shouldFloat && list && summary){
        railMenus.filter((menu) => menu !== target && menu.open).forEach((menu) => { menu.open = false; });
        document.querySelectorAll('.rail-tools-popover').forEach((popover) => {
          const owner = popover.dataset.owner;
          const ownerMenu = document.getElementById(owner);
          if(ownerMenu && ownerMenu !== target) ownerMenu.appendChild(popover);
          popover.classList.remove('rail-tools-popover');
          popover.style.removeProperty('top');
          popover.style.removeProperty('left');
          popover.style.removeProperty('max-height');
          popover.removeAttribute('data-owner');
        });
        const anchor = summary.getBoundingClientRect();
        list.dataset.owner = target.id;
        document.body.appendChild(list);
        list.classList.add('rail-tools-popover');
        const maxHeight = Math.max(140, window.innerHeight - 16);
        const height = Math.min(list.scrollHeight, maxHeight);
        list.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8))}px`;
        list.style.left = `${Math.min(anchor.right + 8, window.innerWidth - 218)}px`;
        list.style.maxHeight = `${maxHeight}px`;
      }else if(list && list.classList.contains('rail-tools-popover')){
        target.appendChild(list);
        list.classList.remove('rail-tools-popover');
        list.style.removeProperty('top');
        list.style.removeProperty('left');
        list.style.removeProperty('max-height');
        list.removeAttribute('data-owner');
      }
    }
    if(!target || target.tagName !== 'DETAILS' || !target.id) return;
    const dash = document.getElementById('dashboard');
    if(!(dash && dash.contains(target)) && !railMenus.includes(target)) return;
    const openDetails = Array.from(document.querySelectorAll('#dashboard details[id][open], #rail-tools-menu[open], #backend-control-menu[open]'))
      .map((node) => node.id)
      .filter(Boolean);
    if(typeof saveDashboardUiState === 'function') saveDashboardUiState({ openDetails });
  }, true);
  document.addEventListener('click', (event) => {
    if(!document.body.classList.contains('rail-collapsed')) return;
    ['rail-tools-menu', 'backend-control-menu'].forEach((id) => {
      const menu = document.getElementById(id);
      const popover = document.querySelector(`.rail-tools-popover[data-owner="${id}"]`);
      if(menu?.open && !menu.contains(event.target) && !popover?.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('keydown', (event) => {
    if(event.key !== 'Escape') return;
    ['rail-tools-menu', 'backend-control-menu'].forEach((id) => {
      const menu = document.getElementById(id);
      if(menu?.open){
        menu.open = false;
        menu.querySelector(':scope > summary')?.focus({preventScroll:true});
      }
    });
  });
  window.addEventListener('pagehide', () => {
    persistWindowScroll();
    const chainScroll = document.querySelector('#option-chain-table .oc-native-scroll');
    if(chainScroll && typeof saveDashboardUiState === 'function'){
      saveDashboardUiState({ optionChainScrollTop: chainScroll.scrollTop });
    }
  });
});

// ── DEFEAT BACK/FORWARD CACHE (bfcache) ──
// A normal refresh (Cmd+R) can, in some browsers, restore this page from
// bfcache instead of truly re-executing dashboard.js. That leaves the OLD
// WebSocket object (and _wsState) alive in memory, still pointed at
// whatever server process was running at the time the page was first
// loaded — so new data (or a restarted server on a different --symbol)
// never shows up until a hard reload bypasses bfcache entirely. Forcing
// a real reload whenever the page is restored from bfcache makes a plain
// refresh behave the same as Cmd+Shift+R for reconnect purposes.
//
// GUARDED (2026-08-02): Safari doesn't always honor location.reload() as
// a real navigation — it can re-serve the SAME bfcache entry again right
// after the reload, so this handler fires again with persisted=true,
// reloads again, and repeats. Symptom seen live: 3 rapid WS
// disconnect/reconnect cycles (close_code=1001) within ~2 seconds, none
// of them 3s apart (WSManager.reconnect()'s own delay), because each
// cycle was a real page reload, not the socket manager's reconnect path.
// sessionStorage survives a reload (unlike an in-memory JS flag) so the
// guard holds across the whole loop, not just within one page instance.
window.addEventListener('pageshow', function(event){
  if (event.persisted) {
    const last = Number(sessionStorage.getItem('_bfcacheReloadAt') || 0);
    if (Date.now() - last < 5000) {
      return;  // just force-reloaded very recently — let this load stand,
                // rather than risk another bfcache-serve/reload cycle.
    }
    sessionStorage.setItem('_bfcacheReloadAt', String(Date.now()));
    location.reload();
  }
});
