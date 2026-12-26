// ============================================================
// chain-mini-chart.js
// The live dashboard preview chart and its shared metadata helpers.
// Load after chain-view.js and chain-template.js, before
// chain-dashboard-renderer.js and PriceChart/price-chart-engine.js.
// ============================================================

// Owns the small live price trace shown inside the Decision Engine card,
// plus chart metadata helpers shared with the full Price Chart modal.

const MINI_CHART_WINDOWS_MS = {
  '1D': 24 * 60 * 60 * 1000,
  '5D': 5 * 24 * 60 * 60 * 1000,
  '1M': 30 * 24 * 60 * 60 * 1000,
  '3M': 90 * 24 * 60 * 60 * 1000,
  '6M': 182 * 24 * 60 * 60 * 1000,
  '1Y': 365 * 24 * 60 * 60 * 1000,
  '5Y': 5 * 365 * 24 * 60 * 60 * 1000,
  'ALL': Infinity,
};
const MINI_CHART_RANGE_MS = {
  '1m': 60 * 60 * 1000,
  '3m': 80 * 3 * 60 * 1000,
  '5m': 75 * 5 * 60 * 1000,
  '15m': 25 * 15 * 60 * 1000,
  '30m': 26 * 30 * 60 * 1000,
  '1h': 32 * 60 * 60 * 1000,
  '2h': 48 * 2 * 60 * 60 * 1000,
  '4h': 90 * 4 * 60 * 60 * 1000,
  '1d': 90 * 24 * 60 * 60 * 1000,
  'all': Infinity,
};
const MINI_CHART_BUCKET_MS = {
  '1m': 60 * 1000,
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};
const MINI_INDIA_OFFSET_MS = 330 * 60 * 1000;

function miniChartSessionBounds(epochMs) {
  const target = Number(epochMs);
  const shifted = new Date(target + MINI_INDIA_OFFSET_MS);
  let midnightUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  let start = midnightUtc + (9 * 60 + 15) * 60 * 1000 - MINI_INDIA_OFFSET_MS;
  let end = midnightUtc + (15 * 60 + 30) * 60 * 1000 - MINI_INDIA_OFFSET_MS;
  if (Number.isFinite(target) && target < start) {
    midnightUtc -= 86400000;
    const prevDay = new Date(midnightUtc).getUTCDay();
    if (prevDay === 0) midnightUtc -= 2 * 86400000;
    else if (prevDay === 6) midnightUtc -= 86400000;
    start = midnightUtc + (9 * 60 + 15) * 60 * 1000 - MINI_INDIA_OFFSET_MS;
    end = midnightUtc + (15 * 60 + 30) * 60 * 1000 - MINI_INDIA_OFFSET_MS;
  }
  return { start, end };
}

