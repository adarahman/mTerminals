// Dashboard-level chain rendering and incremental Decision Engine updates.

ChainView.prototype.buildAnalyticsOverviewHtml = function(activeAnalyticsSegment = 'overview') {
  const segments = [
    { key: 'flow', id: 'zone-capital-flow', number: '01', title: 'Participation', question: 'Where is options capital moving?' },
    { key: 'institutional', id: 'zone-institutional', number: '02', title: 'Institutional', question: 'Where is positioning concentrated?' },
    { key: 'advanced', id: 'zone-advanced-analytics', number: '03', title: 'Signal analysis', question: 'Which regimes and signals align?' },
    { key: 'validation', id: 'zone-confirmation', number: '04', title: 'Risk validation', question: 'How could volatility change the view?' },
  ];
  return `<section class="workspace-overview analytics-overview" aria-label="Analytics research workspace">
    <div class="workspace-overview-copy"><span class="workspace-kicker">RESEARCH WORKSPACE</span><h1>Analytics</h1><p>Move from participation evidence through positioning and signal context to risk validation.</p></div>
    <nav class="analytics-research-nav" aria-label="Analytics sections">
      ${segments.map(segment => `<button type="button" data-segment-key="${segment.key}" class="analytics-research-step${activeAnalyticsSegment === segment.key ? ' active' : ''}"${activeAnalyticsSegment === segment.key ? ' aria-current="step"' : ''} onclick="secJump('${segment.id}')"><span class="analytics-research-step-number">${segment.number}</span><span class="analytics-research-step-copy"><strong>${segment.title}</strong><small>${segment.question}</small></span><span class="analytics-research-step-arrow" aria-hidden="true">↘</span></button>`).join('')}
    </nav>
  </section>`;
};

ChainView.prototype.buildMarketOverviewHtml = function(activeSegment = app.ui.marketSegment || '', targets = {}) {
  const pulseTarget = targets.pulse || 'zone-structure';
  const snapshotTarget = targets.snapshot || 'zone-market-snapshot';
  return `<div class="workspace-overview market-overview" aria-label="Market research overview">
    <div class="workspace-overview-copy"><h1>Market Research</h1></div>
    <nav class="workspace-segment-nav market-segment-nav" aria-label="Market segments">
      <button type="button" data-market-key="pulse" data-segment-key="pulse" class="workspace-segment-link${activeSegment === 'pulse' ? ' active' : ''}"${activeSegment === 'pulse' ? ' aria-current="page"' : ''} onclick="secJump('${pulseTarget}')"><span class="workspace-segment-index">01</span><span><strong>Market Pulse</strong></span><span class="workspace-segment-arrow">↘</span></button>
      <button type="button" data-market-key="snapshot" data-segment-key="snapshot" class="workspace-segment-link${activeSegment === 'snapshot' ? ' active' : ''}"${activeSegment === 'snapshot' ? ' aria-current="page"' : ''} onclick="secJump('${snapshotTarget}')"><span class="workspace-segment-index">02</span><span><strong>Option Snapshot</strong></span><span class="workspace-segment-arrow">↘</span></button>
    </nav>
  </div>`;
};

const FNO_HOME_INDEX_FALLBACK = new Set([
  'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50', 'SENSEX', 'BANKEX', 'SENSEX50',
]);
const FNO_HOME_INDEX_ALIAS = {
  NIFTY: 'NIFTY 50',
  BANKNIFTY: 'NIFTY BANK',
  FINNIFTY: 'NIFTY FIN SERVICE',
  MIDCPNIFTY: 'NIFTY MIDCAP SELECT',
  NIFTYNXT50: 'NIFTY NEXT 50',
};
const INSTRUMENT_INTROS = Object.freeze({
  // NSE & BSE Indices
  'NIFTY': 'Flagship NSE equity index tracking 50 large-cap Indian companies across major sectors by free-float market capitalization.',
  'NIFTY 50': 'Flagship NSE equity index tracking 50 large-cap Indian companies across major sectors by free-float market capitalization.',
  'BANKNIFTY': 'NSE sectoral index tracking the most liquid and large-capitalized Indian banking stocks listed on the exchange.',
  'NIFTY BANK': 'NSE sectoral index tracking the most liquid and large-capitalized Indian banking stocks listed on the exchange.',
  'FINNIFTY': 'NSE sectoral index covering 20 Indian financial services companies including banks, NBFCs, insurers, and capital-market firms.',
  'NIFTY FINANCIAL SERVICES': 'NSE sectoral index covering 20 Indian financial services companies including banks, NBFCs, insurers, and capital-market firms.',
  'NIFTY FIN SERVICE': 'NSE sectoral index covering 20 Indian financial services companies including banks, NBFCs, insurers, and capital-market firms.',
  'MIDCPNIFTY': 'NSE index tracking the 25 largest and most liquid mid-cap stocks within the Nifty Midcap 150 universe.',
  'NIFTY MIDCAP SELECT': 'NSE index tracking the 25 largest and most liquid mid-cap stocks within the Nifty Midcap 150 universe.',
  'NIFTY MID SELECT': 'NSE index tracking the 25 largest and most liquid mid-cap stocks within the Nifty Midcap 150 universe.',
  'NIFTYNXT50': 'NSE index of the 50 companies immediately following the Nifty 50 in free-float market cap within the Nifty 100.',
  'NIFTY NEXT 50': 'NSE index of the 50 companies immediately following the Nifty 50 in free-float market cap within the Nifty 100.',
  'NIFTY 100': 'Broad NSE index representing the top 100 large-cap Indian stocks combining the Nifty 50 and Nifty Next 50.',
  'NIFTY 200': 'Broad NSE index capturing large- and mid-cap Indian equities across the Nifty 100 and Nifty Midcap 100.',
  'NIFTY 500': 'Broad NSE benchmark tracking the top 500 listed Indian companies, covering most of the exchange’s free-float market cap.',
  'NIFTY MIDCAP 100': 'NSE benchmark tracking the performance of 100 mid-capitalized Indian companies across diverse industries.',
  'NIFTY SMALLCAP 100': 'NSE benchmark tracking the performance of 100 small-capitalized Indian companies across diverse industries.',
  'NIFTY IT': 'NSE sectoral index tracking leading Indian information technology, software services, and consulting companies.',
  'NIFTY PHARMA': 'NSE sectoral index tracking major Indian pharmaceutical, API, and healthcare drug-manufacturing companies.',
  'NIFTY AUTO': 'NSE sectoral index representing Indian passenger, commercial, two-wheeler, and auto-component manufacturers.',
  'NIFTY FMCG': 'NSE sectoral index tracking Indian fast-moving consumer goods, food, beverage, and household-product leaders.',
  'NIFTY METAL': 'NSE sectoral index tracking major Indian ferrous and non-ferrous metal producers and mining companies.',
  'NIFTY ENERGY': 'NSE thematic index covering Indian power, oil & gas, coal, and renewable-energy companies.',
  'NIFTY REALTY': 'NSE sectoral index tracking major Indian residential and commercial real-estate developers.',
  'NIFTY PSU BANK': 'NSE sectoral index tracking public-sector banks controlled by the Government of India.',
  'NIFTY PVT BANK': 'NSE sectoral index tracking major Indian private-sector commercial banks.',
  'NIFTY MEDIA': 'NSE sectoral index tracking Indian broadcasting, publishing, entertainment, and digital media firms.',
  'NIFTY OIL & GAS': 'NSE sectoral index covering upstream, refining, marketing, and gas-distribution companies in India.',
  'NIFTY HEALTHCARE': 'NSE sectoral index tracking Indian hospitals, diagnostics, and pharmaceutical companies.',
  'NIFTY CONSUMER DURABLES': 'NSE sectoral index covering Indian appliances, electronics, footwear, and lifestyle durables makers.',
  'SENSEX': 'Benchmark BSE equity index tracking 30 of the largest, most actively traded Indian companies on the Bombay Stock Exchange.',
  'SENSEX50': 'BSE equity index tracking the 50 largest and most liquid companies listed on the Bombay Stock Exchange.',
  'BANKEX': 'BSE sectoral index tracking leading Indian banking stocks listed on the Bombay Stock Exchange.',
  'INDIA VIX': 'Implied-volatility index derived from Nifty 50 option prices, reflecting expected near-term (30-day) annualized market volatility.',

  // MCX Commodities
  'CRUDEOIL': 'MCX crude oil futures contract (100 barrels) quoted in INR per barrel; tracks global WTI/Brent benchmarks, OPEC+ supply, and EIA inventory cycles.',
  'CRUDEOILM': 'MCX mini crude oil futures contract (10 barrels) quoted in INR per barrel, offering smaller lot exposure to global crude oil price moves.',
  'GOLD': 'MCX standard gold futures (1 kg, quoted per 10 g in INR), driven by COMEX gold, US real yields, USD/INR, and safe-haven demand.',
  'GOLDM': 'MCX mini gold futures (100 g, quoted per 10 g in INR), tracking domestic bullion prices, COMEX gold, and USD/INR movements.',
  'GOLDGUINEA': 'MCX gold guinea futures (8 g coin contract in INR), tracking retail Indian bullion demand and global gold prices.',
  'GOLDPETAL': 'MCX gold petal futures (1 g contract in INR), providing small-ticket exposure to Indian spot gold trends.',
  'SILVER': 'MCX standard silver futures (30 kg, quoted per kg in INR), driven by precious-metal flows, industrial demand, COMEX silver, and USD/INR.',
  'SILVERM': 'MCX mini silver futures (5 kg, quoted per kg in INR), tracking COMEX silver, industrial demand, and domestic bullion premiums.',
  'SILVERMIC': 'MCX micro silver futures (1 kg, quoted per kg in INR), offering lower-margin exposure to silver price fluctuations.',
  'NATURALGAS': 'MCX natural gas futures (1,250 mmBtu) quoted in INR per mmBtu; tracks NYMEX Henry Hub, US weather forecasts, and weekly EIA storage reports.',
  'NATGASMINI': 'MCX mini natural gas futures (250 mmBtu) quoted in INR per mmBtu, tracking Henry Hub prices, weather, and storage data.',
  'COPPER': 'MCX copper futures (2.5 MT, quoted per kg in INR), a bellwether industrial metal sensitive to global manufacturing, China demand, and LME stocks.',
  'ALUMINIUM': 'MCX aluminium futures (5 MT, quoted per kg in INR), driven by LME prices, energy/smelting costs, auto, and construction demand.',
  'ALUMINI': 'MCX mini aluminium futures (1 MT, quoted per kg in INR), tracking LME aluminium prices and industrial demand.',
  'ZINC': 'MCX zinc futures (5 MT, quoted per kg in INR), used primarily for steel galvanizing and driven by infrastructure demand and LME inventories.',
  'ZINCMINI': 'MCX mini zinc futures (1 MT, quoted per kg in INR), offering smaller lot exposure to global zinc price trends.',
  'LEAD': 'MCX lead futures (5 MT, quoted per kg in INR), primarily driven by automotive/industrial battery demand and LME warehouse inventories.',
  'LEADMINI': 'MCX mini lead futures (1 MT, quoted per kg in INR), tracking LME lead prices and battery-sector demand.',
  'NICKEL': 'MCX nickel futures quoted in INR per kg, driven by stainless-steel and EV-battery demand plus LME supply conditions.',
  'COTTON': 'MCX cotton futures tracking domestic Indian cotton crop outlook, textile demand, exports, and global ICE cotton benchmarks.',
  'MENTHAOIL': 'MCX mentha oil futures (INR per kg), driven by Indian seasonal harvest arrivals, export orders, and pharma/flavor demand.',

  // NSE CDS Currency Pairs
  'USDINR': 'NSE CDS US Dollar / Indian Rupee futures (contract size: USD 1,000), shaped by RBI policy, Fed-RBI rate differentials, FII flows, and crude oil imports.',
  'EURINR': 'NSE CDS Euro / Indian Rupee futures (contract size: EUR 1,000), reflecting ECB vs RBI monetary policy, EUR/USD moves, and trade flows.',
  'GBPINR': 'NSE CDS British Pound / Indian Rupee futures (contract size: GBP 1,000), driven by BoE vs RBI policy, UK growth data, and GBP/USD trends.',
  'JPYINR': 'NSE CDS Japanese Yen / Indian Rupee futures (contract size: JPY 100,000, quoted per 100 JPY), sensitive to BoJ yield policy, carry trades, and risk sentiment.',
  'AUDINR': 'Currency pair measuring the Australian Dollar against the Indian Rupee, influenced by commodity prices, RBA policy, and risk appetite.',
  'CADINR': 'Currency pair measuring the Canadian Dollar against the Indian Rupee, sensitive to crude oil prices and Bank of Canada policy.',
  'CHFINR': 'Currency pair measuring the Swiss Franc against the Indian Rupee, driven by safe-haven flows and SNB monetary policy.',
  'SGDINR': 'Currency pair measuring the Singapore Dollar against the Indian Rupee, shaped by MAS exchange-rate policy and Asian trade flows.',
});
const INTRO_COLLAPSE_THRESHOLD = 220;

