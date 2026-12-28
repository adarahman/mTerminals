// ============================================================
// chain-greeks.js
// Phase 2 chain-view decomposition — see chain-view.js's header comment
// for the full split rationale and load-order requirement (this file
// must load after chain-view.js, and before dashboard.js).
//
// This file holds ChainView's Greeks/Net GEX rendering: theta decay
// metrics (`getThetaDecayMetric`) and the full per-strike Greeks & GEX
// table (`renderGreeksGex`, the Greeks modal's content). Moved verbatim
// from chain-views.js.
// ============================================================

const THETA_DECAY_ALERT_THRESHOLD_PCT = 5;
const THETA_DECAY_HISTORY_WINDOW_MS = 30000;
const THETA_DECAY_TREND_MIN_SPAN_MS = 5000;
const THETA_DECAY_TREND_MIN_CHANGE_PCT = 0.1;
const THETA_DECAY_HISTORY = new Map();

function getThetaDecayMetric(greeks, atm, d) {
  const isCommodity = d && d.instrumentMode === 'commodity';
  const feedState = (window.AppState && window.AppState.feedState) || {};
  const snapshotAt = isCommodity ? Date.now() : Number(feedState.lastMessageAt);
  const now = Date.now();
  const staleAfterMs = (typeof Config !== 'undefined' && Config.ws && Config.ws.staleAfterMs) || 30000;
  if (isCommodity) {
    if (!d.quoteAvailable) {
      return { available: false, reason: 'Live commodity quote is unavailable.' };
    }
  } else if (feedState.status !== 'LIVE' || feedState.quality !== 'FULL'
      || feedState.pipelineDelayed || !Number.isFinite(snapshotAt)
      || now < snapshotAt || now - snapshotAt > staleAfterMs) {
    const reason = feedState.pipelineDelayed
      ? 'Analytics delayed.'
      : feedState.quality === 'PARTIAL'
        ? 'Feed is partial.'
        : 'Live market snapshot is unavailable or stale.';
    return { available: false, reason };
  }

  const strike = Number(atm);
  const greek = (greeks || []).find((row) => Number(row.strike) === strike);
  const chainRow = ((d && d.chain) || []).find((row) => Number(row.strike) === strike);
  if (!greek || !chainRow) {
    return { available: false, reason: 'ATM option prices or Greeks are missing.' };
  }

  const hasFiniteValue = (value) => value !== null && value !== undefined
    && value !== '' && Number.isFinite(Number(value));
  if (!hasFiniteValue(greek.cTheta) || !hasFiniteValue(greek.pTheta)) {
    return { available: false, reason: 'ATM call/put theta is unavailable.' };
  }
  const callTheta = Number(greek.cTheta);
  const putTheta = Number(greek.pTheta);

  const callBid = Number(chainRow.ceBid);
  const callAsk = Number(chainRow.ceAsk);
  const putBid = Number(chainRow.peBid);
  const putAsk = Number(chainRow.peAsk);
  const hasMidQuotes = callBid > 0 && callAsk >= callBid
    && putBid > 0 && putAsk >= putBid;
  let straddlePremium;
  let premiumBasis;
  if (hasMidQuotes) {
    straddlePremium = (callBid + callAsk + putBid + putAsk) / 2;
    premiumBasis = 'mid-price';
  } else {
    const callLtp = Number(chainRow.ceLTP);
    const putLtp = Number(chainRow.peLTP);
    if (!(callLtp > 0 && putLtp > 0)) {
      return { available: false, reason: 'ATM two-sided quotes and LTP are missing.' };
    }
    straddlePremium = callLtp + putLtp;
    premiumBasis = 'LTP proxy (mid-price unavailable)';
  }
  if (!(straddlePremium > 0)) {
    return { available: false, reason: 'ATM straddle premium is invalid.' };
  }

  const thetaBurn = Math.max(0, -(callTheta + putTheta));
  const thetaPct = thetaBurn / straddlePremium * 100;
  const historyKey = `${d.symbol || ''}|${d.expiry || ''}`;
  let history = THETA_DECAY_HISTORY.get(historyKey) || [];
  const latest = history[history.length - 1];
  if (latest && snapshotAt < latest.at) {
    return { available: true, thetaPct, premiumBasis, rising: false };
  }
  if (!latest || snapshotAt > latest.at) {
    if (latest && snapshotAt - latest.at > THETA_DECAY_HISTORY_WINDOW_MS) {
      history = [];
    }
    history.push({ at: snapshotAt, rate: thetaPct });
    history = history.slice(-3);
    THETA_DECAY_HISTORY.delete(historyKey);
    THETA_DECAY_HISTORY.set(historyKey, history);
    if (THETA_DECAY_HISTORY.size > 64) {
      THETA_DECAY_HISTORY.delete(THETA_DECAY_HISTORY.keys().next().value);
    }
  }

  const rising = history.length === 3
    && history[2].at - history[0].at >= THETA_DECAY_TREND_MIN_SPAN_MS
    && history[1].rate > history[0].rate
    && history[2].rate > history[1].rate
    && history[2].rate - history[0].rate >= THETA_DECAY_TREND_MIN_CHANGE_PCT;
  return { available: true, thetaPct, premiumBasis, rising };
}

