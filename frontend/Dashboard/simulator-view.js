// ============================================================
// simulator-view.js
// Split out of panels-views.js. SimulatorView — What-If simulator panel.
// Depends on dashboard-thresholds.js (INST_THRESHOLDS); load after it.
// ============================================================

function _fmtSimStrike(v) {
  var num = parseFloat(String(v));
  if (!Number.isFinite(num)) return String(v ?? '');
  if (Math.abs(num - Math.round(num)) < 1e-6) {
    return Math.round(num).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }
  return num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

class SimulatorView {
  constructor() {
    this.simSpotOverride = null;
    this.simIvOverride = null;
    this.simVelOverride = null;
    this.simDealerOverride = null;
    this.gexScenarioDirty = false;
    this.simForceMode = 'gex'; // 'gex' | 'vex' | 'cex' | 'all'
    this.simState = {
  spot: 0, iv: 15, vel: 1.2, dealerBias: 0,
  greeks: [], atm: 0, step: 50, volOiRatios: {}
};
  }

  simInit() {
  if (!_data) return;
  var d = _data;
  var ctx = d.ctx || {};
  // d.greeks/d.atm/d.spot/d.atmIV are the fields applyExpirySelection()
  // actually rewrites when the global expiry dropdown changes; d.ctx is a
  // static snapshot from the very first payload and never updates, so
  // falling back to it (instead of preferring it) is what let the whole
  // Institutional Simulator + Scenario Controls freeze on expiry switch.
  this.simState.greeks = d.greeks || [];
  this.simState.gexSummary = d.gexSummary && typeof d.gexSummary === 'object' ? d.gexSummary : null;
  this.simState.atm = d.atm || ctx.atm || 0;
  this.simState.spot = d.spot || ctx.spot || 0;
  this.simState.iv = parseFloat(d.atmIV || ctx.baseIv || 15);
  const chainStrikes = Array.isArray(d.chain) ? d.chain : [];
  this.simState.step = this.simState.greeks.length > 1
    ? (Math.abs(this.simState.greeks[1].strike - this.simState.greeks[0].strike) || 50)
    : (Number(d.strikeStep || d.step) || (chainStrikes.length > 1 ? Math.abs(chainStrikes[1].strike - chainStrikes[0].strike) : 50) || 50);
  this.simState.volOiRatios = d.volOiRatios || {};
  const _em = typeof resolveExpectedMove === 'function' ? resolveExpectedMove(d) : (d.expectedMove || null);
  const _gs = this.simState.gexSummary;
  const _toPos = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0) ? Number(v) : null;
  this.simState.levels = {
    pinStrike: _gs ? _toPos(_gs.pinStrike) : null,
    pinActive: Boolean(_gs && _gs.pinActive && _toPos(_gs.pinStrike) != null),
    maxPain: _toPos(d.maxPain || ctx.max_pain),
    ceWall: _toPos(d.ceWall || ctx.ce_wall),
    peWall: _toPos(d.peWall || ctx.pe_wall),
    emLower: _em ? _toPos(_em.lower) : null,
    emUpper: _em ? _toPos(_em.upper) : null,
  };
  this._syncPristineControlsToLive();
  this.simUpdate();
}

  // A live tick may move the reference spot/IV. Untouched controls follow
  // that live reference; once the user changes a control its override is
  // preserved until Reset Scenario. This keeps live data current without
  // erasing explicit scenario inputs.
  _syncPristineControlsToLive() {
  var spotEl = document.getElementById('sim-spot-slider');
  var ivEl = document.getElementById('sim-iv-slider');
  var velEl = document.getElementById('sim-vel-slider');
  if (spotEl && this.simSpotOverride == null) {
    if (this.simState.spot > 0) {
      const roundBound = this.simState.spot < 200
        ? (v) => Number(v.toFixed(2))
        : (v) => Math.round(v);
      spotEl.min = roundBound(this.simState.spot * 0.97);
      spotEl.max = roundBound(this.simState.spot * 1.03);
      spotEl.step = this.simState.step || 50;
    }
    var spot = Math.min(parseFloat(spotEl.max), Math.max(parseFloat(spotEl.min), this.simState.spot));
    spotEl.value = spot;
  }
  if (ivEl && this.simIvOverride == null) ivEl.value = this.simState.iv;
  if (velEl && this.simVelOverride == null) velEl.value = this.simState.vel;
}

  resetScenario() {
  this.simSpotOverride = null;
  this.simIvOverride = null;
  this.simVelOverride = null;
  this.simDealerOverride = null;
  this.gexScenarioDirty = false;
  var dealerEl = document.getElementById('sim-dealer-sel');
  if (dealerEl) dealerEl.value = '0';
  this._syncPristineControlsToLive();
  this.simUpdate();
}

  setSimForceMode(mode) {
  var valid = ['gex', 'vex', 'cex', 'all'];
  this.simForceMode = valid.indexOf(mode) >= 0 ? mode : 'gex';
  if (typeof document !== 'undefined') {
    document.querySelectorAll('.sim-force-pill[data-force-mode]').forEach(function(btn) {
      var active = btn.getAttribute('data-force-mode') === this.simForceMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }, this);
  }
  this._simUpdateNow();
}

  // oninput fires on every pixel of slider drag; without coalescing, each
  // of those events triggered a canvas redraw + vol-grid rebuild + table
  // innerHTML rebuild. Collapsed to one _simUpdateNow() per animation
  // frame — still reads the live slider value when the frame fires, same
  // pattern as scheduleRender() elsewhere.
  simUpdate() {
  if (this._simUpdateScheduled) return;
  this._simUpdateScheduled = true;
  var self = this;
  // requestAnimationFrame callbacks get throttled/fully paused by the
  // browser the instant this tab is hidden or loses focus (switching to a
  // different browser tab or app). setTimeout keeps firing in the
  // background (throttled to roughly 1/sec, never fully paused), so use
  // that instead whenever the document isn't visible; rAF is still
  // preferred while visible since it aligns with actual paint timing.
  var schedule = (typeof document !== 'undefined' && document.hidden)
    ? function (fn) { setTimeout(fn, 250); }
    : requestAnimationFrame;
  schedule(function(){
    self._simUpdateScheduled = false;
    self._simUpdateNow();
  });
}

  _simUpdateNow() {
  var spotEl = document.getElementById('sim-spot-slider');
  var ivEl   = document.getElementById('sim-iv-slider');
  var velEl  = document.getElementById('sim-vel-slider');
  var selEl  = document.getElementById('sim-dealer-sel');

  // Fall back to last-known simState values (rather than throwing) if a
  // scenario-control element is missing from the current template — a
  // dropped control or an omitted simulator card still updates the
  // Participation Vol/OI summary and Institutional/Velocity modals.
  var simSpot = (spotEl && (this.simSpotOverride != null || this.gexScenarioDirty || !(this.simState.spot > 0)))
    ? parseFloat(spotEl.value)
    : (this.simSpotOverride != null ? parseFloat(this.simSpotOverride) : (this.simState.spot || 0));
  var simIV   = ivEl  ? parseFloat(ivEl.value)  : (this.simIvOverride != null ? parseFloat(this.simIvOverride) : (this.simState.iv  || 15));
  var simVel  = velEl ? parseFloat(velEl.value) : (this.simVelOverride != null ? parseFloat(this.simVelOverride) : (this.simState.vel || 1.2));
  var simBias = selEl ? parseFloat(selEl.value) : (this.simDealerOverride != null ? parseFloat(this.simDealerOverride) : (this.simState.dealerBias || 0));
  // Track intent explicitly. Rendering can quantize a live value to the
  // slider step, but that must not turn the untouched live chart into a
  // scenario. Only a user edit marks GEX as scenario-adjusted.
  var isLiveBaseline = !this.gexScenarioDirty;
  if (isLiveBaseline) {
    simSpot = this.simState.spot || simSpot;
    simIV = this.simState.iv || simIV;
    simBias = this.simState.dealerBias || 0;
  }

  var velValEl = document.getElementById('sim-vel-val');
  if (velValEl) velValEl.textContent = fmtN(simVel, 1);

  var ivRatio  = isLiveBaseline ? 1.0 : (simIV / (this.simState.iv || simIV));
  var vannaAdj = isLiveBaseline ? 1.0 : (1.0 + Math.abs(simBias) * 0.15 * ivRatio);

  var simGEX = this.simState.greeks.map(function(g) {
    var adjGex = (g.netGEX || 0) * ivRatio * vannaAdj;
    var hasVex = g.netVEX != null && Number.isFinite(Number(g.netVEX));
    var hasCex = g.netCEX != null && Number.isFinite(Number(g.netCEX));
    var adjVex = hasVex ? Number(g.netVEX) * ivRatio * vannaAdj : null;
    var adjCex = hasCex ? Number(g.netCEX) * ivRatio * vannaAdj : null;
    // g.iv from the greeks payload is a decimal fraction (0.40 = 40%), unlike
    // every other IV field in this app (ceIV/peIV/atmIV are already percent,
    // e.g. 37.87). Convert here so simRenderTable's "fmtN(iv,1) + '%'" shows
    // real values instead of everything collapsing toward 0.x% after rounding.
    var ivPct = g.iv != null ? g.iv * 100 : null;
    return {
      strike: g.strike,
      netGEX: adjGex,
      netVEX: adjVex,
      netCEX: adjCex,
      iv: ivPct,
      cDelta: g.cDelta,
      pDelta: g.pDelta,
      cGamma: g.cGamma,
    };
  });

  if (spotEl) {
    var setText = function(id, value) {
      var node = document.getElementById(id);
      if (node) node.textContent = value;
    };
    var forceMode = this.simForceMode || 'gex';
    var forceTitle = forceMode === 'vex'
      ? 'Vanna Exposure per 1% IV move (VEX)'
      : forceMode === 'cex'
        ? 'Charm Exposure per calendar day (CEX)'
        : forceMode === 'all'
          ? 'Dealer Force Tri-Profile (GEX · VEX · CEX)'
          : 'Net GEX Profile';
    setText('sim-gex-title', (isLiveBaseline ? 'Live ' : 'Scenario-Adjusted ') + forceTitle + (forceMode === 'all' ? '' : ' (₹B)'));
    setText('sim-gex-scope', isLiveBaseline ? '(Live Baseline)' : '(Scenario-Adjusted)');
    setText('sim-regime-label', isLiveBaseline ? 'Live Dealer Regime' : 'Scenario Dealer Regime');
    setText('sim-stat-gex-label', isLiveBaseline ? 'Live Net GEX (₹B)' : 'Scenario Net GEX (₹B)');
    setText('sim-stat-flip-label', isLiveBaseline ? 'Live Gamma Flip' : 'Scenario-Adjusted Gamma Flip');

    var spotValEl = document.getElementById('sim-spot-val');
    if (spotValEl) spotValEl.textContent = simSpot > 0 && simSpot < 200 ? fmtN(simSpot, 2) : _fmtSimStrike(Math.round(simSpot));
    var ivValEl = document.getElementById('sim-iv-val');
    if (ivValEl) ivValEl.textContent = fmtN(simIV, 1);

    // In Live Baseline mode prefer backend whole-chain gexSummary so the
    // simulator matches Home Overview, Alignment Check, and the Volatility
    // Hub exactly. Once the user moves a slider/override, recompute from the
    // scenario-adjusted simGEX array.
    var gs = isLiveBaseline ? this.simState.gexSummary : null;
    var summaryGex = gs && gs.totalGex != null && gs.totalGex !== '' && Number.isFinite(Number(gs.totalGex))
      ? Number(gs.totalGex)
      : null;
    var summaryFlip = gs && gs.gammaFlipStrike != null && gs.gammaFlipStrike !== '' && Number.isFinite(Number(gs.gammaFlipStrike)) && Number(gs.gammaFlipStrike) > 0
      ? Number(gs.gammaFlipStrike)
      : null;
    var totalGEX = summaryGex != null ? summaryGex : computeNetGEX(simGEX);
    var vannaMultiplier = 1.0 + Math.abs(totalGEX) / (30 * ivRatio);
    var flipRow = summaryFlip != null ? { strike: summaryFlip } : computeGammaFlip(simGEX, simSpot);

    var gexEl = document.getElementById('sim-stat-gex');
    if (gexEl) {
      gexEl.textContent = fmtN(totalGEX, 2);
      gexEl.style.color = totalGEX >= 0 ? 'var(--blue)' : 'var(--red)';
      var sub = gexEl.nextElementSibling;
      if (sub) sub.textContent = (isLiveBaseline ? 'Live: ' : 'Scenario: ')
        + (totalGEX >= 0 ? 'long gamma (dampens)' : 'short gamma (amplifies)');
    }
    var vannaEl = document.getElementById('sim-stat-vanna');
    if (vannaEl) vannaEl.textContent = fmtN(vannaMultiplier, 2);
    var flipEl = document.getElementById('sim-stat-flip');
    if (flipEl) flipEl.textContent = flipRow ? _fmtSimStrike(flipRow.strike) : '--';

    var needlePct = Math.max(0, Math.min(100, 50 + (totalGEX / 25) * 50));
    var needle = document.getElementById('sim-regime-needle');
    if (needle) needle.style.left = needlePct.toFixed(1) + '%';
    var regimeVal = document.getElementById('sim-regime-val');
    if (regimeVal) {
      var label, color;
      if      (totalGEX >  10) { label = 'Long Gamma';  color = 'var(--green)'; }
      else if (totalGEX < -10) { label = 'Short Gamma'; color = 'var(--red)'; }
      else if (totalGEX >   2) { label = 'Mild Long';   color = 'var(--blue)'; }
      else if (totalGEX <  -2) { label = 'Mild Short';  color = 'var(--amber)'; }
      else                     { label = 'Balanced';     color = 'var(--txt2)'; }
      regimeVal.textContent = label;
      regimeVal.style.color = color;
    }

    this.simRenderGEXChart(simGEX, simSpot, flipRow ? flipRow.strike : 0);
  }

  this.simRenderVolGrid(simGEX, simVel);
  // The multi-strike report is live/canonical. Greeks enrich its IV/Delta
  // columns, but chain rows remain the authoritative strike/OI universe.
  this.simRenderTable(simGEX, simSpot, simIV);
}

  simRenderGEXChart(gexData, simSpot, flipStrike, opts) {
  if (!gexData.length) return;
  var chartOpts = opts && typeof opts === 'object' ? opts : null;
  var selfSim = this;
  // Draws the identical GEX/VEX/CEX/All chart onto whichever canvas/annot
  // id pair is passed in — shared by the Institutional Simulator
  // (#sim-gex-canvas) and the Greeks & Net GEX cockpit (#grk-sim-canvas).
  var _drawGexOnCanvas = (canvasId, annotId) => {
  var canvas = document.getElementById(canvasId);
  if (!canvas) return;
  var parentW = canvas.parentElement ? canvas.parentElement.clientWidth : 0;
  if (!Number.isFinite(parentW) || parentW <= 28) return;
  var parentH = canvas.parentElement ? canvas.parentElement.clientHeight : 0;
  var W = chartOpts ? parentW : (parentW - 28);
  var H = chartOpts
    ? Math.max(240, parentH > 40 ? parentH : 320)
    : (parseInt(canvas.getAttribute('data-h'),10) || 220);
  // Same fix as the Strategy Payoff chart: only reset the canvas surface
  // (which clears the 2D context) when the on-screen size actually
  // changed, instead of doing it unconditionally on every live tick.
  var ctx = sizeCanvasIfChanged(canvas, W, H);

  var cs = getComputedStyle(document.documentElement);
  var clrBlue  = cs.getPropertyValue('--blue').trim()   || '#339AF0';
  var clrRed   = cs.getPropertyValue('--red').trim()    || '#FA5252';
  var clrBorder= cs.getPropertyValue('--border').trim() || 'rgba(0,0,0,0.07)';
  var clrTxt3  = cs.getPropertyValue('--txt3').trim()   || '#868E96';
  var clrGreen = cs.getPropertyValue('--green').trim()  || '#12B886';

  ctx.clearRect(0, 0, W, H);

  var forceMode = (chartOpts && chartOpts.mode) ? chartOpts.mode : (selfSim.simForceMode || 'gex');
  var levels = (chartOpts && chartOpts.levels) ? chartOpts.levels : (selfSim.simState.levels || {});
  var simSpotProjected = (chartOpts && chartOpts.simSpotProjected != null && Number.isFinite(Number(chartOpts.simSpotProjected)))
    ? Number(chartOpts.simSpotProjected) : null;
  var hasVexData = gexData.some(function(g) { return g.netVEX != null && Number.isFinite(Number(g.netVEX)); });
  var hasCexData = gexData.some(function(g) { return g.netCEX != null && Number.isFinite(Number(g.netCEX)); });
  var missingSelectedForce = (forceMode === 'vex' && !hasVexData) || (forceMode === 'cex' && !hasCexData);
  var activeMode = forceMode;
  var valueKey = activeMode === 'vex' ? 'netVEX' : (activeMode === 'cex' ? 'netCEX' : 'netGEX');
  var clrViolet = '#A855F7';
  var clrAmber = cs.getPropertyValue('--amber').trim() || '#F59E0B';
  var withAlpha = function(hex, alphaHex, fallback) {
    return /^#[0-9a-fA-F]{6}$/.test(hex) ? (hex + alphaHex) : fallback;
  };

  if (missingSelectedForce) {
    ctx.fillStyle = clrTxt3;
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      'Per-strike ' + forceMode.toUpperCase() + ' unavailable in current feed — hard-refresh / restart backend',
      W / 2,
      H / 2
    );
    return;
  }

  var PAD_L = 46, PAD_R = activeMode === 'all' ? 12 : 46, PAD_T = 20, PAD_B = 36;
  var chartW = W - PAD_L - PAD_R;
  var chartH = H - PAD_T - PAD_B;

  var vals = gexData.map(function(g) { return Number(g[valueKey]) || 0; });
  var absVals = vals.map(function(v) { return Math.abs(v); });
  var maxV = Math.max.apply(null, absVals.concat([activeMode === 'gex' ? 1 : 0.01]));
  var yRange = maxV * 1.25;

  // Grid lines
  var gridLines = 5;
  ctx.strokeStyle = clrBorder;
  ctx.lineWidth = 1;
  for (var gi = 0; gi <= gridLines; gi++) {
    var gy = PAD_T + (gi / gridLines) * chartH;
    ctx.beginPath(); ctx.moveTo(PAD_L, gy); ctx.lineTo(W - PAD_R, gy); ctx.stroke();
    var gv = yRange - (gi / gridLines) * yRange * 2;
    ctx.fillStyle = clrTxt3;
    ctx.font = '9px JetBrains Mono, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(activeMode === 'all' ? (gv >= 0 ? '+' : '') + Math.round(gv / yRange * 100) + '%' : fmtN(gv, maxV < 1 ? 2 : 1), PAD_L - 4, gy + 3);
  }

  var zeroY = PAD_T + (yRange / (yRange * 2)) * chartH;
  ctx.strokeStyle = clrBorder;
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(PAD_L, zeroY); ctx.lineTo(W - PAD_R, zeroY); ctx.stroke();

  var barW = Math.max(4, Math.floor((chartW / gexData.length) - 2));
  var barGap = chartW / gexData.length;

  // Map any price onto the chart's X coordinate using strike bracket interpolation
  var xForPrice = function(price) {
    if (price == null || !Number.isFinite(Number(price)) || !gexData.length) return null;
    var p = Number(price);
    var firstK = Number(gexData[0].strike);
    var lastK = Number(gexData[gexData.length - 1].strike);
    if (gexData.length === 1 || lastK === firstK) return PAD_L + chartW / 2;
    if (p < firstK || p > lastK) return null;
    for (var xi = 0; xi < gexData.length - 1; xi++) {
      var k0 = Number(gexData[xi].strike);
      var k1 = Number(gexData[xi + 1].strike);
      if (p >= k0 && p <= k1) {
        var frac = (k1 - k0) > 0 ? (p - k0) / (k1 - k0) : 0;
        return PAD_L + (xi + frac) * barGap + barGap / 2;
      }
    }
    return null;
  };

  // Translucent Expected Move (±EM) band behind bars
  if (levels.emLower != null && levels.emUpper != null && gexData.length >= 2) {
    var firstK = Number(gexData[0].strike);
    var lastK = Number(gexData[gexData.length - 1].strike);
    if (levels.emUpper >= firstK && levels.emLower <= lastK) {
      var emX1 = xForPrice(Math.max(firstK, levels.emLower));
      var emX2 = xForPrice(Math.min(lastK, levels.emUpper));
      if (emX1 != null && emX2 != null && emX2 > emX1) {
        ctx.save();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
        ctx.fillRect(emX1, PAD_T, emX2 - emX1, chartH);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.font = '8.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('±EM', (emX1 + emX2) / 2, H - PAD_B - 5);
        ctx.restore();
      }
    }
  }

  // Cumulative series (for GEX / VEX / CEX single-force views)
  var cumVals = [];
  var runningCum = 0;
  for (var ci = 0; ci < gexData.length; ci++) {
    runningCum += Number(gexData[ci][valueKey]) || 0;
    cumVals.push(runningCum);
  }
  var maxCum = Math.max.apply(null, cumVals.map(function(v) { return Math.abs(v); }).concat([0.001])) * 1.2;

  if (activeMode !== 'all') {
    // 1. Shaded cumulative regime valleys behind the bars
    var cumY = function(v) { return zeroY - (v / maxCum) * (chartH / 2); };
    ctx.save();
    for (var vi = 0; vi < cumVals.length - 1; vi++) {
      var x0 = PAD_L + vi * barGap + barGap / 2;
      var x1 = PAD_L + (vi + 1) * barGap + barGap / 2;
      var v0 = cumVals[vi];
      var v1 = cumVals[vi + 1];
      var y0c = cumY(v0);
      var y1c = cumY(v1);
      if ((v0 >= 0 && v1 >= 0) || (v0 <= 0 && v1 <= 0)) {
        ctx.fillStyle = (v0 + v1) >= 0 ? 'rgba(38, 166, 154, 0.11)' : 'rgba(239, 83, 80, 0.11)';
        ctx.beginPath();
        ctx.moveTo(x0, zeroY);
        ctx.lineTo(x0, y0c);
        ctx.lineTo(x1, y1c);
        ctx.lineTo(x1, zeroY);
        ctx.closePath();
        ctx.fill();
      } else {
        var frac = Math.abs(v0) / (Math.abs(v0) + Math.abs(v1));
        var xm = x0 + (x1 - x0) * frac;
        ctx.fillStyle = v0 >= 0 ? 'rgba(38, 166, 154, 0.11)' : 'rgba(239, 83, 80, 0.11)';
        ctx.beginPath();
        ctx.moveTo(x0, zeroY); ctx.lineTo(x0, y0c); ctx.lineTo(xm, zeroY); ctx.closePath(); ctx.fill();
        ctx.fillStyle = v1 >= 0 ? 'rgba(38, 166, 154, 0.11)' : 'rgba(239, 83, 80, 0.11)';
        ctx.beginPath();
        ctx.moveTo(xm, zeroY); ctx.lineTo(x1, y1c); ctx.lineTo(x1, zeroY); ctx.closePath(); ctx.fill();
      }
    }
    ctx.restore();

    // 2. Per-strike bars
    var barPosClr = activeMode === 'vex' ? clrViolet : (activeMode === 'cex' ? clrAmber : clrGreen);
    var barNegClr = activeMode === 'vex' ? '#7C3AED' : (activeMode === 'cex' ? '#D97706' : clrBlue);
    for (var bi = 0; bi < gexData.length; bi++) {
      var g = gexData[bi];
      var val = Number(g[valueKey]) || 0;
      var bx = PAD_L + bi * barGap + (barGap - barW) / 2;
      var pct = val / yRange;
      var barH = Math.abs(pct) * (chartH / 2);
      var by = val >= 0 ? zeroY - barH : zeroY;
      ctx.fillStyle = val >= 0 ? withAlpha(barPosClr, 'A8', 'rgba(38,166,154,0.66)') : withAlpha(barNegClr, 'A8', 'rgba(59,130,246,0.66)');
      ctx.strokeStyle = val >= 0 ? barPosClr : barNegClr;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, barW, Math.max(barH, 1));
      ctx.strokeRect(bx, by, barW, Math.max(barH, 1));
    }

    // 3. Cumulative regime curve overlaid on top
    if (cumVals.length >= 2) {
      ctx.save();
      ctx.strokeStyle = clrAmber;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (var li2 = 0; li2 < cumVals.length; li2++) {
        var lx = PAD_L + li2 * barGap + barGap / 2;
        var ly = cumY(cumVals[li2]);
        if (li2 === 0) ctx.moveTo(lx, ly);
        else ctx.lineTo(lx, ly);
      }
      ctx.stroke();

      // Right-hand cumulative axis ticks
      ctx.fillStyle = clrAmber;
      ctx.font = '8.5px JetBrains Mono, monospace';
      ctx.textAlign = 'left';
      var cumTicks = [maxCum / 1.2, 0, -(maxCum / 1.2)];
      for (var ti = 0; ti < cumTicks.length; ti++) {
        var tv = cumTicks[ti];
        ctx.fillText(fmtN(tv, Math.abs(tv) < 1 ? 2 : 1), W - PAD_R + 4, cumY(tv) + 3);
      }
      ctx.fillText('CUM', W - PAD_R + 4, PAD_T - 4);
      ctx.restore();
    }
  } else {
    // Dealer Force Tri-Profile: normalized grouped bars (GEX · VEX · CEX)
    var maxGexAbs = Math.max.apply(null, gexData.map(function(g) { return Math.abs(Number(g.netGEX) || 0); }).concat([0.001]));
    var maxVexAbs = Math.max.apply(null, gexData.map(function(g) { return Math.abs(Number(g.netVEX) || 0); }).concat([0.001]));
    var maxCexAbs = Math.max.apply(null, gexData.map(function(g) { return Math.abs(Number(g.netCEX) || 0); }).concat([0.001]));
    var subW = Math.max(2, Math.floor((barGap - 3) / 3));
    for (var ai = 0; ai < gexData.length; ai++) {
      var row = gexData[ai];
      var gx = Number(row.netGEX) || 0;
      var vx = Number(row.netVEX) || 0;
      var cx = Number(row.netCEX) || 0;
      var baseX = PAD_L + ai * barGap + (barGap - subW * 3) / 2;
      var trio = [
        { norm: gx / maxGexAbs, clr: gx >= 0 ? clrGreen : clrBlue },
        { norm: hasVexData ? (vx / maxVexAbs) : 0, clr: clrViolet },
        { norm: hasCexData ? (cx / maxCexAbs) : 0, clr: clrAmber },
      ];
      // Subtle alignment band when GEX, VEX, and CEX are all strong at a strike
      if (hasVexData && hasCexData && Math.abs(trio[0].norm) > 0.45 && Math.abs(trio[1].norm) > 0.45 && Math.abs(trio[2].norm) > 0.45) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
        ctx.fillRect(PAD_L + ai * barGap, PAD_T, barGap, chartH);
      }
      for (var k = 0; k < 3; k++) {
        var nh = Math.abs(trio[k].norm) * (chartH / 2) * 0.88;
        if (nh < 0.5) continue;
        var ny = trio[k].norm >= 0 ? zeroY - nh : zeroY;
        ctx.fillStyle = withAlpha(trio[k].clr, 'CC', 'rgba(168,85,247,0.8)');
        ctx.fillRect(baseX + k * subW, ny, Math.max(1.5, subW - 0.5), Math.max(nh, 1));
      }
    }
    if (!hasVexData || !hasCexData) {
      ctx.fillStyle = clrAmber;
      ctx.font = '9.5px Inter, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('VEX/CEX pending backend data (showing GEX only)', PAD_L + 4, PAD_T + 11);
    }
  }

  // Persistent strike-axis labels: the chart must remain readable without
  // requiring a mouse hover. Space labels according to the available width
  // and always retain both ends of the displayed strike range.
  var maxStrikeLabels = Math.max(2, Math.floor(chartW / 62));
  var strikeLabelStep = Math.max(1, Math.ceil((gexData.length - 1) / (maxStrikeLabels - 1)));
  ctx.font = '9px JetBrains Mono, monospace';
  ctx.fillStyle = clrTxt3;
  ctx.strokeStyle = clrBorder;
  ctx.lineWidth = 1;
  for (var li = 0; li < gexData.length; li += strikeLabelStep) {
    var labelIdx = li;
    var labelX = PAD_L + labelIdx * barGap + barGap / 2;
    ctx.beginPath();
    ctx.moveTo(labelX, H - PAD_B);
    ctx.lineTo(labelX, H - PAD_B + 4);
    ctx.stroke();
    ctx.textAlign = labelIdx === 0 ? 'left' : 'center';
    ctx.fillText(_fmtSimStrike(gexData[labelIdx].strike), labelX, H - PAD_B + 15);
  }
  if ((gexData.length - 1) % strikeLabelStep !== 0) {
    var lastIdx = gexData.length - 1;
    var lastX = PAD_L + lastIdx * barGap + barGap / 2;
    ctx.beginPath();
    ctx.moveTo(lastX, H - PAD_B);
    ctx.lineTo(lastX, H - PAD_B + 4);
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(_fmtSimStrike(gexData[lastIdx].strike), lastX, H - PAD_B + 15);
  }

  // Spot marker
  var spotIdx = 0;
  var minDist = Infinity;
  for (var si = 0; si < gexData.length; si++) {
    var d = Math.abs(gexData[si].strike - simSpot);
    if (d < minDist) { minDist = d; spotIdx = si; }
  }
  var spotX = PAD_L + spotIdx * barGap + barGap / 2;
  ctx.strokeStyle = clrBlue;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.moveTo(spotX, PAD_T); ctx.lineTo(spotX, H - PAD_B); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = clrBlue;
  ctx.font = '9px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SPOT:' + _fmtSimStrike(Math.round(simSpot)), spotX, PAD_T - 4);

  // Flip zone
  if (flipStrike) {
    var fi = 0;
    var minDist = Infinity;

    for (var fii = 0; fii < gexData.length; fii++) {
      var dist = Math.abs(gexData[fii].strike - flipStrike);

      if (dist < minDist) {
        minDist = dist;
        fi = fii;
      }
    }

        if (fi >= 0) {

      var flipX;
      var idx = fi;

      // Bracket the flip strike correctly: `idx` is only the NEAREST
      // strike to flipStrike, which can sit on either side of it. The old
      // logic always paired [idx, idx+1] and assumed flipStrike was >=
      // gexData[idx].strike, which silently failed (and snapped to the
      // nearest bar's center instead of interpolating) whenever the true
      // flip value actually fell between the PREVIOUS strike and this one.
      var leftIdx, rightIdx;
      if (flipStrike < gexData[idx].strike && idx > 0) {
        leftIdx = idx - 1;
        rightIdx = idx;
      } else if (idx < gexData.length - 1) {
        leftIdx = idx;
        rightIdx = idx + 1;
      } else {
        leftIdx = rightIdx = idx;
      }

      var left = gexData[leftIdx];
      var right = gexData[rightIdx];

      if (rightIdx !== leftIdx && flipStrike >= left.strike && flipStrike <= right.strike) {

        var ratio =
          (flipStrike-left.strike) /
          (right.strike-left.strike);

        flipX =
          PAD_L +
          (leftIdx + ratio) * barGap +
          barGap/2;

      } else {

        flipX =
          PAD_L +
          idx * barGap +
          barGap/2;
      }


      // draw flip marker here
      ctx.strokeStyle = clrRed;
      ctx.beginPath();
      ctx.moveTo(flipX, PAD_T);
      ctx.lineTo(flipX, H-PAD_B);
      ctx.stroke();

      ctx.fillStyle = clrRed;
      ctx.fillText('FLIP ' + _fmtSimStrike(Math.round(flipStrike)), flipX, zeroY+16);

    } // fi

  } // flipStrike
  // Dealer Exposure overlays: Walls, Max Pain, Pin, and projected What-If S'
  var placedOverlayLabels = [];
  var drawLevelMarker = function(price, text, color, dash) {
    var mx = xForPrice(price);
    if (mx == null) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.15;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(mx, PAD_T); ctx.lineTo(mx, H - PAD_B); ctx.stroke();
    ctx.setLineDash([]);
    var row = 0;
    while (placedOverlayLabels.some(function(p) { return p.row === row && Math.abs(p.x - mx) < 34; })) row++;
    placedOverlayLabels.push({ x: mx, row: row });
    ctx.fillStyle = color;
    ctx.font = 'bold 8.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(text, Math.max(PAD_L + 14, Math.min(W - PAD_R - 14, mx)), Math.max(9, PAD_T - 4 - (row % 2) * 10));
    ctx.restore();
  };
  drawLevelMarker(levels.ceWall, 'CE W', clrRed, [2, 3]);
  drawLevelMarker(levels.peWall, 'PE W', clrGreen, [2, 3]);
  drawLevelMarker(levels.maxPain, 'MP', clrViolet, [2, 2]);
  if (levels.pinActive && levels.pinStrike != null) {
    drawLevelMarker(levels.pinStrike, 'PIN', clrAmber, [3, 2]);
  }
  if (simSpotProjected != null) {
    drawLevelMarker(simSpotProjected, "S'", clrAmber, [4, 3]);
  }

  ctx.fillStyle = clrTxt3;
  ctx.font = '9px Inter, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('Strike \u2192', W - PAD_R, H - 2);

  // Tooltip
  canvas.onmousemove = function(e) {
    var rect = canvas.getBoundingClientRect();
    var mx = e.clientX - rect.left;
    var idx = Math.floor((mx - PAD_L) / barGap);
    var annot = document.getElementById(annotId);
    if (annot && idx >= 0 && idx < gexData.length) {
      var gp = gexData[idx];
      annot.style.display = 'block';
      var vexLine = gp.netVEX != null ? '<br>VEX / 1% IV: ' + fmtN(gp.netVEX, 3) + 'B' : '';
      var cexLine = gp.netCEX != null ? '<br>CEX / day: ' + fmtN(gp.netCEX, 3) + 'B' : '';
      var cumLine = activeMode !== 'all' ? '<br>Cum ' + activeMode.toUpperCase() + ': ' + fmtN(cumVals[idx], 2) + 'B' : '';
      annot.innerHTML = '<strong>Strike ' + _fmtSimStrike(gp.strike) + '</strong>'
        + '<br>GEX: ' + fmtN(gp.netGEX, 2) + 'B'
        + vexLine + cexLine + cumLine;
      annot.style.left = Math.min(mx + 10, W - 180) + 'px';
    }
  };
    canvas.onmouseleave = function() {
    var annot = document.getElementById(annotId);
    if (annot) annot.style.display = 'none';
  };

  }; // <-- close _drawGexOnCanvas()

  if (chartOpts && chartOpts.canvasId) {
    _drawGexOnCanvas(chartOpts.canvasId, chartOpts.annotId || 'grk-sim-annot');
    return;
  }
  _drawGexOnCanvas('sim-gex-canvas', 'sim-annot');

} // <-- close simRenderGEXChart()