function _fnoHomeEscape(value) {
  return typeof escapeHtml === 'function'
    ? escapeHtml(String(value ?? ''))
    : String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

class FnoHomeView {
  constructor() {
    let savedTab = 'overview';
    try {
      const tb = String(localStorage.getItem('dashboard.fnoHomeTab') || '').trim().toLowerCase();
      if (['overview', 'financials', 'technical'].includes(tb)) savedTab = tb;
    } catch (_) {}
    this.activeTab = savedTab;
    this.subContextByTab = { overview: '', financials: '', technical: '' };
    this.analyticsFocus = '';
    this.symbol = '';
    this._rangeCache = new Map();
    this._rangePending = new Set();
    this._profileCache = new Map();
    this._profilePending = new Set();
    this._expandedIntroSymbol = '';
    this._breadthRangePromise = null;
    this._lastRangeSnapshot = null;
  }

  _fmtRangeNum(val) {
    const n = Number(val);
    if (val == null || val === '' || !Number.isFinite(n) || n <= 0) return '—';
    return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  _rangePct(low, high, ltp) {
    const lo = Number(low);
    const hi = Number(high);
    const px = Number(ltp);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(px) || hi <= lo) return 50;
    return Math.max(0, Math.min(100, ((px - lo) / (hi - lo)) * 100));
  }

  _lookupIndexRange(sym, payload = window.marketBreadth?.latestPayload) {
    const alias = String(FNO_HOME_INDEX_ALIAS[sym] || sym).trim().toUpperCase();
    const rows = [
      ...(Array.isArray(payload?.benchmarks) ? payload.benchmarks : []),
      ...(Array.isArray(payload?.derivativeIndices) ? payload.derivativeIndices : []),
      ...(Array.isArray(payload?.sectors) ? payload.sectors : []),
      ...(Array.isArray(payload?.allIndices) ? payload.allIndices : []),
    ];
    return rows.find((r) => {
      const idx = String(r?.index || '').trim().toUpperCase();
      const idxSym = String(r?.indexSymbol || '').trim().toUpperCase();
      return idx === alias || idxSym === alias || idx === sym || idxSym === sym;
    }) || null;
  }

  _resolveRangeValues(data = null, fallbackDayRange = null) {
    const d = data || this._lastRangeSnapshot || window.AppState?.wsState || {};
    const sym = String(d?.symbol || this.symbol || '').trim().toUpperCase();
    const isIndex = this._isIndexSymbol(sym);
    const cached = sym ? this._rangeCache.get(sym) : null;
    const liveIdx = isIndex && !cached ? this._lookupIndexRange(sym) : null;
    const fallback = cached || liveIdx || {};
    const dayFallback = fallbackDayRange && typeof fallbackDayRange === 'object' ? fallbackDayRange : {};
    const posNum = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const ltp = posNum(d?.spot) ?? posNum(fallback.ltp) ?? posNum(fallback.last);
    const open = posNum(d?.dayOpen) ?? posNum(dayFallback.open) ?? posNum(fallback.open);
    const high = posNum(d?.dayHigh) ?? posNum(dayFallback.high) ?? posNum(fallback.high);
    const low = posNum(d?.dayLow) ?? posNum(dayFallback.low) ?? posNum(fallback.low);
    const yearHigh = posNum(fallback.yearHigh);
    const yearLow = posNum(fallback.yearLow);
    return { sym, isIndex, ltp, open, high, low, yearHigh, yearLow };
  }

  renderChartRangesHtml(data = null, fallbackDayRange = null) {
    const d = data || this._lastRangeSnapshot || window.AppState?.wsState || {};
    const { isIndex, open, high, low, yearHigh, yearLow } = this._resolveRangeValues(data, fallbackDayRange);
    const em = typeof resolveExpectedMove === 'function' ? resolveExpectedMove(d) : null;
    if (open == null && high == null && low == null && yearHigh == null && yearLow == null && !em) return '';
    const prefix = isIndex ? '' : '₹';
    const fmt = (v) => (v != null ? `${prefix}${this._fmtRangeNum(v)}` : '—');
    const emLine = em
      ? (() => {
          const basisLabel = em.basis === 'straddle' ? 'ATM straddle breakeven' : '1σ IV expected move';
          const ivNote = em.basis === 'straddle' && em.iv1sd != null
            ? ` · 1σ IV ±${prefix}${this._fmtRangeNum(em.iv1sd)}${em.iv1sdPct != null ? ` (${em.iv1sdPct.toFixed(2)}%)` : ''}`
            : '';
          const title = `${basisLabel}: ${fmt(em.lower)} – ${fmt(em.upper)}${ivNote}`;
          const pctStr = em.movePct != null ? ` (${em.movePct.toFixed(2)}%)` : '';
          return `<div class="mc-range-line mc-range-em" title="${_fnoHomeEscape(title)}"><span class="mc-range-tag">EM</span> ±${_fnoHomeEscape(fmt(em.move))}${_fnoHomeEscape(pctStr)} · ${_fnoHomeEscape(fmt(em.lower))}–${_fnoHomeEscape(fmt(em.upper))}</div>`;
        })()
      : '';
    const coreLines = (open == null && high == null && low == null && yearHigh == null && yearLow == null)
      ? ''
      : `<div class="mc-range-line mc-range-52w"><span class="mc-range-tag">52W</span> H <span class="ohlc-h">${_fnoHomeEscape(fmt(yearHigh))}</span> · L <span class="ohlc-l">${_fnoHomeEscape(fmt(yearLow))}</span></div>
      <div class="mc-range-line mc-range-day">O <span class="ohlc-o">${_fnoHomeEscape(fmt(open))}</span> · L <span class="ohlc-l">${_fnoHomeEscape(fmt(low))}</span> · H <span class="ohlc-h">${_fnoHomeEscape(fmt(high))}</span></div>`;
    return `${coreLines}${emLine ? `\n      ${emLine}` : ''}`;
  }

  _cacheBreadthIndexRanges(payload) {
    if (!payload) return;
    const rows = [
      ...(Array.isArray(payload.benchmarks) ? payload.benchmarks : []),
      ...(Array.isArray(payload.derivativeIndices) ? payload.derivativeIndices : []),
      ...(Array.isArray(payload.sectors) ? payload.sectors : []),
      ...(Array.isArray(payload.allIndices) ? payload.allIndices : []),
    ];
    for (const row of rows) {
      const idx = String(row?.index || '').trim().toUpperCase();
      if (idx) this._rangeCache.set(idx, row);
    }
    for (const [fnoSym, alias] of Object.entries(FNO_HOME_INDEX_ALIAS)) {
      const match = this._lookupIndexRange(fnoSym, payload);
      if (match) this._rangeCache.set(fnoSym, match);
      else if (alias && this._rangeCache.has(alias)) this._rangeCache.set(fnoSym, this._rangeCache.get(alias));
    }
  }

  async _ensureRangeData(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || this._rangeCache.has(sym) || this._rangePending.has(sym)) return;
    if (typeof fetch !== 'function') return;
    const isIndex = this._isIndexSymbol(sym);
    if (isIndex) {
      if (window.marketBreadth?.latestPayload) {
        this._cacheBreadthIndexRanges(window.marketBreadth.latestPayload);
        if (this._rangeCache.has(sym)) {
          this.patchRanges();
          return;
        }
      }
      if (this._breadthRangePromise) return;
      this._rangePending.add(sym);
      this._breadthRangePromise = fetch('/api/market/breadth', { cache: 'no-store' })
        .then((resp) => (resp.ok ? resp.json() : null))
        .then((payload) => {
          if (payload) {
            this._cacheBreadthIndexRanges(payload);
            this.patchRanges();
          }
        })
        .catch(() => {})
        .finally(() => {
          this._rangePending.delete(sym);
          this._breadthRangePromise = null;
        });
      return;
    }
    this._rangePending.add(sym);
    try {
      const resp = await fetch(`/api/equity/quote?symbol=${encodeURIComponent(sym)}`, { cache: 'no-store' });
      if (!resp.ok) return;
      const payload = await resp.json();
      if (payload && typeof payload === 'object') {
        this._rangeCache.set(sym, payload);
        if (sym === this.symbol) this.patchRanges();
      }
    } catch (_) {
    } finally {
      this._rangePending.delete(sym);
    }
  }

  renderSymbolTagsHtml(symbol = this.symbol) {
    const sym = String(symbol || this.symbol || window.AppState?.wsState?.symbol || '').trim().toUpperCase();
    if (!sym) return '';
    const isIndex = this._isIndexSymbol(sym);
    const cached = this._rangeCache.get(sym) || null;
    const idxSnap = isIndex ? (cached || this._lookupIndexRange(sym)) : null;
    const rawTags = isIndex
      ? ['NSE Index', idxSnap?.label]
      : cached
        ? [cached.macro, cached.sector, cached.basicIndustry || cached.industry, cached.index]
        : [];
    const seen = new Set();
    const tags = rawTags.filter((t) => {
      const clean = String(t || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return tags.map((t) => `<span class="eqs-tag">${_fnoHomeEscape(t)}</span>`).join('');
  }

  renderSymbolIsinText(symbol = this.symbol, quote = null) {
    const mode = window.dashboardInstrumentMode || 'equity';
    if (mode === 'commodity' || mode === 'currency') return '';
    const sym = String(symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
    if (!sym || this._isIndexSymbol(sym)) return '';
    const q = (quote && typeof quote === 'object') ? quote : (this._rangeCache.get(sym) || null);
    return String(q?.isin || '').trim().toUpperCase();
  }

  patchSymbolIsin(symbol = this.symbol, quote = null) {
    const isinEl = typeof document !== 'undefined' ? document.getElementById('fno-symbol-isin') : null;
    if (!isinEl) return;
    const isin = this.renderSymbolIsinText(symbol, quote);
    if (isinEl.textContent !== isin) isinEl.textContent = isin;
    isinEl.hidden = !isin;
  }

  patchSymbolTags(symbol = this.symbol) {
    const mode = window.dashboardInstrumentMode || 'equity';
    const sym = String(symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
    if (mode === 'equity') {
      const tagsEl = typeof document !== 'undefined' ? document.getElementById('fno-symbol-tags') : null;
      if (tagsEl) {
        const html = this.renderSymbolTagsHtml(sym);
        if (tagsEl.innerHTML !== html) tagsEl.innerHTML = html;
        tagsEl.hidden = !html;
      }
    }
    this.patchSymbolIsin(sym);
    this.patchSymbolIntro(sym, mode);
  }

  _introCacheKey(symbol = this.symbol) {
    return String(symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
  }

  _marketCapTier(marketCapInr) {
    const cr = Number(marketCapInr) / 1e7;
    if (!Number.isFinite(cr) || cr <= 0) return '';
    if (cr >= 50000) return 'large-cap';
    if (cr >= 10000) return 'mid-cap';
    return 'small-cap';
  }

  _buildStockFallbackIntro(sym, quote = null) {
    const q = (quote && typeof quote === 'object') ? quote : (this._rangeCache.get(sym) || null);
    if (!q || typeof q !== 'object') {
      return `${sym} is an Indian listed equity. Loading company profile details…`;
    }
    const name = String(q.companyName || sym).trim();
    const exchange = String(q.source || 'NSE').trim().toUpperCase();
    const tier = this._marketCapTier(q.marketCap);
    const descPart = tier ? `${tier} ${exchange}-listed company` : `${exchange}-listed company`;
    const industry = String(q.basicIndustry || q.industry || '').trim();
    const sector = String(q.sector || q.macro || '').trim();
    let businessClause = '';
    if (industry && sector && industry.toLowerCase() !== sector.toLowerCase()) {
      businessClause = ` operating in ${industry} (${sector})`;
    } else if (industry || sector) {
      businessClause = ` operating in ${industry || sector}`;
    }
    const index = String(q.index || '').trim();
    const indexClause = index && !/^BSE(?:\s+\d+)?$/i.test(index) ? ` and a constituent of ${index}` : '';
    return `${name} is a ${descPart}${businessClause}${indexClause}.`;
  }

  getInstrumentIntroText(symbol = this.symbol, mode = (window.dashboardInstrumentMode || 'equity'), quote = null) {
    const sym = this._introCacheKey(symbol);
    if (!sym) return '';
    const activeMode = String(mode || 'equity').toLowerCase();
    if (INSTRUMENT_INTROS[sym]) return INSTRUMENT_INTROS[sym];
    const alias = FNO_HOME_INDEX_ALIAS[sym];
    if (alias && INSTRUMENT_INTROS[alias]) return INSTRUMENT_INTROS[alias];

    if (activeMode === 'commodity') {
      return `${sym} is an MCX-listed commodity futures contract quoted in INR, tracking domestic supply-demand and corresponding global benchmark prices.`;
    }
    if (activeMode === 'currency') {
      if (sym.length === 6 && sym.endsWith('INR')) {
        return `${sym.slice(0, 3)}/${sym.slice(3)} currency futures contract on NSE CDS, tracking exchange-rate moves driven by central-bank policy, inflation, and capital flows.`;
      }
      return `${sym} is an NSE CDS currency derivative tracking foreign-exchange movements against the Indian Rupee.`;
    }
    if (this._isIndexSymbol(sym)) {
      const idxSnap = this._lookupIndexRange(sym);
      const label = String(idxSnap?.index || sym).trim();
      const exch = sym.startsWith('BSE ') || sym.startsWith('S&P BSE ') ? 'BSE' : 'NSE';
      return `${label} is an ${exch} equity index tracking the performance of its constituent Indian listed stocks.`;
    }

    const q = (quote && typeof quote === 'object') ? quote : (this._rangeCache.get(sym) || null);
    const cachedProfile = this._profileCache.get(sym);
    const directDesc = String(q?.description || cachedProfile?.description || '').trim();
    if (directDesc) return directDesc;
    return this._buildStockFallbackIntro(sym, q);
  }

  async _ensureProfileData(symbol, mode = (window.dashboardInstrumentMode || 'equity')) {
    const sym = this._introCacheKey(symbol);
    const activeMode = String(mode || 'equity').toLowerCase();
    if (!sym || activeMode === 'commodity' || activeMode === 'currency' || this._isIndexSymbol(sym)) return;
    if (this._profileCache.has(sym) || this._profilePending.has(sym)) return;
    const cachedQuote = this._rangeCache.get(sym);
    if (cachedQuote?.description) {
      this._profileCache.set(sym, { description: String(cachedQuote.description).trim() });
      return;
    }
    if (typeof fetch !== 'function') return;
    this._profilePending.add(sym);
    try {
      const resp = await fetch(`/api/equity/profile?symbol=${encodeURIComponent(sym)}`, { cache: 'no-store' });
      if (!resp.ok) {
        this._profileCache.set(sym, null);
        return;
      }
      const payload = await resp.json();
      const desc = String(payload?.description || '').trim();
      this._profileCache.set(sym, desc ? payload : null);
      if (sym === this._introCacheKey(this.symbol)) {
        this.patchSymbolIntro(sym, window.dashboardInstrumentMode || activeMode);
      }
    } catch (_) {
      // Do not permanently cache transient network failures inside a session.
    } finally {
      this._profilePending.delete(sym);
    }
  }

  renderSymbolIntroHtml(symbol = this.symbol, mode = (window.dashboardInstrumentMode || 'equity'), quote = null) {
    const sym = this._introCacheKey(symbol);
    const text = this.getInstrumentIntroText(sym, mode, quote);
    if (!text) return '';
    const isLong = text.length > INTRO_COLLAPSE_THRESHOLD;
    const isExpanded = Boolean(isLong && this._expandedIntroSymbol === sym);
    const toggleHtml = isLong
      ? ` <button type="button" class="fno-intro-toggle" data-intro-symbol="${_fnoHomeEscape(sym)}" aria-expanded="${isExpanded}" onclick="window.fnoHomeView?.toggleIntroExpanded(this.dataset.introSymbol)">${isExpanded ? 'Less' : 'More'}</button>`
      : '';
    return `<p class="fno-symbol-intro-text${isExpanded ? ' is-expanded' : ''}" data-intro-symbol="${_fnoHomeEscape(sym)}">${_fnoHomeEscape(text)}</p>${toggleHtml}`;
  }

  toggleIntroExpanded(symbol = this.symbol) {
    const sym = this._introCacheKey(symbol);
    this._expandedIntroSymbol = this._expandedIntroSymbol === sym ? '' : sym;
    this.patchSymbolIntro(sym, window.dashboardInstrumentMode || 'equity');
  }

  patchSymbolIntro(symbol = this.symbol, mode = (window.dashboardInstrumentMode || 'equity'), quote = null) {
    const sym = this._introCacheKey(symbol);
    const el = typeof document !== 'undefined' ? document.getElementById('fno-symbol-intro') : null;
    if (el) {
      const html = this.renderSymbolIntroHtml(sym, mode, quote);
      if (el.innerHTML !== html) el.innerHTML = html;
      el.hidden = !html;
    }
    this._ensureProfileData(sym, mode);
  }

  _fmtMetricNum(v, digits = 2) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  _fmtMetricVol(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
    if (n >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
    return n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }

  _fmtMetricCr(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return `₹${(n / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  }

  renderEquityMetricsHtml(symbol = this.symbol, allowCash = false) {
    if (!allowCash && (window.dashboardInstrumentMode || 'equity') !== 'equity') return '';
    const sym = String(symbol || this.symbol || window.AppState?.wsState?.symbol || '').trim().toUpperCase();
    if (!sym || this._isIndexSymbol(sym)) return '';
    const q = this._rangeCache.get(sym);
    if (!q || typeof q !== 'object') return '';
    return `<div class="eqs-metrics-grid fno-equity-metrics-grid">
      <div class="eqs-metric"><span>Prev Close</span><strong>₹${_fnoHomeEscape(this._fmtMetricNum(q.prevClose))}</strong></div>
      <div class="eqs-metric"><span>VWAP</span><strong>₹${_fnoHomeEscape(this._fmtMetricNum(q.vwap))}</strong></div>
      <div class="eqs-metric"><span>Volume</span><strong>${_fnoHomeEscape(this._fmtMetricVol(q.volume))}</strong><small>${_fnoHomeEscape(this._fmtMetricCr(q.tradedValue))}</small></div>
      <div class="eqs-metric"><span>Delivery %</span><strong>${q.deliveryPct != null ? `${this._fmtMetricNum(q.deliveryPct)}%` : '—'}</strong><small>${_fnoHomeEscape(this._fmtMetricVol(q.deliveryQty))} shares</small></div>
      <div class="eqs-metric"><span>Market Cap</span><strong>${_fnoHomeEscape(this._fmtMetricCr(q.marketCap))}</strong><small>FF: ${_fnoHomeEscape(this._fmtMetricCr(q.freeFloatCap))}</small></div>
      <div class="eqs-metric"><span>P/E Ratio</span><strong>${q.pe != null ? this._fmtMetricNum(q.pe) : '—'}</strong><small>Sector P/E: ${q.sectorPe != null ? this._fmtMetricNum(q.sectorPe) : '—'}</small></div>
      <div class="eqs-metric"><span>Volatility</span><strong>${q.annualVol != null ? `${this._fmtMetricNum(q.annualVol)}% ann.` : '—'}</strong><small>Daily: ${q.dailyVol != null ? `${this._fmtMetricNum(q.dailyVol)}%` : '—'}</small></div>
      <div class="eqs-metric"><span>Price Band</span><strong>${_fnoHomeEscape(q.priceBand || '—')}</strong><small>FV ₹${q.faceValue != null ? this._fmtMetricNum(q.faceValue, 0) : '—'} · Margin ${q.applicableMargin != null ? `${this._fmtMetricNum(q.applicableMargin)}%` : '—'}</small></div>
    </div>`;
  }

  patchEquityMetrics(symbol = this.symbol) {
    const slot = typeof document !== 'undefined' ? document.getElementById('fno-equity-metrics-slot') : null;
    if (!slot) return;
    const html = this.renderEquityMetricsHtml(symbol);
    if (slot.innerHTML !== html) slot.innerHTML = html;
    slot.hidden = !html || this._effectiveTab(this.activeTab) !== 'overview';
  }

  patchRanges(data = null) {
    if (data && typeof data === 'object') this._lastRangeSnapshot = data;
    if ((window.dashboardInstrumentMode || 'equity') !== 'equity') return;
    const sym = String(data?.symbol || this._lastRangeSnapshot?.symbol || this.symbol || window.AppState?.wsState?.symbol || '').trim().toUpperCase();
    if (sym) this.symbol = sym;
    const rangesEl = document.querySelector?.('#verdict-mini-chart .verdict-mini-chart-ranges');
    if (rangesEl) {
      const nextHtml = this.renderChartRangesHtml(data || this._lastRangeSnapshot);
      if (rangesEl.innerHTML !== nextHtml) rangesEl.innerHTML = nextHtml;
      if (nextHtml) rangesEl.removeAttribute?.('data-empty');
      else rangesEl.setAttribute?.('data-empty', 'true');
    }
    this.patchSymbolTags(sym);
    this.patchEquityMetrics(sym);
    if (sym) this._ensureRangeData(sym);
  }

  _isIndexSymbol(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return true;
    if (FNO_HOME_INDEX_FALLBACK.has(sym) || sym.startsWith('NIFTY ') || sym.startsWith('INDIA ')) return true;
    if (typeof window.equityStockView?._isIndexSymbol === 'function') {
      return Boolean(window.equityStockView._isIndexSymbol(sym));
    }
    return false;
  }

  renderUnifiedCashDashboard(eqs, quote = null) {
    if (!eqs || typeof document === 'undefined') return false;
    const dashboard = document.getElementById('dashboard');
    if (!dashboard) return false;
    const oldView = document.getElementById('equity-stock-view');
    if (oldView) oldView.hidden = true;
    dashboard.style.display = 'block';

    const existingGrid = dashboard.querySelector?.('.market-header-grid');
    const q = quote || {};
    const sym = String(eqs.symbol || this.symbol || 'RELIANCE').trim().toUpperCase();
    this.symbol = sym;
    const isIndex = eqs._isIndexSymbol(sym);
    const idxSnap = isIndex ? eqs._getIndexSnapshot(sym) : null;
    const ltp = Number(q.ltp);
    const hasLtp = Number.isFinite(ltp) && ltp > 0;
    const heroLtp = isIndex ? Number(idxSnap?.last) : ltp;
    const hasHeroLtp = Number.isFinite(heroLtp) && heroLtp > 0;
    const chg = Number(q.change);
    const pct = Number(q.pctChange);
    const heroPct = isIndex ? Number(idxSnap?.percentChange) : pct;
    const tab = eqs.activeTab || 'overview';
    const subctx = eqs._getActiveSubContext(tab);
    const chartLayout = eqs.chartTwoCol ? '2col' : '1col';
    if (q && typeof q === 'object' && hasLtp) this._rangeCache.set(sym, q);

    const rawTags = isIndex
      ? ['NSE Index', idxSnap?.label]
      : [q.macro, q.sector, q.basicIndustry || q.industry, q.index];
    const seenTags = new Set();
    const tags = rawTags.filter((t) => {
      const clean = String(t || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seenTags.has(key)) return false;
      seenTags.add(key);
      return true;
    });
    const metricsHtml = !isIndex && hasLtp ? this.renderEquityMetricsHtml(sym, true) : '';
    const updatedLabel = isIndex
      ? 'NSE Index Snapshot'
      : (q.lastUpdated ? `${q.lastUpdated}${q.source === 'BSE' ? ' · BSE' : ''}${q.stale ? ' · cached' : ''}` : (q.source === 'BSE' ? 'BSE Cash Equity' : 'NSE Cash Equity'));
    const subctxHtml = eqs._renderSubContextHtml(tab);
    const chgCls = Number.isFinite(heroPct) ? (heroPct >= 0 ? 'chg-pos' : 'chg-neg') : '';
    const spotTrigger = !isIndex
      ? `role="button" tabindex="0" title="Click to open ${_fnoHomeEscape(sym)} spot investigation" onclick="window.openMarketInvestigation?.('spot')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.openMarketInvestigation?.('spot');}"`
      : '';
    const spotText = hasHeroLtp
      ? (isIndex ? _fnoHomeEscape(eqs._fmtNum(heroLtp)) : `₹${_fnoHomeEscape(eqs._fmtNum(heroLtp))}`)
      : '—';
    const chgRowHtml = Number.isFinite(heroPct)
      ? `<span class="spot-change-row">
          ${!isIndex && Number.isFinite(chg) ? `<span id="spot-chg-pts" class="chg-token ${chgCls}">${chg >= 0 ? '+' : ''}${eqs._fmtNum(chg)}</span>` : ''}
          <span id="spot-chg-pct" class="chg-token ${chgCls}">${heroPct >= 0 ? '▲' : '▼'} ${Math.abs(heroPct).toFixed(2)}%</span>
        </span>`
      : '';
    const spotBlockInner = `<span class="spot-row" ${spotTrigger}>
        <span id="topbar-spot" class="spot${heroPct < 0 ? ' bearish' : ''}">${spotText}</span>
        ${chgRowHtml}
      </span>
      <span class="spot-meta-row">
        <span class="spot-meta">${isIndex ? 'NSE Index' : 'Lot <b id="topbar-lot-size">1</b>'}</span>
        <span class="spot-meta">${_fnoHomeEscape(q.source === 'BSE' ? 'BSE EQ' : isIndex ? 'Index' : 'NSE EQ')}</span>
      </span>`;
    const companyLabel = isIndex
      ? (idxSnap?.index || sym)
      : (q.companyName || (hasLtp ? sym : 'Cash Equity'));
    const tagsHtml = tags.map((t) => `<span class="eqs-tag">${_fnoHomeEscape(t)}</span>`).join('');
    const isinText = isIndex ? '' : String(q.isin || '').trim().toUpperCase();
    const introHtml = this.renderSymbolIntroHtml(sym, 'stock', q);
    if (!isIndex && sym) this._ensureProfileData(sym, 'stock');

    // Fast path: patch quote/name/tags/metrics in place without detaching live
    // News, Market Breadth, or Technical Analysis DOM subtrees.
    const sameCashGrid = Boolean(
      existingGrid
      && existingGrid.dataset?.fnoCashOnly === 'true'
      && existingGrid.dataset?.fnoCashSymbol === sym
    );
    if (sameCashGrid && existingGrid.querySelector('.spot-block')) {
      const sb = existingGrid.querySelector('.spot-block');
      if (sb) sb.innerHTML = spotBlockInner;
      const sn = existingGrid.querySelector('.active-symbol-pill .symbol-name');
      if (sn && sn.textContent !== companyLabel) sn.textContent = companyLabel;
      const isinEl = existingGrid.querySelector('#fno-symbol-isin');
      if (isinEl) {
        if (isinEl.textContent !== isinText) isinEl.textContent = isinText;
        isinEl.hidden = !isinText;
      }
      const pill = existingGrid.querySelector('.active-symbol-pill');
      if (pill && pill.title !== companyLabel) pill.title = companyLabel;
      const tagsEl = existingGrid.querySelector('#fno-symbol-tags');
      if (tagsEl) {
        if (tagsEl.innerHTML !== tagsHtml) tagsEl.innerHTML = tagsHtml;
        tagsEl.hidden = !tagsHtml;
      }
      const introEl = existingGrid.querySelector('#fno-symbol-intro');
      if (introEl) {
        if (introEl.innerHTML !== introHtml) introEl.innerHTML = introHtml;
        introEl.hidden = !introHtml;
      }
      const upd = existingGrid.querySelector('.topbar-feed-update .time-val');
      if (upd && upd.textContent !== updatedLabel) upd.textContent = updatedLabel;
      const mSlot = existingGrid.querySelector('#fno-equity-metrics-slot');
      if (mSlot) {
        if (mSlot.innerHTML !== metricsHtml) mSlot.innerHTML = metricsHtml;
        mSlot.hidden = !metricsHtml || tab !== 'overview';
      }
      const tabsRow = existingGrid.querySelector('#fno-tab-subcontext');
      if (tabsRow && tabsRow.innerHTML !== subctxHtml) tabsRow.innerHTML = subctxHtml;
      existingGrid.dataset.fnoTab = tab;
      existingGrid.dataset.fnoSubctx = subctx;
      existingGrid.dataset.eqsChartLayout = chartLayout;
      // This fast path can run when a cash-only symbol reuses the dashboard
      // grid from the prior instrument/context. Keep panel visibility in
      // sync with the tab even though the grid itself is not rebuilt.
      const overviewSlot = existingGrid.querySelector('#eqs-overview-hero-slot');
      const newsSlot = existingGrid.querySelector('#eqs-news-slot');
      const metricsSlot = existingGrid.querySelector('#fno-equity-metrics-slot');
      const financialsSlot = existingGrid.querySelector('#fno-financials-slot');
      const technicalHost = existingGrid.querySelector('#home-technical-analysis');
      const breadthSlot = existingGrid.querySelector('#fno-breadth-slot');
      if (overviewSlot) overviewSlot.hidden = tab !== 'overview';
      if (newsSlot) newsSlot.hidden = tab !== 'overview';
      if (metricsSlot) metricsSlot.hidden = tab !== 'overview' || !metricsHtml;
      if (financialsSlot) financialsSlot.hidden = tab !== 'financials';
      if (technicalHost) technicalHost.hidden = tab !== 'technical';
      if (breadthSlot) breadthSlot.hidden = tab !== 'overview';
      return true;
    }

    // Preserve live shared nodes before rewriting #dashboard innerHTML.
    const newsCard = document.querySelector?.('.commodity-news') || eqs._parkedNewsCard || null;
    if (newsCard && dashboard.contains(newsCard)) {
      eqs._parkedNewsCard = newsCard;
      newsCard.remove();
    }
    const breadthPanel = document.getElementById('market-breadth-panel') || eqs._parkedBreadthPanel || null;
    if (breadthPanel && dashboard.contains(breadthPanel)) {
      eqs._parkedBreadthPanel = breadthPanel;
      breadthPanel.remove();
    }
    const techHost = document.getElementById('home-technical-analysis') || eqs._parkedTechHost || null;
    if (techHost && dashboard.contains(techHost)) {
      eqs._parkedTechHost = techHost;
      techHost.remove();
    }
    const tickerData = window.AppState?.wsState || { symbol: sym, indexQuotes: {} };
    const tickerHtml = typeof renderIndexTicker === 'function' ? renderIndexTicker(tickerData) : '';
    const symbolSelectOptions = eqs._renderSymbolSelectOptions(sym);
    const chartCardHtml = eqs._renderChartCardHtml(sym, isIndex, isIndex
      ? { open: idxSnap?.open, low: idxSnap?.low, high: idxSnap?.high, yearHigh: idxSnap?.yearHigh, yearLow: idxSnap?.yearLow }
      : { open: q.open, low: q.low, high: q.high, yearHigh: q.yearHigh, yearLow: q.yearLow });
    const modeSwitchHtml = eqs._modeSwitchHtml();

    dashboard.innerHTML = `<div class="market-header-grid" data-fno-home-tabs="true" data-fno-cash-only="true" data-fno-cash-symbol="${_fnoHomeEscape(sym)}" data-fno-tab="${_fnoHomeEscape(tab)}" data-fno-subctx="${_fnoHomeEscape(subctx)}" data-eqs-chart-layout="${chartLayout}">
      <div class="topbar-marketline">${modeSwitchHtml}${tickerHtml}
        <div class="expiry-strip topbar-feed-update">
          <div class="expiry-pill"><span class="expiry-pill-label">Feed</span><span class="feed-status-pill" data-status="polling">${isIndex ? 'NSE INDEX' : 'CASH EQ'}</span></div>
          <div class="expiry-pill"><span class="expiry-pill-label">Updated</span><span class="expiry-pill-val time-val">${_fnoHomeEscape(updatedLabel)}</span></div>
        </div>
      </div>
      <div class="market-header-instrument-row">
        <div id="sec-topbar" class="top-bar equity-topbar">
          <div class="topbar-primary">
            <div class="topbar-instrument-grid">
              <div class="instrument-picker-stack">
                <div class="active-symbol-pill" title="${_fnoHomeEscape(companyLabel)}">
                  <select id="eqs-symbol-select" class="symbol symbol-select" aria-label="Select equity stock or index" onchange="window.equityStockView?.select(this.value)">${symbolSelectOptions}</select>
                  <span class="symbol-name">${_fnoHomeEscape(companyLabel)}</span>
                  <span id="fno-symbol-isin" class="symbol-isin"${isinText ? '' : ' hidden'}>${_fnoHomeEscape(isinText)}</span>
                </div>
              </div>
              <span class="spot-block">${spotBlockInner}</span>
              <div id="fno-symbol-tags" class="eqs-tags fno-symbol-tags"${tagsHtml ? '' : ' hidden'}>${tagsHtml}</div>
              <div id="fno-symbol-intro" class="fno-symbol-intro"${introHtml ? '' : ' hidden'}>${introHtml}</div>
              <div class="commodity-inventory-slot"></div>
            </div>
          </div>
        </div>
        ${eqs.lastError ? `<div class="eqs-error">${_fnoHomeEscape(eqs.lastError)}</div>` : ''}
        <div id="fno-home-tabs-row" class="eqs-tabs-row fno-home-tabs-row">
          <div class="eqs-tabs" role="tablist" aria-label="Equity analysis section">
            <button type="button" role="tab" data-fno-tab="overview" class="${tab === 'overview' ? 'active' : ''}" aria-selected="${tab === 'overview'}" onclick="window.equityStockView?.setTab('overview')">Overview</button>
            <button type="button" role="tab" data-fno-tab="technical" class="${tab === 'technical' ? 'active' : ''}" aria-selected="${tab === 'technical'}" onclick="window.equityStockView?.setTab('technical')">Technical</button>
            <button type="button" role="tab" data-fno-tab="financials" class="${tab === 'financials' ? 'active' : ''}" aria-selected="${tab === 'financials'}" onclick="window.equityStockView?.setTab('financials')">Financials</button>
          </div>
          <div id="fno-tab-subcontext" class="eqs-tab-subcontext" role="navigation" aria-label="Equity section sub-context">${subctxHtml}</div>
        </div>
        <div id="eqs-overview-hero-slot" class="eqs-overview-hero-slot"${tab !== 'overview' ? ' hidden' : ''}>${chartCardHtml}</div>
        <div id="fno-equity-metrics-slot" class="fno-equity-metrics-slot"${metricsHtml && tab === 'overview' ? '' : ' hidden'}>${metricsHtml}</div>
      </div>
      <div id="eqs-news-slot"${tab !== 'overview' ? ' hidden' : ''}></div>
      <div id="fno-breadth-slot" class="fno-breadth-slot"${tab !== 'overview' ? ' hidden' : ''}></div>
      <div id="fno-financials-slot" class="fno-financials-slot"${tab !== 'financials' ? ' hidden' : ''}></div>
      <section id="home-technical-analysis" class="home-technical-analysis" aria-label="Technical Analysis"${tab !== 'technical' ? ' hidden' : ''}></section>
    </div>`;

    const grid = dashboard.querySelector('.market-header-grid');
    if (newsCard) {
      const nSlot = grid?.querySelector('#eqs-news-slot');
      if (nSlot) { newsCard.hidden = false; nSlot.appendChild(newsCard); eqs._parkedNewsCard = null; }
    }
    if (breadthPanel) {
      const bSlot = grid?.querySelector('#fno-breadth-slot');
      if (bSlot) { breadthPanel.hidden = false; bSlot.appendChild(breadthPanel); eqs._parkedBreadthPanel = null; }
    } else if (window.marketBreadth?.placePanel) {
      window.marketBreadth.placePanel(dashboard);
    }
    if (techHost) {
      const tSlot = grid?.querySelector('#home-technical-analysis');
      if (tSlot && tSlot !== techHost) {
        tSlot.replaceWith(techHost);
        techHost.hidden = tab !== 'technical';
        eqs._parkedTechHost = null;
      }
    }
    if (subctx === 'heatmap') {
      const hm = grid?.querySelector('#fno-breadth-slot .mb-heatmap-details');
      if (hm && hm.tagName === 'DETAILS') hm.open = true;
    } else if (subctx === 'matrix') {
      const mx = grid?.querySelector('#home-technical-analysis .ta-matrix-details');
      if (mx && mx.tagName === 'DETAILS') mx.open = true;
    }
    if (tab === 'financials') {
      const finSlot = grid?.querySelector('#fno-financials-slot');
      if (finSlot) {
        if (isIndex) {
          finSlot.innerHTML = '<div class="eqf-empty">Financial statements are available for individual stocks. Select a stock (e.g. RELIANCE, MOTHERSON, TCS).</div>';
        } else if (window.equityFinancialsView?.lastSymbol === sym && window.equityFinancialsView?.cache?.has(sym)) {
          window.equityFinancialsView.lastContainerId = 'fno-financials-slot';
          window.equityFinancialsView.render(finSlot, window.equityFinancialsView.cache.get(sym));
        } else {
          window.equityFinancialsView?.load(sym, false, finSlot);
        }
      }
    } else if (tab === 'technical' && window.syncHomeTechnicalAnalysis) {
      window.syncHomeTechnicalAnalysis({ symbol: sym });
    } else if (tab === 'overview') {
      eqs._loadEquityChart(sym);
      if (subctx === 'chart' && eqs.chartTwoCol) eqs._loadEquitySecondaryChart(sym);
    }
    return true;
  }

  _isCommodityMode() {
    return (window.dashboardInstrumentMode || 'equity') === 'commodity';
  }

  _isTabbedHomeMode() {
    const mode = window.dashboardInstrumentMode || 'equity';
    return mode === 'equity' || mode === 'commodity';
  }

  _effectiveTab(tab = this.activeTab) {
    if (tab === 'financials' && this._isCommodityMode()) return 'overview';
    return ['overview', 'financials', 'technical'].includes(tab) ? tab : 'overview';
  }

  _activeSymbolFallback() {
    return this._isCommodityMode()
      ? (window.commodityActiveSymbol || '')
      : (window.AppState?.wsState?.symbol || '');
  }

  _getSubContextItems(tab = this.activeTab, symbol = this.symbol) {
    if (tab === 'market') {
      const isCommodity = this._isCommodityMode();
      const items = [
        { key: 'pulse', label: 'Market Pulse', target: isCommodity ? 'commodity-market-pulse-section' : 'zone-structure' },
        { key: 'snapshot', label: 'Option Snapshot', target: isCommodity ? 'commodity-option-chain' : 'zone-market-snapshot' },
      ];
      if (!isCommodity) {
        items.push(
          { key: 'breadth', label: 'Market Breadth', target: 'fno-breadth-slot' },
          { key: 'heatmap', label: 'Sectoral Heatmap', target: 'fno-breadth-slot' },
        );
      }
      return items;
    }
    if (tab === 'analytics') {
      return [
        { key: 'flow', label: 'Participation', target: 'zone-capital-flow' },
        { key: 'institutional', label: 'Institutional', target: 'zone-institutional' },
        { key: 'advanced', label: 'Signal analysis', target: 'zone-advanced-analytics' },
        { key: 'simulator', label: 'Strategy & Simulator', target: 'strategy-simulator-card' },
        { key: 'validation', label: 'Risk validation', target: 'zone-confirmation' },
      ];
    }
    if (tab === 'financials') {
      if (this._isIndexSymbol(symbol)) {
        return [{ key: '', label: 'Individual stocks only', disabled: true }];
      }
      return [
        { key: 'ratios', label: 'Key Ratios' },
        { key: 'statements', label: 'Statements' },
        { key: 'dividends', label: 'Dividends' },
        { key: 'earnings', label: 'Earnings' },
      ];
    }
    if (tab === 'technical') {
      return [
        { key: 'summary', label: 'Summary' },
        { key: 'indicators', label: 'Indicators' },
        { key: 'ma', label: 'Moving Averages' },
        { key: 'pivots', label: 'Pivot Points' },
        { key: 'matrix', label: 'All Timeframes' },
      ];
    }
    return [
      { key: 'chart', label: 'Chart & Horizon' },
      { key: 'levels', label: 'Levels' },
      { key: 'confirmation', label: 'Confirmation' },
      { key: 'news', label: 'Latest News' },
    ];
  }

  _getActiveSubContext(tab = this.activeTab, symbol = this.symbol) {
    if (tab === 'market') {
      const seg = String(typeof app !== 'undefined' && app.ui ? app.ui.marketSegment : '').trim().toLowerCase();
      return ['pulse', 'snapshot', 'breadth', 'heatmap'].includes(seg) ? seg : '';
    }
    if (tab === 'analytics') {
      const seg = String(typeof app !== 'undefined' && app.ui ? app.ui.analyticsSegment : '').trim().toLowerCase();
      if (seg === 'advanced' && this.analyticsFocus === 'simulator') return 'simulator';
      return ['flow', 'institutional', 'advanced', 'validation'].includes(seg) ? seg : '';
    }
    const current = String(this.subContextByTab?.[tab] || '').trim().toLowerCase();
    if (!current) return '';
    return this._getSubContextItems(tab, symbol).some((item) => !item.disabled && item.key === current)
      ? current
      : '';
  }

  _renderSubContextHtml(tab = this.activeTab, symbol = this.symbol) {
    const items = this._getSubContextItems(tab, symbol);
    const active = this._getActiveSubContext(tab, symbol);
    const isWorkspaceCtx = tab === 'market' || tab === 'analytics';
    return items.map((item) => {
      if (item.disabled) {
        return `<span class="eqs-subctx-note">${_fnoHomeEscape(item.label)}</span>`;
      }
      const isActive = item.key === active;
      const handler = isWorkspaceCtx
        ? `window.fnoHomeView?.selectWorkspaceSubContext('${_fnoHomeEscape(tab)}',this.dataset.fnoSubctxKey)`
        : `window.fnoHomeView?.toggleSubContext(this.dataset.fnoSubctxKey)`;
      return `<button type="button" class="eqs-subctx-pill${isActive ? ' active' : ''}" data-fno-subctx-key="${_fnoHomeEscape(item.key)}" aria-pressed="${isActive}" onclick="${handler}">${_fnoHomeEscape(item.label)}</button>`;
    }).join('');
  }

  selectWorkspaceSubContext(ctx, key) {
    const targetCtx = ctx === 'market' ? 'market' : 'analytics';
    const normalized = String(key || '').trim().toLowerCase();
    const match = this._getSubContextItems(targetCtx, this.symbol).find((item) => item.key === normalized);
    if (!match || !match.target) return;
    const prevSub = this._getActiveSubContext(targetCtx, this.symbol);
    if (targetCtx === 'market') {
      if (prevSub === normalized && typeof app !== 'undefined' && app.ui && typeof app.ui.switchDashboardDestination === 'function') {
        app.ui.marketSegment = '';
        app.ui.switchDashboardDestination('market');
      } else if (normalized === 'breadth' || normalized === 'heatmap') {
        if (typeof app !== 'undefined' && app.ui) {
          app.ui.marketSegment = normalized;
          if (typeof app.ui.switchDashboardDestination === 'function') {
            app.ui.switchDashboardDestination('market');
          }
        }
        const bSlot = typeof document !== 'undefined' ? document.getElementById('fno-breadth-slot') : null;
        if (bSlot?.scrollIntoView) bSlot.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (typeof window.secJump === 'function') {
        window.secJump(match.target);
      } else if (typeof app !== 'undefined' && app.ui && typeof app.ui.secJump === 'function') {
        app.ui.secJump(match.target);
      }
      const grid = document.querySelector?.('#dashboard > .market-header-grid');
      if (grid) this._applyState(grid, this.symbol);
      return;
    }
    if (normalized === 'simulator' || normalized === 'advanced') {
      this.analyticsFocus = prevSub === normalized ? '' : normalized;
    } else {
      this.analyticsFocus = '';
    }
    if (
      prevSub === normalized
      && typeof app !== 'undefined' && app.ui && typeof app.ui.switchDashboardWorkspace === 'function'
    ) {
      app.ui.switchDashboardWorkspace('overview');
    } else if (typeof window.secJump === 'function') {
      window.secJump(match.target);
    } else if (typeof app !== 'undefined' && app.ui && typeof app.ui.secJump === 'function') {
      app.ui.secJump(match.target);
    }
    const grid = document.querySelector?.('#dashboard > .market-header-grid');
    if (grid) this._applyState(grid, this.symbol);
  }

  _getActiveContextTab(tab = this.activeTab) {
    const dest = typeof document !== 'undefined' ? (document.body?.dataset?.dashboardDestination || 'home') : 'home';
    if (dest === 'market') return 'market';
    if (dest === 'analytics') return 'analytics';
    return tab;
  }

  renderTabsRowHtml(symbol = this.symbol) {
    const sym = String(symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
    if (sym) this.symbol = sym;
    const isCommodity = this._isCommodityMode();
    const tab = this._effectiveTab(this.activeTab);
    const activeCtx = this._getActiveContextTab(tab);
    const navLabel = isCommodity ? 'Commodity analysis section' : 'F&amp;O analysis section';
    const subLabel = isCommodity ? 'Commodity section sub-context' : 'F&amp;O section sub-context';
    return `<div id="fno-home-tabs-row" class="eqs-tabs-row fno-home-tabs-row">
      <div class="eqs-tabs" role="tablist" aria-label="${navLabel}">
        <button type="button" role="tab" data-fno-tab="overview" class="${activeCtx === 'overview' ? 'active' : ''}" aria-selected="${activeCtx === 'overview'}" onclick="window.fnoHomeView?.setTab('overview')">Overview</button>
        <button type="button" role="tab" data-fno-tab="market" class="${activeCtx === 'market' ? 'active' : ''}" aria-selected="${activeCtx === 'market'}" onclick="window.fnoHomeView?.openDestination('market')">Market</button>
        <button type="button" role="tab" data-fno-tab="technical" class="${activeCtx === 'technical' ? 'active' : ''}" aria-selected="${activeCtx === 'technical'}" onclick="window.fnoHomeView?.setTab('technical')">Technical</button>
        <button type="button" role="tab" data-fno-tab="analytics" class="${activeCtx === 'analytics' ? 'active' : ''}" aria-selected="${activeCtx === 'analytics'}" onclick="window.fnoHomeView?.openDestination('analytics')">Analytics</button>${isCommodity ? '' : `
        <button type="button" role="tab" data-fno-tab="financials" class="${activeCtx === 'financials' ? 'active' : ''}" aria-selected="${activeCtx === 'financials'}" onclick="window.fnoHomeView?.setTab('financials')">Financials</button>`}
      </div>
      <div id="fno-tab-subcontext" class="eqs-tab-subcontext" role="navigation" aria-label="${subLabel}">${this._renderSubContextHtml(activeCtx, sym)}</div>
    </div>`;
  }

  _persist() {
    try {
      localStorage.setItem('dashboard.fnoHomeTab', this.activeTab);
    } catch (_) {}
  }

  _applyState(grid, symbol = this.symbol) {
    if (!grid) return;
    if (!this._isTabbedHomeMode()) {
      if (grid.dataset) {
        delete grid.dataset.fnoHomeTabs;
        delete grid.dataset.fnoTab;
        delete grid.dataset.fnoSubctx;
      }
      return;
    }
    const isCommodity = this._isCommodityMode();
    const sym = String(symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
    if (sym) this.symbol = sym;
    const tab = this._effectiveTab(this.activeTab);
    const activeCtx = this._getActiveContextTab(tab);
    const activeSub = this._getActiveSubContext(activeCtx, sym);
    if (grid.dataset) {
      grid.dataset.fnoHomeTabs = 'true';
      grid.dataset.fnoTab = tab;
      grid.dataset.fnoSubctx = activeSub;
      delete grid.dataset.fnoChartLayout;
    }
    grid.querySelectorAll?.('.fno-home-tabs-row .eqs-tabs button[data-fno-tab]').forEach((btn) => {
      if (btn.dataset.fnoTab === 'financials') btn.hidden = isCommodity;
      const active = btn.dataset.fnoTab === activeCtx;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    const subctx = grid.querySelector?.('#fno-tab-subcontext');
    if (subctx) {
      subctx.hidden = false;
      subctx.innerHTML = this._renderSubContextHtml(activeCtx, sym);
    }
    const finSlot = grid.querySelector?.('#fno-financials-slot');
    if (finSlot) finSlot.hidden = isCommodity || tab !== 'financials';
    const breadthSlot = typeof document !== 'undefined' ? document.getElementById('fno-breadth-slot') : null;
    if (breadthSlot && (grid.dataset?.fnoCashOnly !== 'true' || activeCtx === 'market')) {
      const marketSub = activeCtx === 'market' ? activeSub : '';
      const showBreadth = !isCommodity
        && activeCtx === 'market'
        && (!marketSub || marketSub === 'breadth' || marketSub === 'heatmap');
      breadthSlot.hidden = !showBreadth;
      if (breadthSlot.dataset) {
        if (marketSub === 'breadth' || marketSub === 'heatmap') {
          breadthSlot.dataset.breadthFilter = marketSub;
        } else {
          delete breadthSlot.dataset.breadthFilter;
        }
      }
      if (showBreadth && window.marketBreadth?.syncVisibility) {
        window.marketBreadth.syncVisibility();
      }
      if (showBreadth && marketSub === 'heatmap') {
        const hm = breadthSlot.querySelector?.('.mb-heatmap-details');
        if (hm && hm.tagName === 'DETAILS') hm.open = true;
      }
    } else if (breadthSlot && activeCtx !== 'market' && breadthSlot.dataset?.breadthFilter) {
      delete breadthSlot.dataset.breadthFilter;
    }
    this.patchEquityMetrics(sym);
    if (tab === 'technical' && activeSub === 'matrix') {
      const details = grid.querySelector?.('#home-technical-analysis .ta-matrix-details');
      if (details && details.tagName === 'DETAILS') details.open = true;
    }
    if (tab === 'overview' && activeSub === 'chart') {
      const shDetails = grid.querySelector?.('#decision-short-horizon-dock [data-short-horizon-details]');
      if (shDetails && shDetails.tagName === 'DETAILS') shDetails.open = true;
    }
    if (tab === 'overview' && typeof app !== 'undefined' && app.chain && typeof app.chain.renderMiniChartCanvas === 'function') {
      const redraw = () => app.chain.renderMiniChartCanvas();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(redraw);
      else redraw();
    }
    if (tab === 'technical') {
      const taShell = grid.querySelector?.('#home-technical-analysis .ta-shell');
      if (taShell?.dataset) delete taShell.dataset.taSubctx;
    }
    const advWorkspace = typeof document !== 'undefined' ? document.getElementById('workspace-advanced') : null;
    if (advWorkspace?.dataset) {
      if (activeCtx === 'analytics' && (this.analyticsFocus === 'advanced' || this.analyticsFocus === 'simulator')) {
        advWorkspace.dataset.analyticsFocus = this.analyticsFocus;
      } else {
        delete advWorkspace.dataset.analyticsFocus;
      }
    }
  }

  _loadTabContent(data = null) {
    if (!this._isTabbedHomeMode()) return;
    const isCommodity = this._isCommodityMode();
    const sym = String(data?.symbol || this.symbol || this._activeSymbolFallback() || '').trim().toUpperCase();
    if (!sym) return;
    this.symbol = sym;
    const tab = this._effectiveTab(this.activeTab);
    if (tab === 'financials' && !isCommodity) {
      const finSlot = document.getElementById('fno-financials-slot');
      if (!finSlot) return;
      if (this._isIndexSymbol(sym)) {
        finSlot.innerHTML = '<div class="eqf-empty">Financial statements are available for individual stocks. Select a stock (e.g. RELIANCE, MOTHERSON, TCS).</div>';
      } else if (window.equityFinancialsView?.lastSymbol === sym && window.equityFinancialsView?.cache?.has(sym)) {
        window.equityFinancialsView.lastContainerId = 'fno-financials-slot';
        window.equityFinancialsView.render(finSlot, window.equityFinancialsView.cache.get(sym));
      } else {
        window.equityFinancialsView?.load(sym, false, finSlot);
      }
    } else if (tab === 'technical' && window.syncHomeTechnicalAnalysis) {
      window.syncHomeTechnicalAnalysis(data || { symbol: sym });
    }
  }

  _syncRenderedPanelContext(container) {
    if (!container) return;
    const destination = typeof document !== 'undefined'
      ? (document.body?.dataset?.dashboardDestination || 'home')
      : 'home';
    const workspaceOwnsCashGrid = container.dataset?.fnoCashOnly === 'true'
      && (destination === 'market' || destination === 'analytics');
    if (container.id === 'equity-stock-view'
        || (container.dataset?.fnoCashOnly === 'true' && !workspaceOwnsCashGrid)) {
      window.equityStockView?._syncRenderedSubContext?.(container);
      return;
    }
    const grid = container.closest?.('.market-header-grid[data-fno-home-tabs="true"]') || container;
    if (grid.dataset?.fnoHomeTabs === 'true') this._applyState(grid, this.symbol);
  }

  sync(data = null) {
    if (data && typeof data === 'object' && !this._isCommodityMode()) this._lastRangeSnapshot = data;
    const grid = document.querySelector?.('#dashboard > .market-header-grid');
    if (!grid) return;
    const sym = String(data?.symbol || this._activeSymbolFallback() || this.symbol || '').trim().toUpperCase();
    if (sym) this.symbol = sym;
    this._applyState(grid, sym);
    if (this._isTabbedHomeMode()) {
      const activeMode = window.dashboardInstrumentMode || 'equity';
      if (activeMode === 'equity') {
        if (sym) this._ensureRangeData(sym);
        this.patchSymbolTags(sym);
      } else {
        this.patchSymbolIntro(sym, activeMode);
      }
      this._loadTabContent(data);
    }
  }

  openDestination(dest) {
    const target = dest === 'market' ? 'market' : 'analytics';
    // Always open Market / Analytics with full subcontext until a pill is clicked.
    if (target === 'market' && typeof app !== 'undefined' && app.ui) {
      app.ui.marketSegment = '';
    } else if (target === 'analytics') {
      this.analyticsFocus = '';
      if (typeof app !== 'undefined' && app.ui) app.ui.analyticsSegment = 'overview';
    }
    if (typeof window.desktopPrimaryNav === 'function') {
      window.desktopPrimaryNav(target);
    } else if (typeof window.switchDashboardDestination === 'function') {
      window.switchDashboardDestination(target);
    }
    const grid = document.querySelector?.('#dashboard > .market-header-grid');
    if (grid) this._applyState(grid, this.symbol);
  }

  setTab(tab) {
    const next = this._effectiveTab(tab);
    this.activeTab = next;
    // Entering a context always shows its full subcontext until a pill is clicked.
    this.subContextByTab[next] = '';
    this._persist();
    const dest = typeof document !== 'undefined' ? (document.body?.dataset?.dashboardDestination || 'home') : 'home';
    if (dest !== 'home' && typeof window.desktopPrimaryNav === 'function') {
      window.desktopPrimaryNav('home');
    }
    const grid = document.querySelector?.('#dashboard > .market-header-grid');
    this._applyState(grid, this.symbol);
    if (next === 'overview' && (window.dashboardInstrumentMode || 'equity') === 'equity' && this.symbol) {
      this._ensureRangeData(this.symbol);
    }
    this._loadTabContent();
    if (document.body?.dataset?.dashboardDestination === 'home') {
      if (typeof app !== 'undefined') app.ui?._syncRailContext?.('home');
    }
  }

  toggleSubContext(key) {
    const normalized = String(key || '').trim().toLowerCase();
    const tab = this._effectiveTab(this.activeTab);
    const valid = this._getSubContextItems(tab, this.symbol).some((item) => !item.disabled && item.key === normalized);
    if (!valid) return;
    const current = this._getActiveSubContext(tab, this.symbol);
    this.subContextByTab[tab] = current === normalized ? '' : normalized;
    this._persist();
    const grid = document.querySelector?.('#dashboard > .market-header-grid');
    this._applyState(grid, this.symbol);
    if (document.body?.dataset?.dashboardDestination === 'home') {
      if (typeof app !== 'undefined') app.ui?._syncRailContext?.('home');
    }
  }
}

window.fnoHomeView = new FnoHomeView();

ChainView.prototype.renderMarketHeaderHtml = function(d, isBear = isBearBias(d), precomputedParts = null) {
  const decisionParts = precomputedParts || this.splitDecisionBoxHtml(this.renderDecisionBoxHtml(d));
  const topBarTemplate = document.createElement('template');
  topBarTemplate.innerHTML = this.renderTopBarHtml(d, isBear);
  const topBar = topBarTemplate.content.querySelector('#sec-topbar');
  const tickerLine = topBar?.querySelector('.topbar-marketline');
  tickerLine?.remove();
  const mode = window.dashboardInstrumentMode || 'equity';
  const isTabbedHome = mode === 'equity' || mode === 'commodity';
  const fnoTabs = isTabbedHome && window.fnoHomeView ? window.fnoHomeView : null;
  const fnoTab = fnoTabs ? fnoTabs._effectiveTab(fnoTabs.activeTab) : 'overview';
  const fnoSub = fnoTabs ? fnoTabs._getActiveSubContext(fnoTab, d?.symbol) : '';
  const gridAttrs = fnoTabs
    ? ` data-fno-home-tabs="true" data-fno-tab="${_fnoHomeEscape(fnoTab)}" data-fno-subctx="${_fnoHomeEscape(fnoSub)}"`
    : '';
  const tabsRowHtml = fnoTabs ? fnoTabs.renderTabsRowHtml(d?.symbol) : '';
  const finSlotHtml = fnoTabs && mode === 'equity'
    ? `<div id="fno-financials-slot" class="fno-financials-slot"${fnoTab !== 'financials' ? ' hidden' : ''}></div>`
    : '';
  const metricsHtml = fnoTabs && mode === 'equity' && fnoTab === 'overview'
    ? fnoTabs.renderEquityMetricsHtml(d?.symbol)
    : '';
  const metricsSlotHtml = fnoTabs && mode === 'equity'
    ? `<div id="fno-equity-metrics-slot" class="fno-equity-metrics-slot"${metricsHtml ? '' : ' hidden'}>${metricsHtml}</div>`
    : '';
  return `<div class="market-header-grid"${gridAttrs}>
    ${tickerLine ? tickerLine.outerHTML : ''}
    <div class="market-header-instrument-row">
      ${topBar ? topBar.outerHTML : this.renderTopBarHtml(d, isBear)}
      ${decisionParts.decisionEngineHtml}
      <div id="decision-detail-dock" class="market-bottom-detail"></div>
      ${tabsRowHtml}
      <div id="decision-overview-dock">${decisionParts.overviewHtml}</div>
      ${metricsSlotHtml}
      <div id="decision-strategy-dock">${decisionParts.strategyHtml}</div>
      <div id="decision-confirmation-dock">${decisionParts.confirmationHtml || ''}</div>
      <div id="decision-short-horizon-dock">${decisionParts.supportingHtml || decisionParts.shortHorizonHtml || ''}</div>
    </div>
    ${finSlotHtml}
    <section id="home-technical-analysis" class="home-technical-analysis" aria-label="Technical Analysis"></section>
  </div>`;
};

ChainView.prototype.patchDecisionSupplementalDocks = function(parts) {
  if (!parts) return;
  const patchDock = (dock, html) => {
    if (!dock) return;
    if (dock.querySelector?.(':active')) return false;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    let restoreFocusSelector = null;
    if (activeEl && dock.contains(activeEl)) {
      if (activeEl.id) restoreFocusSelector = `#${activeEl.id}`;
      else if (activeEl.classList?.contains('decision-confirmation-chip')) restoreFocusSelector = '.decision-confirmation-chip';
      else if (activeEl.classList?.contains('glance-chip--action')) restoreFocusSelector = '.glance-chip--action';
      else if (activeEl.dataset?.levelKey) restoreFocusSelector = `[data-level-key="${activeEl.dataset.levelKey}"]`;
    }
    const openWrap = dock.querySelector('.max-pain-hover.popover-open');
    const openPopoverId = openWrap?.querySelector('.max-pain-popover')?.id || null;
    const wasPinned = openWrap?.dataset?.popoverPinned === 'true';
    const wasCanvasHover = openWrap?.dataset?.canvasHover === 'true';
    dock.innerHTML = html || '';
    if (openPopoverId) {
      const reopened = dock.querySelector(`#${openPopoverId}`)?.closest('.max-pain-hover');
      if (reopened) {
        reopened.classList.add('popover-open');
        reopened.setAttribute('aria-expanded', 'true');
        if (wasPinned) reopened.dataset.popoverPinned = 'true';
        if (wasCanvasHover) reopened.dataset.canvasHover = 'true';
      }
    }
    if (restoreFocusSelector) {
      const target = dock.querySelector(restoreFocusSelector);
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
    }
    return true;
  };
  const overviewDock = document.getElementById('decision-overview-dock');
  if (overviewDock && typeof this._patchMiniChartDom === 'function') {
    if (!overviewDock.querySelector(':active')) {
      this._patchMiniChartDom(overviewDock, parts.overviewHtml);
      if (typeof this.renderMiniChartCanvas === 'function') this.renderMiniChartCanvas();
    }
  } else if (patchDock(overviewDock, parts.overviewHtml) !== false) {
    if (typeof this.renderMiniChartCanvas === 'function') this.renderMiniChartCanvas();
  }
  patchDock(document.getElementById('decision-strategy-dock'), parts.strategyHtml);
  patchDock(document.getElementById('decision-confirmation-dock'), parts.confirmationHtml);
  const shDock = document.getElementById('decision-short-horizon-dock');
  if (
    shDock
    && !shDock.querySelector('#sec-decision')
    && !shDock.querySelector(':active, [data-short-horizon-details] summary:hover, [data-short-horizon-details] summary:focus-within, .short-horizon-msg-hover:hover, .short-horizon-msg-hover:focus-within, .advanced-analytics-info:hover, .advanced-analytics-info:focus-within')
  ) {
    const prevOpen = Boolean(shDock.querySelector('[data-short-horizon-details]')?.open)
      || Boolean(window._marketDisclosureState?.shortHorizon);
    shDock.innerHTML = parts.supportingHtml || parts.shortHorizonHtml || '';
    const freshSh = shDock.querySelector('[data-short-horizon-details]');
    if (freshSh && prevOpen) freshSh.open = true;
  }
};


ChainView.prototype.patchTopBarDte = function(d) {
  const dte = document.getElementById('dte-display');
  if (dte) dte.textContent = `${Math.max(0, Number(d?.dte) || 0)}d`;
};

ChainView.prototype.patchTopBarSynSegment = function(d, { isCas = false } = {}) {
  const synSegEl = document.getElementById('topbar-syn-fut-segment');
  if (!synSegEl || !d) return;
  const mode = window.dashboardInstrumentMode || 'equity';
  const synVal = d.syntheticFuture != null && Number.isFinite(Number(d.syntheticFuture)) ? Number(d.syntheticFuture) : null;
  const synBasis = d.syntheticBasis != null && Number.isFinite(Number(d.syntheticBasis)) ? Number(d.syntheticBasis) : null;
  synSegEl.hidden = mode === 'currency' || synVal == null || Boolean(isCas);
  const synFutEl = document.getElementById('topbar-syn-future');
  if (synFutEl) synFutEl.textContent = synVal != null ? fmtI(synVal) : '—';
  const synBasisEl = document.getElementById('topbar-syn-basis');
  if (synBasisEl) {
    synBasisEl.className = synBasis == null ? '' : synBasis >= 0 ? 'chg-pos' : 'chg-neg';
    synBasisEl.textContent = synBasis != null ? `${synBasis >= 0 ? '+' : '−'}${fmtN(Math.abs(synBasis), 1)}` : '';
  }
  const synDetails = d.syntheticFutureDetails && typeof d.syntheticFutureDetails === 'object' ? d.syntheticFutureDetails : null;
  synSegEl.title = synVal != null
    ? `Synthetic Futures (${d.expiry || 'expiry'}) ${fmtN(synVal, 2)} · Basis ${synBasis != null ? `${synBasis >= 0 ? '+' : '−'}${fmtN(Math.abs(synBasis), 2)}` : '—'}${synDetails && synDetails.strike ? ` · Parity near ${fmtI(synDetails.strike)} (${synDetails.priceBasis || 'LTP'})` : ''}`
    : 'Synthetic Futures via Put-Call Parity';
};

ChainView.prototype.patchTopBarAndDecision = function(d) {
  if (!d) return;
  if (window.dashboardInstrumentMode === 'currency' && window.currencyRates) d = window.currencyRates.projectPayload(d);
  this.patchTopBarDte(d);
  // MCX quotes and chain data arrive through the commodity instrument adapter.
  // Do not let the equity websocket repaint their shared dashboard components
  // or overwrite commodity Technical Analysis with the active equity symbol.
  if (window.dashboardInstrumentMode === 'commodity' || window.dashboardInstrumentMode === 'stock') {
    return;
  }
  const topBarEl = document.getElementById('sec-topbar');
  const symbolChanged = !topBarEl || d.symbol !== this._lastTopBarSymbol;
  this._lastTopBarSymbol = d.symbol;

  if (symbolChanged) {
    const headerEl = topBarEl?.closest?.('.market-header-grid');
    const _oldNewsCard = document.querySelector?.('.commodity-news') || window.equityStockView?._parkedNewsCard || null;
    const _oldBreadthPanel = document.getElementById?.('market-breadth-panel') || null;
    const prevShortHorizonOpen = Boolean(document.querySelector?.('[data-short-horizon-details]')?.open)
      || Boolean(window._marketDisclosureState?.shortHorizon);
    if (headerEl) {
      if (_oldNewsCard && headerEl.contains(_oldNewsCard)) _oldNewsCard.remove();
      if (_oldBreadthPanel && headerEl.contains(_oldBreadthPanel)) _oldBreadthPanel.remove();
      headerEl.outerHTML = this.renderMarketHeaderHtml(d, isBearBias(d));
      const detailDock = document.getElementById('decision-detail-dock');
      const freshDetail = document.querySelector?.('#sec-decision #decision-detail-card');
      if (freshDetail && detailDock) detailDock.replaceChildren(freshDetail);
      const freshRiskPlan = document.querySelector?.('#sec-decision [data-risk-plan]');
      const riskPlanDock = document.getElementById('decision-risk-plan-dock');
      if (riskPlanDock) riskPlanDock.replaceChildren(...(freshRiskPlan ? [freshRiskPlan] : []));
      else if (freshRiskPlan) freshRiskPlan.remove();
      window.ptPlaceDecisionRiskPlanForDestination?.();
      const freshShortHorizon = document.querySelector?.('[data-short-horizon-details]');
      if (freshShortHorizon && prevShortHorizonOpen) freshShortHorizon.open = true;
      if (typeof this.renderMiniChartCanvas === 'function') this.renderMiniChartCanvas();
      if (typeof this._bindDecisionDetailGuard === 'function') this._bindDecisionDetailGuard();
      if (typeof requestAnimationFrame === 'function' && typeof updateStickyOffsets === 'function') {
        requestAnimationFrame(updateStickyOffsets);
      }
    }
    else if (topBarEl) topBarEl.outerHTML = this.renderTopBarHtml(d);
    if (_oldNewsCard) {
      _oldNewsCard.hidden = false;
      const _dashEl = document.getElementById('dashboard');
      const _freshHeaderGrid = _dashEl?.querySelector?.('.market-header-grid');
      const _techAnalysis = _freshHeaderGrid?.querySelector?.('#home-technical-analysis');
      if (_techAnalysis) _techAnalysis.before(_oldNewsCard);
      else if (_freshHeaderGrid) _freshHeaderGrid.after(_oldNewsCard);
      else if (_dashEl) _dashEl.append(_oldNewsCard);
      if (window.equityStockView) window.equityStockView._parkedNewsCard = null;
    }
    if (window.commodityPrices?.placeNewsCard) window.commodityPrices.placeNewsCard();
    if (window.commodityPrices?.refreshNewsIfSymbolChanged) window.commodityPrices.refreshNewsIfSymbolChanged(d.symbol);
    if (_oldBreadthPanel) {
      _oldBreadthPanel.hidden = true;
    }
    if (window.marketBreadth?.syncVisibility) window.marketBreadth.syncVisibility();
    window.fnoHomeView?.sync(d);
    // The expiry <select> is a persistent node re-parented into the fresh
    // top-bar's #expiry-slot — only needed right after a full rebuild.
    if (window.moveExpirySelectIntoTopBar) moveExpirySelectIntoTopBar();
  } else {
    const isBear = isBearBias(d);
    const mode = window.dashboardInstrumentMode || 'equity';
    const spotDisplay = typeof resolveEquitySpotDisplay === 'function'
      ? resolveEquitySpotDisplay(d)
      : { spot: d.spot, spotChange: d.spotChange, spotChgPct: d.spotChgPct, isCas: false, cas: null };

    const spotNum = Number(spotDisplay.spot);
    let spotFlashCls = '';
    if (this._lastSpot !== null && !isNaN(spotNum) && spotNum !== this._lastSpot) {
      spotFlashCls = spotNum > this._lastSpot ? 'tick-flash-up' : 'tick-flash-down';
    }
    if (!isNaN(spotNum)) this._lastSpot = spotNum;

    const spotEl = document.getElementById('topbar-spot');
    if (spotEl) {
      spotEl.textContent = fmtI(spotDisplay.spot);
      // Re-triggering the same animation class needs a reflow in between,
      // or the browser treats it as a no-op and the flash never replays.
      spotEl.className = 'spot' + (isBear ? ' bearish' : '');
      if (spotDisplay.isCas) spotEl.setAttribute('data-cas-active', 'true');
      else spotEl.removeAttribute('data-cas-active');
      if (spotFlashCls) { void spotEl.offsetWidth; spotEl.classList.add(spotFlashCls); }
    }
    const spotRowEl = spotEl && spotEl.closest('.spot-row');
    if (spotRowEl && mode !== 'currency') {
      const sym = d.symbol || 'NIFTY';
      const casTitle = spotDisplay.isCas
        ? `${spotDisplay.cas?.priceType === 'reference' ? 'CAS REF' : 'CAS'} · ${spotDisplay.cas?.source || 'CAS indicative'}${spotDisplay.cas?.asOf ? ` · As of ${spotDisplay.cas.asOf}` : ''}`
        : '';
      spotRowEl.title = casTitle
        ? `${casTitle} · Click to open ${sym} investigation window`
        : `Click to open ${sym} investigation window`;
    }
    const pctEl = document.getElementById('spot-chg-pct');
    const ptsEl = document.getElementById('spot-chg-pts');
    if (spotDisplay.spotChgPct != null && (pctEl || ptsEl)) {
      const chgCls = spotDisplay.spotChgPct >= 0 ? 'chg-pos' : 'chg-neg';
      if (pctEl) {
        pctEl.className = 'chg-token ' + chgCls;
        pctEl.textContent = `${spotDisplay.spotChgPct>=0?'▲':'▼'} ${Math.abs(spotDisplay.spotChgPct).toFixed(2)}%`;
      }
      if (ptsEl) {
        ptsEl.className = 'chg-token ' + chgCls;
        const isCurrency = mode === 'currency';
        ptsEl.textContent = isCurrency ? fmtN(spotDisplay.spotChange, 4) : `${spotDisplay.spotChange>=0?'+':''}${Math.round(spotDisplay.spotChange||0)}`;
        ptsEl.title = isCurrency ? 'Currency futures change' : `${spotDisplay.spotChange>=0?'+':''}${Math.round(spotDisplay.spotChange||0)} points`;
      }
    }
    const futureEl = document.getElementById('topbar-future');
    if(futureEl) futureEl.textContent = Number(d.future)>0?fmtI(d.future):'—';
    const futuresExpiryEl = document.getElementById('futuresExpirySelect');
    if(futuresExpiryEl && d.futuresExpiry) futuresExpiryEl.value = d.futuresExpiry;
    const futChgEl = document.getElementById('topbar-fut-chg');
    if (futChgEl && d.futureChgPct != null) {
      const futPct = Number(d.futureChgPct) || 0;
      futChgEl.className = futPct >= 0 ? 'chg-pos' : 'chg-neg';
      futChgEl.textContent = `${futPct >= 0 ? '+' : ''}${futPct.toFixed(2)}%`;
    }
    const futSegEl = document.getElementById('topbar-fut-segment');
    if (futSegEl && typeof isFuturesReferenceVisible === 'function') {
      futSegEl.hidden = mode !== 'currency'
        && (!isFuturesReferenceVisible() || spotDisplay.isCas);
    }
    this.patchTopBarSynSegment(d, { isCas: Boolean(spotDisplay.isCas) });
    const lotEl = document.getElementById('topbar-lot-size');
    if (lotEl && d.lotSize) lotEl.textContent = Number(d.lotSize).toLocaleString('en-IN');
    const eqFutBtn = document.getElementById('equity-fut-detail-btn');
    if (eqFutBtn) {
      eqFutBtn.hidden = mode === 'currency';
    }
    const vixEl = document.getElementById('topbar-vix');
    if (vixEl && mode !== 'currency' && typeof this._getIndiaVixDisplay === 'function') {
      const vixDisplay = this._getIndiaVixDisplay(d);
      vixEl.title = vixDisplay.title;
      const vixValEl = vixEl.querySelector('.decision-vix-value');
      if (vixValEl) vixValEl.innerHTML = vixDisplay.valueHtml;
    }
    const currencyStatusEl = document.getElementById('currency-quote-status');
    if (currencyStatusEl) {
      currencyStatusEl.textContent = d.quoteError ? 'CDS · unavailable' : d.quoteAvailable ? 'CDS · live' : 'CDS · connecting';
      currencyStatusEl.title = d.quoteError || 'Currency futures quote status';
    }
    const tickerEl = document.getElementById('index-ticker-bar');
    if (tickerEl && window.patchIndexTicker) patchIndexTicker(d);
    const dteEl = document.getElementById('dte-display');
    if (dteEl) dteEl.textContent = (d.dte||0) + 'd';
    const timeEl = document.getElementById('time-display');
    if (timeEl) timeEl.textContent = d.refreshTime || '--';
    if (typeof this._indicateCriticalLiveChanges === 'function') {
      this._indicateCriticalLiveChanges(d);
    }
  }

  // Provider statuses refresh on 'full' snapshots without a symbol change,
  // so the mounted picker would otherwise keep the options/status pill from
  // the last top-bar rebuild. Sync it in place only when the list changes.
  if (d.dataSources !== this._lastDataSources) {
    this._lastDataSources = d.dataSources;
    if (typeof this.patchDataSourcePicker === 'function') this.patchDataSourcePicker(d);
  }

  // #sec-decision owns the supporting Decision Detail Tier-3 content; the
  // always-visible verdict card is mounted beside the top bar. The detail
  // wrapper gets outerHTML-swapped on live ticks. Restoring the `open`
  // attribute after the swap (the previous fix here) only patches the
  // "closes itself a moment after you open it" symptom. It doesn't fix the
  // other half of the same root cause: outerHTML tears down the existing
  // <summary>/<details> nodes and builds new ones. If a tick lands between
  // mousedown and mouseup on <summary> — likely, given ticks arrive
  // several times a second — the browser cancels the click because its
  // target was removed from the DOM mid-gesture, so the toggle never fires
  // at all. That reads as "clicking Decision Detail does nothing," which is
  // the actual bug being reported, not a flicker. Fix: while the panel is
  // open, skip the destructive rebuild entirely (freeze this box's live
  // numbers — the user is actively reading the detail, not watching for
  // updates) instead of rebuilding every tick and racing to patch `open`
  // back on afterward.
  if (!symbolChanged) this.refreshDecisionBoxGuarded(d);
  if (document.body?.dataset?.dashboardDestination === 'trade' && typeof updateStickyOffsets === 'function' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(updateStickyOffsets);
  }
  const chartWorkspace = document.getElementById('price-chart-modal');
  if(chartWorkspace && chartWorkspace.classList.contains('open') && app.modal){
    app.modal.renderPriceChartContext(d);
  }
  window.syncHomeTechnicalAnalysis?.(d);
  window.fnoHomeView?.patchRanges(d);
};

// Extracted from patchTopBarAndDecision so any other caller (e.g.
// DecisionBoxPanel in dashboard-panels.js) shares this exact guard instead
// of reimplementing the #sec-decision swap independently and missing the
// mousedown/mouseup click-guard fix, the way DecisionBoxPanel.refresh()
// previously did.
ChainView.prototype.refreshDecisionBoxGuarded = function(d) {
  const decEl = document.getElementById('sec-decision');
  if (!decEl) return;

  const detailNode = document.getElementById('decision-detail-card');
  const riskPlanEditing = !!document.querySelector('[data-risk-plan]:focus-within');
  if (riskPlanEditing) return;
  const engineEl = document.getElementById('decision-engine-card');
  const decisionHoverActive = !!(engineEl && engineEl.querySelector('.decision-evidence-hover:hover, .decision-evidence-hover:focus-within, .verdict-reason-hover:hover, .verdict-reason-hover:focus-within, .verdict-reason-hover.evidence-open, .decision-history-hover:hover, .decision-history-hover:focus-within, .decision-history-hover.history-open'))
    || !!decEl.querySelector(':active, [data-risk-plan] summary:hover, [data-short-horizon-details] summary:hover, [data-short-horizon-details] summary:focus-within, [data-short-horizon-details] .short-horizon-msg-hover:hover, [data-short-horizon-details] .short-horizon-msg-hover:focus-within, [data-short-horizon-details] .advanced-analytics-info:hover, [data-short-horizon-details] .advanced-analytics-info:focus-within');

  // Build once, then refresh the docked supporting card independently from
  // the decision anchor so Active Signals stays current.
  const decisionParts = this.splitDecisionBoxHtml(this.renderDecisionBoxHtml(d));
  this.patchDecisionSupplementalDocks(decisionParts);
  const template = document.createElement('template');
  template.innerHTML = decisionParts.supportingHtml;
  const engineTemplate = document.createElement('template');
  engineTemplate.innerHTML = decisionParts.decisionEngineHtml;
  const freshDecision = template.content.querySelector('#sec-decision');
  const freshDetail = template.content.querySelector('#decision-detail-card');
  const freshEngineCard = engineTemplate.content.querySelector('#decision-engine-card');
  const detailDock = document.getElementById('decision-detail-dock');
  const riskPlanDock = document.getElementById('decision-risk-plan-dock');

  // Keep the hovered/focused decision card stable, but refresh its evidence
  // popup from the newest snapshot. Previously the guard returned before
  // rendering anything, leaving the open popup stale until pointer exit.
  if (decisionHoverActive) {
    const currentEvidence = engineEl && engineEl.querySelector('#decision-engine-evidence');
    const freshEvidence = freshEngineCard && freshEngineCard.querySelector('#decision-engine-evidence');
    if (currentEvidence && freshEvidence) currentEvidence.replaceWith(freshEvidence);
    const currentHistory = engineEl && engineEl.querySelector('#decision-history-popover');
    const freshHistory = freshEngineCard && freshEngineCard.querySelector('#decision-history-popover');
    if (currentHistory && freshHistory) currentHistory.replaceWith(freshHistory);
    return;
  }

  const liveEngineCard = document.getElementById('decision-engine-card');
  if (freshEngineCard && liveEngineCard) liveEngineCard.replaceWith(freshEngineCard);
  else freshEngineCard?.remove();
  if (typeof this._bindDecisionDetailGuard === 'function') this._bindDecisionDetailGuard();

  // Preserve expanded observations and avoid replacing a summary while it
  // has focus or is being activated by a pointer or keyboard.
  const detailInteractionActive = detailNode && (
    detailNode.contains(document.activeElement) ||
    detailNode.querySelector('summary:hover, summary:focus-within, .dd-strategy-jump:hover, .dd-sig-list:hover, .dd-sig-review-btn:hover, .dd-sig-review-btn:focus-visible, .dd-sig-review-btn:active')
  );
  const prevSigList = detailNode?.querySelector?.('.dd-sig-list');
  const prevSigListScrollTop = prevSigList?.scrollTop || 0;
  const prevLatestSignalSeq = prevSigList?.dataset?.latestSignalSeq || '';
  if (detailNode && freshDetail && !detailInteractionActive) {
    const oldDetails = [...detailNode.querySelectorAll('details')];
    freshDetail.querySelectorAll('details').forEach((details, index) => {
      if (oldDetails[index]?.open) details.open = true;
    });
  }

  if (freshDecision) {
    // Keep the docked card outside #sec-decision when replacing the
    // decision anchor; it is updated independently below.
    if (freshDetail) freshDetail.remove();
    const freshRiskPlan = freshDecision.querySelector('[data-risk-plan]');
    const prevRiskPlan = riskPlanDock?.querySelector('[data-risk-plan]') || decEl.querySelector('[data-risk-plan]');
    if (prevRiskPlan && freshRiskPlan) {
      const prevKey = prevRiskPlan.dataset?.riskPlanKey;
      const freshKey = freshRiskPlan.dataset?.riskPlanKey;
      if (!prevKey || !freshKey || prevKey === freshKey) {
        freshRiskPlan.open = Boolean(prevRiskPlan.open);
      }
    }
    const prevShortHorizon = decEl.querySelector('[data-short-horizon-details]');
    const freshShortHorizon = freshDecision.querySelector('[data-short-horizon-details]');
    if (prevShortHorizon && freshShortHorizon) {
      freshShortHorizon.open = Boolean(prevShortHorizon.open);
    }
    if (freshRiskPlan) freshRiskPlan.remove();
    decEl.outerHTML = freshDecision.outerHTML;
    if (typeof this._bindDecisionDetailGuard === 'function') this._bindDecisionDetailGuard();
    if (riskPlanDock) riskPlanDock.replaceChildren(...(freshRiskPlan ? [freshRiskPlan] : []));
    window.ptPlaceDecisionRiskPlanForDestination?.();
  }
  if (typeof this._bindDecisionDetailGuard === 'function') this._bindDecisionDetailGuard();
  if (typeof app !== 'undefined' && app.modal && typeof app.modal.notifySignalHistoryUpdate === 'function') {
    app.modal.notifySignalHistoryUpdate();
  }
  if (detailDock && freshDetail && !detailInteractionActive) {
    const liveDetail = (detailNode && detailNode.isConnected)
      ? detailNode
      : detailDock.querySelector('#decision-detail-card');
    if (liveDetail && liveDetail.isConnected) liveDetail.replaceWith(freshDetail);
    else if (typeof detailDock.prepend === 'function') detailDock.prepend(freshDetail);
    else detailDock.appendChild(freshDetail);
    const freshSigList = freshDetail.querySelector?.('.dd-sig-list');
    if (freshSigList) {
      const freshSeq = freshSigList.dataset?.latestSignalSeq || '';
      const hasNewSignal = Boolean(freshSeq && freshSeq !== prevLatestSignalSeq);
      freshSigList.scrollTop = hasNewSignal ? 0 : prevSigListScrollTop;
    }
    if (typeof this._bindDecisionDetailGuard === 'function') this._bindDecisionDetailGuard();
  }
};

// Attaches click-guards and touch/click popover handlers to whichever
// #sec-decision / #decision-detail-card controls currently exist in the DOM.
// Must be re-called after every outerHTML rebuild of #sec-decision.
ChainView.prototype._bindDecisionDetailGuard = function() {
  const self = this;
  let safetyTimer = null;
  const setPending = () => {
    self._decisionDetailPending = true;
    clearTimeout(safetyTimer);
    safetyTimer = setTimeout(clearPending, 500);
  };
  const clearPending = () => {
    self._decisionDetailPending = false;
    clearTimeout(safetyTimer);
  };

  const riskDetails = document.querySelector('[data-risk-plan]');
  const riskSummary = riskDetails?.querySelector('summary');
  if (riskSummary && riskSummary.dataset.guardBound !== '1') {
    riskSummary.dataset.guardBound = '1';
    riskSummary.addEventListener('mousedown', setPending);
    riskSummary.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') setPending();
    });
    riskDetails.addEventListener('toggle', clearPending);
  }

  const evidenceTrigger = document.querySelector('#decision-engine-card .verdict-tradeability');
  const evidenceWrap = evidenceTrigger?.closest('.verdict-reason-hover');
  if (evidenceTrigger && evidenceWrap && evidenceTrigger.dataset.evidenceBound !== '1') {
    evidenceTrigger.dataset.evidenceBound = '1';
    const syncExpanded = () => {
      evidenceTrigger.setAttribute('aria-expanded', evidenceWrap.classList.contains('evidence-open') ? 'true' : 'false');
    };
    evidenceTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      evidenceWrap.classList.toggle('evidence-open');
      syncExpanded();
    });
    evidenceTrigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        evidenceWrap.classList.toggle('evidence-open');
        syncExpanded();
      } else if (e.key === 'Escape') {
        evidenceWrap.classList.remove('evidence-open');
        syncExpanded();
      }
    });
  }

  const historyTrigger = document.querySelector('#decision-engine-card .decision-history-strip');
  const historyWrap = historyTrigger?.closest('.decision-history-hover');
  if (historyTrigger && historyWrap && historyTrigger.dataset.historyBound !== '1') {
    historyTrigger.dataset.historyBound = '1';
    const syncHistoryExpanded = () => {
      historyTrigger.setAttribute('aria-expanded', historyWrap.classList.contains('history-open') ? 'true' : 'false');
    };
    historyTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      historyWrap.classList.toggle('history-open');
      syncHistoryExpanded();
    });
    historyTrigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        historyWrap.classList.toggle('history-open');
        syncHistoryExpanded();
      } else if (e.key === 'Escape') {
        historyWrap.classList.remove('history-open');
        syncHistoryExpanded();
      }
    });
  }

  if (typeof document.addEventListener === 'function' && !ChainView._signalReviewDelegated) {
    ChainView._signalReviewDelegated = true;
    document.addEventListener('click', (e) => {
      const reviewBtn = e.target?.closest?.('#decision-detail-card .dd-sig-review-btn');
      if (reviewBtn) {
        e.stopPropagation();
        if (typeof window.openSignalHistoryModal === 'function') window.openSignalHistoryModal();
        return;
      }
      const row = e.target?.closest?.('#decision-detail-card .dd-sig');
      if (row) {
        e.stopPropagation();
        if (typeof window.openSignalHistoryModal === 'function') {
          window.openSignalHistoryModal({
            slotKey: row.dataset?.signalSlot || '',
            signalId: row.dataset?.signalId || '',
          });
        }
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target?.closest?.('#decision-detail-card .dd-sig');
      if (row) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.openSignalHistoryModal === 'function') {
          window.openSignalHistoryModal({
            slotKey: row.dataset?.signalSlot || '',
            signalId: row.dataset?.signalId || '',
          });
        }
      }
    });
  }
};

