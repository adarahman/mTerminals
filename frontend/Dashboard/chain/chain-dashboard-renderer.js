// Dashboard-level chain rendering and incremental Decision Engine updates.

ChainView.prototype.buildMarketOverviewHtml = function(activeSegment = app.ui.marketSegment || 'snapshot') {
  return `<div class="workspace-overview market-overview" aria-label="Market research overview">
    <div class="workspace-overview-copy"><h1>Market Research</h1></div>
    <nav class="workspace-segment-nav market-segment-nav" aria-label="Market segments">
      <button type="button" data-market-key="pulse" data-segment-key="pulse" class="workspace-segment-link${activeSegment === 'pulse' ? ' active' : ''}"${activeSegment === 'pulse' ? ' aria-current="page"' : ''} onclick="secJump('zone-structure')"><span class="workspace-segment-index">01</span><span><strong>Market Pulse</strong></span><span class="workspace-segment-arrow">↘</span></button>
      <button type="button" data-market-key="snapshot" data-segment-key="snapshot" class="workspace-segment-link${activeSegment === 'snapshot' ? ' active' : ''}"${activeSegment === 'snapshot' ? ' aria-current="page"' : ''} onclick="secJump('zone-market-snapshot')"><span class="workspace-segment-index">02</span><span><strong>Option Snapshot</strong></span><span class="workspace-segment-arrow">↘</span></button>
    </nav>
  </div>`;
};

ChainView.prototype.buildMarketPulseHtml = function(d) {
  const display = typeof resolveEquitySpotDisplay === 'function'
    ? resolveEquitySpotDisplay(d)
    : { spotChange: d.spotChange, spotChgPct: d.spotChgPct };
  const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const signed = (value, digits = 0) => `${Number(value) > 0 ? '+' : ''}${Number(value).toLocaleString('en-IN', { maximumFractionDigits: digits })}`;
  const move = finite(display.spotChgPct)
    ? `${signed(display.spotChange || 0)} pts · ${signed(display.spotChgPct, 2)}%`
    : 'Move unavailable';
  const direction = finite(display.spotChgPct)
    ? Number(display.spotChgPct) > 0 ? 'Advancing' : Number(display.spotChgPct) < 0 ? 'Declining' : 'Flat'
    : 'Awaiting price data';
  const directionTone = finite(display.spotChgPct) ? Number(display.spotChgPct) > 0 ? 'positive' : Number(display.spotChgPct) < 0 ? 'negative' : 'neutral' : 'neutral';

  const velocity = (d.oiVelocity || []).find(block => Number(block.window) === 5);
  const oiDelta = velocity?.rows?.reduce((sum, row) => sum + (Number(row.ceDOI) || 0) + (Number(row.peDOI) || 0), 0);
  const volumeDelta = (d.chain || []).reduce((sum, row) => sum + (Number(row.ceVolChg) || 0) + (Number(row.peVolChg) || 0), 0);
  const flowReady = Boolean(velocity?.rows?.length || (d.chain || []).some(row => finite(row.ceVolChg) || finite(row.peVolChg)));
  const flowText = flowReady
    ? `5m ΔOI ${Number.isFinite(oiDelta) ? signed(oiDelta) : '—'} · volume change ${signed(volumeDelta)}`
    : 'OI / volume changes unavailable';
  const confirmation = d.capitalConfirmation || {};
  const futuresOptions = d.futuresOptionsDivergence || {};
  const alignment = futuresOptions.status || confirmation.confirmation || 'Confirmation unavailable';
  const alignmentTone = /aligned|confirmed/i.test(alignment) ? 'positive' : /divergence|conflict/i.test(alignment) ? 'caution' : 'neutral';
  const pcr = finite(d.totalPCR) ? `PCR ${fmtN(d.totalPCR, 2)}` : 'PCR unavailable';
  const oiPcr = finite(d.oiChgPCR) ? `ΔOI PCR ${fmtN(d.oiChgPCR, 2)}` : '';
  const greeks = getVisibleRangeGreeks(d);
  const flip = computeGammaFlip(greeks, activeAtm(d));
  const netGex = computeNetGEX(greeks);
  const gammaTone = netGex < 0 ? 'caution' : 'positive';
  const gamma = `${netGex < 0 ? 'Short gamma' : 'Long gamma'} · Net GEX ${fmtN(netGex, 3)}B${flip ? ` · Flip ${fmtI(flip.strike)}` : ' · no flip in range'}`;
  const theta = getThetaDecayMetric(greeks, activeAtm(d), d);
  const thetaAttention = theta.available && (theta.thetaPct > THETA_DECAY_ALERT_THRESHOLD_PCT || theta.rising);
  const thetaText = theta.available
    ? `Theta ${fmtN(theta.thetaPct, 1)}%/day${thetaAttention ? (theta.thetaPct > THETA_DECAY_ALERT_THRESHOLD_PCT ? ' · Fast decay' : ' · Rising') : ''}`
    : 'Theta alert unavailable';
  const moveConflict = finite(display.spotChgPct) && /divergence|conflict/i.test(alignment);
  const read = moveConflict
    ? `${direction} price action; participation / options are not aligned. Check the confirmation detail.`
    : `${direction} session move. Check participation and structure for context; confirmation is ${alignment.toLowerCase()}.`;

  const item = (key, label, headline, detail, href, tone = 'neutral') => `
    <button class="pulse-row pulse-row--${tone}" type="button" onclick="${href}" aria-label="${label}: ${headline}. Open details">
      <span class="pulse-row-label">${label}</span>
      <span class="pulse-row-main"><strong>${headline}</strong><small>${detail}</small></span>
      <span class="pulse-row-link">Details <span aria-hidden="true">↗</span></span>
    </button>`;

  return `<section class="market-pulse" id="market-pulse" aria-label="Market Pulse summary">
    <div class="market-pulse-heading"><div class="market-pulse-title-wrap"><span class="pulse-kicker pulse-read-trigger" tabindex="0" aria-label="The session at a glance. Show session read" aria-describedby="market-pulse-read">THE SESSION AT A GLANCE ⓘ</span><div class="market-pulse-read" id="market-pulse-read" role="tooltip">${escapeHtml(read)}</div></div></div>
    <div class="pulse-rows">
      ${item('direction', 'Direction', `${direction} · ${move}`, 'Spot session move', "openPriceChartModal()", directionTone)}
      ${item('participation', 'Participation', flowText, 'Futures context in the header · option OI and volume activity', "secJump('zone-capital-flow')", flowReady ? 'neutral' : 'muted')}
      ${item('structure', 'Structure', `${pcr}${oiPcr ? ` · ${oiPcr}` : ''}`, `${gamma} · ${thetaText}`, "openGreeksModal()", thetaAttention ? 'caution' : gammaTone)}
      ${item('confirmation', 'Confirmation', alignment, futuresOptions.description || confirmation.confirmation || 'Compare price action with futures and option activity.', "secJump('zone-advanced-analytics')", alignmentTone)}
    </div>
  </section>`;
};

