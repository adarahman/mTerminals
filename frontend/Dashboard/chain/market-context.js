// Market context: index ticker, symbol/source selection and expiry state.
// Loaded after chain-helpers.js and before the chain view/controller files.

const COMMODITY_SYMBOLS = [
  'ALUMINIUM', 'COPPER', 'CRUDEOIL', 'GOLD', 'GOLDM',
  'LEAD', 'NATURALGAS', 'SILVER', 'SILVERM', 'ZINC',
];
// Currency derivatives listed on NSE CDS. The dashboard's shared symbol
// feed can resolve these through the active broker just like other contracts.
const CURRENCY_SYMBOLS = ['USDINR', 'EURINR', 'GBPINR', 'JPYINR'];
const DASHBOARD_MODE_STORAGE_KEY = 'dashboard.instrumentMode';
const COMMODITY_SYMBOL_STORAGE_KEY = 'dashboard.commoditySymbol';
const COMMODITY_TICKER_STORAGE_KEY = 'dashboard.globalCommodityTickerPins';
const DATA_SOURCE_STORAGE_KEY = 'dashboard.dataSource';
let _indexTickerPage = 0;
let _indexTickerContext = '';
let savedInstrumentMode = 'equity';
let savedCommoditySymbol = 'CRUDEOIL';
try {
  const storedMode = localStorage.getItem(DASHBOARD_MODE_STORAGE_KEY);
  if (storedMode === 'commodity') savedInstrumentMode = 'commodity';
  if (storedMode === 'currency') savedInstrumentMode = 'currency';
  if (storedMode === 'stock') savedInstrumentMode = 'stock';
  const storedStock = String(localStorage.getItem('dashboard.cashEquitySymbol') || '').trim().toUpperCase();
  window.stockActiveSymbol = storedStock || 'RELIANCE';
  const storedCurrency = String(localStorage.getItem('dashboard.currencySymbol') || '').toUpperCase();
  if (CURRENCY_SYMBOLS.includes(storedCurrency)) window.currencyActiveSymbol = storedCurrency;
  const savedSymbol = String(localStorage.getItem(COMMODITY_SYMBOL_STORAGE_KEY) || '').toUpperCase();
  if (COMMODITY_SYMBOLS.includes(savedSymbol)) savedCommoditySymbol = savedSymbol;
} catch (_) {}
window.dashboardInstrumentMode = savedInstrumentMode;
window.commodityActiveSymbol = savedCommoditySymbol;

function getCommodityTickerPins() {
  let pins = ['WTI', 'BRENT'];
  try {
    const saved = JSON.parse(localStorage.getItem(COMMODITY_TICKER_STORAGE_KEY) || 'null');
    if (Array.isArray(saved)) {
      pins = saved.map(value => String(value || '').toUpperCase())
        .filter(value => COMMODITY_BENCHMARK_KEYS.includes(value)).slice(0, 2);
    }
  } catch (_) {}
  while (pins.length < 2) {
    const next = COMMODITY_BENCHMARK_KEYS.find(value => !pins.includes(value));
    if (!next) break;
    pins.push(next);
  }
  return pins;
}

function setCommodityTickerPin(slot, symbol) {
  const index = Number(slot);
  const next = String(symbol || '').toUpperCase();
  if (![0, 1].includes(index) || !COMMODITY_BENCHMARK_KEYS.includes(next)) return;
  const pins = getCommodityTickerPins();
  const other = 1 - index;
  if (pins[other] === next) pins[other] = pins[index];
  pins[index] = next;
  try { localStorage.setItem(COMMODITY_TICKER_STORAGE_KEY, JSON.stringify(pins)); } catch (_) {}
  const ticker = document.getElementById('index-ticker-bar');
  if (ticker) {
    const fresh = renderIndexTicker(window.AppState?.wsState || {});
    ticker.innerHTML = fresh.slice(fresh.indexOf('>') + 1, fresh.lastIndexOf('</div>'));
  }
}
window.getCommodityTickerPins = getCommodityTickerPins;
window.setCommodityTickerPin = setCommodityTickerPin;

function persistCommoditySymbol(symbol) {
  const normalized = String(symbol || '').toUpperCase();
  if (!COMMODITY_SYMBOLS.includes(normalized)) return;
  window.commodityActiveSymbol = normalized;
  try { localStorage.setItem(COMMODITY_SYMBOL_STORAGE_KEY, normalized); } catch (_) {}
}

function isFuturesReferenceVisible(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const minute = Number(parts.find(part => part.type === 'minute')?.value);
  return hour < 15 || (hour === 15 && minute < 15);
}

function isUsDaylightSavingTime(now = new Date()) {
  const dt = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(dt.getTime())) return false;
  const nyEpochMinute = (target) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(target);
    const part = (type) => Number(parts.find(p => p.type === type)?.value);
    return Math.round(Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) / 60000);
  };
  const jan1 = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1, 12, 0));
  const nowUtcMinute = Math.floor(dt.getTime() / 60000);
  const janUtcMinute = Math.floor(jan1.getTime() / 60000);
  return (nyEpochMinute(dt) - nowUtcMinute) > (nyEpochMinute(jan1) - janUtcMinute);
}

function getCommodityMarketHours(now = new Date()) {
  const isSummer = isUsDaylightSavingTime(now);
  return {
    open: '09:00',
    close: isSummer ? '23:30' : '23:55',
    openMinutes: 9 * 60,
    closeMinutes: isSummer ? (23 * 60 + 30) : (23 * 60 + 55),
    season: isSummer ? 'summer' : 'winter',
  };
}

function getCommodityMarketCloseLabel(now = new Date()) {
  return getCommodityMarketHours(now).close;
}

function getCommodityIntradayExitTime(now = new Date()) {
  return isUsDaylightSavingTime(now) ? '23:15' : '23:40';
}

function getCommodityMarketSession(now = new Date()) {
  const dt = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(dt.getTime())) return 'UNKNOWN';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(dt);
  const weekday = String(parts.find(part => part.type === 'weekday')?.value || '');
  if (weekday === 'Sat' || weekday === 'Sun') return 'MARKET_CLOSED';
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const minute = Number(parts.find(part => part.type === 'minute')?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 'UNKNOWN';
  const minuteOfDay = hour * 60 + minute;
  const { openMinutes, closeMinutes } = getCommodityMarketHours(dt);
  return (minuteOfDay >= openMinutes && minuteOfDay <= closeMinutes)
    ? 'OPEN'
    : 'MARKET_CLOSED';
}

window.isUsDaylightSavingTime = isUsDaylightSavingTime;
window.getCommodityMarketHours = getCommodityMarketHours;
window.getCommodityMarketCloseLabel = getCommodityMarketCloseLabel;
window.getCommodityIntradayExitTime = getCommodityIntradayExitTime;
window.getCommodityMarketSession = getCommodityMarketSession;

// During the 15:20-15:30 IST CAS session, show the live CAS price in the same
// normal #topbar-spot slot where brokers display it — never in a separate box.
function resolveEquitySpotDisplay(d) {
  const mode = window.dashboardInstrumentMode || 'equity';
  const cas = d && d.casIndicative;
  const casValue = Number(cas && cas.value);
  const casActive = mode !== 'commodity'
    && mode !== 'currency'
    && Boolean(cas && cas.status === 'live')
    && Number.isFinite(casValue)
    && casValue > 0;
  if (!casActive) {
    return {
      spot: d ? d.spot : null,
      spotChange: d ? d.spotChange : null,
      spotChgPct: d ? d.spotChgPct : null,
      isCas: false,
      cas: null,
    };
  }
  const hasCasChange = cas.change !== null && cas.change !== undefined && Number.isFinite(Number(cas.change));
  const hasCasChgPct = cas.chgPct !== null && cas.chgPct !== undefined && Number.isFinite(Number(cas.chgPct));
  return {
    spot: casValue,
    spotChange: hasCasChange ? Number(cas.change) : (d ? d.spotChange : null),
    spotChgPct: hasCasChgPct ? Number(cas.chgPct) : (d ? d.spotChgPct : null),
    isCas: true,
    cas,
  };
}
window.resolveEquitySpotDisplay = resolveEquitySpotDisplay;

const HIDDEN_TICKER_INDEX_RE = /\bBANKEX\b|SENSEX\s*50/i;