ChainView.prototype._flashLiveEl = function(el, cls, markChanged = false) {
  if (!el || !el.classList) return;
  el.classList.remove('tick-flash-up', 'tick-flash-down', 'live-crit-flash');
  void el.offsetWidth;
  if (cls) el.classList.add(cls);
  if (markChanged && el.dataset) {
    el.dataset.liveChanged = 'true';
    if (el._liveChangedTimer) clearTimeout(el._liveChangedTimer);
    el._liveChangedTimer = setTimeout(() => {
      if (el.dataset) delete el.dataset.liveChanged;
      el._liveChangedTimer = null;
    }, 6000);
  }
};

ChainView.prototype._indicateCriticalLiveChanges = function(d) {
  if (!d || typeof document === 'undefined') return;
  const key = `${String(d.symbol || '').toUpperCase()}|${String(d.expiry || '').toUpperCase()}`;
  const dec = (d.decision && typeof d.decision === 'object') ? d.decision : {};
  const next = {
    future: Number(d.future),
    vix: Number(d.indiaVix),
    call: String(dec.call || dec.verdict || '').trim(),
    tradeability: String(d.tradeability || dec.tradeability || '').trim(),
    ceWall: Number(d.ceWall),
    peWall: Number(d.peWall),
    maxPain: Number(d.maxPain),
    atm: Number(d.atm),
    regime: String(d.market?.regime || '').trim(),
  };
  const prev = this._lastCriticalLiveState;
  if (!prev || this._lastCriticalLiveKey !== key) {
    this._lastCriticalLiveKey = key;
    this._lastCriticalLiveState = next;
    return;
  }
  this._lastCriticalLiveState = next;

  if (Number.isFinite(next.future) && next.future > 0 && Number.isFinite(prev.future) && prev.future > 0 && next.future !== prev.future) {
    this._flashLiveEl(document.getElementById('topbar-future'), next.future > prev.future ? 'tick-flash-up' : 'tick-flash-down', false);
  }
  if (Number.isFinite(next.vix) && next.vix > 0 && Number.isFinite(prev.vix) && prev.vix > 0) {
    const vixDiffPct = Math.abs((next.vix - prev.vix) / prev.vix) * 100;
    if (vixDiffPct >= 0.25) {
      this._flashLiveEl(document.getElementById('topbar-vix'), 'live-crit-flash', true);
    }
  }
  if (next.call && prev.call && next.call !== prev.call) {
    this._flashLiveEl(document.getElementById('decision-engine-card'), 'live-crit-flash', true);
  }
  if (next.tradeability && prev.tradeability && next.tradeability !== prev.tradeability) {
    this._flashLiveEl(document.querySelector('#decision-engine-card .verdict-tradeability'), 'live-crit-flash', true);
  }
  if (Number.isFinite(next.ceWall) && next.ceWall > 0 && Number.isFinite(prev.ceWall) && prev.ceWall > 0 && next.ceWall !== prev.ceWall) {
    this._flashLiveEl(document.querySelector('.decision-flow-walls .oic-build-row--ce'), 'live-crit-flash', true);
  }
  if (Number.isFinite(next.peWall) && next.peWall > 0 && Number.isFinite(prev.peWall) && prev.peWall > 0 && next.peWall !== prev.peWall) {
    this._flashLiveEl(document.querySelector('.decision-flow-walls .oic-build-row--pe'), 'live-crit-flash', true);
  }
  if (Number.isFinite(next.maxPain) && next.maxPain > 0 && Number.isFinite(prev.maxPain) && prev.maxPain > 0 && next.maxPain !== prev.maxPain) {
    this._flashLiveEl(document.querySelector('.decision-flow-level-max-pain'), 'live-crit-flash', true);
  }
  if (Number.isFinite(next.atm) && next.atm > 0 && Number.isFinite(prev.atm) && prev.atm > 0 && next.atm !== prev.atm) {
    this._flashLiveEl(document.getElementById('atm-greeks-heading'), 'live-crit-flash', true);
  }
};

