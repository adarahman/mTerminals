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
  const control = button || document.getElementById('rail-collapse-btn');
  if(control){
    control.textContent = collapsed ? '›' : '‹';
    control.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    control.setAttribute('aria-label', collapsed ? 'Expand dashboard navigation' : 'Collapse dashboard navigation');
    control.title = collapsed ? 'Expand navigation' : 'Collapse navigation';
  }
  requestAnimationFrame(()=>{
    updateStickyOffsets();
    if(window.resizeGreeksMoneynessChart) resizeGreeksMoneynessChart('greeksChart');
  });
  }

  switchDashboardDestination(name, invoker){
  const allowed = new Set(['home','market','chain','analytics','trade']);
  const next = allowed.has(name) ? name : 'home';

  // Open Analytics directly on Advanced Analytics so the primary tab has
  // useful content visible immediately.
  if(next === 'analytics' && invoker?.dataset?.primaryNav === 'analytics'){
    this.analyticsSegment = 'advanced';
  }
  if(next === 'market' && invoker?.dataset?.primaryNav === 'market'){
    this.marketSegment = 'snapshot';
    this.marketAction = '';
  }

  this.dashboardDestination = next;
  document.body.dataset.dashboardDestination = next;

  /*
   * Desktop information architecture
   *
   * Home
   *   Decision anchor and live market header.
   *
   * Market
   *   Market Research landing with pulse, snapshot, flow and chain segments.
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
      : [],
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
    const active = button.dataset.primaryNav === next;
    button.classList.toggle('primary-active', active);
    button.setAttribute('aria-current', active ? 'page' : 'false');
  });

  if(invoker) invoker.focus({preventScroll:true});

  requestAnimationFrame(()=>{
    updateStickyOffsets();
    if(next === 'trade' && window.ptPositionPanelNear){
      window.ptPositionPanelNear('pt-order-panel', 'pt-order-toggle-btn');
    }

    if(
      visible.has('positioning') &&
      window.resizeGreeksMoneynessChart
    ){
      resizeGreeksMoneynessChart('greeksChart');
    }

    if(
      visible.has('validation') &&
      window.updateScenarioPnlChart
    ){
      updateScenarioPnlChart(_data, true);
    }

    if(next === 'analytics' && invoker?.dataset?.primaryNav === 'analytics'){
      const advancedAnalytics = document.getElementById('advanced-analytics-card');
      if(advancedAnalytics){
        advancedAnalytics.open = true;
        this.scrollExpandedCardIntoView(advancedAnalytics);
      }
    }
  });
  }

  /*
   * Compatibility router for existing section jumps.
   * Old analytical names remain valid internally, but they now resolve
   * into the correct primary desktop destination.
   */
  switchDashboardWorkspace(name, invoker){
  const allowed = new Set([
    'positioning',
    'flow',
    'institutional',
    'advanced',
    'validation'
  ]);

  const next = allowed.has(name) ? name : 'positioning';
  this.dashboardWorkspace = next;
  this.analyticsSegment = next === 'positioning' ? 'overview' : next;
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
  }

  scrollExpandedCardIntoView(card){
  if(!card) return;
  const offsetPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-top')) || 60;
  const targetY = card.getBoundingClientRect().top + window.scrollY - offsetPx - 8;
  window.scrollTo({top:Math.max(0,targetY),behavior:'smooth'});
  }

  secJump(id){
  const marketSegmentByTarget = {
    'zone-structure':'pulse',
    'zone-market-snapshot':'snapshot'
  };
  if(marketSegmentByTarget[id]){
    this.marketSegment = marketSegmentByTarget[id];
    this.marketAction = '';
    this.switchDashboardWorkspace('positioning');
  }
  const workspaceByTarget = {
    'zone-capital-flow':'flow',
    'zone-institutional':'institutional',
    'zone-advanced-analytics':'advanced',
    'zone-confirmation':'validation'
  };
  if(workspaceByTarget[id]) this.switchDashboardWorkspace(workspaceByTarget[id]);
  const segmentNavSelector = marketSegmentByTarget[id]
    ? '.market-segment-nav'
    : workspaceByTarget[id]
      ? '.analytics-segment-nav'
      : null;
  const activeSegmentKey = marketSegmentByTarget[id] || workspaceByTarget[id];
  if(segmentNavSelector){
    document.querySelectorAll(`${segmentNavSelector} [data-segment-key]`).forEach(button=>{
      const active = button.dataset.segmentKey === activeSegmentKey;
      button.classList.toggle('active', active);
      if(active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  }
  let el=document.getElementById(id)
    || document.getElementById(id.replace(/-static$/,''))
    || document.getElementById(id+'-static');
  if(!el) return;
  
  const resolvedId=el.id;
  // Tier-3 targets (e.g. iv-hv-skew-detail-card) are <details class="card">
  // elements, collapsed by default — scrolling to a closed disclosure with
  // no visible content defeats the point of "jump to section". Force it
  // open first (covers both the target itself being a <details> and it
  // being nested inside one).
  const detailsEl = el.tagName==='DETAILS' ? el : el.closest('details');
  if(detailsEl) detailsEl.open = true;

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

}