function resolveUnzoomedChartPoints(pts, chartPrefs, historyInstrument) {
  if (!Array.isArray(pts) || !pts.length) return [];
  const dataMaxT = pts[pts.length - 1].t;
  const dataMinT = pts[0].t;
  const winKey = chartPrefs && chartPrefs.windowKey;
  let windowStart = dataMinT;
  let windowEnd = dataMaxT;
  if (winKey === 'ALL') {
    windowStart = dataMinT;
  } else if (winKey === '1D') {
    if (!['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(historyInstrument)) {
      const session = miniChartSessionBounds(dataMaxT);
      windowStart = session.start;
      windowEnd = Math.min(dataMaxT, session.end);
      const inSession = pts.filter(p => p.t >= windowStart && p.t <= windowEnd);
      if (inSession.length) return inSession;
      const istDay = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
      const lastDay = istDay(dataMaxT);
      return pts.filter(p => istDay(p.t) === lastDay);
    }
    windowStart = dataMaxT - 24 * 60 * 60 * 1000;
  } else if (winKey && MINI_CHART_WINDOWS_MS[winKey] && Number.isFinite(MINI_CHART_WINDOWS_MS[winKey])) {
    windowStart = dataMaxT - MINI_CHART_WINDOWS_MS[winKey];
  } else {
    const rangeMs = MINI_CHART_RANGE_MS[(chartPrefs && chartPrefs.range) || '1m'];
    windowStart = (rangeMs == null || rangeMs === Infinity) ? dataMinT : Math.max(dataMinT, dataMaxT - rangeMs);
  }
  return pts.filter(p => p.t >= windowStart && p.t <= windowEnd);
}

function resolveExpectedMove(d) {
  if (!d || typeof d !== 'object') return null;
  const provided = d.expectedMove;
  if (provided && typeof provided === 'object') {
    const upper = Number(provided.upper);
    const lower = Number(provided.lower);
    const move = Number(provided.move);
    if (Number.isFinite(upper) && upper > 0 && Number.isFinite(lower) && lower >= 0 && Number.isFinite(move) && move > 0) {
      return {
        basis: String(provided.basis || 'straddle'),
        move,
        movePct: Number.isFinite(Number(provided.movePct)) ? Number(provided.movePct) : null,
        lower,
        upper,
        straddle: Number.isFinite(Number(provided.straddle)) ? Number(provided.straddle) : null,
        iv1sd: Number.isFinite(Number(provided.iv1sd)) ? Number(provided.iv1sd) : null,
        iv1sdPct: Number.isFinite(Number(provided.iv1sdPct)) ? Number(provided.iv1sdPct) : null,
      };
    }
  }
  const spot = Number(d.spot);
  if (!Number.isFinite(spot) || spot <= 0) return null;
  const atm = Number(d.atm) > 0 ? Number(d.atm) : spot;
  const ce = Number(d.callPremium);
  const pe = Number(d.putPremium);
  const rawStraddle = (Number.isFinite(ce) && ce > 0 && Number.isFinite(pe) && pe > 0)
    ? (ce + pe)
    : (Number(d.straddle) > 0 ? Number(d.straddle) : NaN);
  const ivRaw = Number(d.atmIV);
  const ivDec = Number.isFinite(ivRaw) && ivRaw > 0 ? (ivRaw > 2 ? ivRaw / 100 : ivRaw) : NaN;
  const dte = Math.max(Number.isFinite(Number(d.dte)) ? Number(d.dte) : 0, 0.25);
  const iv1sd = Number.isFinite(ivDec) ? spot * ivDec * Math.sqrt(dte / 365) : null;
  if (Number.isFinite(rawStraddle) && rawStraddle > 0) {
    return {
      basis: 'straddle',
      move: rawStraddle,
      movePct: (rawStraddle / spot) * 100,
      lower: Math.max(0, atm - rawStraddle),
      upper: atm + rawStraddle,
      straddle: rawStraddle,
      iv1sd,
      iv1sdPct: iv1sd != null ? (iv1sd / spot) * 100 : null,
    };
  }
  if (iv1sd != null && iv1sd > 0) {
    return {
      basis: 'iv_1sd',
      move: iv1sd,
      movePct: (iv1sd / spot) * 100,
      lower: Math.max(0, spot - iv1sd),
      upper: spot + iv1sd,
      straddle: null,
      iv1sd,
      iv1sdPct: (iv1sd / spot) * 100,
    };
  }
  return null;
}
if (typeof window !== 'undefined') window.resolveExpectedMove = resolveExpectedMove;

function buildChartMarketMeta(d, historyPts, spotNum) {
  const safeD = d && typeof d === 'object' ? d : {};
  const isCurrency = (typeof window !== 'undefined' && window.dashboardInstrumentMode === 'currency')
    || safeD.instrument === 'CDS_FUT';
  const istDayKey = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const histAll = Array.isArray(historyPts) ? historyPts : [];
  const lastDayKey = histAll.length ? istDayKey(histAll[histAll.length - 1].t) : null;
  const nearSpot = p => {
    if (!(spotNum > 0)) return true;
    return [p.o, p.h, p.l, p.c, p.p].every(v => {
      const n = Number(v);
      return !Number.isFinite(n) || (n >= spotNum / 10 && n <= spotNum * 10);
    });
  };
  const dayPts = lastDayKey ? histAll.filter(p => istDayKey(p.t) === lastDayKey && nearSpot(p)) : [];
  let dayRange = null;
  if (dayPts.length >= 2) {
    const dVal = (p, k) => Number.isFinite(p[k]) ? p[k] : p.p;
    const dHigh = Math.max(...dayPts.map(p => dVal(p, 'h')));
    const dLow = Math.min(...dayPts.map(p => dVal(p, 'l')));
    const dOpen = dVal(dayPts[0], 'o');
    if (Number.isFinite(dHigh) && Number.isFinite(dLow) && dHigh > dLow) {
      dayRange = { open: Number.isFinite(dOpen) ? dOpen : null, high: dHigh, low: dLow };
    }
  }
  const payloadO = Number(safeD.dayOpen), payloadH = Number(safeD.dayHigh), payloadL = Number(safeD.dayLow);
  const payloadSane = v => !(spotNum > 0) || (Number.isFinite(v) && v >= spotNum / 10 && v <= spotNum * 10);
  if (Number.isFinite(payloadH) && Number.isFinite(payloadL) && payloadH > payloadL
      && payloadSane(payloadH) && payloadSane(payloadL)) {
    dayRange = {
      open: payloadSane(payloadO) && payloadO > 0 ? payloadO : null,
      high: payloadH,
      low: payloadL,
    };
  }
  const mcChain = Array.isArray(safeD.chain) ? safeD.chain : [];
  const chainVol = mcChain.reduce((s, r) => s + (Number(r.ceVol) || 0) + (Number(r.peVol) || 0), 0);
  const chainOi = mcChain.reduce((s, r) => s + (Number(r.ceOI) || 0) + (Number(r.peOI) || 0), 0);
  const quoteVolNum = Number(safeD.quoteVolume), quoteOiNum = Number(safeD.quoteOI);
  const totalVol = safeD.quoteVolume != null && Number.isFinite(quoteVolNum) ? quoteVolNum : chainVol;
  const totalOi = safeD.quoteOI != null && Number.isFinite(quoteOiNum) ? quoteOiNum : chainOi;
  const volOiHtml = (totalVol > 0 || totalOi > 0)
    ? `Vol <span class="voi-vol">${fmtK(totalVol)}</span> · OI <span class="voi-oi">${fmtK(totalOi)}</span>` : '';
  const indications = [];
  if (!isCurrency) {
    if (safeD.syntheticBasis != null && Number.isFinite(Number(safeD.syntheticBasis))) {
      const sb = Number(safeD.syntheticBasis);
      indications.push({
        cls: sb >= 0 ? 'ind-pos' : 'ind-neg',
        title: 'Synthetic futures basis vs spot',
        text: `Syn ${sb >= 0 ? '+' : '−'}${fmtN(Math.abs(sb), 1)}`,
      });
    }
    const ws = safeD.ivSkewMetrics && safeD.ivSkewMetrics.wingSkew25d != null && Number.isFinite(Number(safeD.ivSkewMetrics.wingSkew25d))
      ? Number(safeD.ivSkewMetrics.wingSkew25d) : null;
    if (ws != null && Math.abs(ws) >= 1.0) {
      indications.push({
        cls: ws > 0 ? 'ind-neg' : 'ind-pos',
        title: '25-delta OTM Put IV minus Call IV',
        text: `${ws > 0 ? 'Put Skew' : 'Call Skew'} ${ws > 0 ? '+' : '−'}${fmtN(Math.abs(ws), 1)}%`,
      });
    }
    if (safeD.pcrContrarian === 'Overbought' || safeD.pcrContrarian === 'Oversold') {
      indications.push({
        cls: 'ind-warn',
        title: 'Extreme PCR sentiment contrarian watch',
        text: `PCR ${safeD.pcrContrarian}`,
      });
    }
  }
  return { volOiHtml, dayRange, indications };
}

function renderChartMetaHtml(meta, { rangePrefix = '', showDayRange = true } = {}) {
  if (!meta) return '';
  const rangeFmt = v => Number.isFinite(v)
    ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
  const esc = v => typeof escapeHtml === 'function' ? escapeHtml(v) : String(v ?? '');
  const indicationsHtml = meta.indications && meta.indications.length
    ? `<div class="verdict-mini-chart-indications">${meta.indications.map(c => `<span class="mc-ind ${c.cls}" title="${esc(c.title)}">${esc(c.text)}</span>`).join('')}</div>`
    : '';
  const rangeHtml = showDayRange && meta.dayRange
    ? `<div class="verdict-mini-chart-range">${rangePrefix ? `${esc(rangePrefix)} ` : ''}O <span class="ohlc-o">${rangeFmt(meta.dayRange.open)}</span> · H <span class="ohlc-h">${rangeFmt(meta.dayRange.high)}</span> · L <span class="ohlc-l">${rangeFmt(meta.dayRange.low)}</span></div>`
    : '';
  if (!meta.volOiHtml && !rangeHtml && !indicationsHtml) return '';
  return `${meta.volOiHtml ? `<div class="verdict-mini-chart-voi">${meta.volOiHtml}</div>` : ''}${rangeHtml}${indicationsHtml}`;
}

function mergeChartMarketMeta(cache, cacheKey, freshMeta, rawData) {
  const safeMeta = freshMeta && typeof freshMeta === 'object'
    ? freshMeta
    : { volOiHtml: '', dayRange: null, indications: [] };
  const activeKey = String(cacheKey || '');
  const nextCache = cache && typeof cache === 'object' && cache.key === activeKey
    ? cache
    : { key: activeKey, volOiHtml: '', dayRange: null, indications: [] };
  const raw = rawData && typeof rawData === 'object' ? rawData : {};
  const hasFreshIndSource = raw.syntheticBasis != null
    || Boolean(raw.ivSkewMetrics && raw.ivSkewMetrics.wingSkew25d != null)
    || raw.pcrContrarian === 'Overbought'
    || raw.pcrContrarian === 'Oversold';
  const isPartialSnapshot = !safeMeta.volOiHtml && !safeMeta.dayRange && !hasFreshIndSource;
  const freshInds = Array.isArray(safeMeta.indications) ? safeMeta.indications : [];
  const merged = {
    key: activeKey,
    volOiHtml: safeMeta.volOiHtml || nextCache.volOiHtml || '',
    dayRange: safeMeta.dayRange || nextCache.dayRange || null,
    indications: freshInds.length
      ? freshInds
      : ((isPartialSnapshot || (!hasFreshIndSource && nextCache.indications.length && raw.syntheticBasis === undefined && !raw.ivSkewMetrics && !raw.pcrContrarian))
        ? nextCache.indications
        : []),
  };
  if (cache && typeof cache === 'object') {
    cache.key = merged.key;
    cache.volOiHtml = merged.volOiHtml;
    cache.dayRange = merged.dayRange;
    cache.indications = merged.indications;
  }
  return merged;
}

if (typeof window !== 'undefined') {
  window.buildChartMarketMeta = buildChartMarketMeta;
  window.renderChartMetaHtml = renderChartMetaHtml;
  window.mergeChartMarketMeta = mergeChartMarketMeta;
}

ChainView.prototype._buildMiniChartHtml = function(d, options = {}) {
    const MINI_CHART_BUFFER_POINTS = 2500;
    const keyLevelsHtml = options && options.keyLevelsHtml ? String(options.keyLevelsHtml) : '';
    const isCommodity = window.dashboardInstrumentMode === 'commodity';
    const isCurrency = window.dashboardInstrumentMode === 'currency';
    const historyInstrument = isCommodity ? 'MCX_FUT' : isCurrency ? 'CDS_FUT' : 'EQ';
    const historyExpiry = isCommodity
      ? String(d.futureExpiry || '').toUpperCase()
      : isCurrency
        ? String(d.futuresExpiry || 'NEAR').toUpperCase()
        : '';
    const miniChartContextKey = `${d.symbol || ''}|${historyInstrument}|${historyExpiry}`;
    let chartPrefs = {
      range: '1m', windowKey: '1D', type: 'candle', ohlcField: 'c',
      smaPeriods: [20], emaPeriods: [], showVwap: true, showOiLevels: true,
      showVolume: true, showGrid: true,
      lineColor: '#2962FF', upColor: '#26A69A', downColor: '#EF5350', vwapColor: '#FF8C42',
    };
    try {
      const liveSettings = window.priceChart && window.priceChart.settings;
      if (liveSettings && typeof liveSettings === 'object') {
        chartPrefs = Object.assign(chartPrefs, liveSettings);
      } else {
        chartPrefs = Object.assign(chartPrefs, JSON.parse(localStorage.getItem('priceChartSettings.v2') || '{}'));
      }
    } catch (_) { /* retain the first-use chart defaults */ }
    const prefsSignature = `${chartPrefs.range}|${chartPrefs.windowKey || 'reset'}|${chartPrefs.type || 'candle'}`;
    this._lastMiniChartPayload = d;
    if (!this._miniChartHistory || miniChartContextKey !== this._miniChartContextKey
        || this._miniChartPrefsSignature !== prefsSignature) {
      this._miniChartHistory = [];
      this._miniChartSymbol = d.symbol;
      this._miniChartContextKey = miniChartContextKey;
      this._miniChartPrefsSignature = prefsSignature;
      // New symbol means the old hydration (if any) belongs to a
      // different history entirely — clear the guard so the fetch below
      // runs again for the newly-active symbol instead of staying
      // permanently skipped because *some* symbol was hydrated once.
      this._miniChartHydratedSymbol = null;
      this._miniChartHistoryNeedsNormalization = false;
      this._miniChartHistoryRetryAt = 0;
      this._miniChartHydrating = false;
    }
    let spotNum = Number(d.spot);
    // Bad-tick guard: the median of the last 10 history points is a robust
    // reference — a single bad print (seen live: NATURALGAS candle at
    // ~146,000 vs ~345) can't poison it the way a last-point comparison
    // can. A live price >50% off that median is a feed glitch: fall back
    // to the median so it can't write a spike candle OR blind the
    // proximity filter that validates history against livePrice.
    const histNow = Array.isArray(this._miniChartHistory) ? this._miniChartHistory : [];
    const recentPx = histNow.slice(-10).map(p => Number(p.p))
      .filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    const refMedian = recentPx.length ? recentPx[Math.floor(recentPx.length / 2)] : null;
    if (refMedian > 0 && Number.isFinite(spotNum) && spotNum > 0
        && Math.abs(spotNum - refMedian) / refMedian > 0.5) {
      spotNum = refMedian;
    }
    const priceChartEngine = window.priceChart;
    const hasCommodityReference = isCommodity && Number.isFinite(spotNum) && spotNum > 0;
    if (hasCommodityReference && this._miniChartHistoryNeedsNormalization
        && typeof priceChartEngine?._normalizeCommodityHistoryBars === 'function'
        && typeof priceChartEngine?._isCommodityPointNearLivePrice === 'function') {
      const normalized = priceChartEngine._normalizeCommodityHistoryBars(
        this._miniChartHistory, {instrument: historyInstrument}, spotNum
      );
      this._miniChartHistory = normalized.filter(point =>
        priceChartEngine._isCommodityPointNearLivePrice(
          point, spotNum, chartPrefs.type === 'candle'
        )
      );
      this._miniChartHistoryNeedsNormalization = false;
    }
    if (Number.isFinite(spotNum) && spotNum > 0) {
      const hist = this._miniChartHistory;
      const last = hist[hist.length - 1];
      // Respect the interval selected in the full Price Chart. Previously
      // every live websocket price became a brand-new mini-chart point,
      // so a selected 5m candle marched horizontally every second. Keep
      // one fixed timestamp per interval bucket and update that candle's
      // H/L/C in place; only the first tick of the next bucket advances X.
      const intervalMs = MINI_CHART_BUCKET_MS[chartPrefs.range] || 60 * 1000;
      const bucketStart = Math.floor(Date.now() / intervalMs) * intervalMs;
      if (last && last.t === bucketStart) {
        const open = Number.isFinite(last.o) ? last.o : last.p;
        const high = Number.isFinite(last.h) ? last.h : last.p;
        const low = Number.isFinite(last.l) ? last.l : last.p;
        last.o = open;
        last.h = Math.max(high, spotNum);
        last.l = Math.min(low, spotNum);
        last.c = spotNum;
        last.p = spotNum;
      } else if (!last || last.t < bucketStart) {
        hist.push({
          t: bucketStart,
          o: spotNum,
          h: spotNum,
          l: spotNum,
          c: spotNum,
          p: spotNum,
        });
        if (hist.length > MINI_CHART_BUFFER_POINTS) hist.shift();
      }
    }
    if (hasCommodityReference
        && typeof priceChartEngine?._isCommodityPointNearLivePrice === 'function') {
      this._miniChartHistory = this._miniChartHistory.filter(point =>
        priceChartEngine._isCommodityPointNearLivePrice(
          point, spotNum, chartPrefs.type === 'candle'
        )
      );
    }

    // ── BACKFILL FROM REAL HISTORY ──
    // Load the selected contract's candles even when live ticks have
    // already arrived; a couple of ticks are not a useful chart history.
    // Empty/error responses are retried after a cooldown.
    if (!this._miniChartHydrating
        && this._miniChartHydratedSymbol !== miniChartContextKey
        && Date.now() >= (this._miniChartHistoryRetryAt || 0)) {
      this._miniChartHydrating = true;
      const symForFetch = d.symbol || 'NIFTY';
      const prefsForFetch = prefsSignature;
      const contextForFetch = miniChartContextKey;
      let historyLoaded = false;
      (window.fetchMarketHistory
        ? window.fetchMarketHistory(
          symForFetch, chartPrefs.range, false, historyInstrument, historyExpiry
        )
        : fetch(`${Config.api.history}?${new URLSearchParams({
          symbol: symForFetch,
          range: chartPrefs.range,
          instrument: historyInstrument,
          expiry: historyExpiry,
        })}`).then(res => res.ok ? res.json() : []))
        .then(rows => {
          // Ignore a response for a symbol, contract, or chart preference
          // that changed while the request was in flight.
          if (this._miniChartContextKey !== contextForFetch
              || this._miniChartPrefsSignature !== prefsForFetch) return;
          if (Array.isArray(rows) && rows.length) {
            let bars = rows
              .map(r => ({
                t: Number(r.t), o: parseFloat(r.o), h: parseFloat(r.h),
                l: parseFloat(r.l), c: parseFloat(r.c), p: parseFloat(r.c),
                v: r.v != null && Number.isFinite(Number(r.v)) ? Number(r.v) : null,
              }))
              .filter(r => Number.isFinite(r.t) && Number.isFinite(r.o)
                && Number.isFinite(r.h) && Number.isFinite(r.l) && Number.isFinite(r.p))
              .sort((a, b) => a.t - b.t);
            const rawLatestData = (typeof _data !== 'undefined' && _data) ? _data : null;
            const latestData = rawLatestData
              && String(rawLatestData.symbol || '').toUpperCase() === String(d.symbol || '').toUpperCase()
              ? rawLatestData
              : d;
            const livePrice = Number(latestData.spot);
            if (isCommodity && Number.isFinite(livePrice) && livePrice > 0
                && typeof priceChartEngine?._normalizeCommodityHistoryBars === 'function'
                && typeof priceChartEngine?._isCommodityPointNearLivePrice === 'function') {
              bars = priceChartEngine._normalizeCommodityHistoryBars(
                bars, {instrument: historyInstrument}, livePrice
              ).filter(point => priceChartEngine._isCommodityPointNearLivePrice(
                point, livePrice, chartPrefs.type === 'candle'
              ));
              this._miniChartHistoryNeedsNormalization = false;
            } else if (isCommodity) {
              this._miniChartHistoryNeedsNormalization = true;
            }
            if (bars.length) {
              const pointsByTime = new Map(bars.map(point => [point.t, point]));
              this._miniChartHistory.forEach(livePoint => {
                const historicalPoint = pointsByTime.get(livePoint.t);
                if (!historicalPoint) {
                  pointsByTime.set(livePoint.t, livePoint);
                  return;
                }
                historicalPoint.h = Math.max(historicalPoint.h, livePoint.h);
                historicalPoint.l = Math.min(historicalPoint.l, livePoint.l);
                historicalPoint.c = livePoint.c;
                historicalPoint.p = livePoint.p;
              });
              this._miniChartHistory = Array.from(pointsByTime.values())
                .sort((a, b) => a.t - b.t)
                .slice(-MINI_CHART_BUFFER_POINTS);
              this._miniChartHydratedSymbol = contextForFetch;
              this._miniChartHistoryRetryAt = 0;
              historyLoaded = true;
            }
          }
          if (!historyLoaded) this._miniChartHistoryRetryAt = Date.now() + 60000;
        })
        .catch(error => {
          if (this._miniChartContextKey === contextForFetch
              && this._miniChartPrefsSignature === prefsForFetch) {
            Logger.warn('miniChart', 'history fetch failed; retrying after cooldown', error);
            this._miniChartHistoryRetryAt = Date.now() + 60000;
          }
        })
        .finally(() => {
          if (this._miniChartContextKey !== contextForFetch
              || this._miniChartPrefsSignature !== prefsForFetch) return;
          this._miniChartHydrating = false;
          // Swap the placeholder for the real trace in place, without
          // waiting on the next live tick — on a closed market there may
          // never be one this session.
          const nowCommodity = window.dashboardInstrumentMode === 'commodity';
          if (nowCommodity !== isCommodity) return;
          const rawPayload = (typeof _data !== 'undefined' && _data) ? _data : null;
          const payload = rawPayload
            && String(rawPayload.symbol || '').toUpperCase() === String(d.symbol || '').toUpperCase()
            ? rawPayload
            : d;
          if (nowCommodity && typeof this.patchCommodityMiniChart === 'function') {
            this.patchCommodityMiniChart(payload);
          } else if (typeof this.patchTopBarAndDecision === 'function') {
            this.patchTopBarAndDecision(payload);
          }
        });
    }

    let pts = this._miniChartHistory;
    // Sync any bars already hydrated in Main Chart when available for this contract
    // so the mini chart always shares the exact same unzoomed data source.
    if (window.priceChart && window.priceChart.chartData && typeof window.priceChart.chartData.getHistoryBars === 'function') {
      const sharedBars = window.priceChart.chartData.getHistoryBars(
        chartPrefs.range, d.symbol || 'NIFTY', historyInstrument, historyExpiry
      );
      if (Array.isArray(sharedBars) && sharedBars.length > (pts ? pts.length : 0)) {
        const mergedMap = new Map(sharedBars.map(b => [Number(b.t), {
          t: Number(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l),
          c: Number(b.c), p: Number(b.c),
          v: b.v != null && Number.isFinite(Number(b.v)) ? Number(b.v) : null,
          vw: b.vw != null && Number.isFinite(Number(b.vw)) ? Number(b.vw) : null,
        }]));
        (pts || []).forEach(lp => {
          const hp = mergedMap.get(lp.t);
          if (!hp) mergedMap.set(lp.t, lp);
          else {
            hp.h = Math.max(hp.h, lp.h);
            hp.l = Math.min(hp.l, lp.l);
            hp.c = lp.c;
            hp.p = lp.p;
          }
        });
        pts = Array.from(mergedMap.values()).sort((a, b) => a.t - b.t);
      }
    }
    const fieldKey = ({ o: 'o', h: 'h', l: 'l', c: 'c' })[chartPrefs.ohlcField] || 'c';
    const rawPtsForMeta = pts;
    // Mini chart uses the same unzoomed series/window as Main Chart and renders
    // responsively via ChartRenderer + IndicatorEngine on #verdict-mini-chart-canvas.
    pts = resolveUnzoomedChartPoints(pts, chartPrefs, historyInstrument);
    const series = pts.map((p) => {
      const closeVal = Number.isFinite(p.c) ? p.c : p.p;
      const openVal = Number.isFinite(p.o) ? p.o : closeVal;
      const highVal = Number.isFinite(p.h) ? p.h : Math.max(openVal, closeVal);
      const lowVal = Number.isFinite(p.l) ? p.l : Math.min(openVal, closeVal);
      const lineVal = Number.isFinite(p[fieldKey]) ? p[fieldKey] : p.p;
      return {
        t: Number(p.t),
        o: openVal,
        h: highVal,
        l: lowVal,
        c: closeVal,
        p: Number.isFinite(lineVal) ? lineVal : closeVal,
        v: p.v != null && Number.isFinite(Number(p.v)) ? Number(p.v) : null,
        vw: p.vw != null && Number.isFinite(Number(p.vw)) ? Number(p.vw) : null,
      };
    }).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.p));
    const values = series.map((p) => p.p);
    const summaryFlip = Number(d?.gexSummary?.gammaFlipStrike);
    const gammaFlipRes = (!isCurrency && !(Number.isFinite(summaryFlip) && summaryFlip > 0)
      && typeof computeGammaFlip === 'function' && Array.isArray(d.greeks) && d.greeks.length)
      ? computeGammaFlip(d.greeks, d.atm)
      : null;
    const gammaFlipStrike = !isCurrency
      ? (Number.isFinite(summaryFlip) && summaryFlip > 0
        ? summaryFlip
        : (gammaFlipRes && gammaFlipRes.strike != null ? Number(gammaFlipRes.strike) : null))
      : null;
    const computedMeta = buildChartMarketMeta(d, rawPtsForMeta, spotNum);
    if (!this._miniChartMetaCache) this._miniChartMetaCache = { key: '', volOiHtml: '', dayRange: null, indications: [] };
    const chartMeta = mergeChartMarketMeta(this._miniChartMetaCache, miniChartContextKey, computedMeta, d);
    const rangeConfig = (typeof PRICE_CHART_RANGES !== 'undefined' && PRICE_CHART_RANGES[chartPrefs.range]) || {
      bucketMs: (MINI_CHART_BUCKET_MS[chartPrefs.range] || 60000),
      candles: 60,
    };
    const windowStart = series.length ? series[0].t : Date.now() - rangeConfig.bucketMs;
    const windowEnd = series.length ? Math.max(windowStart + rangeConfig.bucketMs, series[series.length - 1].t) : Date.now();
    const expectedMove = !isCurrency && typeof resolveExpectedMove === 'function'
      ? resolveExpectedMove(d)
      : null;
    const oiLevels = !isCurrency ? {
      symbol: d.symbol || 'NIFTY',
      ceWall: d.ceWall != null ? Number(d.ceWall) : null,
      peWall: d.peWall != null ? Number(d.peWall) : null,
      maxPain: d.maxPain != null ? Number(d.maxPain) : null,
      gammaFlip: gammaFlipStrike,
      emUpper: expectedMove ? expectedMove.upper : null,
      emLower: expectedMove ? expectedMove.lower : null,
    } : null;
    const gexProfile = (!isCurrency && Array.isArray(d.greeks) && d.greeks.length) ? d.greeks : null;
    this._miniChartRenderState = {
      contextKey: miniChartContextKey,
      symbol: d.symbol || 'NIFTY',
      instrument: historyInstrument,
      settings: Object.assign({}, chartPrefs),
      series,
      values,
      rangeConfig,
      zoomState: { windowStart, windowEnd, yZoomFactor: 1 },
      dataBounds: {
        minT: windowStart,
        maxT: windowEnd,
        livePrice: Number.isFinite(spotNum) && spotNum > 0 ? spotNum : (values.length ? values[values.length - 1] : null),
      },
      oiLevels,
      gexProfile,
    };

    const chartTrigger = isCommodity
      ? 'role="button" tabindex="0" aria-label="Open Commodity Price Chart" title="Open Commodity Price Chart" onclick="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover,.eqs-chart-tf-group\'))return;openPriceChartModal()" onkeydown="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover,.eqs-chart-tf-group\'))return;if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"'
      : 'role="button" tabindex="0" aria-label="Open Price Chart" title="Open Price Chart" onclick="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover,.eqs-chart-tf-group\'))return;openPriceChartModal()" onkeydown="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover,.eqs-chart-tf-group\'))return;if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"';
    const tfButtonsHtml = ['5m', '15m', '1h', '1d'].map((tf) => {
      const label = tf === '1d' ? '1D' : tf.toUpperCase();
      const active = chartPrefs.range === tf;
      return `<button type="button" class="eqs-chart-tf-btn${active ? ' active' : ''}" data-mini-range="${tf}" aria-pressed="${active}" onclick="event.stopPropagation();app.chain?.setMiniChartRange('${tf}')">${label}</button>`;
    }).join('');
    const activeFrame = typeof this.getMiniChartPriceFrame === 'function' ? this.getMiniChartPriceFrame() : 'auto';
    const frameButtonsHtml = [['auto', 'Auto'], ['1', '±1%'], ['2', '±2%'], ['5', '±5%']].map(([val, label]) => {
      const active = activeFrame === val;
      return `<button type="button" class="eqs-chart-tf-btn${active ? ' active' : ''}" data-mini-frame="${val}" aria-pressed="${active}" onclick="event.stopPropagation();app.chain?.setMiniChartPriceFrame('${val}')">${label}</button>`;
    }).join('');
    const tfGroupHtml = `<div class="eqs-chart-tf-group verdict-mini-chart-tf-group" role="group" aria-label="Chart interval">${tfButtonsHtml}</div>`;
    const frameBarHtml = `<div class="verdict-mini-chart-frame-bar" role="group" aria-label="Price frame"><span class="verdict-mini-chart-frame-label">Scale</span><div class="eqs-chart-tf-group verdict-mini-chart-frame-group">${frameButtonsHtml}</div></div>`;
    const chartRangesInner = (!isCommodity && !isCurrency && window.fnoHomeView?.renderChartRangesHtml)
      ? window.fnoHomeView.renderChartRangesHtml(d, chartMeta.dayRange)
      : '';
    const hasEmbeddedRanges = !isCommodity && !isCurrency && Boolean(chartRangesInner);
    const metaCore = renderChartMetaHtml(chartMeta, { showDayRange: !hasEmbeddedRanges });
    const chartRangesHtml = (!isCommodity && !isCurrency && window.fnoHomeView?.renderChartRangesHtml)
      ? `<div class="verdict-mini-chart-ranges"${chartRangesInner ? '' : ' data-empty="true"'}>${chartRangesInner}</div>`
      : '';
    const metaLeftContent = `${tfGroupHtml}${metaCore}`;
    const metaInner = hasEmbeddedRanges
      ? `<div class="verdict-mini-chart-meta-left">${metaLeftContent}</div>${chartRangesHtml}`
      : `${tfGroupHtml}${metaCore}${chartRangesHtml}`;
    const chartMetaHtml = `<div class="verdict-mini-chart-meta">${metaInner}</div>`;
    return `
      <div id="verdict-mini-chart" class="verdict-mini-chart" data-has-series="${series.length >= 2 ? 'true' : 'false'}" ${chartTrigger}>
        ${chartMetaHtml}
        <div class="verdict-mini-chart-stage" data-mini-chart-stage>
          <canvas id="verdict-mini-chart-canvas" class="verdict-mini-chart-canvas" aria-label="Price chart preview with CE Wall, PE Wall, and Max Pain"></canvas>
        </div>
        ${frameBarHtml}
        ${keyLevelsHtml}
      </div>`;
};