ChainView.prototype.buildGreeksMoneynessHtml = function(d) {
  let isOpen = false;
  if (typeof document !== 'undefined') {
    const existing = document.getElementById('sec-greeks-moneyness');
    if (existing && existing.tagName === 'DETAILS') {
      isOpen = Boolean(existing.open);
    } else if (typeof loadDashboardUiState === 'function') {
      const saved = loadDashboardUiState();
      isOpen = Array.isArray(saved?.openDetails) && saved.openDetails.includes('sec-greeks-moneyness');
    }
  }
  return `
    <details id="sec-greeks-moneyness" class="section-card sc-violet greeks-moneyness-card"${isOpen ? ' open' : ''}
      ontoggle="if(this.open&&window.resizeGreeksMoneynessChart)requestAnimationFrame(()=>window.resizeGreeksMoneynessChart('greeksChart'))">
      <summary class="greeks-moneyness-summary">
        <span class="section-title"><span class="section-icon">Δ</span>Greeks by Moneyness</span>
        <div class="atm-greeks-summary" aria-label="ATM Greeks at ${fmtI(d.atm)}">
          <div class="atm-greeks-heading" id="atm-greeks-heading">ATM ${fmtI(d.atm)}</div>
          <div><span>Delta</span><strong id="atm-greek-delta">${fmtN(d.atmDelta,4)}</strong></div>
          <div title="Per-lot gamma for a 1% spot move (bs_gamma × lot × spot / 100)"><span>Gamma (1% spot/lot)</span><strong id="atm-greek-gamma">${fmtN(d.atmGamma,4)}</strong></div>
          <div title="Daily ATM call time decay per unit (₹/day). Home chip shows combined CE+PE straddle %/day."><span>Theta/day (CE)</span><strong id="atm-greek-theta" class="bear">${fmtN(d.atmTheta,2)}</strong></div>
          <div><span>Vega</span><strong id="atm-greek-vega">${fmtN(d.atmVega,2)}</strong></div>
        </div>
        <span class="greeks-moneyness-details-link">Chart details <span aria-hidden="true">⌄</span></span>
      </summary>
      <div class="greeks-moneyness-body">
        <div class="greeks-moneyness-legend">
          <span><i style="background:#2a78d6;"></i>Delta (call)</span>
          <span><i style="background:#1baf7a;"></i>Gamma</span>
          <span><i style="background:#e34948;"></i>|Theta| decay</span>
          <span><i style="background:#eda100;"></i>Vega</span>
        </div>
        <div class="chart-expand-wrap greeks-moneyness-chart" role="button" tabindex="0" aria-label="Expand Greeks by Moneyness chart" onclick="openGreeksChartModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openGreeksChartModal();}" title="Click to expand">
          <span class="chart-expand-icon" title="Expand">⤢</span>
          <canvas id="greeksChart" role="img" aria-label="Line chart showing how delta, gamma, theta, and vega change shape from deep OTM through ATM to deep ITM for a call option, updated live from the option chain.">Delta rises steadily from OTM to ITM. Gamma, theta decay, and vega all peak at the at-the-money strike and fall off toward both deep ITM and deep OTM.</canvas>
        </div>
      </div>
    </details>`;
};

