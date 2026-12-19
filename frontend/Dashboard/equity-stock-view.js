const EQUITY_QUICK_PICKS = [
  'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK',
  'SBIN', 'ITC', 'LT', 'BHARTIARTL', 'SUNPHARMA',
];
const EQUITY_INDEX_FALLBACK = [
  'NIFTY 50', 'NIFTY BANK', 'NIFTY 500', 'NIFTY MIDCAP 100',
  'NIFTY SMALLCAP 100', 'NIFTY IT', 'NIFTY PHARMA', 'NIFTY AUTO',
  'NIFTY FMCG', 'NIFTY METAL',
];
const EQUITY_FNO_INDEX_NAMES = new Set([
  'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50', 'SENSEX', 'BANKEX', 'SENSEX50',
]);
const EQUITY_INDEX_ANALYSIS_ALIAS = {
  'NIFTY 50': 'NIFTY',
  'NIFTY BANK': 'BANKNIFTY',
  'NIFTY FIN SERVICE': 'FINNIFTY',
  'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
  'NIFTY NEXT 50': 'NIFTYNXT50',
};

class EquityStockView {
  constructor() {
    let saved = 'RELIANCE';
    let savedSubFilter = 'all';
    let savedTab = 'overview';
    try {
      const stored = String(localStorage.getItem('dashboard.cashEquitySymbol') || '').trim().toUpperCase();
      if (stored) saved = stored;
      const sf = String(localStorage.getItem('dashboard.equitySubFilter') || '').trim().toLowerCase();
      if (['indices', 'stocks'].includes(sf)) savedSubFilter = sf;
      const tb = String(localStorage.getItem('dashboard.equityTab') || '').trim().toLowerCase();
      if (['overview', 'financials', 'technical'].includes(tb)) savedTab = tb;
    } catch (_) {}
    this.symbol = saved;
    this.subFilter = savedSubFilter;
    this.activeTab = savedTab;
    this.timer = null;
    this.loading = false;
    this.latestQuote = null;
    this.lastError = '';
    this.pollIntervalMs = 15000;
    this._symbolsLoaded = false;
    this._symbols = [...EQUITY_QUICK_PICKS];
  }

