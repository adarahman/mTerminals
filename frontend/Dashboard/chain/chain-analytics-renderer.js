// Option-chain velocity, IV surface and secondary analytics rendering.

const _chainLedgerScrollState = { top: 0, left: 0, activeUntil: 0 };

function _bindChainLedgerScrollGuard(card) {
  const scroll = card && card.querySelector('.oc-native-scroll');
  if(!scroll || scroll.dataset.scrollGuardBound === '1') return scroll;
  scroll.dataset.scrollGuardBound = '1';
  let saveScrollTimer = 0;
  scroll.addEventListener('scroll', () => {
    _chainLedgerScrollState.top = scroll.scrollTop;
    _chainLedgerScrollState.left = scroll.scrollLeft;
    // Trackpad momentum produces several events after the fingers lift.
    // Keep the live-tick renderer away until that gesture has settled.
    _chainLedgerScrollState.activeUntil = Date.now() + 1200;
    if (typeof app !== 'undefined' && app.modal) app.modal._optionChainScrollTop = scroll.scrollTop;
    if (typeof saveDashboardUiState === 'function') {
      clearTimeout(saveScrollTimer);
      saveScrollTimer = setTimeout(() => {
        saveDashboardUiState({ optionChainScrollTop: scroll.scrollTop });
      }, 150);
    }
  }, { passive: true });
  return scroll;
}

function _patchExpandedLedgerRows(currentTable, freshTable) {
  if(!currentTable || !freshTable) return;
  const currentTbody = currentTable.querySelector('tbody');
  const freshRows = Array.from(freshTable.querySelectorAll('tbody tr'));
  if(!currentTbody) return;
  const currentByStrike = new Map(
    Array.from(currentTbody.querySelectorAll('tr[data-strike]'))
      .map((row) => [String(row.dataset.strike), row])
  );
  const nextRows = [];
  freshRows.forEach((freshRow) => {
    const strikeKey = String(freshRow.dataset.strike || '');
    const existing = strikeKey ? currentByStrike.get(strikeKey) : null;
    if (!existing) {
      nextRows.push(freshRow.cloneNode(true));
      return;
    }
    const wasFocused = existing.classList.contains('focused');
    // Preserve each physical row/cell so the modal's scroll target remains
    // stable; update only the live contents and presentation attributes.
    existing.className = freshRow.className + (wasFocused ? ' focused' : '');
    existing.hidden = freshRow.hidden;
    if (existing.cells.length === freshRow.cells.length) {
      Array.from(existing.cells).forEach((cell, cellIndex) => {
        const freshCell = freshRow.cells[cellIndex];
        if(!freshCell) return;
        if(cell.innerHTML !== freshCell.innerHTML) cell.innerHTML = freshCell.innerHTML;
        cell.className = freshCell.className;
        const style = freshCell.getAttribute('style');
        if(style == null) cell.removeAttribute('style'); else cell.setAttribute('style', style);
        const title = freshCell.getAttribute('title');
        if(title == null) cell.removeAttribute('title'); else cell.setAttribute('title', title);
      });
    } else {
      existing.innerHTML = freshRow.innerHTML;
    }
    nextRows.push(existing);
  });
  const currentOrder = Array.from(currentTbody.children);
  const sameOrder = currentOrder.length === nextRows.length
    && currentOrder.every((node, idx) => node === nextRows[idx]);
  if (!sameOrder) {
    currentTbody.replaceChildren(...nextRows);
  }
}