ChainView.prototype.patchTopBarAndDecision = function(d) {
  if (!d) return;
  if (window.dashboardInstrumentMode === 'currency' && window.currencyRates) d = window.currencyRates.projectPayload(d);
  // MCX quotes and chain data arrive through the commodity instrument adapter.
  // Do not let the equity websocket repaint their shared dashboard components.
  if (window.dashboardInstrumentMode === 'commodity') return;
  const topBarEl = document.getElementById('sec-topbar');
  const symbolChanged = !topBarEl || d.symbol !== this._lastTopBarSymbol;
  this._lastTopBarSymbol = d.symbol;

  if (symbolChanged) {
    if (topBarEl) topBarEl.outerHTML = this.renderTopBarHtml(d);
    // The expiry <select> is a persistent node re-parented into the fresh
    // top-bar's #expiry-slot — only needed right after a full rebuild.
    if (window.moveExpirySelectIntoTopBar) moveExpirySelectIntoTopBar();
  } else {
    const isBear = isBearBias(d);
    const mode = window.dashboardInstrumentMode || 'equity';
    const spotDisplay = typeof resolveEquitySpotDisplay === 'function'
      ? resolveEquitySpotDisplay(d)
      : { spot: d.spot, spotChange: d.spotChange, spotChgPct: d.spotChgPct, isCas: false, cas: null };

    const spotNum = Number(spotDisplay.spot);
    let spotFlashCls = '';
    if (this._lastSpot !== null && !isNaN(spotNum) && spotNum !== this._lastSpot) {
      spotFlashCls = spotNum > this._lastSpot ? 'tick-flash-up' : 'tick-flash-down';
    }
    if (!isNaN(spotNum)) this._lastSpot = spotNum;

    const spotEl = document.getElementById('topbar-spot');
    if (spotEl) {
      spotEl.textContent = fmtI(spotDisplay.spot);
      // Re-triggering the same animation class needs a reflow in between,
      // or the browser treats it as a no-op and the flash never replays.
      spotEl.className = 'spot' + (isBear ? ' bearish' : '');
      if (spotDisplay.isCas) spotEl.setAttribute('data-cas-active', 'true');
      else spotEl.removeAttribute('data-cas-active');
      if (spotFlashCls) { void spotEl.offsetWidth; spotEl.classList.add(spotFlashCls); }
    }
    const spotRowEl = spotEl && spotEl.closest('.spot-row');
    if (spotRowEl && mode !== 'currency') {
      const sym = d.symbol || 'NIFTY';
      const casTitle = spotDisplay.isCas
        ? `${spotDisplay.cas?.priceType === 'reference' ? 'CAS REF' : 'CAS'} · ${spotDisplay.cas?.source || 'CAS indicative'}${spotDisplay.cas?.asOf ? ` · As of ${spotDisplay.cas.asOf}` : ''}`
        : '';
      spotRowEl.title = casTitle
        ? `${casTitle} · Click to open ${sym} live chart`
        : `Click to open ${sym} live chart`;
    }
    const pctEl = document.getElementById('spot-chg-pct');
    const ptsEl = document.getElementById('spot-chg-pts');
    if (spotDisplay.spotChgPct != null && (pctEl || ptsEl)) {
      const chgCls = spotDisplay.spotChgPct >= 0 ? 'chg-pos' : 'chg-neg';
      if (pctEl) {
        pctEl.className = 'chg-token ' + chgCls;
        pctEl.textContent = `${spotDisplay.spotChgPct>=0?'▲':'▼'} ${Math.abs(spotDisplay.spotChgPct).toFixed(2)}%`;
      }
      if (ptsEl) {
        ptsEl.className = 'chg-token ' + chgCls;
        const isCurrency = mode === 'currency';
        ptsEl.textContent = isCurrency ? fmtN(spotDisplay.spotChange, 4) : `${spotDisplay.spotChange>=0?'+':''}${Math.round(spotDisplay.spotChange||0)}`;
        ptsEl.title = isCurrency ? 'Currency futures change' : `${spotDisplay.spotChange>=0?'+':''}${Math.round(spotDisplay.spotChange||0)} points`;
      }
    }
    const futureEl = document.getElementById('topbar-future');
    if(futureEl) futureEl.textContent = Number(d.future)>0?fmtI(d.future):'—';
    const basisEl = document.getElementById('topbar-basis');
    if(basisEl) basisEl.textContent = `Basis ${Number(d.basis)>=0?'+':''}${fmtN(Number(d.basis)||0,1)}`;
    const futuresExpiryEl = document.getElementById('futuresExpirySelect');
    if(futuresExpiryEl && d.futuresExpiry) futuresExpiryEl.value = d.futuresExpiry;
    const futChgEl = document.getElementById('topbar-fut-chg');
    if (futChgEl && d.futureChgPct != null) {
      const futPct = Number(d.futureChgPct) || 0;
      futChgEl.className = futPct >= 0 ? 'chg-pos' : 'chg-neg';
      futChgEl.textContent = `${futPct >= 0 ? '+' : ''}${futPct.toFixed(2)}%`;
    }
    const futSegEl = document.getElementById('topbar-fut-segment');
    if (futSegEl && typeof isFuturesReferenceVisible === 'function') {
      futSegEl.hidden = mode !== 'currency'
        && (!isFuturesReferenceVisible() || spotDisplay.isCas);
    }
    const lotEl = document.getElementById('topbar-lot-size');
    if (lotEl && d.lotSize) lotEl.textContent = Number(d.lotSize).toLocaleString('en-IN');
    const currencyStatusEl = document.getElementById('currency-quote-status');
    if (currencyStatusEl) {
      currencyStatusEl.textContent = d.quoteError ? 'CDS · unavailable' : d.quoteAvailable ? 'CDS · live' : 'CDS · connecting';
      currencyStatusEl.title = d.quoteError || 'Currency futures quote status';
    }
    const tickerEl = document.getElementById('index-ticker-bar');
    if (tickerEl && window.patchIndexTicker) patchIndexTicker(d);
    const dteEl = document.getElementById('dte-display');
    if (dteEl) dteEl.textContent = (d.dte||0) + 'd';
    const timeEl = document.getElementById('time-display');
    if (timeEl) timeEl.textContent = d.refreshTime || '--';
  }

  // Provider statuses refresh on 'full' snapshots without a symbol change,
  // so the mounted picker would otherwise keep the options/status pill from
  // the last top-bar rebuild. Sync it in place only when the list changes.
  if (d.dataSources !== this._lastDataSources) {
    this._lastDataSources = d.dataSources;
    if (typeof this.patchDataSourcePicker === 'function') this.patchDataSourcePicker(d);
  }

  // #sec-decision wraps both the always-visible verdict card AND the
  // Decision Detail Tier-3 <details> collapsible (see renderDecisionBoxHtml's
  // single-root-wrapper comment) — this whole wrapper gets outerHTML-swapped
  // on every live tick, several times a second. Restoring the `open`
  // attribute after the swap (the previous fix here) only patches the
  // "closes itself a moment after you open it" symptom. It doesn't fix the
  // other half of the same root cause: outerHTML tears down the existing
  // <summary>/<details> nodes and builds new ones. If a tick lands between
  // mousedown and mouseup on <summary> — likely, given ticks arrive
  // several times a second — the browser cancels the click because its
  // target was removed from the DOM mid-gesture, so the toggle never fires
  // at all. That reads as "clicking Decision Detail does nothing," which is
  // the actual bug being reported, not a flicker. Fix: while the panel is
  // open, skip the destructive rebuild entirely (freeze this box's live
  // numbers — the user is actively reading the detail, not watching for
  // updates) instead of rebuilding every tick and racing to patch `open`
  // back on afterward.
  this.refreshDecisionBoxGuarded(d);
  this.patchMomentumStats(d);
  const chartWorkspace = document.getElementById('price-chart-modal');
  if(chartWorkspace && chartWorkspace.classList.contains('open') && app.modal){
    app.modal.renderPriceChartContext(d);
  }
};

// Extracted from patchTopBarAndDecision so any other caller (e.g.
// DecisionBoxPanel in dashboard-panels.js) shares this exact guard instead
// of reimplementing the #sec-decision swap independently and missing the
// mousedown/mouseup click-guard fix, the way DecisionBoxPanel.refresh()
// previously did.
ChainView.prototype.refreshDecisionBoxGuarded = function(d) {
  const decEl = document.getElementById('sec-decision');
  if (!decEl) return;

  const detailNode = document.getElementById('decision-detail-card');
  const riskPlanEditing = !!decEl.querySelector('[data-risk-plan]:focus-within');
  if (riskPlanEditing) return;
  const decisionHoverActive = !!decEl.querySelector('.decision-evidence-hover:hover, .decision-evidence-hover:focus-within, .verdict-reason-hover:hover, .verdict-reason-hover:focus-within, [data-risk-plan] summary:hover');

  // Build once, then refresh the docked supporting card independently from
  // the decision anchor so Active Signals stays current.
  const template = document.createElement('template');
  template.innerHTML = this.renderDecisionBoxHtml(d);
  const freshDecision = template.content.querySelector('#sec-decision');
  const freshDetail = template.content.querySelector('#decision-detail-card');
  const detailDock = document.getElementById('decision-detail-dock');

  // Keep the hovered/focused decision card stable, but refresh its evidence
  // popup from the newest snapshot. Previously the guard returned before
  // rendering anything, leaving the open popup stale until pointer exit.
  if (decisionHoverActive) {
    const currentEvidence = decEl.querySelector('#decision-engine-evidence');
    const freshEvidence = freshDecision && freshDecision.querySelector('#decision-engine-evidence');
    if (currentEvidence && freshEvidence) currentEvidence.replaceWith(freshEvidence);
    return;
  }

  // Preserve expanded observations and avoid replacing a summary while it
  // has focus or is being activated by a pointer or keyboard.
  const detailInteractionActive = detailNode && (
    detailNode.contains(document.activeElement) ||
    detailNode.querySelector('summary:hover, summary:focus-within')
  );
  if (detailNode && freshDetail && !detailInteractionActive) {
    const oldDetails = [...detailNode.querySelectorAll('details')];
    freshDetail.querySelectorAll('details').forEach((details, index) => {
      if (oldDetails[index]?.open) details.open = true;
    });
  }

  if (freshDecision) {
    // Keep the docked card outside #sec-decision when replacing the
    // decision anchor; it is updated independently below.
    if (freshDetail) freshDetail.remove();
    decEl.outerHTML = freshDecision.outerHTML;
  }
  if (detailDock && freshDetail && !detailInteractionActive) {
    if (detailNode) detailNode.replaceWith(freshDetail);
    else detailDock.appendChild(freshDetail);
  }
};