ChainView.prototype.buildStratSimulatorHtml = function(d) {
  const strats = d.strategies || [];
  function renderSimRangeRow(cfg) {
    const raw = cfg.override != null ? parseFloat(cfg.override) : cfg.base;
    const value = cfg.clamp ? Math.min(cfg.max, Math.max(cfg.min, Math.round(raw))) : raw;
    return `
        <div class="sim-ctrl-row">
          <span class="sim-ctrl-label">${cfg.label}</span>
          <input type="range" class="sim-ctrl-slider" id="sim-${cfg.id}-slider" min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" value="${value}" oninput="${cfg.overrideVar}=parseFloat(this.value);app.simulator.gexScenarioDirty=true;simUpdate()">
          <span class="sim-ctrl-val" id="sim-${cfg.id}-val">${cfg.fmt(value)}</span>
        </div>`;
  }

  let stratSimulatorHtml = '';
  if (app.strategy.selectionSymbol !== d.symbol) {
    app.strategy.selectionSymbol = d.symbol || null;
    app.strategy.selectionTouched = false;
  }
  if (!app.strategy.selectionTouched) {
    const decisionStrategy = String((d.decision && (d.decision.suggestedStrategy
      || (d.decision.autoStrategy && d.decision.autoStrategy.name))) || '').trim().toLowerCase();
    const recommendedIdx = decisionStrategy
      ? strats.findIndex(s => String(s.name || '').trim().toLowerCase() === decisionStrategy)
      : -1;
    if (recommendedIdx >= 0) _selStratIdx = recommendedIdx;
  }
  if (_selStratIdx >= strats.length) _selStratIdx = 0;
  const stratOpts = strats.map((s, i) => `<option value="${i}"${i === _selStratIdx ? ' selected' : ''}>${escapeHtml(s.name || ('Strategy ' + (i + 1)))}</option>`).join('');

  const simCtx = d.ctx || {};
  const greeksData = d.greeks || [];
  const spot = d.spot || simCtx.spot || 0;
  const atmStrike = d.atm || simCtx.atm || 0;
  const defaultStep = spot > 0 && spot < 100 ? 0.5 : spot > 0 && spot < 1000 ? 5 : 50;
  const step = greeksData.length > 1
    ? (Math.abs(greeksData[1].strike - greeksData[0].strike) || defaultStep)
    : defaultStep;
  const simGs = d.gexSummary && typeof d.gexSummary === 'object' ? d.gexSummary : null;
  const simSummaryGex = simGs && simGs.totalGex != null && simGs.totalGex !== '' && Number.isFinite(Number(simGs.totalGex))
    ? Number(simGs.totalGex)
    : null;
  const simSummaryFlip = simGs && simGs.gammaFlipStrike != null && simGs.gammaFlipStrike !== '' && Number.isFinite(Number(simGs.gammaFlipStrike)) && Number(simGs.gammaFlipStrike) > 0
    ? Number(simGs.gammaFlipStrike)
    : null;
  const totalGEX = simSummaryGex != null ? simSummaryGex : computeNetGEX(greeksData);
  const flipRow = simSummaryFlip != null ? { strike: simSummaryFlip } : computeGammaFlip(greeksData, atmStrike);
  const flipStrike = flipRow ? flipRow.strike : 0;
  const vannaMultiplier = 1.0 + Math.abs(totalGEX) / 30;

  const roundBound = spot > 0 && spot < 200 ? (v) => Number(v.toFixed(2)) : (v) => Math.round(v);
  const simRangeControls = [
    { id: 'spot', label: window.dashboardInstrumentMode === 'currency' ? 'Futures Price' : 'Spot Price',
      min: roundBound(spot * 0.97), max: roundBound(spot * 1.03), step: step,
      override: _simSpotOverride, overrideVar: '_simSpotOverride',
      base: spot, clamp: !(spot > 0 && spot < 200), fmt: v => (spot > 0 && spot < 200 ? fmtN(v, 2) : fmtI(Math.round(v))) },
    { id: 'iv', label: 'IV (%)',
      min: 8, max: 50, step: 0.5,
      override: _simIvOverride, overrideVar: '_simIvOverride',
      base: d.atmIV || simCtx.baseIv || 15, fmt: v => fmtN(v, 1) },
  ];

  stratSimulatorHtml += `<div class="strategy-simulator-grid" style="display:grid;grid-template-columns:${strats.length?'1fr 1fr':'1fr'};gap:16px;margin-bottom:18px;align-items:stretch;">

    ${strats.length ? `
    <!-- LEFT: Strategy Payoff -->
    <div id="sec-strats" class="section-card sc-amber" style="min-width:0;min-height:0;overflow:hidden;display:flex;flex-direction:column;">

      <div class="section-header strat-focus-header" role="button" tabindex="0"
           aria-label="Open Strategy Payoff full view"
           onclick="if(!event.target.closest('button,select,input'))openStratPayoffModal()"
           onkeydown="if((event.key==='Enter'||event.key===' ')&&!event.target.closest('button,select,input')){event.preventDefault();openStratPayoffModal();}">
        <span class="section-title"><span class="section-icon">🎯</span>Strategy Payoff</span>
        <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
      </div>

      <!-- Dropdowns row -->
      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <select id="strat-select" onchange="onStrategyPicked(this.value)" style="
          flex:1;padding:10px 14px;font-size:13px;font-weight:600;
          background:var(--bg2);color:var(--txt);
          border:1px solid var(--border);border-radius:8px;
          font-family:var(--sans);cursor:pointer;outline:none;
          appearance:none;-webkit-appearance:none;
          background-image:url('data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'12\\' height=\\'8\\' viewBox=\\'0 0 12 8\\'><path d=\\'M1 1l5 5 5-5\\' stroke=\\'%23868E96\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'></path></svg>');
          background-repeat:no-repeat;background-position:right 12px center;padding-right:34px;
        ">${stratOpts}</select>
        <select id="strat-strike-select" onchange="_selStrike=this.value?parseFloat(this.value):null;renderStratPayoff()" style="
          flex:1;padding:10px 14px;font-size:13px;font-weight:600;
          background:var(--bg2);color:var(--txt);
          border:1px solid var(--border);border-radius:8px;
          font-family:var(--sans);cursor:pointer;outline:none;
          appearance:none;-webkit-appearance:none;
          background-image:url('data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'12\\' height=\\'8\\' viewBox=\\'0 0 12 8\\'><path d=\\'M1 1l5 5 5-5\\' stroke=\\'%23868E96\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'></path></svg>');
          background-repeat:no-repeat;background-position:right 12px center;padding-right:34px;
        "><option value="">ATM Strike</option></select>
      </div>

      <!-- Metric cards row -->
      <div id="strat-metrics" style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;"></div>

      <!-- Payoff chart canvas — click to expand Strategy Payoff modal -->
      <div class="chart-expand-wrap" role="button" tabindex="0" aria-label="Expand Strategy Payoff" onclick="openStratPayoffModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openStratPayoffModal();}" title="Click to expand" style="cursor:zoom-in;background:var(--bg2);border:1px solid var(--border);border-radius:10px;padding:14px 14px 10px;position:relative;">
        <span class="chart-expand-icon" title="Expand">⤢</span>
        <canvas id="strat-payoff-canvas" role="img" aria-label="Strategy profit and loss payoff in Indian rupees by underlying price" style="width:100%;display:block;" height="280">Strategy payoff values are available in the strategy summary.</canvas>
      </div>

      <!-- Leg pills -->
      <div id="strat-legs-row" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center;"></div>

    </div>` : ''}

    <!-- RIGHT: Institutional F&O Simulator -->
    <div id="sec-simulator" class="sim-wrap sim-amber" style="min-width:0;min-height:0;display:flex;flex-direction:column;">

      <div class="sim-header sim-focus-header" role="button" tabindex="0"
           aria-label="Open Scenario — Institutional F&O Simulator full view"
           onclick="if(!event.target.closest('button,select,input'))openSimulatorFocusModal()"
           onkeydown="if((event.key==='Enter'||event.key===' ')&&!event.target.closest('button,select,input')){event.preventDefault();openSimulatorFocusModal();}">
        <div class="sim-title">Scenario — Institutional F&amp;O Simulator</div>
        <span class="sim-header-actions">
          <button type="button" class="btn btn-sm" onclick="event.stopPropagation();resetScenario()" aria-label="Reset scenario inputs to current live references" title="Reset scenario inputs only; live data is not reloaded">Reset to Live</button>
          <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
        </span>
      </div>
      <div class="sim-body" style="padding:10px 14px;">

        <div class="sim-chart-area chart-expand-wrap" role="button" tabindex="0" aria-label="Expand Institutional Simulator" onclick="openSimulatorFocusModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openSimulatorFocusModal();}" title="Click to expand" style="cursor:zoom-in;padding-bottom:12px;position:relative;" id="sim-chart-container">
          <span class="chart-expand-icon" title="Expand">⤢</span>
          <div class="sim-chart-label"><span id="sim-gex-title">Live Net GEX Profile (₹B)</span> &#8593; <span id="sim-gex-scope" style="text-transform:none;font-weight:500;color:var(--text-tertiary);letter-spacing:0;font-size:10px;">(Live Baseline)</span>
            <span class="sim-force-bar" role="group" aria-label="Dealer force mode" onclick="event.stopPropagation()">
              <button type="button" class="sim-force-pill is-active" data-force-mode="gex" aria-pressed="true" onclick="event.stopPropagation();app.simulator.setSimForceMode('gex')">GEX</button>
              <button type="button" class="sim-force-pill" data-force-mode="vex" aria-pressed="false" title="Vanna exposure per 1% IV move" onclick="event.stopPropagation();app.simulator.setSimForceMode('vex')">VEX</button>
              <button type="button" class="sim-force-pill" data-force-mode="cex" aria-pressed="false" title="Charm exposure per calendar day" onclick="event.stopPropagation();app.simulator.setSimForceMode('cex')">CEX</button>
              <button type="button" class="sim-force-pill" data-force-mode="all" aria-pressed="false" onclick="event.stopPropagation();app.simulator.setSimForceMode('all')">All</button>
            </span>
            <span class="sim-force-legend" aria-hidden="true"><span><i class="sim-force-dot" style="background:#26a69a;"></i>GEX</span><span><i class="sim-force-dot" style="background:#a855f7;"></i>VEX</span><span><i class="sim-force-dot" style="background:#f59e0b;"></i>CEX/Cum</span></span>
          </div>
          <canvas id="sim-gex-canvas" role="img" aria-label="Scenario-adjusted net gamma exposure by strike" height="180">Scenario gamma values are available in the surrounding scenario analysis.</canvas>
          <div class="sim-annot" id="sim-annot"></div>
        </div>

        <div class="sim-regime-bar" id="sim-regime-bar">
          <span class="sim-regime-label" id="sim-regime-label">Live Dealer Regime</span>
          <div class="sim-regime-track" id="sim-regime-track"><div class="sim-regime-needle" id="sim-regime-needle" style="left:50%;"></div></div>
          <span class="sim-regime-val" id="sim-regime-val">Balanced</span>
          <select class="sim-dealer-sel" id="sim-dealer-sel" onchange="_simDealerOverride=this.value;app.simulator.gexScenarioDirty=true;simUpdate()" style="flex:none;flex-shrink:0;margin-left:8px;width:12ch;max-width:12ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            <option value="0"${_simDealerOverride === null || _simDealerOverride === '0' ? ' selected' : ''}>Auto</option>
            <option value="1"${_simDealerOverride === '1' ? ' selected' : ''}>Long Gamma</option>
            <option value="-1"${_simDealerOverride === '-1' ? ' selected' : ''}>Short Gamma</option>
            <option value="0.5"${_simDealerOverride === '0.5' ? ' selected' : ''}>Mild Long</option>
            <option value="-0.5"${_simDealerOverride === '-0.5' ? ' selected' : ''}>Mild Short</option>
          </select>
        </div>

        <div class="sim-stats-row">
          <div class="sim-stat">
            <div class="sim-stat-label" id="sim-stat-gex-label">Live Net GEX (₹B)</div>
            <div class="sim-stat-val" id="sim-stat-gex" style="color:${totalGEX >= 0 ? 'var(--blue)' : 'var(--red)'};">${fmtN(totalGEX, 2)}</div>
            <div class="sim-stat-sub">${totalGEX >= 0 ? 'Live: long gamma (dampens)' : 'Live: short gamma (amplifies)'}</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label">Scenario Vanna Multiplier</div>
            <div class="sim-stat-val" id="sim-stat-vanna" style="color:var(--amber);">${fmtN(vannaMultiplier, 2)}</div>
            <div class="sim-stat-sub">IV-flow amplifier</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label" id="sim-stat-flip-label">Live Gamma Flip</div>
            <div class="sim-stat-val" id="sim-stat-flip" style="color:var(--red);">${flipStrike ? fmtI(flipStrike) : '--'}</div>
            <div class="sim-stat-sub">Short &rarr; Long GEX</div>
          </div>
        </div>

        <div style="font-size:9px;font-weight:600;color:var(--txt3);text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px;">Scenario Inputs · Live references remain unchanged</div>
        <div class="sim-controls" style="grid-template-columns:1fr;">
          ${simRangeControls.map(renderSimRangeRow).join('')}
        </div>

      </div>

    </div>

  </div>

  `;
  return stratSimulatorHtml;
};