function uniqueTickerIndices(indices) {
  const seen = new Set();
  return (Array.isArray(indices) ? indices : []).filter((idx) => {
    const sym = String(idx?.BackendSymbol || '').trim().toUpperCase();
    const disp = String(idx?.Symbol || '').trim().toUpperCase();
    const key = sym || disp;
    if (!key || HIDDEN_TICKER_INDEX_RE.test(sym) || HIDDEN_TICKER_INDEX_RE.test(disp) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function startIndexTickerMotion(ticker) {
  if (ticker.dataset.motionStarted) return;
  ticker.dataset.motionStarted = 'true';

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) return;

  let direction = 1;
  let previousTime = 0;
  const pixelsPerSecond = 8;

  const step = (time) => {
    if (!ticker.isConnected) return;
    if (window.innerWidth > 1100 && ticker.scrollWidth > ticker.clientWidth + 1) {
      if (!ticker.matches(':hover') && !ticker.contains(document.activeElement)) {
        if (previousTime) {
          const distance = ticker.scrollWidth - ticker.clientWidth;
          ticker.scrollLeft += direction * pixelsPerSecond * Math.min(time - previousTime, 64) / 1000;
          if (ticker.scrollLeft >= distance) {
            ticker.scrollLeft = distance;
            direction = -1;
          } else if (ticker.scrollLeft <= 0) {
            ticker.scrollLeft = 0;
            direction = 1;
          }
        }
      }
    }
    previousTime = time;
    requestAnimationFrame(step);
  };

  requestAnimationFrame(step);
}

const GLOBAL_BENCHMARK_SPECS = {
  WTI:    { sym: 'WTI',    label: 'WTI Crude Oil',   unit: 'USD',   decimals: 2, modalTitle: '📈 WTI Crude Oil (USD)' },
  BRENT:  { sym: 'BRENT',  label: 'Brent Crude Oil', unit: 'USD',   decimals: 2, modalTitle: '📈 Brent Crude Oil (USD)' },
  NATGAS: { sym: 'NATGAS', label: 'Natural Gas',     unit: 'USD',   decimals: 3, modalTitle: '📈 Natural Gas (USD)' },
  GOLD:   { sym: 'GOLD',   label: 'Gold',            unit: 'USD',   decimals: 2, modalTitle: '📈 Gold (USD)' },
  SILVER: { sym: 'SILVER', label: 'Silver',          unit: 'USD',   decimals: 2, modalTitle: '📈 Silver (USD)' },
  DOW:    { sym: 'DOW',    label: 'Dow Jones',       unit: 'INDEX', decimals: 2, modalTitle: '📈 Dow Jones (DJIA)' },
  DJF:    { sym: 'DJF',    label: 'Dow Futures',     unit: 'INDEX', decimals: 2, modalTitle: '📈 Dow Jones Futures (US30 · ~24h)' },
  SPX:    { sym: 'SPX',    label: 'S&P 500',         unit: 'INDEX', decimals: 2, modalTitle: '📈 S&P 500' },
  NASDAQ: { sym: 'NASDAQ', label: 'Nasdaq',          unit: 'INDEX', decimals: 2, modalTitle: '📈 Nasdaq Composite' },
  DAX:    { sym: 'DAX',    label: 'DAX 40',          unit: 'INDEX', decimals: 2, modalTitle: '📈 DAX 40 (Germany)' },
  FTSE:   { sym: 'FTSE',   label: 'FTSE 100',        unit: 'INDEX', decimals: 2, modalTitle: '📈 FTSE 100 (UK)' },
  CAC:    { sym: 'CAC',    label: 'CAC 40',          unit: 'INDEX', decimals: 2, modalTitle: '📈 CAC 40 (France)' },
  SX5E:   { sym: 'SX5E',   label: 'EURO STOXX 50',   unit: 'INDEX', decimals: 2, modalTitle: '📈 EURO STOXX 50' },
  NIKKEI: { sym: 'NIKKEI', label: 'Nikkei 225',      unit: 'INDEX', decimals: 2, modalTitle: '📈 Nikkei 225 (Japan)' },
  HSI:    { sym: 'HSI',    label: 'Hang Seng',       unit: 'INDEX', decimals: 2, modalTitle: '📈 Hang Seng (Hong Kong)' },
  DXY:    { sym: 'DXY',    label: 'Dollar Index',    unit: 'DXY',   decimals: 2, modalTitle: '📈 US Dollar Index (DXY)' },
  USDINR: { sym: 'USDINR', label: 'USD/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 USD/INR Spot Rate' },
  EURINR: { sym: 'EURINR', label: 'EUR/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 EUR/INR Spot Rate' },
  GBPINR: { sym: 'GBPINR', label: 'GBP/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 GBP/INR Spot Rate' },
  JPYINR: { sym: 'JPYINR', label: 'JPY/INR Spot',    unit: 'INR',   decimals: 4, modalTitle: '📈 JPY/INR Spot Rate' },
  AUDINR: { sym: 'AUDINR', label: 'AUD/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 AUD/INR Spot Rate' },
  CADINR: { sym: 'CADINR', label: 'CAD/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 CAD/INR Spot Rate' },
  CHFINR: { sym: 'CHFINR', label: 'CHF/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 CHF/INR Spot Rate' },
  SGDINR: { sym: 'SGDINR', label: 'SGD/INR Spot',    unit: 'INR',   decimals: 2, modalTitle: '📈 SGD/INR Spot Rate' },
};
const COMMODITY_BENCHMARK_KEYS = ['WTI', 'BRENT', 'NATGAS', 'GOLD', 'SILVER'];
const WORLD_INDEX_KEYS = ['DOW', 'DJF', 'SPX', 'NASDAQ', 'DAX', 'FTSE', 'CAC', 'SX5E', 'NIKKEI', 'HSI'];
const FX_BENCHMARK_KEYS = ['DXY', 'USDINR', 'EURINR', 'GBPINR', 'JPYINR', 'AUDINR', 'CADINR', 'CHFINR', 'SGDINR'];
const ALL_BENCHMARK_KEYS = COMMODITY_BENCHMARK_KEYS.concat(WORLD_INDEX_KEYS, FX_BENCHMARK_KEYS);
const BENCHMARK_PIN_CONFIG = {
  world: { keys: WORLD_INDEX_KEYS, storageKey: 'dashboard.worldIndexPin', fallback: WORLD_INDEX_KEYS[0] },
  fx:    { keys: FX_BENCHMARK_KEYS, storageKey: 'dashboard.fxBenchmarkPin', fallback: 'USDINR' },
};
const _benchmarkPinMemory = window.__benchmarkPinState || (window.__benchmarkPinState = {});

function getBenchmarkPin(scope = 'world') {
  const cfg = BENCHMARK_PIN_CONFIG[scope] || BENCHMARK_PIN_CONFIG.world;
  const normalizedScope = scope === 'fx' ? 'fx' : 'world';
  if (_benchmarkPinMemory[normalizedScope] && cfg.keys.includes(_benchmarkPinMemory[normalizedScope])) {
    return _benchmarkPinMemory[normalizedScope];
  }
  let stored = cfg.fallback;
  try {
    if (typeof localStorage !== 'undefined') {
      const candidate = String(localStorage.getItem(cfg.storageKey) || '').toUpperCase();
      if (cfg.keys.includes(candidate)) stored = candidate;
    }
  } catch (_) {}
  _benchmarkPinMemory[normalizedScope] = stored;
  return stored;
}

function setBenchmarkPin(scope = 'world', value = '') {
  const cfg = BENCHMARK_PIN_CONFIG[scope] || BENCHMARK_PIN_CONFIG.world;
  const normalizedScope = scope === 'fx' ? 'fx' : 'world';
  const candidate = String(value || '').trim().toUpperCase();
  const next = cfg.keys.includes(candidate) ? candidate : cfg.fallback;
  _benchmarkPinMemory[normalizedScope] = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(cfg.storageKey, next);
    }
  } catch (_) {}

  const ticker = document.getElementById('index-ticker-bar');
  if (ticker) {
    const fresh = renderIndexTicker(window.AppState?.wsState || {});
    const start = fresh.indexOf('>') + 1;
    ticker.innerHTML = fresh.slice(start, fresh.lastIndexOf('</div>'));
  }
}

function getWorldIndexPin() { return getBenchmarkPin('world'); }
function setWorldIndexPin(value) { setBenchmarkPin('world', value); }
function getFxBenchmarkPin() { return getBenchmarkPin('fx'); }
function setFxBenchmarkPin(value) { setBenchmarkPin('fx', value); }

function formatBenchmarkPrice(key, value, { compactIndex = false } = {}) {
  const spec = GLOBAL_BENCHMARK_SPECS[key];
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n) || n <= 0) return '—';
  const isIndex = spec?.unit === 'INDEX' || spec?.unit === 'DXY';
  const decimals = spec?.unit === 'INDEX' && compactIndex ? 0 : (spec ? spec.decimals : 2);
  const formatted = n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (spec?.unit === 'INR') return `₹${formatted}`;
  return isIndex ? formatted : `$${formatted}`;
}

function benchmarkSourceLabel(quote) {
  if (!quote) return '';
  if (quote.feed === 'TradingView Chart') {
    return `TradingView Chart (${quote.source || 'TVC'} · real-time)`;
  }
  if (quote.feed === 'TradingView CFD') {
    return `TradingView CFD (${quote.source === 'streaming' ? 'real-time' : quote.source || 'live'})`;
  }
  if (quote.feed === 'OilPriceAPI') {
    return `OilPriceAPI${quote.source ? ` · ${quote.source}` : ''} (delayed ~15m)`;
  }
  return 'Yahoo Finance (delayed ~10m)';
}

function formatBenchmarkPillState(key, quote) {
  const spec = GLOBAL_BENCHMARK_SPECS[key] || { sym: key, label: key, unit: 'USD', decimals: 2 };
  const price = quote && Number(quote.price);
  if (!Number.isFinite(price) || price <= 0) {
    return {
      priceText: '—',
      changeText: '—',
      changeClass: 'idx-pill-chg na',
      title: `${spec.label} — benchmark unavailable`,
    };
  }
  const dayChange = Number(quote.change);
  const dayPct = Number(quote.change_pct);
  const hasChange = Number.isFinite(dayChange) && Number.isFinite(dayPct);
  const asOf = quote.as_of
    ? new Date(quote.as_of).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit',
    })
    : '';
  const fullPrice = formatBenchmarkPrice(key, price, { compactIndex: false });
  const decimals = spec.decimals ?? 2;
  const title = `${spec.label} reference (${benchmarkSourceLabel(quote)}) — ${fullPrice}`
    + (hasChange ? ` · ${dayChange >= 0 ? '+' : ''}${dayChange.toFixed(decimals)} (${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%)` : '')
    + (asOf ? ` · as of ${asOf} IST` : '');
  return {
    priceText: formatBenchmarkPrice(key, price, { compactIndex: true }),
    changeText: hasChange ? `${dayPct >= 0 ? '▲' : '▼'}${Math.abs(dayPct).toFixed(2)}%` : '—',
    changeClass: `idx-pill-chg ${hasChange ? (dayPct >= 0 ? 'up' : 'down') : 'na'}`,
    title,
  };
}

function renderGlobalBenchmarkPills(keys, benchmarks = {}, idPrefix = '') {
  return (Array.isArray(keys) ? keys : []).map((key) => {
    const spec = GLOBAL_BENCHMARK_SPECS[key];
    if (!spec) return '';
    const state = formatBenchmarkPillState(key, benchmarks[key]);
    const lower = key.toLowerCase();
    const valId = idPrefix ? ` id="${escapeHtml(idPrefix)}-${lower}-val"` : '';
    const chgId = idPrefix ? ` id="${escapeHtml(idPrefix)}-${lower}-chg"` : '';
    return `<button type="button" class="idx-pill idx-pill-benchmark" data-benchmark="${escapeHtml(key)}" onclick="openBenchmarkChartModal('${escapeHtml(key)}')" title="${escapeHtml(state.title)}">
      <span class="idx-pill-sym">${escapeHtml(spec.sym)}</span>
      <span class="idx-pill-val"${valId}>${escapeHtml(state.priceText)}</span>
      <span class="${state.changeClass}"${chgId}>${escapeHtml(state.changeText)}</span>
    </button>`;
  }).join('');
}