ChainView.prototype.renderVelocity = function(win) {
  const el=$i('vel-content');if(!el||!_data)return;
  const vel=_data.oiVelocity;
  if(!vel||!vel.length){el.innerHTML='<div style="font-size:12px;color:var(--txt3);padding:8px 0;">No OI velocity data.</div>';return;}
  const block=vel.find(b=>b.window===win)||vel[0];
  const chainStrikes=new Set(getFilteredChain(_data).map(c=>c.strike));
  const rows=(block.rows||[]).filter(r=>chainStrikes.size===0||chainStrikes.has(r.strike));
  if(!rows.length){el.innerHTML=`<div style="font-size:12px;color:var(--txt3);padding:8px 0;">No data for ${win}-min window.</div>`;return;}
  const maxAbs=Math.max(...rows.map(r=>Math.max(Math.abs(r.ceDOI||0),Math.abs(r.peDOI||0))),1);
  const atm=activeAtm(_data);
  let h=`<table class="t"><thead><tr>
    <th style="text-align:center;width:62px;">Strike</th>
    <th style="width:56px;">CE now</th><th style="width:90px;">CE ΔOI</th><th style="width:44px;">CE LTP</th>
    <th style="width:56px;">PE now</th><th style="width:90px;">PE ΔOI</th><th style="width:44px;">PE LTP</th>
    <th style="text-align:left;width:96px;">Signal</th>
  </tr></thead><tbody>`;
  rows.forEach(r=>{
    const ia=r.strike===atm;const sc=ia?' atm-sc':'sc';
    function velDOICell(v,maxAbs){
      const pct=maxAbs>0?Math.min(Math.abs(v)/maxAbs*24,24):0;
      const bar=v>=0?`<div style="width:${pct.toFixed(0)}px;background:var(--green);border-radius:2px;height:8px;display:inline-block;flex-shrink:1;max-width:24px;"></div>`:`<div style="width:${pct.toFixed(0)}px;background:var(--red);border-radius:2px;height:8px;display:inline-block;flex-shrink:1;max-width:24px;"></div>`;
      return `<div style="display:flex;align-items:center;gap:4px;justify-content:flex-end;overflow:hidden;min-width:0;">${bar}<span style="color:${sClr(v)};font-size:10px;font-family:var(--mono);white-space:nowrap;flex-shrink:0;">${v>=0?'+':''}${fmtK(v)}</span></div>`;
    }
    h+=`<tr>
      <td class="${sc}">${fmtI(r.strike)}${ia?' ★':''}</td>
      <td style="font-size:10px;color:var(--txt2);">${fmtK(r.ceNow)}</td>
      <td>${velDOICell(r.ceDOI,maxAbs)}</td>
      <td style="font-weight:600;font-family:var(--mono);">${fmtN(r.ceLTP,1)}</td>
      <td style="font-size:10px;color:var(--txt2);">${fmtK(r.peNow)}</td>
      <td>${velDOICell(r.peDOI,maxAbs)}</td>
      <td style="font-weight:600;font-family:var(--mono);">${fmtN(r.peLTP,1)}</td>
      <td style="text-align:left;"><span class="sp sp-n">${r.signal||'—'}</span></td>
    </tr>`;
  });
  const netCE=rows.reduce((s,r)=>s+(r.ceDOI||0),0);
  const netPE=rows.reduce((s,r)=>s+(r.peDOI||0),0);
  h+=`</tbody></table>
    <div class="section-footer">
      <span>CE builds: <strong style="color:var(--red);">${rows.filter(r=>r.ceDOI>0).length}/${rows.length}</strong></span>
      <span>PE builds: <strong style="color:var(--green);">${rows.filter(r=>r.peDOI>0).length}/${rows.length}</strong></span>
      <span>Net CE ΔOI: <strong style="color:${sClr(netCE)}">${netCE>=0?'+':''}${fmtK(netCE)}</strong></span>
      <span>Net PE ΔOI: <strong style="color:${sClr(netPE)}">${netPE>=0?'+':''}${fmtK(netPE)}</strong></span>
      <span>Window: <strong>${win} min</strong></span>
    </div>`;
  el.innerHTML=h;
};

  // Writes the full IV surface (buildIvSurfaceHtml above) into the modal's
  // static content div. Reads _data itself (same pattern as
  // renderGreeksGex(view) below) so it can be called with no args from
  // renderDashboard's post-render block, live ticks, and expiry switches.
ChainView.prototype.renderIvSurfaceModal = function() {
  const el = $i('iv-surface-content');
  if(!el || !_data) return;
  const currentRows = el.querySelector('.iv-surface-rows');
  const scrollTop = currentRows ? currentRows.scrollTop : 0;
  const scrollLeft = currentRows ? currentRows.scrollLeft : 0;
  const chain = getFilteredChain(_data);
  const atm = activeAtm(_data);
  el.innerHTML = this.buildIvSurfaceHtml(_data, chain, atm);
  const refreshedRows = el.querySelector('.iv-surface-rows');
  if(refreshedRows){
    refreshedRows.scrollTop = scrollTop;
    refreshedRows.scrollLeft = scrollLeft;
  }
};

  ChainView.prototype.onExpiryChange = function(selectedExpiry) {
  if (window.dashboardInstrumentMode === 'currency' && window.currencyRates) {
    window.currencyRates.selectExpiry(selectedExpiry);
    return;
  }
  if(!_data || !selectedExpiry) {
    return;
  }
  const activeExpiry = _data.expiry || '';
  const _same = activeExpiry && (
    selectedExpiry === activeExpiry
    || (typeof parseExpiryDate === "function" && parseExpiryDate(selectedExpiry) === parseExpiryDate(activeExpiry))
  );
  if(_same) return; // already showing this expiry, nothing to do

  const sel = (typeof getExpirySelectNode === 'function') ? getExpirySelectNode() : null;
  if (sel) {
    sel.value = selectedExpiry;
    sel.dataset.pendingExpiry = selectedExpiry;
    sel.dataset.pendingExpiryTime = Date.now().toString();
  }

  if (typeof savePersistedMapEntry === 'function') {
    savePersistedMapEntry('dashboard.equityExpiries', _data.symbol, selectedExpiry);
  }
  const base = (_wsUrl || '').split('?')[0];
  const params = new URLSearchParams((_wsUrl || '').split('?')[1] || '');
  params.set('expiry', selectedExpiry);
  const newUrl = `${base}?${params.toString()}`;
  if (window.eventBus) window.eventBus.emit('expiry:change', { expiry: selectedExpiry });
  connectWebSocket(newUrl);
};

function _replaceSnapshotCard(targetCard, html, selector = null) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const freshCard = selector
    ? template.content.querySelector(selector)
    : template.content.firstElementChild;
  if (freshCard) targetCard.replaceWith(freshCard);
  return Boolean(freshCard);
}

