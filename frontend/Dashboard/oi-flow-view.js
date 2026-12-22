// ============================================================
// oi-flow-view.js
// Split out of panels-views.js. OiFlowView — OI Flow dashboard panel.
// Depends on dashboard-thresholds.js (INST_THRESHOLDS); load after it.
// ============================================================

class OiFlowView {
  constructor() {
    const uiSaved = typeof loadDashboardUiState === 'function' ? loadDashboardUiState() : {};
    this.oiFlowMode = ['oi', 'chg', 'vel'].includes(uiSaved.oiFlowMode) ? uiSaved.oiFlowMode : 'oi';
    this.nativeChartMode = ['combined', 'oi', 'chg', 'vel'].includes(uiSaved.nativeChartMode)
      ? uiSaved.nativeChartMode
      : 'combined';
    this.nativeChartView = uiSaved.nativeChartView === 'bar' ? 'bar' : 'butterfly';
    this.nativeVelocityWindow = [5, 15, 30].includes(Number(uiSaved.nativeVelocityWindow))
      ? Number(uiSaved.nativeVelocityWindow)
      : null;
  }

  buildOiTopMoversStrip(chain, velByStrike, mode){
  let ceStrike=null, ceVal=0, peStrike=null, peVal=0;
  chain.forEach(r=>{
    let ceV, peV;
    if(mode==='vel'){
      const vr=velByStrike[r.strike]||{};
      ceV=vr.ceDOI||0; peV=vr.peDOI||0;
    }else if(mode==='oi'){
      ceV=r.ceOI||0; peV=r.peOI||0;
    }else{
      ceV=r.ceChgOI||0; peV=r.peChgOI||0;
    }
    if(ceStrike===null||ceV>ceVal){ceVal=ceV;ceStrike=r.strike;}
    if(peStrike===null||peV>peVal){peVal=peV;peStrike=r.strike;}
  });
  if(ceStrike===null && peStrike===null) return '';
  const lbl=mode==='oi'?'Biggest CE OI':mode==='vel'?`Biggest CE Vel (${_velWin}m)`:'Biggest CE build';
  const lblPe=mode==='oi'?'Biggest PE OI':mode==='vel'?`Biggest PE Vel (${_velWin}m)`:'Biggest PE build';
  const ceHtml = ceStrike!==null ? `<span style="color:var(--txt3);">${lbl} <span style="color:var(--ce);font-weight:600;">${fmtI(ceStrike)} ▲${fmtK(ceVal)}</span></span>` : '';
  const peHtml = peStrike!==null ? `<span style="color:var(--txt3);">${lblPe} <span style="color:var(--pe);font-weight:600;">${fmtI(peStrike)} ▲${fmtK(peVal)}</span></span>` : '';
  return [ceHtml, peHtml].filter(Boolean).join('<span style="color:var(--border);">|</span>');
}

