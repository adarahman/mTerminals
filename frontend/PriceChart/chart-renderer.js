// ============================================================
// chart-renderer.js
// Canvas rendering component for price chart
// Handles all drawing operations: grid, axes, candles, lines, overlays
// ============================================================

class ChartRenderer {
  constructor() {
    this._lastRenderCtx = null;
    this._lastOiLevels = [];
  }

  // Time mapping for gap compression (overnight/weekend gaps)
  buildTimeMap(points, gapThreshold, gapCap) {
    if (!points.length) {
      return { toVirtual: t => t, toReal: v => v, virtualStart: 0, virtualEnd: 0 };
    }
    const segs = [{ real: points[0].t, virtual: 0, gapBefore: false }];
    let vCursor = 0;
    for (let i = 1; i < points.length; i++) {
      const delta = points[i].t - points[i - 1].t;
      const isEdge = Boolean(points[i]._edge || points[i - 1]._edge);
      const isGap = delta > gapThreshold;
      vCursor += isGap ? (isEdge ? 0 : gapCap) : delta;
      segs.push({ real: points[i].t, virtual: vCursor, gapBefore: isGap });
    }
    const first = segs[0], last = segs[segs.length - 1];

    const findSeg = (arr, key, val) => {
      let lo = 0, hi = arr.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (arr[mid][key] <= val) lo = mid; else hi = mid;
      }
      return [arr[lo], arr[hi]];
    };

