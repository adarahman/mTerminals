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

  // Merged Greeks + Net GEX table. One <td> per strike shared by both
  // datasets (previously two separate cards each repeating the strike
  // column). The Δ/Γ/Θ/Vega tabs only swap which Greek fills the CE/PE
  // columns — the Net GEX / Regime columns are always shown alongside.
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
  // IV lookup by strike, off the CHAIN row data (ceIV/peIV) rather than
  // the greeks payload — the greeks array here only ever carried
  // cDelta/pDelta/cGamma/... /netGEX, never a per-leg IV field, which is
  // why g.cIV/g.pIV rendered as -/-. ceIV/peIV are the fields already
  // confirmed live elsewhere (strike-detail panel, chain-depth.js's IV
  // delta tracking, option-chain.js), so reuse those instead of
  // depending on the backend adding a field to a different payload.
  const chainByStrike={};
  filteredChain.forEach(r=>{chainByStrike[r.strike]=r;});
  // getVisibleRangeGreeks (metrics.js, IA redesign step 6) — same
  // visible-range filter as the Greeks/Net GEX Alerts card and Advanced
  // Analytics' Smart Money Ranking; this modal shows the identical
  // scope, just as a full per-strike table instead of a summary.
  const greeks=getVisibleRangeGreeks(srcData, filteredChain);
  if(!greeks.length){el.innerHTML='<div style="font-size:12px;color:var(--txt3);padding:8px 0;">No Greeks/GEX data.</div>';return;}
  const atm=activeAtm(srcData);
  const fieldMap={
    delta:{ceKey:'cDelta',peKey:'pDelta',label:'Delta',ceClr:'var(--red)',peClr:'var(--green)',fmt:v=>fmtN(v,4)},
    gamma:{ceKey:'cGamma',peKey:'pGamma',label:'Gamma×10⁴',ceClr:'var(--amber)',peClr:'var(--amber)',fmt:v=>fmtN(v,4)},
    theta:{ceKey:'cTheta',peKey:'pTheta',label:'Theta/day',ceClr:'var(--red)',peClr:'var(--red)',fmt:v=>fmtN(v,2)},
    vega:{ceKey:'cVega',peKey:'pVega',label:'Vega/1%',ceClr:'var(--green)',peClr:'var(--green)',fmt:v=>fmtN(v,2)},
    // Capital-weighted premium locked (OI x LTP) — pulled from the CHAIN
    // row (cePremiumLocked/pePremiumLocked, wired in via
    // oi.capital_metrics.compute_capital_metrics), not the greeks array,
    // which never carries capital fields. fromChain:true tells the value
    // lookup below to read cRow instead of g.
    capital:{ceKey:'cePremiumLocked',peKey:'pePremiumLocked',label:'Premium ₹',ceClr:'var(--red)',peClr:'var(--green)',fmt:v=>'₹'+fmtK(v),fromChain:true},
  };
  const f=fieldMap[view]||fieldMap.delta;
  // capital view reads off chain rows (cRow, looked up per-strike below),
  // every other view off the greeks array — see fromChain above.
  const valSource = f.fromChain ? chainByStrike : null;
  const grkVals=greeks.map(g=>{
    const src = valSource ? (chainByStrike[g.strike]||{}) : g;
    return Math.max(Math.abs(src[f.ceKey]||0),Math.abs(src[f.peKey]||0));
  });
  const maxGrk=Math.max(...grkVals,0.0001);
  const gexVals=greeks.map(g=>Math.abs(g.netGEX||0));
  const maxGex=Math.max(...gexVals,0.0001);
  // Track fills whatever width its column actually gets (flex), instead
  // of a fixed pixel value — that's what was leaving a big empty gap
  // after Net GEX (28% column) and a smaller one after CE/PE Delta (22%
  // columns): the track never grew past 64px no matter how wide the <td>
  // actually rendered. Now every bar uses its full column, so wider
  // columns just get proportionally longer (more legible) bars instead
  // of dead space.
  function miniBar(v,max,color,fmt){
    const pct=Math.min(Math.abs(v)/max*100,100);
    const clr=color||(v>=0?'var(--green)':'var(--red)');
    return `<div style="display:flex;align-items:center;gap:6px;width:100%;min-width:0;"><div style="position:relative;flex:1 1 auto;min-width:24px;height:8px;background:rgba(255,255,255,0.06);border-radius:3px;overflow:hidden;"><div style="position:absolute;left:0;top:0;bottom:0;width:${pct.toFixed(1)}%;background:${clr};border-radius:3px;"></div></div><span style="flex-shrink:0;font-weight:600;color:${clr};font-family:var(--mono);white-space:nowrap;">${fmt(v)}</span></div>`;
  }
  // computeGammaFlip (metrics.js, IA redesign step 6)
  const flipStrike=computeGammaFlip(greeks);
  const flipStrikeVal=flipStrike?flipStrike.strike:null;
  let h=`<table class="t"><thead><tr>
    <th style="text-align:center;width:64px;">Strike</th>
    <th style="width:64px;">IV% <small>CE/PE</small></th>
    <th style="text-align:left;width:22%;">CE ${f.label}</th>
    <th style="text-align:left;width:22%;">PE ${f.label}</th>
    <th style="text-align:left;padding-left:6px;width:28%;">Net GEX</th>
    <th style="width:50px;text-align:center;">Regime</th>
  </tr></thead><tbody>`;
  greeks.forEach(g=>{
    const ia=g.strike===atm;const sc=ia?' atm-sc':'sc';
    const cRow=chainByStrike[g.strike]||{};
    const valSrc=f.fromChain?cRow:g;
    const ceV=valSrc[f.ceKey]||0;const peV=valSrc[f.peKey]||0;const gexV=g.netGEX||0;
    // Flip strike (regime transition row) gets a dashed top border as a
    // visual anchor — it now sits inline with delta/greek data too.
    const isFlip=flipStrikeVal!=null&&g.strike===flipStrikeVal;
    const rowStyle=isFlip?' style="border-top:1px dashed var(--txt3);"':'';
    h+=`<tr${rowStyle}>
      <td class="${sc}" style="white-space:nowrap;">${fmtI(g.strike)}${ia?' ★':''}</td>
      <td style="white-space:nowrap;"><span style="color:var(--red);">${fmtN(cRow.ceIV,2)}</span> / <span style="color:var(--green);">${fmtN(cRow.peIV,2)}</span></td>
      <td>${miniBar(ceV,maxGrk,f.ceClr,f.fmt)}</td>
      <td>${miniBar(peV,maxGrk,f.peClr,f.fmt)}</td>
      <td style="padding-left:6px;">${miniBar(gexV,maxGex,gexV>=0?'var(--blue)':'var(--red)',v=>fmtN(v,3)+'B')}</td>
      <td style="text-align:center;color:${gexV>=0?'var(--blue)':'var(--red)'};font-weight:600;">${gexV>=0?'Long':'Short'}</td>
    </tr>`;
  });
  h+=`</tbody></table>`;
  el.innerHTML=h;
  // computeNetGEX (metrics.js, IA redesign step 6)
  const totalGEX=computeNetGEX(greeks);
  const footEl=$i('grkgex-footer');