const GREEKS_COCKPIT_STATE = {
  expMode: 'gex', // 'gex' | 'vex' | 'cex' | 'all'
  spotShockPct: 0,
  ivShockPts: 0,
};

function _grkActiveView() {
  return (typeof _grkView !== 'undefined' && _grkView) ? _grkView : 'delta';
}

function setGrkExposureMode(mode) {
  const allowed = new Set(['gex', 'vex', 'cex', 'all']);
  GREEKS_COCKPIT_STATE.expMode = allowed.has(mode) ? mode : 'gex';
  if (typeof renderGreeksGex === 'function') renderGreeksGex(_grkActiveView());
}

function setGrkWhatIf(key, value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return;
  if (key === 'spotShockPct') GREEKS_COCKPIT_STATE.spotShockPct = Math.max(-2, Math.min(2, num));
  else if (key === 'ivShockPts') GREEKS_COCKPIT_STATE.ivShockPts = Math.max(-5, Math.min(5, num));
  if (typeof renderGreeksGex === 'function') renderGreeksGex(_grkActiveView());
}

function resetGrkWhatIf() {
  GREEKS_COCKPIT_STATE.spotShockPct = 0;
  GREEKS_COCKPIT_STATE.ivShockPts = 0;
  const spotEl = $i('grk-spot-shock');
  const ivEl = $i('grk-iv-shock');
  if (spotEl) spotEl.value = '0';
  if (ivEl) ivEl.value = '0';
  if (typeof renderGreeksGex === 'function') renderGreeksGex(_grkActiveView());
}