function applyGlobalBenchmarksToTicker(ticker, benchmarks = {}) {
  if (!ticker) return;
  ticker.querySelectorAll('[data-benchmark]').forEach((pill) => {
    const key = pill.dataset.benchmark;
    if (!key) return;
    const state = formatBenchmarkPillState(key, benchmarks[key]);
    const valueEl = pill.querySelector('.idx-pill-val');
    const changeEl = pill.querySelector('.idx-pill-chg');
    if (valueEl) valueEl.textContent = state.priceText;
    if (changeEl) {
      changeEl.className = state.changeClass;
      changeEl.textContent = state.changeText;
    }
    pill.title = state.title;
  });
}

function renderPinnedBenchmarkControl(scope, benchmarks = {}, idPrefix = '', ariaLabel = '', title = '') {
  const cfg = BENCHMARK_PIN_CONFIG[scope] || BENCHMARK_PIN_CONFIG.world;
  const normalizedScope = scope === 'fx' ? 'fx' : 'world';
  const selected = getBenchmarkPin(normalizedScope);
  const pillHtml = renderGlobalBenchmarkPills([selected], benchmarks, idPrefix);
  const optionHtml = cfg.keys.map((key) => {
    const spec = GLOBAL_BENCHMARK_SPECS[key];
    return `<option value="${escapeHtml(key)}"${key === selected ? ' selected' : ''}>${escapeHtml(spec.label)} (${escapeHtml(spec.sym)})</option>`;
  }).join('');
  return `<span class="world-index-control">${pillHtml}<select class="ticker-pin-select" data-pin-scope="${normalizedScope}" aria-label="${escapeHtml(ariaLabel)}" title="${escapeHtml(title)}" onchange="setBenchmarkPin('${normalizedScope}', this.value)">${optionHtml}</select></span>`;
}

const NSE_INDEX_SPECS = {
  NIFTY:      { sym: 'NIFTY',      label: 'Nifty 50' },
  BANKNIFTY:  { sym: 'BANKNIFTY',  label: 'Bank Nifty' },
  FINNIFTY:   { sym: 'FINNIFTY',   label: 'Fin Nifty' },
  MIDCPNIFTY: { sym: 'MIDCPNIFTY', label: 'Midcap Nifty' },
  SENSEX:     { sym: 'SENSEX',     label: 'BSE Sensex' },
};
const NSE_INDEX_KEYS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
const NSE_INDEX_PIN_STORAGE_KEY = 'dashboard.nseIndexPin';

function isSensexIndex(idx) {
  const sym = String(idx?.BackendSymbol || idx?.Symbol || '').trim().toUpperCase();
  return sym === 'SENSEX';
}

function getNseIndexCandidates(indices = [], active = 'NIFTY') {
  const keys = [];
  const seen = new Set();
  const addKey = (raw) => {
    const key = String(raw || '').trim().toUpperCase();
    if (!key || key === 'VIX' || key === 'INDIA VIX' || seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };
  NSE_INDEX_KEYS.forEach(addKey);
  (Array.isArray(indices) ? indices : []).forEach((idx) => {
    addKey(idx?.BackendSymbol || idx?.Symbol);
  });
  return keys;
}

function getNseIndexPin(active = 'NIFTY', indices = []) {
  const candidates = getNseIndexCandidates(indices, active);
  let stored = _benchmarkPinMemory.nse;
  if (!stored) {
    try {
      if (typeof localStorage !== 'undefined') {
        stored = String(localStorage.getItem(NSE_INDEX_PIN_STORAGE_KEY) || '').toUpperCase();
      }
    } catch (_) {}
  }
  if (stored && candidates.includes(stored)) {
    _benchmarkPinMemory.nse = stored;
    return stored;
  }
  if (candidates.includes('BANKNIFTY')) return 'BANKNIFTY';
  return candidates[0] || 'BANKNIFTY';
}

function setNseIndexPin(value = '') {
  const candidate = String(value || '').trim().toUpperCase();
  if (!candidate) return;
  _benchmarkPinMemory.nse = candidate;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NSE_INDEX_PIN_STORAGE_KEY, candidate);
    }
  } catch (_) {}

  const ticker = document.getElementById('index-ticker-bar');
  if (ticker) {
    const fresh = renderIndexTicker(window.AppState?.wsState || {});
    const start = fresh.indexOf('>') + 1;
    ticker.innerHTML = fresh.slice(start, fresh.lastIndexOf('</div>'));
  }
}

function renderIndianIndexPill(idx, fallbackKey = '') {
  const rawBackend = String(idx?.BackendSymbol || idx?.Symbol || fallbackKey || '').trim();
  const rawDisplay = String(idx?.Symbol || NSE_INDEX_SPECS[rawBackend.toUpperCase()]?.sym || rawBackend).trim();
  const backendSymbol = escapeHtml(rawBackend);
  const displayName = escapeHtml(rawDisplay);
  const rawPrice = idx ? Number(idx['Last Price']) : NaN;
  const hasPrice = Number.isFinite(rawPrice) && rawPrice > 0;
  const pChange = hasPrice ? (parseFloat(idx['% Change']) || 0) : 0;
  const up = pChange >= 0;
  const priceText = hasPrice ? fmtI(idx['Last Price']) : '—';
  const changeClass = hasPrice ? `idx-pill-chg ${up ? 'up' : 'down'}` : 'idx-pill-chg na';
  const changeText = hasPrice ? `${up ? '▲' : '▼'}${Math.abs(pChange).toFixed(2)}%` : '—';
  return `<button type="button" class="idx-pill" data-index-symbol="${backendSymbol}" data-index-price="${hasPrice ? rawPrice : 0}" data-change-pct="${pChange}" onclick="openEquityTickerChart(this.dataset.indexSymbol, Number(this.dataset.indexPrice), Number(this.dataset.changePct))" title="Open ${displayName} live chart">
    <span class="idx-pill-sym">${displayName}</span>
    <span class="idx-pill-val">${priceText}</span>
    <span class="${changeClass}">${changeText}</span>
  </button>`;
}