  buildOiFlowRows(chain, atm, maxOI, velByStrike, velMax, mode){
  // The native modal has substantially more horizontal room than the old
  // compact card. Use it so small OI/change proportions remain legible.
  const BFLY_MAX=260;
  const COMBINED_MIN_BAR=18;
  const COMBINED_MIN_SEG=8;
  const alignedFigure=(value)=>{
    const match=String(value).match(/^([+-]?)(\d+)(?:\.(\d+))?([KL]?)$/);
    if(!match) return value;
    let [,sign,whole,fraction='',suffix='']=match;
    fraction=fraction ? fraction.padEnd(2,'0') : '00';
    return `<span class="oi-aligned-number"><span class="oi-number-leading">${sign}${whole}</span><span class="oi-number-fraction">${fraction?'.'+fraction:'&nbsp;'}</span><span class="oi-number-suffix">${suffix||'&nbsp;'}</span></span>`;
  };
  const combinedBar=(baseClass,color,width,currentOI,chgOI,anchorRight)=>{
    const w=Math.max(Math.round(width),1);
    const outer=`width:${w}px;background:${color};border:1px solid ${color};position:relative;overflow:hidden;box-sizing:border-box;`;
    if(!chgOI||!currentOI) return `<div class="${baseClass}" style="${outer}"></div>`;
    // Keep the true ratio for normal changes; reserve an 8px visual floor
    // only for tiny non-zero changes so dotted/hollow direction is still
    // recognizable. The exact value below the bar preserves precision.
    const seg=Math.min(Math.max(Math.round(Math.min(Math.abs(chgOI)/Math.abs(currentOI),1)*w),COMBINED_MIN_SEG),w);
    const side=anchorRight?'right:0;':'left:0;';
    if(chgOI>0){
      return `<div class="${baseClass} oi-combined-bar increase" style="${outer}" title="OI increase: dotted segment">
        <span class="oi-combined-segment oi-increase-segment" style="${side}width:${seg}px;"></span>
      </div>`;
    }
    return `<div class="${baseClass} oi-combined-bar decrease" style="${outer}" title="OI decrease: hollow segment">
      <span class="oi-combined-segment oi-decrease-segment" style="${side}width:${seg}px;${anchorRight?'border-left':'border-right'}:1px dashed ${color};"></span>
    </div>`;
  };
  const maxDOI=Math.max(...chain.map(r=>Math.max(Math.abs(r.ceChgOI||0),Math.abs(r.peChgOI||0))),1);
  let html='';
  chain.forEach(r=>{
    let ceV,peV,maxV,ceClr,peClr,signed;
    if(mode==='combined'){
      ceV=r.ceOI||0; peV=r.peOI||0; maxV=maxOI;
      ceClr='var(--ce)'; peClr='var(--pe)'; signed=false;
    }else if(mode==='chg'){
      ceV=r.ceChgOI||0; peV=r.peChgOI||0; maxV=maxDOI;
      ceClr=ceOiChgClr(ceV); peClr=sClr(peV); signed=true;
    }else if(mode==='vel'){
      const vr=velByStrike[r.strike]||{};
      ceV=vr.ceDOI!=null?vr.ceDOI:0; peV=vr.peDOI!=null?vr.peDOI:0; maxV=velMax;
      ceClr=ceOiChgClr(ceV); peClr=sClr(peV); signed=true;
    }else{
      ceV=r.ceOI||0; peV=r.peOI||0; maxV=maxOI;
      ceClr='var(--ce)'; peClr='var(--pe)'; signed=false;
    }
    const minBar=mode==='combined'?COMBINED_MIN_BAR:3;
    const cW=Math.max(Math.round(Math.abs(ceV)/maxV*BFLY_MAX),minBar);
    const pW=Math.max(Math.round(Math.abs(peV)/maxV*BFLY_MAX),minBar);
    const ia=r.atm||r.strike===atm;
    const sPCR=r.ceOI>0?(r.peOI||0)/r.ceOI:0;
    const pcrClr=sPCR>1?'var(--green)':sPCR<1?'var(--red)':'var(--txt3)';
    let ceLbl=(signed&&ceV>=0?'+':'')+fmtK(ceV);
    let peLbl=(signed&&peV>=0?'+':'')+fmtK(peV);
    if(mode==='combined'){
      const ceChg=r.ceChgOI||0, peChg=r.peChgOI||0;
      ceLbl = `<span class="oi-combined-oi">${alignedFigure(ceLbl)}</span><small class="oi-combined-change" style="color:${ceOiChgClr(ceChg)}">${alignedFigure((ceChg>=0?'+':'')+fmtK(ceChg))}</small>`;
      peLbl = `<span class="oi-combined-oi">${alignedFigure(peLbl)}</span><small class="oi-combined-change" style="color:${sClr(peChg)}">${alignedFigure((peChg>=0?'+':'')+fmtK(peChg))}</small>`;
    }
    const ceBar=mode==='combined'
      ?combinedBar('oi-ce-bar',ceClr,cW,r.ceOI||0,r.ceChgOI||0,false)
      :`<div class="oi-ce-bar" style="width:${cW}px;background:${ceClr};"></div>`;
    const peBar=mode==='combined'
      ?combinedBar('oi-pe-bar',peClr,pW,r.peOI||0,r.peChgOI||0,true)
      :`<div class="oi-pe-bar" style="width:${pW}px;background:${peClr};"></div>`;
    html+=`<div class="oi-bfly-wrap" style="${ia?'background:rgba(18,184,134,0.06);border-radius:4px;padding:3px 4px;':''}">
      <span class="oi-bfly-fig" style="text-align:right;color:${ceClr};">${ceLbl}</span>
      <div class="oi-bfly-ce-track">${ceBar}</div>
      <span class="oi-bfly-strike" style="${ia?'color:var(--green);font-weight:600;':''}">${fmtI(r.strike)}${ia?' ★':''}</span>
      <div class="oi-bfly-pe-track">${peBar}</div>
      <span class="oi-bfly-fig" style="text-align:left;color:${peClr};">${peLbl}</span>
      <span class="oi-bfly-pcr" style="color:${pcrClr};">(${fmtN(sPCR,2)})</span>
    </div>`;
  });
  return html;
}