function patchChainSummaryHeadlines(card, chain) {
  if (!card) return;
  const totals = computeRangeChainTotals(chain);
  const pcr = Number(totals.pcr) || 0;
  const netOi = (Number(totals.totalPe) || 0) - (Number(totals.totalCe) || 0);
  const positioningLabel = pcr > 1.05 ? 'Put-heavy' : pcr < 0.95 ? 'Call-heavy' : 'Balanced';
  const positioningClass = pcr > 1.05 ? 'bull' : pcr < 0.95 ? 'bear' : 'neutral';
  const hasOi = chain.some((row) => row.ceOI != null || row.peOI != null);
  const hasOiChange = chain.some((row) => row.ceChgOI != null || row.peChgOI != null);
  const totalCeChange = hasOiChange ? chain.reduce((sum, row) => sum + (row.ceChgOI || 0), 0) : null;
  const totalPeChange = hasOiChange ? chain.reduce((sum, row) => sum + (row.peChgOI || 0), 0) : null;
  const netChgOi = hasOiChange ? totalPeChange - totalCeChange : null;
  const previousPcr = hasOiChange
    ? (totals.totalPe - totalPeChange) / ((totals.totalCe - totalCeChange) || 1)
    : null;
  const pcrChange = hasOiChange ? pcr - previousPcr : null;

  const oiSummaryCard = card.querySelector('.oi-snap-card.pos');
  const hadOiData = !(oiSummaryCard?.classList.contains('oi-snap-card--empty') ?? false);
  if (oiSummaryCard && hadOiData !== hasOi && _data) {
    _replaceSnapshotCard(oiSummaryCard, app.chain.buildChainSummaryHtml(_data), '.oi-snap-card.pos');
  } else {
    const pcrEl = card.querySelector('[data-live-chain-pcr]');
    if (pcrEl) pcrEl.textContent = fmtN(pcr, 2);
    const pcrWrap = card.querySelector('.oi-snap-head-range-pcr');
    if (pcrWrap) pcrWrap.setAttribute('aria-label', `Range PCR ${fmtN(pcr, 2)}, ${positioningLabel}`);
    const positionEl = card.querySelector('[data-live-chain-position]');
    if (positionEl) {
      positionEl.textContent = positioningLabel;
      positionEl.className = `oi-snap-positioning ${positioningClass}`;
    }

    const netOiEl = card.querySelector('[data-live-chain-net-oi]');
    if (netOiEl) {
      netOiEl.textContent = hasOi ? `${netOi > 0 ? '+' : ''}${fmtCrLK(netOi)}` : '—';
      netOiEl.style.color = hasOi ? signColor(netOi) : 'var(--text-tertiary)';
    }
  }
  const pcrChangeEl = card.querySelector('[data-live-chain-pcr-change]');
  if (pcrChangeEl) {
    pcrChangeEl.textContent = pcrChange == null
      ? '—'
      : `${pcrChange > 0 ? '+' : pcrChange < 0 ? '−' : ''}${fmtN(Math.abs(pcrChange), 3)}`;
    const pcrChangeWrap = card.querySelector('.oi-snap-head-pcr-change');
    if (pcrChangeWrap) pcrChangeWrap.setAttribute('aria-label', `PCR change ${pcrChangeEl.textContent}`);
  }
  const netChgOiEl = card.querySelector('[data-live-chain-net-chg-oi]');
  if (netChgOiEl) {
    netChgOiEl.textContent = hasOiChange
      ? `${netChgOi > 0 ? '+' : ''}${fmtCrLK(netChgOi)}`
      : 'Unavailable';
    netChgOiEl.style.color = hasOiChange ? signColor(netChgOi) : 'var(--text-tertiary)';
  }

  const capitalCard = card.querySelector('.capital-flow-snap');
  const capital = app.oiFlow.getCapitalFlowSnapshotSummary(chain, _data);
  const hadCapitalData = capitalCard?.dataset.capitalFlowAvailable === 'true';
  if (capitalCard && hadCapitalData !== capital.hasData) {
    _replaceSnapshotCard(
      capitalCard,
      app.oiFlow.buildCapitalFlowSnapshotHtml(
        chain, _data, Boolean(window._marketDisclosureState?.oiSummary),
      ),
    );
    return;
  }
  if (capitalCard) {
    const capitalValue = capitalCard.querySelector('[data-live-capital-flow]');
    if (capitalValue) {
      const amount = Math.abs(capital.netFlow);
      const sign = capital.netFlow > 0 ? '+' : capital.netFlow < 0 ? '−' : '';
      let formatted = '—';
      if (capital.netFlow != null && Number.isFinite(capital.netFlow)) {
        formatted = amount >= 1e12 ? `${sign}₹${(amount / 1e12).toFixed(2)} lakh Cr`
          : amount >= 1e7 ? `${sign}₹${(amount / 1e7).toFixed(2)}Cr`
          : amount >= 1e5 ? `${sign}₹${(amount / 1e5).toFixed(1)}L`
          : amount >= 1e3 ? `${sign}₹${(amount / 1e3).toFixed(1)}K`
          : `${sign}₹${Math.round(amount)}`;
      }
      capitalValue.textContent = capital.hasData ? formatted : 'Unavailable';
      capitalValue.style.color = !capital.hasData ? 'var(--text-tertiary)'
        : capital.netFlow > 0 ? 'var(--pos)'
        : capital.netFlow < 0 ? 'var(--neg)' : 'var(--text-primary)';
    }
    capitalCard.className = `oi-snap-card capital-flow-snap ${capital.tone}${capital.hasData ? '' : ' oi-snap-card--empty'}`;
    capitalCard.dataset.capitalFlowAvailable = String(capital.hasData);
    capitalCard.querySelectorAll('.oi-snap-title, .oi-snap-head-net').forEach((el) => {
      el.title = capital.flowScopeTitle;
    });
  }
  card.querySelectorAll('.oi-snap-card[open]').forEach(_refreshOpenedSnapshotCard);
}

