// ============================================================
// price-chart-engine.js
// Standalone chart controller: coordinates data, history, indicators,
// rendering, zoom, toolbar state and order-panel UI. It mounts on demand
// inside DashboardPro's native Price Chart modal.
// ============================================================

// ══════════════════════════════════════════════════════
//  LIVE PRICE CHART — Equity and MCX futures price history
// ══════════════════════════════════════════════════════
// Equity ticks come from DataService; MCX futures ticks come from the
// commodity quote adapter. Historical bars are hydrated through HistoryLoader
// and kept separate by symbol, instrument, and exact contract expiry.
// NSE index ticks may provide an exact running VWAP. MCX history provides
// OHLCV candles instead, so its session VWAP is estimated from typical price
// and candle volume. BSE indices without either source remain unavailable.

const PRICE_CHART_SETTINGS_KEY = 'priceChartSettings.v2';
const PRICE_CHART_DRAWINGS_KEY = 'priceChartDrawings.v1';
const INDIA_UTC_OFFSET_MS = 330 * 60 * 1000;

function isIndianTradingTimestamp(epochMs){
  const shifted = new Date(Number(epochMs) + INDIA_UTC_OFFSET_MS);
  const day = shifted.getUTCDay();
  const minute = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return day >= 1 && day <= 5 && minute >= 9 * 60 + 15 && minute <= 15 * 60 + 30;
}

function indianSessionBounds(epochMs){
  const target = Number(epochMs);
  const shifted = new Date(target + INDIA_UTC_OFFSET_MS);
  let midnightUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  let start = midnightUtc + (9 * 60 + 15) * 60 * 1000 - INDIA_UTC_OFFSET_MS;
  let end = midnightUtc + (15 * 60 + 30) * 60 * 1000 - INDIA_UTC_OFFSET_MS;
  if(Number.isFinite(target) && target < start){
    midnightUtc -= 86400000;
    const prevDay = new Date(midnightUtc).getUTCDay();
    if(prevDay === 0) midnightUtc -= 2 * 86400000;
    else if(prevDay === 6) midnightUtc -= 86400000;
    start = midnightUtc + (9 * 60 + 15) * 60 * 1000 - INDIA_UTC_OFFSET_MS;
    end = midnightUtc + (15 * 60 + 30) * 60 * 1000 - INDIA_UTC_OFFSET_MS;
  }
  return { start, end };
}

// Fallback symbol used ONLY until AppState.wsState.symbol is populated by a
// live WS message. Must be a single, consistent value used by BOTH
// hydrateRange() and render() must resolve the same fallback symbol —
// previously these
// used two different fallbacks ('default' vs ''), so a history fetch made
// before the first WS message landed (e.g. market closed, no ticks ever
// arrive) got cached under a key render() could never find, leaving the
// chart permanently blank with nothing left to trigger a re-render.
// Adjust to whichever symbol your backend treats as the default index.
const PRICE_CHART_DEFAULT_SYMBOL = 'NIFTY';

// Each entry's bucketMs is the actual candle period the button name
// implies (5M really does mean one candle = 5 minutes now — previously
// bucketMs was a display-density knob and `ms` was the range, which is
// backwards from every trading platform's convention and is why "5M" was
// showing a dozen 5-second candles instead of one 5-minute one).
//
// `ms` (visible window) is derived as bucketMs * candles rather than
// picked independently, so each range shows a consistent number of
// candles. Window sizes are generous relative to what the tick buffer
// actually has this early (live ticks since mount + a short hydrate()
// backfill) — that's fine, the chart still just fills in with whatever
// real data exists inside that window, same as before.
const PRICE_CHART_RANGES = {
  '1m':  { bucketMs: 60 * 1000,             candles: 60 },       // 1-minute candles,  last 1hr
  '5m':  { bucketMs: 5 * 60 * 1000,         candles: 75 },       // 5-minute candles,  last ~6.25hr (one NSE session)
  '15m': { bucketMs: 15 * 60 * 1000,        candles: 25 },       // 15-minute candles, last ~6.25hr (one NSE session)
  '1h':  { bucketMs: 60 * 60 * 1000,        candles: 32 },       // 1-hour candles,    last ~5 sessions
  '4h':  { bucketMs: 4 * 60 * 60 * 1000,    candles: 90 },       // 4-hour candles,    last ~15 sessions
  '1d':  { bucketMs: 24 * 60 * 60 * 1000,   candles: 90 },       // daily candles,     last ~90 days
  'all': { bucketMs: 15 * 60 * 1000,        candles: Infinity }, // 15m candles, everything the buffer has
};
for (const cfg of Object.values(PRICE_CHART_RANGES)) {
  cfg.ms = cfg.candles === Infinity ? Infinity : cfg.bucketMs * cfg.candles;
}

// Bottom "window" shortcut bar (1D/5D/1M/3M/6M/1Y/5Y), TradingView-style —
// deliberately separate from PRICE_CHART_RANGES above. Those keys pick the
// *candle interval* (top toolbar, e.g. "5m"); these just move the visible
// window (via the existing zoom/pan state) without touching what interval
// is plotted, same as clicking "1M" on a real chart doesn't change the
// candle size. 'ALL' reuses the zoom-reset (null/null = full default
// window for the active interval) rather than a fixed span.
const PRICE_CHART_WINDOWS = [
  // historyRange selects a backend resolution that can cover the window
  // without collapsing it to one candle (e.g. `all` is daily data, so it
  // is unsuitable for a 1D view).
  { key: '1D',  ms: 24 * 60 * 60 * 1000, session: true, historyRange: '1m' },
  { key: '5D',  ms: 5 * 24 * 60 * 60 * 1000,         historyRange: '15m' },
  { key: '1M',  ms: 30 * 24 * 60 * 60 * 1000,        historyRange: '15m' },
  { key: '3M',  ms: 90 * 24 * 60 * 60 * 1000,        historyRange: '1h' },
  { key: '6M',  ms: 182 * 24 * 60 * 60 * 1000,       historyRange: '1d' },
  { key: '1Y',  ms: 365 * 24 * 60 * 60 * 1000,       historyRange: '1d' },
  { key: '5Y',  ms: 5 * 365 * 24 * 60 * 60 * 1000,   historyRange: 'all' },
  { key: 'ALL', ms: Infinity,                          historyRange: 'all' },
];

class PriceChartEngine {
  constructor(){
    this.mounted = false;
    this.settings = this._loadSettings();
    this._resizeDebounceTimer = null;
    this._resizeBound = () => {
      clearTimeout(this._resizeDebounceTimer);
      this._resizeDebounceTimer = setTimeout(() => this.render(), 100);
    };
    
    // Initialize component modules
    this.chartData = new ChartData(50000);
    this.chartRenderer = new ChartRenderer();
    this.indicatorEngine = new IndicatorEngine();
    this.historyLoader = new HistoryLoader(this.chartData, () => this.render());
    
    // Zoom/pan state
    this._zoomStart = null;
    this._zoomEnd = null;
    this._yZoomFactor = 1;
    this._yDrag = null;
    this._followLiveEdge = true;
    this._lastDataMaxT = null;
    this._defaultWindowApplied = false;
    this._chartContext = null;
    this._lastHydratedContext = null;
    this._lastRolloverHydrateAt = 0;
    this._lastRolloverBucket = null;
    this._rolloverTimer = null;
    this._lastRenderedSeries = null;
    this._lastRenderedXScale = null;
    
    // Render cache to avoid recalculating expensive operations
    this._renderCache = {
      tmap: null,
      seriesHash: null,
      windowStart: null,
      windowEnd: null,
      range: null
    };
    
    // Interaction controller (initialized later when canvas is available)
    this.interactionController = null;
    this._activeTool = 'pan';
    this._draftDrawing = null;
    this._drawingsByContext = this._loadDrawings();
    this._hoverRenderFrame = 0;
  }