ChainView.prototype.buildStrategySimulatorCardHtml = function(d) {
  const strats = d?.strategies || [];
  const greeks = d?.greeks || [];
  if (!strats.length && !greeks.length) return '';
  const stratSimulatorHtml = this.buildStratSimulatorHtml(d);
  if (!stratSimulatorHtml) return '';
  return `<details class="card" id="strategy-simulator-card" open>
    <summary onclick="if(!this.parentElement.open)requestAnimationFrame(()=>app.ui.scrollExpandedCardIntoView(this.parentElement))">
      <div class="card-head"><span class="ic">🧪</span>${strats.length ? 'Strategy Payoff &amp; ' : ''}Institutional F&amp;O Simulator<span class="fill"></span></div>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      ${stratSimulatorHtml}
    </div>
  </details>`;
};

ChainView.prototype.buildAnalyticsWorkspacesHtml = function(d, options = {}) {
  const includeOverview = options.includeOverview !== false;
  const activeAnalyticsSegment = options.activeAnalyticsSegment
    || (typeof app !== 'undefined' && app.ui && app.ui.analyticsSegment)
    || 'overview';
  const visibleWorkspaces = options.visibleWorkspaces instanceof Set
    ? options.visibleWorkspaces
    : new Set(
      (typeof app !== 'undefined' && app.ui && app.ui.dashboardDestination === 'analytics')
        ? (activeAnalyticsSegment && activeAnalyticsSegment !== 'overview'
          ? [activeAnalyticsSegment]
          : ['flow', 'institutional', 'advanced', 'validation'])
        : []
    );
  const workspaceVisible = id => visibleWorkspaces.has(id);
  let h = includeOverview ? this.buildAnalyticsOverviewHtml(activeAnalyticsSegment) : '';

  h += `<section id="workspace-flow" class="dashboard-workspace" data-dashboard-workspace="flow"${workspaceVisible('flow') ? '' : ' hidden'}><div id="oi-flow-section">

  <div id="zone-capital-flow" class="zone-divider zone-divider--primary"><span class="zone-divider-title">Participation Evidence</span><span class="zone-divider-subtitle">Institutional activity and unusual option turnover</span></div>
  <div class="capital-flow-story">
    <div class="capital-flow-support-grid" aria-label="Supporting flow evidence">
      ${buildFiiDiiSummaryCard(d)}
      <div id="sdt-panel" class="section-card sc-neutral velocity-summary-card">
        <button class="section-header nav-card-header" onclick="openVolOiVelocityModal()"
           aria-label="Open Vol/OI Velocity by Strike chart" title="Open the Vol/OI chart">
          <span class="section-title nav-card-header-label"><span class="section-icon">⚡</span>Vol/OI Velocity by Strike <span style="text-transform:none;font-weight:500;color:var(--text-tertiary);letter-spacing:0;">(Unusual Turnover)</span></span>
          <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
        </button>
        <div class="voi-summary" id="oi-flow-block-summary" aria-live="polite">
          <div class="voi-summary-stats"><span class="voi-stat"><small>High turnover</small><strong>—</strong></span><span class="voi-stat"><small>Calls</small><strong>—</strong></span><span class="voi-stat"><small>Puts</small><strong>—</strong></span></div>
          <div class="voi-summary-note">Waiting for option chain data…</div>
        </div>
      </div>
    </div>
  </div>

  </div></section>`;

  h += `<section id="workspace-institutional" class="dashboard-workspace" data-dashboard-workspace="institutional"${workspaceVisible('institutional') ? '' : ' hidden'}>`;
  h += '<div id="zone-institutional" class="zone-divider zone-divider--secondary"><span class="zone-divider-title">Institutional Activity</span><span class="zone-divider-subtitle">Near-ATM footprint, Smart Money, and capital concentration</span></div>';
  h += `<div class="institutional-research-grid">
    ${app.exec.buildInstitutionalActivitySummaryCard(d)}
    ${app.exec.buildCapitalConcentrationCard(d)}
    ${this.buildProbabilityHtml(d)}
  </div>`;
  h += '</section>';

  const advFocus = (typeof window !== 'undefined' && window.fnoHomeView?.analyticsFocus) || '';
  const advFocusAttr = (advFocus === 'advanced' || advFocus === 'simulator')
    ? ` data-analytics-focus="${advFocus}"`
    : '';
  h += `<section id="workspace-advanced" class="dashboard-workspace" data-dashboard-workspace="advanced"${workspaceVisible('advanced') ? '' : ' hidden'}${advFocusAttr}>`;
  h += '<div id="zone-advanced-analytics" aria-hidden="true"></div>';
  h += this.buildAdvancedAnalyticsHtml(d);
  h += this.buildStrategySimulatorCardHtml(d);
  h += '</section>';

  h += `<section id="workspace-validation" class="dashboard-workspace" data-dashboard-workspace="validation"${workspaceVisible('validation') ? '' : ' hidden'}>`;
  h += '<div id="zone-confirmation" class="zone-divider zone-divider--tertiary"><span class="zone-divider-title">Risk &amp; Validation</span><span class="zone-divider-subtitle">Volatility and scenario P&amp;L</span></div>';
  h += `<div class="validation-research-grid">
    ${this.buildVolatilityHtml(d)}
    ${this.buildScenarioAnalysisHtml(d)}
  </div>`;
  h += '</section>';
  return h;
};