ChainView.prototype.renderMiniChartCanvas = function() {
    if (typeof document === 'undefined') return;
    const canvas = document.getElementById('verdict-mini-chart-canvas');
    if (!canvas) return;
    const stage = canvas.parentElement;
    if (stage && typeof ResizeObserver === 'function' && this._observedMiniChartStage !== stage) {
      if (this._miniChartResizeObserver) this._miniChartResizeObserver.disconnect();
      this._observedMiniChartStage = stage;
      let rafId = 0;
      this._miniChartResizeObserver = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => this.renderMiniChartCanvas());
      });
      this._miniChartResizeObserver.observe(stage);
    }
    const state = this._miniChartRenderState;
    if (!state || typeof ChartRenderer !== 'function') return;
    if (!this._miniChartRenderer) this._miniChartRenderer = new ChartRenderer();
    if (!this._miniChartIndicatorEngine && typeof IndicatorEngine === 'function') {
      this._miniChartIndicatorEngine = new IndicatorEngine();
    }
    const renderer = this._miniChartRenderer;
    const ind = this._miniChartIndicatorEngine;
    const lv = state.oiLevels;
    const explicitLevels = lv ? [lv.ceWall, lv.peWall, lv.maxPain] : null;
    const hasLevels = Array.isArray(explicitLevels) && explicitLevels.some(v => Number.isFinite(Number(v)) && Number(v) > 0);
    const baseSeries = Array.isArray(state.series) ? state.series : [];
    const liveFallback = Number(state.dataBounds && state.dataBounds.livePrice);
    const renderSeries = baseSeries.length >= 2
      ? baseSeries
      : (baseSeries.length === 1 && hasLevels
        ? [{ ...baseSeries[0], t: baseSeries[0].t - (state.rangeConfig?.bucketMs || 60000) }, baseSeries[0]]
        : (!baseSeries.length && Number.isFinite(liveFallback) && liveFallback > 0 && hasLevels
          ? [
              { t: Date.now() - 60000, o: liveFallback, h: liveFallback, l: liveFallback, c: liveFallback, p: liveFallback },
              { t: Date.now(), o: liveFallback, h: liveFallback, l: liveFallback, c: liveFallback, p: liveFallback },
            ]
          : baseSeries));
    const renderValues = renderSeries.map(p => p.p);
    const renderZoom = renderSeries.length >= 2 && baseSeries.length < 2
      ? { windowStart: renderSeries[0].t, windowEnd: renderSeries[renderSeries.length - 1].t, yZoomFactor: 1 }
      : (state.zoomState || { windowStart: 0, windowEnd: 60000, yZoomFactor: 1 });
    const renderBounds = renderSeries.length >= 2 && baseSeries.length < 2
      ? { minT: renderSeries[0].t, maxT: renderSeries[renderSeries.length - 1].t, livePrice: liveFallback }
      : (state.dataBounds || { minT: 0, maxT: 60000, livePrice: null });
    const gridEl = canvas.closest?.('.market-header-grid');
    const isExpandedChart = Boolean(
      gridEl
      && gridEl.dataset?.fnoHomeTabs === 'true'
      && gridEl.dataset?.fnoTab === 'overview'
      && gridEl.dataset?.fnoSubctx === 'chart',
    );
    const activeFrame = typeof this.getMiniChartPriceFrame === 'function' ? this.getMiniChartPriceFrame() : 'auto';
    const priceFramePct = activeFrame === 'auto' ? null : Number(activeFrame);
    const frameAnchor = (() => {
      const lastD = this._lastMiniChartPayload || {};
      const explicitPrev = Number(lastD.prevClose ?? lastD.previousClose);
      if (Number.isFinite(explicitPrev) && explicitPrev > 0) return explicitPrev;
      const spotNow = Number(lastD.spot);
      const chgNow = Number(lastD.spotChange);
      if (Number.isFinite(spotNow) && spotNow > 0 && Number.isFinite(chgNow) && Math.abs(chgNow) < spotNow) {
        return spotNow - chgNow;
      }
      if (Number.isFinite(liveFallback) && liveFallback > 0) return liveFallback;
      return renderSeries.length ? renderSeries[0].o : null;
    })();
    const effectiveIncludeLevels = priceFramePct ? null : explicitLevels;
    const renderOpts = isExpandedChart
      ? {
          compact: true,
          horizontalPadding: 0,
          minHeight: 296,
          maxHeight: 416,
          fallbackWidth: 640,
          fallbackHeight: 356,
          pad: { l: 8, r: 54, t: 10, b: 22 },
          showTimeLabels: true,
          gridCount: 4,
          includeLevels: effectiveIncludeLevels,
          priceFramePct,
          priceFrameAnchor: frameAnchor,
          gexProfile: (state.settings && state.settings.showOiLevels !== false) ? (state.gexProfile || null) : null,
        }
      : {
          compact: true,
          horizontalPadding: 0,
          minHeight: 224,
          maxHeight: 232,
          fallbackWidth: 300,
          fallbackHeight: 232,
          pad: { l: 6, r: 46, t: 8, b: 8 },
          showTimeLabels: false,
          gridCount: 3,
          includeLevels: effectiveIncludeLevels,
          priceFramePct,
          priceFrameAnchor: frameAnchor,
          gexProfile: (state.settings && state.settings.showOiLevels !== false) ? (state.gexProfile || null) : null,
        };
    const renderResult = renderer.render(
      canvas,
      renderSeries,
      renderValues,
      state.settings || {},
      state.rangeConfig || { bucketMs: 60000 },
      renderZoom,
      renderBounds,
      renderOpts,
    );
    if (!renderResult || !renderResult.ctx) return;
    if (!renderSeries || renderSeries.length < 2 || !renderResult.xScale || !renderResult.yScale) {
      const { ctx, PAD, PW, PH } = renderResult;
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(PAD.l, PAD.t + PH / 2);
      ctx.lineTo(PAD.l + PW, PAD.t + PH / 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const rCtx = renderResult.ctx;
    const s = state.settings || {};
    rCtx.save();
    rCtx.beginPath();
    rCtx.rect(renderResult.PAD.l, renderResult.PAD.t, renderResult.PW, renderResult.priceH || renderResult.PH);
    rCtx.clip();
    if (ind && Array.isArray(s.smaPeriods) && s.smaPeriods.length) {
      renderer.drawOverlay(rCtx, renderSeries, renderValues, s.smaPeriods, renderResult.C.sma, renderResult.xScale, renderResult.yScale, ind.sma.bind(ind));
    }
    if (ind && Array.isArray(s.emaPeriods) && s.emaPeriods.length) {
      renderer.drawOverlay(rCtx, renderSeries, renderValues, s.emaPeriods, renderResult.C.ema, renderResult.xScale, renderResult.yScale, ind.ema.bind(ind));
    }
    if (s.showVwap) {
      renderer.drawVwap(rCtx, renderSeries, renderResult.xScale, renderResult.yScale, renderResult.C.vwap);
    }
    if (priceFramePct && Number.isFinite(frameAnchor) && frameAnchor >= renderResult.y0 && frameAnchor <= renderResult.y1) {
      const ay = renderResult.yScale(frameAnchor);
      rCtx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      rCtx.lineWidth = 1;
      rCtx.setLineDash([2, 3]);
      rCtx.beginPath();
      rCtx.moveTo(renderResult.PAD.l, ay);
      rCtx.lineTo(renderResult.PAD.l + renderResult.PW, ay);
      rCtx.stroke();
      rCtx.setLineDash([]);
    }
    rCtx.restore();

    if (s.showOiLevels !== false && state.oiLevels && typeof renderer.drawOiLevels === 'function') {
      renderer.drawOiLevels(renderResult, state.oiLevels, {
        compact: true,
        livePrice: renderBounds && renderBounds.livePrice,
      });
    }
    const lastBar = renderSeries[renderSeries.length - 1];
    const barOpen = lastBar && (lastBar.o != null ? lastBar.o : lastBar.p);
    const barClose = lastBar && (lastBar.c != null ? lastBar.c : lastBar.p);
    const livePrice = renderBounds && renderBounds.livePrice;
    const liveUp = (barOpen != null && livePrice != null)
      ? livePrice >= barOpen
      : (barOpen != null && barClose != null ? barClose >= barOpen : true);
    const markerColor = s.type === 'line'
      ? (s.lineColor || '#2962FF')
      : (liveUp ? (s.upColor || '#26A69A') : (s.downColor || '#EF5350'));
    renderer.drawLastPriceMarker(renderResult, livePrice, '', markerColor);
};

ChainView.prototype._patchMiniChartDom = function(dockEl, nextHtml) {
    if (!dockEl || typeof document === 'undefined') return false;
    const currentChart = dockEl.querySelector('#verdict-mini-chart');
    const currentMeta = currentChart && currentChart.querySelector('.verdict-mini-chart-meta');
    const currentCanvas = currentChart && currentChart.querySelector('#verdict-mini-chart-canvas');
    if (!currentChart || !currentMeta || !currentCanvas) {
      dockEl.innerHTML = nextHtml || '';
      return true;
    }
    const template = document.createElement('template');
    template.innerHTML = String(nextHtml || '').trim();
    const nextChart = template.content.querySelector('#verdict-mini-chart');
    const nextMeta = nextChart && nextChart.querySelector('.verdict-mini-chart-meta');
    if (!nextChart || !nextMeta) {
      dockEl.innerHTML = nextHtml || '';
      return true;
    }
    currentChart.dataset.hasSeries = nextChart.dataset.hasSeries || 'false';
    for (const attr of ['aria-label', 'title', 'onclick', 'onkeydown']) {
      const nextVal = nextChart.getAttribute(attr);
      if (nextVal != null && currentChart.getAttribute(attr) !== nextVal) {
        currentChart.setAttribute(attr, nextVal);
      }
    }
    if (nextMeta.hasAttribute('data-empty')) currentMeta.setAttribute('data-empty', 'true');
    else currentMeta.removeAttribute('data-empty');
    if (currentMeta.innerHTML !== nextMeta.innerHTML) {
      currentMeta.innerHTML = nextMeta.innerHTML;
    }
    const currentFrameBar = currentChart.querySelector('.verdict-mini-chart-frame-bar');
    const nextFrameBar = nextChart.querySelector('.verdict-mini-chart-frame-bar');
    if (nextFrameBar) {
      if (currentFrameBar) {
        if (currentFrameBar.innerHTML !== nextFrameBar.innerHTML) {
          currentFrameBar.innerHTML = nextFrameBar.innerHTML;
        }
      } else {
        const stageEl = currentChart.querySelector('.verdict-mini-chart-stage');
        if (stageEl) stageEl.after(nextFrameBar);
      }
    }
    const currentPopovers = currentChart.querySelector('.verdict-mini-chart-popovers');
    const nextPopovers = nextChart.querySelector('.verdict-mini-chart-popovers');
    if (nextPopovers) {
      if (currentPopovers) {
        const openWrap = currentPopovers.querySelector('.max-pain-hover.popover-open');
        if (!openWrap && currentPopovers.innerHTML !== nextPopovers.innerHTML) {
          currentPopovers.innerHTML = nextPopovers.innerHTML;
        }
      } else {
        currentChart.append(nextPopovers);
      }
    }
    return true;
};

ChainView.prototype.getMiniChartPriceFrame = function() {
    if (this._miniChartPriceFrame) return this._miniChartPriceFrame;
    const allowed = ['auto', '1', '2', '5'];
    let stored = 'auto';
    try {
      const val = String(localStorage.getItem('dashboard.miniChartPriceFrame') || 'auto').trim().toLowerCase();
      if (allowed.includes(val)) stored = val;
    } catch (_) {}
    this._miniChartPriceFrame = stored;
    return stored;
};

ChainView.prototype.setMiniChartPriceFrame = function(frame) {
    const allowed = ['auto', '1', '2', '5'];
    const next = allowed.includes(String(frame)) ? String(frame) : 'auto';
    this._miniChartPriceFrame = next;
    try { localStorage.setItem('dashboard.miniChartPriceFrame', next); } catch (_) {}
    if (typeof document !== 'undefined') {
      document.querySelectorAll('#verdict-mini-chart .eqs-chart-tf-btn[data-mini-frame]').forEach((btn) => {
        const active = btn.dataset.miniFrame === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    this.renderMiniChartCanvas();
};

ChainView.prototype.setMiniChartRange = function(range) {
    const next = ['5m', '15m', '1h', '1d'].includes(range) ? range : '5m';
    const settingsKey = 'priceChartSettings.v2';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(settingsKey) || '{}') || {}; } catch (_) { saved = {}; }
    if (window.priceChart && window.priceChart.settings && typeof window.priceChart.settings === 'object') {
      const pc = window.priceChart;
      pc.settings.range = next;
      pc.settings.windowKey = null;
      pc._windowHistoryRange = next;
      pc._followLiveEdge = true;
      pc._lastRolloverBucket = null;
      pc._zoomStart = null;
      pc._zoomEnd = null;
      if (typeof pc._saveSettings === 'function') pc._saveSettings();
      else try { localStorage.setItem(settingsKey, JSON.stringify(pc.settings)); } catch (_) {}
      const rangeSelect = typeof document !== 'undefined' ? document.getElementById('pc-range-select') : null;
      if (rangeSelect) rangeSelect.value = next;
      const winBar = typeof document !== 'undefined' ? document.getElementById('pc-win-bar') : null;
      if (winBar) winBar.querySelectorAll('.pc-win-btn').forEach(btn => btn.classList.remove('pc-active'));
      const modal = typeof document !== 'undefined' ? document.getElementById('price-chart-modal') : null;
      const modalOpen = Boolean(modal && !modal.hidden && modal.offsetParent !== null);
      if (modalOpen && typeof pc.hydrateRange === 'function') pc.hydrateRange(next);
      if (modalOpen && typeof pc.render === 'function') pc.render(true);
    } else {
      saved.range = next;
      saved.windowKey = null;
      try { localStorage.setItem(settingsKey, JSON.stringify(saved)); } catch (_) {}
    }
    this._miniChartHistory = [];
    this._miniChartPrefsSignature = '';
    this._miniChartHydratedSymbol = null;
    this._miniChartHistoryRetryAt = 0;
    this._miniChartHydrating = false;

    const current = typeof document !== 'undefined' ? document.getElementById('verdict-mini-chart') : null;
    if (!current || !current.parentElement) return;
    const isCommodity = window.dashboardInstrumentMode === 'commodity';
    const rawPayload = (typeof _data !== 'undefined' && _data) ? _data : null;
    const payload = (isCommodity && window.commodityPrices?.latestPayload)
      ? window.commodityPrices.latestPayload
      : (rawPayload || this._lastMiniChartPayload);
    if (!payload) return;
    const popoversEl = current.querySelector('.verdict-mini-chart-popovers');
    const keyLevelsHtml = popoversEl ? popoversEl.outerHTML : '';
    this._patchMiniChartDom(current.parentElement, this._buildMiniChartHtml(payload, { keyLevelsHtml }).trim());
    this.renderMiniChartCanvas();
};

ChainView.prototype.patchCommodityMiniChart = function(d) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const current = document.getElementById('verdict-mini-chart');
    if (!current || !current.parentElement) return;
    const popoversEl = current.querySelector('.verdict-mini-chart-popovers');
    const keyLevelsHtml = popoversEl ? popoversEl.outerHTML : '';
    this._patchMiniChartDom(current.parentElement, this._buildMiniChartHtml(d, { keyLevelsHtml }).trim());
    this.renderMiniChartCanvas();
};