ChainView.prototype._rerenderChainPanels = function() {
  // Commodity mode uses the same summary card and modal ledger as equities.
  // Reconcile the shared payload from the commodity adapter before any
  // incremental panel work, so an equity tick or callback cannot repaint
  // crude oil with the last NIFTY snapshot.
  if (window.dashboardInstrumentMode === 'commodity'
      && window.commodityPrices
      && typeof window.commodityPrices._toSharedDashboardData === 'function') {
    const sharedCommodity = window.commodityPrices._toSharedDashboardData();
    if (typeof app !== 'undefined' && app.data && typeof app.data.setProjectedData === 'function') {
      app.data.setProjectedData(sharedCommodity, 'commodity');
    } else {
      _data = sharedCommodity;
    }
  }
  if(!_data) return;
  if(app.modal && typeof app.modal._updateOptionChainContext === 'function') app.modal._updateOptionChainContext();

  // Market Pulse is a compact read of live price, flow, PCR and confirmation
  // data, so keep it on the same tick cadence as the Option Snapshot.
  patchOuterHtmlIfChanged('market-pulse', () => app.chain.buildMarketPulseHtml(_data));

  const chain          = getFilteredChain(_data);
  const atm            = activeAtm(_data);
  // getVisibleRangeGreeks (metrics.js, IA redesign step 6) — same
  // visible-range filter as renderDashboard's `greeks`.
  const greeks         = getVisibleRangeGreeks(_data, chain);
  const greeksByStrike = new Map();
  greeks.forEach(row=>{ if(!greeksByStrike.has(row.strike)) greeksByStrike.set(row.strike,row); });
  const velBlock       = (_data.oiVelocity||[]).find(b=>b.window===_velWin)||(_data.oiVelocity||[])[0];
  const velByStrike    = {};
  let velMax=1;
  if(velBlock&&velBlock.rows) velBlock.rows.forEach(vr=>{
    velByStrike[vr.strike]=vr;
  });
  const oiAnnot        = (_data.decision&&_data.decision.oiAnnotations)||{};
  for(const r of chain){
    const ceVel=velByStrike[r.strike]||{};
    const ceVelocity=Math.abs(ceVel.ceDOI||0), peVelocity=Math.abs(ceVel.peDOI||0);
    if(ceVelocity>velMax) velMax=ceVelocity;
    if(peVelocity>velMax) velMax=peVelocity;
  }

  // ── 1. Chain table body ───────────────────────────────────────────────────
  const chainEl = document.getElementById('chain-body');
  if(chainEl){
    const chainWrap = $i('chain-scroll');
    const previousChainScrollTop = chainWrap ? chainWrap.scrollTop : null;
    const chainViewportKey = `${_data.symbol || ''}|${_data.expiry || ''}|${typeof _chainRange !== 'undefined' ? _chainRange : ''}`;
    const chainViewportChanged = this._lastIncrementalChainViewportKey !== undefined
      && this._lastIncrementalChainViewportKey !== chainViewportKey;
    this._lastIncrementalChainViewportKey = chainViewportKey;
    let rows='';
    chain.forEach(r=>{
      const ia=r.atm||r.strike===atm; const ac=ia?' atm':''; const acs=ia?' atm-sc':'sc';
      const g=greeksByStrike.get(r.strike)||{};
      const sk=r.strike;
      const vr=velByStrike[sk]||{};
      const ceVelDOI=vr.ceDOI!=null?vr.ceDOI:null;
      const peVelDOI=vr.peDOI!=null?vr.peDOI:null;
      const cs=combinedSignal(r.ceSignal,r.peSignal);
      const annot=oiAnnot[String(sk)]||{};
      const rowTitle=annot.ce||annot.pe?`CE: ${annot.ce||'—'} | PE: ${annot.pe||'—'}`:'Click to show/hide Greeks';
      rows+=`<tr${ia?' id="chain-row-atm"':''} style="cursor:pointer;" tabindex="0" aria-label="Strike ${sk}; press Enter for Greeks" onclick="toggleGreekRow(${sk})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggleGreekRow(${sk})}" title="${rowTitle}">`;
      rows+=`<td class="${ac}" style="font-size:10px;color:var(--txt2);">${fmtK(r.ceVol)}</td>
        <td class="${ac}">${velMiniCell(ceVelDOI,velMax,ceOiChgClr(ceVelDOI))}</td>
        <td class="${ac} pt-ltp-click" role="button" tabindex="0" aria-label="Trade ${sk} CE" style="font-weight:600;font-family:var(--mono);" onclick="event.stopPropagation();ptOpenQuickOrder(event,${sk},'CE',${r.ceLTP!=null?r.ceLTP:'null'})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();ptOpenQuickOrder(event,${sk},'CE',${r.ceLTP!=null?r.ceLTP:'null'})}" title="Click to trade this strike">${fmtN(r.ceLTP,1)}</td>
        <td class="${ac}" style="color:${ceOiChgClr(r.ceDOI)};font-size:10px;">${(r.ceDOI||0)>=0?'+':''}${fmtK(r.ceDOI)}</td>
        <td class="${ac}" style="font-size:10px;color:var(--txt2);">${fmtK(r.ceOI)}</td>
        <td class="${acs}" style="white-space:nowrap;line-height:1.15;">${fmtI(r.strike)}${ia?' ★':''}</td>
        <td class="${ac}" style="font-size:10px;color:var(--txt2);">${fmtK(r.peOI)}</td>
        <td class="${ac}" style="color:${sClr(r.peDOI)};font-size:10px;">${(r.peDOI||0)>=0?'+':''}${fmtK(r.peDOI)}</td>
        <td class="${ac} pt-ltp-click" role="button" tabindex="0" aria-label="Trade ${sk} PE" style="font-weight:600;font-family:var(--mono);" onclick="event.stopPropagation();ptOpenQuickOrder(event,${sk},'PE',${r.peLTP!=null?r.peLTP:'null'})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();ptOpenQuickOrder(event,${sk},'PE',${r.peLTP!=null?r.peLTP:'null'})}" title="Click to trade this strike">${fmtN(r.peLTP,1)}</td>
        <td class="${ac}">${velMiniCell(peVelDOI,velMax,sClr(peVelDOI))}</td>
        <td class="${ac}" style="font-size:10px;color:var(--txt2);">${fmtK(r.peVol)}</td>
        <td style="text-align:right;padding-right:10px;"><span class="sp ${cs.cls}">${cs.label}</span></td>
      </tr>
      ${g.cDelta!=null?`<tr id="grk-row-${sk}" class="grk-row" style="display:none;">
        <td colspan="12" style="text-align:left;padding:4px 12px;white-space:nowrap;font-size:10px;color:var(--txt3);">
          <span style="display:inline-block;min-width:140px;">CΔ <strong style="color:var(--blue);">${fmtN(g.cDelta,3)}</strong> &nbsp;Γ×10⁴ <strong style="color:var(--amber);">${fmtN(g.cGamma,3)}</strong> &nbsp;Θ <strong style="color:var(--red);">${fmtN(g.cTheta,2)}</strong> &nbsp;Vega <strong style="color:var(--blue);">${fmtN(g.cVega,2)}</strong></span>
          <span style="display:inline-block;min-width:80px;margin-left:8px;">GEX <strong style="color:${sClr(g.netGEX||0)};">${fmtN(g.netGEX,3)}B</strong></span>
          <span style="display:inline-block;min-width:110px;margin-left:30px;">CE IV <strong style="color:var(--red);">${fmtN(r.ceIV,2)}%</strong> &nbsp;PE IV <strong style="color:var(--green);">${fmtN(r.peIV,2)}%</strong></span>
          <span style="display:inline-block;min-width:80px;margin-left:20px;">PΔ <strong style="color:var(--red);">${fmtN(g.pDelta,3)}</strong></span>
          <span style="display:inline-block;min-width:160px;margin-left:20px;">CE Signal <strong class="sp ${spClass(r.ceSignal)}">${r.ceSignal||'—'}</strong></span>
          <span style="display:inline-block;min-width:160px;margin-left:10px;">PE Signal <strong class="sp ${spClass(r.peSignal)}">${r.peSignal||'—'}</strong></span>
        </td>
      </tr>`:''}`;
    });
    chainEl.innerHTML = rows;
    if(_greeksVisible) document.querySelectorAll('[id^="grk-row-"]').forEach(el=>{el.style.display='';});
    // Live price/OI updates rebuild the tbody, but must not pull someone
    // browsing distant strikes back to ATM. Recenter only when the actual
    // symbol/expiry/range viewport changes; otherwise restore the exact
    // scroll offset captured before this tick's DOM update.
    if(chainViewportChanged) _centerChainOnATM=true;
    requestAnimationFrame(()=>app.chain.sizeAndScrollChain(previousChainScrollTop));
  }

  // ── 2. DTE pill ──────────────────────────────────────────────────────────
  const dteEl = document.getElementById('dte-display');
  if(dteEl){
    const dte = _data.dte || 0;
    dteEl.textContent = '· '+dte+'d';
    dteEl.style.color = dte<=1?'var(--red)':dte<=3?'var(--amber)':'var(--amber)';
  }

  // NOTE: Conviction Multiplier Gauge no longer has its own tick-refresh
  // block here — it moved inside advanced-analytics-card (see
  // buildAdvancedAnalyticsHtml), which already re-derives and
  // outerHTML-diffs its full contents, including this card, every tick.

  // 3b. Option Chain Snapshot card (main-dashboard OI/Chg OI/dOI/Volume
  // summary). This was previously only ever built once, inside the full
  // renderDashboard() rebuild (buildChainSummaryHtml(d) at the top of this
  // file) — never on a WS tick or expiry switch — so it went stale and
  // silently drifted from the OI Flow Snapshot card below (which *does*
  // refresh every tick), even though both read the exact same
  // getFilteredChain(_data) source. Same fix as oi-flow-summary-card /
  // greeks-alerts-card / atm-greeks-card just below: outerHTML-diff it in
  // here too, so all four summary cards stay in lockstep tick-to-tick.
  // FIX: this card's header (now a .nav-card-header link, previously the
  // "Full Chain" button — see components.css) was getting torn out from
  // under an in-progress click by the outerHTML swap below — same freeze
  // bug the Decision Detail guard exists for. guardKey skips the
  // destructive rebuild while a click on this card is mid-gesture;
  // dataset.lastHtml stays stale so the very next tick retries once the
  // click has committed, same as refreshDecisionBoxGuarded.
  const chainSummaryCard = document.getElementById('chain-summary-card');
  const expandedChain = document.getElementById('option-chain-table');
  const snapshotDetailsOpen = chainSummaryCard?.querySelector('.oi-snap-card[open]');
  if(chainSummaryCard && expandedChain && !expandedChain.hidden){
    // Never replace the physical scroll container while it is expanded.
    // A wheel/trackpad gesture targets that exact DOM node; outerHTML
    // replacement detaches it mid-gesture and makes scrolling appear
    // completely broken even when scrollTop is restored afterward.
    const freshHtml = app.chain.buildChainSummaryHtml(_data);
    const template = document.createElement('template');
    template.innerHTML = freshHtml.trim();
    const freshCard = template.content.firstElementChild;
    const copyInner = (selector) => {
      const current = chainSummaryCard.querySelector(selector);
      const fresh = freshCard && freshCard.querySelector(selector);
      if(current && fresh) current.innerHTML = fresh.innerHTML;
    };
    // Keep the summary and expanded ledger current. During trackpad/wheel
    // momentum, leave every physical row and its contents untouched; once
    // the gesture settles, patch values inside the already-mounted rows.
    // This preserves scrolling without freezing market ticks until close.
    copyInner('.oi-snap-overview');
    copyInner('.oi-snap-grid');
    _bindChainLedgerScrollGuard(expandedChain);
    if(Date.now() >= _chainLedgerScrollState.activeUntil){
      _patchExpandedLedgerRows(
        expandedChain,
        freshCard && freshCard.querySelector('#option-chain-table'),
      );
    }
    const currentBadge = chainSummaryCard.querySelector('.oi-snap-badge');
    const freshBadge = freshCard && freshCard.querySelector('.oi-snap-badge');
    if(currentBadge && freshBadge) currentBadge.textContent = freshBadge.textContent;
    chainSummaryCard.dataset.lastHtml = freshHtml;
  } else if (chainSummaryCard && !snapshotDetailsOpen && chainSummaryCard.querySelector('.oi-snap-grid')) {
    // The compact Option Snapshot headlines change on every tick. Update
    // those values directly and defer the full summary template until its
    // expandable detail rows or chain table are open.
    patchChainSummaryHeadlines(chainSummaryCard, getFilteredChainForRange(_data, _summaryRange));
  } else patchOuterHtmlIfChanged('chain-summary-card', () => app.chain.buildChainSummaryHtml(_data), {
    guardKey: 'chainSummary',
    bindGuard: true,
    shouldSkip: (card) => {
      _bindChainLedgerScrollGuard(card);
      // A native select is dismissed when its DOM node is replaced. Live
      // ticks can arrive several times while the range menu is open, so
      // keep the current card mounted until the user finishes selecting.
      // The next tick after blur applies any values that changed meanwhile.
      const rangeSelectOpen = document.activeElement
        && document.activeElement.matches('[data-summary-range-select]')
        && card.contains(document.activeElement);
      const optionRangeSelectOpen = document.activeElement
        && document.activeElement.matches('[data-option-chain-range-select]')
        && card.contains(document.activeElement);
      return rangeSelectOpen || optionRangeSelectOpen || Date.now() < _chainLedgerScrollState.activeUntil;
    },
    preserveState: (card) => {
      const scroll = _bindChainLedgerScrollGuard(card);
      if(scroll){
        _chainLedgerScrollState.top = scroll.scrollTop;
        _chainLedgerScrollState.left = scroll.scrollLeft;
      }
      return { top: _chainLedgerScrollState.top, left: _chainLedgerScrollState.left };
    },
    restoreState: (card, position) => {
      if(!position) return;
      const scroll = _bindChainLedgerScrollGuard(card);
      if(scroll){
        const restore = () => {
          scroll.scrollTop = position.top;
          scroll.scrollLeft = position.left;
        };
        restore();
        // outerHTML replacement can finish layout after the synchronous
        // assignment; repeat once on the next frame to make restoration
        // deterministic across browsers.
        requestAnimationFrame(restore);
      }
    }
  });

  // Capital Concentration now lives with the Institutional workspace and
  // refreshes independently from Capital Flow in Option Snapshot.
  patchOuterHtmlIfChanged('capital-concentration-card', () => app.exec.buildCapitalConcentrationCard(_data));

  // 4b. Greeks Alerts card (gamma flip / short-gamma regime / theta decay)
  // — now lives in the row2 Tier-2 row alongside Chain Summary and
  // FII/DII, same outerHTML-diff treatment as the OI Flow card above, so
  // an expiry switch reflects the new expiry's Greeks immediately instead
  // of waiting for the next tick.
  patchOuterHtmlIfChanged('greeks-alerts-card', () => app.chain.buildGreeksAlertsHtml(greeks, atm, _data));

  // 4b-ii. FII/DII Sentiment card — now rendered inside the Capital Flow
  // zone (see the h += oi-flow-section block in renderDashboard above),
  // but this incremental patch still finds it fine via getElementById
  // regardless of DOM position. Previously this card only ever rebuilt on a full
  // renderDashboard() pass (it rendered near the Executive grid, outside
  // this incremental refresh function entirely) — it needs the same
  // per-tick treatment as its neighboring cards or it would visibly lag
  // behind them between full rebuilds.
  patchOuterHtmlIfChanged('fiidii-summary-card', () => buildFiiDiiSummaryCard(_data), {
    guardKey: 'fiiDiiSummary', bindGuard: true
  });

  // 4c. Institutional Activity Crux — same outerHTML-diff treatment; without
  // this it would only ever refresh on a full renderDashboard() rebuild,
  // same staleness gap the chain-summary/OI-flow/Greeks cards above it were
  // fixed for.
  // FIX: same freeze bug as the chain-summary-card guard above — this
  // card's "Strike Detail Report →" button was being destroyed mid-click
  // by the unconditional outerHTML swap on every tick. guardKey skips the
  // rebuild while a click here is in flight.
  patchOuterHtmlIfChanged('inst-activity-summary-card', () => app.exec.buildInstitutionalActivitySummaryCard(_data), {
    guardKey: 'instActivity', bindGuard: true,
    preserveState: (card) => Boolean(card.querySelector('.oic-ledger-wrap')?.open),
    restoreState: (fresh, wasOpen) => {
      const ledger = fresh.querySelector('.oic-ledger-wrap');
      if(ledger) ledger.open = Boolean(wasOpen);
    }
  });

  // NOTE: the old "6. IV Surface" refresh block (targeting the now-removed
  // #sec-iv .section-card) is gone — its content had merged into the
  // iv-hv-skew-detail-card, which is itself now removed (2026-08-01) as a
  // duplicate of Advanced Analytics' "IV Rank Details" card. Nothing
  // needs a Tier-3 refresh block anymore; ATM Greeks refreshes as part of
  // greeks-alerts-card below (4b), and Advanced Analytics refreshes as
  // part of advanced-analytics-card further down.

  // ATM Greeks — no longer a separate Tier-3 collapsible (2026-08-01);
  // folded into the Δ Greeks / Net GEX exec card, so it refreshes as part
  // of that card's own outerHTML-diff block (4b, buildGreeksAlertsHtml)
  // instead of needing its own here.

  // Volatility — new standalone Tier-3-style collapsible (IA redesign
  // step 7, first Advanced Analytics sub-card extracted out), same
  // open-state preservation as its siblings so an expanded panel
  // survives a tick refresh instead of collapsing out from under the
  // user.
  patchOuterHtmlIfChanged('volatility-card', () => app.chain.buildVolatilityHtml(_data), {
    shouldSkip: (el) => !el.open,
    preserveState: (el) => el.hasAttribute('open'),
    restoreState: (fresh, wasOpen) => { if(wasOpen) fresh.setAttribute('open',''); }
  });

  // Probability — second standalone Tier-3-style collapsible extracted
  // out of Advanced Analytics (IA redesign step 7, second pass — see
  // probability-view.js), same open-state preservation as Volatility
  // above.
  patchOuterHtmlIfChanged('probability-card', () => app.chain.buildProbabilityHtml(_data), {
    shouldSkip: (el) => !el.open,
    preserveState: (el) => el.hasAttribute('open'),
    restoreState: (fresh, wasOpen) => { fresh.toggleAttribute('open', Boolean(wasOpen)); }
  });

  // Scenario Analysis — third standalone Tier-3-style collapsible
  // extracted out of Advanced Analytics (IA redesign step 7, third pass
  // — see scenario-analysis-view.js), same open-state preservation as
  // Volatility/Probability above.
  patchOuterHtmlIfChanged('scenario-analysis-card', () => app.chain.buildScenarioAnalysisHtml(_data), {
    shouldSkip: (el) => !el.open,
    preserveState: (el) => el.hasAttribute('open'),
    restoreState: (fresh, wasOpen) => { if(wasOpen) fresh.setAttribute('open',''); }
  });
  // Scenario P&L bar chart — outerHTML swap above destroys the canvas
  // whenever the card's HTML changed, so rebind/redraw the Chart.js
  // instance same as updateGreeksMoneynessChart below. Safe to call even
  // when the card didn't change this tick: the signature check inside
  // updateScenarioPnlChart skips the redraw when the numbers are the same.
  const scenarioCard = document.getElementById('scenario-analysis-card');
  if (scenarioCard?.open && window.updateScenarioPnlChart) window.updateScenarioPnlChart(_data);
  // Card is <details> collapsed-by-default (unlike Greeks by Moneyness,
  // which is always visible), so also (re)bind the toggle listener that
  // forces a resize + redraw once the person actually opens it — the
  // outerHTML swap above just replaced the element, dropping any
  // previously-bound listener. No-op if already bound this element.
  if (scenarioCard?.open && window.bindScenarioPnlChartToggle) window.bindScenarioPnlChartToggle();

  // Advanced Analytics — fourth Tier-3-style collapsible, same open-state
  // preservation as its siblings above (it re-derives all remaining
  // sub-cards from live data every tick, so an open panel never goes
  // stale).
  patchOuterHtmlIfChanged('advanced-analytics-card', () => app.chain.buildAdvancedAnalyticsHtml(_data), {
    shouldSkip: (el) => !el.open,
    preserveState: (el) => el.hasAttribute('open'),
    restoreState: (fresh, wasOpen) => { if(wasOpen) fresh.setAttribute('open',''); }
  });

  // ── 7. Greeks & GEX panels ───────────────────────────────────────────────
  if(isModalOpen('greeks-dashboard-modal')) renderGreeksGex(_grkView);

  // ── 7b. IV Surface modal ─────────────────────────────────────────────────
  // See the matching BUGFIX note in renderDashboard's post-render block —
  // this was never actually called from here before, so a range-button
  // click (switchChainRange -> _rerenderChainPanels, not a full
  // renderDashboard rebuild) left the modal showing the old range's chain
  // if it happened to be open at the time.
  if(isModalOpen('iv-surface-modal')) this.renderIvSurfaceModal();

  // ── 8. OI Velocity panel ─────────────────────────────────────────────────
  renderVelocity(_velWin);

  // ── 9. Institutional F&O Simulator + Scenario Controls ─────────────────────
  // This was missing entirely: expiry switches only ever refreshed the 8
  // panels above, so the simulator's GEX chart/stats/table/vol-grid kept
  // showing whatever expiry was loaded first, and moving the Scenario
  // Control sliders had no visible effect until the next full page reload.
  const simActive = Boolean(
    document.getElementById('strategy-simulator-card')?.open
    || document.getElementById('simulator-focus-modal')?.classList.contains('open')
    || document.getElementById('sim-gex-modal')?.classList.contains('open')
  );
  if (simActive && document.getElementById('sim-gex-canvas')) simInit();
  // Keep an open PDS-03 report current from the canonical payload tick,
  // independently of whether the simulator panel exists or is active.
  if (app.strikeDetail) app.strikeDetail.refresh();

  // ── 10. Executive dashboard (Market Health / Market Story / Top Movers) ────
  // Same gap as above — this block was only ever built once, during the
  // full renderDashboard() pass, so GEX/PCR/theta figures in these three
  // cards went stale after an expiry-only switch.
  // This wrapper sits alongside the Chain Snapshot card's nav-card-header
  // link — reuses the 'chainSummary' guard key so it doesn't get replaced
  // out from under that click either. Doesn't bind its own guard (no
  // action buttons of its own), only checks the one chain-summary-card
  // already owns.
  patchOuterHtmlIfChanged('exec-section-wrap', () => {
    // computeNetGEX (metrics.js, IA redesign step 6) — `greeks` here is
    // the same visible-range array as renderDashboard's, so this stays
    // consistent with what the Greeks/Net GEX Alerts card itself shows.
    const totalGEX = computeNetGEX(greeks);
    const execSnapshot = _data.totalGEX === totalGEX
      ? _data
      : Object.freeze({ ..._data, totalGEX });
    return renderExecutiveDashboard(execSnapshot);
  }, { guardKey: 'chainSummary' });

  if (window.updateGreeksMoneynessChart) window.updateGreeksMoneynessChart(_data);
  const atmGreekText = {
    'atm-greeks-heading': `ATM ${fmtI(_data.atm)}`,
    'atm-greek-delta': fmtN(_data.atmDelta,4),
    'atm-greek-gamma': fmtN(_data.atmGamma,4),
    'atm-greek-theta': fmtN(_data.atmTheta,2),
    'atm-greek-vega': fmtN(_data.atmVega,2)
  };
  Object.entries(atmGreekText).forEach(([id,value]) => {
    const el = document.getElementById(id);
    if(el) el.textContent = value;
  });
};