ChainView.prototype.renderDashboard = function(d) {
  if (window.dashboardInstrumentMode === 'currency') {
    // Keep the Equity dashboard renderer and workspace layout; substitute
    // only the instrument values with the selected CDS quote and chain.
    d = window.currencyRates ? window.currencyRates.projectPayload(d) : d;
  }
  if (window.dashboardInstrumentMode === 'commodity' || window.dashboardInstrumentMode === 'stock') {
    // The selected MCX or cash-equity instrument owns the dashboard payload
    // while this mode is active; F&O websocket snapshots are not a fallback.
    return;
  }
  if (d.symbol && d.lotSize && typeof window.ptSetAuthoritativeLotSize === 'function') {
    window.ptSetAuthoritativeLotSize(d.symbol, d.lotSize);
  }
  const atm=activeAtm(d);
  const greeksAll=d.greeks||[];
  const straddle=(d.callPremium||0)+(d.putPremium||0);
  const chain=getFilteredChain(d);
  // getVisibleRangeGreeks/computeNetGEX (metrics.js, IA redesign step 6)
  // — this "greeks" var is the same visible-range filter
  // _rerenderChainPanels and exec-view.js's Greeks/GEX card wiring each
  // used to redo independently. totalGEX below feeds the Greeks/Net GEX
  // Alerts card's "Live, Visible Range" figure (see chain-greeks.js's
  // step-6 correction comment) — NOT whole-chain.
  const greeks=getVisibleRangeGreeks(d, chain);
  const combinedMode=true;
  
  const maxOI=Math.max(...chain.map(r=>Math.max(r.ceOI||0,r.peOI||0)),1);
  // Keep d.totalGEX aligned with backend whole-chain gexSummary when present
  // so Home Overview, Alignment Check, and the Volatility Hub agree; fall back
  // to visible-range computeNetGEX only when gexSummary is unavailable.
  const summaryGexRaw = d.gexSummary && d.gexSummary.totalGex;
  const totalGEX = (summaryGexRaw != null && summaryGexRaw !== '' && Number.isFinite(Number(summaryGexRaw)))
    ? Number(summaryGexRaw)
    : computeNetGEX(greeks);
  // Derive an immutable snapshot instead of mutating the incoming store snapshot in place.
  if (d.totalGEX !== totalGEX) {
    d = typeof freezeMarketSnapshot === 'function'
      ? freezeMarketSnapshot({ ...d, totalGEX }, {
          snapshotVersion: d._snapshotVersion,
          baselineVersion: d._baselineVersion,
          mode: d._projectedMode || (typeof window !== 'undefined' && window.dashboardInstrumentMode) || 'equity',
        })
      : Object.freeze({ ...d, totalGEX });
  }
  if (typeof app !== 'undefined' && app.data && typeof app.data.setProjectedData === 'function') {
    d = app.data.setProjectedData(d, d._projectedMode);
  } else {
    _data = d;
  }
  const isBull=isBullBias(d);
  const isBear=isBearBias(d);
  const sigs=d.signals||[];
  
  let h='';

  // ── TOP BAR (first) ──
  // Index ticker (fixed order NIFTY/BANKNIFTY/MIDCPNIFTY/SENSEX) is now
  // rendered inline inside renderTopBarHtml() itself, so no separate patch
  // call is needed here.
  const decisionHtml = this.splitDecisionBoxHtml(this.renderDecisionBoxHtml(d));
  h+=this.renderMarketHeaderHtml(d, isBear, decisionHtml);
  this._lastTopBarSymbol = d.symbol;

  // Keep destination-specific navigation below the stable top content. This
  // prevents switching from Home to Market from inserting a header above the
  // decision and shifting the decision/chart position.

  // The decision stays visible on Home/Market as the stable anchor. Analytics
  // intentionally presents its research sections together in one scrollable,
  // single-column workspace so the full evidence path is visible in sequence.
  const activeWorkspace = app.ui.dashboardWorkspace || 'positioning';
  const activeDestination = app.ui.dashboardDestination || 'home';
  const activeAnalyticsSegment = app.ui.analyticsSegment || 'overview';
  const activeMarketSegment = app.ui.marketSegment || '';

  // Primary desktop destinations group the existing analytical workspaces.
  // No analytics are duplicated or recomputed here.
  const visibleWorkspaces = new Set(
    activeDestination === 'market'
      ? ['positioning']
      : activeDestination === 'analytics'
        ? (activeAnalyticsSegment === 'overview'
          ? ['flow', 'institutional', 'advanced', 'validation']
          : [activeAnalyticsSegment])
        : []
  );

  const workspaceVisible = id => visibleWorkspaces.has(id);
  const marketSegmentVisible = id => activeDestination === 'market' && (!activeMarketSegment || activeMarketSegment === id);

  // Workspace navigation belongs to the persistent product rail.
  // The old in-content workspace tab strip has been retired.

  h += `<section id="workspace-positioning" class="dashboard-workspace" data-dashboard-workspace="positioning"${workspaceVisible('positioning')?'':' hidden'}>`;
  h += this.buildMarketOverviewHtml(activeMarketSegment);

  // NOTE: Conviction Multiplier Gauge moved into Advanced Analytics
  // (advanced-analytics-view.js) — it's a derived confirm/conflict check
  // built entirely from data already shown elsewhere (FII/DII, gamma
  // flip, PCR expansion, smart money lean), not an at-a-glance fact of
  // its own, so it doesn't need to compete with the Decision Engine for
  // always-visible space. See buildAdvancedAnalyticsHtml.

  // ── ZONE: STRUCTURE & POSITIONING (IA redesign step 1, see
  // dashboard-redesign-proposal.md §2.1/§5) ── Where is positioning
  // concentrated, and what gamma regime are we in. Market Health & Story,
  // Greeks/Net GEX Alerts, Option Chain Snapshot, the dense chain table,
  // and Greeks by Moneyness all answer that same family of question, so
  // they're grouped here as one zone instead of being split across the
  // exec grid / chain-anchor / old #sec-tier2 in build order. Institutional
  // Positioning cards (Market Regime & Smart Money / Footprint Score /
  // Capital Concentration) that used to render as this grid's cards 4-6
  // are now organized with their dedicated research views.
  // Divider styling (was inline `style=`, repeated identically at all
  // four zone boundaries) moved to .zone-divider/.zone-divider--* in
  // layout.css as of step 5 — see that block for the weight rationale.
  // Build the collapsed Greeks-by-Moneyness detail beneath the Pulse summary.
  const greeksMoneynessHtml = this.buildGreeksMoneynessHtml(d);

  h += `<div class="market-segment-content" data-market-segment="pulse" id="zone-structure"${marketSegmentVisible('pulse')?'':' hidden'}>
    ${greeksMoneynessHtml}
  </div>`;

  // The chain summary is the gateway to the primary trading workspace, so
  // it owns a full row instead of competing for a third of the context grid.
  h += `<div id="zone-market-snapshot" class="market-segment-content" data-market-segment="snapshot"${marketSegmentVisible('snapshot')?'':' hidden'}>
    ${app.chain.buildChainSummaryHtml(d)}
  </div>`;

  // ── OPTIONS CHAIN ──
  // The dense Option Chain table itself lives as a static block outside
  // the dedicated Option Chain surface is synchronized separately, so this Dashboard render does not own its DOM.
  // by a dashboard rebuild — chain-anchor just marks where that block
  // gets moved to (right after the full-rebuild swap below), still within
  // the Structure & Positioning zone. The duplicate chain table + right
  // analytics panel that used to be generated directly in this template
  // have been removed: the main dense Option Chain table (see
  // ChainDenseView.buildRowsHtml) now has the same click-a-row / "▶
  // Greeks" toggle-all reveal, and its own #rightPanel
  // (RightPanelView.renderRightPanel) already carries the identical
  // Signal / OI Analytics / Volume Analytics boxes plus a Bid/Ask depth
  // box. Open Interest changes remain available from the OI Flow research
  // action above and its dedicated native chart modal.
  h += '<div id="chain-anchor"></div>';
  if ((window.dashboardInstrumentMode || 'equity') === 'equity') {
    const breadthSlotVisible = activeDestination === 'market'
      && (!activeMarketSegment || activeMarketSegment === 'overview' || activeMarketSegment === 'breadth' || activeMarketSegment === 'heatmap');
    const breadthFilterAttr = (activeMarketSegment === 'breadth' || activeMarketSegment === 'heatmap')
      ? ` data-breadth-filter="${activeMarketSegment}"`
      : '';
    h += `<div id="fno-breadth-slot" class="market-segment-content fno-breadth-slot" data-market-segment="breadth"${breadthFilterAttr}${breadthSlotVisible ? '' : ' hidden'}></div>`;
  }

  // NOTE: the old always-visible #sec-iv "IV Surface" alerts section, and
  // the Tier-3 "IV vs HV / Skew" collapsible it later merged into, are
  // both gone now — the latter was removed 2026-08-01 as a duplicate of
  // Advanced Analytics' IV Rank Details card (see the block above where
  // #sec-tier3 used to be built). The full per-strike CE/PE bar table
  // still lives in its own modal (openIvSurfaceModal()), refreshed by
  // renderIvSurfaceModal().

  // ── TIER-3 SUPPORTING DETAIL ──
  // Used to hold dOI · 5/15/30m, IV vs HV / Skew, and ATM Greeks. dOI was
  // removed as redundant with the Option Chain Snapshot card's "OI Flow"
  // strip; ATM Greeks moved into the Δ Greeks / Net GEX exec card
  // (2026-08-01). IV vs HV / Skew is now removed too (2026-08-01) — it
  // duplicated Advanced Analytics' own "IV Rank Details" card
  // (advanced-analytics-view.js), which covers the same IV/HV/skew/rank
  // figures. Note the one thing that doesn't carry over: this card's two
  // alert rows (elevated skew, IV rank at an extreme) — Advanced
  // Analytics' version is explicitly a "distilled ... without its alert
  // rows" readout (see its own comment), so those two alert conditions
  // aren't surfaced anywhere on the dashboard anymore. #sec-tier3 itself
  // is gone along with its last card; nothing else rendered into it.

  // Advanced Analytics and its Strategy Payoff / Institutional F&O
  // Simulator stay together in the Analytics destination — they're
  // exploration tools, not part of the Home decision overview.
  h += '</section>';
  h += this.buildAnalyticsOverviewHtml(activeAnalyticsSegment);
  h += this.buildAnalyticsWorkspacesHtml(d, { includeOverview: false, visibleWorkspaces });
  h += '<div id="decision-risk-plan-dock"></div>';


  // Risk Dashboard (Trade grade / IV regime / Trap warning / key levels)
  // used to be its own standalone section-card here. Removed — that
  // content now folds into the Tier-1 verdict card's second row (see
  // renderDecisionBoxHtml in chain-template.js), so it's seen immediately
  // instead of requiring a scroll past OI Flow/IV Surface/Simulator to
  // reach it. keyLevels (R1/S1/R2/S2) still lives in the Decision Detail
  // collapsible's S&R Levels grid, unchanged.



  // Detach the chart canvases before the full rebuild so their last-drawn
  // frame stays on screen instead of flashing blank while charts redraw.
  const _oldPayoffCanvas = document.getElementById('strat-payoff-canvas');
  const _oldGexCanvas = document.getElementById('sim-gex-canvas');

  // ── FLICKER FIX: preserve the whole Strategy Payoff / Institutional
  // Simulator / Greeks-by-Moneyness subtrees across live ticks ──
  // Every WS tick runs this full rebuild, which was destroying and
  // recreating ALL of their DOM every time — 4 range sliders, 2 <select>
  // dropdowns, and the vol-grid/strike-table, not just the two canvases
  // handled above. That churn is what read as "heavy flicker" on these
  // two sections specifically (native form controls repaint far more
  // noticeably than plain text does). Their actual numbers are already
  // refreshed afterward by renderStratPayoff()/simInit() without touching
  // these nodes, so it's safe to keep the old nodes as-is whenever the
  // strategy list itself hasn't structurally changed (same names/count) —
  // only rebuild them fresh when the strategy list actually changes.
  const dashEl = $i('dashboard');
  const _stratsSig = (d.strategies||[]).map(s=>s.name||'').join('|');
  const _keepInteractiveSubtrees = dashEl && dashEl.dataset.stratsSig === _stratsSig;
  const _oldStratsSection    = _keepInteractiveSubtrees ? document.getElementById('sec-strats') : null;
  const _oldGreeksMoneySect  = _keepInteractiveSubtrees ? document.getElementById('sec-greeks-moneyness') : null;
  const _prevGreeksMoneyEl   = document.getElementById('sec-greeks-moneyness');
  const _prevGreeksMoneyOpen = _prevGreeksMoneyEl
    ? Boolean(_prevGreeksMoneyEl.open)
    : (typeof loadDashboardUiState === 'function' && Array.isArray(loadDashboardUiState()?.openDetails)
        ? loadDashboardUiState().openDetails.includes('sec-greeks-moneyness')
        : false);
  const _oldSimSection       = _keepInteractiveSubtrees ? document.getElementById('sec-simulator') : null;
  const _oldSimDetailSection = _keepInteractiveSubtrees ? document.getElementById('sdt-panel') : null;
  const _wasSimCardOpen = Boolean(document.getElementById('strategy-simulator-card')?.open);
  const _prevAnalyticsOpenState = {
    'advanced-analytics-card': document.getElementById('advanced-analytics-card')?.open,
    'volatility-card': document.getElementById('volatility-card')?.open,
    'probability-card': document.getElementById('probability-card')?.open,
    'scenario-analysis-card': document.getElementById('scenario-analysis-card')?.open,
  };
  const _prevRiskPlanEl = document.querySelector('[data-risk-plan]');
  const _prevRiskPlanState = _prevRiskPlanEl
    ? { key: _prevRiskPlanEl.dataset?.riskPlanKey || '', open: Boolean(_prevRiskPlanEl.open) }
    : null;
  const _prevShortHorizonOpen = Boolean(document.querySelector('[data-short-horizon-details]')?.open);

  // The dense Option Chain block is never part of the `h` string above (it
  // only contains a `#chain-anchor` placeholder for it) — it's always the
  // same persistent DOM node, moved into place after every rebuild rather
  // than rebuilt, so its scroll position, click-to-reveal state, and live
  // data binding survive full rebuilds unconditionally (not just when the
  // strategy list is unchanged).
  const _chainSection    = document.getElementById('sec-chain');
  const _newsCard        = document.querySelector?.('.commodity-news') || window.equityStockView?._parkedNewsCard || null;
  const _breadthPanel    = document.getElementById?.('market-breadth-panel') || null;

  const _prevScrollY = window.scrollY;
  // Full rebuild replaces the chain table too, which would otherwise reset
  // its internal scroll on every live tick — capture it first so it can be
  // restored below unless we're deliberately re-centering on ATM.
  const _prevChainEl = $i('chain-scroll');
  const _prevChainScrollTop = _prevChainEl ? _prevChainEl.scrollTop : null;

  if (this._decisionDetailPending
      || (typeof isCardClickPending === 'function'
          && (isCardClickPending('chainSummary')
              || isCardClickPending('greeksMoneyness')
              || isCardClickPending('fiiDiiSummary')
              || isCardClickPending('instActivity')))) {
    setTimeout(() => this.renderDashboard(d), 60);
    return;
  }
  
  $i('dashboard').innerHTML = h;
  window.syncHomeTechnicalAnalysis?.(d);
  window.fnoHomeView?.sync(d);
  if (_newsCard && dashEl) {
    _newsCard.hidden = false;
    const _headerGrid = dashEl.querySelector?.('.market-header-grid');
    const _techAnalysis = _headerGrid?.querySelector?.('#home-technical-analysis');
    if (_techAnalysis) _techAnalysis.before(_newsCard);
    else if (_headerGrid) _headerGrid.after(_newsCard);
    else dashEl.append(_newsCard);
    if (window.equityStockView) window.equityStockView._parkedNewsCard = null;
  }
  if (window.commodityPrices?.refreshNewsIfSymbolChanged) {
    window.commodityPrices.refreshNewsIfSymbolChanged(d.symbol);
  }
  if (_breadthPanel) _breadthPanel.hidden = true;
  if (window.marketBreadth?.syncVisibility) {
    window.marketBreadth.syncVisibility();
  }
  const renderedChainTable = document.getElementById('option-chain-table');
  if (renderedChainTable) {
    renderedChainTable._syncedPayload = d;
    renderedChainTable._syncedRange = typeof _chainRange !== 'undefined' ? _chainRange : '';
  }
  const decisionDetail = document.getElementById('decision-detail-card');
  const decisionDetailDock = document.getElementById('decision-detail-dock');
  if (decisionDetail && decisionDetailDock) decisionDetailDock.prepend(decisionDetail);
  const riskPlan = document.querySelector('#sec-decision [data-risk-plan]');
  const riskPlanDock = document.getElementById('decision-risk-plan-dock');
  if (riskPlan && riskPlanDock) riskPlanDock.replaceChildren(riskPlan);
  window.ptPlaceDecisionRiskPlanForDestination?.();
  const freshSimCard = document.getElementById('strategy-simulator-card');
  if (freshSimCard && _wasSimCardOpen) freshSimCard.open = true;
  Object.entries(_prevAnalyticsOpenState).forEach(([cardId, wasOpen]) => {
    if (typeof wasOpen !== 'boolean') return;
    const cardEl = document.getElementById(cardId);
    if (cardEl && cardEl.tagName === 'DETAILS') cardEl.open = wasOpen;
  });
  if (_prevRiskPlanState) {
    const freshRiskPlan = document.querySelector('#decision-risk-plan-dock [data-risk-plan], #trade-risk-plan-slot [data-risk-plan], #sec-decision [data-risk-plan]');
    if (freshRiskPlan && (!freshRiskPlan.dataset?.riskPlanKey || !_prevRiskPlanState.key || freshRiskPlan.dataset.riskPlanKey === _prevRiskPlanState.key)) {
      freshRiskPlan.open = _prevRiskPlanState.open;
    }
  }
  const freshShortHorizonEl = document.querySelector('[data-short-horizon-details]');
  if (freshShortHorizonEl && (_prevShortHorizonOpen || window._marketDisclosureState?.shortHorizon)) {
    freshShortHorizonEl.open = true;
  }
  if (typeof app !== 'undefined' && app.chain && typeof app.chain.renderMiniChartCanvas === 'function') {
    app.chain.renderMiniChartCanvas();
  }
  if (typeof this._indicateCriticalLiveChanges === 'function') {
    this._indicateCriticalLiveChanges(d);
  }
  if(dashEl) dashEl.dataset.stratsSig = _stratsSig;
  if (window.moveExpirySelectIntoTopBar) moveExpirySelectIntoTopBar();
  // Top-bar content (VIX pill, badges, etc.) can change its rendered
  // height on any tick, so re-measure the sticky stack after each rebuild.
  requestAnimationFrame(updateStickyOffsets);
  // Full rebuild replaces every node, which resets scroll position; put it
  // back so a live tick doesn't yank the page while someone's reading it.
  window.scrollTo(0, _prevScrollY);
  requestAnimationFrame(app.chain.sizeAndScrollChain.bind(app.chain, _prevChainScrollTop));

  // Swap the whole old subtrees back in first (covers their canvases too),
  // then fall back to the narrower canvas-only swap below for whichever
  // ones weren't preserved (e.g. the very first render, or a tick where
  // the strategy list actually changed).
  if(_oldStratsSection){
    const fresh = document.getElementById('sec-strats');
    const focusHost = document.getElementById('strategy-focus-host');
    const focusOpen = document.getElementById('strat-payoff-modal')?.classList.contains('open');
    if(focusOpen && focusHost){
      if(fresh) fresh.remove();
      focusHost.appendChild(_oldStratsSection);
    }else if(fresh && fresh.parentNode){
      fresh.parentNode.replaceChild(_oldStratsSection, fresh);
    }
  }
  if(_oldGreeksMoneySect){
    const fresh = document.getElementById('sec-greeks-moneyness');
    if(fresh && fresh.parentNode) fresh.parentNode.replaceChild(_oldGreeksMoneySect, fresh);
  } else {
    const fresh = document.getElementById('sec-greeks-moneyness');
    if(fresh && fresh.tagName === 'DETAILS') {
      fresh.open = _prevGreeksMoneyOpen;
      if (fresh.open && window.resizeGreeksMoneynessChart) {
        requestAnimationFrame(() => window.resizeGreeksMoneynessChart('greeksChart'));
      }
    }
  }
  if(_oldSimSection){
    const fresh = document.getElementById('sec-simulator');
    const focusHost = document.getElementById('simulator-focus-host');
    const focusOpen = document.getElementById('simulator-focus-modal')?.classList.contains('open');
    if(focusOpen && focusHost){
      if(fresh) fresh.remove();
      focusHost.appendChild(_oldSimSection);
    }else if(fresh && fresh.parentNode){
      fresh.parentNode.replaceChild(_oldSimSection, fresh);
    }
  }
  if(_oldSimDetailSection){
    const fresh = document.getElementById('sdt-panel');
    if(fresh && fresh.parentNode) fresh.parentNode.replaceChild(_oldSimDetailSection, fresh);
  }

  // Drop the dense Option Chain block into the anchor point between
  // Decision/Executive boxes and OI Flow. Runs on every full rebuild
  // (not gated by _keepInteractiveSubtrees) since the chain block isn't
  // regenerated by this template at all — only relocated.
  // _chainRightPanel already lives INSIDE _chainSection — it's the second
  // Dashboard-local layout only; the dedicated Option Chain owns its own
  // DashboardPro.html). It used to also be independently re-inserted as a
  // sibling of _chainSection right after moving _chainSection itself,
  // which (a) pulled it out of the 1fr/220px grid it belongs in, making it
  // render as a detached-looking floating box instead of sitting next to
  // the table, and (b) on the following render could hand insertBefore a
  // node whose new position was already inside its own subtree, throwing
  // "the new child element contains the parent" and aborting the entire
  // render (visible as the loader/error screen appearing over stale data).
  // Moving _chainSection alone already carries rightPanel along with it,
  // so the separate move is unnecessary as well as unsafe — removed.
  const _chainAnchor = document.getElementById('chain-anchor');
  if(_chainAnchor && _chainSection && !_chainSection.contains(_chainAnchor)){
    _chainAnchor.parentNode.insertBefore(_chainSection, _chainAnchor);
    _chainAnchor.remove();
  } else if(_chainAnchor){
    _chainAnchor.remove();
  }

  // Swap the freshly-created (blank) canvases out for the old ones so
  // there's no visible flash; renderStratPayoff()/simUpdate() redraw onto
  // them normally a moment later. (No-ops when the whole-subtree swap
  // above already restored them.)
  if(_oldPayoffCanvas){
    const freshPayoffCanvas = document.getElementById('strat-payoff-canvas');
    if(freshPayoffCanvas && freshPayoffCanvas.parentNode) freshPayoffCanvas.parentNode.replaceChild(_oldPayoffCanvas, freshPayoffCanvas);
  }
  if(_oldGexCanvas){
    const freshGexCanvas = document.getElementById('sim-gex-canvas');
    if(freshGexCanvas && freshGexCanvas.parentNode) freshGexCanvas.parentNode.replaceChild(_oldGexCanvas, freshGexCanvas);
  }
  
  // ── POST-RENDER ──
  renderVelocity(_velWin);
  if(isModalOpen('greeks-dashboard-modal')) renderGreeksGex(_grkView);
  // BUGFIX: this call was documented (see renderIvSurfaceModal's own
  // comment and openIvSurfaceModal's) as already wired into every
  // render/tick, but it was never actually added anywhere except inside
  // openIvSurfaceModal() itself — so the modal only ever painted once, at
  // the moment it was opened. Left open across a range switch, expiry
  // change, or live tick, it just kept showing whatever chain/ATM was
  // active when you clicked it. Added here (full rebuild) and in
  // _rerenderChainPanels below (incremental refresh, which is what
  // switchChainRange actually calls) so both paths keep it current
  // exactly like Greeks/GEX and OI Velocity already are.
  if(isModalOpen('iv-surface-modal')) this.renderIvSurfaceModal();
  this._bindDecisionDetailGuard();
  // Same click-guard the incremental per-tick refresh binds after each of
  // its own outerHTML swaps (see chain-renderer.js's chainSummaryEl /
  // instActivityEl blocks) — bound here too so the very first tick after
  // this full rebuild is already protected, not just ticks after the
  // first incremental swap.
  bindCardClickGuard(document.getElementById('chain-summary-card'), 'chainSummary');
  bindCardClickGuard(document.getElementById('sec-greeks-moneyness'), 'greeksMoneyness');
  bindCardClickGuard(document.getElementById('fiidii-summary-card'), 'fiiDiiSummary');
  bindCardClickGuard(document.getElementById('inst-activity-summary-card'), 'instActivity');
  setTimeout(function(){
    simInit();
    if(app.strikeDetail) app.strikeDetail.refresh();
  },50);
  _afterRenderStratPayoff();
  
  
  if(_greeksVisible){
    document.querySelectorAll('[id^="grk-row-"]').forEach(el=>{el.style.display='';});
    const icon=$i('grk-toggle-icon');
    const btn=$i('grk-toggle-btn');
    if(icon)icon.textContent='▼';
    if(btn)btn.classList.add('on');
  }
  
  updateStickyNav(d);
  
  // Update range nav expiry info
  const expDisplay = document.getElementById('expiry-display');
  const dteDisplay = document.getElementById('dte-display');
  const timeDisplay = document.getElementById('time-display');
  if(expDisplay) expDisplay.textContent = d.expiry || '--';
  if(dteDisplay) dteDisplay.textContent = '· ' + (d.dte||0) + 'd';
  if(timeDisplay) timeDisplay.textContent = d.refreshTime || '--';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if(window.updateGreeksMoneynessChart) window.updateGreeksMoneynessChart(d, true);
    if(window.resizeGreeksMoneynessChart) window.resizeGreeksMoneynessChart('greeksChart');
  }));
  if(typeof app !== 'undefined' && app.ui && typeof app.ui.restoreAfterInitialRender === 'function'){
    app.ui.restoreAfterInitialRender();
  }
};

ChainView.prototype.sizeAndScrollChain = function(prevScrollTop) {
  const wrap=$i('chain-scroll');
  if(!wrap)return;
  const thead=wrap.querySelector('thead');
  const sampleRow=wrap.querySelector('tbody tr');
  if(sampleRow){
    const rowH=sampleRow.getBoundingClientRect().height||32;
    const theadH=thead?thead.getBoundingClientRect().height:0;
    // Viewport always shows 7 strike-rows regardless of which ATM range
    // (±5/±7/±10/All etc.) is currently selected in the range filter — the
    // range only controls how many total strikes get loaded into the
    // scrollable list; this fixed height is what makes the rest scrollable
    // by sliding up/down within the box instead of growing the page.
    wrap.style.maxHeight=Math.round(theadH+rowH*7)+'px';
  }
  if(_centerChainOnATM){
    const atmRow=$i('chain-row-atm');
    if(atmRow){
      const target=atmRow.offsetTop-(wrap.clientHeight/2)+(atmRow.clientHeight/2);
      wrap.scrollTop=Math.max(target,0);
    }
    _centerChainOnATM=false;
  }else if(prevScrollTop!=null){
    wrap.scrollTop=prevScrollTop;
  }
};