function _grkEsc(v) {
  return typeof escapeHtml === 'function'
    ? escapeHtml(String(v ?? ''))
    : String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _grkOpenStrike(strike) {
  const n = Number(strike);
  if (Number.isFinite(n) && typeof window.openStrikeDetailReportModal === 'function') {
    window.openStrikeDetailReportModal(n);
  }
}

if (typeof window !== 'undefined') {
  window.setGrkExposureMode = setGrkExposureMode;
  window.setGrkWhatIf = setGrkWhatIf;
  window.resetGrkWhatIf = resetGrkWhatIf;
  window._grkOpenStrike = _grkOpenStrike;
}

  // Merged Greeks + Net GEX cockpit. Left pane shows an interactive
  // GEX/VEX/CEX/Cumulative-GEX strike profile with Spot, projected Spot S',
  // Flip, Pin, Max Pain, Walls, and Expected Move band. Right pane shows
  // the sticky per-strike matrix with Δ/Γ/Θ/Vega/₹/VEX/CEX views and
  // actionable strike badges; clicking a strike opens Strike Detail Report.
ChainView.prototype.renderGreeksGex = function(view, dataOverride) {
  const isCommodity = window.dashboardInstrumentMode === 'commodity';
  const srcData = dataOverride
    || (isCommodity && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function'
      ? (typeof window.commodityPrices._projectSharedData === 'function'
        ? window.commodityPrices._projectSharedData(window.commodityPrices._toSharedDashboardData())
        : window.commodityPrices._toSharedDashboardData())
      : (typeof _data !== 'undefined' ? _data : null));
  const el=$i('grkgex-content');if(!el||!srcData)return;
  const filteredChain=getFilteredChain(srcData);
  const chainByStrike={};
  filteredChain.forEach(r=>{chainByStrike[r.strike]=r;});
  const greeks=getVisibleRangeGreeks(srcData, filteredChain);
  if(!greeks.length){el.innerHTML='<div style="font-size:12px;color:var(--txt3);padding:8px 0;">No Greeks/GEX data.</div>';return;}
  const atm=activeAtm(srcData);
  const spot = Number(srcData.spot);
  const hasSpot = Number.isFinite(spot) && spot > 0;
  const hasNum = (v) => v != null && v !== '' && Number.isFinite(Number(v));

  const fieldMap={
    delta:{ceKey:'cDelta',peKey:'pDelta',label:'Delta',ceClr:'var(--red)',peClr:'var(--green)',fmt:v=>fmtN(v,4)},
    gamma:{ceKey:'cGamma',peKey:'pGamma',label:'Gamma×10⁴',ceClr:'var(--amber)',peClr:'var(--amber)',fmt:v=>fmtN(v!=null&&Number.isFinite(Number(v))?Number(v)*1e4:null,2)},
    theta:{ceKey:'cTheta',peKey:'pTheta',label:'Theta/day',ceClr:'var(--red)',peClr:'var(--red)',fmt:v=>fmtN(v,2)},
    vega:{ceKey:'cVega',peKey:'pVega',label:'Vega/1%',ceClr:'var(--green)',peClr:'var(--green)',fmt:v=>fmtN(v,2)},
    capital:{ceKey:'cePremiumLocked',peKey:'pePremiumLocked',label:'Premium ₹',ceClr:'var(--red)',peClr:'var(--green)',fmt:v=>'₹'+fmtK(v),fromChain:true},
    vex:{netKey:'netVEX',label:'Net VEX / 1% IV',fmt:v=>fmtN(v,3)+'B',singleNet:true},
    cex:{netKey:'netCEX',label:'Net CEX / day',fmt:v=>fmtN(v,3)+'B',singleNet:true},
  };
  const f=fieldMap[view]||fieldMap.delta;
  const valSource = f.fromChain ? chainByStrike : null;
  const grkVals=greeks.map(g=>{
    if (f.singleNet) return Math.abs(Number(g[f.netKey]||0));
    const src = valSource ? (chainByStrike[g.strike]||{}) : g;
    return Math.max(Math.abs(src[f.ceKey]||0),Math.abs(src[f.peKey]||0));
  });
  const maxGrk=Math.max(...grkVals,0.0001);
  const gexVals=greeks.map(g=>Math.abs(g.netGEX||0));
  const maxGex=Math.max(...gexVals,0.0001);

  function miniBar(v,max,color,fmt){
    const pct=Math.min(Math.abs(v)/max*100,100);
    const clr=color||(v>=0?'var(--pos)':'var(--neg)');
    return `<div style="display:flex;align-items:center;gap:6px;width:100%;min-width:0;"><div style="position:relative;flex:1 1 auto;min-width:24px;height:8px;background:rgba(255,255,255,0.06);border-radius:3px;overflow:hidden;"><div style="position:absolute;left:0;top:0;bottom:0;width:${pct.toFixed(1)}%;background:${clr};border-radius:3px;"></div></div><span style="flex-shrink:0;font-weight:600;color:${clr};font-family:var(--mono);white-space:nowrap;">${fmt(v)}</span></div>`;
  }

  const gexSummary = srcData.gexSummary && typeof srcData.gexSummary === 'object' ? srcData.gexSummary : null;
  const summaryFlip = gexSummary && hasNum(gexSummary.gammaFlipStrike) && Number(gexSummary.gammaFlipStrike) > 0
    ? Number(gexSummary.gammaFlipStrike)
    : null;
  const wholeGreeks = Array.isArray(srcData.greeks) && srcData.greeks.length ? srcData.greeks : greeks;
  const flipStrike = summaryFlip != null ? { strike: summaryFlip } : computeGammaFlip(wholeGreeks, hasSpot ? spot : atm);
  const flipStrikeVal = flipStrike ? flipStrike.strike : null;
  const summaryGex = gexSummary && hasNum(gexSummary.totalGex) ? Number(gexSummary.totalGex) : null;
  const visibleGEX = computeNetGEX(greeks);
  const totalGEX = summaryGex != null ? summaryGex : visibleGEX;
  const gexScopeLabel = summaryGex != null ? 'Total GEX' : 'Total GEX (vis)';
  const gexScopeTitle = summaryGex != null ? 'Whole-chain Net GEX (matches Simulator & Volatility Hub)' : 'Sum of netGEX across visible strikes';
  const totalVEX = gexSummary && hasNum(gexSummary.totalVex)
    ? Number(gexSummary.totalVex)
    : greeks.reduce((s, g) => s + Number(g.netVEX || 0), 0);
  const totalCEX = gexSummary && hasNum(gexSummary.totalCex)
    ? Number(gexSummary.totalCex)
    : greeks.reduce((s, g) => s + Number(g.netCEX || 0), 0);
  const pinStrike = gexSummary && hasNum(gexSummary.pinStrike) ? Number(gexSummary.pinStrike) : null;
  const pinActive = Boolean(gexSummary && gexSummary.pinActive && pinStrike != null);
  const ceWall = hasNum(srcData.ceWall) && Number(srcData.ceWall) > 0 ? Number(srcData.ceWall) : null;
  const peWall = hasNum(srcData.peWall) && Number(srcData.peWall) > 0 ? Number(srcData.peWall) : null;
  const maxPain = hasNum(srcData.maxPain) && Number(srcData.maxPain) > 0 ? Number(srcData.maxPain) : null;
  const em = typeof resolveExpectedMove === 'function' ? resolveExpectedMove(srcData) : (srcData.expectedMove || null);
  const ivVsHv = (hasNum(srcData.atmIV) && hasNum(srcData.hv30)) ? Number(srcData.atmIV) - Number(srcData.hv30) : null;

  // What-If 1st-order sensitivity calculations
  const spotShockPct = GREEKS_COCKPIT_STATE.spotShockPct;
  const ivShockPts = GREEKS_COCKPIT_STATE.ivShockPts;
  const simSpot = hasSpot ? spot * (1 + spotShockPct / 100) : null;
  const deltaSpotPts = hasSpot ? (simSpot - spot) : 0;
  // Gamma hedge flow proxy (₹B): netGEX is ₹B per 1pt move -> totalGEX * ΔS
  const gammaHedgeFlowB = hasSpot ? totalGEX * deltaSpotPts : 0;
  // Vanna hedge flow proxy (₹B): netVEX is per 1 IV point (1% absolute IV move).
  const vannaHedgeFlowB = totalVEX * ivShockPts;
  const projectedFlowB = gammaHedgeFlowB + vannaHedgeFlowB;

  const spotValEl = $i('grk-spot-shock-val');
  const ivValEl = $i('grk-iv-shock-val');
  const readoutEl = $i('grk-whatif-readout');
  if (spotValEl) spotValEl.textContent = `${spotShockPct > 0 ? '+' : ''}${spotShockPct.toFixed(2)}%`;
  if (ivValEl) ivValEl.textContent = `${ivShockPts > 0 ? '+' : ''}${ivShockPts.toFixed(1)} pts`;
  if (readoutEl) {
    if (spotShockPct === 0 && ivShockPts === 0) {
      readoutEl.innerHTML = 'Baseline (no shock)';
    } else {
      const crossedFlip = hasSpot && flipStrikeVal != null &&
        ((spot < flipStrikeVal && simSpot >= flipStrikeVal) || (spot > flipStrikeVal && simSpot <= flipStrikeVal));
      const crossedPin = hasSpot && pinActive && pinStrike != null &&
        ((spot < pinStrike && simSpot >= pinStrike) || (spot > pinStrike && simSpot <= pinStrike));
      const cls = projectedFlowB >= 0 ? 'pos' : 'neg';
      readoutEl.innerHTML = `
        <span>S' <strong>${simSpot != null ? fmtN(simSpot, 1) : '—'}</strong></span>
        <span title="1st-order dealer hedge flow proxy (Γ·ΔS + Vanna·Δσ)">Est. Flow <span class="${cls}">${projectedFlowB >= 0 ? '+' : ''}${fmtN(projectedFlowB, 2)}B</span></span>
        ${crossedFlip ? '<span class="warn">⚡ Crosses γ Flip</span>' : ''}
        ${crossedPin ? '<span class="warn">◎ Crosses Pin</span>' : ''}
      `;
    }
  }

  // Compute Γ/|Θ| squeeze candidate near spot (highest efficiency within ±2 strikes of ATM)
  let squeezeStrike = null;
  if (greeks.length >= 3) {
    let bestScore = 0;
    const sortedG = greeks.slice().sort((a, b) => Number(a.strike) - Number(b.strike));
    const atmIdx = sortedG.findIndex((g) => Number(g.strike) === Number(atm));
    const lo = Math.max(0, (atmIdx >= 0 ? atmIdx : 0) - 2);
    const hi = Math.min(sortedG.length - 1, (atmIdx >= 0 ? atmIdx : sortedG.length - 1) + 2);
    for (let i = lo; i <= hi; i++) {
      const g = sortedG[i];
      const th = Math.abs(Number(g.cTheta || 0)) + Math.abs(Number(g.pTheta || 0));
      const gm = Math.abs(Number(g.cGamma || 0)) + Math.abs(Number(g.pGamma || 0));
      const ratio = th > 0 ? gm / th : 0;
      if (ratio > bestScore) { bestScore = ratio; squeezeStrike = Number(g.strike); }
    }
    if (bestScore <= 0) squeezeStrike = null;
  }

  // Build KPI Ribbon
  const flipDistPct = (hasSpot && flipStrikeVal != null) ? ((spot - flipStrikeVal) / spot * 100) : null;
  const kpiHtml = `<div class="grk-kpi-ribbon">
    <div class="grk-kpi"><div class="k">Spot</div><div class="v">${hasSpot ? fmtN(spot, 1) : '—'}</div></div>
    <div class="grk-kpi"><div class="k">γ Flip</div><div class="v info">${flipStrikeVal != null ? `${fmtI(flipStrikeVal)}${flipDistPct != null ? ` (${flipDistPct > 0 ? '+' : ''}${flipDistPct.toFixed(2)}%)` : ''}` : '—'}</div></div>
    <div class="grk-kpi" title="${gexScopeTitle}"><div class="k">${gexScopeLabel}</div><div class="v ${totalGEX >= 0 ? 'info' : 'neg'}">${totalGEX >= 0 ? '+' : ''}${fmtN(totalGEX, 3)}B</div></div>
    <div class="grk-kpi" title="Vanna exposure for a 1 percentage-point IV move"><div class="k">VEX / 1% IV</div><div class="v ${totalVEX >= 0 ? 'pos' : 'neg'}">${totalVEX >= 0 ? '+' : ''}${fmtN(totalVEX, 3)}B</div></div>
    <div class="grk-kpi" title="Charm exposure for one calendar day"><div class="k">CEX / day</div><div class="v ${totalCEX >= 0 ? 'pos' : 'neg'}">${totalCEX >= 0 ? '+' : ''}${fmtN(totalCEX, 3)}B</div></div>
    <div class="grk-kpi"><div class="k">Gamma Pin</div><div class="v ${pinActive ? 'warn' : ''}">${pinStrike != null ? `${fmtI(pinStrike)}${pinActive ? ' · live' : ''}` : '—'}</div></div>
    <div class="grk-kpi"><div class="k">Expected Move</div><div class="v">${em ? `±${fmtN(em.move, 1)} (${em.movePct != null ? em.movePct.toFixed(2) : '—'}%)` : '—'}</div></div>
    <div class="grk-kpi"><div class="k">IV vs HV30</div><div class="v ${ivVsHv == null ? '' : ivVsHv >= 0 ? 'neg' : 'pos'}">${ivVsHv == null ? '—' : `${ivVsHv > 0 ? '+' : ''}${fmtN(ivVsHv, 2)}% ${ivVsHv >= 0 ? 'rich' : 'cheap'}`}</div></div>
  </div>`;

  // Left Profile Pane — renders the exact same Institutional Simulator chart
  // (GEX | VEX | CEX | All tri-profile + shaded cumulative valleys + overlays)
  const expMode = GREEKS_COCKPIT_STATE.expMode;
  const expButtons = [
    ['gex', 'GEX'],
    ['vex', 'VEX'],
    ['cex', 'CEX'],
    ['all', 'All'],
  ].map(([k, lbl]) => `<button type="button" class="grk-exp-btn${expMode === k ? ' active' : ''}" onclick="setGrkExposureMode('${k}')">${lbl}</button>`).join('');

  const regimeNeedlePct = Math.max(0, Math.min(100, 50 + (totalGEX / 25) * 50));
  let regimeLabel, regimeColor;
  if (totalGEX > 10) { regimeLabel = 'Long Gamma'; regimeColor = 'var(--pos)'; }
  else if (totalGEX < -10) { regimeLabel = 'Short Gamma'; regimeColor = 'var(--neg)'; }
  else if (totalGEX > 2) { regimeLabel = 'Mild Long'; regimeColor = 'var(--info)'; }
  else if (totalGEX < -2) { regimeLabel = 'Mild Short'; regimeColor = 'var(--warn)'; }
  else { regimeLabel = 'Balanced'; regimeColor = 'var(--text-secondary)'; }
  const regimeBarHtml = `<div class="sim-regime-bar" style="margin:6px 0 0;padding:6px 10px;">
    <span class="sim-regime-label" style="min-width:auto;">Live Dealer Regime</span>
    <div class="sim-regime-track"><div class="sim-regime-needle" style="left:${regimeNeedlePct.toFixed(1)}%;"></div></div>
    <span class="sim-regime-val" style="color:${regimeColor};min-width:78px;">${regimeLabel}</span>
  </div>`;

  const profilePaneHtml = `<div class="grk-canvas-wrap">
    <canvas id="grk-sim-canvas" role="img" aria-label="Institutional simulator dealer exposure profile by strike">Dealer exposure profile is available in the table alongside.</canvas>
    <div id="grk-sim-annot" class="sim-annot" style="display:none;"></div>
  </div>`;

  // Right Strike Matrix
  let tbl = `<table class="t"><thead><tr>
    <th style="text-align:center;width:88px;">Strike</th>
    <th style="width:68px;">IV% <small>CE/PE</small></th>
    ${f.singleNet
      ? `<th style="text-align:left;width:36%;">${f.label}</th>`
      : `<th style="text-align:left;width:21%;">CE ${f.label}</th><th style="text-align:left;width:21%;">PE ${f.label}</th>`}
    <th style="text-align:left;padding-left:6px;width:24%;">Net GEX</th>
    <th style="width:52px;text-align:center;">Regime</th>
  </tr></thead><tbody>`;

  const loShock = hasSpot && spotShockPct !== 0 ? Math.min(spot, simSpot) : null;
  const hiShock = hasSpot && spotShockPct !== 0 ? Math.max(spot, simSpot) : null;
  const flipNearest = flipStrikeVal != null
    ? greeks.reduce((best, g) => (best == null || Math.abs(g.strike - flipStrikeVal) < Math.abs(best - flipStrikeVal) ? g.strike : best), null)
    : null;

  greeks.forEach((g) => {
    const k = Number(g.strike);
    const ia = k === Number(atm);
    const sc = ia ? ' atm-sc' : 'sc';
    const cRow = chainByStrike[g.strike] || {};
    const valSrc = f.fromChain ? cRow : g;
    const gexV = Number(g.netGEX || 0);
    const inShockBand = loShock != null && hiShock != null && k >= loShock && k <= hiShock;
    const isFlipRow = flipNearest != null && k === flipNearest;
    const badges = [];
    if (pinActive && pinStrike != null && k === pinStrike) badges.push('<span class="grk-badge grk-badge-pin">PIN</span>');
    if (isFlipRow) badges.push('<span class="grk-badge grk-badge-flip">FLIP</span>');
    if (ceWall != null && k === ceWall) badges.push('<span class="grk-badge grk-badge-wall-ce">CE W</span>');
    if (peWall != null && k === peWall) badges.push('<span class="grk-badge grk-badge-wall-pe">PE W</span>');
    if (maxPain != null && k === maxPain) badges.push('<span class="grk-badge grk-badge-mp">MP</span>');
    if (squeezeStrike != null && k === squeezeStrike && !ia) badges.push('<span class="grk-badge grk-badge-sqz">SQZ</span>');
    const rowCls = `grk-row-click${inShockBand ? ' grk-row-shocked' : ''}`;
    const rowStyle = isFlipRow ? ' style="border-top:1px dashed var(--info);"' : '';
    const metricCells = f.singleNet
      ? `<td>${miniBar(Number(g[f.netKey] || 0), maxGrk, Number(g[f.netKey] || 0) >= 0 ? 'var(--pos)' : 'var(--neg)', f.fmt)}</td>`
      : `<td>${miniBar(valSrc[f.ceKey] || 0, maxGrk, f.ceClr, f.fmt)}</td><td>${miniBar(valSrc[f.peKey] || 0, maxGrk, f.peClr, f.fmt)}</td>`;
    tbl += `<tr class="${rowCls}"${rowStyle} tabindex="0" role="button" aria-label="Open Strike Detail for ${k}" title="Click for Strike Detail Report" onclick="_grkOpenStrike(${k})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();_grkOpenStrike(${k});}">
      <td class="${sc}" style="white-space:nowrap;"><span class="grk-strike-cell"><span>${fmtI(k)}${ia ? ' ★' : ''}</span>${badges.join('')}</span></td>
      <td style="white-space:nowrap;"><span style="color:var(--red);">${fmtN(cRow.ceIV, 1)}</span> / <span style="color:var(--green);">${fmtN(cRow.peIV, 1)}</span></td>
      ${metricCells}
      <td style="padding-left:6px;">${miniBar(gexV, maxGex, gexV >= 0 ? 'var(--info)' : 'var(--neg)', (v) => fmtN(v, 3) + 'B')}</td>
      <td style="text-align:center;color:${gexV >= 0 ? 'var(--info)' : 'var(--neg)'};font-weight:600;">${gexV >= 0 ? 'Long' : 'Short'}</td>
    </tr>`;
  });
  tbl += `</tbody></table>`;

  el.innerHTML = `<div class="grk-cockpit">
    ${kpiHtml}
    <div class="grk-split">
      <div class="grk-profile-pane">
        <div class="grk-profile-head">
          <span class="grk-profile-title">Institutional Simulator Profile</span>
          <div class="grk-exp-tabs">${expButtons}</div>
        </div>
        <div class="grk-profile-svg-wrap">${profilePaneHtml}</div>
        ${regimeBarHtml}
        <div class="grk-profile-legend">
          <span><i style="color:var(--pos);">■</i> Long γ / Pos</span>
          <span><i style="color:var(--info);">■</i> Short γ / Neg</span>
          <span><i style="color:var(--warn);">┆</i> Pin / S'</span>
          <span><i style="color:var(--neg);">┆</i> Flip / CE W</span>
          <span><i style="color:#c084fc;">┆</i> Max Pain</span>
        </div>
      </div>
      <div class="grk-table-pane">
        <div class="grk-table-scroll">${tbl}</div>
      </div>
    </div>
  </div>`;

  // Paint the exact Simulator Canvas chart into #grk-sim-canvas using the
  // whole-chain exposure array and Dealer Exposure overlays.
  const simInstance = (typeof app !== 'undefined' && app && app.simulator) ? app.simulator : null;
  if (simInstance && typeof simInstance.simRenderGEXChart === 'function') {
    const chartLevels = {
      pinStrike,
      pinActive,
      maxPain,
      ceWall,
      peWall,
      emLower: em && hasNum(em.lower) ? Number(em.lower) : null,
      emUpper: em && hasNum(em.upper) ? Number(em.upper) : null,
    };
    const drawGrkSim = () => {
      simInstance.simRenderGEXChart(wholeGreeks, hasSpot ? spot : atm, flipStrikeVal || 0, {
        canvasId: 'grk-sim-canvas',
        annotId: 'grk-sim-annot',
        mode: expMode,
        levels: chartLevels,
        simSpotProjected: spotShockPct !== 0 ? simSpot : null,
      });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(drawGrkSim);
    else drawGrkSim();
  }

  const footEl=$i('grkgex-footer');
  if(footEl){
    let institutionalView = 'Neutral';
    if(totalGEX > 10 && flipStrikeVal != null && hasSpot && spot >= flipStrikeVal){
      institutionalView = '🟢 Bullish — Dealer long gamma support';
    } else if(totalGEX < -10 && flipStrikeVal != null && hasSpot && spot < flipStrikeVal){
      institutionalView = '🔴 Bearish — Dealer short gamma pressure';
    } else if(totalGEX > 2){
      institutionalView = '🟡 Mild Bullish — Positive gamma zone';
    } else if(totalGEX < -2){
      institutionalView = '🟠 Mild Bearish — Negative gamma zone';
    }
    footEl.innerHTML=`
      <span title="${gexScopeTitle}">${summaryGex != null ? 'Total GEX' : 'Total (visible)'}: <strong style="color:${sClr(totalGEX)};">${fmtN(totalGEX,3)}B</strong>${summaryGex != null && Math.abs(visibleGEX - totalGEX) >= 0.001 ? ` <small style="color:var(--text-tertiary);">(vis ${fmtN(visibleGEX,3)}B)</small>` : ''}</span>
      <span style="color:${totalGEX>=0?'var(--info)':'var(--neg)'};">${totalGEX>=0?'Dealer long γ — dampens':'Dealer short γ — amplifies'}</span>
      ${flipStrikeVal!=null?`<span>Flip: <strong>${fmtI(flipStrikeVal)}</strong></span>`:''}
      <span title="Aggregate Vanna Exposure per 1% IV move (OI × Vanna × 0.01 × Spot)">VEX: <strong style="color:${sClr(totalVEX)};">${fmtN(totalVEX,3)}B</strong></span>
      <span title="Aggregate Charm Exposure per calendar day (OI × Charm ÷ 365 × Spot)">CEX: <strong style="color:${sClr(totalCEX)};">${fmtN(totalCEX,3)}B</strong></span>
      ${pinActive?`<span title="Dominant |GEX| gamma-pin strike (active within 2 DTE)">Pin: <strong style="color:var(--warn);">${fmtI(pinStrike)}</strong></span>`:''}
      <span>View: <strong>${institutionalView}</strong></span>
      <span style="color:var(--text-tertiary);font-size:10px;">Click any strike for Detail Report · What-If uses 1st-order Γ/Vanna sensitivity</span>
    `;
  }
};