// These detailed analytics sections are collapsed by default. Don't build
// their sizeable templates during ordinary market ticks; render the latest
// payload on the first open, then resume normal live refreshes while open.
const _lazyAnalyticsCards = {
  'volatility-card': () => app.chain.buildVolatilityHtml(_data),
  'probability-card': () => app.chain.buildProbabilityHtml(_data),
  'scenario-analysis-card': () => app.chain.buildScenarioAnalysisHtml(_data),
  'advanced-analytics-card': () => app.chain.buildAdvancedAnalyticsHtml(_data),
};

function _refreshOpenedSnapshotCard(card) {
  if (!card || !card.open || !_data) return;
  const selector = card.classList.contains('capital-flow-snap')
    ? '.capital-flow-snap'
    : card.classList.contains('info') ? '.oi-snap-card--change' : '.oi-snap-card.pos';
  const template = document.createElement('template');
  template.innerHTML = app.chain.buildChainSummaryHtml(_data).trim();
  const freshCard = template.content.querySelector(selector);
  if (!freshCard) return;

  const wasOpen = card.open;
  if (card.tagName !== freshCard.tagName) {
    freshCard.open = wasOpen;
    card.replaceWith(freshCard);
    return;
  }
  card.className = freshCard.className;
  card.innerHTML = freshCard.innerHTML;
  if (freshCard.hasAttribute('data-capital-flow-available')) {
    card.dataset.capitalFlowAvailable = freshCard.dataset.capitalFlowAvailable;
  }
  if (freshCard.hasAttribute('ontoggle')) card.setAttribute('ontoggle', freshCard.getAttribute('ontoggle'));
  else card.removeAttribute('ontoggle');
  card.open = wasOpen;
}

