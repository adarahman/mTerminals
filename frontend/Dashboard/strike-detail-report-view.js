// PDS-03: canonical, single-strike investigation report.
// The live chain row is the base record; Greeks only enrich it when present.
class StrikeDetailReportView {
  constructor() {
    this.selectedStrike = null;
    this.viewMode = 'strike';
  }

  _setModalTitle(text) {
    const title = document.querySelector('#single-strike-detail-modal .oc-modal-title');
    if (title) title.textContent = text;
  }

  render(strike) {
    const n = Number(strike != null ? strike : this.selectedStrike);
    const root = document.getElementById('strike-detail-report-content');
    if (!root || !Number.isFinite(n)) return false;
    this.viewMode = 'strike';
    this.selectedStrike = n;
    this._setModalTitle('🏛️ Single Strike Investigation');

    const d = _data || {};
    const row = (d.chain || []).find((r) => Number(r.strike) === n);
    if (!row) {
      root.innerHTML = '<div class="sdr-empty">The selected strike is not available in the current live chain.</div>';
      return false;
    }

    const greek = (d.greeks || []).find((g) => Number(g.strike) === n) || null;
    const velocity = this._velocity(d, n);
    const spot = this._number(d.spot);
    const atm = this._number(d.atm);
    const distancePct = spot ? ((n - spot) / spot) * 100 : null;
    const moneyness = distancePct == null ? '—' : (Math.abs(distancePct) < 0.05 ? 'ATM' : `${Math.abs(distancePct).toFixed(1)}% ${distancePct > 0 ? 'above' : 'below'} spot`);
    const score = this._number(row.footprintScore);
    const fs = (window.AppState && AppState.feedState) || {};
    const feedLabel = this._feedLabel(fs);
    const feedQualification = this._feedQualification(fs, greek);
    const stamp = d.lastUpdated ? new Date(d.lastUpdated) : (fs.lastMessageAt ? new Date(fs.lastMessageAt) : null);
    const asOf = stamp && !Number.isNaN(stamp.getTime())
      ? stamp.toLocaleString('en-IN', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit'})
      : '—';
    const ceIv = row.ceIV != null ? row.ceIV : (greek && greek.iv != null ? greek.iv * 100 : null);
    const peIv = row.peIV != null ? row.peIV : (greek && greek.iv != null ? greek.iv * 100 : null);
    const context = this._institutionalContext(d, row, n, atm);

    const inlineSummary = document.getElementById('market-investigation-contract-summary');
    if (inlineSummary) {
      inlineSummary.hidden = false;
      inlineSummary.innerHTML = `<span class="mis-primary">${this._escape(d.symbol || '—')} · ${this._escape(d.expiry || '—')}</span>`
        + `<span class="mis-strike">Strike ${this._fmt(n, 0)}</span>`
        + `<span class="mis-meta">${this._escape(moneyness)}${atm === n ? ' · ATM' : ''}</span>`
        + `<span class="mis-feed">${this._escape(feedLabel)}</span>`
        + `<span class="mis-meta">Timestamp ${this._escape(asOf)}</span>`
        + `<span class="mis-spot">Spot ${this._fmt(spot, 2)}</span>`;
    }

    root.innerHTML = `
      ${inlineSummary ? '' : `<header class="sdr-hero" aria-labelledby="sdr-report-title">
        <div><div class="sdr-kicker">${this._escape(d.symbol || '—')} · ${this._escape(d.expiry || '—')}</div>
          <h2 id="sdr-report-title">Strike ${this._fmt(n, 0)}</h2><div class="sdr-sub">${moneyness}${atm === n ? ' · ATM' : ''}</div></div>
        <div class="sdr-live"><strong>${this._escape(feedLabel)}</strong><span>Timestamp ${this._escape(asOf)}</span><span>Spot ${this._fmt(spot, 2)}</span></div>
      </header>`}
      ${feedQualification ? `<div class="sdr-feed-note" role="status">${this._escape(feedQualification)}</div>` : ''}
      <section class="sdr-section"><h3>Market Depth <span class="sdr-qualifier">Top-5 bid / ask · click Ask to Buy / Bid to Sell</span></h3><div class="sdr-legs">
        ${this._depthLeg('CALL', row, 'ce')}${this._depthLeg('PUT', row, 'pe')}
      </div></section>
      <section class="sdr-section"><h3>Strike Summary</h3><div class="sdr-grid sdr-grid-4">
        ${this._metric('Call state', row.ceSignal)}${this._metric('Put state', row.peSignal)}
        ${this._metric('Strike PCR', row.ceOI ? row.peOI / row.ceOI : null, 2)}
        ${this._metric('Importance', score == null ? null : score + ' / 100')}
      </div></section>
      <section class="sdr-section"><h3>Smart Money &amp; Market Structure</h3><div class="sdr-grid sdr-grid-4">
        ${this._metric('Strike classification', context.badge)}
        ${this._metric('Dominant option leg', context.dominant)}
        ${this._metric('Structure at strike', context.structure)}
        ${this._metric('ATM distance band', context.band)}
        ${this._metric('Market regime', context.regime)}
        ${this._metric('Regime confidence', context.regimeConfidence, 0, '%')}
        ${this._metric('Smart-money bias', context.smartMoneyBias)}
        ${this._metric('Capital confirmation', context.capitalConfirmation)}
      </div>${context.summary ? `<p class="sdr-why">${this._escape(context.summary)}</p>` : ''}</section>
      <section class="sdr-section"><h3>Positioning</h3><div class="sdr-legs">
        ${this._leg('CALL', row, 'ce', ceIv, d)}${this._leg('PUT', row, 'pe', peIv, d)}
      </div></section>
      <section class="sdr-section"><h3>Greeks <span class="sdr-qualifier">Live enrichment</span></h3><div class="sdr-legs">
        ${this._greekLeg('CALL', greek, 'c', ceIv)}${this._greekLeg('PUT', greek, 'p', peIv)}
      </div></section>
      <section class="sdr-section"><h3>Capital</h3><p class="sdr-unit-note">₹ quantity terms · Delta is spot-notional exposure · Gamma is the OI × Γ × Spot² sensitivity proxy. Stage-2 exposures require verified live Greeks.</p><div class="sdr-legs">
        ${this._capitalLeg('CALL', row, 'ce')}${this._capitalLeg('PUT', row, 'pe')}
      </div></section>
      <section class="sdr-section"><h3>Why this strike matters</h3>
        ${this._importanceNarrative(row, score)}
        ${this._factorList(row.footprintFactors)}
        <div class="sdr-grid sdr-grid-3">
        ${this._metric('Footprint score', score == null ? null : score + ' / 100')}
        ${this._metric('OI concentration', this._dominant(row.ceOI, row.peOI))}
        ${this._metric('Capital direction', this._dominant(this._capitalFlow(row, 'ce'), this._capitalFlow(row, 'pe')))}
      </div></section>
      <section class="sdr-section"><h3>Flow</h3><div class="sdr-legs">
        ${this._flowLeg('CALL', row, 'ce', velocity.ce)}${this._flowLeg('PUT', row, 'pe', velocity.pe)}
      </div></section>`;
    if (typeof window.ptBindDepthOrderClicks === 'function') {
      window.ptBindDepthOrderClicks(root, (btn) => {
        const legEl = btn.closest ? btn.closest('[data-depth-leg]') : null;
        const optType = legEl && legEl.dataset && legEl.dataset.depthLeg === 'PE' ? 'PE' : 'CE';
        const isComm = window.dashboardInstrumentMode === 'commodity';
        return {
          symbol: String(d.symbol || 'NIFTY').toUpperCase(),
          instrument_type: optType,
          expiry: d.expiry || '',
          strike: n,
          lot_size: d.lotSize || undefined,
          exchange: isComm ? 'MCX' : '',
        };
      });
    }
    return true;
  }

  renderFutures(selectedQuote = null, target = null) {
    const root = target || document.getElementById('strike-detail-report-content');
    if (!root) return false;
    this.viewMode = selectedQuote ? 'futures-picker' : 'futures';
    this._setModalTitle('🏛️ Futures Investigation');

    const isCommodity = window.dashboardInstrumentMode === 'commodity';
    const isCurrency = window.dashboardInstrumentMode === 'currency';
    const d = (isCommodity && window.commodityPrices && typeof window.commodityPrices._toSharedDashboardData === 'function')
      ? window.commodityPrices._toSharedDashboardData()
      : (typeof _data !== 'undefined' && _data ? _data : {});
    const quote = selectedQuote || (isCommodity && window.commodityPrices && window.commodityPrices.latestQuote)
      || (isCurrency && window.currencyRates && window.currencyRates.latestQuote)
      || {};
    const fs = (window.AppState && AppState.feedState) || {};
    const feedLabel = selectedQuote ? (quote.FutSource || 'Broker') : isCommodity
      ? ((window.commodityPrices && window.commodityPrices.getEffectiveMarketSession && window.commodityPrices.getEffectiveMarketSession()) || d.marketSession || 'LIVE')
      : this._feedLabel(fs);
    const symbol = String(d.symbol || quote.Underlying || '—').toUpperCase();
    const contract = String(selectedQuote ? quote.Contract : d.futureContract || quote.Contract || (isCommodity ? `${symbol} MCX FUT` : `${symbol} ${d.futuresExpiry || 'NEAR'} FUT`));
    const expiry = String(selectedQuote ? quote.Expiry || '—' : d.futureExpiry || quote.Expiry || d.expiry || '—');
    const ltp = selectedQuote ? this._number(quote.LTP) : isCommodity || isCurrency ? this._number(quote.LTP ?? d.spot) : this._number(d.future ?? d.spot);
    const spot = this._number(selectedQuote ? quote.Spot ?? (isCommodity ? null : d.spot) : d.spot);
    const chg = selectedQuote ? this._number(quote.Change) : isCommodity || isCurrency ? this._number(quote.Change ?? d.spotChange) : this._number(d.futureChange);
    const chgPct = selectedQuote ? this._number(quote.PctChange) : isCommodity || isCurrency ? this._number(quote.PctChange ?? d.spotChgPct) : this._number(d.futureChgPct);
    const basis = selectedQuote ? this._number(quote.Basis) : isCommodity
      ? (d.syntheticFuture != null && ltp != null ? ltp - Number(d.syntheticFuture) : null)
      : this._number(d.basis);
    const openPx = this._number(selectedQuote ? quote.Open : quote.Open ?? d.dayOpen);
    const highPx = this._number(selectedQuote ? quote.High : quote.High ?? d.dayHigh);
    const lowPx = this._number(selectedQuote ? quote.Low : quote.Low ?? d.dayLow);
    const prevClose = this._number(selectedQuote ? quote.PrevClose : quote.PrevClose ?? d.prevClose);
    const rangePct = highPx != null && lowPx != null && highPx > lowPx && ltp != null
      ? Math.max(0, Math.min(100, ((ltp - lowPx) / (highPx - lowPx)) * 100))
      : null;

    const rawDepth = selectedQuote ? quote.Depth || null : quote.Depth || quote.depth || d.futureDepth || d.depth || null;
    const depth = typeof window.ptNormalizeDepth === 'function' ? window.ptNormalizeDepth(rawDepth, rawDepth) : null;
    const spread = depth && depth.bidPrice != null && depth.askPrice != null ? Math.max(0, depth.askPrice - depth.bidPrice) : null;
    const spreadPct = spread != null && ltp ? (spread / ltp) * 100 : null;
    const totBid = depth && depth.totalBidQty != null ? depth.totalBidQty : (depth?.buy || []).reduce((s, r) => s + (r.qty || 0), 0);
    const totAsk = depth && depth.totalAskQty != null ? depth.totalAskQty : (depth?.sell || []).reduce((s, r) => s + (r.qty || 0), 0);
    const totalBook = totBid + totAsk;
    const bidShare = totalBook > 0 ? Math.round((totBid / totalBook) * 100) : null;
    const bookBias = bidShare == null ? '—' : bidShare >= 58 ? 'Buyer-heavy book' : bidShare <= 42 ? 'Seller-heavy book' : 'Balanced book';
    const depthHtml = typeof window.ptRenderMarketDepthHtml === 'function'
      ? window.ptRenderMarketDepthHtml(depth, { compact: false, clickablePrices: true })
      : '<div class="mt-depth-empty">Depth unavailable.</div>';

    const regime = (d.marketRegime && typeof d.marketRegime === 'object') ? d.marketRegime : {};
    const dec = (d.decision && typeof d.decision === 'object') ? d.decision : {};
    const fiveMin = (quote.FiveMinute && typeof quote.FiveMinute === 'object') ? quote.FiveMinute : null;
    const stamp = d.lastUpdated ? new Date(d.lastUpdated) : (fs.lastMessageAt ? new Date(fs.lastMessageAt) : null);
    const asOf = selectedQuote ? 'Retrieved ' + new Date().toLocaleTimeString('en-IN') : d.quoteUpdatedAt
      || (stamp && !Number.isNaN(stamp.getTime())
        ? stamp.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '—');
    const signed = (v, decimals = 2, suffix = '') => {
      const n = this._number(v);
      return n == null ? '—' : `${n >= 0 ? '+' : ''}${this._fmt(n, decimals)}${suffix}`;
    };

    root.innerHTML = `
      ${selectedQuote ? '' : `<header class="sdr-hero" aria-labelledby="sdr-report-title">
        <div>
          <div class="sdr-kicker">${this._escape(symbol)} · ${this._escape(expiry)} · FUTURES</div>
          <h2 id="sdr-report-title">${this._escape(contract)}</h2>
          <div class="sdr-sub">LTP ₹${this._fmt(ltp, 2)} · ${signed(chg, 2)} (${signed(chgPct, 2, '%')}) ${selectedQuote ? '' : `<button type="button" class="pt-qp-chart" style="margin-left:8px;font-size:11px;padding:3px 8px;border-radius:4px;border:1px solid var(--border);background:var(--bg-0);color:var(--info);cursor:pointer;" onclick="openPriceChartModal()">📈 Chart</button>`}</div>
        </div>
        <div class="sdr-live"><strong>${this._escape(String(feedLabel).replaceAll('_', ' '))}</strong><span>Timestamp ${this._escape(asOf)}</span><span>Lot size ${this._fmt(selectedQuote ? quote.LotSize : d.lotSize ?? quote.LotSize, 0)}</span></div>
      </header>`}
      <section class="sdr-section"><h3>Market Depth <span class="sdr-qualifier">Top-5 bid / ask &amp; order-book imbalance · click Ask to Buy / Bid to Sell</span></h3>
        <div class="sdr-grid sdr-grid-4" style="margin-bottom:10px;">
          ${this._metric('Best Bid', depth && depth.bidPrice != null ? `₹${this._fmt(depth.bidPrice, 2)}${depth.bidQty ? ` × ${this._fmt(depth.bidQty, 0)}` : ''}` : null)}
          ${this._metric('Best Ask', depth && depth.askPrice != null ? `₹${this._fmt(depth.askPrice, 2)}${depth.askQty ? ` × ${this._fmt(depth.askQty, 0)}` : ''}` : null)}
          ${this._metric('Bid / Ask Spread', spread != null ? `₹${this._fmt(spread, 2)}${spreadPct != null ? ` (${this._fmt(spreadPct, 3)}%)` : ''}` : null)}
          ${this._metric('Order Book Read', bidShare != null ? `${bidShare}% Bid · ${bookBias}` : bookBias)}
        </div>
        ${depthHtml}
      </section>
      <section class="sdr-section"><h3>Contract Pricing &amp; Range</h3><div class="sdr-grid sdr-grid-4">
        ${this._metric('Futures LTP', ltp, 2, '')}
        ${this._metric(isCommodity ? 'Futures − Syn' : 'Basis (Fut − Spot)', basis != null ? signed(basis, 2) : null)}
        ${this._metric('Synthetic Future', d.syntheticFuture, 2)}
        ${this._metric('Spot / Ref', spot, 2)}
        ${this._metric('Day Open', openPx, 2)}
        ${this._metric('Day High', highPx, 2)}
        ${this._metric('Day Low', lowPx, 2)}
        ${this._metric('Prev Close / Range %', prevClose != null ? `${this._fmt(prevClose, 2)}${rangePct != null ? ` · ${Math.round(rangePct)}%` : ''}` : (rangePct != null ? `${Math.round(rangePct)}%` : null))}
      </div></section>
      <section class="sdr-section"><h3>Positioning &amp; Regime</h3><div class="sdr-grid sdr-grid-4">
        ${this._metric('Volume', this._number(selectedQuote ? quote.Volume : quote.Volume ?? d.quoteVolume), 0)}
        ${this._metric('Open Interest', this._number(selectedQuote ? quote.OI : quote.OI ?? d.quoteOI ?? d.futOi), 0)}
        ${this._metric('Session ΔOI %', !selectedQuote && d.futOiChgPct != null ? signed(d.futOiChgPct, 2, '%') : null)}
        ${this._metric('Market Regime', regime.regime || d.futSignal || 'Indeterminate')}
        ${this._metric('5m Price Move', fiveMin && fiveMin.available ? signed(fiveMin.price_change, 2) : null)}
        ${this._metric('5m OI Δ', fiveMin && fiveMin.available ? signed(fiveMin.oi_change, 0) : null)}
        ${this._metric('5m Vol Δ', fiveMin && fiveMin.available ? signed(fiveMin.volume_change, 0) : null)}
        ${this._metric('Source', quote.FutSource || d.quoteProvider || d.dataSource || '—')}
      </div></section>
      <section class="sdr-section"><h3>Options Structure Context</h3><div class="sdr-grid sdr-grid-4">
        ${this._metric('Decision Bias', dec.bias ? `${dec.bias}${dec.biasStrength ? ` · ${dec.biasStrength}` : ''}` : 'WAIT')}
        ${this._metric('Confidence', dec.confidence != null ? `${this._fmt(dec.confidence, 0)}%` : null)}
        ${this._metric('OI PCR', d.totalPCR, 2)}
        ${this._metric('ATM IV', d.atmIV != null ? `${this._fmt(d.atmIV, 2)}%` : null)}
        ${this._metric('Call Wall', d.ceWall, 0)}
        ${this._metric('Put Wall', d.peWall, 0)}
        ${this._metric('Max Pain', d.maxPain, 0)}
        ${this._metric('Option Expiry', d.expiry || '—')}
      </div></section>`;
    if (typeof window.ptBindDepthOrderClicks === 'function') {
      window.ptBindDepthOrderClicks(root, {
        symbol,
        instrument_type: 'FUT',
        expiry: expiry === '—' ? '' : expiry,
        lot_size: selectedQuote ? quote.LotSize : (d.lotSize ?? quote.LotSize),
        exchange: isCommodity ? 'MCX' : '',
      });
    }
    return true;
  }

  refresh() {
    if (this.viewMode === 'futures') return this.renderFutures();
    if (this.selectedStrike != null) return this.render(this.selectedStrike);
    return false;
  }
  clear() { this.selectedStrike = null; this.viewMode = 'strike'; }

  _leg(label, r, p, iv, d) {
    const oi = r[p + 'OI'], chg = r[p + 'ChgOI'], vol = r[p + 'Vol'];
    const ratio = oi ? this._number(vol) / this._number(oi) : null;
    const optType = p === 'ce' ? 'CE' : 'PE';
    const sym = this._escape((d && d.symbol) || 'NIFTY');
    const exp = this._escape((d && d.expiry) || '');
    const ltpVal = r[p + 'LTP'];
    const chartBtn = `<button type="button" class="pt-qp-chart" style="float:right;font-size:10px;padding:2px 6px;border-radius:4px;border:1px solid var(--border);background:var(--bg-0);color:var(--info);cursor:pointer;" onclick="openOptionChartModal('${sym}','${exp}',${Number(r.strike)},'${optType}',${ltpVal!=null?Number(ltpVal):'null'},${r[p+'Chg']!=null?Number(r[p+'Chg']):'null'},${r[p+'ChgPct']!=null?Number(r[p+'ChgPct']):'null'})">📈 Chart</button>`;
    return `<div class="sdr-leg"><h4>${label}${chartBtn}</h4><div class="sdr-grid">${this._metric('OI', oi, 0)}${this._metric('ΔOI today', chg, 0)}${this._metric('Volume', vol, 0)}${this._metric('Vol / OI', ratio, 2)}${this._metric('LTP', r[p + 'LTP'], 2)}${this._metric('Live IV', iv, 2, '%')}</div></div>`;
  }
  _depthLeg(label, r, p) {
    const depth = typeof window.ptResolveOptionDepth === 'function' ? window.ptResolveOptionDepth(r, p) : null;
    const leg = p === 'pe' ? 'PE' : 'CE';
    const html = typeof window.ptRenderMarketDepthHtml === 'function'
      ? window.ptRenderMarketDepthHtml(depth, { compact: false, clickablePrices: true })
      : '<div class="mt-depth-empty">Depth unavailable.</div>';
    return `<div class="sdr-leg" data-depth-leg="${leg}"><h4>${label}</h4>${html}</div>`;
  }
  _greekLeg(label, g, p, iv) {
    return `<div class="sdr-leg"><h4>${label}</h4><div class="sdr-grid">${this._metric('Delta', g && g[p + 'Delta'], 4)}${this._metric('Gamma', g && g[p + 'Gamma'], 6)}${this._metric('Theta', g && g[p + 'Theta'], 4)}${this._metric('Vega', g && g[p + 'Vega'], 4)}${this._metric('IV', iv, 2, '%')}</div></div>`;
  }
  _capitalLeg(label, r, p) {
    return `<div class="sdr-leg"><h4>${label}</h4><div class="sdr-grid">${this._metric('Premium locked', r[p + 'PremiumLocked'], 0, '₹')}${this._metric('Premium turnover', r[p + 'PremiumTurnover'], 0, '₹')}${this._metric('Strike notional', r[p + 'NotionalExposure'], 0, '₹')}${this._metric('Capital flow', this._capitalFlow(r, p), 0, '₹')}${this._metric('Delta spot-notional', r[p + 'DeltaExposure'], 0, '₹')}${this._metric('Gamma sensitivity', r[p + 'GammaExposure'], 0, '₹')}</div></div>`;
  }
  _flowLeg(label, r, p, velocity) {
    const directional = this._flowState(r[p + 'ChgOI'], r[p + 'Chg']);
    return `<div class="sdr-leg"><h4>${label}</h4><div class="sdr-flow-read">${this._escape(this._flowInterpretation(label, directional))}</div><div class="sdr-grid">${this._metric('Build / unwind', directional)}${this._metric('5m OI velocity', velocity[5], 0)}${this._metric('15m OI velocity', velocity[15], 0)}${this._metric('30m OI velocity', velocity[30], 0)}${this._metric('Volume change', r[p + 'VolChg'], 0)}</div></div>`;
  }
  _velocity(d, strike) {
    const out = {ce:{5:null,15:null,30:null}, pe:{5:null,15:null,30:null}};
    (d.oiVelocity || []).forEach((windowBlock) => {
      const win = Number(windowBlock.window);
      if (![5,15,30].includes(win)) return;
      const row = (windowBlock.rows || []).find((r) => Number(r.strike) === strike);
      if (row) { out.ce[win] = row.ceDOI; out.pe[win] = row.peDOI; }
    });
    return out;
  }
  _institutionalContext(d, row, strike, atm) {
    const chain = d.chain || [];
    const sortedStrikes = chain.map(r => Number(r.strike)).filter(Number.isFinite).sort((a,b) => a-b);
    const step = sortedStrikes.length > 1
      ? Math.min(...sortedStrikes.slice(1).map((v,i) => v-sortedStrikes[i]).filter(v => v > 0))
      : 50;
    const band = typeof instBandFor === 'function' ? instBandFor(strike, atm, step) : 'near';
    const totals = chain.map(r => (Number(r.ceOI)||0) + (Number(r.peOI)||0)).sort((a,b) => a-b);
    const medianOi = totals[Math.floor(totals.length/2)] || 1;
    const ratio = (d.volOiRatios || {})[String(strike)];
    const hasRatio = !!ratio;
    const volRatio = hasRatio ? ((Number(ratio.ce)||0) + (Number(ratio.pe)||0))/2 : 0;
    const totalOi = (Number(row.ceOI)||0) + (Number(row.peOI)||0);
    const thresholds = (typeof INST_THRESHOLDS !== 'undefined' && INST_THRESHOLDS[band]) || {oiMult:1.75,volRatioMax:40};
    const institutional = hasRatio && totalOi > medianOi*thresholds.oiMult && volRatio < thresholds.volRatioMax;
    const dominant = (Number(row.ceOI)||0) >= (Number(row.peOI)||0) ? 'CE' : 'PE';
    const dominantChange = dominant === 'CE' ? (Number(row.ceChgOI)||0) : (Number(row.peChgOI)||0);
    const badgeResult = typeof smartMoneyBadge === 'function'
      ? smartMoneyBadge(hasRatio, institutional, dominantChange, totalOi, volRatio, thresholds)
      : null;
    const oiByStrike = {};
    chain.forEach(r => { oiByStrike[r.strike] = {ce:Number(r.ceOI)||0,pe:Number(r.peOI)||0,ceChg:Number(r.ceChgOI)||0,peChg:Number(r.peChgOI)||0}; });
    const structures = typeof marketStructureLabels === 'function'
      ? marketStructureLabels(chain, atm, oiByStrike, Number(d.maxPain)) : {};
    const structure = structures[strike];
    const regime = d.marketRegime || {};
    const smart = d.smartMoneySummary || {};
    return {
      badge: badgeResult ? `${badgeResult.dot} ${badgeResult.label}` : 'Unavailable',
      dominant,
      structure: structure ? structure.text : 'No major structure label',
      band: String(band).toUpperCase(),
      regime: regime.regime || 'Indeterminate',
      regimeConfidence: this._number(regime.confidence),
      smartMoneyBias: smart.bias || 'Neutral',
      capitalConfirmation: smart.capitalConfirms === true ? 'Confirms' : smart.capitalConfirms === false ? 'Diverges' : 'Pending',
      summary: smart.summary || regime.description || '',
    };
  }
  _flowState(oiChg, priceChg) {
    const oi = this._number(oiChg), price = this._number(priceChg);
    if (oi == null) return null;
    if (oi >= 0) return price == null ? 'Build' : (price >= 0 ? 'Long build' : 'Short build');
    return price == null ? 'Unwind' : (price >= 0 ? 'Short covering' : 'Long unwind');
  }
  _flowInterpretation(label, state) {
    if (!state) return `${label} flow is unavailable.`;
    const meaning = {
      'Long build':'price and OI rising together',
      'Short build':'OI rising while price falls',
      'Short covering':'OI falling while price rises',
      'Long unwind':'price and OI falling together',
      'Build':'OI is being added', 'Unwind':'OI is being removed'
    }[state] || state.toLowerCase();
    return `${state}: ${meaning}.`;
  }
  _feedQualification(fs, greek) {
    const notes = [];
    if (fs.quality === 'PARTIAL') notes.push(`Partial feed${fs.missing && fs.missing.length ? `; missing ${fs.missing.join(', ')}` : ''}`);
    if (fs.status && !['LIVE','—'].includes(fs.status)) notes.push(`Feed status: ${fs.status}`);
    if (!greek) notes.push('Greeks unavailable; core chain, capital and flow remain live');
    return notes.join(' · ');
  }
  _feedLabel(fs) {
    const raw = fs.marketSession && fs.marketSession !== 'UNKNOWN' ? fs.marketSession : fs.status;
    return raw ? String(raw).replaceAll('_', ' ') : '—';
  }
  _importanceNarrative(r, score) {
    const ceFlow = this._capitalFlow(r, 'ce');
    const peFlow = this._capitalFlow(r, 'pe');
    const side = this._dominant(Math.abs(ceFlow || 0), Math.abs(peFlow || 0));
    const level = score == null ? 'unranked' : score >= 70 ? 'high-ranked' : score >= 40 ? 'mid-ranked' : 'lower-ranked';
    const activity = side === 'Call-led' ? 'call-side capital activity leads' : side === 'Put-led' ? 'put-side capital activity leads' : 'capital activity is balanced';
    return `<p class="sdr-why">This is a <strong>${level}</strong> institutional footprint where ${activity}. The score is relative to the currently visible chain, not an absolute signal or trade recommendation.</p>`;
  }
  _factorList(factors) {
    const labels = {capitalActivity:'Capital flow',oiChangeActivity:'OI change',turnoverActivity:'Premium turnover',gammaActivity:'Gamma exposure',deltaActivity:'Delta exposure',writingActivity:'Option writing'};
    const ranked = Object.entries(factors || {}).map(([key,value]) => ({key,value:this._number(value)})).filter((x) => x.value != null && labels[x.key]).sort((a,b) => b.value-a.value);
    if (!ranked.length) return '<p class="sdr-factor-empty">Contributing factor ranks are unavailable in this feed.</p>';
    return `<ol class="sdr-factors" aria-label="Footprint score contributors">${ranked.map((x) => `<li><span>${labels[x.key]}</span><strong>${this._fmt(x.value,1)}th percentile</strong></li>`).join('')}</ol>`;
  }
  _dominant(ce, pe) {
    ce = this._number(ce); pe = this._number(pe);
    if (ce == null || pe == null) return null;
    if (ce === pe) return 'Balanced';
    return ce > pe ? 'Call-led' : 'Put-led';
  }
  _metric(label, value, decimals, suffix) {
    const numeric = typeof value === 'number';
    const shown = value == null || value === '' ? '—' : (numeric ? this._fmt(value, decimals == null ? 2 : decimals) + (suffix || '') : this._escape(value));
    return `<div class="sdr-metric"><span>${this._escape(label)}</span><strong>${shown}</strong></div>`;
  }
  _capitalFlow(r, p) {
    const chg = this._number(r && r[p + 'ChgOI']);
    const ltp = this._number(r && r[p + 'LTP']);
    if (chg != null && ltp != null) return chg * ltp;
    return this._number(r && r[p + 'CapitalFlow']);
  }
  _number(v) { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : n; }
  _fmt(v, decimals) { const n = this._number(v); return n == null ? '—' : n.toLocaleString('en-IN', {minimumFractionDigits: decimals, maximumFractionDigits: decimals}); }
  _escape(v) { return escapeHtml(v); }
}