function renderNseIndexControl(indices = [], active = 'NIFTY') {
  const candidates = getNseIndexCandidates(indices, active);
  const selected = getNseIndexPin(active, indices);
  const byKey = new Map();
  (Array.isArray(indices) ? indices : []).forEach((idx) => {
    const key = String(idx?.BackendSymbol || idx?.Symbol || '').trim().toUpperCase();
    if (key && !byKey.has(key)) byKey.set(key, idx);
  });
  const selectedIdx = byKey.get(selected) || { BackendSymbol: selected, Symbol: selected };
  const pillHtml = renderIndianIndexPill(selectedIdx, selected);
  const optionHtml = candidates.map((key) => {
    const spec = NSE_INDEX_SPECS[key];
    const row = byKey.get(key);
    const label = spec ? `${spec.label} (${spec.sym})` : String(row?.Symbol || key);
    return `<option value="${escapeHtml(key)}"${key === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
  return `<span class="world-index-control">${pillHtml}<select class="ticker-pin-select" data-pin-scope="nse" aria-label="Select NSE market index" title="Select NSE index to display" onchange="setNseIndexPin(this.value)">${optionHtml}</select></span>`;
}

function renderWorldIndexControl(benchmarks = {}, idPrefix = '') {
  return renderPinnedBenchmarkControl('world', benchmarks, idPrefix, 'Select world market index', 'Select world index to display');
}

function renderFxBenchmarkControl(benchmarks = {}, idPrefix = '') {
  return renderPinnedBenchmarkControl('fx', benchmarks, idPrefix, 'Select Dollar Index or INR spot rate', 'Select Dollar Index or INR currency spot rate');
}

function renderCommodityTickerPins(benchmarks = {}) {
  return getCommodityTickerPins().map((symbol, slot) => renderCommodityTickerPin(symbol, slot, benchmarks));
}

function renderCommodityTickerPin(symbol, slot, benchmarks = {}) {
  const options = COMMODITY_BENCHMARK_KEYS.map(option => `<option value="${escapeHtml(option)}"${option === symbol ? ' selected' : ''}>${escapeHtml(GLOBAL_BENCHMARK_SPECS[option]?.label || option)}</option>`).join('');
  const pill = renderGlobalBenchmarkPills([symbol], benchmarks, `commodity-pin-${slot}`);
  return `<span class="world-index-control commodity-instrument-control">
    ${pill}
    <select class="ticker-pin-select commodity-pin-select" data-commodity-slot="${slot}" aria-label="Select global commodity ticker ${slot + 1}" title="Choose global commodity reference ${slot + 1}" onchange="setCommodityTickerPin(${slot},this.value)">${options}</select>
  </span>`;
}

function getSharedMarketTickerLayout(d = {}) {
  const indices = uniqueTickerIndices(d.allIndices);
  const active = String(d.symbol || window.commodityActiveSymbol || 'NIFTY').trim().toUpperCase();
  const selectedNse = getNseIndexPin(active, indices);
  const sensexIdx = selectedNse === 'SENSEX' ? null : indices.find(idx => isSensexIndex(idx)
    && String(idx.BackendSymbol || idx.Symbol || '').trim().toUpperCase() !== active);
  const commodityPins = getCommodityTickerPins();
  const sensex = sensexIdx ? {
    key: `IDX:${sensexIdx.BackendSymbol || sensexIdx.Symbol}`,
    render: () => renderIndianIndexPill(sensexIdx, 'SENSEX'),
  } : null;
  const nse = { key: `IDX:${selectedNse}`, render: () => renderNseIndexControl(indices, active) };
  const world = { key: `BM:${getWorldIndexPin()}`, render: benchmarks => renderWorldIndexControl(benchmarks, 'shared-benchmark') };
  const fx = { key: `BM:${getFxBenchmarkPin()}`, render: benchmarks => renderFxBenchmarkControl(benchmarks, 'shared-fx') };
  const commodities = commodityPins.map((symbol, slot) => ({
    key: `BM:${symbol}`,
    render: benchmarks => renderCommodityTickerPin(symbol, slot, benchmarks),
  }));
  const mode = d.instrumentMode || window.dashboardInstrumentMode || 'equity';
  const context = `${mode}|${active}`;
  if (context !== _indexTickerContext) {
    _indexTickerContext = context;
    _indexTickerPage = 0;
  }

  if (mode === 'commodity') return [...commodities, nse, ...(sensex ? [sensex] : []), world, fx];
  if (mode === 'currency') return [fx, nse, ...(sensex ? [sensex] : []), world, ...commodities];
  return [nse, ...(sensex ? [sensex] : []), world, fx, ...commodities];
}

function getSharedMarketTickerItems(d = {}, benchmarks = {}) {
  return getSharedMarketTickerLayout(d).map(item => ({
    key: item.key,
    html: item.render(benchmarks),
  }));
}

function renderTickerPages(items) {
  const pages = [];
  for (let i = 0; i < items.length; i += 2) pages.push(items.slice(i, i + 2));
  const pageCount = Math.max(1, pages.length);
  _indexTickerPage = Math.min(_indexTickerPage, pageCount - 1);
  return `<button type="button" class="ticker-page-btn" aria-label="Previous tickers" title="Previous tickers" onclick="shiftIndexTickerPage(-1)"${pageCount < 2 ? ' disabled' : ''}>‹</button><div class="ticker-pages">${pages.map((page, index) => `<span class="ticker-page" data-ticker-page="${index}"${index === _indexTickerPage ? '' : ' hidden'}>${page.map(item => `<span class="ticker-page-item">${item}</span>`).join('')}</span>`).join('')}</div><span class="ticker-page-count" aria-live="polite">${_indexTickerPage + 1}/${pageCount}</span><button type="button" class="ticker-page-btn" aria-label="Next tickers" title="Next tickers" onclick="shiftIndexTickerPage(1)"${pageCount < 2 ? ' disabled' : ''}>›</button>`;
}

function shiftIndexTickerPage(direction) {
  const ticker = document.getElementById('index-ticker-bar');
  const pages = Array.from(ticker?.querySelectorAll('.ticker-page') || []);
  if (pages.length < 2) return;
  _indexTickerPage = (_indexTickerPage + Number(direction) + pages.length) % pages.length;
  pages.forEach((page, index) => { page.hidden = index !== _indexTickerPage; });
  const count = ticker.querySelector('.ticker-page-count');
  if (count) count.textContent = `${_indexTickerPage + 1}/${pages.length}`;
}
window.shiftIndexTickerPage = shiftIndexTickerPage;

function renderSharedMarketTickerControls(d = {}, benchmarks = {}) {
  return renderTickerPages(getSharedMarketTickerItems(d, benchmarks).map(item => item.html));
}

window.GLOBAL_BENCHMARK_SPECS = GLOBAL_BENCHMARK_SPECS;
window.COMMODITY_BENCHMARK_KEYS = COMMODITY_BENCHMARK_KEYS;
window.WORLD_INDEX_KEYS = WORLD_INDEX_KEYS;
window.FX_BENCHMARK_KEYS = FX_BENCHMARK_KEYS;
window.ALL_BENCHMARK_KEYS = ALL_BENCHMARK_KEYS;
window.getBenchmarkPin = getBenchmarkPin;
window.setBenchmarkPin = setBenchmarkPin;
window.NSE_INDEX_SPECS = NSE_INDEX_SPECS;
window.NSE_INDEX_KEYS = NSE_INDEX_KEYS;
window.getNseIndexPin = getNseIndexPin;
window.setNseIndexPin = setNseIndexPin;
window.getWorldIndexPin = getWorldIndexPin;
window.setWorldIndexPin = setWorldIndexPin;
window.getFxBenchmarkPin = getFxBenchmarkPin;
window.setFxBenchmarkPin = setFxBenchmarkPin;
window.formatBenchmarkPrice = formatBenchmarkPrice;
window.renderGlobalBenchmarkPills = renderGlobalBenchmarkPills;
window.renderWorldIndexControl = renderWorldIndexControl;
window.renderFxBenchmarkControl = renderFxBenchmarkControl;
window.applyGlobalBenchmarksToTicker = applyGlobalBenchmarksToTicker;

function renderIndexTicker(d) {
  if (!d) d = {};
  const latestBenchmarks = window._globalBenchmarks
    || (window.commodityPrices && window.commodityPrices.latestBenchmarks)
    || {};
  const sharedControls = renderSharedMarketTickerControls(d, latestBenchmarks);

  return `<div class="index-ticker" id="index-ticker-bar">${sharedControls}</div>`;
}

// Patch the frequently-changing quote values without replacing ticker buttons.
// A structural rebuild is reserved for an actual change to the available index
// set; routine quote ticks retain the same DOM nodes and cannot cancel a click.
function patchIndexTicker(d) {
  const ticker = document.getElementById('index-ticker-bar');
  if (!ticker) return;
  const active = String(d.symbol || 'NIFTY').trim().toUpperCase();
  const indices = uniqueTickerIndices(d.allIndices);
  const selectedNse = getNseIndexPin(active, indices);
  const selectedWorld = getWorldIndexPin();
  const selectedFx = getFxBenchmarkPin();
  const latestBenchmarks = window._globalBenchmarks
    || (window.commodityPrices && window.commodityPrices.latestBenchmarks);
  const expected = getSharedMarketTickerLayout(d).map(item => item.key);
  const existing = Array.from(ticker.querySelectorAll('[data-index-symbol],[data-benchmark]'))
    .map((el) => (el.dataset.indexSymbol ? `IDX:${el.dataset.indexSymbol}` : `BM:${el.dataset.benchmark}`));
  const selects = Array.from(ticker.querySelectorAll('.ticker-pin-select'));
  const selectBusy = selects.some((el) => typeof document !== 'undefined' && document.activeElement === el);
  const selectMismatch = selects.some((el) => {
    if (el.dataset.commoditySlot != null) return el.value !== getCommodityTickerPins()[Number(el.dataset.commoditySlot)];
    if (el.dataset.pinScope === 'fx') return el.value !== selectedFx;
    if (el.dataset.pinScope === 'nse') return el.value !== selectedNse;
    return el.value !== selectedWorld;
  });

  if (!selectBusy && (expected.join('|') !== existing.join('|') || selectMismatch)) {
    const fresh = renderIndexTicker(d);
    const start = fresh.indexOf('>') + 1;
    ticker.innerHTML = fresh.slice(start, fresh.lastIndexOf('</div>'));
  }

  const indexPills = Array.from(ticker.querySelectorAll('[data-index-symbol]'));
  indexPills.forEach((pill) => {
    const symbol = String(pill.dataset.indexSymbol || '').trim().toUpperCase();
    const idx = indices.find((item) => String(item.BackendSymbol || item.Symbol || '').trim().toUpperCase() === symbol);
    const value = pill.querySelector('.idx-pill-val');
    const change = pill.querySelector('.idx-pill-chg');
    const rawPrice = idx ? Number(idx['Last Price']) : NaN;
    const hasPrice = Number.isFinite(rawPrice) && rawPrice > 0;
    const pct = hasPrice ? (parseFloat(idx['% Change']) || 0) : 0;
    pill.dataset.indexPrice = String(hasPrice ? rawPrice : 0);
    pill.dataset.changePct = String(pct);
    if (value) {
      if (hasPrice) value.textContent = fmtI(idx['Last Price']);
      else value.textContent = '—';
    }
    if (change) {
      change.className = hasPrice ? ('idx-pill-chg ' + (pct >= 0 ? 'up' : 'down')) : 'idx-pill-chg na';
      change.textContent = hasPrice ? `${pct >= 0 ? '▲' : '▼'}${Math.abs(pct).toFixed(2)}%` : '—';
    }
  });
  if (latestBenchmarks) {
    applyGlobalBenchmarksToTicker(ticker, latestBenchmarks);
  }

  const chartModal = document.getElementById('price-chart-modal');
  const chartContext = window.priceChart?._getContext?.();
  if (chartModal?.classList.contains('open') && chartContext?.instrument === 'EQ') {
    const quote = indices.find(idx => String(idx.BackendSymbol || idx.Symbol || '') === chartContext.symbol);
    const price = Number(quote && quote['Last Price']);
    const changePct = Number(quote && quote['% Change']);
    if (price > 0) {
      window.priceChart.addTick(price, Date.now(), null, {
        symbol: chartContext.symbol, instrument: 'EQ', expiry: '',
      });
      if (typeof app !== 'undefined' && app.modal?.updateEquityTickerChartContext) {
        app.modal.updateEquityTickerChartContext(chartContext.symbol, price, changePct);
      }
    }
  }
}
// ── EXPIRY SELECT RE-PARENTING ──
// #expirySelect lives once in the static DOM (see #expiry-select-holder in
// DashboardPro.html) and is never rebuilt from an HTML string — every
// top-bar redraw (full rebuild or the lighter per-tick patch) creates a
// fresh #expiry-slot placeholder (its own dedicated pill, separate from
// DTE), and this just moves the *same* <select> node into it.
//
// BUG THIS FIXES: looking the select up via document.getElementById on
// every call breaks after the first move. Once the select is appended
// into the top-bar's #expiry-slot, the *next* outerHTML replacement of
// #sec-topbar (patchTopBarAndDecision / renderDashboard) destroys that
// whole subtree — including the slot the select was sitting in — which
// detaches the select from the live document entirely. A detached node is
// invisible to getElementById, so every call after the first silently
// found nothing and the dropdown vanished for good. Caching the node
// reference once (the first time it's found) means we keep working with
// the actual same object even after it's been detached, and can always
// re-attach it into whatever fresh #expiry-slot shows up next.
let _expirySelectNode = null;
function getExpirySelectNode(){
  if(!_expirySelectNode) _expirySelectNode = document.getElementById('expirySelect');
  return _expirySelectNode;
}
function moveExpirySelectIntoTopBar(){
  const sel = getExpirySelectNode();
  const slot = document.getElementById('expiry-slot');
  if(sel && slot && sel.parentNode !== slot) slot.appendChild(sel);
}
window.moveExpirySelectIntoTopBar = moveExpirySelectIntoTopBar;

// Click handler for the pills. Switching the active index means
// reconnecting to that symbol's engine — how that's routed depends on the
// backend (a `?symbol=` query param the server reads, a distinct port per
// symbol via ws_server_live.py --symbol, etc). Define
// window.onIndexSwitchRequested(sym) before this script runs to wire the
// real routing; absent that, this falls back to a `?symbol=` query param
// on the current WS URL as the simplest single-port convention.
// ── TOP-BAR SYMBOL PICKER ──
// Seed/fallback list shown until /api/symbols resolves (see fetchSymbolList()
// in the DOMContentLoaded block below) — kept as a small known-good set in
// case that fetch is slow or fails, not a whitelist. Once /api/symbols
// returns, its contents (every OPTIDX/OPTSTK `name` in the ScripMaster —
// same primary key find_option_token()/list_expiries() key off) replace
// these in place. Mutated via length=0+push rather than reassigned, so
// chain-views.js's reference to this same array stays live.
const COMMON_SYMBOLS = ['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX','BANKEX'];

// Fetches the full underlying list from the backend (backed by
// smartapi_client.list_underlyings()) and swaps it into COMMON_SYMBOLS in
// place. Fire-and-forget — called once from the DOMContentLoaded bootstrap;
// if it fails or is slow, the picker just keeps showing the seed list above
// until the next render happens to catch the updated array.
async function fetchSymbolList(){
  try{
    const res = await fetch(Config.api.symbols);
    if(!res.ok) return;
    const list = await res.json();
    if(Array.isArray(list) && list.length){
      COMMON_SYMBOLS.length = 0;
      COMMON_SYMBOLS.push(...list);
      try {
        const savedEq = String(localStorage.getItem('dashboard.equitySymbol') || '').trim().toUpperCase();
        if (savedEq && !list.some((item) => String(item || '').trim().toUpperCase() === savedEq)) {
          localStorage.removeItem('dashboard.equitySymbol');
        }
      } catch (_) {}
    }
  }catch(e){
    Logger.warn('symbols', '/api/symbols fetch failed, keeping seed list', e);
  }
}
window.fetchSymbolList = fetchSymbolList;

// Called by the top-bar <select onchange>. "Other…" prompts for a free-
// text symbol (individual stocks, etc.) instead of switching straight
// away — picking it directly as a value would just try to load a symbol
// literally named "__other__".
function onSymbolPicked(val){
  if(window.dashboardInstrumentMode === 'commodity'){
    if(COMMODITY_SYMBOLS.includes(String(val || '').toUpperCase())){
      persistCommoditySymbol(val);
      if(window.commodityPrices) window.commodityPrices.select(window.commodityActiveSymbol);
    }
    return;
  }
  if(window.dashboardInstrumentMode === 'currency'){
    const symbol = String(val || '').toUpperCase();
    if(CURRENCY_SYMBOLS.includes(symbol)) {
      window.currencyActiveSymbol = symbol;
      try { localStorage.setItem('dashboard.currencySymbol', symbol); } catch (_) {}
      if(window.currencyRates) window.currencyRates.select(symbol);
      if(window.AppState?.wsState && typeof app !== 'undefined' && app.chain) app.chain.renderDashboard(window.AppState.wsState);
    }
    return;
  }
  if(val === '__other__'){
    const searchInput = document.getElementById('eqs-symbol-input');
    if (searchInput) {
      searchInput.focus();
      searchInput.select?.();
      window.equityStockView?._loadSymbolList?.();
      return;
    }
    const sym = prompt('Symbol to switch to (e.g. RELIANCE):');
    if(sym) switchActiveIndex(sym.trim().toUpperCase());
    else {
      const sel = document.getElementById('symbolSelect');
      if (sel) sel.value = (window.AppState?.wsState?.symbol || 'NIFTY');
    }
    return;
  }
  switchActiveIndex(val);
}
window.onSymbolPicked = onSymbolPicked;

const FNO_TO_EQUITY_INDEX_ALIAS = {
  NIFTY: 'NIFTY 50',
  BANKNIFTY: 'NIFTY BANK',
  FINNIFTY: 'NIFTY FINANCIAL SERVICES',
  MIDCPNIFTY: 'NIFTY MIDCAP SELECT',
  NIFTYNXT50: 'NIFTY NEXT 50',
};
const EQUITY_TO_FNO_INDEX_ALIAS = {
  'NIFTY 50': 'NIFTY',
  'NIFTY BANK': 'BANKNIFTY',
  'NIFTY FINANCIAL SERVICES': 'FINNIFTY',
  'NIFTY FIN SERVICE': 'FINNIFTY',
  'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
  'NIFTY MID SELECT': 'MIDCPNIFTY',
  'NIFTY NEXT 50': 'NIFTYNXT50',
};

function _resolveEquitySymbolFromFno() {
  const activeFno = String(
    window.AppState?.wsState?.symbol
    || document.getElementById('symbolSelect')?.value
    || (() => { try { return localStorage.getItem('dashboard.equitySymbol') || ''; } catch (_) { return ''; } })()
  ).trim().toUpperCase();
  if (!activeFno) return window.stockActiveSymbol || 'RELIANCE';
  return FNO_TO_EQUITY_INDEX_ALIAS[activeFno] || activeFno;
}

function _resolveFnoSymbolFromEquity() {
  const activeEquity = String(window.equityStockView?.symbol || window.stockActiveSymbol || '').trim().toUpperCase();
  if (!activeEquity) return '';
  const candidate = EQUITY_TO_FNO_INDEX_ALIAS[activeEquity] || activeEquity;
  const universe = window.AppState?.wsState?.fnoSymbols
    || (typeof app !== 'undefined' && app.chain?._fnoSymbolsCache)
    || null;
  if (universe && (Array.isArray(universe.indices) || Array.isArray(universe.stocks))) {
    const indices = (universe.indices || []).map((s) => String(s || '').trim().toUpperCase());
    const stocks = (universe.stocks || []).map((s) => String(s || '').trim().toUpperCase());
    if (indices.includes(candidate) || stocks.includes(candidate)) return candidate;
    return '';
  }
  if (candidate.startsWith('NIFTY ') || candidate.startsWith('INDIA ')) return '';
  return candidate;
}

function setDashboardInstrumentMode(mode, explicitSymbol = ''){
  const prevMode = window.dashboardInstrumentMode;
  const nextMode = ['commodity', 'currency', 'stock'].includes(mode) ? mode : 'equity';
  const topBar = document.getElementById('sec-topbar');
  const topBarMatchesMode = nextMode === 'commodity'
    ? !!topBar?.classList.contains('commodity-topbar')
    : nextMode === 'stock'
      ? !!document.getElementById('equity-stock-view') && window.dashboardInstrumentMode === 'stock'
      : !!topBar && (nextMode === 'currency'
          ? topBar.classList.contains('currency-topbar')
          : topBar.classList.contains('equity-topbar'))
        && window.dashboardInstrumentMode === nextMode;
  if(window.dashboardInstrumentMode === nextMode && topBarMatchesMode && !explicitSymbol) return;
  const handoffEquitySymbol = explicitSymbol
    ? String(explicitSymbol).trim().toUpperCase()
    : (prevMode === 'equity' && nextMode === 'stock')
      ? _resolveEquitySymbolFromFno()
      : '';
  const handoffFnoSymbol = (prevMode === 'stock' && nextMode === 'equity')
    ? _resolveFnoSymbolFromEquity()
    : '';
  if (prevMode === 'equity' && nextMode === 'stock') {
    syncInstrumentSubFilter(window.fnoSubFilter);
  } else if (prevMode === 'stock' && nextMode === 'equity' && window.equityStockView) {
    syncInstrumentSubFilter(window.equityStockView.subFilter);
  }
  window.dashboardInstrumentMode = nextMode;
  try { localStorage.setItem(DASHBOARD_MODE_STORAGE_KEY, nextMode); } catch (_) {}
  document.body.classList.toggle('commodity-mode', nextMode === 'commodity');
  document.body.classList.toggle('currency-mode', nextMode === 'currency');
  document.body.classList.toggle('stock-mode', nextMode === 'stock');
  const dashboard = document.getElementById('dashboard');
  const loader = document.getElementById('loader');
  if (loader && (nextMode === 'commodity' || nextMode === 'stock'
      || (window.AppState?.wsState && dashboard?.style.display === 'block'))) {
    loader.style.display = 'none';
  }
  const slot = document.getElementById('commodity-dashboard-slot');
  if (nextMode === 'stock') {
    if (window.commodityPrices) window.commodityPrices.close();
    if (window.currencyRates) window.currencyRates.close();
    if (slot) { slot.hidden = true; document.body.append(slot); }
    if (window.commodityPrices) window.commodityPrices.stopBenchmarkPolling();
    if (window.equityStockView) window.equityStockView.open(handoffEquitySymbol || window.stockActiveSymbol || 'RELIANCE');
    window.marketBreadth?.syncVisibility?.();
    return;
  }
  if (window.equityStockView) window.equityStockView.close();
  if(nextMode === 'commodity'){
    if (window.AppState?.feedState) {
      AppState.feedState = {
        ...AppState.feedState,
        marketSession: window.commodityPrices?.getEffectiveMarketSession?.() || getCommodityMarketSession(),
      };
      if (typeof app !== 'undefined' && app.data?._updateFeedStatusDom) {
        app.data._updateFeedStatusDom();
      }
    }
    if(window.commodityPrices) window.commodityPrices.open(window.commodityActiveSymbol);
    window.marketBreadth?.syncVisibility?.();
  } else {
    if(window.commodityPrices) window.commodityPrices.close();
    if (window.AppState?.feedState) {
      AppState.feedState = {
        ...AppState.feedState,
        marketSession: window.AppState?.wsState?.marketSession || 'UNKNOWN',
      };
      if (typeof app !== 'undefined' && app.data?._updateFeedStatusDom) {
        app.data._updateFeedStatusDom();
      }
    }
    if(nextMode === 'currency' && window.currencyRates) window.currencyRates.open(window.currencyActiveSymbol || 'USDINR');
    else if(window.currencyRates) window.currencyRates.close();
    if(window.commodityPrices){
      if(nextMode === 'currency') window.commodityPrices.stopBenchmarkPolling();
      else window.commodityPrices.startBenchmarkPolling(3000);
    }
    if(slot){ slot.hidden = true; document.body.append(slot); }
    const current = window.AppState && AppState.wsState;
    if(current && typeof app !== 'undefined' && app.chain){
      app.chain._lastTopBarSymbol = null;
      app.chain.renderDashboard(current);
    }
    const willSwitchFnoSymbol = nextMode === 'equity'
      && handoffFnoSymbol
      && handoffFnoSymbol !== String(current?.symbol || '').toUpperCase();
    if (willSwitchFnoSymbol) {
      switchActiveIndex(handoffFnoSymbol);
    }
    if (window.commodityPrices && !willSwitchFnoSymbol) {
      window.commodityPrices.placeNewsCard?.();
      let targetNewsSymbol = '';
      if (nextMode === 'currency') {
        targetNewsSymbol = window.currencyActiveSymbol || 'USDINR';
      } else {
        targetNewsSymbol = current?.symbol || '';
        if (!targetNewsSymbol) {
          try { targetNewsSymbol = localStorage.getItem('dashboard.equitySymbol') || ''; } catch (_) {}
        }
        targetNewsSymbol = targetNewsSymbol || 'NIFTY';
      }
      window.commodityPrices.refreshNews?.(targetNewsSymbol);
    } else if (willSwitchFnoSymbol && window.commodityPrices) {
      window.commodityPrices.placeNewsCard?.();
    }
    window.marketBreadth?.syncVisibility?.();
  }
}
window.setDashboardInstrumentMode = setDashboardInstrumentMode;

window.addEventListener('DOMContentLoaded', () => {
  if (window.dashboardInstrumentMode === 'commodity') {
    setDashboardInstrumentMode('commodity');
  } else if (window.dashboardInstrumentMode === 'currency') {
    setDashboardInstrumentMode('currency');
  } else if (window.dashboardInstrumentMode === 'stock') {
    syncInstrumentSubFilter('others');
    setDashboardInstrumentMode('stock');
  }
});

// Unified Equity sub-filter: 'all' (no filter), 'indices' (F&O Index),
// 'stocks' (F&O Stocks), or 'others' (non-F&O cash stocks & indices).
window.fnoSubFilter = (() => {
  try {
    const saved = String(localStorage.getItem('dashboard.fnoSubFilter') || '').trim().toLowerCase();
    return ['indices', 'stocks', 'others'].includes(saved) ? saved : 'all';
  } catch (_) {
    return 'all';
  }
})();

function syncInstrumentSubFilter(nextFilter) {
  const normalized = String(nextFilter || '').trim().toLowerCase();
  const next = ['indices', 'stocks', 'others'].includes(normalized) ? normalized : 'all';
  window.fnoSubFilter = next;
  if (window.equityStockView) {
    window.equityStockView.subFilter = next === 'others' ? 'all' : next;
  }
  try {
    if (next === 'all') {
      localStorage.removeItem('dashboard.fnoSubFilter');
      localStorage.removeItem('dashboard.equitySubFilter');
    } else {
      localStorage.setItem('dashboard.fnoSubFilter', next);
      localStorage.setItem('dashboard.equitySubFilter', next);
    }
  } catch (_) {}
  return next;
}
window.syncInstrumentSubFilter = syncInstrumentSubFilter;

function setFnoSubFilter(nextFilter) {
  const normalized = String(nextFilter || '').trim().toLowerCase();
  const next = ['indices', 'stocks', 'others'].includes(normalized)
    ? (window.fnoSubFilter === normalized ? 'all' : normalized)
    : 'all';
  syncInstrumentSubFilter(next);
  if (next === 'others') {
    if (window.dashboardInstrumentMode !== 'stock') {
      setDashboardInstrumentMode('stock');
    }
    return;
  }
  if (window.dashboardInstrumentMode === 'stock') {
    setDashboardInstrumentMode('equity');
    return;
  }
  document.querySelectorAll('.topbar-marketline .instrument-subfilter button[data-subfilter]').forEach((btn) => {
    const active = btn.dataset.subfilter === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const sel = document.getElementById('symbolSelect');
  if (sel && typeof app !== 'undefined' && app.chain && typeof app.chain.renderSymbolOptions === 'function') {
    const activeSym = window.AppState?.wsState?.symbol || sel.value || 'NIFTY';
    sel.innerHTML = app.chain.renderSymbolOptions(activeSym, window.AppState?.wsState?.fnoSymbols, 'equity');
  }
}
function submitEquityScripSearch(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const input = document.getElementById('eqs-symbol-input');
  const raw = String(input?.value || '').trim().toUpperCase();
  if (!raw) return false;
  const allList = typeof window.equityStockView?._getDatalistSymbols === 'function'
    ? window.equityStockView._getDatalistSymbols()
    : [];
  let resolved = raw;
  if (allList.length && !allList.includes(raw)) {
    const prefixMatches = allList.filter((s) => s.startsWith(raw));
    const matches = prefixMatches.length ? prefixMatches : allList.filter((s) => s.includes(raw));
    if (matches.length === 1) {
      resolved = matches[0];
    } else if (matches.length > 1 && input) {
      // Partial match with multiple candidates: show them in the input tooltip and keep focus.
      input.setCustomValidity?.(`Multiple matches: ${matches.slice(0, 6).join(', ')}`);
      input.reportValidity?.();
      window.setTimeout(() => input.setCustomValidity?.(''), 2500);
      return false;
    }
  }
  const candidate = EQUITY_TO_FNO_INDEX_ALIAS[resolved] || resolved;
  const universe = window.AppState?.wsState?.fnoSymbols
    || (typeof app !== 'undefined' && app.chain?._fnoSymbolsCache)
    || null;
  const indices = (universe?.indices || []).map((s) => String(s || '').trim().toUpperCase());
  const stocks = (universe?.stocks || []).map((s) => String(s || '').trim().toUpperCase());
  const isFno = indices.includes(candidate) || stocks.includes(candidate);
  if (input) {
    input.setCustomValidity?.('');
    input.value = '';
  }
  if (isFno) {
    syncInstrumentSubFilter(indices.includes(candidate) ? 'indices' : 'stocks');
    if (window.dashboardInstrumentMode === 'stock') {
      if (window.equityStockView) window.equityStockView.symbol = resolved;
      setDashboardInstrumentMode('equity');
    } else {
      switchActiveIndex(candidate);
    }
    return false;
  }
  window.stockActiveSymbol = resolved;
  if (window.equityStockView) window.equityStockView.symbol = resolved;
  syncInstrumentSubFilter('others');
  if (window.dashboardInstrumentMode !== 'stock') {
    setDashboardInstrumentMode('stock', resolved);
  } else if (window.equityStockView) {
    window.equityStockView.select(resolved);
  }
  return false;
}
window.submitEquityScripSearch = submitEquityScripSearch;

function onEquityScripInputChange(input) {
  const val = String(input?.value || '').trim().toUpperCase();
  if (!val) return;
  const allList = typeof window.equityStockView?._getDatalistSymbols === 'function'
    ? window.equityStockView._getDatalistSymbols()
    : [];
  if (allList.includes(val)) {
    submitEquityScripSearch();
  }
}
window.onEquityScripInputChange = onEquityScripInputChange;

window.setFnoSubFilter = setFnoSubFilter;

function switchActiveIndex(sym) {
  if (!sym) return;
  const requestedSymbol = String(sym).toUpperCase();
  if (window.dashboardInstrumentMode === 'stock') {
    if (window.equityStockView) window.equityStockView.select(requestedSymbol);
    return;
  }
  if (requestedSymbol === String(window.AppState?.wsState?.symbol || '').toUpperCase()) return;
  if (window.dashboardInstrumentMode === 'currency') return;
  try {
    localStorage.setItem('dashboard.equitySymbol', requestedSymbol);
  } catch (_) {}
  // Mask the previous symbol's price immediately and make DataService wait
  // for a matching full baseline before rendering the replacement market.
  if (typeof window.beginSymbolSwitch === 'function') window.beginSymbolSwitch(sym);
  // Rebuild the WS URL preserving any existing query params (dataSource,
  // futuresExpiry, ...) so a symbol switch doesn't silently drop them —
  // same pattern as setFuturesExpiry()/applyExpirySelection().
  const [base, query] = (_wsUrl || '').split('?');
  const params = new URLSearchParams(query || '');
  // URLSearchParams percent-encodes values itself — passing sym through
  // encodeURIComponent() first double-encodes it ("ZYDUS LIFESCIENCES LTD"
  // became "ZYDUS%20LIFESCIENCES%20LTD" on the backend, which then failed
  // every expiry/chain lookup). Set the raw value.
  params.set('symbol', requestedSymbol);
  const nextUrl = `${base}?${params.toString()}`;
  const switchedOnCurrentSocket = typeof app !== 'undefined' && app.data
    && typeof app.data.switchSymbol === 'function'
    && app.data.switchSymbol(requestedSymbol);
  if (switchedOnCurrentSocket) {
    // Keep the active dashboard socket open. The server switches its shared
    // market feed and broadcasts the new symbol's next full snapshot.
    _wsUrl = nextUrl;
  } else {
    connectWebSocket(nextUrl);
  }
  // Announce the switch on the shared bus so other panels can react without
  // coupling them directly to the feed transport.
  if (window.eventBus) window.eventBus.emit('symbol:change', { symbol: requestedSymbol });
  window.commodityPrices?.refreshNews?.(requestedSymbol);
}
window.switchActiveIndex = switchActiveIndex;

// DATA SOURCE dropdown — runtime market-data provider switch
// (ANGEL ONE/UPSTOX/SHOONYA/ZERODHA/ICICI DIRECT/KOTAK NEO/NSE/BSE).
// Mirrors setFuturesExpiry():
// preserves the existing WS query params (symbol, expiry, futuresExpiry)
// and just sets dataSource=... then reconnects. The backend applies it
// process-wide via ws_handler() -> switch_data_source() on the very next
// engine_loop tick — no server restart, all connected clients switch
// together (see switch_data_source()'s docstring for the full sequence).
function switchDataSource(ds) {
  if (!ds) return;
  const source = ds.toUpperCase();
  try { localStorage.setItem(DATA_SOURCE_STORAGE_KEY, source); } catch (_) {}
  // The server applies this switch before sending the next market snapshot.
  // Do not leave the prior provider's AVAILABLE state visible during that
  // hand-off; NSE/BSE is REST polling rather than a persistent live feed.
  const statusPill = document.querySelector('.data-source-status-pill');
  if (statusPill) {
    statusPill.textContent = source === 'NSE_BSE' ? 'POLLING' : 'CHECKING';
    statusPill.dataset.status = source === 'NSE_BSE' ? 'polling' : 'unknown';
  }
  const [base, query] = (_wsUrl || '').split('?');
  const params = new URLSearchParams(query || '');
  params.set('dataSource', source);
  connectWebSocket(`${base}?${params.toString()}`);
  const commoditySourceSelect = document.getElementById('dataSourceSelect');
  if (commoditySourceSelect && Array.from(commoditySourceSelect.options).some(option => option.value === source)) {
    commoditySourceSelect.value = source;
  }
  if (window.dashboardInstrumentMode === 'commodity' && window.commodityPrices) {
    window.setTimeout(() => window.commodityPrices.refresh(), 1000);
  }
  if (window.eventBus) window.eventBus.emit('dataSource:change', { dataSource: source });
}
window.switchDataSource = switchDataSource;

// Source metadata normally arrives with a full market snapshot. That makes
// the status pill stale when a provider changes between snapshots (or when a
// daily access token is replaced). Poll the small health endpoint separately
// and patch only this display; it does not rebuild the dashboard or trigger a
// market-data request.
async function refreshDataSourceStatus(){
  // Commodity status is based on the MCX quote adapter response, not the
  // NSE/BSE broker-health probe used for equity feed diagnostics.
  if (window.dashboardInstrumentMode === 'commodity') return;
  // Skip hidden tabs, and never stack a request on one still in flight.
  const timers = window.__marketContextTimers || (window.__marketContextTimers = {});
  if (document.hidden || timers.statusInFlight) return;
  timers.statusInFlight = true;
  try {
    const response = await fetch('/api/broker-health', { cache: 'no-store' });
    if (!response.ok) return;
    const body = await response.json();
    const providers = body && body.providers;
    if (!providers || typeof providers !== 'object') return;

    const select = document.getElementById('dataSourceSelect');
    if (select && document.activeElement !== select) {
      Array.from(select.options).forEach((option) => {
        const entry = providers[option.value];
        if (!entry) return;
        const st = String(entry.status || 'unknown').toUpperCase();
        const dot =
          st === 'AVAILABLE' ? '🟢' :
          st === 'POLLING' ? '🔵' :
          st === 'AUTH_FAILED' || st === 'SESSION_EXPIRED' ? '🟡' :
          st === 'API_UNAVAILABLE' ? '🔴' :
          '⚪';
        const baseLabel = String(option.textContent || option.value)
          .replace(/^[🟢🔵🟡🔴⚪]\s*/, '');
        option.textContent = `${dot} ${baseLabel}`;
        const reason = entry.error ? ` — ${entry.error}` : '';
        option.title = `Status: ${st}${reason}`;
      });
    }
    // The select reflects the runtime market source supplied by the latest
    // snapshot. The health endpoint's `active` marker can lag one hand-off,
    // so never let it overwrite the selected source's status in the UI.
    const selectedId = (select && select.value) || '';
    const source = selectedId ? providers[selectedId] : Object.values(providers).find(
      provider => provider && provider.active,
    );
    const pill = document.querySelector('.data-source-status-pill');
    if (!source || !pill) return;

    const status = String(source.status || 'unknown').toUpperCase();
    pill.textContent = status;
    pill.dataset.status = status.toLowerCase().replaceAll('_', '-');
    pill.title = source.error || 'Active market-data source status';
  } catch (_error) {
    // The market WebSocket remains authoritative; a transient status request
    // must never interrupt it or replace an already-visible state.
  } finally {
    timers.statusInFlight = false;
  }
}
window.refreshDataSourceStatus = refreshDataSourceStatus;

function refreshFuturesReferenceVisibility() {
  const state = window.AppState && AppState.wsState;
  if(state && document.getElementById('index-ticker-bar')){
    patchIndexTicker(state);
  }
}

window.refreshFuturesReferenceVisibility = refreshFuturesReferenceVisibility;

function applyDataSourceStatus(status, error){
  const pill = document.querySelector('.data-source-status-pill');
  if (!pill) return;

  const normalized = String(status || 'unknown').toUpperCase();
  pill.textContent = normalized;
  pill.dataset.status = normalized.toLowerCase().replaceAll('_', '-');
  pill.title = error || 'Selected market-data source status';
}

window.applyDataSourceStatus = applyDataSourceStatus;

// Background timers. Keep handles on window so module re-evaluation replaces
// the pollers instead of stacking duplicates, and page teardown can stop them.
var _marketContextTimers = window.__marketContextTimers || (window.__marketContextTimers = {});

function stopMarketContextTimers() {
  if (_marketContextTimers.reference) clearInterval(_marketContextTimers.reference);
  if (_marketContextTimers.status) clearInterval(_marketContextTimers.status);
  _marketContextTimers.reference = null;
  _marketContextTimers.status = null;
}

function startMarketContextTimers() {
  stopMarketContextTimers();
  _marketContextTimers.reference = setInterval(() => {
    if (!document.hidden) refreshFuturesReferenceVisibility();
  }, 30000);
  // Backend provider health is cached for 30 s; polling every second only
  // re-read identical data. Five seconds keeps the status pill responsive.
  _marketContextTimers.status = setInterval(refreshDataSourceStatus, 5000);
}

if (_marketContextTimers.onVisibility) {
  document.removeEventListener('visibilitychange', _marketContextTimers.onVisibility);
}
_marketContextTimers.onVisibility = () => {
  if (!document.hidden) refreshDataSourceStatus();
};
document.addEventListener('visibilitychange', _marketContextTimers.onVisibility);

// pagehide fires on close and when entering the back/forward cache; pageshow
// restarts polling only when the cached page is restored.
if (_marketContextTimers.onPageHide) {
  window.removeEventListener('pagehide', _marketContextTimers.onPageHide);
  window.removeEventListener('pageshow', _marketContextTimers.onPageShow);
}
_marketContextTimers.onPageHide = stopMarketContextTimers;
_marketContextTimers.onPageShow = (event) => {
  if (event.persisted) startMarketContextTimers();
};
window.addEventListener('pagehide', _marketContextTimers.onPageHide);
window.addEventListener('pageshow', _marketContextTimers.onPageShow);

window.stopMarketContextTimers = stopMarketContextTimers;
window.startMarketContextTimers = startMarketContextTimers;
startMarketContextTimers();

function onDataSourcePicked(val){
  switchDataSource(val);
}
window.onDataSourcePicked = onDataSourcePicked;

window.renderIndexTicker = renderIndexTicker;
window.patchIndexTicker = patchIndexTicker;

// deepMerge() and applyDelta() live in market-store.js, used only by
// MarketStore.ingest(). See that file for both implementations.

// Called for every inbound WS message.
// msg = { type: "full" | "spot" | "oi" | "greeks" | "alerts" | "iv" | "decision", payload: {...} }
// "full" replaces the whole state; any other type is merged into the
// matching slice of state, then the dashboard is re-rendered from the
// merged state. renderDashboard() is a pure function of state -> DOM,
// so this produces correct "only the affected component visibly
// changes" behavior without needing separate per-widget DOM patchers.

// ── MOJIBAKE REPAIR ──
// If the backend ever double-encodes text (e.g. a UTF-8 string read/written
// as Windows-1252 somewhere upstream), special characters like ₹, —, or ×
// show up as garbled sequences such as "â‚¹", "â€”", "Ã—". This detects that
// specific, well-known corruption pattern and reverses it. It's a no-op
// (returns the original string untouched) for anything that isn't actually
// mojibake, so it's safe to run on every string from the feed.
// Windows-1252 remaps bytes 0x80-0x9F to non-Latin-1 codepoints (€, —, smart
// quotes, etc.) — that 0x80-0x9F range is exactly where ₹/—/× land, so a
// plain "codepoint & 0xFF" byte reconstruction silently mangles them. This
// table maps those codepoints back to their original byte value.
// Futures-reference selector. It changes only the displayed/confirming
// contract and never the EQ analytical reference.
function setFuturesExpiry(exp) {
  if (exp !== 'NEAR' && exp !== 'NEXT' && exp !== 'FAR') return;
  try { localStorage.setItem('dashboard.futuresExpiry', exp); } catch (_) {}
  const [base, query] = (_wsUrl || '').split('?');
  const params = new URLSearchParams(query || '');
  params.delete('priceSource');
  params.set('futuresExpiry', exp);
  connectWebSocket(`${base}?${params.toString()}`);
  if (window.eventBus) window.eventBus.emit('futuresExpiry:change', { exp });
}
window.setFuturesExpiry = setFuturesExpiry;

// Called by the top-bar <select onchange> next to the price-source picker.
function onFuturesExpiryPicked(val){
  if (window.dashboardInstrumentMode === 'currency' && window.currencyRates) {
    window.currencyRates.selectFutureExpiry(val);
    return;
  }
  setFuturesExpiry(val);
}
window.onFuturesExpiryPicked = onFuturesExpiryPicked;
function parseExpiryDate(str){
  if(!str) return Infinity;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(str).trim());
  if(m){
    const mon = _EXPIRY_MONTHS[m[2].toUpperCase()];
    if(mon != null) return new Date(+m[3], mon, +m[1]).getTime();
  }
  const parsed = Date.parse(str);
  return isNaN(parsed) ? Infinity : parsed;
}
// Returns a NEW array in true calendar order — never mutates the input,
// since callers (renderExpiryOptions' dashboard-key check, option-chain.js's
// dataset-key check) compare the array's join() to detect changes and rely
// on it being the same reference/order the payload sent unless explicitly
// resorted here.
function sortExpiryDates(dates){
  if(!Array.isArray(dates)) return dates;
  return dates.slice().sort((a,b)=>parseExpiryDate(a)-parseExpiryDate(b));
}
window.parseExpiryDate = parseExpiryDate;
window.sortExpiryDates = sortExpiryDates;

function activeAtm(d){
  if(!d) return 0;
  const chain=(d.chain)||[];
  if(d.atm && chain.some(r=>r.strike===d.atm)) return d.atm;
  const atmRow=chain.find(r=>r.atm);
  if(atmRow) return atmRow.strike;
  const rowWithAtmStrike=chain.find(r=>r.atmStrike && chain.some(x=>x.strike===r.atmStrike));
  if(rowWithAtmStrike) return rowWithAtmStrike.atmStrike;
  const spot=parseFloat(d.spot)||0;
  if(spot && chain.length) return chain.reduce((best,r)=>Math.abs(r.strike-spot)<Math.abs(best.strike-spot)?r:best,chain[0]).strike;
  return d.atm||0;
}

function applyExpirySelection(d, selectedExpiry){
  if(!d) return;
  d._primaryExpiry = d._primaryExpiry || d.expiry || '';
  d._activeExpiry = selectedExpiry || d._primaryExpiry;
  const chainStore = d.chains || {};
  const metaStore = d.chainMeta || {};

  if(!selectedExpiry || selectedExpiry === d._primaryExpiry){
    // FIX — root cause of "switch away then back to current expiry shows
    // no/stale data": this used to restore a one-time snapshot (the old
    // d._primaryChain/_primaryAtm/etc backups) taken the FIRST instant the
    // user switched away from the primary expiry, then frozen there for as
    // long as any other expiry stayed selected (the old code only ever set
    // these via `x = x || d.foo`, so later ticks could never refresh them).
    // Meanwhile every live tick kept landing on d.chain by strike-matching
    // — since d.chain was holding a swapped-in *other* expiry's rows, those
    // primary-expiry field patches silently blended into that other
    // expiry's displayed cells (see applyDelta's keyed merge in
    // market-store.js: it patches whatever array is currently sitting in
    // target.chain, not necessarily the primary expiry's own rows). So
    // switching back landed on a stale snapshot, not live data.
    //
    // d.chains[_primaryExpiry] sidesteps this: the backend always keeps a
    // separate, independently-diffed copy of the current expiry's chain
    // there (mTerminals_json.py: "chains[expiry_str] ... CURRENT chain
    // always present") and this function never writes into d.chains[...],
    // only reads from it — so it stays live and uncorrupted the entire
    // time, no matter what's briefly sitting in d.chain. Rebuild the
    // primary view from it every tick, the same way the non-primary
    // branch below rebuilds its own expiry's view, instead of trusting a
    // frozen backup.
    const primaryChainSrc = chainStore[d._primaryExpiry];
    if(primaryChainSrc && primaryChainSrc.length){
      d.chain = primaryChainSrc.map(row => Object.assign({}, row));
    }
    // atm/dte/walls/PCR/premiums/IV are plain scalars (not strike-keyed
    // arrays), so they can't suffer the in-place merge corruption above —
    // they get fully overwritten with fresh primary values by the delta
    // patch every single tick, right before this function runs. Safe to
    // keep refreshing the backup unconditionally below (no `||` guard),
    // so restoring here is never more than one tick stale.
    if(d._primaryAtm         !== undefined) d.atm         = d._primaryAtm;
    if(d._primaryDte         !== undefined) d.dte         = d._primaryDte;
    if(d._primaryCeWall      !== undefined) d.ceWall      = d._primaryCeWall;
    if(d._primaryPeWall      !== undefined) d.peWall      = d._primaryPeWall;
    if(d._primaryMaxPain     !== undefined) d.maxPain     = d._primaryMaxPain;
    if(d._primaryPCR         !== undefined) d.totalPCR    = d._primaryPCR;
    if(d._primaryCallPremium !== undefined) d.callPremium = d._primaryCallPremium;
    if(d._primaryPutPremium  !== undefined) d.putPremium  = d._primaryPutPremium;
    if(d._primaryAtmIV       !== undefined) d.atmIV       = d._primaryAtmIV;
    if(d._primaryAtmDelta    !== undefined) d.atmDelta    = d._primaryAtmDelta;
    if(d._primaryAtmGamma    !== undefined) d.atmGamma    = d._primaryAtmGamma;
    if(d._primaryAtmTheta    !== undefined) d.atmTheta    = d._primaryAtmTheta;
    if(d._primaryAtmVega     !== undefined) d.atmVega     = d._primaryAtmVega;
    if(d._primarySyntheticFuture !== undefined) d.syntheticFuture = d._primarySyntheticFuture;
    if(d._primarySyntheticBasis  !== undefined) d.syntheticBasis  = d._primarySyntheticBasis;
    if(d._primaryIvSkewMetrics   !== undefined) d.ivSkewMetrics   = d._primaryIvSkewMetrics;
    if(d._primaryGexSummary      !== undefined) d.gexSummary      = d._primaryGexSummary;
    if(d._primaryTotalGEX        !== undefined) d.totalGEX        = d._primaryTotalGEX;
    if(d._primaryOiVelocity  !== undefined) d.oiVelocity  = d._primaryOiVelocity;
    // CAVEAT: greeks is ALSO a strike-keyed array, same exposure as chain
    // above — but unlike chain, the backend has no chains[expiry]-style
    // always-live mirror of the PRIMARY expiry's greeks today (chainMeta
    // only gets a "__meta__{expiry}" entry for *extra* chains — see
    // chains_by_expiry in mTerminals_json.py, which is only populated
    // inside the `if extra_chains:` loop). So this one field still relies
    // on the older one-time backup and can still go stale while a
    // non-primary expiry is shown. Needs a small backend addition
    // (mirror primary greeks into chainMeta/chains the same way chain
    // rows already are) to close fully — flagging rather than masking it.
    if(d._primaryGreeks !== undefined) d.greeks = d._primaryGreeks;
    return;
  }
  const cached = _expiryViewCache[selectedExpiry] || {};
  const selectedChainSrc = chainStore[selectedExpiry] || cached.chain;
  if(!selectedChainSrc || !selectedChainSrc.length) return;
  const selectedMeta = metaStore[selectedExpiry] || cached.meta || {};
  // IMPORTANT: never hand out the same array/row objects that live in
  // d.chains[selectedExpiry] / _expiryViewCache. d.chain gets mutated
  // in place by applyDelta() on every live WS tick (Object.assign on
  // matching-strike rows) — deltas only ever carry the primary/near
  // expiry's ticks, so if d.chain aliased the cached array, those
  // primary-expiry field patches would silently bleed into this
  // expiry's cached rows (by matching strike number) and corrupt the
  // cache until the next 'full' resync. Clone so d.chain is a
  // disposable working copy every time.
  const selectedChain = selectedChainSrc.map(row => Object.assign({}, row));
  _expiryViewCache[selectedExpiry] = { chain: selectedChainSrc, meta: selectedMeta };

  // d.chain no longer needs a backup here at all — the primary branch
  // above now rebuilds it fresh from d.chains[_primaryExpiry] every time,
  // which is what actually fixes the staleness/corruption bug. d.greeks
  // has no such mirror yet (see caveat above), so it's the one field that
  // still needs the old one-time capture — kept guarded (`||`) since
  // d.greeks may already be corrupted/swapped by the time we get here on
  // later ticks, and re-capturing then would just save the corruption.
  d._primaryGreeks = d._primaryGreeks || d.greeks;
  // The rest are plain scalars (not strike-keyed arrays), so they can't
  // pick up cross-expiry corruption the way chain/greeks can — they get
  // fully overwritten with fresh primary values by the delta patch each
  // tick, right before this function runs. Refresh every tick (no `||`
  // guard) instead of freezing at the moment of the first switch, so
  // switching back to the current expiry is never more than one tick
  // stale.
  d._primaryAtm         = d.atm;
  d._primaryDte         = d.dte;
  d._primaryCeWall      = d.ceWall;
  d._primaryPeWall      = d.peWall;
  d._primaryMaxPain     = d.maxPain;
  d._primaryPCR         = d.totalPCR;
  d._primaryCallPremium = d.callPremium;
  d._primaryPutPremium  = d.putPremium;
  d._primaryAtmIV       = d.atmIV;
  d._primaryAtmDelta    = d.atmDelta;
  d._primaryAtmGamma    = d.atmGamma;
  d._primaryAtmTheta    = d.atmTheta;
  d._primaryAtmVega     = d.atmVega;
  d._primarySyntheticFuture = d.syntheticFuture;
  d._primarySyntheticBasis  = d.syntheticBasis;
  d._primaryIvSkewMetrics   = d.ivSkewMetrics;
  d._primaryGexSummary      = d.gexSummary;
  d._primaryTotalGEX        = d.totalGEX;
  d._primaryOiVelocity  = d.oiVelocity;

  d.chain = selectedChain;
  const meta = selectedMeta;
  d.expiry = selectedExpiry;
  if(meta.greeks      != null) d.greeks      = meta.greeks;
  if(meta.atm         != null) d.atm         = meta.atm;
  if(meta.dte         != null) d.dte         = meta.dte;
  if(meta.ceWall      != null) d.ceWall      = meta.ceWall;
  if(meta.peWall      != null) d.peWall      = meta.peWall;
  if(meta.maxPain     != null) d.maxPain     = meta.maxPain;
  if(meta.totalPCR    != null) d.totalPCR    = meta.totalPCR;
  if(meta.straddle    != null){ d.callPremium = meta.straddle/2; d.putPremium = meta.straddle/2; }
  if(meta.callPremium != null) d.callPremium = meta.callPremium;
  if(meta.putPremium  != null) d.putPremium  = meta.putPremium;
  if(meta.atmIV       != null) d.atmIV       = meta.atmIV;
  if(meta.atmDelta    != null) d.atmDelta    = meta.atmDelta;
  if(meta.atmGamma    != null) d.atmGamma    = meta.atmGamma;
  if(meta.atmTheta    != null) d.atmTheta    = meta.atmTheta;
  if(meta.atmVega     != null) d.atmVega     = meta.atmVega;
  if(meta.syntheticFuture !== undefined) d.syntheticFuture = meta.syntheticFuture;
  if(meta.syntheticBasis  !== undefined) d.syntheticBasis  = meta.syntheticBasis;
  if(meta.wingSkew25d !== undefined || meta.atmIvSkew !== undefined){
    d.ivSkewMetrics = {
      ...(d._primaryIvSkewMetrics || {}),
      wingSkew25d: meta.wingSkew25d ?? null,
      atmIvSkew: meta.atmIvSkew ?? null,
    };
  }
  // Backend gexSummary is primary-expiry whole-chain; never leak it into a
  // non-primary expiry view unless chainMeta supplies one for that expiry.
  d.gexSummary = meta.gexSummary != null ? meta.gexSummary : null;
  d.totalGEX = meta.totalGEX != null
    ? meta.totalGEX
    : (Array.isArray(meta.greeks) && typeof computeNetGEX === 'function' ? computeNetGEX(meta.greeks) : null);
  // ── OI VELOCITY ──
  // d.oiVelocity was never swapped per expiry before this fix, so every
  // OI-Vel view (butterfly "OI Vel" tab, Greeks/GEX panel, right-panel
  // totals) kept showing the PRIMARY expiry's velocity numbers no matter
  // which expiry was selected. This requires the backend to actually send
  // per-expiry velocity data in chainMeta[expiry].oiVelocity — if it
  // doesn't, this falls back to leaving the primary expiry's velocity in
  // place (same as before) rather than showing wrong/blank data.
  if(meta.oiVelocity  != null) d.oiVelocity  = meta.oiVelocity;
  if(!d.atm) d.atm = activeAtm(d);
}