// Attaches mousedown/mouseup (and keyboard equivalent) tracking to
// whichever #decision-detail-card <summary> currently exists in the DOM.
// Must be re-called after every outerHTML rebuild of #sec-decision, since
// that swap destroys the old node's listeners along with the node itself.
ChainView.prototype._bindDecisionDetailGuard = function() {
  const summary = document.querySelector('#decision-detail-card > summary');
  if (!summary) return;
  const details = summary.parentElement;
  const self = this;
  let safetyTimer = null;
  const setPending = () => {
    self._decisionDetailPending = true;
    // Safety net: if the gesture never completes (mouse released off the
    // element, focus lost mid keypress, etc.) `toggle` never fires and
    // clearPending below would never run, permanently wedging the guard
    // and freezing all future live updates to this box. Cap how long a
    // single gesture can hold the guard.
    clearTimeout(safetyTimer);
    safetyTimer = setTimeout(clearPending, 500);
  };
  const clearPending = () => {
    self._decisionDetailPending = false;
    clearTimeout(safetyTimer);
  };
  summary.addEventListener('mousedown', setPending);
  // Enter/Space activation on a focused <summary> has no mousedown pair —
  // cover it separately so the flag gets set for keyboard toggling too.
  summary.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') setPending();
  });
  // Clear only once the browser has actually committed the open/closed
  // change — the <details> `toggle` event — not on mouseup/click. Those
  // fire as separate event-loop tasks *before* the browser's native
  // toggle default-action runs, so a live-tick rebuild landing in that
  // gap would see the guard already cleared but `open` not yet flipped,
  // defeating the whole point of the guard (this was the residual cause
  // of the intermittent freeze even after the mousedown/mouseup fix).
  if (details) details.addEventListener('toggle', clearPending);
};

ChainView.prototype.buildGreeksMoneynessHtml = function(d) {
  return `
    <details id="sec-greeks-moneyness" class="section-card sc-violet greeks-moneyness-card"
      ontoggle="if(this.open&&window.resizeGreeksMoneynessChart)requestAnimationFrame(()=>window.resizeGreeksMoneynessChart('greeksChart'))">
      <summary class="greeks-moneyness-summary">
        <span class="section-title"><span class="section-icon">Δ</span>Greeks by Moneyness</span>
        <span class="greeks-moneyness-atm">ATM ${fmtI(d.atm)} · Δ ${fmtN(d.atmDelta,3)} · Γ ${fmtN(d.atmGamma,4)} · Θ ${fmtN(d.atmTheta,2)} · Vega ${fmtN(d.atmVega,2)}</span>
        <span class="greeks-moneyness-details-link">Chart details <span aria-hidden="true">⌄</span></span>
      </summary>
      <div class="greeks-moneyness-body">
        <div class="greeks-moneyness-legend">
          <span><i style="background:#2a78d6;"></i>Delta (call)</span>
          <span><i style="background:#1baf7a;"></i>Gamma</span>
          <span><i style="background:#e34948;"></i>|Theta| decay</span>
          <span><i style="background:#eda100;"></i>Vega</span>
        </div>
        <div class="chart-expand-wrap greeks-moneyness-chart" role="button" tabindex="0" aria-label="Expand Greeks by Moneyness chart" onclick="openGreeksChartModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openGreeksChartModal();}" title="Click to expand">
          <span class="chart-expand-icon" title="Expand">⤢</span>
          <canvas id="greeksChart" role="img" aria-label="Line chart showing how delta, gamma, theta, and vega change shape from deep OTM through ATM to deep ITM for a call option, updated live from the option chain.">Delta rises steadily from OTM to ITM. Gamma, theta decay, and vega all peak at the at-the-money strike and fall off toward both deep ITM and deep OTM.</canvas>
        </div>
        <div class="atm-greeks-summary" aria-label="ATM Greeks at ${fmtI(d.atm)}">
          <div class="atm-greeks-heading" id="atm-greeks-heading">ATM ${fmtI(d.atm)}</div>
          <div><span>Delta</span><strong id="atm-greek-delta">${fmtN(d.atmDelta,4)}</strong></div>
          <div title="Gamma scaled ×10,000 for readability"><span>Gamma ×10⁴</span><strong id="atm-greek-gamma">${fmtN(d.atmGamma,4)}</strong></div>
          <div><span>Theta/day</span><strong id="atm-greek-theta" class="bear">${fmtN(d.atmTheta,2)}</strong></div>
          <div><span>Vega</span><strong id="atm-greek-vega">${fmtN(d.atmVega,2)}</strong></div>
        </div>
      </div>
    </details>`;
};