    const toVirtual = (t) => {
      if (t <= first.real) return first.virtual - (first.real - t);
      if (t >= last.real) return last.virtual + (t - last.real);
      const [a, b] = findSeg(segs, 'real', t);
      const realDelta = b.real - a.real;
      if (realDelta <= 0) return a.virtual;
      return a.virtual + ((t - a.real) / realDelta) * (b.virtual - a.virtual);
    };
    const toReal = (v) => {
      if (v <= first.virtual) return first.real - (first.virtual - v);
      if (v >= last.virtual) return last.real + (v - last.virtual);
      const [a, b] = findSeg(segs, 'virtual', v);
      const virtDelta = b.virtual - a.virtual;
      if (virtDelta <= 0) return a.real;
      // BUGFIX: was `(b.real - a.virtual)` — mixed the virtual axis into the
      // real-axis delta, so any segment where a.virtual !== a.real (i.e. any
      // segment after a compressed gap, which is the whole reason this
      // virtual/real mapping exists) produced a wrong interpolated
      // timestamp. toVirtual() above already does this correctly with
      // `(b.virtual - a.virtual)`; this mirrors that on the real axis.
      return a.real + ((v - a.virtual) / virtDelta) * (b.real - a.real);
    };
    const isInGap = (t) => {
      if (t <= first.real || t >= last.real) return false;
      const [, b] = findSeg(segs, 'real', t);
      return b.gapBefore === true;
    };
    return { toVirtual, toReal, isInGap, virtualStart: first.virtual, virtualEnd: last.virtual };
  }

  // Build compressed timeline preserving 1 bar slot across session breaks
  // while collapsing leading/trailing empty window edges to zero.
  buildSeriesTimeMap(series, windowStart, windowEnd, bucketMs) {
    const step = Number.isFinite(bucketMs) && bucketMs > 0 ? bucketMs : 60 * 1000;
    const gapThreshold = Math.max(step * 1.5, 20 * 60 * 1000);
    const mapPoints = (series || []).slice();
    if (mapPoints.length && windowStart < mapPoints[0].t) {
      mapPoints.unshift({ t: windowStart, _edge: true });
    }
    if (mapPoints.length && windowEnd > mapPoints[mapPoints.length - 1].t) {
      mapPoints.push({ t: windowEnd, _edge: true });
    }
    return this.buildTimeMap(mapPoints, gapThreshold, step);
  }

  // Main render method
  render(canvas, series, values, settings, rangeConfig, zoomState, dataBounds, options = {}) {
    const isCompact = Boolean(options && options.compact);
    const hPad = options.horizontalPadding != null ? Number(options.horizontalPadding) : (isCompact ? 0 : 24);
    const minH = options.minHeight != null ? Number(options.minHeight) : (isCompact ? 116 : 320);
    const maxH = options.maxHeight != null ? Number(options.maxHeight) : Infinity;
    const minW = options.minWidth != null ? Number(options.minWidth) : (isCompact ? 120 : 160);
    const parent = canvas && canvas.parentElement;
    const parentW = parent && parent.clientWidth > 0 ? parent.clientWidth : (options.fallbackWidth || 280);
    const parentH = parent && parent.clientHeight > 0 ? parent.clientHeight : (options.fallbackHeight || minH);
    const W0 = Math.max(minW, parentW - hPad);
    const H0 = Math.max(minH, Math.min(maxH, parentH));
    const ctx = sizeCanvasIfChanged(canvas, W0, H0);
    const W = W0, H = H0;
    // Price axis sits on the RIGHT: the chart advances left→right, so new
    // candles form at the right edge — keeping the price scale there means
    // the newest data lines up directly against the axis you're reading it
    // off, instead of the eye jumping all the way back to the left margin.
    const showTimeLabels = options.showTimeLabels !== undefined ? Boolean(options.showTimeLabels) : !isCompact;
    const PAD = options.pad || (isCompact
      ? { l: 6, r: 46, t: 8, b: showTimeLabels ? 16 : 8 }
      : { l: 12, r: 62, t: 12, b: 22 });
    const PW = W - PAD.l - PAD.r, PH = H - PAD.t - PAD.b;
    this._lastOiLevels = [];

    const isDark = window.matchMedia('(prefers-color-scheme:dark)').matches;
    const C = {
      bg: isDark ? '#131722' : 'transparent',
      grid: isDark ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.06)',
      axisBorder: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.14)',
      axisLbl: isDark ? '#787B86' : '#868E96',
      line: settings.lineColor || '#2962FF',
      lineGlow: isDark ? 'rgba(41,98,255,0.45)' : 'rgba(41,98,255,0.3)',
      up: settings.upColor || '#26A69A',
      down: settings.downColor || '#EF5350',
      sma: '#FFD43B',
      ema: '#B197FC',
      vwap: settings.vwapColor || '#FF8C42',
    };

    ctx.clearRect(0, 0, W, H);

    if (!series || !series.length) return { ctx, PAD, PW, PH, W, H, xScale: null, yScale: null, tmap: null, vWindowStart: 0, vSpan: 1, span: 0, y0: 0, y1: 0, C, compact: isCompact };
    if (isDark) {
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, W, H);
    }

    // Y-axis is fit to the ENTIRE visible window, so a full session's
    // move fits on screen instead of clipping against a scale fitted to
    // only the most recent candles.
    const livePrice = Number(dataBounds && dataBounds.livePrice);
    const priceValues = settings.type === 'candle'
      ? series.map(c => c.l) : values.slice();
    const highValues = settings.type === 'candle'
      ? series.map(c => c.h) : values.slice();
    if(Number.isFinite(livePrice) && livePrice > 0){
      priceValues.push(livePrice);
      highValues.push(livePrice);
    }
    const visiblePrices = [...priceValues, ...highValues].map(Number).filter(Number.isFinite);
    // OI levels are reference overlays. Let candle prices and the live quote
    // determine the frame so a distant wall or gamma level cannot flatten
    // the visible price action. Offscreen levels are marked at the edge by
    // drawOiLevels().
    const yMin = visiblePrices.length ? Math.min(...visiblePrices) : 0;
    const yMax = visiblePrices.length ? Math.max(...visiblePrices) : 1;
    const baseSpan = (yMax - yMin) || Math.max(Math.abs(yMax) * 0.01, 0.1);
    const yZoom = Number(zoomState && zoomState.yZoomFactor) > 0 ? Number(zoomState.yZoomFactor) : 1;
    const framePct = Number(options && options.priceFramePct);
    const hasPctFrame = Number.isFinite(framePct) && framePct > 0;
    const frameAnchorRaw = Number(options && options.priceFrameAnchor);
    const frameAnchor = Number.isFinite(frameAnchorRaw) && frameAnchorRaw > 0
      ? frameAnchorRaw
      : (Number.isFinite(livePrice) && livePrice > 0 ? livePrice : (yMin + yMax) / 2);
    const yCenter = hasPctFrame ? frameAnchor : (yMin + yMax) / 2;
    const reqHalfForData = hasPctFrame
      ? Math.max(Math.abs(yMax - frameAnchor), Math.abs(frameAnchor - yMin)) * 1.08
      : baseSpan * 0.6;
    const minHalfForPct = hasPctFrame ? Math.max(frameAnchor * (framePct / 100), 0.05) : 0;
    const halfY = Math.max(minHalfForPct, reqHalfForData) / yZoom;
    const y0 = yCenter - halfY, y1 = yCenter + halfY;

    // Build time map with gap compression (1 candle slot across session breaks).
    const tmap = this.buildSeriesTimeMap(
      series, zoomState.windowStart, zoomState.windowEnd, rangeConfig.bucketMs
    );
    const vDataStart = tmap.toVirtual(zoomState.windowStart);
    const vDataEnd = tmap.toVirtual(zoomState.windowEnd);
    const vDataSpan = Math.max(1, vDataEnd - vDataStart);
    const atLeftEdge = zoomState.windowStart <= (dataBounds.minT + Math.max(1, rangeConfig.bucketMs));
    const vLeftPad = atLeftEdge
      ? Math.min(vDataSpan * 0.08, Math.max(vDataSpan * 0.02, rangeConfig.bucketMs * 0.6))
      : 0;
    const atRightEdge = zoomState.windowEnd >= (dataBounds.maxT - Math.max(1, rangeConfig.bucketMs));
    const vRightPad = atRightEdge
      ? Math.min(vDataSpan * 0.25, Math.max(vDataSpan * 0.06, rangeConfig.bucketMs * 1.5))
      : 0;
    const vWindowStart = vDataStart - vLeftPad;
    const vWindowEnd = vDataEnd + vRightPad;
    const vSpan = Math.max(1, vWindowEnd - vWindowStart);

    const hasVisibleVol = settings.showVolume !== false
      && series.some((c) => Number.isFinite(Number(c && c.v)) && Number(c.v) > 0);
    const priceH = hasVisibleVol ? Math.max(40, Math.round(PH * 0.80)) : PH;
    const xScale = t => PAD.l + ((tmap.toVirtual(t) - vWindowStart) / vSpan) * PW;
    const yScale = v => PAD.t + priceH - ((v - y0) / (y1 - y0)) * priceH;

    // Store render context for interaction handlers
    this._lastRenderCtx = {
      windowStart: zoomState.windowStart,
      windowEnd: zoomState.windowEnd,
      span: zoomState.windowEnd - zoomState.windowStart,
      PAD, PW, PH, priceH, W, H,
      y0, y1, C, compact: isCompact,
      dataMinT: dataBounds.minT,
      dataMaxT: dataBounds.maxT,
      bucketMs: rangeConfig.bucketMs,
      minSpan: rangeConfig.bucketMs * 5,
      tmap, vWindowStart, vSpan,
      xScale, yScale
    };

    // Draw grid and axis dividers
    const gridCount = options.gridCount != null ? Number(options.gridCount) : (isCompact ? 3 : 5);
    if (settings.showGrid !== false) {
      this._drawGrid(ctx, PAD, PW, priceH, W, y0, y1, C, gridCount, isCompact);
    }

    // Draw time labels (and vertical time gridlines when grid enabled)
    if (showTimeLabels) {
      this._drawTimeLabels(ctx, settings.range, zoomState, tmap, xScale, PAD, PW, PH, W, H, C, settings.showGrid);
    }

    // Axis border lines separating plot canvas from price and time gutters
    ctx.save();
    ctx.strokeStyle = C.axisBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.l + PW + 0.5, PAD.t);
    ctx.lineTo(PAD.l + PW + 0.5, PAD.t + PH);
    ctx.moveTo(PAD.l, PAD.t + PH + 0.5);
    ctx.lineTo(PAD.l + PW, PAD.t + PH + 0.5);
    if (hasVisibleVol) {
      ctx.moveTo(PAD.l, PAD.t + priceH + 0.5);
      ctx.lineTo(PAD.l + PW, PAD.t + priceH + 0.5);
    }
    ctx.stroke();
    ctx.restore();

    // Draw volume strictly inside its dedicated bottom pane below priceH.
    if (hasVisibleVol) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.l, PAD.t + priceH + 1, PW, Math.max(0, PH - priceH - 1));
      ctx.clip();
      this._drawVolume(ctx, series, xScale, PAD, PW, PH, priceH, rangeConfig, vSpan);
      ctx.restore();
    }

    // Draw main chart (candles or line) clipped to the price pane so wide
    // bars, thick strokes, or wicks never overlap volume or the right axis.
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.l, PAD.t, PW, priceH);
    ctx.clip();
    if (options && Array.isArray(options.gexProfile) && options.gexProfile.length) {
      this._drawGexProfile(ctx, PAD, PW, priceH, yScale, y0, y1, options.gexProfile, isCompact);
    }
    if (settings.type === 'candle') {
      this._drawCandles(ctx, series, xScale, yScale, C, rangeConfig, vSpan, PW);
    } else {
      this._drawLine(ctx, series, xScale, yScale, C, settings.glow, PAD, priceH);
    }
    ctx.restore();

    return {
      ctx, PAD, PW, PH, priceH, W, H, xScale, yScale, tmap,
      vWindowStart, vSpan, span: zoomState.windowEnd - zoomState.windowStart,
      y0, y1, C, compact: isCompact,
    };
  }

  _drawGexProfile(ctx, PAD, PW, priceH, yScale, y0, y1, gexProfile, isCompact) {
    if (!Array.isArray(gexProfile) || !gexProfile.length || PW < 120 || priceH < 40) return;
    const rows = [];
    for (let i = 0; i < gexProfile.length; i++) {
      const g = gexProfile[i];
      if (!g) continue;
      const strike = Number(g.strike);
      const netGex = Number(g.netGEX);
      if (!Number.isFinite(strike) || !Number.isFinite(netGex) || netGex === 0) continue;
      if (strike < y0 || strike > y1) continue;
      rows.push({ strike, netGex, y: yScale(strike) });
    }
    if (!rows.length) return;
    rows.sort((a, b) => a.strike - b.strike);
    const maxAbs = Math.max(...rows.map((r) => Math.abs(r.netGex)));
    if (!(maxAbs > 0)) return;
    const maxBarW = Math.min(PW * 0.22, isCompact ? 54 : 92);
    let minGapPx = Infinity;
    for (let i = 1; i < rows.length; i++) {
      const gap = Math.abs(rows[i].y - rows[i - 1].y);
      if (gap > 0.5 && gap < minGapPx) minGapPx = gap;
    }
    const barH = Number.isFinite(minGapPx)
      ? Math.max(2, Math.min(isCompact ? 9 : 13, minGapPx * 0.62))
      : (isCompact ? 5 : 8);
    const rightX = PAD.l + PW;
    ctx.save();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.y + barH / 2 < PAD.t || r.y - barH / 2 > PAD.t + priceH) continue;
      const w = Math.max(2, (Math.abs(r.netGex) / maxAbs) * maxBarW);
      const x = rightX - w;
      const y = r.y - barH / 2;
      const pos = r.netGex > 0;
      ctx.fillStyle = pos ? 'rgba(38, 166, 154, 0.20)' : 'rgba(239, 83, 80, 0.20)';
      ctx.fillRect(x, y, w, barH);
      ctx.fillStyle = pos ? 'rgba(38, 166, 154, 0.58)' : 'rgba(239, 83, 80, 0.58)';
      ctx.fillRect(x, y, 1.5, barH);
    }
    ctx.restore();
  }

  _drawVolume(ctx, series, xScale, PAD, PW, PH, priceH, rangeConfig, vSpan) {
    const vols = series.map((c) => Number(c && c.v)).filter((v) => Number.isFinite(v) && v > 0);
    if (!vols.length) return;
    const maxV = Math.max(...vols);
    if (maxV <= 0) return;
    const bucketPx = rangeConfig.bucketMs / vSpan * PW;
    const maxVolW = Math.max(26, Math.min(96, PW * 0.12));
    const bw = Math.max(2, Math.min(maxVolW, bucketPx * 0.68));
    const volAreaH = Math.max(8, (PH - priceH) - 4);
    const baseY = PAD.t + PH;
    ctx.save();
    series.forEach((c) => {
      const vol = Number(c && c.v);
      if (!Number.isFinite(vol) || vol <= 0) return;
      const x = xScale(c.t);
      const barH = Math.max(1, (vol / maxV) * volAreaH);
      const up = (c.c ?? c.p ?? 0) >= (c.o ?? c.c ?? c.p ?? 0);
      ctx.fillStyle = up ? 'rgba(38, 166, 154, 0.42)' : 'rgba(239, 83, 80, 0.42)';
      ctx.fillRect(x - bw / 2, baseY - barH, bw, barH);
    });
    ctx.restore();
  }

  drawLastPriceMarker(renderResult, price, countdownText = null, directionColor = null) {
    const value = Number(price);
    if (!renderResult || !Number.isFinite(value) || value <= 0
        || value < renderResult.y0 || value > renderResult.y1) return false;
    const {ctx, PAD, PW, PH, yScale} = renderResult;
    const effPH = renderResult.priceH != null ? renderResult.priceH : PH;
    const y = yScale(value);
    const axisX = PAD.l + PW;
    const markerColor = directionColor || '#2962FF';
    ctx.save();
    ctx.strokeStyle = markerColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(axisX, y);
    ctx.stroke();
    ctx.setLineDash([]);
    const isCompact = Boolean(renderResult.compact);
    const hasTimer = !isCompact && Boolean(countdownText);
    const pillH = hasTimer ? 28 : (isCompact ? 15 : 17);
    const pillTop = Math.max(PAD.t, Math.min(PAD.t + effPH - pillH, y - pillH / 2));
    ctx.fillStyle = markerColor;
    ctx.fillRect(axisX + 1, pillTop, PAD.r - 3, pillH);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${isCompact ? 9 : 10}px Inter,sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      value.toLocaleString('en-IN', {maximumFractionDigits: Math.abs(value) < 20 ? 3 : 2}),
      axisX + PAD.r / 2,
      pillTop + (hasTimer ? 9 : pillH / 2),
      PAD.r - 5
    );
    if (hasTimer) {
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '600 9px Inter,sans-serif';
      ctx.fillText(countdownText, axisX + PAD.r / 2, pillTop + 21, PAD.r - 5);
    }
    ctx.restore();
    return true;
  }

  drawOiLevels(renderResult, oiLevels, options = {}) {
    this._lastOiLevels = [];
    if (!renderResult || !oiLevels || typeof oiLevels !== 'object') return 0;
    const { ctx, PAD, PW, PH, yScale, y0, y1 } = renderResult;
    const effPH = renderResult.priceH != null ? renderResult.priceH : PH;
    const isCompact = Boolean((options && options.compact) || renderResult.compact);
    const specs = [
      { key: 'ceWall', label: 'CE Wall', shortLabel: 'CE', color: '#EF5350', dash: [6, 4] },
      { key: 'peWall', label: 'PE Wall', shortLabel: 'PE', color: '#26A69A', dash: [6, 4] },
      { key: 'maxPain', label: 'Max Pain', shortLabel: 'MP', color: '#A855F7', dash: [4, 4] },
      { key: 'gammaFlip', label: 'γ Flip', shortLabel: 'γ', color: '#F59E0B', dash: [2, 3] },
      { key: 'emUpper', label: 'EM+', shortLabel: 'EM+', color: '#38BDF8', dash: [3, 4], alpha: 0.62 },
      { key: 'emLower', label: 'EM−', shortLabel: 'EM−', color: '#38BDF8', dash: [3, 4], alpha: 0.62 },
    ];
    const fmtP = (v) => this._formatAxisPrice(v, y0, y1);
    const levels = specs
      .map((spec) => ({ ...spec, price: Number(oiLevels[spec.key]) }))
      .filter((item) => Number.isFinite(item.price) && item.price > 0)
      .map((item) => ({ ...item, rawY: yScale(item.price) }))
      .map((item) => ({
        ...item,
        isOffscreen: item.rawY < PAD.t || item.rawY > PAD.t + effPH,
        y: Math.max(PAD.t, Math.min(PAD.t + effPH, item.rawY)),
      }));
    if (!levels.length) return 0;

    const resolveVerticalSlots = (items, getDesiredY, minY, maxY, step) => {
      const n = items.length;
      if (!n) return [];
      const ys = items.map((item) => Math.max(minY, Math.min(maxY, getDesiredY(item))));
      // Forward pass: push colliding lower pills down.
      for (let i = 1; i < n; i++) {
        if (ys[i] - ys[i - 1] < step) ys[i] = ys[i - 1] + step;
      }
      // Clamp last pill and run backward pass so bottom-edge pile-ups fan upward cleanly.
      if (ys[n - 1] > maxY) {
        ys[n - 1] = maxY;
        for (let i = n - 2; i >= 0; i--) {
          if (ys[i + 1] - ys[i] < step) ys[i] = ys[i + 1] - step;
        }
      }
      for (let i = 0; i < n; i++) {
        ys[i] = Math.max(minY, Math.min(maxY, ys[i]));
      }
      return ys;
    };

    const th = isCompact ? 12 : 15;
    const axisPillH = isCompact ? 12 : 15;
    // Merge levels that are literally equal OR visually about to coincide
    // (within 75% of one pill height on screen) so nearby lines never collide
    // or squeeze/truncate each other.
    levels.sort((a, b) => a.y - b.y || a.rawY - b.rawY);
    const samePriceTol = Math.max(0.01, Math.abs(y1 - y0) * 0.002);
    const nearPxTol = th * 0.75;
    const groups = [];
    for (const item of levels) {
      const prev = groups[groups.length - 1];
      const sameEdge = prev && prev.isOffscreen === item.isOffscreen
        && (!item.isOffscreen || (prev.rawY < PAD.t) === (item.rawY < PAD.t));
      const aboutToCoincide = sameEdge && (
        Math.abs(prev.price - item.price) <= samePriceTol
        || (!item.isOffscreen && Math.abs(prev.y - item.y) <= nearPxTol)
      );
      if (aboutToCoincide) {
        prev.members.push(item);
        const shown = prev.members.slice(0, 2).map((m) => m.shortLabel).join(' · ');
        const extra = prev.members.length - 2;
        prev.label = extra > 0 ? `${shown} +${extra}` : shown;
      } else {
        groups.push({ ...item, members: [item] });
      }
    }

    const labelStep = th + (isCompact ? 2 : 3);
    const axisStep = axisPillH + 1;
    const minLy = PAD.t + th / 2 + 1;
    const maxLy = PAD.t + effPH - th / 2 - 1;
    const minAy = PAD.t + axisPillH / 2;
    const maxAy = PAD.t + effPH - axisPillH / 2;

    const labelYs = resolveVerticalSlots(
      groups,
      (g) => (g.isOffscreen ? g.y : g.y - th / 2 - 1),
      minLy,
      maxLy,
      labelStep,
    );
    const axisYs = resolveVerticalSlots(
      groups,
      (g) => g.y,
      minAy,
      maxAy,
      axisStep,
    );
    // Keep right-axis key-level pills clear of the live last-price marker pill.
    const livePx = Number(options && options.livePrice);
    if (Number.isFinite(livePx) && livePx > 0 && livePx >= y0 && livePx <= y1) {
      const liveY = yScale(livePx);
      const liveClear = (isCompact ? 15 : 17) / 2 + axisPillH / 2 + 1;
      for (let i = 0; i < axisYs.length; i++) {
        if (Math.abs(axisYs[i] - liveY) < liveClear) {
          const pushUp = liveY - liveClear;
          const pushDown = liveY + liveClear;
          axisYs[i] = axisYs[i] <= liveY
            ? (pushUp >= minAy ? pushUp : Math.min(maxAy, pushDown))
            : (pushDown <= maxAy ? pushDown : Math.max(minAy, pushUp));
        }
      }
      // Re-run slot pass in case avoiding liveY introduced a new neighbor collision.
      const reordered = resolveVerticalSlots(
        groups.map((g, i) => ({ y: axisYs[i] })),
        (g) => g.y,
        minAy,
        maxAy,
        axisStep,
      );
      for (let i = 0; i < axisYs.length; i++) axisYs[i] = reordered[i];
    }

    const fitText = (text, maxWidth) => {
      if (ctx.measureText(text).width <= maxWidth) return text;
      const ellipsis = '…';
      let cut = text;
      while (cut.length > 1 && ctx.measureText(cut + ellipsis).width > maxWidth) {
        cut = cut.slice(0, -1).trimEnd();
      }
      return cut + ellipsis;
    };

    const recorded = [];
    ctx.save();
    groups.forEach((item, idx) => {
      const ly = labelYs[idx];
      const ay = axisYs[idx];

      // Plot line clipped inside plot rect.
      if (!item.isOffscreen) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(PAD.l, PAD.t, PW, effPH);
        ctx.clip();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = isCompact ? 1 : 1.15;
        ctx.globalAlpha = item.alpha != null ? item.alpha : 0.82;
        ctx.setLineDash(isCompact ? [3, 3] : item.dash);
        ctx.beginPath();
        ctx.moveTo(PAD.l, item.y);
        ctx.lineTo(PAD.l + PW, item.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Measure the full rendered string (including offscreen arrow) and cap
      // pill width cleanly with ellipsis so it never spills across candles.
      const arrow = item.isOffscreen ? (item.rawY < PAD.t ? ' ↑' : ' ↓') : '';
      const padX = isCompact ? 3.5 : 5;
      const maxPillW = Math.max(48, PW * 0.55);
      ctx.save();
      ctx.font = `600 ${isCompact ? 8.5 : 10}px Inter,sans-serif`;
      const arrowW = arrow ? ctx.measureText(arrow).width : 0;
      const coreLabel = fitText(item.label, Math.max(24, maxPillW - padX * 2 - arrowW));
      const displayText = `${coreLabel}${arrow}`;
      const tw = Math.min(maxPillW, ctx.measureText(displayText).width + padX * 2);
      const bx = PAD.l + (isCompact ? 4 : 8);
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = 'rgba(19, 23, 34, 0.88)';
      ctx.fillRect(bx, ly - th / 2, tw, th);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, ly - th / 2, tw, th);
      ctx.fillStyle = item.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(displayText, bx + padX, ly);
      ctx.restore();

      // Thin connector when a pill nudged noticeably away from its true price line.
      if (!item.isOffscreen && Math.abs(ly - item.y) > th * 0.9) {
        ctx.save();
        ctx.strokeStyle = item.color;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(bx + tw / 2, ly < item.y ? ly + th / 2 : ly - th / 2);
        ctx.lineTo(bx + tw / 2, item.y);
        ctx.stroke();
        ctx.restore();
      }

      // Right-axis price pill (collision-resolved too).
      const axisX = PAD.l + PW + 1;
      const axisY = ay - axisPillH / 2;
      const axisW = PAD.r - 3;
      ctx.save();
      ctx.fillStyle = item.color;
      ctx.fillRect(axisX, axisY, axisW, axisPillH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${isCompact ? 8.5 : 9.5}px Inter,sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtP(item.price), PAD.l + PW + PAD.r / 2, ay, PAD.r - 4);
      ctx.restore();

      // Record every constituent member so hover/click popovers keep working even when merged.
      for (const m of item.members) {
        recorded.push({
          key: m.key,
          label: item.members.length > 1 ? item.label : m.label,
          shortLabel: m.shortLabel,
          price: m.price,
          y: m.y,
          isOffscreen: m.isOffscreen,
          ly,
          color: m.color,
          bx,
          by: ly - th / 2,
          bw: tw,
          bh: th,
          ax: axisX,
          ay: axisY,
          aw: axisW,
          ah: axisPillH,
        });
      }
    });
    ctx.restore();
    this._lastOiLevels = recorded;
    return levels.length;
  }

  findOiLevelAtPoint(x, y, tolerance = 8) {
    const levels = Array.isArray(this._lastOiLevels) ? this._lastOiLevels : [];
    if (!levels.length || !Number.isFinite(y)) return null;
    if (Number.isFinite(x)) {
      const boxPad = 3;
      for (const item of levels) {
        if (x >= item.bx - boxPad && x <= item.bx + item.bw + boxPad
            && y >= item.by - boxPad && y <= item.by + item.bh + boxPad) {
          return item;
        }
        if (x >= item.ax - boxPad && x <= item.ax + item.aw + boxPad
            && y >= item.ay - boxPad && y <= item.ay + item.ah + boxPad) {
          return item;
        }
      }
    }
    let nearest = null;
    let bestDist = Math.max(2, Number(tolerance) || 8);
    for (const item of levels) {
      const dist = Math.abs(item.y - y);
      if (dist <= bestDist) {
        bestDist = dist;
        nearest = item;
      }
    }
    return nearest;
  }

  _drawGrid(ctx, PAD, PW, PH, W, y0, y1, C, gridCount = 5, isCompact = false) {
    const count = Math.max(2, Number(gridCount) || 5);
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    for (let g = 0; g <= count; g++) {
      const gy = Math.round(PAD.t + (g / count) * PH) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.l, gy);
      ctx.lineTo(W - PAD.r, gy);
      ctx.stroke();
      const val = y1 - (g / count) * (y1 - y0);
      ctx.fillStyle = C.axisLbl;
      ctx.font = `${isCompact ? 8.5 : 10}px Inter,sans-serif`;
      // Right-anchored, drawn just past the plot area's right edge — see
      // the PAD comment in render() for why the axis lives here.
      ctx.textAlign = 'left';
      const span = Math.abs(y1 - y0);
      const axisDigits = span < 5 ? 3 : span < 200 ? 2 : 0;
      const axisText = axisDigits
        ? val.toLocaleString('en-IN', {minimumFractionDigits: axisDigits, maximumFractionDigits: axisDigits})
        : fmtI(val);
      ctx.fillText(axisText, W - PAD.r + (isCompact ? 4 : 6), gy + 3, PAD.r - (isCompact ? 6 : 8));
    }
  }

  _drawTimeLabels(ctx, range, zoomState, tmap, xScale, PAD, PW, PH, W, H, C, showGrid = true) {
    const LABEL_STEP_MS = {
      '1m': 10 * 60 * 1000,
      '3m': 30 * 60 * 1000,
      '5m': 60 * 60 * 1000,
      '15m': 60 * 60 * 1000,
      '30m': 2 * 60 * 60 * 1000,
      '1h': 6 * 60 * 60 * 1000,
      '2h': 12 * 60 * 60 * 1000,
      '4h': 24 * 60 * 60 * 1000,
      '1d': 14 * 24 * 60 * 60 * 1000,
    };
    let labelStep = LABEL_STEP_MS[range];
    const span = zoomState.windowEnd - zoomState.windowStart;
    if (!labelStep) {
      const niceSteps = [1000,5000,10000,30000,60000,300000,600000,900000,1800000,3600000,7200000,14400000,21600000,43200000,86400000,7*86400000,14*86400000,30*86400000,60*86400000,90*86400000,180*86400000,365*86400000,730*86400000,1825*86400000];
      labelStep = niceSteps.find(s => s >= span/6) || niceSteps[niceSteps.length-1];
    }
    const showSeconds = labelStep < 60000;
    const showDate = labelStep >= 24 * 60 * 60 * 1000;
    const fmtOpts = showDate
      ? { month:'short', day:'numeric' }
      : showSeconds
        ? { hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false }
        : { hour:'2-digit', minute:'2-digit', hour12:false };
    ctx.font = '10px Inter,sans-serif';
    ctx.textAlign = 'center';
    for (let t = Math.ceil(zoomState.windowStart/labelStep)*labelStep; t <= zoomState.windowEnd; t += labelStep) {
      if (tmap.isInGap(t)) continue;
      const x = xScale(t);
      if (x < PAD.l + 18 || x > W - PAD.r - 22) continue;
      if (showGrid) {
        const gx = Math.round(x) + 0.5;
        ctx.strokeStyle = C.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, PAD.t);
        ctx.lineTo(gx, PAD.t + PH);
        ctx.stroke();
      }
      const label = showDate ? new Date(t).toLocaleDateString([], fmtOpts) : new Date(t).toLocaleTimeString([], fmtOpts);
      ctx.fillStyle = C.axisLbl;
      ctx.fillText(label, x, H - 6);
    }
    ctx.textAlign = 'left';
  }

  _drawCandles(ctx, series, xScale, yScale, C, rangeConfig, vSpan, PW) {
    const bucketPx = rangeConfig.bucketMs / vSpan * PW;
    const maxCandleW = Math.max(26, Math.min(96, PW * 0.12));
    const cw = Math.max(2, Math.min(maxCandleW, bucketPx * 0.72));
    series.forEach((c) => {
      const x = xScale(c.t);
      const crispX = Math.round(x) + 0.5;
      const up = c.c >= c.o;
      ctx.strokeStyle = ctx.fillStyle = up ? C.up : C.down;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crispX, yScale(c.h));
      ctx.lineTo(crispX, yScale(c.l));
      ctx.stroke();
      const bodyTop = yScale(Math.max(c.o, c.c)), bodyBot = yScale(Math.min(c.o, c.c));
      ctx.fillRect(x - cw / 2, bodyTop, cw, Math.max(1.5, bodyBot - bodyTop));
    });
  }

  _drawLine(ctx, series, xScale, yScale, C, glow, PAD, PH) {
    if (!series.length) return;
    if (PAD && PH) {
      const grad = ctx.createLinearGradient(0, PAD.t, 0, PAD.t + PH);
      grad.addColorStop(0, 'rgba(41, 98, 255, 0.24)');
      grad.addColorStop(1, 'rgba(41, 98, 255, 0.0)');
      ctx.save();
      ctx.beginPath();
      series.forEach((t, i) => {
        const x = xScale(t.t), y = yScale(t.p);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      });
      ctx.lineTo(xScale(series[series.length - 1].t), PAD.t + PH);
      ctx.lineTo(xScale(series[0].t), PAD.t + PH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    }
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 1.8;
    if (glow) {
      ctx.shadowColor = C.lineGlow;
      ctx.shadowBlur = 5;
    }
    ctx.beginPath();
    series.forEach((t, i) => {
      const x = xScale(t.t), y = yScale(t.p);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  drawOverlay(ctx, series, values, periods, color, xScale, yScale, calcFn) {
    periods.forEach(p => {
      const out = calcFn(values, p);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      out.forEach((v, i) => {
        if (v == null) return;
        const x = xScale(series[i].t), y = yScale(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
  }

  drawVwap(ctx, series, xScale, yScale, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    let started = false;
    series.forEach((pt) => {
      if (pt.vw == null) return;
      const x = xScale(pt.t), y = yScale(pt.vw);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  getLastRenderCtx() {
    return this._lastRenderCtx;
  }

  _formatAxisPrice(value, y0, y1) {
    const span = Math.abs(y1 - y0);
    const digits = span < 5 || Math.abs(value) < 20 ? 3 : span < 200 ? 2 : 0;
    return value.toLocaleString('en-IN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  drawAnnotations(renderResult, drawings, draftDrawing, hover, activeTool) {
    if (!renderResult) return;
    const { ctx, PAD, PW, PH, W, H, xScale, yScale, y0, y1, tmap, vWindowStart, vSpan } = renderResult;
    const items = [...(drawings || [])];
    if (draftDrawing) items.push({ ...draftDrawing, _draft: true });

    const fmtP = (v) => this._formatAxisPrice(v, y0, y1);
    const drawHLine = (price, color, labelPrefix = '') => {
      const y = yScale(price);
      if (y < PAD.t || y > PAD.t + PH) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(PAD.l, y);
      ctx.lineTo(PAD.l + PW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const txt = `${labelPrefix}${fmtP(price)}`;
      ctx.fillStyle = color;
      ctx.fillRect(PAD.l + PW + 1, y - 8, PAD.r - 3, 16);
      ctx.fillStyle = '#0F1117';
      ctx.font = '700 10px Inter,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, PAD.l + PW + PAD.r / 2, y, PAD.r - 5);
      ctx.restore();
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.l, PAD.t, PW, PH);
    ctx.clip();

    items.forEach((item) => {
      if (!item) return;
      if (item.type === 'trend') {
        const x1 = xScale(item.t1), y1p = yScale(item.p1);
        const x2 = xScale(item.t2), y2p = yScale(item.p2);
        ctx.save();
        ctx.strokeStyle = '#FFD43B';
        ctx.lineWidth = 1.6;
        if (item._draft) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y1p);
        ctx.lineTo(x2, y2p);
        ctx.stroke();
        ctx.fillStyle = '#FFD43B';
        [[x1, y1p], [x2, y2p]].forEach(([px, py]) => {
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      } else if (item.type === 'box') {
        const x1 = xScale(item.t1), y1p = yScale(item.p1);
        const x2 = xScale(item.t2), y2p = yScale(item.p2);
        const rx = Math.min(x1, x2), ry = Math.min(y1p, y2p);
        const rw = Math.abs(x2 - x1), rh = Math.abs(y2p - y1p);
        ctx.save();
        ctx.fillStyle = 'rgba(77, 171, 247, 0.14)';
        ctx.strokeStyle = 'rgba(77, 171, 247, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      } else if (item.type === 'fib') {
        const x1 = Math.min(xScale(item.t1), xScale(item.t2));
        const x2 = Math.max(xScale(item.t1), xScale(item.t2));
        const left = Math.max(PAD.l, x1);
        const right = Math.min(PAD.l + PW, Math.max(left + 40, x2));
        const levels = [
          [0, '#FF6B6B'], [0.236, '#FFA94D'], [0.382, '#FFD43B'],
          [0.5, '#69DB7C'], [0.618, '#38D9A9'], [0.786, '#74C0FC'], [1, '#ADB5BD'],
        ];
        ctx.save();
        ctx.font = '10px Inter,sans-serif';
        levels.forEach(([ratio, color]) => {
          const price = item.p2 + (item.p1 - item.p2) * ratio;
          const y = yScale(price);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 2]);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(right, y);
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(`${(ratio * 100).toFixed(1)}% (${fmtP(price)})`, left + 4, y - 3);
        });
        ctx.restore();
      } else if (item.type === 'measure') {
        const x1 = xScale(item.t1), y1p = yScale(item.p1);
        const x2 = xScale(item.t2), y2p = yScale(item.p2);
        const rx = Math.min(x1, x2), ry = Math.min(y1p, y2p);
        const rw = Math.abs(x2 - x1), rh = Math.abs(y2p - y1p);
        const diff = item.p2 - item.p1;
        const pct = item.p1 ? (diff / item.p1) * 100 : 0;
        const mins = Math.round(Math.abs(item.t2 - item.t1) / 60000);
        const spanTxt = mins >= 1440 ? `${(mins / 1440).toFixed(1)}d` : mins >= 60 ? `${(mins / 60).toFixed(1)}h` : `${mins}m`;
        const up = diff >= 0;
        ctx.save();
        ctx.fillStyle = up ? 'rgba(32, 201, 151, 0.14)' : 'rgba(255, 107, 107, 0.14)';
        ctx.strokeStyle = up ? '#20C997' : '#FF6B6B';
        ctx.lineWidth = 1.2;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        const label = `${up ? '+' : ''}${fmtP(diff)} (${up ? '+' : ''}${pct.toFixed(2)}%) · ${spanTxt}`;
        ctx.font = '700 10px Inter,sans-serif';
        const tw = ctx.measureText(label).width + 12;
        const bx = Math.min(PAD.l + PW - tw - 4, Math.max(PAD.l + 4, rx + rw / 2 - tw / 2));
        const by = Math.max(PAD.t + 4, ry - 20);
        ctx.fillStyle = '#16181D';
        ctx.fillRect(bx, by, tw, 17);
        ctx.strokeRect(bx, by, tw, 17);
        ctx.fillStyle = up ? '#20C997' : '#FF6B6B';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + tw / 2, by + 8.5);
        ctx.restore();
      }
    });
    ctx.restore();

    items.filter((i) => i && i.type === 'hline').forEach((item) => {
      drawHLine(item.p, '#FFA94D');
    });

    if (hover && hover.x >= PAD.l && hover.x <= PAD.l + PW && hover.y >= PAD.t && hover.y <= PAD.t + PH) {
      this.drawCrosshair(ctx, renderResult, hover, activeTool);
    }
  }

  drawCrosshair(ctx, renderResult, hover, activeTool = 'pan') {
    if (!ctx || !renderResult || !hover) return;
    const { PAD, PW, PH, H, y0, y1, tmap, vWindowStart, vSpan } = renderResult;
    if (hover.x < PAD.l || hover.x > PAD.l + PW || hover.y < PAD.t || hover.y > PAD.t + PH) return;
    const fmtP = (v) => this._formatAxisPrice(v, y0, y1);
    const hoverPrice = y0 + ((PAD.t + PH - hover.y) / PH) * (y1 - y0);
    const hasTimeScale = Number.isFinite(vWindowStart) && Number.isFinite(vSpan) && vSpan > 0 && tmap && typeof tmap.toReal === 'function';
    const vAtX = hasTimeScale ? vWindowStart + ((hover.x - PAD.l) / PW) * vSpan : NaN;
    const hoverTime = hasTimeScale ? tmap.toReal(vAtX) : NaN;
    ctx.save();
    ctx.strokeStyle = activeTool === 'crosshair' ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hover.x, PAD.t);
    ctx.lineTo(hover.x, PAD.t + PH);
    ctx.moveTo(PAD.l, hover.y);
    ctx.lineTo(PAD.l + PW, hover.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Y-axis price pill
    ctx.fillStyle = '#2B2E3A';
    ctx.fillRect(PAD.l + PW + 1, hover.y - 8, PAD.r - 3, 16);
    ctx.fillStyle = '#E9ECEF';
    ctx.font = '10px Inter,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtP(hoverPrice), PAD.l + PW + PAD.r / 2, hover.y, PAD.r - 5);

    // X-axis time pill
    if (Number.isFinite(hoverTime) && hoverTime > 0) {
      const dt = new Date(hoverTime);
      if (!Number.isNaN(dt.getTime())) {
        const spanMs = Number.isFinite(renderResult.span) ? renderResult.span : 0;
        const timePart = dt.toLocaleTimeString('en-IN', {
          hour: '2-digit', minute: '2-digit', hour12: false,
        });
        const timeLabel = spanMs >= 24 * 60 * 60 * 1000
          ? `${dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })} ${timePart}`
          : timePart;
        const bw = spanMs >= 24 * 60 * 60 * 1000 ? 78 : 44;
        const tx = Math.max(PAD.l, Math.min(PAD.l + PW - bw, hover.x - bw / 2));
        ctx.fillStyle = '#2B2E3A';
        ctx.fillRect(tx, H - 17, bw, 15);
        ctx.fillStyle = '#E9ECEF';
        ctx.fillText(timeLabel, tx + bw / 2, H - 9.5, bw - 4);
      }
    }
    ctx.restore();
  }
}