if(footEl){

  let institutionalView = 'Neutral';

  if(totalGEX > 10 && flipStrike && srcData.spot >= flipStrike.strike){
    institutionalView = '🟢 Bullish — Dealer long gamma support';
  }
  else if(totalGEX < -10 && flipStrike && srcData.spot < flipStrike.strike){
    institutionalView = '🔴 Bearish — Dealer short gamma pressure';
  }
  else if(totalGEX > 2){
    institutionalView = '🟡 Mild Bullish — Positive gamma zone';
  }
  else if(totalGEX < -2){
    institutionalView = '🟠 Mild Bearish — Negative gamma zone';
  }

  const gexSummary = srcData.gexSummary && typeof srcData.gexSummary === 'object' ? srcData.gexSummary : null;
  const totalVEX = gexSummary && gexSummary.totalVex != null && Number.isFinite(Number(gexSummary.totalVex)) ? Number(gexSummary.totalVex) : null;
  const totalCEX = gexSummary && gexSummary.totalCex != null && Number.isFinite(Number(gexSummary.totalCex)) ? Number(gexSummary.totalCex) : null;
  const pinStrike = gexSummary && gexSummary.pinStrike != null && Number.isFinite(Number(gexSummary.pinStrike)) ? Number(gexSummary.pinStrike) : null;
  const pinActive = Boolean(gexSummary && gexSummary.pinActive && pinStrike != null);
  footEl.innerHTML=`
    <span title="Sum of netGEX across the visible strikes in this table">
      Total (visible):
      <strong style="color:${sClr(totalGEX)};">
        ${fmtN(totalGEX,3)}B
      </strong>
    </span>

    <span style="color:${totalGEX>=0?'var(--blue)':'var(--red)'};">
      ${totalGEX>=0
        ? 'Dealer long γ — dampens'
        : 'Dealer short γ — amplifies'}
    </span>

    ${flipStrike
      ? `<span>
          Flip:
          <strong>${fmtI(flipStrike.strike)}</strong>
        </span>`
      : ''}

    ${totalVEX!=null
      ? `<span title="Aggregate Vanna Exposure (OI × Vanna × Lot × Spot)">
          VEX:
          <strong style="color:${sClr(totalVEX)};">${fmtN(totalVEX,3)}B</strong>
        </span>`
      : ''}

    ${totalCEX!=null
      ? `<span title="Aggregate Charm Exposure (OI × Charm × Lot × Spot)">
          CEX:
          <strong style="color:${sClr(totalCEX)};">${fmtN(totalCEX,3)}B</strong>
        </span>`
      : ''}

    ${pinActive
      ? `<span title="Dominant |GEX| gamma-pin strike (active within 2 DTE)">
          Pin:
          <strong style="color:var(--warn);">${fmtI(pinStrike)}</strong>
        </span>`
      : ''}

    <span>
      Institutional View:
      <strong>${institutionalView}</strong>
    </span>
  `;
 } 
};