let _snapshotToggleRefreshScheduled = false;
document.addEventListener('toggle', (event) => {
  const card = event.target;
  if (!card?.matches?.('#chain-summary-card .oi-snap-card[open]')) return;
  if (window._marketDisclosureState) window._marketDisclosureState.oiSummary = true;
  if (_snapshotToggleRefreshScheduled) return;
  _snapshotToggleRefreshScheduled = true;
  requestAnimationFrame(() => {
    _snapshotToggleRefreshScheduled = false;
    document.querySelectorAll('#chain-summary-card .oi-snap-card[open]')
      .forEach(_refreshOpenedSnapshotCard);
  });
}, true);

function _refreshOpenedAnalyticsCard(card) {
  const buildHtml = _lazyAnalyticsCards[card.id];
  if (!buildHtml || !card.open || !_data) return;
  patchOuterHtmlIfChanged(card.id, buildHtml, {
    shouldSkip: (element) => !element.open,
    preserveState: (element) => element.open,
    restoreState: (fresh, wasOpen) => { fresh.open = Boolean(wasOpen); },
  });
  if (card.id === 'scenario-analysis-card') {
    if (window.updateScenarioPnlChart) window.updateScenarioPnlChart(_data, true);
    if (window.bindScenarioPnlChartToggle) window.bindScenarioPnlChartToggle();
  } else if (card.id === 'volatility-card') {
    if (window.updateIvTermChart) window.updateIvTermChart(_data, true);
    if (window.bindIvTermChartToggle) window.bindIvTermChartToggle();
  }
}

document.addEventListener('toggle', (event) => {
  const card = event.target;
  if (!card || !card.open) return;
  if (card.id === 'strategy-simulator-card') {
    requestAnimationFrame(() => {
      if (window.renderStratPayoff) window.renderStratPayoff();
      if (window.simInit) window.simInit();
      if (window.simUpdate) window.simUpdate();
    });
    return;
  }
  if (!_lazyAnalyticsCards[card.id]) return;
  requestAnimationFrame(() => _refreshOpenedAnalyticsCard(card));
}, true);