  _getIndexEntries() {
    const payload = window.marketBreadth?.latestPayload;
    const rows = [
      ...(Array.isArray(payload?.benchmarks) ? payload.benchmarks : []),
      ...(Array.isArray(payload?.sectors) ? payload.sectors : []),
    ];
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const name = String(row?.indexSymbol || row?.index || '').trim().toUpperCase();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ ...row, name });
    }
    return out;
  }

  _getIndexNames() {
    const entries = this._getIndexEntries();
    if (entries.length) return entries.map((e) => e.name);
    return [...EQUITY_INDEX_FALLBACK];
  }

  _isIndexSymbol(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return false;
    return EQUITY_FNO_INDEX_NAMES.has(sym)
      || sym.startsWith('NIFTY ')
      || sym.startsWith('INDIA ')
      || this._getIndexNames().includes(sym);
  }

  _getIndexSnapshot(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    return this._getIndexEntries().find((e) => e.name === sym || String(e.index || '').trim().toUpperCase() === sym) || null;
  }

  _getDatalistSymbols() {
    const indices = this._getIndexNames();
    const stocks = this._symbols.filter((s) => !EQUITY_FNO_INDEX_NAMES.has(s) && !String(s).startsWith('NIFTY '));
    if (this.subFilter === 'indices') return indices;
    if (this.subFilter === 'stocks') return stocks;
    return Array.from(new Set([...indices, ...stocks]));
  }

  _getQuickPicks() {
    if (this.subFilter === 'indices') return this._getIndexNames().slice(0, 10);
    return EQUITY_QUICK_PICKS;
  }

  setSubFilter(nextFilter) {
    const normalized = String(nextFilter || '').trim().toLowerCase();
    const next = ['indices', 'stocks'].includes(normalized)
      ? (this.subFilter === normalized ? 'all' : normalized)
      : 'all';
    this.subFilter = next;
    try {
      if (next === 'all') localStorage.removeItem('dashboard.equitySubFilter');
      else localStorage.setItem('dashboard.equitySubFilter', next);
    } catch (_) {}
    if (next === 'indices' && window.marketBreadth && !window.marketBreadth.latestPayload) {
      window.marketBreadth.refresh();
    }
    this.render(this.latestQuote && this.latestQuote.symbol === this.symbol ? this.latestQuote : null);
  }

  setTab(tab) {
    const next = ['overview', 'financials', 'technical'].includes(tab) ? tab : 'overview';
    this.activeTab = next;
    try { localStorage.setItem('dashboard.equityTab', next); } catch (_) {}
    const container = document.getElementById('equity-stock-view');
    if (container) {
      container.querySelectorAll('.eqs-tabs button[data-eqs-tab]').forEach((btn) => {
        const active = btn.dataset.eqsTab === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      const newsSlot = container.querySelector('#eqs-news-slot');
      const finSlot = container.querySelector('#eqs-financials-slot');
      const techSlot = container.querySelector('#eqs-tech-slot');
      const breadthSlot = container.querySelector('#eqs-breadth-slot');
      if (newsSlot) newsSlot.hidden = next !== 'overview';
      if (breadthSlot) breadthSlot.hidden = next !== 'overview';
      if (finSlot) finSlot.hidden = next !== 'financials';
      if (techSlot) techSlot.hidden = next !== 'technical';
    }
    if (next === 'financials') {
      if (this._isIndexSymbol(this.symbol)) {
        const finSlot = document.getElementById('eqs-financials-slot');
        if (finSlot) finSlot.innerHTML = '<div class="eqf-empty">Financial statements are available for individual stocks. Select a stock (e.g. RELIANCE, MOTHERSON, TCS).</div>';
      } else {
        window.equityFinancialsView?.load(this.symbol);
      }
    } else if (next === 'technical' && window.syncHomeTechnicalAnalysis) {
      const analysisSym = EQUITY_INDEX_ANALYSIS_ALIAS[this.symbol] || this.symbol;
      window.syncHomeTechnicalAnalysis({ symbol: analysisSym });
    }
  }

  _escape(value) {
    return typeof escapeHtml === 'function' ? escapeHtml(String(value ?? '')) : String(value ?? '');
  }

  _fmtNum(value, decimals = 2) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    return num.toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  _fmtCr(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return '—';
    const crores = num / 1e7;
    if (crores >= 1e5) return `₹${(crores / 1e5).toFixed(2)} L Cr`;
    return `₹${crores.toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr`;
  }

  _fmtVol(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return '—';
    if (num >= 1e7) return `${(num / 1e7).toFixed(2)} Cr`;
    if (num >= 1e5) return `${(num / 1e5).toFixed(2)} L`;
    return Math.round(num).toLocaleString('en-IN');
  }

  _rangePct(low, high, ltp) {
    const lo = Number(low);
    const hi = Number(high);
    const cur = Number(ltp);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(cur) || hi <= lo) return 50;
    return Math.max(0, Math.min(100, ((cur - lo) / (hi - lo)) * 100));
  }

  _ensureContainer() {
    const dashboard = document.getElementById('dashboard');
    if (!dashboard) return null;
    dashboard.style.display = 'block';
    let container = document.getElementById('equity-stock-view');
    if (!container) {
      container = document.createElement('section');
      container.id = 'equity-stock-view';
      container.className = 'equity-stock-view';
      container.setAttribute('aria-label', 'Equity stock analysis view');
      dashboard.appendChild(container);
    }
    return container;
  }

  _modeSwitchHtml() {
    const sf = this.subFilter || 'all';
    return `<div class="instrument-mode-stack">
      <div class="instrument-mode-switch" role="group" aria-label="Instrument category">
        <div class="instrument-mode-option"><button type="button" data-mode="equity" aria-pressed="false" onclick="setDashboardInstrumentMode('equity')">F&amp;O</button></div>
        <div class="instrument-mode-option"><button type="button" data-mode="stock" class="active" aria-pressed="true" onclick="setDashboardInstrumentMode('stock')">Equity</button></div>
        <div class="instrument-mode-option"><button type="button" data-mode="commodity" aria-pressed="false" onclick="setDashboardInstrumentMode('commodity')">Commodities</button></div>
        <div class="instrument-mode-option"><button type="button" data-mode="currency" aria-pressed="false" onclick="setDashboardInstrumentMode('currency')">Currency</button></div>
      </div>
      <div class="instrument-subfilter" role="group" aria-label="Filter Equity symbols by type">
        <button type="button" data-subfilter="indices" class="${sf === 'indices' ? 'active' : ''}" aria-pressed="${sf === 'indices'}" onclick="window.equityStockView?.setSubFilter('indices')">Indices</button>
        <button type="button" data-subfilter="stocks" class="${sf === 'stocks' ? 'active' : ''}" aria-pressed="${sf === 'stocks'}" onclick="window.equityStockView?.setSubFilter('stocks')">Stocks</button>
      </div>
    </div>`;
  }

  _dockSharedPanels(container) {
    if (!container) return;
    const newsCard = document.querySelector('.commodity-news');
    if (newsCard && container.querySelector('#eqs-news-slot')) {
      container.querySelector('#eqs-news-slot').appendChild(newsCard);
    }
    let techHost = document.getElementById('home-technical-analysis') || this._parkedTechHost || null;
    const techSlot = container.querySelector('#eqs-tech-slot');
    if (techSlot) {
      if (!techHost && typeof document.createElement === 'function') {
        techHost = document.createElement('section');
        techHost.id = 'home-technical-analysis';
        techHost.className = 'home-technical-analysis';
        techHost.setAttribute('aria-label', 'Technical Analysis');
      }
      if (techHost && techHost.parentNode !== techSlot) {
        techSlot.appendChild(techHost);
      }
      this._parkedTechHost = null;
    }
    const breadthSlot = container.querySelector('#eqs-breadth-slot');
    const breadthPanel = document.getElementById('market-breadth-panel') || this._parkedBreadthPanel || null;
    if (breadthSlot) {
      if (breadthPanel) {
        breadthPanel.hidden = false;
        if (breadthPanel.parentNode !== breadthSlot) breadthSlot.appendChild(breadthPanel);
      } else if (window.marketBreadth?.placePanel) {
        window.marketBreadth.placePanel();
      }
      this._parkedBreadthPanel = null;
    }
  }

  _returnSharedPanels(clearAnalysisKey = true) {
    const headerGrid = document.querySelector('#dashboard > .market-header-grid');
    const techHost = document.getElementById('home-technical-analysis');
    if (techHost) {
      if (clearAnalysisKey) delete techHost.dataset.analysisKey;
      if (headerGrid && !headerGrid.contains(techHost)) {
        headerGrid.appendChild(techHost);
      } else if (!headerGrid) {
        this._parkedTechHost = techHost;
        techHost.remove();
      }
    }
    const newsCard = document.querySelector('.commodity-news');
    if (newsCard && headerGrid && !headerGrid.contains(newsCard)) {
      if (techHost && headerGrid.contains(techHost)) techHost.before(newsCard);
      else headerGrid.appendChild(newsCard);
    }
    const breadthPanel = document.getElementById('market-breadth-panel');
    if (breadthPanel) {
      breadthPanel.hidden = true;
      this._parkedBreadthPanel = breadthPanel;
      breadthPanel.remove();
    }
  }

  async _loadSymbolList() {
    if (this._symbolsLoaded) return;
    this._symbolsLoaded = true;
    try {
      const response = await fetch('/api/symbols', { cache: 'no-store' });
      if (!response.ok) return;
      const list = await response.json();
      if (Array.isArray(list) && list.length) {
        const merged = Array.from(new Set([...EQUITY_QUICK_PICKS, ...list.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)])).sort();
        this._symbols = merged;
        const datalist = document.getElementById('eqs-symbol-options');
        if (datalist) {
          datalist.innerHTML = this._getDatalistSymbols().map((s) => `<option value="${this._escape(s)}"></option>`).join('');
        }
      }
    } catch (_) {}
  }

  open(symbol) {
    if (symbol) {
      this.symbol = String(symbol).trim().toUpperCase();
    }
    const analysisSym = EQUITY_INDEX_ANALYSIS_ALIAS[this.symbol] || this.symbol;
    window.stockActiveSymbol = analysisSym;
    try { localStorage.setItem('dashboard.cashEquitySymbol', this.symbol); } catch (_) {}
    const loader = document.getElementById('loader');
    if (loader) loader.style.display = 'none';
    const container = this._ensureContainer();
    if (container) container.hidden = false;
    this.render(this.latestQuote && this.latestQuote.symbol === this.symbol ? this.latestQuote : null);
    this._loadSymbolList();
    this.refresh(true);
    if (window.commodityPrices?.refreshNews) {
      window.commodityPrices.refreshNews(this.symbol);
    }
    if (window.syncHomeTechnicalAnalysis) {
      window.syncHomeTechnicalAnalysis({ symbol: analysisSym });
    }
    if (window.marketBreadth && !window.marketBreadth.latestPayload) {
      window.marketBreadth.refresh();
    }
    if (this.timer !== null && typeof window.clearInterval === 'function') {
      window.clearInterval(this.timer);
    }
    if (typeof window.setInterval === 'function') {
      this.timer = window.setInterval(() => {
        if (!document.hidden && window.dashboardInstrumentMode === 'stock') {
          this.refresh();
        }
      }, this.pollIntervalMs);
    }
  }

  close() {
    if (this.timer !== null && typeof window.clearInterval === 'function') {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this._returnSharedPanels();
    const container = document.getElementById('equity-stock-view');
    if (container) container.hidden = true;
  }

  select(symbol) {
    const next = String(symbol || '').trim().toUpperCase();
    if (!next) return;
    this.symbol = next;
    const analysisSym = EQUITY_INDEX_ANALYSIS_ALIAS[next] || next;
    window.stockActiveSymbol = analysisSym;
    try { localStorage.setItem('dashboard.cashEquitySymbol', next); } catch (_) {}
    this.lastError = '';
    this.render(this.latestQuote && this.latestQuote.symbol === next ? this.latestQuote : null);
    this.refresh(true);
    if (window.commodityPrices?.refreshNews) {
      window.commodityPrices.refreshNews(next);
    }
    if (window.syncHomeTechnicalAnalysis) {
      window.syncHomeTechnicalAnalysis({ symbol: analysisSym });
    }
    if (typeof window.scrollTo === 'function') {
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (_) { window.scrollTo(0, 0); }
    }
  }

  submitSearch(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const input = document.getElementById('eqs-symbol-input');
    const sym = String(input?.value || '').trim().toUpperCase();
    if (sym) this.select(sym);
    return false;
  }

  async refresh(force = false) {
    if (window.dashboardInstrumentMode !== 'stock') return;
    if (this.loading && !force) return;
    const target = this.symbol;
    if (this._isIndexSymbol(target)) {
      this.lastError = '';
      if (window.marketBreadth && (force || !window.marketBreadth.latestPayload)) {
        await window.marketBreadth.refresh();
      }
      if (window.dashboardInstrumentMode === 'stock' && target === this.symbol) {
        this.render(null);
      }
      return;
    }
    this.loading = true;
    try {
      const response = await fetch(`/api/equity/quote?symbol=${encodeURIComponent(target)}`, { cache: 'no-store' });
      const payload = await response.json();
      if (window.dashboardInstrumentMode !== 'stock' || target !== this.symbol) return;
      if (!response.ok) {
        throw new Error(payload?.error || `Equity quote failed (${response.status}).`);
      }
      this.latestQuote = payload;
      this.lastError = '';
      this.render(payload);
    } catch (error) {
      if (window.dashboardInstrumentMode !== 'stock' || target !== this.symbol) return;
      this.lastError = error?.message || `Unable to load quote for ${target}.`;
      this.render(this.latestQuote && this.latestQuote.symbol === target ? this.latestQuote : null);
    } finally {
      this.loading = false;
    }
  }

  render(quote) {
    const container = this._ensureContainer();
    if (!container) return;
    const q = quote || {};
    const sym = this.symbol;
    const ltp = Number(q.ltp);
    const hasLtp = Number.isFinite(ltp) && ltp > 0;
    const chg = Number(q.change);
    const pct = Number(q.pctChange);
    const chgCls = Number.isFinite(pct) ? (pct > 0 ? 'eqs-pos' : pct < 0 ? 'eqs-neg' : 'eqs-neu') : 'eqs-neu';
    const dayPos = this._rangePct(q.low, q.high, q.ltp);
    const yearPos = this._rangePct(q.yearLow, q.yearHigh, q.ltp);
    const distFrom52High = (hasLtp && Number(q.yearHigh) > 0)
      ? (((ltp - Number(q.yearHigh)) / Number(q.yearHigh)) * 100).toFixed(1) + '%'
      : '';
    const distFrom52Low = (hasLtp && Number(q.yearLow) > 0)
      ? (((ltp - Number(q.yearLow)) / Number(q.yearLow)) * 100).toFixed(1) + '%'
      : '';

    const isIndex = this._isIndexSymbol(sym);
    const idxSnap = isIndex ? this._getIndexSnapshot(sym) : null;
    const tags = isIndex
      ? ['NSE Index', idxSnap?.label].filter(Boolean)
      : [q.macro, q.sector, q.basicIndustry || q.industry, q.index, q.isin].filter(Boolean);
    const quickPicksHtml = this._getQuickPicks().map((item) => (
      `<button type="button" class="eqs-quick-pick${item === sym ? ' active' : ''}" onclick="window.equityStockView?.select('${this._escape(item)}')">${this._escape(item)}</button>`
    )).join('');
    const datalistOptions = this._getDatalistSymbols().map((s) => `<option value="${this._escape(s)}"></option>`).join('');
    const heroLtp = isIndex ? Number(idxSnap?.last) : ltp;
    const hasHeroLtp = Number.isFinite(heroLtp) && heroLtp > 0;
    const heroPct = isIndex ? Number(idxSnap?.percentChange) : pct;
    const heroChgCls = Number.isFinite(heroPct) ? (heroPct > 0 ? 'eqs-pos' : heroPct < 0 ? 'eqs-neg' : 'eqs-neu') : 'eqs-neu';
    const heroBodyHtml = isIndex
      ? `<div class="eqs-metrics-grid">
          <div class="eqs-metric"><span>Last</span><strong>${hasHeroLtp ? this._escape(this._fmtNum(heroLtp)) : '—'}</strong></div>
          <div class="eqs-metric"><span>Change %</span><strong class="${heroChgCls}">${Number.isFinite(heroPct) ? `${heroPct >= 0 ? '+' : ''}${heroPct.toFixed(2)}%` : '—'}</strong></div>
          <div class="eqs-metric"><span>Advances</span><strong class="eqs-pos">${idxSnap?.advances != null ? Number(idxSnap.advances).toLocaleString('en-IN') : '—'}</strong></div>
          <div class="eqs-metric"><span>Declines</span><strong class="eqs-neg">${idxSnap?.declines != null ? Number(idxSnap.declines).toLocaleString('en-IN') : '—'}</strong></div>
          <div class="eqs-metric"><span>Unchanged</span><strong>${idxSnap?.unchanged != null ? Number(idxSnap.unchanged).toLocaleString('en-IN') : '—'}</strong></div>
          <div class="eqs-metric"><span>Constituents</span><strong>${idxSnap?.total != null ? Number(idxSnap.total).toLocaleString('en-IN') : '—'}</strong></div>
        </div>`
      : `<div class="eqs-ranges-grid">
        <div class="eqs-card">
          <span class="eqs-card-title">Day Range</span>
          <div class="eqs-range-labels">
            <span>Low: ₹${this._escape(this._fmtNum(q.low))}</span>
            <span>Open: ₹${this._escape(this._fmtNum(q.open))}</span>
            <span>High: ₹${this._escape(this._fmtNum(q.high))}</span>
          </div>
          <div class="eqs-range-track"><span class="eqs-range-dot" style="left:${dayPos.toFixed(1)}%"></span></div>
        </div>
        <div class="eqs-card">
          <span class="eqs-card-title">52-Week Range</span>
          <div class="eqs-range-labels">
            <span>Low: ₹${this._escape(this._fmtNum(q.yearLow))}${distFrom52Low ? ` (${distFrom52Low})` : ''}</span>
            <span>High: ₹${this._escape(this._fmtNum(q.yearHigh))}${distFrom52High ? ` (${distFrom52High})` : ''}</span>
          </div>
          <div class="eqs-range-track"><span class="eqs-range-dot" style="left:${yearPos.toFixed(1)}%"></span></div>
        </div>
      </div>
      <div class="eqs-metrics-grid">
        <div class="eqs-metric"><span>Prev Close</span><strong>₹${this._escape(this._fmtNum(q.prevClose))}</strong></div>
        <div class="eqs-metric"><span>VWAP</span><strong>₹${this._escape(this._fmtNum(q.vwap))}</strong></div>
        <div class="eqs-metric"><span>Volume</span><strong>${this._escape(this._fmtVol(q.volume))}</strong><small>${this._escape(this._fmtCr(q.tradedValue))}</small></div>
        <div class="eqs-metric"><span>Delivery %</span><strong>${q.deliveryPct != null ? `${this._fmtNum(q.deliveryPct)}%` : '—'}</strong><small>${this._escape(this._fmtVol(q.deliveryQty))} shares</small></div>
        <div class="eqs-metric"><span>Market Cap</span><strong>${this._escape(this._fmtCr(q.marketCap))}</strong><small>FF: ${this._escape(this._fmtCr(q.freeFloatCap))}</small></div>
        <div class="eqs-metric"><span>P/E Ratio</span><strong>${q.pe != null ? this._fmtNum(q.pe) : '—'}</strong><small>Sector P/E: ${q.sectorPe != null ? this._fmtNum(q.sectorPe) : '—'}</small></div>
        <div class="eqs-metric"><span>Volatility</span><strong>${q.annualVol != null ? `${this._fmtNum(q.annualVol)}% ann.` : '—'}</strong><small>Daily: ${q.dailyVol != null ? `${this._fmtNum(q.dailyVol)}%` : '—'}</small></div>
        <div class="eqs-metric"><span>Price Band</span><strong>${this._escape(q.priceBand || '—')}</strong><small>FV ₹${q.faceValue != null ? this._fmtNum(q.faceValue, 0) : '—'} · Margin ${q.applicableMargin != null ? `${this._fmtNum(q.applicableMargin)}%` : '—'}</small></div>
      </div>`;

    // Preserve live shared nodes before rewriting container HTML.
    this._returnSharedPanels(false);

    container.innerHTML = `<div class="equity-stock-topbar">
        <div class="eqs-topbar-left">
          ${this._modeSwitchHtml()}
          <form class="eqs-search-form" onsubmit="return window.equityStockView?.submitSearch(event)">
            <input id="eqs-symbol-input" class="eqs-symbol-input" list="eqs-symbol-options" value="${this._escape(sym)}" placeholder="${this.subFilter === 'indices' ? 'Index symbol' : 'Stock symbol'}" aria-label="Search NSE ${this.subFilter === 'indices' ? 'index' : 'equity stock'}">
            <datalist id="eqs-symbol-options">${datalistOptions}</datalist>
            <button type="submit" class="eqs-btn">Load</button>
          </form>
        </div>
        <div class="eqs-quick-picks">${quickPicksHtml}</div>
      </div>
      ${this.lastError ? `<div class="eqs-error">${this._escape(this.lastError)}</div>` : ''}
      <div class="eqs-hero">
        <div class="eqs-hero-left">
          <div class="eqs-symbol-row">
            <span class="eqs-symbol">${this._escape(sym)}</span>
            <span class="eqs-company">${this._escape(isIndex ? (idxSnap?.index || sym) : (q.companyName || (hasLtp ? sym : 'Loading stock details…')))}</span>
          </div>
          ${tags.length ? `<div class="eqs-tags">${tags.map((t) => `<span class="eqs-tag">${this._escape(t)}</span>`).join('')}</div>` : ''}
        </div>
        <div class="eqs-hero-right">
          <span class="eqs-ltp">${hasHeroLtp ? `${isIndex ? '' : '₹'}${this._escape(this._fmtNum(heroLtp))}` : '—'}</span>
          <span class="eqs-chg ${heroChgCls}">${isIndex ? (Number.isFinite(heroPct) ? `${heroPct >= 0 ? '+' : ''}${heroPct.toFixed(2)}%` : '—') : (Number.isFinite(chg) && Number.isFinite(pct) ? `${chg >= 0 ? '+' : ''}${this._fmtNum(chg)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)` : '—')}</span>
          <span class="eqs-updated">${isIndex ? 'NSE Index Snapshot' : (q.lastUpdated ? `As of ${this._escape(q.lastUpdated)}${q.stale ? ' · cached' : ''}` : 'NSE Cash Equity')} <button type="button" class="eqs-btn" onclick="window.equityStockView?.refresh(true)">Refresh</button></span>
        </div>
      </div>
      ${heroBodyHtml}
      <div class="eqs-tabs" role="tablist" aria-label="Equity analysis section">
        <button type="button" role="tab" data-eqs-tab="overview" class="${this.activeTab === 'overview' ? 'active' : ''}" aria-selected="${this.activeTab === 'overview'}" onclick="window.equityStockView?.setTab('overview')">Overview</button>
        <button type="button" role="tab" data-eqs-tab="financials" class="${this.activeTab === 'financials' ? 'active' : ''}" aria-selected="${this.activeTab === 'financials'}" onclick="window.equityStockView?.setTab('financials')">Financials</button>
        <button type="button" role="tab" data-eqs-tab="technical" class="${this.activeTab === 'technical' ? 'active' : ''}" aria-selected="${this.activeTab === 'technical'}" onclick="window.equityStockView?.setTab('technical')">Technical</button>
      </div>
      <div id="eqs-news-slot"${this.activeTab !== 'overview' ? ' hidden' : ''}></div>
      <div id="eqs-financials-slot"${this.activeTab !== 'financials' ? ' hidden' : ''}></div>
      <div id="eqs-tech-slot"${this.activeTab !== 'technical' ? ' hidden' : ''}></div>
      <div id="eqs-breadth-slot"${this.activeTab !== 'overview' ? ' hidden' : ''}></div>`;

    this._dockSharedPanels(container);
    if (this.activeTab === 'financials') {
      if (isIndex) {
        const finSlot = container.querySelector('#eqs-financials-slot');
        if (finSlot) finSlot.innerHTML = '<div class="eqf-empty">Financial statements are available for individual stocks. Select a stock (e.g. RELIANCE, MOTHERSON, TCS).</div>';
      } else if (window.equityFinancialsView?.lastSymbol === sym && window.equityFinancialsView?.cache?.has(sym)) {
        const finSlot = container.querySelector('#eqs-financials-slot');
        if (finSlot) window.equityFinancialsView.render(finSlot, window.equityFinancialsView.cache.get(sym));
      } else {
        window.equityFinancialsView?.load(sym);
      }
    }
  }
}

window.equityStockView = new EquityStockView();