ChainView.prototype.renderDashboard = function(d) {
  if (window.dashboardInstrumentMode === 'currency') {
    // Keep the Equity dashboard renderer and workspace layout; substitute
    // only the instrument values with the selected CDS quote and chain.
    d = window.currencyRates ? window.currencyRates.projectPayload(d) : d;
  }
  if (window.dashboardInstrumentMode === 'commodity') {
    // The selected MCX instrument owns the dashboard payload while this mode
    // is active. The commodity adapter normalizes it into the shared decision
    // and top-bar renderers; equity websocket snapshots are not a fallback.
    return;
  }
  _data=d;
  const atm=activeAtm(d);
  const greeksAll=d.greeks||[];
  const straddle=(d.callPremium||0)+(d.putPremium||0);
  
  const chain=getFilteredChain(d);
  // getVisibleRangeGreeks/computeNetGEX (metrics.js, IA redesign step 6)
  // — this "greeks" var is the same visible-range filter
  // _rerenderChainPanels and exec-view.js's Greeks/GEX card wiring each
  // used to redo independently. totalGEX below feeds the Greeks/Net GEX
  // Alerts card's "Live, Visible Range" figure (see chain-greeks.js's
  // step-6 correction comment) — NOT whole-chain.
  const greeks=getVisibleRangeGreeks(d, chain);
  const combinedMode=true;
  
  const maxOI=Math.max(...chain.map(r=>Math.max(r.ceOI||0,r.peOI||0)),1);
  const totalGEX=computeNetGEX(greeks);
  // Market Story card (renderExecutiveDashboard) reads d.totalGEX directly —
  // it was only ever computed as a local variable here and in renderGEX(),
  // so d.totalGEX was always undefined and the card permanently showed "—".
  d.totalGEX = totalGEX;
  const isBull=isBullBias(d);
  const isBear=isBearBias(d);
  const sigs=d.signals||[];
  
  let h='';

  // ── TOP BAR (first) ──
  // Index ticker (fixed order NIFTY/BANKNIFTY/MIDCPNIFTY/SENSEX) is now
  // rendered inline inside renderTopBarHtml() itself, so no separate patch
  // call is needed here.
  h+=this.renderTopBarHtml(d, isBear);
  h+=this.renderMomentumStatsHtml(d);

  h+=this.renderDecisionBoxHtml(d);

  // The decision stays visible as the dashboard's stable anchor. Everything
  // below it is grouped into one workspace at a time so analysis no longer
  // becomes one very long stack of equally-weighted cards.
  const activeWorkspace = app.ui.dashboardWorkspace || 'positioning';
  const activeDestination = app.ui.dashboardDestination || 'home';
  const activeAnalyticsSegment = app.ui.analyticsSegment || 'overview';
  const activeMarketSegment = app.ui.marketSegment || 'overview';

  // Primary desktop destinations group the existing analytical workspaces.
  // No analytics are duplicated or recomputed here.
  const visibleWorkspaces = new Set(
    activeDestination === 'market'
      ? ['positioning']
      : activeDestination === 'analytics'
        ? (activeAnalyticsSegment === 'overview' ? [] : [activeAnalyticsSegment])
        : []
  );

  const workspaceVisible = id => visibleWorkspaces.has(id);
  const marketSegmentVisible = id => activeDestination === 'market' && activeMarketSegment === id;

  // Workspace navigation belongs to the persistent product rail.
  // The old in-content workspace tab strip has been retired.

  h += `<div class="workspace-overview analytics-overview" aria-label="Analytics overview">
    <div class="workspace-overview-copy"><span class="workspace-kicker">RESEARCH WORKSPACE</span><h1>Analytics Research</h1><p>Follow the evidence from market participation to institutional activity and risk validation.</p></div>
    <nav class="workspace-segment-nav analytics-segment-nav" aria-label="Analytics segments">
      <button type="button" data-segment-key="flow" class="workspace-segment-link${activeAnalyticsSegment === 'flow' ? ' active' : ''}"${activeAnalyticsSegment === 'flow' ? ' aria-current="page"' : ''} onclick="secJump('zone-capital-flow')"><span class="workspace-segment-index">01</span><span><strong>Participation</strong><small>Capital flow &amp; turnover</small></span><span class="workspace-segment-arrow">↘</span></button>
      <button type="button" data-segment-key="institutional" class="workspace-segment-link${activeAnalyticsSegment === 'institutional' ? ' active' : ''}"${activeAnalyticsSegment === 'institutional' ? ' aria-current="page"' : ''} onclick="secJump('zone-institutional')"><span class="workspace-segment-index">02</span><span><strong>Institutional</strong><small>Positioning &amp; footprint</small></span><span class="workspace-segment-arrow">↘</span></button>
      <button type="button" data-segment-key="advanced" class="workspace-segment-link${activeAnalyticsSegment === 'advanced' ? ' active' : ''}"${activeAnalyticsSegment === 'advanced' ? ' aria-current="page"' : ''} onclick="secJump('zone-advanced-analytics')"><span class="workspace-segment-index">03</span><span><strong>Advanced Analytics</strong><small>Market regime &amp; confirmation</small></span><span class="workspace-segment-arrow">↘</span></button>
      <button type="button" data-segment-key="validation" class="workspace-segment-link${activeAnalyticsSegment === 'validation' ? ' active' : ''}"${activeAnalyticsSegment === 'validation' ? ' aria-current="page"' : ''} onclick="secJump('zone-confirmation')"><span class="workspace-segment-index">04</span><span><strong>Validation</strong><small>Strategy, risk &amp; scenarios</small></span><span class="workspace-segment-arrow">↘</span></button>
    </nav>
  </div>`;

  h += this.buildMarketOverviewHtml(activeMarketSegment);

  h += `<section id="workspace-positioning" class="dashboard-workspace" data-dashboard-workspace="positioning"${workspaceVisible('positioning')?'':' hidden'}>`;

  // NOTE: Conviction Multiplier Gauge moved into Advanced Analytics
  // (advanced-analytics-view.js) — it's a derived confirm/conflict check
  // built entirely from data already shown elsewhere (FII/DII, gamma
  // flip, PCR expansion, smart money lean), not an at-a-glance fact of
  // its own, so it doesn't need to compete with the Decision Engine for
  // always-visible space. See buildAdvancedAnalyticsHtml.

  // ── ZONE: STRUCTURE & POSITIONING (IA redesign step 1, see
  // dashboard-redesign-proposal.md §2.1/§5) ── Where is positioning
  // concentrated, and what gamma regime are we in. Market Health & Story,
  // Greeks/Net GEX Alerts, Option Chain Snapshot, the dense chain table,
  // and Greeks by Moneyness all answer that same family of question, so
  // they're grouped here as one zone instead of being split across the
  // exec grid / chain-anchor / old #sec-tier2 in build order. Institutional
  // Positioning cards (Market Regime & Smart Money / Footprint Score /
  // Capital Concentration) that used to render as this grid's cards 4-6
  // are now organized with their dedicated research views.
  // Divider styling (was inline `style=`, repeated identically at all
  // four zone boundaries) moved to .zone-divider/.zone-divider--* in
  // layout.css as of step 5 — see that block for the weight rationale.
  // Build the collapsed Greeks-by-Moneyness detail beneath the Pulse summary.
  const greeksMoneynessHtml = this.buildGreeksMoneynessHtml(d);

  // ── LARGE EXECUTIVE BOXES (original 3-column positioning grid) ──
  // Keep the exact markup so the live-refresh path can later compare it
  // without immediately rebuilding this entire section on its first tick.
  const executiveDashboardHtml = renderExecutiveDashboard(d);
  h += `<div class="market-segment-content" data-market-segment="pulse" id="zone-structure"${marketSegmentVisible('pulse')?'':' hidden'}>
    ${this.buildMarketPulseHtml(d)}
    ${greeksMoneynessHtml}
  </div>`;

  // The chain summary is the gateway to the primary trading workspace, so
  // it owns a full row instead of competing for a third of the context grid.
  h += `<div id="zone-market-snapshot" class="market-segment-content" data-market-segment="snapshot"${marketSegmentVisible('snapshot')?'':' hidden'}>
    ${app.chain.buildChainSummaryHtml(d)}
  </div>`;

  // ── OPTIONS CHAIN ──
  // The dense Option Chain table itself lives as a static block outside
  // the dedicated Option Chain surface is synchronized separately, so this Dashboard render does not own its DOM.
  // by a dashboard rebuild — chain-anchor just marks where that block
  // gets moved to (right after the full-rebuild swap below), still within
  // the Structure & Positioning zone. The duplicate chain table + right
  // analytics panel that used to be generated directly in this template
  // have been removed: the main dense Option Chain table (see
  // ChainDenseView.buildRowsHtml) now has the same click-a-row / "▶
  // Greeks" toggle-all reveal, and its own #rightPanel
  // (RightPanelView.renderRightPanel) already carries the identical
  // Signal / OI Analytics / Volume Analytics boxes plus a Bid/Ask depth
  // box. Open Interest changes remain available from the OI Flow research
  // action above and its dedicated native chart modal.
  h += '<div id="chain-anchor"></div>';

  // NOTE: the old always-visible #sec-iv "IV Surface" alerts section, and
  // the Tier-3 "IV vs HV / Skew" collapsible it later merged into, are
  // both gone now — the latter was removed 2026-08-01 as a duplicate of
  // Advanced Analytics' IV Rank Details card (see the block above where
  // #sec-tier3 used to be built). The full per-strike CE/PE bar table
  // still lives in its own modal (openIvSurfaceModal()), refreshed by
  // renderIvSurfaceModal().

  // ── TIER-3 SUPPORTING DETAIL ──
  // Used to hold dOI · 5/15/30m, IV vs HV / Skew, and ATM Greeks. dOI was
  // removed as redundant with the Option Chain Snapshot card's "OI Flow"
  // strip; ATM Greeks moved into the Δ Greeks / Net GEX exec card
  // (2026-08-01). IV vs HV / Skew is now removed too (2026-08-01) — it
  // duplicated Advanced Analytics' own "IV Rank Details" card
  // (advanced-analytics-view.js), which covers the same IV/HV/skew/rank
  // figures. Note the one thing that doesn't carry over: this card's two
  // alert rows (elevated skew, IV rank at an extreme) — Advanced
  // Analytics' version is explicitly a "distilled ... without its alert
  // rows" readout (see its own comment), so those two alert conditions
  // aren't surfaced anywhere on the dashboard anymore. #sec-tier3 itself
  // is gone along with its last card; nothing else rendered into it.

  // Advanced Analytics (collapsed by default) and Strategy Payoff /
  // Institutional F&O Simulator both moved to the Confirmation zone,
  // appended at the end of this function (see "ZONE: CONFIRMATION"
  // below) — they're Tier-3 exploration/scenario tooling (§3 of the IA
  // redesign proposal), not Structure & Positioning. renderSimRangeRow
  // stays defined here since the Spot/IV sliders further down (still
  // inside `if(strats.length)`) are its only remaining call site.
  const strats=d.strategies||[];

  // renderSimRangeRow() hoisted out of the (formerly) strategies-gated
  // Institutional F&O Simulator block below, since other callers
  // (previously the Vol/OI Velocity slider, now just the Spot/IV sliders
  // further down) need it before that `if(strats.length)` block runs.
  // This is the single definition; the Spot/IV sliders further down
  // (still inside `if(strats.length)`) are its only remaining caller —
  // the Vol/OI Velocity slider that used to reuse it here moved into the
  // Vol/OI Velocity modal itself (DashboardPro.html's
  // #vol-oi-velocity-modal, static markup) so it lives alongside the
  // full block-detection grid it actually controls, rather than sitting
  // on the always-visible dashboard card as a second, easy-to-miss
  // control duplicating what the header's click target now opens.
  // _simVelOverride (the value it writes) is a plain window global
  // (dashboard.js), so moving the input element doesn't change how
  // simUpdate()/_simUpdateNow() (simulator-view.js) reads it — that
  // function already tolerates the element being absent from any given
  // template pass (falls back to this.simState.vel) for exactly this
  // kind of relocation.
  function renderSimRangeRow(cfg) {
    const raw = cfg.override != null ? parseFloat(cfg.override) : cfg.base;
    const value = cfg.clamp ? Math.min(cfg.max, Math.max(cfg.min, Math.round(raw))) : raw;
    return `
        <div class="sim-ctrl-row">
          <span class="sim-ctrl-label">${cfg.label}</span>
          <input type="range" class="sim-ctrl-slider" id="sim-${cfg.id}-slider" min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" value="${value}" oninput="${cfg.overrideVar}=parseFloat(this.value);app.simulator.gexScenarioDirty=true;simUpdate()">
          <span class="sim-ctrl-val" id="sim-${cfg.id}-val">${cfg.fmt(value)}</span>
        </div>`;
  }

  // Strategy Payoff / Institutional F&O Simulator markup is built here
  // (needs strats/spot/greeksData in scope) but appended to `h` later, in
  // the Confirmation zone — captured into a variable instead of an
  // immediate `h+=` so the build order can move without moving this
  // whole template literal. See "ZONE: CONFIRMATION" below.
  let stratSimulatorHtml = '';
  {
    // Build dropdown options
    if(app.strategy.selectionSymbol !== d.symbol){
      app.strategy.selectionSymbol = d.symbol || null;
      app.strategy.selectionTouched = false;
    }
    if(!app.strategy.selectionTouched){
      const decisionStrategy = String((d.decision && (d.decision.suggestedStrategy
        || (d.decision.autoStrategy && d.decision.autoStrategy.name))) || '').trim().toLowerCase();
      const recommendedIdx = decisionStrategy
        ? strats.findIndex(s => String(s.name || '').trim().toLowerCase() === decisionStrategy)
        : -1;
      if(recommendedIdx >= 0) _selStratIdx = recommendedIdx;
    }
    if(_selStratIdx>=strats.length) _selStratIdx=0;
    const stratOpts = strats.map((s,i)=>`<option value="${i}"${i===_selStratIdx?' selected':''}>${escapeHtml(s.name||('Strategy '+(i+1)))}</option>`).join('');

    // == INSTITUTIONAL F&O SIMULATOR SECTION ==
  // Always inject it - uses live greeks data + simulation sliders
  {
    const simCtx = d.ctx || {};
    const greeksData = d.greeks || [];
    // Prefer the per-expiry fields (d.spot/d.atm/d.atmIV), which reflect
    // whichever expiry this connection is resolved to — d.ctx is a static
    // top-level payload field that never changes with the expiry, so
    // reading it here pinned the whole simulator to whatever expiry loaded
    // first.
    const spot = d.spot || simCtx.spot || 0;
    const atmStrike = d.atm || simCtx.atm || 0;
    const step = greeksData.length > 1 ? (greeksData[1].strike - greeksData[0].strike) : 50;
    // computeNetGEX/computeGammaFlip (metrics.js, IA redesign step 6) —
    // greeksData is d.greeks unfiltered (Live, Whole-Chain scope, same
    // as Advanced Analytics' GEX Table), used here as the simulator's
    // pre-slider baseline before simUpdate() applies the scenario
    // adjustment (see simulator-view.js's own step-6 comment).
    const totalGEX = computeNetGEX(greeksData);
    const flipRow = computeGammaFlip(greeksData, atmStrike);
    const flipStrike = flipRow ? flipRow.strike : 0;
    const vannaMultiplier = 1.0 + Math.abs(totalGEX) / 30;

    // Scenario Controls — single source of truth per slider (id, range,
    // which window-global override var it writes to, and how its value is
    // formatted). Every row is generated from renderSimRangeRow() below
    // instead of being hand-typed three times, so a control that gets
    // added/removed can't drift out of sync with its siblings — e.g. this
    // is what let the Vol/OI Velocity row get dropped from the markup
    // previously while sim-vel-val/sim-vel-slider were still expected
    // elsewhere in panels-views.js.
    const simRangeControls = [
      { id: 'spot', label: window.dashboardInstrumentMode === 'currency' ? 'Futures Price' : 'Spot Price',
        min: Math.round(spot*0.97), max: Math.round(spot*1.03), step: step,
        override: _simSpotOverride, overrideVar: '_simSpotOverride',
        base: spot, clamp: true, fmt: v => fmtI(Math.round(v)) },
      { id: 'iv', label: 'IV (%)',
        min: 8, max: 50, step: 0.5,
        override: _simIvOverride, overrideVar: '_simIvOverride',
        base: d.atmIV || simCtx.baseIv || 15, fmt: v => fmtN(v, 1) },
    ];

  stratSimulatorHtml+=`<div class="strategy-simulator-grid" style="display:grid;grid-template-columns:${strats.length?'1fr 1fr':'1fr'};gap:16px;margin-bottom:18px;align-items:stretch;">

    ${strats.length ? `
    <!-- LEFT: Strategy Payoff -->
    <div id="sec-strats" class="section-card sc-amber" style="min-width:0;min-height:0;overflow:hidden;display:flex;flex-direction:column;">

      <div class="section-header strat-focus-header" role="button" tabindex="0"
           aria-label="Open Strategy Payoff full view"
           onclick="if(!event.target.closest('button,select,input'))openStratPayoffModal()"
           onkeydown="if((event.key==='Enter'||event.key===' ')&&!event.target.closest('button,select,input')){event.preventDefault();openStratPayoffModal();}">
        <span class="section-title"><span class="section-icon">🎯</span>Strategy Payoff</span>
        <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
      </div>

      <!-- Dropdowns row -->
      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <select id="strat-select" onchange="onStrategyPicked(this.value)" style="
          flex:1;padding:10px 14px;font-size:13px;font-weight:600;
          background:var(--bg2);color:var(--txt);
          border:1px solid var(--border);border-radius:8px;
          font-family:var(--sans);cursor:pointer;outline:none;
          appearance:none;-webkit-appearance:none;
          background-image:url('data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'12\\' height=\\'8\\' viewBox=\\'0 0 12 8\\'><path d=\\'M1 1l5 5 5-5\\' stroke=\\'%23868E96\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'></path></svg>');
          background-repeat:no-repeat;background-position:right 12px center;padding-right:34px;
        ">${stratOpts}</select>
        <select id="strat-strike-select" onchange="_selStrike=this.value?parseFloat(this.value):null;renderStratPayoff()" style="
          flex:1;padding:10px 14px;font-size:13px;font-weight:600;
          background:var(--bg2);color:var(--txt);
          border:1px solid var(--border);border-radius:8px;
          font-family:var(--sans);cursor:pointer;outline:none;
          appearance:none;-webkit-appearance:none;
          background-image:url('data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'12\\' height=\\'8\\' viewBox=\\'0 0 12 8\\'><path d=\\'M1 1l5 5 5-5\\' stroke=\\'%23868E96\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'></path></svg>');
          background-repeat:no-repeat;background-position:right 12px center;padding-right:34px;
        "><option value="">ATM Strike</option></select>
      </div>

      <!-- Metric cards row -->
      <div id="strat-metrics" style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;"></div>

      <!-- Payoff chart canvas — click to expand into a full-screen popup
           (openStratPayoffModal(), see ModalManager). The modal's own
           canvas (#strat-payoff-canvas-modal) is redrawn by the same
           renderStratPayoff() pass as this one, so it's never stale. -->
      <div class="chart-expand-wrap" role="button" tabindex="0" aria-label="Expand Strategy Payoff chart" onclick="openStratPayoffChartModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openStratPayoffChartModal();}" title="Click to expand chart" style="cursor:zoom-in;background:var(--bg2);border:1px solid var(--border);border-radius:10px;padding:14px 14px 10px;position:relative;">
        <span class="chart-expand-icon" title="Expand">⤢</span>
        <canvas id="strat-payoff-canvas" role="img" aria-label="Strategy profit and loss payoff in Indian rupees by underlying price" style="width:100%;display:block;" height="280">Strategy payoff values are available in the strategy summary.</canvas>
      </div>

      <!-- Leg pills -->
      <div id="strat-legs-row" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center;"></div>

    
    </div>` : ''}

    <!-- RIGHT: Institutional F&O Simulator — paired with Strategy Payoff in
         this 2-column row instead of rendering full-width below it, so the
         two "what if"-style analysis cards (payoff scenario vs. dealer
         positioning scenario) sit side by side. The GEX chart is also
         click-to-expand (openSimGexModal()), same treatment as the payoff
         chart to its left. -->
    <div id="sec-simulator" class="sim-wrap sim-amber" style="min-width:0;min-height:0;display:flex;flex-direction:column;">

      <div class="sim-header sim-focus-header" role="button" tabindex="0"
           aria-label="Open Scenario — Institutional F&O Simulator full view"
           onclick="if(!event.target.closest('button,select,input'))openSimulatorFocusModal()"
           onkeydown="if((event.key==='Enter'||event.key===' ')&&!event.target.closest('button,select,input')){event.preventDefault();openSimulatorFocusModal();}">
        <div class="sim-title">Scenario — Institutional F&amp;O Simulator</div>
        <span class="sim-header-actions">
          <button type="button" class="btn btn-sm" onclick="event.stopPropagation();resetScenario()" aria-label="Reset scenario inputs to current live references" title="Reset scenario inputs only; live data is not reloaded">Reset to Live</button>
          <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
        </span>
      </div>
      <div class="sim-body" style="padding:10px 14px;">

        <!-- GEX Chart — IA redesign step 2: "Scenario-Adjusted" scope tag,
             since this chart's netGEX is multiplied by the IV-ratio/vanna
             adjustment driven by the sliders above (see simUpdate()'s
             ivRatio/vannaAdj math in simulator-view.js), not the live
             totalGEX the Greeks Alerts card and GEX Table both show —
             same scope note as chain-greeks.js's buildGreeksAlertsHtml. -->
        <div class="sim-chart-area chart-expand-wrap" role="button" tabindex="0" aria-label="Expand simulated Net GEX chart" onclick="openSimGexModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openSimGexModal();}" title="Click to expand" style="cursor:zoom-in;padding-bottom:12px;position:relative;" id="sim-chart-container">
          <span class="chart-expand-icon" title="Expand">⤢</span>
          <div class="sim-chart-label"><span id="sim-gex-title">Live Net GEX Profile ($B)</span> &#8593; <span id="sim-gex-scope" style="text-transform:none;font-weight:500;color:var(--text-tertiary);letter-spacing:0;font-size:10px;">(Live Baseline)</span></div>
          <canvas id="sim-gex-canvas" role="img" aria-label="Scenario-adjusted net gamma exposure by strike" height="180">Scenario gamma values are available in the surrounding scenario analysis.</canvas>
          <div class="sim-annot" id="sim-annot"></div>
        </div>

        <!-- Dealer Regime bar — Dealer Bias dropdown sits at the right end
             of this same line (after the regime value), since it's the
             control that drives this readout. -->
        <div class="sim-regime-bar" id="sim-regime-bar">
          <span class="sim-regime-label" id="sim-regime-label">Live Dealer Regime</span>
          <div class="sim-regime-track" id="sim-regime-track"><div class="sim-regime-needle" id="sim-regime-needle" style="left:50%;"></div></div>
          <span class="sim-regime-val" id="sim-regime-val">Balanced</span>
          <select class="sim-dealer-sel" id="sim-dealer-sel" onchange="_simDealerOverride=this.value;app.simulator.gexScenarioDirty=true;simUpdate()" style="flex:none;flex-shrink:0;margin-left:8px;width:12ch;max-width:12ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            <option value="0"${_simDealerOverride===null||_simDealerOverride==='0'?' selected':''}>Auto</option>
            <option value="1"${_simDealerOverride==='1'?' selected':''}>Long Gamma</option>
            <option value="-1"${_simDealerOverride==='-1'?' selected':''}>Short Gamma</option>
            <option value="0.5"${_simDealerOverride==='0.5'?' selected':''}>Mild Long</option>
            <option value="-0.5"${_simDealerOverride==='-0.5'?' selected':''}>Mild Short</option>
          </select>
        </div>

        <!-- Stats row -->
        <div class="sim-stats-row">
          <div class="sim-stat">
            <div class="sim-stat-label" id="sim-stat-gex-label">Live Net GEX ($B)</div>
            <div class="sim-stat-val" id="sim-stat-gex" style="color:${totalGEX>=0?'var(--blue)':'var(--red)'};">${fmtN(totalGEX,2)}</div>
            <div class="sim-stat-sub">${totalGEX>=0?'Scenario: long gamma (dampens)':'Scenario: short gamma (amplifies)'}</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label">Scenario Vanna Multiplier</div>
            <div class="sim-stat-val" id="sim-stat-vanna" style="color:var(--amber);">${fmtN(vannaMultiplier,2)}</div>
            <div class="sim-stat-sub">IV-flow amplifier</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label" id="sim-stat-flip-label">Live Gamma Flip</div>
            <div class="sim-stat-val" id="sim-stat-flip" style="color:var(--red);">${flipStrike?fmtI(flipStrike):'--'}</div>
            <div class="sim-stat-sub">Short &rarr; Long GEX</div>
          </div>
        </div>

        <!-- Simulation Controls -->
        <div style="font-size:9px;font-weight:600;color:var(--txt3);text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px;">Scenario Inputs · Live references remain unchanged</div>
        <div class="sim-controls" style="grid-template-columns:1fr;">
          ${simRangeControls.map(renderSimRangeRow).join('')}
        </div>

      </div>

    </div>

  </div>

  `;
  }
  }

  h += '</section>';

  // ── ZONE: CAPITAL FLOW ──
  // Left owns capital/OI flow. Right stacks participant cash flow with
  // Vol/OI Velocity and its derived high-ratio summary. Keeping #sdt-panel
  // separate preserves its interactive subtree across live refreshes.
  h += `<section id="workspace-flow" class="dashboard-workspace" data-dashboard-workspace="flow"${workspaceVisible('flow')?'':' hidden'}><div id="oi-flow-section">

  <div id="zone-capital-flow" class="zone-divider zone-divider--primary"><span class="zone-divider-title">Participation Evidence</span><span class="zone-divider-subtitle">Institutional activity and unusual option turnover</span></div>
  <div class="capital-flow-story">
    <div class="capital-flow-support-grid" aria-label="Supporting flow evidence">
      ${buildFiiDiiSummaryCard(d)}
      <div id="sdt-panel" class="section-card sc-neutral velocity-summary-card">
        <button class="section-header nav-card-header" onclick="openVolOiVelocityModal()"
           aria-label="Open Vol/OI Velocity by Strike chart" title="Open the Vol/OI chart">
          <span class="section-title nav-card-header-label"><span class="section-icon">⚡</span>Vol/OI Velocity by Strike <span style="text-transform:none;font-weight:500;color:var(--text-tertiary);letter-spacing:0;">(Unusual Turnover)</span></span>
          <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
        </button>
        <div class="oi-flow-block-line" id="oi-flow-block-summary">Loading Vol/OI scan…</div>
        <!-- The Vol/OI Velocity slider that used to sit here has moved
             into the Vol/OI Velocity modal itself (opened by the header
             above) — see the renderSimRangeRow() comment near the top of
             this function for why. The dashboard card is now just the
             header + high-ratio readout below; dragging the velocity
             slider happens inside the modal, next to the grid it
             actually controls. -->

        <!-- The chart-expand-wrap box that used to sit here (zoom-in
             cursor, expand icon, opened the same modal on click) has been
             removed outright rather than left as an empty bordered box —
             once its click target and icon were stripped (the header
             above is now the single click target for this card), the
             leftover background/border/radius box had no content and no
             function, just a visual remnant of the old click affordance.
             The unusual-turnover summary remains directly below this header. -->

        <!-- Strike Detail table itself lives only in the Strike Detail
             Report modal now (opened via the "📄 Strike Detail Report →"
             button on the Institutional Activity Crux card below) — the
             inline collapse/expand version that used to render here was a
             duplicate and has been removed. simRenderTable() (simulator-
             view.js) still computes the rows/stats every tick and writes
             them directly into the modal's #sdt-rows/#sdt-stat-* elements;
             no inline element needed here to do so. -->
      </div>
    </div>
  </div>

  </div></section>`;

  // ── ZONE: INSTITUTIONAL (IA redesign step 1) ──
  // Who is moving the market, and where. Capital Concentration now lives
  // in Market Research; this segment keeps the institutional footprint
  // summary and participant confirmation together.
  // Institutional Activity Crux used to pair with Greeks by Moneyness in
  // this same #sec-tier2 slot for no reason tied to either card's
  // question (Greeks by Moneyness moved to Structure & Positioning
  // above). The Institutional Activity Crux and visible-range Smart Money
  // Ranking now sit together here; Market Regime moved into Advanced
  // Analytics beside its confirmation vote.
  h += `<section id="workspace-institutional" class="dashboard-workspace" data-dashboard-workspace="institutional"${workspaceVisible('institutional')?'':' hidden'}>`;
  h += '<div id="zone-institutional" class="zone-divider zone-divider--secondary"><span class="zone-divider-title">Institutional Activity</span><span class="zone-divider-subtitle">Near-ATM footprint, Smart Money, and capital concentration</span></div>';
  h += `<div class="institutional-research-grid">
    ${app.exec.buildInstitutionalActivitySummaryCard(d)}
    ${app.exec.buildCapitalConcentrationCard(d)}
    ${this.buildProbabilityHtml(d)}
  </div>`;
  h += '</section>';

  // Advanced Analytics is its own focused destination, separate from
  // validation tools such as volatility and scenario analysis.
  h += `<section id="workspace-advanced" class="dashboard-workspace" data-dashboard-workspace="advanced"${workspaceVisible('advanced')?'':' hidden'}>`;
  h += '<div id="zone-advanced-analytics" class="zone-divider zone-divider--tertiary"><span class="zone-divider-title">Advanced Analytics</span><span class="zone-divider-subtitle">Market regime, conviction and confirmation</span></div>';
  h += this.buildAdvancedAnalyticsHtml(d);
  h += '</section>';

  // ── ZONE: CONFIRMATION ──
  // Supporting evidence that validates or challenges the Decision
  // Engine's call, opened after the Tier-1 verdict rather than competing
  // with it for always-visible space (§3 of the IA redesign proposal).
  // Volatility, Scenario Analysis and the simulator remain grouped as
  // validation tools, separate from the Advanced Analytics workspace.
  h += `<section id="workspace-validation" class="dashboard-workspace" data-dashboard-workspace="validation"${workspaceVisible('validation')?'':' hidden'}>`;
  h += '<div id="zone-confirmation" class="zone-divider zone-divider--tertiary"><span class="zone-divider-title">Strategy, Risk &amp; Validation</span><span class="zone-divider-subtitle">Regime, volatility and scenario tools</span></div>';
  h += this.buildVolatilityHtml(d);
  h += this.buildScenarioAnalysisHtml(d);
  // Collapsed by default (no `open` attribute, matching Advanced Analytics'
  // own <details class="card"> right above) — closes the gap where this
  // block previously rendered as a plain, always-open <div>, undermining
  // §3's "Confirmation collapses by default" for half the zone even though
  // Advanced Analytics itself already got this right. Guarded on
  // The simulator is independent of strategy availability; only the
  // Strategy Payoff half is omitted when no strategy list exists.
  if (stratSimulatorHtml) {
    h += `<details class="card" id="strategy-simulator-card">
    <summary onclick="if(!this.parentElement.open)requestAnimationFrame(()=>app.ui.scrollExpandedCardIntoView(this.parentElement))">
      <div class="card-head"><span class="ic">🧪</span>${strats.length?'Strategy Payoff &amp; ':''}Institutional F&amp;O Simulator<span class="fill"></span></div>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      ${stratSimulatorHtml}
    </div>
  </details>`;
  }
  h += '</section>';
  h += '<div id="decision-detail-dock" class="market-bottom-detail"></div>';


  // Risk Dashboard (Trade grade / IV regime / Trap warning / key levels)
  // used to be its own standalone section-card here. Removed — that
  // content now folds into the Tier-1 verdict card's second row (see
  // renderDecisionBoxHtml in chain-template.js), so it's seen immediately
  // instead of requiring a scroll past OI Flow/IV Surface/Simulator to
  // reach it. keyLevels (R1/S1/R2/S2) still lives in the Decision Detail
  // collapsible's S&R Levels grid, unchanged.



  // Detach the chart canvases before the full rebuild so their last-drawn
  // frame stays on screen instead of flashing blank while charts redraw.
  const _oldPayoffCanvas = document.getElementById('strat-payoff-canvas');
  const _oldGexCanvas = document.getElementById('sim-gex-canvas');

  // ── FLICKER FIX: preserve the whole Strategy Payoff / Institutional
  // Simulator / Greeks-by-Moneyness subtrees across live ticks ──
  // Every WS tick runs this full rebuild, which was destroying and
  // recreating ALL of their DOM every time — 4 range sliders, 2 <select>
  // dropdowns, and the vol-grid/strike-table, not just the two canvases
  // handled above. That churn is what read as "heavy flicker" on these
  // two sections specifically (native form controls repaint far more
  // noticeably than plain text does). Their actual numbers are already
  // refreshed afterward by renderStratPayoff()/simInit() without touching
  // these nodes, so it's safe to keep the old nodes as-is whenever the
  // strategy list itself hasn't structurally changed (same names/count) —
  // only rebuild them fresh when the strategy list actually changes.
  const dashEl = $i('dashboard');
  const _stratsSig = (d.strategies||[]).map(s=>s.name||'').join('|');
  const _keepInteractiveSubtrees = dashEl && dashEl.dataset.stratsSig === _stratsSig;
  const _oldStratsSection    = _keepInteractiveSubtrees ? document.getElementById('sec-strats') : null;
  const _oldGreeksMoneySect  = _keepInteractiveSubtrees ? document.getElementById('sec-greeks-moneyness') : null;
  const _oldSimSection       = _keepInteractiveSubtrees ? document.getElementById('sec-simulator') : null;
  const _oldSimDetailSection = _keepInteractiveSubtrees ? document.getElementById('sdt-panel') : null;

  // The dense Option Chain block is never part of the `h` string above (it
  // only contains a `#chain-anchor` placeholder for it) — it's always the
  // same persistent DOM node, moved into place after every rebuild rather
  // than rebuilt, so its scroll position, click-to-reveal state, and live
  // data binding survive full rebuilds unconditionally (not just when the
  // strategy list is unchanged).
  const _chainSection    = document.getElementById('sec-chain');

  const _prevScrollY = window.scrollY;
  // Full rebuild replaces the chain table too, which would otherwise reset
  // its internal scroll on every live tick — capture it first so it can be
  // restored below unless we're deliberately re-centering on ATM.
  const _prevChainEl = $i('chain-scroll');
  const _prevChainScrollTop = _prevChainEl ? _prevChainEl.scrollTop : null;

  if (this._decisionDetailPending
      || (typeof isCardClickPending === 'function'
          && (isCardClickPending('chainSummary')
              || isCardClickPending('greeksMoneyness')
              || isCardClickPending('fiiDiiSummary')
              || isCardClickPending('instActivity')))) {
    setTimeout(() => this.renderDashboard(d), 60);
    return;
  }
  
  $i('dashboard').innerHTML = h;
  // Analytics opens on institutional positioning, then participant flow,
  // before the deeper validation workspace.
  const institutionalWorkspace = document.getElementById('workspace-institutional');
  const flowWorkspace = document.getElementById('workspace-flow');
  if (institutionalWorkspace && flowWorkspace) institutionalWorkspace.before(flowWorkspace);
  const decisionDetail = document.getElementById('decision-detail-card');
  const decisionDetailDock = document.getElementById('decision-detail-dock');
  if (decisionDetail && decisionDetailDock) decisionDetailDock.appendChild(decisionDetail);
  if(dashEl) dashEl.dataset.stratsSig = _stratsSig;
  const initialExecWrap = document.getElementById('exec-section-wrap');
  if(initialExecWrap) initialExecWrap.dataset.lastHtml = executiveDashboardHtml;
  if (window.moveExpirySelectIntoTopBar) moveExpirySelectIntoTopBar();
  // Top-bar content (VIX pill, badges, etc.) can change its rendered
  // height on any tick, so re-measure the sticky stack after each rebuild.
  requestAnimationFrame(updateStickyOffsets);
  // Full rebuild replaces every node, which resets scroll position; put it
  // back so a live tick doesn't yank the page while someone's reading it.
  window.scrollTo(0, _prevScrollY);
  requestAnimationFrame(app.chain.sizeAndScrollChain.bind(app.chain, _prevChainScrollTop));

  // Swap the whole old subtrees back in first (covers their canvases too),
  // then fall back to the narrower canvas-only swap below for whichever
  // ones weren't preserved (e.g. the very first render, or a tick where
  // the strategy list actually changed).
  if(_oldStratsSection){
    const fresh = document.getElementById('sec-strats');
    const focusHost = document.getElementById('strategy-focus-host');
    const focusOpen = document.getElementById('strat-payoff-modal')?.classList.contains('open');
    if(focusOpen && focusHost){
      if(fresh) fresh.remove();
      focusHost.appendChild(_oldStratsSection);
    }else if(fresh && fresh.parentNode){
      fresh.parentNode.replaceChild(_oldStratsSection, fresh);
    }
  }
  if(_oldGreeksMoneySect){
    const fresh = document.getElementById('sec-greeks-moneyness');
    if(fresh && fresh.parentNode) fresh.parentNode.replaceChild(_oldGreeksMoneySect, fresh);
  }
  if(_oldSimSection){
    const fresh = document.getElementById('sec-simulator');
    const focusHost = document.getElementById('simulator-focus-host');
    const focusOpen = document.getElementById('simulator-focus-modal')?.classList.contains('open');
    if(focusOpen && focusHost){
      if(fresh) fresh.remove();
      focusHost.appendChild(_oldSimSection);
    }else if(fresh && fresh.parentNode){
      fresh.parentNode.replaceChild(_oldSimSection, fresh);
    }
  }
  if(_oldSimDetailSection){
    const fresh = document.getElementById('sdt-panel');
    if(fresh && fresh.parentNode) fresh.parentNode.replaceChild(_oldSimDetailSection, fresh);
  }

  // Drop the dense Option Chain block into the anchor point between
  // Decision/Executive boxes and OI Flow. Runs on every full rebuild
  // (not gated by _keepInteractiveSubtrees) since the chain block isn't
  // regenerated by this template at all — only relocated.
  // _chainRightPanel already lives INSIDE _chainSection — it's the second
  // Dashboard-local layout only; the dedicated Option Chain owns its own
  // DashboardPro.html). It used to also be independently re-inserted as a
  // sibling of _chainSection right after moving _chainSection itself,
  // which (a) pulled it out of the 1fr/220px grid it belongs in, making it
  // render as a detached-looking floating box instead of sitting next to
  // the table, and (b) on the following render could hand insertBefore a
  // node whose new position was already inside its own subtree, throwing
  // "the new child element contains the parent" and aborting the entire
  // render (visible as the loader/error screen appearing over stale data).
  // Moving _chainSection alone already carries rightPanel along with it,
  // so the separate move is unnecessary as well as unsafe — removed.
  const _chainAnchor = document.getElementById('chain-anchor');
  if(_chainAnchor && _chainSection && !_chainSection.contains(_chainAnchor)){
    _chainAnchor.parentNode.insertBefore(_chainSection, _chainAnchor);
    _chainAnchor.remove();
  } else if(_chainAnchor){
    _chainAnchor.remove();
  }

  // Swap the freshly-created (blank) canvases out for the old ones so
  // there's no visible flash; renderStratPayoff()/simUpdate() redraw onto
  // them normally a moment later. (No-ops when the whole-subtree swap
  // above already restored them.)
  if(_oldPayoffCanvas){
    const freshPayoffCanvas = document.getElementById('strat-payoff-canvas');
    if(freshPayoffCanvas && freshPayoffCanvas.parentNode) freshPayoffCanvas.parentNode.replaceChild(_oldPayoffCanvas, freshPayoffCanvas);
  }
  if(_oldGexCanvas){
    const freshGexCanvas = document.getElementById('sim-gex-canvas');
    if(freshGexCanvas && freshGexCanvas.parentNode) freshGexCanvas.parentNode.replaceChild(_oldGexCanvas, freshGexCanvas);
  }
  
  // ── POST-RENDER ──
  renderVelocity(_velWin);
  if(isModalOpen('greeks-dashboard-modal')) renderGreeksGex(_grkView);
  // BUGFIX: this call was documented (see renderIvSurfaceModal's own
  // comment and openIvSurfaceModal's) as already wired into every
  // render/tick, but it was never actually added anywhere except inside
  // openIvSurfaceModal() itself — so the modal only ever painted once, at
  // the moment it was opened. Left open across a range switch, expiry
  // change, or live tick, it just kept showing whatever chain/ATM was
  // active when you clicked it. Added here (full rebuild) and in
  // _rerenderChainPanels below (incremental refresh, which is what
  // switchChainRange actually calls) so both paths keep it current
  // exactly like Greeks/GEX and OI Velocity already are.
  if(isModalOpen('iv-surface-modal')) this.renderIvSurfaceModal();
  this._bindDecisionDetailGuard();
  // Same click-guard the incremental per-tick refresh binds after each of
  // its own outerHTML swaps (see chain-renderer.js's chainSummaryEl /
  // instActivityEl blocks) — bound here too so the very first tick after
  // this full rebuild is already protected, not just ticks after the
  // first incremental swap.
  bindCardClickGuard(document.getElementById('chain-summary-card'), 'chainSummary');
  bindCardClickGuard(document.getElementById('sec-greeks-moneyness'), 'greeksMoneyness');
  bindCardClickGuard(document.getElementById('fiidii-summary-card'), 'fiiDiiSummary');
  bindCardClickGuard(document.getElementById('inst-activity-summary-card'), 'instActivity');
  setTimeout(function(){
    simInit();
    if(app.strikeDetail) app.strikeDetail.refresh();
  },50);
  _afterRenderStratPayoff();
  
  
  if(_greeksVisible){
    document.querySelectorAll('[id^="grk-row-"]').forEach(el=>{el.style.display='';});
    const icon=$i('grk-toggle-icon');
    const btn=$i('grk-toggle-btn');
    if(icon)icon.textContent='▼';
    if(btn)btn.classList.add('on');
  }
  
  updateStickyNav(d);
  
  // Update range nav expiry info
  const expDisplay = document.getElementById('expiry-display');
  const dteDisplay = document.getElementById('dte-display');
  const timeDisplay = document.getElementById('time-display');
  if(expDisplay) expDisplay.textContent = d.expiry || '--';
  if(dteDisplay) dteDisplay.textContent = '· ' + (d.dte||0) + 'd';
  if(timeDisplay) timeDisplay.textContent = d.refreshTime || '--';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if(window.updateGreeksMoneynessChart) window.updateGreeksMoneynessChart(d, true);
    if(window.resizeGreeksMoneynessChart) window.resizeGreeksMoneynessChart('greeksChart');
    // Scenario P&L bar chart (scenario-analysis-view.js) — same
    // full-rebuild hook as Greeks by Moneyness above, `force:true` since
    // this is a fresh canvas from the full-page renderDashboard() pass.
    if(window.updateScenarioPnlChart) window.updateScenarioPnlChart(d, true);
    // Card is collapsed <details> by default, so also (re)bind the
    // open-toggle resize listener — a fresh canvas from this full rebuild
    // has no listener attached yet, and without it the chart stays stuck
    // at whatever 0×0 box it first measured while the card was closed.
    if(window.bindScenarioPnlChartToggle) window.bindScenarioPnlChartToggle();
  }));
  if(typeof app !== 'undefined' && app.ui && typeof app.ui.restoreAfterInitialRender === 'function'){
    app.ui.restoreAfterInitialRender();
  }
};

ChainView.prototype.sizeAndScrollChain = function(prevScrollTop) {
  const wrap=$i('chain-scroll');
  if(!wrap)return;
  const thead=wrap.querySelector('thead');
  const sampleRow=wrap.querySelector('tbody tr');
  if(sampleRow){
    const rowH=sampleRow.getBoundingClientRect().height||32;
    const theadH=thead?thead.getBoundingClientRect().height:0;
    // Viewport always shows 7 strike-rows regardless of which ATM range
    // (±5/±7/±10/All etc.) is currently selected in the range filter — the
    // range only controls how many total strikes get loaded into the
    // scrollable list; this fixed height is what makes the rest scrollable
    // by sliding up/down within the box instead of growing the page.
    wrap.style.maxHeight=Math.round(theadH+rowH*7)+'px';
  }
  if(_centerChainOnATM){
    const atmRow=$i('chain-row-atm');
    if(atmRow){
      const target=atmRow.offsetTop-(wrap.clientHeight/2)+(atmRow.clientHeight/2);
      wrap.scrollTop=Math.max(target,0);
    }
    _centerChainOnATM=false;
  }else if(prevScrollTop!=null){
    wrap.scrollTop=prevScrollTop;
  }
};