  _loadDrawings(){
    try{
      const raw = localStorage.getItem(PRICE_CHART_DRAWINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    }catch(e){ return {}; }
  }

  _saveDrawings(){
    try{ localStorage.setItem(PRICE_CHART_DRAWINGS_KEY, JSON.stringify(this._drawingsByContext)); }
    catch(e){ /* storage unavailable */ }
  }

  _getDrawings(){
    const key = this._contextKey(this._getContext());
    if(!Array.isArray(this._drawingsByContext[key])) this._drawingsByContext[key] = [];
    return this._drawingsByContext[key];
  }

  _setActiveTool(tool){
    this._activeTool = tool || 'pan';
    this._draftDrawing = null;
    const rail = $i('pc-draw-rail');
    if(rail){
      rail.querySelectorAll('.pc-draw-btn[data-tool]').forEach((btn) => {
        btn.classList.toggle('pc-active', btn.dataset.tool === this._activeTool);
      });
    }
    const canvas = $i('price-chart-canvas');
    if(canvas){
      canvas.style.cursor = this._activeTool === 'pan' ? 'grab' : 'crosshair';
    }
  }

  _canvasPointToData(x, y, rc){
    if(!rc || !rc.PW || !rc.PH) return null;
    const clampedX = Math.max(rc.PAD.l, Math.min(rc.PAD.l + rc.PW, x));
    const clampedY = Math.max(rc.PAD.t, Math.min(rc.PAD.t + rc.PH, y));
    const vAtX = rc.vWindowStart + ((clampedX - rc.PAD.l) / rc.PW) * rc.vSpan;
    const t = rc.tmap.toReal(vAtX);
    const p = rc.y0 + ((rc.PAD.t + rc.PH - clampedY) / rc.PH) * (rc.y1 - rc.y0);
    return Number.isFinite(t) && Number.isFinite(p) ? { t, p } : null;
  }

  _loadSettings(){
    const defaults = {
      type: 'candle',          // TradingView-style candlesticks default; toggleable to Line/Area
      range: '1m',             // one-minute candles for the default 1D session
      windowKey: '1D',         // last named window shortcut
      ohlcField: 'c',          // 'o'|'h'|'l'|'c' — which OHLC field line mode plots
      smaPeriods: [20],        // moving-average periods, in candles/points
      emaPeriods: [],
      showVwap: true,
      showVolume: true,
      showGrid: true,
      glow: true,
      lineColor: '#2962FF',
      upColor: '#26A69A',      // TradingView-style teal/coral candle palette
      downColor: '#EF5350',
      vwapColor: '#FF8C42',
    };
    try{
      const raw = localStorage.getItem(PRICE_CHART_SETTINGS_KEY);
      if(!raw) return defaults;
      return Object.assign(defaults, JSON.parse(raw));
    }catch(e){ return defaults; }
  }

  _saveSettings(){
    try{ localStorage.setItem(PRICE_CHART_SETTINGS_KEY, JSON.stringify(this.settings)); }
    catch(e){ /* storage unavailable — settings just won't persist */ }
  }

  addTick(price, t, vwap, sourceContext = null){
    const activeContext = this._getContext();
    const incomingContext = sourceContext
      ? {
        symbol: String(sourceContext.symbol || '').trim().toUpperCase(),
        instrument: ['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(sourceContext.instrument) ? sourceContext.instrument : 'EQ',
        expiry: ['MCX_FUT', 'CDS_FUT'].includes(sourceContext.instrument)
          ? String(sourceContext.expiry || '').trim().toUpperCase()
          : '',
      }
      : {
        symbol: (AppState.wsState && AppState.wsState.symbol) || PRICE_CHART_DEFAULT_SYMBOL,
        instrument: 'EQ',
        expiry: '',
      };
    if(this._contextKey(incomingContext) !== this._contextKey(activeContext)) return;
    const previousTick = this.chartData.getLastTick();
    this.chartData.addTick(price, t, vwap);
    if(this.chartData.getLastTick() !== previousTick) this._scheduleRender();
  }

  // Coalesce multiple live updates within one animation frame.
  _scheduleRender(){
    if(this._renderRaf) return;
    this._renderRaf = requestAnimationFrame(() => { this._renderRaf = null; this.render(); });
  }

  _getContext(){
    const stateSymbol = AppState.wsState && AppState.wsState.symbol;
    if(this._chartContext && ['EQ', 'OPT', 'MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(this._chartContext.instrument)){
      return this._chartContext;
    }
    return {
      symbol: stateSymbol || (this._chartContext && this._chartContext.symbol) || PRICE_CHART_DEFAULT_SYMBOL,
      instrument: 'EQ',
      expiry: '',
      strike: '',
      optType: '',
    };
  }

  _contextKey(context){
    return context.instrument === 'OPT'
      ? [context.symbol, context.instrument, context.expiry, context.strike, context.optType].join('|')
      : [context.symbol, context.instrument, context.expiry].join('|');
  }

  setContext(context){
    const previousKey = this._contextKey(this._getContext());
    const instrument = context && ['OPT', 'MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(context.instrument)
      ? context.instrument : 'EQ';
    const next = {
      symbol: String(context && context.symbol || PRICE_CHART_DEFAULT_SYMBOL).trim().toUpperCase(),
      instrument,
      expiry: ['OPT', 'MCX_FUT', 'CDS_FUT'].includes(instrument)
        ? String(context && context.expiry || '').trim().toUpperCase()
        : '',
      strike: instrument === 'OPT' && context && context.strike != null ? Number(context.strike) : '',
      optType: instrument === 'OPT' ? String(context && context.optType || '').trim().toUpperCase() : '',
    };
    this._chartContext = next;
    if(previousKey !== this._contextKey(this._getContext())){
      this.chartData.clear();
      this._lastRenderedSeries = null;
      this._lastRenderedXScale = null;
      this._renderCache = {
        tmap: null, seriesHash: null, windowStart: null, windowEnd: null, range: null,
      };
      this._zoomStart = null;
      this._zoomEnd = null;
      this._followLiveEdge = true;
      this._lastDataMaxT = null;
      this._lastRolloverBucket = null;
      this._defaultWindowApplied = false;
    }
    this._lastHydratedContext = this._contextKey(this._getContext());
  }

  _commodityLivePrice(context){
    if(context.instrument !== 'MCX_FUT') return null;
    const view = window.commodityPrices;
    const normalizeExpiry = value => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if(!view || String(view.symbol || '').toUpperCase() !== context.symbol
        || normalizeExpiry(view.futureExpiry) !== normalizeExpiry(context.expiry)) return null;
    const price = Number(view.latestQuote && view.latestQuote.LTP);
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  _normalizeCommodityHistoryBars(bars, context, livePrice){
    if(context.instrument !== 'MCX_FUT' || !bars || !bars.length) return bars;
    const historyPrice = Number(bars[bars.length - 1].c);
    const currentPrice = Number(livePrice);
    if(!Number.isFinite(historyPrice) || historyPrice <= 0
        || !Number.isFinite(currentPrice) || currentPrice <= 0) return bars;

    // A cached/older MCX response may still be paise-scaled while live ticks
    // are rupees. Correct only the clear 100x unit mismatch.
    const ratio = historyPrice / currentPrice;
    const scale = ratio >= 50 && ratio <= 150
      ? 0.01
      : ratio >= 1 / 150 && ratio <= 1 / 50 ? 100 : 1;
    if(scale === 1) return bars;
    return bars.map(bar => ({
      ...bar,
      o: bar.o * scale,
      h: bar.h * scale,
      l: bar.l * scale,
      c: bar.c * scale,
    }));
  }

  _isCommodityPointNearLivePrice(point, livePrice, isCandle){
    const currentPrice = Number(livePrice);
    if(!Number.isFinite(currentPrice) || currentPrice <= 0) return true;
    const minimumPrice = currentPrice / 10;
    const maximumPrice = currentPrice * 10;
    const prices = isCandle
      ? [point.o, point.h, point.l, point.c]
      : [point.p];
    return prices.every(price => Number.isFinite(price)
      && price >= minimumPrice && price <= maximumPrice);
  }

  _applySessionVwap(series, offsetMs = INDIA_UTC_OFFSET_MS){
    let sessionDate = null;
    let tradedVolume = 0;
    let weightedPrice = 0;
    let lastVwap = null;
    let hasFeedVwap = false;
    let hasEstimatedVwap = false;
    const enriched = series.map(point => {
      const localDate = new Date(Number(point.t) + offsetMs)
        .toISOString().slice(0, 10);
      if(localDate !== sessionDate){
        sessionDate = localDate;
        tradedVolume = 0;
        weightedPrice = 0;
        lastVwap = null;
      }

      if(point.vw != null && Number.isFinite(Number(point.vw)) && Number(point.vw) > 0 && point._vwEst !== true){
        lastVwap = Number(point.vw);
        hasFeedVwap = true;
        return point;
      }

      const volume = Number(point.v);
      const high = Number(point.h ?? point.p);
      const low = Number(point.l ?? point.p);
      const close = Number(point.c ?? point.p);
      if(Number.isFinite(volume) && volume > 0
          && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)){
        weightedPrice += ((high + low + close) / 3) * volume;
        tradedVolume += volume;
        lastVwap = weightedPrice / tradedVolume;
        hasEstimatedVwap = true;
      }
      return lastVwap == null ? point : {...point, vw: lastVwap, _vwEst: true};
    });
    this._lastVwapEstimated = hasEstimatedVwap || !hasFeedVwap;
    return enriched;
  }

  _applyCommoditySessionVwap(series){
    return this._applySessionVwap(series, INDIA_UTC_OFFSET_MS);
  }

  async hydrateRange(range, force){
    const context = this._getContext();
    // CDS history is not served by the history endpoint yet. Keep currency
    // charts scoped to their live quote series instead of fetching candles
    // under an equity symbol.
    if(context.instrument === 'CDS_FUT') return;
    this._lastRolloverHydrateAt = Date.now();
    await this.historyLoader.hydrateRange(
      range, force, context.symbol, context.instrument, context.expiry, context.strike, context.optType
    );
  }

  async hydrate(url){
    await this.historyLoader.hydrate(url);
  }

  // Anchor timestamp for the 1D/5D/1M/... window-shortcut bar. Deliberately
  // the last REAL tick/bar, not Date.now() — same reasoning as render()'s
  // own dataMaxT a bit further down. Date.now() on a closed market (or
  // just after hours) sits later than any real data point, so a window
  // computed as [now - Nd, now] gets clamped by render()'s own bounds-
  // checking down to a sliver right at the data's edge — which is what
  // made "1D" read as "no movement, just a flat line" instead of showing
  // the last real trading day.
  _lastDataAnchor(){
    const context = this._getContext();
    const lastTick = this.chartData.getLastTick();
    const bars = this.chartData.getHistoryBars(
      this._windowHistoryRange || this.settings.range,
      context.symbol, context.instrument, context.expiry, context.strike, context.optType
    ) || this.chartData.getHistoryBars(
      this.settings.range, context.symbol, context.instrument, context.expiry, context.strike, context.optType
    );
    const lastTickT = lastTick ? lastTick.t : null;
    const lastBarT = (bars && bars.length) ? bars[bars.length - 1].t : null;
    return Math.max(lastTickT || 0, lastBarT || 0) || Date.now();
  }

  _visibleTicks(){
    const cfg = PRICE_CHART_RANGES[this.settings.range] || PRICE_CHART_RANGES['5m'];
    return this.chartData.getVisibleTicks(cfg);
  }

  _aggregateCandles(ticks, bucketMs){
    return this.chartData.aggregateCandles(ticks, bucketMs);
  }

  // ── DOM ──────────────────────────────────────────────
  ensureMounted(){
    let host = document.getElementById('price-chart-section');
    // host.isConnected catches the case where #dashboard's innerHTML was
    // replaced wholesale (see scheduleRender's notYetBuilt/symbolChanged
    // branch) — the node with this id may still be sitting in memory via a
    // stale reference, but it's no longer attached to the visible document.
    if(host && host.isConnected){ this.mounted = true; return; }
    const createdHost = !host;
    if(createdHost){
      host = document.createElement('section');
      host.id = 'price-chart-section';
    }
    host.innerHTML = this._panelHtml();
    if(createdHost || !host.isConnected){
      const mountEl = $i('price-chart-modal-host');
      if(!mountEl) return;
      mountEl.replaceChildren(host);
    }
    const orderPanel = host.querySelector('#pc-order-panel');
    const orderHost = $i('price-chart-order-host');
    if(orderPanel && orderHost) orderHost.replaceChildren(orderPanel);
    this._attachHandlers();
    this._refreshToolbarState();
    if(!this._resizeAttached){
      window.addEventListener('resize', this._resizeBound);
      this._resizeAttached = true;
    }
    this._ensureRolloverTimer();
    this.mounted = true;
  }

  _ensureRolloverTimer(){
    if(this._rolloverTimer) return;
    this._rolloverTimer = window.setInterval(() => {
      if(document.hidden) return;
      const modal = document.getElementById('price-chart-modal');
      if(!modal || !modal.classList.contains('open')) return;
      this._updateCandleTimerDisplay();
      const ctx = this._getContext();
      if(!['EQ', 'OPT', 'MCX_FUT', 'BENCHMARK'].includes(ctx.instrument)) return;
      const rangeKey = this._windowHistoryRange || this.settings.range;
      const cfg = PRICE_CHART_RANGES[rangeKey] || PRICE_CHART_RANGES[this.settings.range];
      const step = cfg && cfg.bucketMs;
      if(!Number.isFinite(step) || step <= 0 || step === Infinity) return;
      const now = Date.now();
      const currentBucket = Math.floor(now / step) * step;
      if(this._lastRolloverBucket == null){
        this._lastRolloverBucket = currentBucket;
        return;
      }
      if(currentBucket > this._lastRolloverBucket && now - (this._lastRolloverHydrateAt || 0) >= 15000){
        this._lastRolloverBucket = currentBucket;
        this.hydrateRange(rangeKey, true);
      }
    }, 1000);
  }

  _formatCandleCountdown(rangeKey = this.settings.range, nowMs = Date.now()){
    if(rangeKey === 'all') return '';
    const cfg = PRICE_CHART_RANGES[rangeKey] || PRICE_CHART_RANGES[this.settings.range];
    const step = cfg && cfg.bucketMs;
    if(!Number.isFinite(step) || step <= 0 || step === Infinity) return '';
    const series = this._lastRenderedSeries;
    const lastBarT = series && series.length ? Number(series[series.length - 1].t) : null;
    const bucketEnd = Number.isFinite(lastBarT) && lastBarT <= nowMs && lastBarT + step > nowMs
      ? lastBarT + step
      : (Math.floor(nowMs / step) + 1) * step;
    const remainingSec = Math.max(0, Math.ceil((bucketEnd - nowMs) / 1000));
    const hrs = Math.floor(remainingSec / 3600);
    const mins = Math.floor((remainingSec % 3600) / 60);
    const secs = remainingSec % 60;
    const pad = n => String(n).padStart(2, '0');
    return step >= 3600 * 1000
      ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
      : `${pad(mins)}:${pad(secs)}`;
  }

  _updateCandleTimerDisplay(){
    const el = $i('pc-candle-timer');
    if(!el) return;
    const text = this._formatCandleCountdown();
    el.textContent = text ? `⏳ ${text}` : '—';
  }

  // Styling for .pc-panel/.pc-toolbar/.pc-btn/etc. now lives in
  // price-chart-components.css.
  // (was runtime-injected here via a <style> tag — moved out so all CSS
  // lives in one file instead of being split across .js template literals).

  _panelHtml(){
    const s = this.settings;
    const rangeOpt = k => `<option value="${k}"${s.range===k?' selected':''}>${k.toUpperCase()}</option>`;
    const fieldOpt = (k,label) => `<option value="${k}"${s.ohlcField===k?' selected':''}>${label}</option>`;
    const typeBtn = (k,label) => `<button class="pc-btn pc-type-btn${s.type===k?' pc-active':''}" data-type="${k}">${label}</button>`;
    const winBtn = w => `<button class="pc-win-btn" data-win="${w.key}">${w.key}</button>`;
    return `
      <div class="pc-panel">
        <div class="pc-toolbar">
          <span class="pc-title">Live Price</span>
          <label class="pc-field pc-interval-field">
            <select id="pc-range-select">${['1m','5m','15m','1h','4h','1d','all'].map(rangeOpt).join('')}</select>
          </label>
          ${typeBtn('line','Line')}
          ${typeBtn('candle','Candles')}
          <button type="button" class="pc-btn pc-vwap-quick${s.showVwap?' pc-active':''}" id="pc-vwap-quick" title="Toggle VWAP overlay">VWAP</button>
          <span class="pc-spacer"></span>
          <button class="pc-btn pc-settings-btn" id="pc-settings-toggle" title="Chart settings">⚙</button>
        </div>
        <div hidden>${this._orderPanelHtml()}</div>
        <div class="pc-toolbar pc-toolbar-sub" id="pc-settings-row" style="display:none;">
          <label class="pc-field">
            Field
            <select id="pc-field-select">${fieldOpt('o','Open')}${fieldOpt('h','High')}${fieldOpt('l','Low')}${fieldOpt('c','Close')}</select>
          </label>
          <label class="pc-field">
            <input type="checkbox" id="pc-sma-toggle" ${s.smaPeriods.length?'checked':''}/> SMA
            <input type="number" id="pc-sma-period" value="${s.smaPeriods[0]||20}" min="2" max="500"/>
          </label>
          <label class="pc-field">
            <input type="checkbox" id="pc-ema-toggle" ${s.emaPeriods.length?'checked':''}/> EMA
            <input type="number" id="pc-ema-period" value="${s.emaPeriods[0]||9}" min="2" max="500"/>
          </label>
          <label class="pc-field">
            <input type="checkbox" id="pc-vwap-toggle" ${s.showVwap?'checked':''}/> VWAP
          </label>
          <label class="pc-field">
            <input type="checkbox" id="pc-vol-toggle" ${s.showVolume!==false?'checked':''}/> Vol
          </label>
          <label class="pc-field">
            <input type="checkbox" id="pc-grid-toggle" ${s.showGrid?'checked':''}/> Grid
          </label>
          <label class="pc-field">
            Color <input type="color" id="pc-line-color" value="${s.lineColor}"/>
          </label>
        </div>

        <div class="pc-ohlc-readout" id="pc-ohlc-readout">
          <span class="pc-ohlc-sym" id="pc-ohlc-sym">—</span>
          <span class="pc-ohlc-item">O<b id="pc-ohlc-o">—</b></span>
          <span class="pc-ohlc-item">H<b id="pc-ohlc-h">—</b></span>
          <span class="pc-ohlc-item">L<b id="pc-ohlc-l">—</b></span>
          <span class="pc-ohlc-item">C<b id="pc-ohlc-c">—</b></span>
          <span class="pc-ohlc-item">V<b id="pc-ohlc-v">—</b></span>
          <span class="pc-ohlc-item">VWAP<b id="pc-ohlc-vwap" style="color:${s.vwapColor};">—</b></span>
          <span class="pc-ohlc-chg" id="pc-ohlc-chg">—</span>
          <span class="pc-candle-timer" id="pc-candle-timer" title="Time remaining until the current candle closes">—</span>
        </div>
        <div class="pc-history-warning" id="pc-history-warning" role="status" aria-live="polite" hidden></div>

        <div class="pc-workspace-row">
          <div class="pc-draw-rail" id="pc-draw-rail" role="toolbar" aria-label="Chart drawing tools">
            <button type="button" class="pc-draw-btn pc-active" data-tool="pan" title="Pan &amp; Inspect (Drag to pan, Scroll to zoom)">✥</button>
            <button type="button" class="pc-draw-btn" data-tool="crosshair" title="Crosshair">✛</button>
            <button type="button" class="pc-draw-btn" data-tool="trend" title="Trendline (Click start &amp; end)">╱</button>
            <button type="button" class="pc-draw-btn" data-tool="hline" title="Horizontal Price Line">─</button>
            <button type="button" class="pc-draw-btn" data-tool="fib" title="Fibonacci Retracement">☰</button>
            <button type="button" class="pc-draw-btn" data-tool="box" title="Zone Box">▭</button>
            <button type="button" class="pc-draw-btn" data-tool="measure" title="Price &amp; Time Measure">↔</button>
            <span class="pc-draw-sep" aria-hidden="true"></span>
            <button type="button" class="pc-draw-btn" id="pc-draw-undo" title="Undo last drawing">↩</button>
            <button type="button" class="pc-draw-btn" id="pc-draw-clear" title="Clear all drawings">✕</button>
          </div>
          <div class="pc-chart-wrap">
            <div class="pc-watermark" id="pc-watermark">—</div>
            <canvas id="price-chart-canvas" role="img" aria-label="Price history chart in Indian rupees over time" style="width:100%;display:block;" height="800">Price history is unavailable without canvas support.</canvas>
            <canvas id="price-chart-overlay" role="img" aria-label="Interactive crosshair price and time overlay" aria-hidden="true"></canvas>
          </div>
        </div>

        <div class="pc-win-bar" id="pc-win-bar">
          ${PRICE_CHART_WINDOWS.map(winBtn).join('')}
          <button class="pc-btn pc-reset-btn" id="pc-reset-zoom" title="Reset zoom/pan to the default view">Reset</button>
          <span class="pc-spacer"></span>
          <span class="pc-footnote" id="pc-vwap-footnote" title="Estimated from OHLCV candle typical prices and volume when an exact feed VWAP is unavailable.">VWAP unavailable — volume data is missing from the loaded candles.</span>
        </div>
      </div>`;
  }

  // Compact quick-order controls, moved into the Price Chart modal header
  // after the chart section is mounted.
  // Strike offsets are relative to ATM in step-of-1 units — resolving that
  // to an actual tradeable strike/symbol is the caller's job (see
  // window.pcPlaceOrder below), since this module has no option-chain data.
  _orderPanelHtml(){
    return `
      <div class="pc-order-panel" id="pc-order-panel">
        <div class="pc-order-body">
          <button class="pc-seg pc-toggle pc-active pc-buy" id="pc-order-side"
            type="button" aria-label="Order side: BUY; click to switch to SELL" aria-pressed="false">BUY</button>
          <button class="pc-seg pc-toggle pc-active" id="pc-order-opt"
            type="button" aria-label="Option type: CE; click to switch to PE" aria-pressed="false">CE</button>
          <select class="pc-order-strike" id="pc-order-strike">
            <option value="0" data-label="ATM">ATM</option>
            <option value="-1" data-label="ITM 1">ITM 1</option>
            <option value="-2" data-label="ITM 2">ITM 2</option>
            <option value="1" data-label="OTM 1">OTM 1</option>
            <option value="2" data-label="OTM 2">OTM 2</option>
          </select>
          <input class="pc-order-qty" id="pc-order-qty" type="number" value="1" min="1" step="1" />
          <span class="pc-order-lbl">Units</span>
          <button class="pc-seg pc-toggle pc-order-type-toggle" id="pc-order-type"
            type="button" data-order-type="LIMIT" aria-label="Order type: LIMIT; click to switch to MARKET"
            aria-pressed="false">LIMIT</button>
          <input class="pc-order-price" id="pc-order-price" type="text" value="" />
          <button class="pc-order-submit" id="pc-order-submit">BUY</button>
          <div class="pc-order-depth-wrap">
            <button class="pc-seg pc-order-depth-btn" id="pc-order-depth-btn" type="button" aria-expanded="false" title="Toggle live Market Depth">Depth —</button>
            <div class="pc-order-depth-pop" id="pc-order-depth-pop" hidden></div>
          </div>
        </div>
      </div>`;
  }

  _attachHandlers(){
    const panel = document.getElementById('price-chart-section');
    if(!panel) return;
    const rangeSelect = $i('pc-range-select');
    if(rangeSelect){
      rangeSelect.onchange = () => {
        const nextRange = rangeSelect.value;
        this.settings.range = nextRange;
        this._windowHistoryRange = nextRange;
        this._followLiveEdge = true;
        this._lastRolloverBucket = null;
        const nextCfg = PRICE_CHART_RANGES[nextRange];
        if(
          nextCfg
          && Number.isFinite(nextCfg.bucketMs)
          && this._zoomStart != null
          && this._zoomEnd != null
          && (this._zoomEnd - this._zoomStart) < nextCfg.bucketMs * 12
        ){
          this._zoomStart = null;
          this._zoomEnd = null;
          this.settings.windowKey = null;
          const winBar = $i('pc-win-bar');
          if(winBar) winBar.querySelectorAll('.pc-win-btn').forEach(x => x.classList.remove('pc-active'));
        }
        this._saveSettings();
        this.hydrateRange(nextRange);
        this.render(true);
      };
    }
    const fieldSelect = $i('pc-field-select');
    if(fieldSelect){
      fieldSelect.onchange = () => { this.settings.ohlcField = fieldSelect.value; this._saveSettings(); this.render(); };
    }
    panel.querySelectorAll('.pc-type-btn').forEach(b=>{
      b.onclick = () => { this.settings.type = b.dataset.type; this._saveSettings(); this._refreshToolbarState(); this.render(true); };
    });
    const smaToggle = $i('pc-sma-toggle'), smaPeriod = $i('pc-sma-period');
    const emaToggle = $i('pc-ema-toggle'), emaPeriod = $i('pc-ema-period');
    const vwapToggle = $i('pc-vwap-toggle');
    const volToggle = $i('pc-vol-toggle');
    const gridToggle = $i('pc-grid-toggle');
    const lineColor = $i('pc-line-color');
    const syncSma = () => { this.settings.smaPeriods = smaToggle.checked ? [parseInt(smaPeriod.value,10)||20] : []; this._saveSettings(); this.render(); };
    const syncEma = () => { this.settings.emaPeriods = emaToggle.checked ? [parseInt(emaPeriod.value,10)||9] : []; this._saveSettings(); this.render(); };
    if(smaToggle){ smaToggle.onchange = syncSma; smaPeriod.onchange = syncSma; }
    if(emaToggle){ emaToggle.onchange = syncEma; emaPeriod.onchange = syncEma; }
    const vwapQuick = $i('pc-vwap-quick');
    const syncVwap = (enabled) => {
      this.settings.showVwap = Boolean(enabled);
      if(vwapToggle) vwapToggle.checked = this.settings.showVwap;
      if(vwapQuick) vwapQuick.classList.toggle('pc-active', this.settings.showVwap);
      this._saveSettings();
      this.render();
    };
    if(vwapToggle) vwapToggle.onchange = () => syncVwap(vwapToggle.checked);
    if(vwapQuick) vwapQuick.onclick = () => syncVwap(!this.settings.showVwap);
    if(volToggle) volToggle.onchange = () => { this.settings.showVolume = volToggle.checked; this._saveSettings(); this.render(); };
    if(gridToggle) gridToggle.onchange = () => { this.settings.showGrid = gridToggle.checked; this._saveSettings(); this.render(); };
    if(lineColor) lineColor.onchange = () => { this.settings.lineColor = lineColor.value; this._saveSettings(); this.render(); };

    // Collapsed-by-default settings row (SMA/EMA/VWAP/grid/color) — the
    // gear icon toggles it, keeping the main toolbar as uncluttered as a
    // real trading platform's chart header instead of a wall of controls.
    const settingsToggle = $i('pc-settings-toggle');
    const settingsRow = $i('pc-settings-row');
    if(settingsToggle && settingsRow){
      settingsToggle.onclick = () => {
        const open = settingsRow.style.display !== 'none';
        settingsRow.style.display = open ? 'none' : 'flex';
        settingsToggle.classList.toggle('pc-active', !open);
      };
    }

    // ── Bottom window-shortcut bar (1D/5D/1M/3M/6M/1Y/5Y/ALL) ──
    // Purely adjusts the visible zoom window, independent of the candle
    // interval selected up top — same division of labor as a real chart's
    // "5m" interval dropdown vs its date-range shortcuts underneath.
    const winBar = $i('pc-win-bar');
    if(winBar){
      winBar.querySelectorAll('.pc-win-btn').forEach(b => {
        b.onclick = () => {
          winBar.querySelectorAll('.pc-win-btn').forEach(x => x.classList.remove('pc-active'));
          b.classList.add('pc-active');
          const w = PRICE_CHART_WINDOWS.find(x => x.key === b.dataset.win);
          if(!w) return;
          // Window and candle interval are independent controls. A 1D
          // window may therefore legitimately contain 1m, 5m or 15m bars.
          this._windowHistoryRange = this.settings.range;
          this.settings.windowKey = w.key;
          this._followLiveEdge = true;
          this._saveSettings();
          if(w.ms === Infinity){
            this._zoomStart = null; this._zoomEnd = null;
          } else if(w.session && !['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(this._getContext().instrument)){
            const now = this._lastDataAnchor();
            const session = indianSessionBounds(now);
            this._zoomStart = session.start;
            this._zoomEnd = Math.min(now, session.end);
          } else {
            const now = this._lastDataAnchor();
            this._zoomStart = now - (w.session ? 24 * 60 * 60 * 1000 : w.ms);
            this._zoomEnd = now;
          }
          // Wide windows need real history beyond the tick buffer — make
          // sure the 'all' bar set has been fetched so zooming out actually
          // has data to show instead of empty space.
          this.hydrateRange(this.settings.range);
          this.render();
        };
      });
    }

    const resetZoomBtn = $i('pc-reset-zoom');
    if(resetZoomBtn){
      resetZoomBtn.onclick = () => {
        this.settings.windowKey = null;
        this._windowHistoryRange = null;
        this._zoomStart = null; this._zoomEnd = null;
        this._yZoomFactor = 1;
        this._followLiveEdge = true;
        if(winBar) winBar.querySelectorAll('.pc-win-btn').forEach(x => x.classList.remove('pc-active'));
        this._saveSettings();
        this.render();
      };
    }

    const drawRail = $i('pc-draw-rail');
    if(drawRail && !drawRail._pcDrawWired){
      drawRail._pcDrawWired = true;
      drawRail.querySelectorAll('.pc-draw-btn[data-tool]').forEach((btn) => {
        btn.onclick = () => {
          this._setActiveTool(btn.dataset.tool);
          this.render();
        };
      });
      const undoBtn = $i('pc-draw-undo');
      if(undoBtn){
        undoBtn.onclick = () => {
          if(this._draftDrawing){
            this._draftDrawing = null;
          } else {
            const list = this._getDrawings();
            if(list.length){
              list.pop();
              this._saveDrawings();
            }
          }
          this.render();
        };
      }
      const clearBtn = $i('pc-draw-clear');
      if(clearBtn){
        clearBtn.onclick = () => {
          this._draftDrawing = null;
          this._drawingsByContext[this._contextKey(this._getContext())] = [];
          this._saveDrawings();
          this.render();
        };
      }
    }

    // ── Zoom (wheel) / pan (drag) / drawing tools ──
    const canvas = document.getElementById('price-chart-canvas');
    if(canvas && !canvas._pcZoomWired){
      canvas._pcZoomWired = true;
      canvas.style.cursor = this._activeTool === 'pan' ? 'grab' : 'crosshair';

      canvas.addEventListener('wheel', (e) => {
        const rc = this._lastRenderCtx;
        if(!rc) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const vAtCursor = rc.vWindowStart + ((mouseX - rc.PAD.l) / rc.PW) * rc.vSpan;
        const tAtCursor = rc.tmap.toReal(vAtCursor);
        const curStart = this._zoomStart != null ? this._zoomStart : rc.windowStart;
        const curEnd = this._zoomEnd != null ? this._zoomEnd : rc.windowStart + rc.span;
        const zoomFactor = e.deltaY < 0 ? 0.85 : (1 / 0.85); // wheel up = zoom in
        const dataSpan = Math.max(rc.minSpan, rc.dataMaxT - rc.dataMinT);
        let newSpan = Math.max(rc.minSpan, Math.min((curEnd - curStart) * zoomFactor, dataSpan));
        const ratio = (curEnd > curStart) ? (tAtCursor - curStart) / (curEnd - curStart) : 0.5;
        let newStart = tAtCursor - ratio * newSpan;
        let newEnd = newStart + newSpan;
        if(newStart < rc.dataMinT){ newStart = rc.dataMinT; newEnd = newStart + newSpan; }
        if(newEnd > rc.dataMaxT){ newEnd = rc.dataMaxT; newStart = newEnd - newSpan; }
        this._zoomStart = newStart; this._zoomEnd = newEnd;
        this._followLiveEdge = newEnd >= (rc.dataMaxT - Math.max(rc.bucketMs || 0, 1000));
        this.render();
      }, { passive: false });

      canvas.onmousedown = (e) => {
        const rc = this._lastRenderCtx;
        if(!rc) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if(x >= rc.PAD.l + rc.PW){
          this._yDrag = { startY: e.clientY, startZoom: this._yZoomFactor || 1 };
          canvas.style.cursor = 'ns-resize';
          return;
        }
        if(['hline', 'trend', 'fib', 'box', 'measure'].includes(this._activeTool)){
          const pt = this._canvasPointToData(x, y, rc);
          if(!pt) return;
          if(this._activeTool === 'hline'){
            this._getDrawings().push({ type: 'hline', p: pt.p });
            this._saveDrawings();
            this._setActiveTool('pan');
            this.render();
            return;
          }
          if(!this._draftDrawing){
            this._draftDrawing = { type: this._activeTool, t1: pt.t, p1: pt.p, t2: pt.t, p2: pt.p };
            this.render();
          } else {
            this._getDrawings().push({ ...this._draftDrawing, t2: pt.t, p2: pt.p });
            this._draftDrawing = null;
            this._saveDrawings();
            this._setActiveTool('pan');
            this.render();
          }
          return;
        }
        this._drag = {
          startX: e.clientX,
          winStart: this._zoomStart != null ? this._zoomStart : rc.windowStart,
          winEnd: this._zoomEnd != null ? this._zoomEnd : rc.windowStart + rc.span,
        };
        canvas.style.cursor = this._activeTool === 'pan' ? 'grabbing' : 'crosshair';
      };
      canvas.ondblclick = (e) => {
        const rc = this._lastRenderCtx;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        if(rc && x >= rc.PAD.l + rc.PW){
          this._yZoomFactor = 1;
          this.render();
          return;
        }
        this._zoomStart = null;
        this._zoomEnd = null;
        this._yZoomFactor = 1;
        this._followLiveEdge = true;
        this.render();
      };

      // Attached once per instance (not per canvas) — canvas gets looked
      // up fresh each call so these keep working across a canvas swap
      // instead of being re-added and piling up on window every rerender.
      if(!this._panWired){
        this._panWired = true;
        window.addEventListener('mousemove', (e) => {
          if(this._yDrag){
            const dy = e.clientY - this._yDrag.startY;
            this._yZoomFactor = Math.max(0.25, Math.min(6, this._yDrag.startZoom * Math.exp(-dy * 0.006)));
            this.render();
            return;
          }
          const drag = this._drag;
          if(!drag) return;
          const rc = this._lastRenderCtx;
          if(!rc) return;
          const dxPx = e.clientX - drag.startX;
          const spanMs = drag.winEnd - drag.winStart;
          const dtMs = -(dxPx / rc.PW) * spanMs;
          let newStart = drag.winStart + dtMs;
          let newEnd = drag.winEnd + dtMs;
          if(newStart < rc.dataMinT){ newStart = rc.dataMinT; newEnd = newStart + spanMs; }
          if(newEnd > rc.dataMaxT){ newEnd = rc.dataMaxT; newStart = newEnd - spanMs; }
          this._zoomStart = newStart; this._zoomEnd = newEnd;
          this._followLiveEdge = newEnd >= (rc.dataMaxT - Math.max(rc.bucketMs || 0, 1000));
          this.render();
        });
        window.addEventListener('mouseup', () => {
          if(this._yDrag){
            this._yDrag = null;
            const liveCanvas = document.getElementById('price-chart-canvas');
            if(liveCanvas) liveCanvas.style.cursor = this._activeTool === 'pan' ? 'grab' : 'crosshair';
          }
          if(this._drag){
            this._drag = null;
            const liveCanvas = document.getElementById('price-chart-canvas');
            if(liveCanvas) liveCanvas.style.cursor = this._activeTool === 'pan' ? 'grab' : 'crosshair';
          }
        });
      }

      canvas.onmousemove = (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const rc = this._lastRenderCtx;
        if(!this._drag && !this._yDrag){
          canvas.style.cursor = (rc && x >= rc.PAD.l + rc.PW)
            ? 'ns-resize'
            : (this._activeTool === 'pan' ? 'crosshair' : 'crosshair');
        }
        if(!this._hover || this._hover.x !== x || this._hover.y !== y){
          this._hover = { x, y };
          if(this._draftDrawing && rc){
            const pt = this._canvasPointToData(x, y, rc);
            if(pt){
              this._draftDrawing.t2 = pt.t;
              this._draftDrawing.p2 = pt.p;
            }
          }
          this._updateHoverReadout();
          const needsCanvasHover = this._activeTool !== 'pan' || Boolean(this._draftDrawing);
          if(needsCanvasHover && !this._drag && !this._yDrag && !this._hoverRenderFrame){
            this._hoverRenderFrame = requestAnimationFrame(() => {
              this._hoverRenderFrame = 0;
              this.render();
            });
          } else if(!needsCanvasHover && !this._drag && !this._yDrag && !this._hoverRenderFrame){
            this._hoverRenderFrame = requestAnimationFrame(() => {
              this._hoverRenderFrame = 0;
              this._renderHoverOverlay();
            });
          }
        }
      };
      canvas.onmouseleave = () => {
        if(this._hoverRenderFrame){
          cancelAnimationFrame(this._hoverRenderFrame);
          this._hoverRenderFrame = 0;
        }
        if(!this._hover) return;
        const needsCanvasClear = this._activeTool !== 'pan' || Boolean(this._draftDrawing);
        this._hover = null;
        this._updateHoverReadout();
        this._renderHoverOverlay();
        if(needsCanvasClear) this.render();
      };
    }

    this._attachOrderPanelHandlers();
  }

  // ── Quick-order panel ────────────────────────────────
  // Submission is delegated to window.pcPlaceOrder(payload) so this module
  // stays decoupled from the WS/paper-trading layer. Wire that global to
  // your existing execute path (e.g. the same place_order message
  // ptExecuteLeg() sends) — if it isn't defined yet, submit just logs and
  // no-ops, so the panel is safe to ship ahead of that wiring.
  _attachOrderPanelHandlers(){
    const panel = $i('pc-order-panel');
    if(!panel || panel._pcOrderWired) return;
    panel._pcOrderWired = true;

    this._orderState = { side: 'BUY', opt: 'CALL' };

    const sideToggle = $i('pc-order-side');
    sideToggle.onclick = () => {
      this._orderState.side = this._orderState.side === 'BUY' ? 'SELL' : 'BUY';
      const isSell = this._orderState.side === 'SELL';
      sideToggle.textContent = this._orderState.side;
      sideToggle.classList.toggle('pc-buy', !isSell);
      sideToggle.classList.toggle('pc-sell', isSell);
      sideToggle.setAttribute('aria-pressed', String(isSell));
      sideToggle.setAttribute('aria-label', `Order side: ${this._orderState.side}; click to switch to ${isSell ? 'BUY' : 'SELL'}`);
      this._refreshOrderSubmit();
    };

    const optToggle = $i('pc-order-opt');
    optToggle.onclick = () => {
      this._orderState.opt = this._orderState.opt === 'CALL' ? 'PUT' : 'CALL';
      const isPut = this._orderState.opt === 'PUT';
      optToggle.textContent = isPut ? 'PE' : 'CE';
      optToggle.setAttribute('aria-pressed', String(isPut));
      optToggle.setAttribute('aria-label', `Option type: ${isPut ? 'PE' : 'CE'}; click to switch to ${isPut ? 'CE' : 'PE'}`);
      delete $i('pc-order-price').dataset.touched;
      this._syncOrderPanel(this._lastOrderTick);
    };

    $i('pc-order-strike').onchange = () => {
      delete $i('pc-order-price').dataset.touched;
      this._syncOrderPanel(this._lastOrderTick);
    };

    const priceInput = $i('pc-order-price');
    const orderType = $i('pc-order-type');
    const quantityInput = $i('pc-order-qty');
    if(quantityInput){
      quantityInput.addEventListener('input', () => { quantityInput.dataset.touched = '1'; });
    }
    priceInput.oninput = () => this._refreshOrderSubmit();
    orderType.onclick = () => {
      const isMarket = orderType.dataset.orderType !== 'MARKET';
      orderType.dataset.orderType = isMarket ? 'MARKET' : 'LIMIT';
      orderType.textContent = isMarket ? 'MARKET' : 'LIMIT';
      orderType.setAttribute('aria-pressed', String(isMarket));
      orderType.setAttribute('aria-label', `Order type: ${orderType.dataset.orderType}; click to switch to ${isMarket ? 'LIMIT' : 'MARKET'}`);
      // MARKET orders don't take a limit price — disable but keep the last
      // value around in case the user switches back to LIMIT.
      priceInput.disabled = isMarket;
      this._refreshOrderSubmit();
    };

    $i('pc-order-submit').onclick = () => {
      const contract = this._resolveOrderContract(this._lastOrderTick);
      if(!contract){
        Logger.warn('priceChart', 'No live option contract is available for the selected leg');
        return;
      }
      const payload = {
        side: this._orderState.side,
        optType: this._orderState.opt,
        strikeOffset: parseInt($i('pc-order-strike').value, 10),
        symbol: contract.symbol,
        instrument_type: contract.instrumentType,
        expiry: contract.expiry,
        strike: contract.strike,
        ltp: contract.ltp,
        quantity: Number($i('pc-order-qty').value),
        orderType: orderType.dataset.orderType,
        price: orderType.dataset.orderType === 'MARKET' ? null : parseFloat(priceInput.value) || null,
      };
      if(typeof window.pcPlaceOrder === 'function'){
        window.pcPlaceOrder(payload);
      } else {
        Logger.warn('priceChart', 'window.pcPlaceOrder is not wired — order not sent:', payload);
      }
      const btn = $i('pc-order-submit');
      const prevLabel = btn.textContent;
      btn.textContent = 'Sent ✓';
      setTimeout(() => { this._refreshOrderSubmit(); }, 900);
    };

    const depthBtn = $i('pc-order-depth-btn');
    const depthPop = $i('pc-order-depth-pop');
    if(depthBtn && depthPop){
      depthBtn.onclick = (e) => {
        e.stopPropagation();
        const open = !depthPop.hidden;
        depthPop.hidden = open;
        depthBtn.setAttribute('aria-expanded', String(!open));
        if(!open) this._renderOrderDepthPop(this._lastOrderTick);
      };
      depthPop.onclick = (e) => {
        const pxBtn = e.target.closest('[data-depth-price]');
        if(!pxBtn) return;
        priceInput.value = pxBtn.dataset.depthPrice || '';
        priceInput.dataset.touched = '1';
        if(orderType.dataset.orderType === 'MARKET'){
          orderType.dataset.orderType = 'LIMIT';
          orderType.textContent = 'LIMIT';
          orderType.setAttribute('aria-pressed', 'false');
          priceInput.disabled = false;
        }
        depthPop.hidden = true;
        depthBtn.setAttribute('aria-expanded', 'false');
        this._refreshOrderSubmit();
      };
      if(!document._pcDepthOutsideWired){
        document._pcDepthOutsideWired = true;
        document.addEventListener('click', (e) => {
          const wrap = e.target.closest && e.target.closest('.pc-order-depth-wrap');
          const pop = $i('pc-order-depth-pop');
          const btn = $i('pc-order-depth-btn');
          if(!wrap && pop && !pop.hidden){
            pop.hidden = true;
            if(btn) btn.setAttribute('aria-expanded', 'false');
          }
        });
      }
    }

    this._renderOrderDepthControl(lastTick, contract);
    this._refreshOrderSubmit();
  }

  _resolveChartDepth(contract){
    const ctx = this._getContext();
    const ws = (window.AppState && AppState.wsState) || (typeof _data !== 'undefined' ? _data : null) || {};
    if(ctx && ctx.instrument === 'OPT' && typeof window.ptResolveOptionDepth === 'function'){
      const exp = ctx.expiry || ws._activeExpiry || ws.expiry || '';
      const rows = (exp && ws.chains && ws.chains[exp]) || (Array.isArray(ws.chain) ? ws.chain : []);
      const match = rows.find(r => Number(r.strike) === Number(ctx.strike)) || null;
      return {
        label: `${ctx.strike || ''} ${ctx.optType || 'CE'}`.trim(),
        depth: window.ptResolveOptionDepth(match, ctx.optType || 'CE'),
      };
    }
    const futDepth = typeof window.ptNormalizeDepth === 'function' ? window.ptNormalizeDepth(ws.futureDepth) : null;
    return {
      label: ws.futureContract ? `${ws.futureContract}` : 'FUT',
      depth: futDepth,
    };
  }

  _renderOrderDepthPop(lastTick, preResolvedContract){
    const pop = $i('pc-order-depth-pop');
    if(!pop || pop.hidden || typeof window.ptRenderMarketDepthHtml !== 'function') return;
    const contract = preResolvedContract || this._resolveOrderContract(lastTick);
    const primary = this._resolveChartDepth(contract);
    const esc = (v) => typeof escapeHtml === 'function' ? escapeHtml(v) : String(v ?? '');
    let html = `<div class="pc-depth-sec-title">${esc(primary.label)} Depth</div>`
      + window.ptRenderMarketDepthHtml(primary.depth, { compact: true, clickablePrices: true });
    if(contract && contract.depth && this._getContext().instrument !== 'OPT'){
      html += `<div class="pc-depth-sec-title" style="margin-top:8px;">${esc(contract.strike + ' ' + contract.instrumentType)} Depth</div>`
        + window.ptRenderMarketDepthHtml(contract.depth, { compact: true, clickablePrices: true });
    }
    pop.innerHTML = html;
  }

  _renderOrderDepthControl(lastTick, contract){
    const btn = $i('pc-order-depth-btn');
    if(!btn) return;
    const primary = this._resolveChartDepth(contract);
    const sum = typeof window.ptFormatDepthSummary === 'function' ? window.ptFormatDepthSummary(primary.depth) : 'Bid — / Ask —';
    const prefix = this._getContext().instrument === 'OPT' ? 'OPT' : 'FUT';
    btn.textContent = `${prefix} ${sum}`;
    this._renderOrderDepthPop(lastTick, contract);
  }

  _refreshOrderSubmit(){
    const btn = $i('pc-order-submit');
    if(!btn) return;
    const priceInput = $i('pc-order-price');
    const orderType = $i('pc-order-type');
    const side = this._orderState ? this._orderState.side : 'BUY';
    btn.classList.toggle('pc-sell', side === 'SELL');
    const priceTxt = (orderType && orderType.dataset.orderType === 'MARKET') ? 'MKT' : (priceInput ? priceInput.value : '');
    btn.textContent = priceTxt ? `${side} @ ${priceTxt}` : side;
  }

  // Called from render() so the selected contract and default LIMIT price
  // track the live feed instead of sitting stale at whatever they were on
  // mount.
  _syncOrderPanel(lastTick){
    if(lastTick) this._lastOrderTick = lastTick;
    const strikeSelect = $i('pc-order-strike');
    const priceInput = $i('pc-order-price');
    if(!strikeSelect || !lastTick) return;
    const contract = this._resolveOrderContract(lastTick);
    const quantityInput = $i('pc-order-qty');
    Array.from(strikeSelect.options).forEach(option => {
      option.textContent = option.dataset.label || option.textContent;
    });
    const selectedOption = strikeSelect.selectedOptions[0];
    if(quantityInput && contract && typeof window.ptUnitsPerLot === 'function'){
      const lotSize = window.ptUnitsPerLot(contract.symbol, contract.instrumentType);
      if(typeof window.ptSyncQuantityStep === 'function'){
        window.ptSyncQuantityStep(quantityInput, lotSize, {
          resetIfUntouched: true,
          touched: Boolean(quantityInput.dataset.touched),
        });
      } else if(lotSize != null){
        const step = Number.isInteger(Number(lotSize)) && Number(lotSize) > 0 ? Number(lotSize) : 1;
        quantityInput.min = String(step);
        quantityInput.step = String(step);
        if(!quantityInput.dataset.touched) quantityInput.value = String(step);
      }
    }
    if(selectedOption && contract){
      const label = selectedOption.dataset.label || selectedOption.textContent;
      selectedOption.textContent = `${label} · ${fmtI(contract.strike)} · ${contract.expiry}`;
    }
    // Only auto-fill the price while the user hasn't started editing it,
    // so a live tick doesn't yank the field out from under someone mid-type.
    if(priceInput && !priceInput.dataset.touched){
      priceInput.value = contract && Number.isFinite(contract.ltp) ? fmtI(contract.ltp) : '';
      if(!priceInput._pcTouchWired){
        priceInput._pcTouchWired = true;
        priceInput.addEventListener('input', () => { priceInput.dataset.touched = '1'; });
      }
    }
    this._renderOrderDepthControl(lastTick, contract);
    this._refreshOrderSubmit();
  }

  _resolveChartDepth(contract){
    const ctx = this._getContext();
    const ws = (window.AppState && AppState.wsState) || (typeof _data !== 'undefined' ? _data : null) || {};
    if(ctx && ctx.instrument === 'OPT' && typeof window.ptResolveOptionDepth === 'function'){
      const exp = ctx.expiry || ws._activeExpiry || ws.expiry || '';
      const rows = (exp && ws.chains && ws.chains[exp]) || (Array.isArray(ws.chain) ? ws.chain : []);
      const match = rows.find(r => Number(r.strike) === Number(ctx.strike)) || null;
      return {
        label: `${ctx.strike || ''} ${ctx.optType || 'CE'}`.trim(),
        depth: window.ptResolveOptionDepth(match, ctx.optType || 'CE'),
      };
    }
    const futDepth = typeof window.ptNormalizeDepth === 'function' ? window.ptNormalizeDepth(ws.futureDepth) : null;
    return {
      label: ws.futureContract ? `${ws.futureContract}` : 'FUT',
      depth: futDepth,
    };
  }

  _renderOrderDepthPop(lastTick, preResolvedContract){
    const pop = $i('pc-order-depth-pop');
    if(!pop || pop.hidden || typeof window.ptRenderMarketDepthHtml !== 'function') return;
    const contract = preResolvedContract || this._resolveOrderContract(lastTick);
    const primary = this._resolveChartDepth(contract);
    const esc = (v) => typeof escapeHtml === 'function' ? escapeHtml(v) : String(v ?? '');
    let html = `<div class="pc-depth-sec-title">${esc(primary.label)} Depth</div>`
      + window.ptRenderMarketDepthHtml(primary.depth, { compact: true, clickablePrices: true });
    if(contract && contract.depth && this._getContext().instrument !== 'OPT'){
      html += `<div class="pc-depth-sec-title" style="margin-top:8px;">${esc(contract.strike + ' ' + contract.instrumentType)} Depth</div>`
        + window.ptRenderMarketDepthHtml(contract.depth, { compact: true, clickablePrices: true });
    }
    pop.innerHTML = html;
  }

  _renderOrderDepthControl(lastTick, contract){
    const btn = $i('pc-order-depth-btn');
    if(!btn) return;
    const primary = this._resolveChartDepth(contract);
    const sum = typeof window.ptFormatDepthSummary === 'function' ? window.ptFormatDepthSummary(primary.depth) : 'Bid — / Ask —';
    const prefix = this._getContext().instrument === 'OPT' ? 'OPT' : 'FUT';
    btn.textContent = `${prefix} ${sum}`;
    this._renderOrderDepthPop(lastTick, contract);
  }

  _resolveOrderContract(lastTick){
    const ws = window.AppState && AppState.wsState;
    if(!ws || !this._orderState) return null;
    const expiry = ws._activeExpiry || ws._primaryExpiry || ws.expiry || '';
    const rows = (ws.chains && ws.chains[expiry]) || (expiry === ws.expiry ? ws.chain : null) || [];
    const valid = rows
      .filter(r => Number.isFinite(Number(r.strike)))
      .slice()
      .sort((a,b) => Number(a.strike) - Number(b.strike));
    if(!valid.length) return null;
    const spot = Number(lastTick && lastTick.p) || Number(ws.spot);
    let atmIndex = 0;
    valid.forEach((r,i) => {
      if(Math.abs(Number(r.strike)-spot) < Math.abs(Number(valid[atmIndex].strike)-spot)) atmIndex=i;
    });
    const offset = parseInt(($i('pc-order-strike') || {}).value,10) || 0;
    // CALL ITM lies below ATM; PUT ITM lies above ATM, so the same visible
    // ITM/OTM choice must move in opposite strike directions for CE vs PE.
    const rowIndex = atmIndex + (this._orderState.opt === 'CALL' ? offset : -offset);
    const row = valid[Math.max(0, Math.min(valid.length-1, rowIndex))];
    const isCall = this._orderState.opt === 'CALL';
    const ltp = Number(isCall ? row.ceLTP : row.peLTP);
    return {
      symbol: ws.symbol || PRICE_CHART_DEFAULT_SYMBOL,
      expiry,
      strike: Number(row.strike),
      instrumentType: isCall ? 'CE' : 'PE',
      ltp: Number.isFinite(ltp) ? ltp : null,
      depth: typeof window.ptResolveOptionDepth === 'function'
        ? window.ptResolveOptionDepth(row, isCall ? 'CE' : 'PE')
        : null,
    };
  }

  // Maps real timestamps to a "virtual" compressed timeline: any gap
  // between consecutive points bigger than gapThreshold (e.g. the
  // overnight/weekend gap between NSE sessions) is squeezed down to
  // gapCap of virtual width, however many real hours it actually spans.
  // Normal in-session spacing passes through 1:1. This is what keeps a
  // multi-day '1h'/'1d'/'all' view from wasting most of its width on
  // closed-market dead space the way a plain linear time axis does.
  // toReal() is the inverse, used by the wheel/drag handlers to convert a
  // mouse pixel position back into a real timestamp.
  _buildTimeMap(points, gapThreshold, gapCap){
    return this.chartRenderer.buildTimeMap(points, gapThreshold, gapCap);
  }

  _refreshToolbarState(){
    const panel = document.getElementById('price-chart-section');
    if(!panel) return;
    panel.querySelectorAll('.pc-type-btn').forEach(b=>b.classList.toggle('pc-active', b.dataset.type===this.settings.type));
    panel.querySelectorAll('.pc-win-btn').forEach(b=>b.classList.toggle('pc-active', b.dataset.win===this.settings.windowKey));
    const vwapQuick = $i('pc-vwap-quick');
    if(vwapQuick) vwapQuick.classList.toggle('pc-active', Boolean(this.settings.showVwap));
  }

  // Populates the #pc-ohlc-readout strip (O/H/L/C + change) from a given
  // point, or resets every field back to the '—' placeholder when called
  // with null (e.g. the no-visible-data early-return path in render()
  // below). Accepts either a candle-shaped point ({t,o,h,l,c}) or a
  // line-mode point ({t,p}), since render() plots either depending on
  // this.settings.type — for the latter, o/h/l/c all collapse to the
  // same value `p`.
  _renderOhlcReadout(point, idx){
    const oEl = $i('pc-ohlc-o'), hEl = $i('pc-ohlc-h'), lEl = $i('pc-ohlc-l'),
          cEl = $i('pc-ohlc-c'), vEl = $i('pc-ohlc-v'), vwEl = $i('pc-ohlc-vwap'),
          chgEl = $i('pc-ohlc-chg');
    if(!point){
      if(oEl) oEl.textContent = '—';
      if(hEl) hEl.textContent = '—';
      if(lEl) lEl.textContent = '—';
      if(cEl) cEl.textContent = '—';
      if(vEl) vEl.textContent = '—';
      if(vwEl) vwEl.textContent = '—';
      if(chgEl){ chgEl.textContent = '—'; chgEl.className = 'pc-ohlc-chg'; }
      this._updateCandleTimerDisplay();
      return;
    }
    const fmt = v => (v == null ? '—' : v.toLocaleString('en-IN', {
      maximumFractionDigits: Math.abs(v) < 20 ? 3 : 2,
    }));
    const o = point.o != null ? point.o : point.p;
    const h = point.h != null ? point.h : point.p;
    const l = point.l != null ? point.l : point.p;
    const c = point.c != null ? point.c : point.p;
    const vol = point.v != null && Number.isFinite(Number(point.v)) ? Number(point.v) : null;
    const vwVal = this.settings.showVwap && point.vw != null && Number.isFinite(Number(point.vw))
      ? Number(point.vw)
      : null;
    const toneCls = (o != null && c != null) ? (c >= o ? 'pc-up' : 'pc-down') : '';
    [oEl, hEl, lEl, cEl].forEach((el) => {
      if(!el) return;
      el.classList.remove('pc-up', 'pc-down');
      if(toneCls) el.classList.add(toneCls);
    });
    if(oEl) oEl.textContent = fmt(o);
    if(hEl) hEl.textContent = fmt(h);
    if(lEl) lEl.textContent = fmt(l);
    if(cEl) cEl.textContent = fmt(c);
    if(vEl) vEl.textContent = vol == null ? '—' : (vol >= 1000 && typeof fmtK === 'function' ? fmtK(vol) : vol.toLocaleString('en-IN'));
    if(vwEl) vwEl.textContent = vwVal == null ? '—' : fmt(vwVal);
    if(chgEl){
      if(o != null && c != null){
        const chg = c - o;
        const pct = o !== 0 ? (chg / o) * 100 : 0;
        const sign = chg > 0 ? '+' : '';
        chgEl.textContent = `${sign}${fmt(chg)} (${sign}${pct.toFixed(2)}%)`;
        chgEl.className = 'pc-ohlc-chg ' + (chg > 0 ? 'pc-up' : chg < 0 ? 'pc-down' : '');
      } else {
        chgEl.textContent = '—';
        chgEl.className = 'pc-ohlc-chg';
      }
    }
  }

  _renderHoverOverlay(){
    const overlay = document.getElementById('price-chart-overlay');
    const rc = this._lastRenderCtx;
    if(!overlay || !rc) return;
    const oCtx = sizeCanvasIfChanged(overlay, rc.W, rc.H);
    oCtx.clearRect(0, 0, rc.W, rc.H);
    if(this._activeTool === 'pan' && !this._draftDrawing && this._hover){
      this.chartRenderer.drawCrosshair(oCtx, rc, this._hover, 'pan');
    }
  }

  _updateHoverReadout(){
    const series = this._lastRenderedSeries;
    const xScale = this._lastRenderedXScale;
    if(!series || !series.length || !xScale) return;
    if(!this._hover){
      this._renderOhlcReadout(series[series.length - 1], series.length - 1);
      return;
    }

    let bestIdx = 0, bestDist = Infinity;
    for(let i = 0; i < series.length; i++){
      const distance = Math.abs(xScale(series[i].t) - this._hover.x);
      if(distance < bestDist){ bestDist = distance; bestIdx = i; }
    }
    this._renderOhlcReadout(series[bestIdx], bestIdx);
  }

  // ── RENDER ───────────────────────────────────────────
  render(forceResize){
    this.ensureMounted();
    const canvas = document.getElementById('price-chart-canvas');
    if(!canvas) return;
    
    // Resolve the active symbol and re-hydrate BEFORE any early return.
    // This must not depend on a live tick having arrived: outside trading
    // hours (or right after page load, before the first WS message lands)
    // there may be NO live ticks at all, ever, but the real symbol is still
    // needed to fetch/use that symbol's actual historical bars instead of
    // sitting on whatever hydrateRange() resolved to at boot time (when
    // AppState.wsState wasn't populated yet, this defaulted to 'default').
    const chartContext = this._getContext();
    const symText = chartContext.symbol;
    const contextKey = this._contextKey(chartContext);
    if(symText && contextKey !== this._lastHydratedContext){
      this._lastHydratedContext = contextKey;
      this._yZoomFactor = 1;
      this._renderCache = {
        tmap: null, seriesHash: null, windowStart: null, windowEnd: null, range: null,
      };
      this.chartData.clear();
      this.hydrateRange(this.settings.range);
      if(this._windowHistoryRange) this.hydrateRange(this._windowHistoryRange);
    }

    const lastTick = this.chartData.getLastTick();
    const historyBars = this.chartData.getHistoryBars(
      this._windowHistoryRange || this.settings.range,
      symText, chartContext.instrument, chartContext.expiry, chartContext.strike, chartContext.optType
    ) || this.chartData.getHistoryBars(
      this.settings.range, symText, chartContext.instrument, chartContext.expiry, chartContext.strike, chartContext.optType
    );
    const commodityLivePrice = this._commodityLivePrice(chartContext);
    const livePriceReference = chartContext.instrument === 'MCX_FUT'
      ? commodityLivePrice
      : (lastTick && lastTick.p);
    const rawBars = this._normalizeCommodityHistoryBars(
      historyBars, chartContext, livePriceReference
    );
    const historyRange = this._windowHistoryRange || this.settings.range;
    const bars0 = rawBars && !['MCX_FUT', 'BENCHMARK'].includes(chartContext.instrument)
      && historyRange !== '1d' && historyRange !== 'all'
      ? rawBars.filter(b=>isIndianTradingTimestamp(b.t)) : rawBars;
    const latestHistoryPrice = bars0 && bars0.length
      ? Number(bars0[bars0.length - 1].c)
      : null;
    const livePriceRatio = livePriceReference > 0 && latestHistoryPrice > 0
      ? livePriceReference / latestHistoryPrice
      : null;
    const invalidCommodityLivePrice = chartContext.instrument === 'MCX_FUT'
      && livePriceRatio != null
      && (livePriceRatio < 0.5 || livePriceRatio > 2);
    const chartLivePrice = invalidCommodityLivePrice ? null : livePriceReference;

    // TradingView-style: a closed/non-trading market is never blank — it
    // keeps showing the last session's real candles, just without live
    // updates. So only bail out entirely when there's truly nothing to
    // draw at all: no live ticks AND no historical bars for the active
    // symbol/range (e.g. first paint before either has loaded yet).
    if(!lastTick && !(bars0 && bars0.length)){
      this._syncOrderPanel(null);
      const emptyCtx = canvas.getContext('2d');
      emptyCtx.clearRect(0,0,canvas.width,canvas.height);
      this._lastRenderedSeries = null;
      this._lastRenderedXScale = null;
      return;
    }

    if(lastTick) this._syncOrderPanel(lastTick);
    const watermarkEl = $i('pc-watermark');
    const symEl = $i('pc-ohlc-sym');
    const displayLabel = chartContext.instrument === 'OPT'
      ? `${symText} ${chartContext.strike} ${chartContext.optType}`
      : (symText || '—');
    if(watermarkEl) watermarkEl.textContent = displayLabel;
    if(symEl) symEl.textContent = displayLabel;

    let visible = this._visibleTicks().filter(t =>
      ['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(chartContext.instrument) || isIndianTradingTimestamp(t.t)
    );
    if(invalidCommodityLivePrice){
      visible = visible.filter(t => t.p >= latestHistoryPrice * 0.5
        && t.p <= latestHistoryPrice * 2);
    }
    if(!visible.length && !(bars0 && bars0.length)){
      const W0 = canvas.parentElement.clientWidth - 24, H0 = Math.max(320, canvas.parentElement.clientHeight);
      const ctx = sizeCanvasIfChanged(canvas, W0, H0);
      ctx.clearRect(0,0,W0,H0);
      this._lastRenderedSeries = null;
      this._lastRenderedXScale = null;
      this._renderOhlcReadout(null, null);
      return;
    }

    const cfg = PRICE_CHART_RANGES[this.settings.range] || PRICE_CHART_RANGES['5m'];
    const isDark = window.matchMedia('(prefers-color-scheme:dark)').matches;
    const C = {
      grid: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)',
      axisLbl: isDark ? '#6C757D' : '#868E96',
      line: this.settings.lineColor,
      lineGlow: isDark ? 'rgba(51,154,240,0.5)' : 'rgba(51,154,240,0.35)',
      up: this.settings.upColor,
      down: this.settings.downColor,
      sma: '#FFD43B',
      ema: '#B197FC',
      vwap: this.settings.vwapColor,
    };

    const W0 = canvas.parentElement.clientWidth - 24, H0 = Math.max(320, canvas.parentElement.clientHeight);
    const ctx = sizeCanvasIfChanged(canvas, W0, H0);
    const W = W0, H = H0;
    // Kept identical to chart-renderer.js's own PAD (see its comment) —
    // this copy drives hoverIdx/xScale for hit-testing, so it must match
    // the actual plotted layout or the crosshair/OHLC readout will
    // silently point at the wrong candle.
    const PAD = { l: 12, r: 62, t: 12, b: 22 };
    const PW = W - PAD.l - PAD.r, PH = H - PAD.t - PAD.b;

    let series, values;
    const bars = bars0;
    const _now = Date.now();
    // Last real data point across both ticks and bars — this, not
    // Date.now(), anchors the window's right edge. During live trading
    // hours the two are ~identical (ticks stream in continuously) so
    // nothing changes. Outside trading hours — after close, weekend,
    // holiday — Date.now() keeps moving while the data doesn't, which
    // used to pin the window's end to the current (empty) moment and
    // squeeze the actual last session's candles into a sliver on the far
    // left with a big dead gap stretching out to "now". Anchoring to the
    // last real tick/bar instead means the chart always shows the last
    // session's data as its own right-hand edge, same as any real
    // trading platform's after-hours/holiday view.
    const lastTickT = visible.length ? visible[visible.length - 1].t : null;
    const lastBarT = (bars && bars.length) ? bars[bars.length - 1].t : null;
    const lastDataT = Math.max(lastTickT || 0, lastBarT || 0) || _now;
    // Bounds of data actually available for this range — earliest real bar,
    // or earliest tick if no bars have loaded yet. Zoom/pan are clamped to
    // this so you can't drag/scroll into empty space.
    const dataMinT = (bars && bars.length) ? bars[0].t : (visible.length ? visible[0].t : _now - 60000);
    const dataMaxT = lastDataT;

    // Restore the last named window; first-time users start at 1D + 1m.
    if(!this._defaultWindowApplied && this._zoomStart == null && this._zoomEnd == null){
      this._defaultWindowApplied = true;
      const savedWin = PRICE_CHART_WINDOWS.find(w => w.key === this.settings.windowKey);
      if(savedWin){
        this._windowHistoryRange=this.settings.range;
        if(savedWin.ms===Infinity){
          this._zoomStart=null;
          this._zoomEnd=null;
        }else if(savedWin.session && !['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(chartContext.instrument)){
          const session=indianSessionBounds(dataMaxT);
          this._zoomStart=session.start;
          this._zoomEnd=Math.min(dataMaxT,session.end);
        }else if(savedWin.session){
          this._zoomStart=dataMaxT-24*60*60*1000;
          this._zoomEnd=dataMaxT;
        }else{
          this._zoomStart=dataMaxT-savedWin.ms;
          this._zoomEnd=dataMaxT;
        }
        const winBar = document.getElementById('pc-win-bar');
        if(winBar){
          winBar.querySelectorAll('.pc-win-btn').forEach(x => x.classList.remove('pc-active'));
          const btn = winBar.querySelector(`[data-win="${savedWin.key}"]`);
          if(btn) btn.classList.add('pc-active');
        }
      }
    }
    const minSpan = Math.max(cfg.bucketMs * 5, 15000);
    if(this._zoomStart != null && this._zoomEnd != null && this._followLiveEdge && this._lastDataMaxT != null && dataMaxT > this._lastDataMaxT){
      const activeWin = PRICE_CHART_WINDOWS.find(w => w.key === this.settings.windowKey);
      if(activeWin && activeWin.session && !['MCX_FUT', 'CDS_FUT', 'BENCHMARK'].includes(chartContext.instrument)){
        if(dataMaxT > indianSessionBounds(this._zoomStart).end + 60000){
          this._zoomStart = indianSessionBounds(dataMaxT).start;
        }
        this._zoomEnd = dataMaxT;
      } else {
        const prevSpan = Math.max(minSpan, this._zoomEnd - this._zoomStart);
        this._zoomEnd = dataMaxT;
        this._zoomStart = dataMaxT - prevSpan;
      }
    }
    this._lastDataMaxT = dataMaxT;

    // Default (non-zoomed) window for the active range — same rolling-window
    // sizing as before zoom existed. 'all' defaults to the full data span;
    // finite ranges default to their own fixed window, but (unlike before)
    // can now be zoomed OUT past it up to dataMinT, since the backend
    // already fetches several days of real bars per range.
    const defaultStart = cfg.ms === Infinity ? dataMinT : Math.max(dataMinT, dataMaxT - cfg.ms);
    const defaultEnd = dataMaxT;

    // Zoom override from wheel/drag, clamped to data bounds + minSpan.
    let windowStart = defaultStart, windowEnd = defaultEnd;
    if(this._zoomStart != null && this._zoomEnd != null){
      windowStart = Math.max(dataMinT, Math.min(this._zoomStart, dataMaxT - minSpan));
      windowEnd = Math.min(dataMaxT, Math.max(this._zoomEnd, windowStart + minSpan));
    }
    const span = Math.max(1, windowEnd - windowStart);

    const _fieldKey = ({o:'o',h:'h',l:'l',c:'c'})[this.settings.ohlcField] || 'c';

    if(bars && bars.length){
      // Real SmartAPI bars for this range. Splice in any live ticks newer
      // than the last bar as one extra forming candle, so the chart stays
      // real-time instead of freezing at the last historical bar until the
      // next full re-hydrate.
      const merged = this.chartData.mergeLiveBars(bars, visible, cfg.bucketMs, windowStart, windowEnd);
      if(merged){
        if(this.settings.type === 'candle'){
          series = merged;
        } else {
          // Line mode reads t.p per point — alias the selected OHLC field
          // (open/high/low/close) onto .p rather than rewriting the
          // line-draw path below.
          series = merged.map(c => ({
            t: c.t, p: c[_fieldKey], vw: c.vw ?? null, v: c.v,
            o: c.o, h: c.h, l: c.l, c: c.c,
          }));
        }
        values = merged.map(c=>c[_fieldKey]);
      }
    } else if(this.settings.type === 'candle'){
      // bucketMs is now a real, fixed candle period (60s minimum across
      // every range) — always well above the feed's ~5-6s tick gap, so
      // there's no more need to float the bucket width off the median
      // tick interval the way the old density-based ranges required.
      series = this._aggregateCandles(visible.filter(tk => tk.t >= windowStart && tk.t <= windowEnd), cfg.bucketMs);
      values = series.map(c=>c.c);
    } else {
      series = visible.filter(tk => tk.t >= windowStart && tk.t <= windowEnd);
      values = series.map(t=>t.p);
    }
    let rejectedCommodityPoints = 0;
    const commodityPointReference = invalidCommodityLivePrice
      ? latestHistoryPrice
      : livePriceReference;
    if(chartContext.instrument === 'MCX_FUT' && commodityPointReference > 0){
      const keptSeries = [];
      const keptValues = [];
      series.forEach((point, index) => {
        if(this._isCommodityPointNearLivePrice(
          point, commodityPointReference, this.settings.type === 'candle'
        )){
          keptSeries.push(point);
          keptValues.push(values[index]);
        } else {
          rejectedCommodityPoints += 1;
        }
      });
      series = keptSeries;
      values = keptValues;
    }
    const historyWarning = $i('pc-history-warning');
    if(historyWarning){
      const currencyHistoryUnavailable = chartContext.instrument === 'CDS_FUT';
      historyWarning.hidden = rejectedCommodityPoints === 0 && !invalidCommodityLivePrice
        && !currencyHistoryUnavailable;
      const pointType = this.settings.type === 'candle' ? 'candle' : 'point';
      const warnings = [];
      if(currencyHistoryUnavailable){
        warnings.push('Currency history is unavailable; this chart shows quotes collected during the current session.');
      }
      if(rejectedCommodityPoints){
        const referenceLabel = invalidCommodityLivePrice ? 'latest history close' : 'live price';
        warnings.push(`Ignored ${rejectedCommodityPoints} MCX ${pointType}${rejectedCommodityPoints === 1 ? '' : 's'} outside 0.1×–10× of the ${referenceLabel}. Verify the history data.`);
      }
      if(invalidCommodityLivePrice){
        warnings.push(`Ignored live MCX quote ${livePriceReference.toLocaleString('en-IN')} because it differs sharply from the latest history close ${latestHistoryPrice.toLocaleString('en-IN')}.`);
      }
      historyWarning.textContent = warnings.join(' ');
    }
    if(chartContext.instrument !== 'CDS_FUT'){
      const sessionOffset = chartContext.instrument === 'BENCHMARK' ? 0 : INDIA_UTC_OFFSET_MS;
      series = this._applySessionVwap(series, sessionOffset);
    } else {
      this._lastVwapEstimated = false;
    }
    if(!series.length) return;

    // ── OHLC readout ── defaults to the whole visible window's O/H/L and
    // the latest close; overridden by whichever candle/point the crosshair
    // is nearest to while hovering. hoverIdx is resolved properly once
    // xScale exists further down — this first pass just seeds "no hover"
    // so a mouseleave (this._hover === null) always falls back cleanly.
    let hoverIdx = -1;

    // Y-axis is fit to the ENTIRE visible window (all currently-plotted
    // series/values), matching how real charting platforms auto-scale —
    // so a full day's price move (or whatever span the active window
    // covers) always fits on screen instead of the earlier part of the
    // move clipping off the top/bottom.
    const extentNums = (
      this.settings.type==='candle'
        ? series.flatMap(c => [c.l, c.h])
        : values
    ).map(Number).filter(Number.isFinite);
    const yMin = extentNums.length ? Math.min(...extentNums) : 0;
    const yMax = extentNums.length ? Math.max(...extentNums) : 1;
    const padY = (yMax - yMin) * 0.1 || Math.max(Math.abs(yMax) * 0.005, 0.05);
    const y0 = yMin - padY, y1 = yMax + padY;

    // Cache time map to avoid rebuilding on every render
    const seriesHash = series.length + ':' + series[0]?.t + ':' + series[series.length-1]?.t + ':' + windowStart + ':' + windowEnd;
    let tmap = this._renderCache.tmap;
    if(!tmap || this._renderCache.seriesHash !== seriesHash || this._renderCache.range !== this.settings.range){
      tmap = this.chartRenderer.buildSeriesTimeMap(series, windowStart, windowEnd, cfg.bucketMs);
      this._renderCache.tmap = tmap;
      this._renderCache.seriesHash = seriesHash;
      this._renderCache.range = this.settings.range;
    }
    const vWindowStart = tmap.toVirtual(windowStart);
    const vWindowEnd = tmap.toVirtual(windowEnd);
    const vSpan = Math.max(1, vWindowEnd - vWindowStart);

    const xScale = t => PAD.l + ((tmap.toVirtual(t) - vWindowStart) / vSpan) * PW;
    const yScale = v => PAD.t + PH - ((v - y0)/(y1 - y0)) * PH;

    // Use ChartRenderer for main rendering
    const zoomState = { windowStart, windowEnd, yZoomFactor: this._yZoomFactor || 1 };
    const dataBounds = {
      minT: dataMinT,
      maxT: dataMaxT,
      livePrice: chartLivePrice,
    };
    const renderResult = this.chartRenderer.render(canvas, series, values, this.settings, cfg, zoomState, dataBounds);
    const activeXScale = (renderResult && renderResult.xScale) || xScale;
    this._lastRenderedSeries = series;
    this._lastRenderedXScale = activeXScale;
    this._lastRenderCtx = this.chartRenderer.getLastRenderCtx();

    hoverIdx = series.length - 1;
    if(this._hover){
      let bestIdx = 0, bestDist = Infinity;
      for(let i = 0; i < series.length; i++){
        const d = Math.abs(activeXScale(series[i].t) - this._hover.x);
        if(d < bestDist){ bestDist = d; bestIdx = i; }
      }
      hoverIdx = bestIdx;
    }
    this._renderOhlcReadout(series[hoverIdx], hoverIdx);

    // Draw indicator overlays clipped to plot bounds
    let lastVwap = null;
    for(let i = series.length - 1; i >= 0; i--){
      if(series[i].vw != null){
        lastVwap = series[i].vw;
        break;
      }
    }
    if(renderResult){
      const rCtx = renderResult.ctx;
      rCtx.save();
      rCtx.beginPath();
      rCtx.rect(renderResult.PAD.l, renderResult.PAD.t, renderResult.PW, renderResult.PH);
      rCtx.clip();
      if(this.settings.smaPeriods.length){
        this.chartRenderer.drawOverlay(rCtx, series, values, this.settings.smaPeriods, C.sma, renderResult.xScale, renderResult.yScale, this.indicatorEngine.sma.bind(this.indicatorEngine));
      }
      if(this.settings.emaPeriods.length){
        this.chartRenderer.drawOverlay(rCtx, series, values, this.settings.emaPeriods, C.ema, renderResult.xScale, renderResult.yScale, this.indicatorEngine.ema.bind(this.indicatorEngine));
      }
      if(this.settings.showVwap){
        this.chartRenderer.drawVwap(rCtx, series, renderResult.xScale, renderResult.yScale, C.vwap);
      }
      rCtx.restore();
      const lastBar = series[series.length - 1];
      const barOpen = lastBar && (lastBar.o != null ? lastBar.o : lastBar.p);
      const barClose = lastBar && (lastBar.c != null ? lastBar.c : lastBar.p);
      const liveUp = (barOpen != null && chartLivePrice != null)
        ? chartLivePrice >= barOpen
        : (barOpen != null && barClose != null ? barClose >= barOpen : true);
      const markerColor = liveUp ? (this.settings.upColor || '#26A69A') : (this.settings.downColor || '#EF5350');
      this.chartRenderer.drawLastPriceMarker(
        renderResult,
        chartLivePrice,
        this._formatCandleCountdown(),
        markerColor,
      );
      this.chartRenderer.drawAnnotations(
        renderResult,
        this._getDrawings(),
        this._draftDrawing,
        (this._activeTool !== 'pan' || this._draftDrawing) ? this._hover : null,
        this._activeTool,
      );
      this._renderHoverOverlay();
    }
    this._updateCandleTimerDisplay();
    const footnote = document.getElementById('pc-vwap-footnote');
    if(footnote){
      footnote.textContent = lastVwap != null
        ? `${this._lastVwapEstimated ? 'VWAP (OHLCV est.)' : 'VWAP'} ${lastVwap.toLocaleString('en-IN', {maximumFractionDigits: Math.abs(lastVwap) < 20 ? 3 : 2})}`
        : 'VWAP unavailable — volume data is missing from the loaded candles.';
    }
  }
}

const priceChart = new PriceChartEngine();
window.priceChart = priceChart;