  switchOiFlowTab(mode,el){
  _oiFlowMode=mode;
  if (typeof saveDashboardUiState === 'function') saveDashboardUiState({ oiFlowMode: mode });
  const grp=el?el.closest('#oi-flow-tabs'):document.getElementById('oi-flow-tabs');
  if(grp){grp.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active-oif'));}
  if(el) el.classList.add('active-oif');
  const lbl=document.getElementById('oi-flow-label');
  if(lbl) lbl.textContent=oiFlowLabel(mode);
  _rerenderChainPanels();
}

  renderNativeChart(mode){
  this.nativeChartMode = mode || this.nativeChartMode || 'oi';
  const target = document.getElementById('oi-flow-native-content');
  if(!target) return;
  const isCommodity = window.dashboardInstrumentMode === 'commodity';
  const d = (isCommodity && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function')
    ? (typeof window.commodityPrices._projectSharedData === 'function'
      ? window.commodityPrices._projectSharedData(window.commodityPrices._toSharedDashboardData())
      : window.commodityPrices._toSharedDashboardData())
    : (_data || (app.data && app.data.store && app.data.store.state));
  const chain = d && typeof getFilteredChain === 'function' ? getFilteredChain(d) : [];
  if(!chain.length){
    target.innerHTML = '<div class="oic-empty">Awaiting option-chain data…</div>';
    return;
  }
  const atm = activeAtm(d);
  const maxOI = Math.max(...chain.map(r=>Math.max(Math.abs(r.ceOI||0),Math.abs(r.peOI||0))),1);
  let renderMode = this.nativeChartMode;
  let velByStrike = {}, velMax = 1;
  if(this.nativeChartMode === 'chg' && this.nativeVelocityWindow){
    const block = (d.oiVelocity||[]).find(b=>Number(b.window)===Number(this.nativeVelocityWindow));
    if(block && block.rows){
      block.rows.forEach(r=>{velByStrike[r.strike]=r;});
      velMax=Math.max(...chain.map(r=>{const v=velByStrike[r.strike]||{};return Math.max(Math.abs(v.ceDOI||0),Math.abs(v.peDOI||0));}),1);
      renderMode='vel';
    }
  }
  const modeLabel = this.nativeChartMode === 'combined' ? 'Combined OI + ΔOI'
    : renderMode === 'vel' ? `OI Change Velocity (${this.nativeVelocityWindow}m)`
    : this.nativeChartMode === 'chg' ? 'Intraday Change in OI' : 'Open Interest';
  const movers = this.buildOiTopMoversStrip(chain, velByStrike, renderMode);
  target.innerHTML = `
    <div class="oi-native-summary"><strong>${modeLabel}</strong><span>${movers}</span><span>CE <b style="color:var(--ce)">■</b> · PE <b style="color:var(--pe)">■</b> · ${this.nativeChartMode==='combined'?'Dotted = increase · Hollow = decrease · ':''}★ ATM</span></div>
    <div class="oi-native-colhead"><span>CE</span><span>CE Flow</span><span>Strike</span><span>PE Flow</span><span>PE</span><span>PCR</span></div>
    ${this.nativeChartView==='bar'
      ?'<div class="oi-native-bar-wrap"><canvas id="oi-native-bar-canvas" role="img" aria-label="CE and PE open interest flow by strike"></canvas></div>'
      :`<div class="oi-native-chart">${this.buildOiFlowRows(chain, atm, maxOI, velByStrike, velMax, renderMode)}</div>`}`;
  document.querySelectorAll('[data-oi-native-mode]').forEach(btn=>{
    const active = btn.dataset.oiNativeMode === this.nativeChartMode;
    btn.classList.toggle('active-oif', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const velocityTabs=document.getElementById('oi-native-velocity-tabs');
  if(velocityTabs) velocityTabs.hidden=this.nativeChartMode!=='chg';
  document.querySelectorAll('[data-oi-vel-window]').forEach(btn=>{
    const active=Number(btn.dataset.oiVelWindow)===Number(this.nativeVelocityWindow||0);
    btn.classList.toggle('active-oif',active);
    btn.setAttribute('aria-pressed',String(active));
  });
  document.querySelectorAll('[data-oi-native-view]').forEach(btn=>{
    const active=btn.dataset.oiNativeView===this.nativeChartView;
    btn.classList.toggle('active-oif',active);
    btn.setAttribute('aria-pressed',String(active));
  });
  const oiRangeGroup = document.getElementById('range-tabs-oi');
  if(oiRangeGroup && typeof _chainRange !== 'undefined'){
    const label = _chainRange === 9999 ? 'All' : '±' + _chainRange;
    oiRangeGroup.querySelectorAll('.tab-btn').forEach(btn=>{
      const active = btn.textContent.trim() === label;
      btn.classList.toggle('active-range', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }
  if(this.nativeChartView==='bar') requestAnimationFrame(()=>this.renderNativeBarChart(chain,atm,renderMode,velByStrike,velMax));
}

  switchNativeChart(mode, el){
  if (typeof saveDashboardUiState === 'function') saveDashboardUiState({ nativeChartMode: mode });
  this.renderNativeChart(mode);
  if(el) el.focus();
}

  setNativeVelocity(windowMin, el){
  this.nativeVelocityWindow=Number(windowMin)||null;
  if (typeof saveDashboardUiState === 'function') {
    saveDashboardUiState({ nativeChartMode: 'chg', nativeVelocityWindow: this.nativeVelocityWindow });
  }
  this.renderNativeChart('chg');
  if(el) el.focus();
}

  switchNativeView(view, el){
  this.nativeChartView=view==='bar'?'bar':'butterfly';
  if (typeof saveDashboardUiState === 'function') saveDashboardUiState({ nativeChartView: this.nativeChartView });
  this.renderNativeChart(this.nativeChartMode);
  if(el) el.focus();
}

  renderNativeBarChart(chain,atm,mode,velByStrike,velMax){
  const canvas=document.getElementById('oi-native-bar-canvas');
  if(!canvas||!chain.length)return;
  const wrap=canvas.parentElement,W=Math.max(640,wrap.clientWidth-8),H=Math.max(360,wrap.clientHeight-8);
  const ctx=sizeCanvasIfChanged(canvas,W,H);
  const cs=getComputedStyle(document.documentElement),ce=cs.getPropertyValue('--ce').trim()||'#fa5252',pe=cs.getPropertyValue('--pe').trim()||'#12b886';
  const txt=cs.getPropertyValue('--text-tertiary').trim()||'#868e96',border=cs.getPropertyValue('--border').trim()||'#333',bg=cs.getPropertyValue('--bg-0').trim()||'#0b0e14';
  const L=52,R=18,T=26,B=48,cw=W-L-R,ch=H-T-B,zero=mode==='oi'||mode==='combined'?H-B:T+ch/2;
  const values=chain.map(r=>{const v=velByStrike[r.strike]||{};return mode==='vel'?[v.ceDOI||0,v.peDOI||0]:mode==='chg'?[r.ceChgOI||0,r.peChgOI||0]:[r.ceOI||0,r.peOI||0];});
  const max=Math.max(...values.flat().map(Math.abs),1),slot=cw/chain.length,bw=Math.max(3,Math.min(18,slot*.32));
  ctx.clearRect(0,0,W,H);ctx.strokeStyle=border;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(L,zero);ctx.lineTo(W-R,zero);ctx.stroke();
  const drawPattern=(x,y,w,h,delta,color)=>{if(!delta)return;const seg=Math.min(Math.max(Math.abs(delta)/(max||1)*Math.abs(h),8),Math.abs(h));const sy=y;if(delta<0){ctx.fillStyle=bg;ctx.fillRect(x,sy,w,seg);ctx.strokeStyle=color;ctx.setLineDash([3,2]);ctx.strokeRect(x,sy,w,seg);ctx.setLineDash([]);}else{ctx.fillStyle='rgba(255,255,255,.72)';for(let dx=x+2;dx<x+w;dx+=4)for(let dy=sy+2;dy<sy+seg;dy+=4){ctx.beginPath();ctx.arc(dx,dy,1,0,Math.PI*2);ctx.fill();}}};
  chain.forEach((r,i)=>{const x=L+i*slot+slot/2;values[i].forEach((v,j)=>{const positiveOnly=mode==='oi'||mode==='combined',h=(positiveOnly?-1:-Math.sign(v))*Math.abs(v)/max*(positiveOnly?ch:ch/2),bx=x+(j?1:-1)*(bw/2)+(j?0:-bw),by=zero+(h<0?h:0);ctx.fillStyle=j?pe:ce;ctx.fillRect(bx,by,bw,Math.max(Math.abs(h),1));if(mode==='combined')drawPattern(bx,by,bw,Math.max(Math.abs(h),1),j?(r.peChgOI||0):(r.ceChgOI||0),j?pe:ce);});if(i===0||i===chain.length-1||r.atm||r.strike===atm||i%Math.max(1,Math.ceil(chain.length/7))===0){ctx.fillStyle=r.strike===atm?'#fcc419':txt;ctx.font='9px JetBrains Mono,monospace';ctx.textAlign='center';ctx.fillText(fmtI(r.strike),x,H-B+16);}});
  ctx.fillStyle=ce;ctx.fillRect(L,T-14,9,9);ctx.fillStyle=txt;ctx.textAlign='left';ctx.fillText('CE',L+13,T-6);ctx.fillStyle=pe;ctx.fillRect(L+42,T-14,9,9);ctx.fillStyle=txt;ctx.fillText('PE',L+55,T-6);
}

  getCapitalFlowSnapshotSummary(chain, dashboardData){
  const valueFor = (row, side) => {
    const prefix = side === 'ce' ? 'ce' : 'pe';
    const suppliedRaw = row[`${prefix}CapitalFlow`];
    const changeRaw = row[`${prefix}ChgOI`];
    const ltpRaw = row[`${prefix}LTP`];
    const supplied = suppliedRaw == null || suppliedRaw === '' ? NaN : Number(suppliedRaw);
    const change = changeRaw == null || changeRaw === '' ? NaN : Number(changeRaw);
    const ltp = ltpRaw == null || ltpRaw === '' ? NaN : Number(ltpRaw);
    if(Number.isFinite(change) && Number.isFinite(ltp)) return change * ltp;
    return Number.isFinite(supplied) ? supplied : null;
  };
  const totalFor = side => {
    const values = (chain || []).map(row => valueFor(row, side)).filter(value => value != null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const rowCeFlow = totalFor('ce');
  const rowPeFlow = totalFor('pe');
  const backendCe = Number(dashboardData?.totalCeCapitalFlow);
  const backendPe = Number(dashboardData?.totalPeCapitalFlow);
  const ceFlow = rowCeFlow != null ? rowCeFlow
    : Number.isFinite(backendCe) ? backendCe : null;
  const peFlow = rowPeFlow != null ? rowPeFlow
    : Number.isFinite(backendPe) ? backendPe : null;
  const backendNet = Number(dashboardData?.netCapitalFlow);
  const netFlow = rowCeFlow != null && rowPeFlow != null
    ? rowPeFlow - rowCeFlow
    : ceFlow != null && peFlow != null ? peFlow - ceFlow
    : Number.isFinite(backendNet) ? backendNet : null;
  const isCurrency = dashboardData?.instrument === 'CDS_FUT';
  const refreshDelta = isCurrency && dashboardData?.capitalFlowBaselineStatus === 'refresh_delta';
  const baselineUnavailable = isCurrency && dashboardData?.capitalFlowBaselineStatus !== 'ready' && !refreshDelta;
  const hasData = !baselineUnavailable && (ceFlow != null || peFlow != null);
  const flowScopeTitle = baselineUnavailable
    ? 'Currency session flow requires a previous-close OI baseline. The provider does not supply previous-close option OI.'
    : refreshDelta ? 'OI change since previous option-chain refresh × LTP · visible strike range'
    : 'Day-session ΔOI × LTP · visible strike range';
  const tone = netFlow == null ? 'neutral' : netFlow > 0 ? 'bullish' : netFlow < 0 ? 'bearish' : 'neutral';
  return {ceFlow, peFlow, netFlow, hasData, baselineUnavailable, refreshDelta, flowScopeTitle, tone};
  }

  buildCapitalFlowSnapshotHtml(chain, dashboardData, initiallyOpen=false){
  const {ceFlow, peFlow, netFlow, hasData, baselineUnavailable, flowScopeTitle, tone} =
    this.getCapitalFlowSnapshotSummary(chain, dashboardData);
  const fmtCapital = (value, signed=true) => {
    if(value == null || !Number.isFinite(value)) return '—';
    const amount = Math.abs(value), sign = signed ? value > 0 ? '+' : value < 0 ? '−' : '' : '';
    if(amount >= 1e12) return `${sign}₹${(amount/1e12).toFixed(2)} lakh Cr`;
    if(amount >= 1e7) return `${sign}₹${(amount/1e7).toFixed(2)}Cr`;
    if(amount >= 1e5) return `${sign}₹${(amount/1e5).toFixed(1)}L`;
    if(amount >= 1e3) return `${sign}₹${(amount/1e3).toFixed(1)}K`;
    return `${sign}₹${Math.round(amount)}`;
  };
  const sumNullableField = field => {
    const values = (chain || []).map(row => row[field]).filter(value => value != null && value !== '').map(Number).filter(Number.isFinite);
    return values.length ? values.reduce((sum,value) => sum + value,0) : null;
  };
  const sumNullablePair = (ceField,peField) => {
    const ce = sumNullableField(ceField), pe = sumNullableField(peField);
    return ce == null && pe == null ? null : (ce || 0) + (pe || 0);
  };
  const totalPremiumLocked = sumNullablePair('cePremiumLocked','pePremiumLocked');
  const totalPremiumTurnover = sumNullablePair('cePremiumTurnover','pePremiumTurnover');
  const totalNotional = sumNullablePair('ceNotionalExposure','peNotionalExposure');
  const topCapital = (chain || []).map(row => ({
    strike:row.strike,
    value:(Number(row.cePremiumLocked)||0)+(Number(row.pePremiumLocked)||0),
  })).filter(row => row.value > 0).sort((a,b) => b.value-a.value)[0] || null;
  const contextItem = (label,value,description) => `<span class="capital-context-mini-item" title="${label}: ${description}"><span>${label}</span><strong>${value}</strong></span>`;
  const capitalContextHtml = `<div class="capital-context-mini" aria-label="Capital Context">
    <span class="capital-context-mini-title">Capital Context</span>
    ${contextItem('Premium locked',fmtCapital(totalPremiumLocked,false),'positioned premium')}
    ${contextItem('Premium turnover',fmtCapital(totalPremiumTurnover,false),'session activity')}
    ${contextItem('Gross strike notional',fmtCapital(totalNotional,false),'exposure scale, not cash deployed')}
    ${contextItem('Concentration',topCapital?fmtI(topCapital.strike):'—','highest visible premium strike')}
  </div>`;
  const fmtAction = value => value == null ? 'unavailable'
    : value > 0 ? 'premium OI added' : value < 0 ? 'premium OI unwound' : 'no net change';
  const tag = hasData ? 'details' : 'div';
  const summaryTag = hasData ? 'summary' : 'div';
  const emptyMessage = baselineUnavailable ? 'Previous-close OI baseline required'
    : 'Awaiting capital-flow data';
  return `
  <${tag} class="oi-snap-card capital-flow-snap ${tone}${hasData?'':' oi-snap-card--empty'}" data-capital-flow-available="${hasData}" ${hasData?`${initiallyOpen?'open':''} ontoggle="window._marketDisclosureState.oiSummary=this.open;document.querySelectorAll('#chain-summary-card details.oi-snap-card:not(.oi-snap-card--empty)').forEach(card=>{if(card!==this&&card.open!==this.open)card.open=this.open})"`:''}>
    <${summaryTag} class="oi-snap-card-top" ${hasData?'aria-label="Toggle Capital Flow details"':''}>
      <div class="oi-snap-title" title="${flowScopeTitle}">Capital Flow</div>
      <span class="oi-snap-head-net" title="${flowScopeTitle}"><small>Net ΔCapital · PE−CE</small><strong data-live-capital-flow style="color:${hasData?netFlow>0?'var(--pos)':netFlow<0?'var(--neg)':'var(--text-primary)':'var(--text-tertiary)'}">${hasData?fmtCapital(netFlow):'Unavailable'}</strong></span>
      ${hasData?'<span class="oi-snap-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>':''}
      ${capitalContextHtml}
    </${summaryTag}>
    ${hasData?`<div class="oi-snap-details-body capital-flow-snapshot-body">
      <div class="oi-flow-values" aria-label="Call and put session capital flow">
        <div class="oi-flow-value ce"><span>CE</span><strong>${fmtCapital(ceFlow)}</strong><small>${fmtAction(ceFlow)}</small></div>
        <div class="oi-flow-value pe"><span>PE</span><strong>${fmtCapital(peFlow)}</strong><small>${fmtAction(peFlow)}</small></div>
      </div>
    </div>`:`<div class="oi-snap-empty-note">${emptyMessage}</div>`}
  </${tag}>`;
  }

  buildOiFlowSummaryHtml(chain, atm, velByStrike, oiVelocity, dashboardData){
  const currentCapitalFlowDetails = document.querySelector(
    '#market-capital-flow-grid #oi-flow-summary-card .capital-flow-section, #commodity-capital-flow #oi-flow-summary-card .capital-flow-section',
  );
  const capitalFlowIsOpen = Boolean(currentCapitalFlowDetails && currentCapitalFlowDetails.open);
  if(!chain || !chain.length){
    return `
  <div class="oic-card" id="oi-flow-summary-card">
    <div class="oic-empty">Awaiting chain data…</div>
  </div>`;
  }

  // Capital Flow is day-session deployed-capital change (ΔOI × LTP), shown
  // alongside current capital concentration (premium locked, OI × LTP).
  // Flow and separate intraday velocity measures have different time bases;
  // velocity uses its own 5/15/30-minute OI deltas. OI is already lot-scaled;
  // turnover alone converts raw volume contracts, so the client must not
  // apply another lot-size multiplier.
  // These values use the backend-provided per-strike ceCapitalFlow/
  // peCapitalFlow fields and therefore remain distinct from premium locked.
  const nullableTotal = (field) => {
    const values = chain.map((r) => r[field]).filter((v) => v != null && v !== '').map(Number).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const nullablePair = (ceField, peField) => {
    const ce = nullableTotal(ceField), pe = nullableTotal(peField);
    return ce == null && pe == null ? null : (ce || 0) + (pe || 0);
  };
  // Some provider snapshots carry valid ChgOI and LTP but leave the
  // precomputed capital-flow field at its numeric placeholder zero. Since
  // the canonical definition is exactly ChgOI × LTP, recover it from the
  // same serialized row instead of presenting a false zero. A genuine
  // zero remains zero when ChgOI itself is zero.
  const capitalFlowFor = (row, side) => {
    const prefix = side === 'ce' ? 'ce' : 'pe';
    const rawSupplied = row[`${prefix}CapitalFlow`];
    const rawChgOi = row[`${prefix}ChgOI`];
    const rawLtp = row[`${prefix}LTP`];
    const supplied = rawSupplied == null || rawSupplied === '' ? NaN : Number(rawSupplied);
    const chgOi = rawChgOi == null || rawChgOi === '' ? NaN : Number(rawChgOi);
    const ltp = rawLtp == null || rawLtp === '' ? NaN : Number(rawLtp);
    if(Number.isFinite(chgOi) && Number.isFinite(ltp)) return chgOi * ltp;
    return Number.isFinite(supplied) ? supplied : null;
  };
  const totalFlow = side => {
    const values = chain.map(row => capitalFlowFor(row, side)).filter(value => value != null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  const rowCeFlow = totalFlow('ce');
  const rowPeFlow = totalFlow('pe');
  const backendCeFlow = Number(dashboardData?.totalCeCapitalFlow);
  const backendPeFlow = Number(dashboardData?.totalPeCapitalFlow);
  const totalCeFlow = rowCeFlow != null ? rowCeFlow
    : Number.isFinite(backendCeFlow) ? backendCeFlow : null;
  const totalPeFlow = rowPeFlow != null ? rowPeFlow
    : Number.isFinite(backendPeFlow) ? backendPeFlow : null;
  const backendNetFlow = Number(dashboardData?.netCapitalFlow);
  const netCapitalFlow = rowCeFlow != null && rowPeFlow != null
    ? rowPeFlow - rowCeFlow
    : totalCeFlow != null && totalPeFlow != null ? totalPeFlow - totalCeFlow
    : Number.isFinite(backendNetFlow) ? backendNetFlow : null;
  const totalPremiumLocked = nullablePair('cePremiumLocked', 'pePremiumLocked');
  const totalPremiumTurnover = nullablePair('cePremiumTurnover', 'pePremiumTurnover');
  const totalNotionalExposure = nullablePair('ceNotionalExposure', 'peNotionalExposure');
  const isCommodity = dashboardData?.instrument === 'MCX_FUT';
  const isCurrency = dashboardData?.instrument === 'CDS_FUT';
  const refreshDelta = isCurrency && dashboardData?.capitalFlowBaselineStatus === 'refresh_delta';
  const flowScope = isCurrency
    ? refreshDelta ? 'Refresh-to-refresh ΔOI × LTP · visible range' : 'Currency session flow requires a previous-close OI baseline'
    : 'Day-session ΔOI × LTP · visible range';
  const verdictLabel = isCommodity
    ? 'Day-session capital-weighted flow verdict'
    : 'Capital-weighted session verdict';
  const baselineStatus = dashboardData?.capitalFlowBaselineStatus;
  const baselineMessage = {
    loading: 'loading previous-close baseline',
    pending: 'previous-close baseline pending',
    partial: 'partial previous-close baseline',
    unsupported: 'provider does not supply previous-close option OI',
    unavailable: 'previous-close baseline unavailable',
  }[baselineStatus];
  const flowSummaryScope = isCurrency
    ? (baselineStatus === 'ready' ? 'Session · visible strikes' : refreshDelta ? 'Since prior update · visible strikes' : 'Previous-close baseline required')
    : isCommodity ? 'Day session · visible strikes' : 'Session · visible strikes';
  const baselineQualifier = (isCommodity || isCurrency) && baselineMessage
    ? ` · ${baselineMessage}`
    : '';
  const capitalByStrike = chain.map((r) => ({
    strike:r.strike,
    value:(Number(r.cePremiumLocked)||0)+(Number(r.pePremiumLocked)||0)
  })).filter((r) => r.value > 0).sort((a,b) => b.value-a.value);
  const topCapital = capitalByStrike[0] || null;
  const topCapitalPct = topCapital && totalPremiumLocked > 0 ? topCapital.value / totalPremiumLocked * 100 : null;
  let topCeFlow = null, topPeFlow = null;
  chain.forEach((r) => {
    const ceFlow = capitalFlowFor(r, 'ce'), peFlow = capitalFlowFor(r, 'pe');
    if (ceFlow != null && (!topCeFlow || Math.abs(ceFlow) > Math.abs(topCeFlow.value))) topCeFlow = {strike:r.strike, value:ceFlow};
    if (peFlow != null && (!topPeFlow || Math.abs(peFlow) > Math.abs(topPeFlow.value))) topPeFlow = {strike:r.strike, value:peFlow};
  });
  const fmtCapital = (v, signed=true) => {
    if(v==null || isNaN(v)) return '—';
    const a=Math.abs(v), sign=signed?(v>0?'+':v<0?'-':''):'';
    if(a>=1e12) return sign+'₹'+(a/1e12).toFixed(2)+' lakh Cr';
    if(a>=1e7) return sign+'₹'+(a/1e7).toFixed(2)+'Cr';
    if(a>=1e5) return sign+'₹'+(a/1e5).toFixed(2)+'L';
    if(a>=1e3) return sign+'₹'+(a/1e3).toFixed(1)+'K';
    return sign+'₹'+Math.round(a);
  };
  const capitalMetric = (label, value, qualifier) => value == null || !Number.isFinite(Number(value))
    ? ''
    : `<div title="${label}: ${escapeHtml(qualifier || 'Capital metric')}"><span>${label}</span><strong>${fmtCapital(value,false)}</strong></div>`;
  const flowAction = (v) => v==null ? 'unavailable' : v>0 ? 'premium OI added' : v<0 ? 'premium OI unwound' : 'no net change';
  const netFlowRead = netCapitalFlow==null && isCurrency && refreshDelta
    ? 'Currency refresh-to-refresh capital flow appears after the next option-chain update.'
    : netCapitalFlow==null && isCurrency
    ? 'Currency quotes include current option OI but no previous-close OI baseline; session capital flow is unavailable.'
    : isCurrency && refreshDelta
    ? 'Currency capital flow uses OI changes since the previous option-chain refresh; it is not a full-session total.'
    : netCapitalFlow==null ? 'Net flow is unavailable.'
    : netCapitalFlow>0 ? 'Put-side flow leads call-side flow; a bullish positioning tilt, not proof of fresh buying.'
    : netCapitalFlow<0 ? 'Call-side flow leads put-side flow; a bearish positioning tilt, not proof of fresh writing.'
    : isCurrency && refreshDelta ? 'Call- and put-side refresh flow are balanced.'
    : 'Call- and put-side day-session flow are balanced.';
  const sessionTone = netCapitalFlow==null ? 'neutral' : netCapitalFlow>0 ? 'bullish' : netCapitalFlow<0 ? 'bearish' : 'neutral';
  const sessionTitle = netCapitalFlow==null ? 'Session flow unavailable'
    : netCapitalFlow>0 ? 'Put-side flow leads · Bullish tilt'
    : netCapitalFlow<0 ? 'Call-side flow leads · Bearish tilt'
    : 'Call and put flow balanced';

  // Total PE/CE OI + PCR across the visible chain is intentionally NOT
  // recomputed here — it's the exact same aggregate the Option Chain
  // Snapshot card's "OI SUMMARY" block already shows (same getFilteredChain()
  // source), so showing it a second time here was a straight duplicate, not
  // an independent read.
  //
  // NOTE: the ATM strike's own OI/PCR tile that used to sit here was
  // removed in favor of the unusual Vol/OI readout below.
  //
  // NOTE: the "🏛️ Biggest Build" tile that used to sit here (Biggest CE
  // OI / Biggest PE OI) was removed — it's now
  // shown in the Decision Engine verdict box as "CE Wall"/"PE Wall" (same
  // computation, same style, just relabeled to match the wall terminology
  // used everywhere else on that card), so keeping a second copy here was
  // a straight duplicate. See renderDecisionBoxHtml in chain-template.js.
  //
  // The former standalone Butterfly/Bar page was removed because it
  // visualized the same canonical option-chain values. This native card
  // remains the single OI Flow summary inside the dashboard.

  // Unusual Vol/OI readout: #oi-flow-block-summary is a plain
  // placeholder here, not a computed value — this card doesn't scan for
  // for raw block prints itself. simRenderVolGrid() (simulator-view.js) already
  // runs that ratio scan every tick/scenario-slider move for the Vol/OI
  // Velocity by Strike panel; it now writes its "N high Vol/OI flags •
  // strongest STRIKE SIDE" result straight into
  // this element instead of its old home (#sdt-voi-summary), so the
  // content moved here rather than being duplicated. See the tick
  // pipeline in chain-renderer.js: this card's outerHTML is patched
  // before simInit()/simRenderVolGrid() runs in the same tick, so the
  // element below always exists by the time the real content is written
  // into it.
  //
  // Renders as a plain caption line now, not a boxed .oic-tile (own
  // background/border/icon-chip/uppercase label) — that nested-card
  // treatment made this read as its own alienated block sitting below
  // Vol/OI Velocity rather than that panel's own high-ratio readout,
  // even though #sdt-panel's header above already says "(Block
  // Detection)" so the tile's icon+label were pure duplication anyway.
  return `
  <div class="oic-card" id="oi-flow-summary-card">
    <details class="capital-flow-section oi-flow-frame ${sessionTone}" ${capitalFlowIsOpen ? 'open' : ''}>
      <summary class="oi-flow-frame-heading" aria-label="Toggle Capital Flow details">
        <div class="oi-flow-title-block">
          <span class="oi-flow-title">Capital Flow</span>
          <span class="oi-flow-subtitle">${escapeHtml(flowSummaryScope)}</span>
        </div>
        <div class="oi-flow-summary-right">
          <span class="oi-flow-header-tilt ${sessionTone}" title="${escapeHtml(netFlowRead)}">${netCapitalFlow==null ? 'Baseline needed' : netCapitalFlow>0 ? 'Bullish tilt' : netCapitalFlow<0 ? 'Bearish tilt' : 'Balanced'}</span>
          <span class="oi-flow-header-net" title="${escapeHtml(`${flowScope}${baselineQualifier}. ${netFlowRead}`)}"><span>Net PE−CE</span><strong>${fmtCapital(netCapitalFlow)}</strong></span>
          <span class="oi-flow-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>
        </div>
      </summary>

      <div class="oi-flow-content-grid">
        <section class="oi-flow-context" aria-labelledby="oi-flow-context-title">
          <div class="oi-flow-section-heading">
            <span class="oi-flow-step" id="oi-flow-context-title" tabindex="0" title="Scale and concentration, not directional signals">Capital context</span>
          </div>
          <div class="capital-foundation-strip" aria-label="Stage 1 capital metrics">
          ${capitalMetric('Premium locked',totalPremiumLocked,'positioned premium')}
          ${capitalMetric('Premium turnover',totalPremiumTurnover,'session activity')}
          ${capitalMetric('Gross strike notional',totalNotionalExposure,'exposure scale, not cash deployed')}
          </div>
          ${topCapital ? `<div class="capital-concentration-note"><strong>Concentration:</strong> <button class="strike-link" onclick="event.stopPropagation();openOptionChainAtStrike(${topCapital.strike})">${fmtI(topCapital.strike)}</button> holds ${fmtN(topCapitalPct,1)}% of visible premium locked.</div>` : ''}
        </section>

        <section class="oi-flow-values" aria-label="Capital flow verdict and CE, PE values">
          <div class="oi-flow-value ce">
            <span>CE</span><strong>${fmtCapital(totalCeFlow)}</strong>
            <small>${flowAction(totalCeFlow)} · lead ${topCeFlow ? `<button class="strike-link ce" onclick="event.stopPropagation();openOptionChainAtStrike(${topCeFlow.strike})">${fmtI(topCeFlow.strike)}</button>` : '—'}</small>
          </div>
          <div class="oi-flow-value pe">
            <span>PE</span><strong>${fmtCapital(totalPeFlow)}</strong>
            <small>${flowAction(totalPeFlow)} · lead ${topPeFlow ? `<button class="strike-link pe" onclick="event.stopPropagation();openOptionChainAtStrike(${topPeFlow.strike})">${fmtI(topPeFlow.strike)}</button>` : '—'}</small>
          </div>
        </section>

      </div>

    </details>
  </div>`;
}
}