simRenderVolGrid(gexData, simVel) {
  var el = document.getElementById('sdt-voi-grid');
  var summaryEl = document.getElementById('oi-flow-block-summary');
  if (!el && !summaryEl) return;
  if ((!gexData || !gexData.length) && typeof _data !== 'undefined' && _data && Array.isArray(_data.chain) && _data.chain.length) {
    gexData = _data.chain
      .map(function(r) { return { strike: Number(r.strike) }; })
      .filter(function(g) { return Number.isFinite(g.strike); });
  }
  gexData = gexData || [];
  var ratios = this.simState.volOiRatios || {};
  var atm = this.simState.atm;
  var step = this.simState.step || 50;

  // Same per-strike OI lookup used by the Strike Detail table below, so
  // the ratio bars up here and the OI figures down there always agree.
  var oiByStrike = {};
  ((_data && _data.chain) || []).forEach(function(r) {
    oiByStrike[r.strike] = { ce: r.ceOI || 0, pe: r.peOI || 0 };
  });

  // ── Near (ATM ±INST_NEAR_BAND_STRIKES) vs Far band, rendered as two
  // separately-scored sections instead of one flat "8 nearest strikes"
  // pool. Each band keeps its own bar-height scaling (maxCE/maxPE) and its
  // own INST_THRESHOLDS.blockVal, since a "block" print reads differently
  // close to spot vs out in the wings — see the INST_THRESHOLDS comment
  // above the OiFlowView class for the rationale.
  function buildPool(strikes) {
    var ceRows = strikes.map(function(g) {
      var r = ratios[String(g.strike)] || { ce: 0 };
      var oi = (oiByStrike[g.strike] || {}).ce || 0;
      return { strike: g.strike, val: (r.ce || 0) * simVel, oi: oi };
    }).sort(function(a, b) { return b.val - a.val; });

    var peRows = strikes.map(function(g) {
      var r = ratios[String(g.strike)] || { pe: 0 };
      var oi = (oiByStrike[g.strike] || {}).pe || 0;
      return { strike: g.strike, val: (r.pe || 0) * simVel, oi: oi };
    }).sort(function(a, b) { return b.val - a.val; });

    return { ceRows: ceRows, peRows: peRows };
  }

  function barRow(strike, val, max, side, oi, band) {
    var pct = Math.max(0, Math.min(Math.round((val / max) * 100), 100));
    var isBlock = val > INST_THRESHOLDS[band].blockVal;
    return '<div class="sim-vol-bar-row' + (isBlock ? ' is-flagged' : '') + '" title="' + side + ' ' + _fmtSimStrike(strike) + ' · Vol/OI ' + fmtN(val, 2) + 'x · OI ' + fmtK(oi) + '">' +
      '<span class="sim-vol-bar-label">' + _fmtSimStrike(strike) + '</span>' +
      '<div class="sim-vol-bar-track" role="meter" aria-label="' + side + ' Vol/OI ratio" aria-valuemin="0" aria-valuemax="' + fmtN(max, 2) + '" aria-valuenow="' + fmtN(val, 2) + '"><div class="sim-vol-bar-fill ' + side.toLowerCase() + '" style="width:' + pct + '%"></div></div>' +
      '<span class="sim-vol-bar-val">' + fmtN(val, 2) + 'x</span>' +
      '<span class="sim-vol-bar-oi">OI ' + fmtK(oi) + '</span>' +
      (isBlock ? '<span class="sim-vol-flag" aria-label="High turnover">HIGH</span>' : '') +
      '</div>';
  }

  function buildSection(label, strikes, band) {
    if (!strikes.length) return '';
    var pool = buildPool(strikes);
    var maxCE = Math.max.apply(null, pool.ceRows.map(function(r) { return r.val; }).concat([0.01]));
    var maxPE = Math.max.apply(null, pool.peRows.map(function(r) { return r.val; }).concat([0.01]));
    var n = band === 'near' ? 5 : 4; // far band gets a slightly tighter top-N so it doesn't dwarf near

    var ceHtml = '<div class="sim-vol-card ce"><div class="sim-vol-card-title">CALL <span>Vol/OI · ' + n + ' strikes</span></div>';
    pool.ceRows.slice(0, n).forEach(function(r) { ceHtml += barRow(r.strike, r.val, maxCE, 'CE', r.oi, band); });
    ceHtml += '</div>';

    var peHtml = '<div class="sim-vol-card pe"><div class="sim-vol-card-title">PUT <span>Vol/OI · ' + n + ' strikes</span></div>';
    pool.peRows.slice(0, n).forEach(function(r) { peHtml += barRow(r.strike, r.val, maxPE, 'PE', r.oi, band); });
    peHtml += '</div>';

    return '<section class="sim-vol-band-section">' +
      '<h3>' + label + '</h3>' +
      '<div class="sim-vol-side-grid">' + ceHtml + peHtml + '</div>' +
      '</div>';
  }

  var nearStrikes = gexData.filter(function(g) { return instBandFor(g.strike, atm, step) === 'near'; });
  var farStrikes  = gexData.filter(function(g) { return instBandFor(g.strike, atm, step) === 'far'; });

  var html = buildSection('Near ATM (\u00B1' + INST_NEAR_BAND_STRIKES + ' strikes)', nearStrikes, 'near') +
             buildSection('Far Strikes (beyond \u00B1' + INST_NEAR_BAND_STRIKES + ')', farStrikes, 'far');

  if (el) {
    setHtmlIfChanged(el, html || '<div style="padding:8px;color:var(--txt3);font-size:11px;">No strike data available.</div>');
  }

  // ── Summary line (always visible, above the click-to-open chart) ──
  // Same "count + strongest" rollup shape as the Institutional Activity
  // Crux card, scoped to this panel's own high Vol/OI flags instead of
  // Crux's OI-standout flags — the two scan by strike but aren't
  // measuring the same thing, so they're allowed to disagree. Recomputes
  // over the same near/far pools buildSection already built, rather than
  // parsing its HTML output back apart.
  // Writes into #oi-flow-block-summary inside the Vol/OI Velocity card.
  // High Vol/OI flags are a velocity-derived result, so the summary stays with
  // the control that owns the scan instead of the general Capital Flow card.
  if (summaryEl) {
    var flaggedAll = [];
    [['near', nearStrikes], ['far', farStrikes]].forEach(function(pair) {
      var band = pair[0], pool = buildPool(pair[1]);
      pool.ceRows.forEach(function(r) { if (r.val > INST_THRESHOLDS[band].blockVal) flaggedAll.push({ strike: r.strike, side: 'CE', value: r.val, ratio: r.val / INST_THRESHOLDS[band].blockVal, band: band }); });
      pool.peRows.forEach(function(r) { if (r.val > INST_THRESHOLDS[band].blockVal) flaggedAll.push({ strike: r.strike, side: 'PE', value: r.val, ratio: r.val / INST_THRESHOLDS[band].blockVal, band: band }); });
    });
    var callFlags = flaggedAll.filter(function(item) { return item.side === 'CE'; }).length;
    var putFlags = flaggedAll.length - callFlags;
    var strongest = flaggedAll.slice().sort(function(a, b) { return b.ratio - a.ratio; })[0];
    var nearCount = flaggedAll.filter(function(item) { return item.band === 'near'; }).length;
    var farCount = flaggedAll.length - nearCount;
    var note = strongest
      ? 'Strongest: ' + _fmtSimStrike(strongest.strike) + ' ' + strongest.side + ' · ' + fmtN(strongest.value, 2) + 'x Vol/OI' + (strongest.band === 'near' ? ' · near ATM' : ' · far strike')
      : 'No strikes currently exceed the unusual-turnover threshold.';
    summaryEl.innerHTML = '<div class="voi-summary-stats">' +
      '<span class="voi-stat is-alert"><small>High turnover</small><strong>' + flaggedAll.length + '</strong></span>' +
      '<span class="voi-stat is-call"><small>Calls</small><strong>' + callFlags + '</strong></span>' +
      '<span class="voi-stat is-put"><small>Puts</small><strong>' + putFlags + '</strong></span>' +
      '</div><div class="voi-summary-note">' + note + '</div>' +
      '<div class="voi-summary-split"><span>Near ATM <b>' + nearCount + '</b></span><span>Far strikes <b>' + farCount + '</b></span><span>Scale <b>' + fmtN(simVel, 1) + '×</b></span></div>';
  }
}

  simRenderTable(gexData, simSpot, simIV) {
  // #sdt-rows lives inside the multi-strike Strike Detail Report modal
  // (strike-detail-report-modal in DashboardPro.html) — not always in the
  // DOM if that modal markup is ever absent, hence the null-guard on `el`
  // below. This function always computes the rows/stats regardless, so
  // the modal is current the instant it's opened rather than waiting for
  // the next tick.
  var el = document.getElementById('sdt-rows');
  var atm = this.simState.atm || (_data && (_data.atm || (_data.ctx && _data.ctx.atm))) || 0;
  var step = this.simState.step || (_data && (_data.strikeStep || _data.step)) || 50;
  var ratios = this.simState.volOiRatios || (_data && _data.volOiRatios) || {};
  // Do not let missing/partial Greeks erase valid option-chain strikes.
  // Build the report universe from the canonical chain and merge whatever
  // Greek enrichment exists for each strike.
  var rankedScoreByStrike = {};
  ((_data && _data.footprintRanked) || []).forEach(function(item) {
    var k = Number(item && item.strike);
    var v = Number(item && item.footprintScore);
    if (Number.isFinite(k) && Number.isFinite(v)) rankedScoreByStrike[k] = v;
  });
  var greekByStrike = {};
  (gexData || []).forEach(function(g) { greekByStrike[Number(g.strike)] = g; });
  var chainRows = ((_data && _data.chain) || []);
  if (chainRows.length) {
    gexData = chainRows.map(function(r) {
      var g = greekByStrike[Number(r.strike)] || {};
      var rowIv = r.ceIV != null && r.peIV != null ? (Number(r.ceIV) + Number(r.peIV)) / 2
        : r.ceIV != null ? Number(r.ceIV) : r.peIV != null ? Number(r.peIV) : simIV;
      var score = r.footprintScore != null ? Number(r.footprintScore) : rankedScoreByStrike[Number(r.strike)];
      return Object.assign({ strike:Number(r.strike), iv:rowIv, cDelta:null, pDelta:null, footprintScore:Number.isFinite(score) ? score : null }, g);
    }).filter(function(g) { return Number.isFinite(g.strike); });
  }
  // Real per-strike open interest lives on the chain rows (ceOI/peOI), not
  // on volOiRatios (which only carries ce_vol/pe_vol — traded volume — plus
  // the vol/OI ratio itself). The table was previously showing
  // ceVol+peVol under the "Open Interest" header, which is volume, not OI.
  var oiByStrike = {};
  ((_data && _data.chain) || []).forEach(function(r) {
    oiByStrike[r.strike] = { ce: r.ceOI || 0, pe: r.peOI || 0, ceChg: r.ceChgOI || 0, peChg: r.peChgOI || 0 };
  });

  // ── Near (ATM ±INST_NEAR_BAND_STRIKES) and Far strikes are now rendered
  // as two separately-scored sections rather than one flat "10 nearest"
  // window. This does two things the old single window couldn't:
  //   1. Far-band strikes actually show up at all (previously the table
  //      only ever displayed the 10 strikes closest to ATM, so a flagged
  //      strike further out was invisible here even though the crux card
  //      already scans the full chain for it).
  //   2. Each band's "Institutional Accumulation" call is judged against
  //      its OWN median OI, not one median blended across both — near-ATM
  //      strikes carry naturally heavier OI, so blending would either make
  //      near-band flags too easy or far-band flags nearly impossible.
  var nearAll = gexData.filter(function(g) { return instBandFor(g.strike, atm, step) === 'near'; });
  var farAll  = gexData.filter(function(g) { return instBandFor(g.strike, atm, step) === 'far'; });
  // The report is a qualified shortlist, not a dump of every visible strike.
  // Match the Crux's near threshold and require an even stronger footprint
  // farther from ATM, where weak prints are noisier.
  var qualifiedNear = nearAll.filter(function(g) { return Number(g.footprintScore) >= 70; });
  var qualifiedNearCount = qualifiedNear.length;
  qualifiedNear = qualifiedNear.slice().sort(function(a, b) { return Number(b.footprintScore) - Number(a.footprintScore); }).slice(0, 10);
  var qualifiedFar = farAll.filter(function(g) { return Number(g.footprintScore) >= 80; });
  var qualifiedFarCount = qualifiedFar.length;

  qualifiedNear.sort(function(a, b) { return b.strike - a.strike; });
  // After qualification, cap far results to the 8 strongest OI strikes.
  var farRanked = qualifiedFar.slice().sort(function(a, b) {
    var oa = oiByStrike[a.strike] || { ce: 0, pe: 0 };
    var ob = oiByStrike[b.strike] || { ce: 0, pe: 0 };
    return (ob.ce + ob.pe) - (oa.ce + oa.pe);
  }).slice(0, 8);
  farRanked.sort(function(a, b) { return b.strike - a.strike; });

  function medianOIOf(rows) {
    var totals = rows.map(function(g) {
      var s = oiByStrike[g.strike] || { ce: 0, pe: 0 };
      return s.ce + s.pe;
    }).sort(function(a, b) { return a - b; });
    return totals.length ? totals[Math.floor(totals.length / 2)] : 0;
  }

  // NEW (institutional strike-detail redesign): scaled against the rows
  // actually rendered in each section (qualifiedNear / farRanked), not the
  // whole far band, so the bar comparison stays meaningful for what's on
  // screen — same reasoning as maxOI in chain-view-models.js's
  // buildOiCombinedBarViewModel for the dense-chain expand panel.
  function maxOIOf(rows) {
    var vals = rows.map(function(g) {
      var s = oiByStrike[g.strike] || { ce: 0, pe: 0 };
      return s.ce + s.pe;
    }).concat([1]);
    return Math.max.apply(null, vals);
  }

  // Scales the new diverging CE/PE bar: largest SINGLE-LEG OI in the
  // section (not CE+PE combined like maxOIOf above), so a strike that's
  // almost entirely CE (or almost entirely PE) doesn't get artificially
  // shrunk against a combined total it doesn't actually share.
  function maxLegOIOf(rows) {
    var vals = rows.map(function(g) {
      var s = oiByStrike[g.strike] || { ce: 0, pe: 0 };
      return Math.max(s.ce || 0, s.pe || 0);
    }).concat([1]);
    return Math.max.apply(null, vals);
  }

  var nearMedianOI = medianOIOf(nearAll);
  var farMedianOI  = medianOIOf(farAll);
  var nearMaxOI = maxOIOf(qualifiedNear);
  var farMaxOI  = maxOIOf(farRanked);
  var nearMaxLegOI = maxLegOIOf(qualifiedNear);
  var farMaxLegOI  = maxLegOIOf(farRanked);

  

  // NEW: single combined-OI bar (total OI length + a dashed/hollow overlay
  // for the dominant leg's ΔOI). Redesigned per feedback: a solid filled
  // bar in the leg's red/green read as a directional call, which OI size
  // alone isn't — so the bar itself is now a dotted cyan track (matching
  // the design spec's "Large OI: Bright Cyan" mapping), independent of
  // which leg dominates; red/green stays reserved for the CE/PE text next
  // to it. Dotted fill instead of solid reads lighter against the dark
  // theme. Width is 100% of its cell (not a fixed px) so it fills
  // whatever the Open Interest column gives it instead of floating in
  // leftover space.
  // Diverging Call OI / Put OI bar — replaces the old single dotted-cyan
  // "total OI + dominant-leg overlay" bar. CE grows leftward from the
  // center divider, PE grows rightward from it, each scaled against
  // maxLegOI (the largest single-leg OI in the section currently
  // rendered), so the two sides stay visually comparable row-to-row.
  // Uses the project's own --ce/--pe tokens (same colors as the chain
  // table and OI Butterfly Bars) rather than the reference layout's
  // blue/red, so this reads as the same CE/PE convention everywhere else
  // on the dashboard.
  function oiBarHtml(ceOI, peOI, maxLegOI) {
    var cPct = maxLegOI > 0 ? Math.min(100, (ceOI / maxLegOI) * 100) : 0;
    var pPct = maxLegOI > 0 ? Math.min(100, (peOI / maxLegOI) * 100) : 0;
    return '<div style="display:flex;align-items:center;height:13px;min-width:0;">' +
      '<div class="sdt-ce-track" style="flex:1;"><div class="sdt-ce-bar" style="width:' + cPct.toFixed(1) + '%;"></div></div>' +
      '<div class="sdt-bar-divider"></div>' +
      '<div class="sdt-pe-track" style="flex:1;"><div class="sdt-pe-bar" style="width:' + pPct.toFixed(1) + '%;"></div></div>' +
    '</div>';
  }

  var maxPainStrike = (_data && _data.maxPain != null) ? Number(_data.maxPain) : null;
  
  const nearStructure = marketStructureLabels(
    qualifiedNear,
    atm,
    oiByStrike,
    maxPainStrike
);

const farStructure = marketStructureLabels(
    farRanked,
    atm,
    oiByStrike,
    maxPainStrike
);
  function rowHtml(g, band, medianOI, maxOI, maxLegOI, structure) {
    var isAtm = g.strike === atm;
    var rawRatio = ratios[String(g.strike)];
    var hasRatioData = !!rawRatio;
    var ratio = rawRatio || { ce: 0, pe: 0, ce_vol: 0, pe_vol: 0 };
    var oiSplit = oiByStrike[g.strike] || { ce: 0, pe: 0 };
    var totalOI = oiSplit.ce + oiSplit.pe;
    var volRatio = totalOI > 0 ? ((ratio.ce || 0) + (ratio.pe || 0)) / 2 : 0;
    // volRatio is on the same scale as the CE/PE Vol/OI Ratio panel above
    // (roughly 0-100+, "volume as % of OI"), not a 0-1 fraction. Large
    // resting size (OI well above this band's own median, by a
    // band-specific margin) plus low-enough turnover (also band-specific)
    // reads as institutional accumulation; if we never received a ratio
    // for this strike, that's missing data, not a "0% turnover" reading,
    // so it must not default into the institutional branch.
    var th = INST_THRESHOLDS[band];
    var isInst = hasRatioData && totalOI > medianOI * th.oiMult && volRatio < th.volRatioMax;
    var netDelta = Math.abs((g.cDelta || 0) - Math.abs(g.pDelta || 0));

    var oiDominant = oiSplit.ce >= oiSplit.pe ? 'CE' : 'PE';
    // NEW: the dominant leg's own ΔOI still drives the ΔOI Today column
    // and the Smart Money direction read below; the bar itself no longer
    // needs a dominant-leg concept now that it shows both legs directly.
    var oiDomChg = oiDominant === 'CE' ? (oiSplit.ceChg || 0) : (oiSplit.peChg || 0);
    var chgClr = oiDomChg > 0 ? 'var(--green)' : oiDomChg < 0 ? 'var(--amber)' : 'var(--txt3)';
    var dist = g.strike - atm;
    var distText = isAtm ? 'ATM' : (dist > 0 ? '+' + dist : String(dist));
    var badge = smartMoneyBadge(hasRatioData, isInst, oiDomChg, totalOI, volRatio, th);
    var struct = structure[g.strike];

return '<div class="sdt-row' +
       (isAtm ? ' atm-row' : '') +
       '" data-strike="' + g.strike + '">' +
      '<span style="font-family:var(--mono);font-weight:' + (isAtm ? 700 : 400) + ';color:' + (isAtm ? 'var(--txt)' : 'var(--txt2)') + ';">' + _fmtSimStrike(g.strike) + '</span>' +
      '<span style="font-family:var(--mono);color:' + (isAtm ? 'var(--green)' : 'var(--txt3)') + ';font-weight:' + (isAtm ? 700 : 400) + ';">' + distText + '</span>' +
      '<span class="sdt-oi-cellwrap">' +
        '<span class="sdt-oi-fig" style="color:var(--ce);text-align:right;">' + fmtK(oiSplit.ce) + '</span>' +
        oiBarHtml(oiSplit.ce, oiSplit.pe, maxLegOI) +
        '<span class="sdt-oi-fig" style="color:var(--pe);">' + fmtK(oiSplit.pe) + '</span>' +
      '</span>' +
      '<span style="display:flex;align-items:center;gap:4px;white-space:nowrap;">' +
        '<span style="width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:' + (oiDominant === 'CE' ? 'var(--ce)' : 'var(--pe)') + ';" title="' + oiDominant + ' is the larger leg at this strike"></span>' +
        '<span style="font-family:var(--mono);color:' + chgClr + ';">' + (oiDomChg >= 0 ? '+' : '\u2212') + fmtK(Math.abs(oiDomChg)) + '</span>' +
      '</span>' +
      '<span style="text-align:right;color:var(--txt2);font-family:var(--mono);">' + (hasRatioData ? fmtN(volRatio, 2) + 'x' : '—') + '</span>' +
      '<span style="text-align:right;color:var(--amber);font-family:var(--mono);">' + fmtN(g.iv || simIV, 1) + '%</span>' +
      '<span style="text-align:right;font-family:var(--mono);color:var(--txt);">' + fmtN(netDelta, 2) + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px;white-space:nowrap;">' +
        '<span>' + badge.dot + '</span>' +
        '<span style="color:' + badge.color + ';font-weight:600;">' + badge.label + '</span>' +
      '</span>' +
      '<span style="white-space:nowrap;color:' + (struct ? struct.color : 'var(--txt3)') + ';">' + (struct ? struct.text : '') + '</span>' +
    '</div>';
  }

  function sectionHtml(label, rows, band, medianOI, maxOI, maxLegOI, structure) {
    if (!rows.length) return '';
    var body = rows.map(function(g) { return rowHtml(g, band, medianOI, maxOI, maxLegOI, structure); }).join('');
    return '<div class="sim-strike-band-section" style="margin-bottom:10px;">' +
      '<div style="font-size:9px;font-weight:700;color:var(--txt3);text-transform:uppercase;letter-spacing:.06em;padding:4px 10px;">' + label + '</div>' +
      body + '</div>';
  }

  var html = sectionHtml('Qualified near ATM · score ≥70 · showing ' + qualifiedNear.length + ' of ' + qualifiedNearCount, qualifiedNear, 'near', nearMedianOI, nearMaxOI, nearMaxLegOI, nearStructure) +
             sectionHtml('Qualified far · score ≥80 · showing ' + farRanked.length + ' of ' + qualifiedFarCount, farRanked, 'far', farMedianOI, farMaxOI, farMaxLegOI, farStructure);
  if (el) setHtmlIfChanged(el, html || '<div style="padding:12px;color:var(--txt3);font-size:11px;">No strikes meet the current qualification rules.</div>');

  // ── Stat summary bar (ATM strike / spot / near-band total OI / near-band
  // PCR) — lives in the Strike Detail Report modal's header
  // (DashboardPro.html). Updated here on every call so it's never stale
  // relative to the rows below it, regardless of whether the modal is
  // currently open.
  var atmEl = document.getElementById('sdt-stat-atm');
  var spotEl = document.getElementById('sdt-stat-spot');
  var spotLabelEl = spotEl && spotEl.previousElementSibling;
  if (spotLabelEl && spotLabelEl.classList.contains('sdt-stat-label')) {
    spotLabelEl.textContent = window.dashboardInstrumentMode === 'currency' ? 'Futures Price' : 'Spot Price';
  }
  var totalOiEl = document.getElementById('sdt-stat-totaloi');
  var pcrEl = document.getElementById('sdt-stat-pcr');
  {
    var nearTotalCe = 0, nearTotalPe = 0;
    nearAll.forEach(function(g) {
      var s = oiByStrike[g.strike] || { ce: 0, pe: 0 };
      nearTotalCe += s.ce || 0;
      nearTotalPe += s.pe || 0;
    });
    var nearTotalOI = nearTotalCe + nearTotalPe;
    var nearPCR = nearTotalCe > 0 ? nearTotalPe / nearTotalCe : 0;
    var liveSpot = (_data && _data.spot != null) ? Number(_data.spot) : (this.simState.spot || simSpot);
    if (atmEl) atmEl.textContent = _fmtSimStrike(atm);
    if (spotEl) spotEl.textContent = (liveSpot != null && Number.isFinite(Number(liveSpot))) ? Number(liveSpot).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '\u2014';
    if (totalOiEl) totalOiEl.textContent = fmtK(nearTotalOI);
    if (pcrEl) {
      pcrEl.textContent = fmtN(nearPCR, 2);
      pcrEl.style.color = nearPCR >= 1 ? 'var(--green)' : nearPCR >= 0.8 ? 'var(--amber)' : 'var(--red)';
    }
  }
}
}

// ModalManager (open/close + Escape handling for all seven full-screen
// modals) has moved to Panels/modal-manager.js — see that file's header
// for the split rationale. Load it after this file and before
// dashboard.js (DashboardPro.html script order already updated).
