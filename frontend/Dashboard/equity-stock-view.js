const EQUITY_QUICK_PICKS = [
  'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK',
  'SBIN', 'ITC', 'LT', 'BHARTIARTL', 'SUNPHARMA',
];
const EQUITY_INDEX_FALLBACK = [
  'NIFTY 50', 'NIFTY BANK', 'NIFTY FINANCIAL SERVICES', 'NIFTY MIDCAP SELECT',
  'NIFTY NEXT 50', 'NIFTY 500', 'NIFTY MIDCAP 100', 'NIFTY SMALLCAP 100',
  'NIFTY IT', 'NIFTY PHARMA', 'NIFTY AUTO', 'NIFTY FMCG', 'NIFTY METAL',
];
const EQUITY_FNO_INDEX_NAMES = new Set([
  'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50', 'SENSEX', 'BANKEX', 'SENSEX50',
]);
const EQUITY_INDEX_ANALYSIS_ALIAS = {
  'NIFTY 50': 'NIFTY',
  'NIFTY BANK': 'BANKNIFTY',
  'NIFTY FINANCIAL SERVICES': 'FINNIFTY',
  'NIFTY FIN SERVICE': 'FINNIFTY',
  'NIFTY MIDCAP SELECT': 'MIDCPNIFTY',
  'NIFTY MID SELECT': 'MIDCPNIFTY',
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
      else if (typeof window !== 'undefined' && ['indices', 'stocks'].includes(String(window.fnoSubFilter || '').toLowerCase())) {
        savedSubFilter = String(window.fnoSubFilter).toLowerCase();
      }
      const tb = String(localStorage.getItem('dashboard.equityTab') || '').trim().toLowerCase();
      if (['overview', 'financials', 'technical'].includes(tb)) savedTab = tb;
    } catch (_) {}
    this.symbol = saved;
    this.subFilter = savedSubFilter;
    this.activeTab = savedTab;
    this.subContextByTab = { overview: '', financials: '', technical: '' };
    this.timer = null;
    this.loading = false;
    this.latestQuote = null;
    this.lastError = '';
    this.pollIntervalMs = 15000;
    this._symbolsLoaded = false;
    this._symbols = [...EQUITY_QUICK_PICKS];
    this._searchSymbols = [...EQUITY_QUICK_PICKS];
    this.chartRange = '5m';
    this.chartTwoCol = false;
    this.chartSecondaryRange = '1d';
    try {
      const cr = String(localStorage.getItem('dashboard.equityChartRange') || '').trim().toLowerCase();
      if (['5m', '15m', '1h', '1d'].includes(cr)) this.chartRange = cr;
      this.chartTwoCol = localStorage.getItem('dashboard.equityChartGrid') === '2col';
      const sr = String(localStorage.getItem('dashboard.equityChartSecondaryRange') || '').trim().toLowerCase();
      if (['5m', '15m', '1h', '1d'].includes(sr)) this.chartSecondaryRange = sr;
    } catch (_) {}
    this._chartCache = new Map();
    this._chartLoadingKey = '';
    this._chartSecondaryLoadingKey = '';
    this._chartRenderer = null;
    this._chartSecondaryRenderer = null;
    this._chartObservedStage = null;
    this._chartResizeObserver = null;
    this._chartObservedSecondaryStage = null;
    this._chartSecondaryResizeObserver = null;
    this._chartLastRenderArgs = null;
    this._chartSecondaryLastRenderArgs = null;
    this._lastLtpBySymbol = new Map();
  }

  _getIndexEntries() {
    const payload = window.marketBreadth?.latestPayload;
    const rows = [
      ...(Array.isArray(payload?.benchmarks) ? payload.benchmarks : []),
      ...(Array.isArray(payload?.derivativeIndices) ? payload.derivativeIndices : []),
      ...(Array.isArray(payload?.sectors) ? payload.sectors : []),
      ...(Array.isArray(payload?.allIndices) ? payload.allIndices : []),
    ];
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const name = String(row?.index || row?.indexSymbol || '').trim().toUpperCase();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ ...row, name });
    }
    return out;
  }

  _getIndexNames() {
    const entries = this._getIndexEntries();
    if (entries.length) {
      const seen = new Set();
      return [...entries.map((e) => e.name), ...EQUITY_INDEX_FALLBACK].filter((name) => {
        if (!name || seen.has(name)) return false;
        seen.add(name);
        return true;
      });
    }
    return [...EQUITY_INDEX_FALLBACK];
  }

  _isIndexSymbol(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return false;
    return EQUITY_FNO_INDEX_NAMES.has(sym)
      || sym.startsWith('NIFTY ')
      || sym.startsWith('NIFTY50')
      || sym.startsWith('NIFTY100')
      || sym.startsWith('NIFTY200')
      || sym.startsWith('NIFTY500')
      || sym.startsWith('INDIA ')
      || sym.startsWith('S&P BSE ')
      || sym.startsWith('BSE ')
      || this._getIndexNames().includes(sym);
  }

  _getIndexSnapshot(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    return this._getIndexEntries().find((e) => (
      e.name === sym
      || String(e.index || '').trim().toUpperCase() === sym
      || String(e.indexSymbol || '').trim().toUpperCase() === sym
    )) || null;
  }

  _getSymbolGroups() {
    const indices = this._getIndexNames();
    const indexSet = new Set(indices);
    const fnoStocks = Array.isArray(window.AppState?.wsState?.fnoSymbols?.stocks)
      ? window.AppState.wsState.fnoSymbols.stocks
      : [];
    const stocks = Array.from(new Set([
      ...EQUITY_QUICK_PICKS,
      ...this._symbols,
      ...fnoStocks.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean),
    ]))
      .filter((s) => !EQUITY_FNO_INDEX_NAMES.has(s) && !String(s).startsWith('NIFTY ') && !String(s).startsWith('INDIA ') && !indexSet.has(s))
      .sort();
    return { indices, stocks };
  }

  _getDatalistSymbols() {
    const { indices, stocks } = this._getSymbolGroups();
    const allStocks = Array.from(new Set([...(this._searchSymbols || []), ...stocks])).sort();
    return Array.from(new Set([...indices, ...allStocks]));
  }

  _renderSymbolSelectOptions(active) {
    const sym = String(active || '').trim().toUpperCase();
    const { indices, stocks } = this._getSymbolGroups();
    const opt = (s) => `<option value="${this._escape(s)}"${s === sym ? ' selected' : ''}>${this._escape(s)}</option>`;
    if (this.subFilter === 'indices') {
      const inList = indices.includes(sym);
      return `${!inList && sym ? `<option value="${this._escape(sym)}" selected hidden>${this._escape(sym)}</option>` : ''}`
        + `<optgroup label="Indices">${indices.map(opt).join('')}</optgroup>`;
    }
    if (this.subFilter === 'stocks') {
      const inList = stocks.includes(sym);
      return `${!inList && sym ? `<option value="${this._escape(sym)}" selected hidden>${this._escape(sym)}</option>` : ''}`
        + `<optgroup label="Stocks">${stocks.map(opt).join('')}</optgroup>`;
    }
    const inAny = indices.includes(sym) || stocks.includes(sym);
    return `${!inAny && sym ? `<option value="${this._escape(sym)}" selected hidden>${this._escape(sym)}</option>` : ''}`
      + `<optgroup label="Indices">${indices.map(opt).join('')}</optgroup>`
      + `<optgroup label="Stocks">${stocks.map(opt).join('')}</optgroup>`;
  }

  setSubFilter(nextFilter) {
    const normalized = String(nextFilter || '').trim().toLowerCase();
    if (normalized === 'others') {
      if (typeof window.setFnoSubFilter === 'function') {
        window.setFnoSubFilter('others');
      } else {
        this.subFilter = 'all';
        window.fnoSubFilter = 'all';
        this.render(this.latestQuote && this.latestQuote.symbol === this.symbol ? this.latestQuote : null);
      }
      return;
    }
    const next = ['indices', 'stocks'].includes(normalized)
      ? (this.subFilter === normalized ? 'all' : normalized)
      : 'all';
    if (typeof window.setFnoSubFilter === 'function' && window.dashboardInstrumentMode === 'stock') {
      window.setFnoSubFilter(next);
      return;
    }
    if (typeof window.syncInstrumentSubFilter === 'function') {
      window.syncInstrumentSubFilter(next);
    } else {
      this.subFilter = next;
      window.fnoSubFilter = next;
      try {
        if (next === 'all') {
          localStorage.removeItem('dashboard.equitySubFilter');
          localStorage.removeItem('dashboard.fnoSubFilter');
        } else {
          localStorage.setItem('dashboard.equitySubFilter', next);
          localStorage.setItem('dashboard.fnoSubFilter', next);
        }
      } catch (_) {}
    }
    if (next === 'indices' && window.marketBreadth && !window.marketBreadth.latestPayload) {
      window.marketBreadth.refresh();
    }
    this.render(this.latestQuote && this.latestQuote.symbol === this.symbol ? this.latestQuote : null);
  }

  _getSubContextItems(tab = this.activeTab) {
    if (tab === 'financials') {
      if (this._isIndexSymbol(this.symbol)) {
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
        { key: 'matrix', label: 'All Timeframes', openSelector: '#eqs-tech-slot .ta-matrix-details' },
      ];
    }
    return [
      { key: 'chart', label: 'Chart' },
      { key: 'news', label: 'Latest News' },
    ];
  }

  _getActiveSubContext(tab = this.activeTab) {
    const current = this.subContextByTab?.[tab] || '';
    if (!current) return '';
    return this._getSubContextItems(tab).some((item) => !item.disabled && item.key === current)
      ? current
      : '';
  }

  _usesUnifiedCashHost() {
    return Boolean(
      typeof window !== 'undefined'
      && window.fnoHomeView
      && typeof window.fnoHomeView.renderUnifiedCashDashboard === 'function'
      && typeof document !== 'undefined'
      && document.getElementById('dashboard')
    );
  }

  _activeHost() {
    if (this._usesUnifiedCashHost()) {
      return document.querySelector?.('#dashboard > .market-header-grid[data-fno-cash-only="true"]') || null;
    }
    return document.getElementById('equity-stock-view');
  }

  // Child panels can finish rendering after a tab or sub-context switch.
  // Reapply the current selection from this view's state instead of trusting
  // duplicated data attributes that may have been left by an older render.
  _syncRenderedSubContext(container = this._activeHost()) {
    if (!container) return;
    this._applySubContext(container, this.activeTab);
  }

  _applySubContext(container = this._activeHost(), tab = this.activeTab) {
    if (!container) return;
    const active = this._getActiveSubContext(tab);
    if (container.dataset) {
      container.dataset.fnoTab = tab;
      container.dataset.eqsSubctx = active;
      container.dataset.fnoSubctx = active;
      container.dataset.eqsChartLayout = this.chartTwoCol ? '2col' : '1col';
    }
    if (active === 'heatmap') {
      const el = container.querySelector?.('#fno-breadth-slot .mb-heatmap-details, #eqs-breadth-slot .mb-heatmap-details');
      if (el && el.tagName === 'DETAILS') el.open = true;
    } else if (active === 'matrix') {
      const el = container.querySelector?.('#home-technical-analysis .ta-matrix-details, #eqs-tech-slot .ta-matrix-details');
      if (el && el.tagName === 'DETAILS') el.open = true;
    }
    if (tab === 'technical') this._applyTechnicalSubContext(container, active);
    if (tab === 'financials') this._applyFinancialsSubContext(container, active);
    if (tab === 'overview' && active !== 'news' && active !== 'breadth' && active !== 'heatmap') {
      const redraw = () => {
        this._renderEquityChartCanvas();
        if (active === 'chart' && this.chartTwoCol) this._loadEquitySecondaryChart(this.symbol);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(redraw);
      else redraw();
    }
  }

  _applyTechnicalSubContext(container, active = '') {
    const host = container?.querySelector?.('#home-technical-analysis');
    if (!host) return;
    const shell = host.querySelector('.ta-shell');
    if (shell) {
      if (active) shell.dataset.taSubctx = active;
      else delete shell.dataset.taSubctx;
    }
    // CSS filters cover the initial layout; this explicit pass also handles
    // the technical panel when its content is re-mounted asynchronously.
    host.querySelectorAll('[data-eqs-ta-subctx-hidden="true"]').forEach((el) => {
      el.style.removeProperty('display');
      el.hidden = false;
      delete el.dataset.eqsTaSubctxHidden;
    });
    const hide = (selector) => host.querySelectorAll(selector).forEach((el) => {
      el.hidden = true;
      el.style.setProperty('display', 'none', 'important');
      el.dataset.eqsTaSubctxHidden = 'true';
    });
    if (active === 'summary') {
      hide('.ta-detail-grid, .ta-card--full');
    } else if (active === 'indicators') {
      hide('.ta-gauges-grid, .ta-summary-strip, .ta-detail-grid > :last-child, .ta-card--full');
    } else if (active === 'ma') {
      hide('.ta-gauges-grid, .ta-summary-strip, .ta-detail-grid > :first-child, .ta-card--full');
    } else if (active === 'pivots') {
      hide('.ta-gauges-grid, .ta-summary-strip, .ta-detail-grid, .ta-matrix-details');
    } else if (active === 'matrix') {
      hide('.ta-gauges-grid, .ta-summary-strip, .ta-detail-grid, .ta-card--full:not(.ta-matrix-details)');
    }
  }

  _applyFinancialsSubContext(container, active = '') {
    const slot = container?.querySelector?.('#fno-financials-slot, #eqs-financials-slot') || container;
    if (!slot) return;
    slot.querySelectorAll('[data-eqs-fin-subctx-hidden="true"]').forEach((el) => {
      el.style.removeProperty('display');
      el.hidden = false;
      delete el.dataset.eqsFinSubctxHidden;
    });
    const hide = (selector) => slot.querySelectorAll(selector).forEach((el) => {
      el.hidden = true;
      el.style.setProperty('display', 'none', 'important');
      el.dataset.eqsFinSubctxHidden = 'true';
    });
    if (active === 'ratios') {
      hide('.eqf-shell > section.eqf-card:nth-of-type(2), .eqf-bottom-grid');
    } else if (active === 'statements') {
      hide('.eqf-shell > section.eqf-card:nth-of-type(1), .eqf-bottom-grid');
    } else if (active === 'dividends') {
      hide('.eqf-shell > section.eqf-card, .eqf-bottom-grid > section.eqf-card:last-child');
    } else if (active === 'earnings') {
      hide('.eqf-shell > section.eqf-card, .eqf-bottom-grid > section.eqf-card:first-child');
    }
  }

  _renderSubContextHtml(tab = this.activeTab) {
    const items = this._getSubContextItems(tab);
    const active = this._getActiveSubContext(tab);
    const pills = items.map((item) => {
      if (item.disabled) {
        return `<span class="eqs-subctx-note">${this._escape(item.label)}</span>`;
      }
      const isActive = item.key === active;
      return `<button type="button" class="eqs-subctx-pill${isActive ? ' active' : ''}" data-eqs-subctx-key="${this._escape(item.key)}" aria-pressed="${isActive}" onclick="window.equityStockView?.toggleSubContext(this.dataset.eqsSubctxKey)">${this._escape(item.label)}</button>`;
    }).join('');
    if (tab === 'overview' && active === 'chart') {
      const twoColActive = Boolean(this.chartTwoCol);
      return `${pills}<span class="eqs-subctx-sep" aria-hidden="true"></span><button type="button" class="eqs-subctx-pill eqs-subctx-pill--nested${twoColActive ? ' active' : ''}" data-eqs-chart-layout-btn="2col" aria-pressed="${twoColActive}" onclick="window.equityStockView?.toggleChartTwoCol()" title="Toggle 2-column Chart grid">2-Col Grid</button>`;
    }
    return pills;
  }

  toggleChartTwoCol() {
    this.chartTwoCol = !this.chartTwoCol;
    try { localStorage.setItem('dashboard.equityChartGrid', this.chartTwoCol ? '2col' : '1col'); } catch (_) {}
    const container = this._activeHost();
    if (container) {
      const subctx = container.querySelector('#fno-tab-subcontext, #eqs-tab-subcontext');
      if (subctx) subctx.innerHTML = this._renderSubContextHtml(this.activeTab);
      this._applySubContext(container, this.activeTab);
    }
    if (document.body?.dataset?.dashboardDestination === 'home') {
      if (typeof app !== 'undefined') app.ui?._syncRailContext?.('home');
    }
  }

  setSecondaryChartRange(range) {
    const next = ['5m', '15m', '1h', '1d'].includes(range) ? range : '1d';
    if (this.chartSecondaryRange === next) return;
    this.chartSecondaryRange = next;
    try { localStorage.setItem('dashboard.equityChartSecondaryRange', next); } catch (_) {}
    const container = document.getElementById('equity-stock-view');
    if (container) {
      container.querySelectorAll?.('.eqs-chart-tf-btn[data-eqs-sec-range]').forEach((btn) => {
        const active = btn.dataset.eqsSecRange === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    this._loadEquitySecondaryChart(this.symbol, true);
  }

  toggleSubContext(key) {
    const normalized = String(key || '').trim().toLowerCase();
    const valid = this._getSubContextItems(this.activeTab).some((item) => !item.disabled && item.key === normalized);
    if (!valid) return;
    const current = this._getActiveSubContext(this.activeTab);
    this.subContextByTab[this.activeTab] = current === normalized ? '' : normalized;
    const container = this._activeHost();
    if (container) {
      const subctx = container.querySelector('#fno-tab-subcontext, #eqs-tab-subcontext');
      if (subctx) subctx.innerHTML = this._renderSubContextHtml(this.activeTab);
      this._applySubContext(container, this.activeTab);
    }
    if (document.body?.dataset?.dashboardDestination === 'home') {
      if (typeof app !== 'undefined') app.ui?._syncRailContext?.('home');
    }
  }

  openDestination(dest) {
    const target = dest === 'market' ? 'market' : 'analytics';
    if (typeof window.setDashboardInstrumentMode === 'function') {
      window.setDashboardInstrumentMode('equity');
    }
    if (typeof window.desktopPrimaryNav === 'function') {
      window.desktopPrimaryNav(target);
    } else if (typeof window.switchDashboardDestination === 'function') {
      window.switchDashboardDestination(target);
    }
  }

  setTab(tab) {
    const next = ['overview', 'financials', 'technical'].includes(tab) ? tab : 'overview';
    this.activeTab = next;
    // Entering a context always shows its full subcontext until a pill is clicked.
    this.subContextByTab[next] = '';
    try { localStorage.setItem('dashboard.equityTab', next); } catch (_) {}
    const container = this._activeHost();
    if (container) {
      if (container.dataset) container.dataset.fnoTab = next;
      container.querySelectorAll('.eqs-tabs button[data-eqs-tab], .eqs-tabs button[data-fno-tab]').forEach((btn) => {
        const key = btn.dataset.eqsTab || btn.dataset.fnoTab;
        const active = key === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      const subctx = container.querySelector('#fno-tab-subcontext, #eqs-tab-subcontext');
      if (subctx) subctx.innerHTML = this._renderSubContextHtml(next);
      this._applySubContext(container, next);
      const overviewHeroSlot = container.querySelector('#eqs-overview-hero-slot');
      const metricsSlot = container.querySelector('#fno-equity-metrics-slot');
      const newsSlot = container.querySelector('#eqs-news-slot');
      const finSlot = container.querySelector('#fno-financials-slot, #eqs-financials-slot');
      // In the standalone cash-stock layout the technical host is nested
      // inside a slot whose [hidden] state controls the section. Toggling
      // only the inner host lets stock-mode CSS display it over Financials.
      const techSlot = container.querySelector('#eqs-tech-slot');
      const techHost = container.querySelector('#home-technical-analysis');
      const breadthSlot = container.querySelector('#fno-breadth-slot, #eqs-breadth-slot');
      if (overviewHeroSlot) overviewHeroSlot.hidden = next !== 'overview';
      if (metricsSlot) metricsSlot.hidden = next !== 'overview' || !metricsSlot.innerHTML.trim();
      if (newsSlot) newsSlot.hidden = next !== 'overview';
      if (breadthSlot) breadthSlot.hidden = next !== 'overview';
      if (finSlot) finSlot.hidden = next !== 'financials';
      if (techSlot) techSlot.hidden = next !== 'technical';
      if (techHost) techHost.hidden = next !== 'technical';
    }
    if (next === 'financials') {
      const finSlot = document.getElementById('fno-financials-slot') || document.getElementById('eqs-financials-slot');
      if (this._isIndexSymbol(this.symbol)) {
        if (finSlot) finSlot.innerHTML = '<div class="eqf-empty">Financial statements are available for individual stocks. Select a stock (e.g. RELIANCE, MOTHERSON, TCS).</div>';
      } else {
        window.equityFinancialsView?.load(this.symbol, false, finSlot);
      }
    } else if (next === 'technical' && window.syncHomeTechnicalAnalysis) {
      const analysisSym = EQUITY_INDEX_ANALYSIS_ALIAS[this.symbol] || this.symbol;
      window.syncHomeTechnicalAnalysis({ symbol: analysisSym });
    } else if (next === 'overview') {
      this._loadEquityChart(this.symbol);
    }
    if (document.body?.dataset?.dashboardDestination === 'home') {
      if (typeof app !== 'undefined') app.ui?._syncRailContext?.('home');
    }
  }

  _getChartSymbol(symbol = this.symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (EQUITY_INDEX_ANALYSIS_ALIAS[sym]) return EQUITY_INDEX_ANALYSIS_ALIAS[sym];
    if (sym === this.symbol && this.latestQuote && this.latestQuote.symbol && this._lastRequestedSymbol === sym) {
      return String(this.latestQuote.symbol).trim().toUpperCase();
    }
    return sym;
  }

  setChartRange(range) {
    const next = ['5m', '15m', '1h', '1d'].includes(range) ? range : '5m';
    if (this.chartRange === next) return;
    this.chartRange = next;
    try { localStorage.setItem('dashboard.equityChartRange', next); } catch (_) {}
    const container = document.getElementById('equity-stock-view');
    if (container) {
      container.querySelectorAll?.('.eqs-chart-tf-btn[data-eqs-range]').forEach((btn) => {
        const active = btn.dataset.eqsRange === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    this._loadEquityChart(this.symbol, true);
  }

  openChartModal() {
    if (typeof window.openPriceChartModal === 'function') {
      window.openPriceChartModal();
    }
  }

  _renderChartRangesHtml(isIndex, open, low, high, yearHigh, yearLow) {
    const hasAny = [open, low, high, yearHigh, yearLow].some((v) => v != null && Number.isFinite(Number(v)) && Number(v) > 0);
    if (!hasAny) return '';
    const prefix = isIndex ? '' : '₹';
    const fmt = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? `${prefix}${this._fmtNum(n)}` : '—';
    };
    return `<div class="mc-range-line mc-range-52w"><span class="mc-range-tag">52W</span> H <span class="ohlc-h">${this._escape(fmt(yearHigh))}</span> · L <span class="ohlc-l">${this._escape(fmt(yearLow))}</span></div>
      <div class="mc-range-line mc-range-day">O <span class="ohlc-o">${this._escape(fmt(open))}</span> · L <span class="ohlc-l">${this._escape(fmt(low))}</span> · H <span class="ohlc-h">${this._escape(fmt(high))}</span></div>`;
  }

  _renderChartCardHtml(sym, isIndex, rangeData) {
    const rangesHtml = this._renderChartRangesHtml(
      isIndex,
      rangeData.open,
      rangeData.low,
      rangeData.high,
      rangeData.yearHigh,
      rangeData.yearLow,
    );
    const tfButtons = ['5m', '15m', '1h', '1d'].map((tf) => {
      const label = tf === '1d' ? '1D' : tf.toUpperCase();
      const active = this.chartRange === tf;
      return `<button type="button" class="eqs-chart-tf-btn${active ? ' active' : ''}" data-eqs-range="${tf}" aria-pressed="${active}" onclick="event.stopPropagation();window.equityStockView?.setChartRange('${tf}')">${label}</button>`;
    }).join('');
    const secTfButtons = ['5m', '15m', '1h', '1d'].map((tf) => {
      const label = tf === '1d' ? '1D' : tf.toUpperCase();
      const active = this.chartSecondaryRange === tf;
      return `<button type="button" class="eqs-chart-tf-btn${active ? ' active' : ''}" data-eqs-sec-range="${tf}" aria-pressed="${active}" onclick="event.stopPropagation();window.equityStockView?.setSecondaryChartRange('${tf}')">${label}</button>`;
    }).join('');
    return `<div class="eqs-chart-grid">
      <div id="eqs-chart-card" class="eqs-chart-card verdict-mini-chart" role="button" tabindex="0" aria-label="Open Price Chart for ${this._escape(sym)}" title="Click to open full Price Chart" onclick="if(event.target.closest('.eqs-chart-tf-group'))return;window.equityStockView?.openChartModal()" onkeydown="if(event.target.closest('.eqs-chart-tf-group'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();window.equityStockView?.openChartModal();}">
        <div class="verdict-mini-chart-meta eqs-chart-meta">
          <div class="verdict-mini-chart-meta-left eqs-chart-meta-left">
            <span class="eqs-card-title">Price Chart</span>
            <div class="eqs-chart-tf-group" role="group" aria-label="Chart interval">${tfButtons}</div>
          </div>
          <div class="verdict-mini-chart-ranges"${rangesHtml ? '' : ' data-empty="true"'}>${rangesHtml}</div>
        </div>
        <div class="eqs-chart-stage" data-eqs-chart-stage>
          <canvas id="eqs-price-chart-canvas" class="verdict-mini-chart-canvas" aria-label="${this._escape(sym)} price chart"></canvas>
          <span id="eqs-chart-status" class="eqs-chart-status" hidden></span>
        </div>
      </div>
      <div id="eqs-chart-card-secondary" class="eqs-chart-card eqs-chart-card--secondary verdict-mini-chart" role="button" tabindex="0" aria-label="Open Price Chart for ${this._escape(sym)} (${this._escape(this.chartSecondaryRange.toUpperCase())})" title="Click to open full Price Chart" onclick="if(event.target.closest('.eqs-chart-tf-group'))return;window.equityStockView?.openChartModal()" onkeydown="if(event.target.closest('.eqs-chart-tf-group'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();window.equityStockView?.openChartModal();}">
        <div class="verdict-mini-chart-meta eqs-chart-meta">
          <div class="verdict-mini-chart-meta-left eqs-chart-meta-left">
            <span class="eqs-card-title">Compare</span>
            <div class="eqs-chart-tf-group" role="group" aria-label="Secondary chart interval">${secTfButtons}</div>
          </div>
        </div>
        <div class="eqs-chart-stage" data-eqs-chart-secondary-stage>
          <canvas id="eqs-price-chart-secondary-canvas" class="verdict-mini-chart-canvas" aria-label="${this._escape(sym)} comparison price chart"></canvas>
          <span id="eqs-chart-secondary-status" class="eqs-chart-status" hidden></span>
        </div>
      </div>
    </div>`;
  }

  _renderEquityChartCanvas(seriesOverride = null, livePriceOverride = null) {
    if (typeof document === 'undefined') return;
    const canvas = document.getElementById('eqs-price-chart-canvas');
    if (!canvas) return;
    const stage = canvas.parentElement;
    if (stage && typeof ResizeObserver === 'function' && this._chartObservedStage !== stage) {
      if (this._chartResizeObserver) this._chartResizeObserver.disconnect();
      this._chartObservedStage = stage;
      let rafId = 0;
      this._chartResizeObserver = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => this._renderEquityChartCanvas());
      });
      this._chartResizeObserver.observe(stage);
    }
    const statusEl = document.getElementById('eqs-chart-status');
    const chartSym = this._getChartSymbol(this.symbol);
    const cacheKey = `${chartSym}|${this.chartRange}`;
    const series = Array.isArray(seriesOverride)
      ? seriesOverride
      : (this._chartCache.get(cacheKey) || this._chartLastRenderArgs?.series || []);
    const livePrice = livePriceOverride != null
      ? Number(livePriceOverride)
      : Number(this._chartLastRenderArgs?.livePrice);
    this._chartLastRenderArgs = { series, livePrice };
    if (!series.length) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = this._chartLoadingKey === cacheKey
          ? `Loading ${chartSym} ${this.chartRange.toUpperCase()} chart…`
          : `Chart history unavailable for ${chartSym}.`;
      }
      return;
    }
    if (statusEl) statusEl.hidden = true;
    if (typeof ChartRenderer !== 'function') return;
    if (!this._chartRenderer) this._chartRenderer = new ChartRenderer();
    const container = document.getElementById('equity-stock-view');
    const isExpanded = container?.dataset?.eqsSubctx === 'chart';
    const bucketMap = { '5m': 300000, '15m': 900000, '1h': 3600000, '1d': 86400000 };
    const bucketMs = bucketMap[this.chartRange] || 300000;
    const windowStart = series[0].t;
    const windowEnd = Math.max(windowStart + bucketMs, series[series.length - 1].t);
    const values = series.map((p) => p.p);
    const renderResult = this._chartRenderer.render(
      canvas,
      series,
      values,
      { type: 'area' },
      { bucketMs, candles: series.length },
      { windowStart, windowEnd, yZoomFactor: 1 },
      {
        minT: windowStart,
        maxT: windowEnd,
        livePrice: Number.isFinite(livePrice) && livePrice > 0 ? livePrice : values[values.length - 1],
      },
      {
        compact: true,
        horizontalPadding: 0,
        minHeight: isExpanded ? 316 : 256,
        maxHeight: isExpanded ? 436 : 256,
        fallbackWidth: isExpanded ? 720 : 600,
        fallbackHeight: isExpanded ? 356 : 256,
        pad: { l: 8, r: 54, t: 8, b: 20 },
        showTimeLabels: true,
        gridCount: isExpanded ? 4 : 3,
      },
    );
    if (renderResult && typeof this._chartRenderer.drawLastPriceMarker === 'function') {
      const markerPrice = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : values[values.length - 1];
      const up = series[series.length - 1].c >= series[0].o;
      this._chartRenderer.drawLastPriceMarker(renderResult, markerPrice, '', up ? '#26A69A' : '#EF5350');
    }
  }

  async _loadEquityChart(symbol = this.symbol, force = false) {
    if (this.activeTab !== 'overview') return;
    if (typeof fetch !== 'function' && typeof window.fetchMarketHistory !== 'function') return;
    const chartSym = this._getChartSymbol(symbol);
    if (!chartSym) return;
    const range = this.chartRange;
    const cacheKey = `${chartSym}|${range}`;
    const isIndex = this._isIndexSymbol(symbol);
    const idxSnap = isIndex ? this._getIndexSnapshot(symbol) : null;
    const livePrice = isIndex
      ? Number(idxSnap?.last)
      : Number(this.latestQuote && this.latestQuote.symbol === symbol ? this.latestQuote.ltp : NaN);
    if (!force && this._chartCache.has(cacheKey)) {
      this._renderEquityChartCanvas(this._chartCache.get(cacheKey), livePrice);
      return;
    }
    this._chartLoadingKey = cacheKey;
    const statusEl = typeof document !== 'undefined' ? document.getElementById('eqs-chart-status') : null;
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = `Loading ${chartSym} ${range.toUpperCase()} chart…`;
    }
    try {
      const rows = typeof window.fetchMarketHistory === 'function'
        ? await window.fetchMarketHistory(chartSym, range, force, 'EQ')
        : await fetch(`/api/history?${new URLSearchParams({ symbol: chartSym, range, instrument: 'EQ' })}`)
            .then((r) => (r.ok ? r.json() : []))
            .catch(() => []);
      if (this._chartLoadingKey !== cacheKey || this._getChartSymbol(this.symbol) !== chartSym || this.chartRange !== range) {
        return;
      }
      const bars = (Array.isArray(rows) ? rows : [])
        .map((r) => {
          const t = Number(r.t);
          const o = Number(r.o);
          const h = Number(r.h);
          const l = Number(r.l);
          const c = Number(r.c);
          return {
            t, o, h, l, c, p: c,
            v: r.v != null && Number.isFinite(Number(r.v)) ? Number(r.v) : null,
          };
        })
        .filter((b) => Number.isFinite(b.t) && Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c))
        .sort((a, b) => a.t - b.t);
      const maxPts = range === '1d' ? 120 : 90;
      const trimmed = bars.slice(-maxPts);
      this._chartCache.set(cacheKey, trimmed);
      this._chartLoadingKey = '';
      this._renderEquityChartCanvas(trimmed, livePrice);
    } catch (_) {
      if (this._chartLoadingKey === cacheKey) this._chartLoadingKey = '';
      this._renderEquityChartCanvas([], livePrice);
    }
  }

  _renderEquitySecondaryChartCanvas(seriesOverride = null, livePriceOverride = null) {
    if (typeof document === 'undefined') return;
    const canvas = document.getElementById('eqs-price-chart-secondary-canvas');
    if (!canvas) return;
    const stage = canvas.parentElement;
    if (stage && typeof ResizeObserver === 'function' && this._chartObservedSecondaryStage !== stage) {
      if (this._chartSecondaryResizeObserver) this._chartSecondaryResizeObserver.disconnect();
      this._chartObservedSecondaryStage = stage;
      let rafId = 0;
      this._chartSecondaryResizeObserver = new ResizeObserver(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => this._renderEquitySecondaryChartCanvas());
      });
      this._chartSecondaryResizeObserver.observe(stage);
    }
    const statusEl = document.getElementById('eqs-chart-secondary-status');
    const chartSym = this._getChartSymbol(this.symbol);
    const range = this.chartSecondaryRange;
    const cacheKey = `${chartSym}|${range}`;
    const series = Array.isArray(seriesOverride)
      ? seriesOverride
      : (this._chartCache.get(cacheKey) || this._chartSecondaryLastRenderArgs?.series || []);
    const livePrice = livePriceOverride != null
      ? Number(livePriceOverride)
      : Number(this._chartSecondaryLastRenderArgs?.livePrice);
    this._chartSecondaryLastRenderArgs = { series, livePrice };
    if (!series.length) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = this._chartSecondaryLoadingKey === cacheKey
          ? `Loading ${chartSym} ${range.toUpperCase()} chart…`
          : `Chart history unavailable for ${chartSym}.`;
      }
      return;
    }
    if (statusEl) statusEl.hidden = true;
    if (typeof ChartRenderer !== 'function') return;
    if (!this._chartSecondaryRenderer) this._chartSecondaryRenderer = new ChartRenderer();
    const bucketMap = { '5m': 300000, '15m': 900000, '1h': 3600000, '1d': 86400000 };
    const bucketMs = bucketMap[range] || 86400000;
    const windowStart = series[0].t;
    const windowEnd = Math.max(windowStart + bucketMs, series[series.length - 1].t);
    const values = series.map((p) => p.p);
    const renderResult = this._chartSecondaryRenderer.render(
      canvas,
      series,
      values,
      { type: 'area' },
      { bucketMs, candles: series.length },
      { windowStart, windowEnd, yZoomFactor: 1 },
      {
        minT: windowStart,
        maxT: windowEnd,
        livePrice: Number.isFinite(livePrice) && livePrice > 0 ? livePrice : values[values.length - 1],
      },
      {
        compact: true,
        horizontalPadding: 0,
        minHeight: 316,
        maxHeight: 436,
        fallbackWidth: 520,
        fallbackHeight: 356,
        pad: { l: 8, r: 54, t: 8, b: 20 },
        showTimeLabels: true,
        gridCount: 4,
      },
    );
    if (renderResult && typeof this._chartSecondaryRenderer.drawLastPriceMarker === 'function') {
      const markerPrice = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : values[values.length - 1];
      const up = series[series.length - 1].c >= series[0].o;
      this._chartSecondaryRenderer.drawLastPriceMarker(renderResult, markerPrice, '', up ? '#26A69A' : '#EF5350');
    }
  }

  async _loadEquitySecondaryChart(symbol = this.symbol, force = false) {
    if (this.activeTab !== 'overview' || !this.chartTwoCol) return;
    if (typeof fetch !== 'function' && typeof window.fetchMarketHistory !== 'function') return;
    const chartSym = this._getChartSymbol(symbol);
    if (!chartSym) return;
    const range = this.chartSecondaryRange;
    const cacheKey = `${chartSym}|${range}`;
    const isIndex = this._isIndexSymbol(symbol);
    const idxSnap = isIndex ? this._getIndexSnapshot(symbol) : null;
    const livePrice = isIndex
      ? Number(idxSnap?.last)
      : Number(this.latestQuote && this.latestQuote.symbol === symbol ? this.latestQuote.ltp : NaN);
    if (!force && this._chartCache.has(cacheKey)) {
      this._renderEquitySecondaryChartCanvas(this._chartCache.get(cacheKey), livePrice);
      return;
    }
    this._chartSecondaryLoadingKey = cacheKey;
    const statusEl = typeof document !== 'undefined' ? document.getElementById('eqs-chart-secondary-status') : null;
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = `Loading ${chartSym} ${range.toUpperCase()} chart…`;
    }
    try {
      const rows = typeof window.fetchMarketHistory === 'function'
        ? await window.fetchMarketHistory(chartSym, range, force, 'EQ')
        : await fetch(`/api/history?${new URLSearchParams({ symbol: chartSym, range, instrument: 'EQ' })}`)
            .then((r) => (r.ok ? r.json() : []))
            .catch(() => []);
      if (this._chartSecondaryLoadingKey !== cacheKey || this._getChartSymbol(this.symbol) !== chartSym || this.chartSecondaryRange !== range) {
        return;
      }
      const bars = (Array.isArray(rows) ? rows : [])
        .map((r) => {
          const t = Number(r.t);
          const o = Number(r.o);
          const h = Number(r.h);
          const l = Number(r.l);
          const c = Number(r.c);
          return {
            t, o, h, l, c, p: c,
            v: r.v != null && Number.isFinite(Number(r.v)) ? Number(r.v) : null,
          };
        })
        .filter((b) => Number.isFinite(b.t) && Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c))
        .sort((a, b) => a.t - b.t);
      const maxPts = range === '1d' ? 120 : 90;
      const trimmed = bars.slice(-maxPts);
      this._chartCache.set(cacheKey, trimmed);
      this._chartSecondaryLoadingKey = '';
      this._renderEquitySecondaryChartCanvas(trimmed, livePrice);
    } catch (_) {
      if (this._chartSecondaryLoadingKey === cacheKey) this._chartSecondaryLoadingKey = '';
      this._renderEquitySecondaryChartCanvas([], livePrice);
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

  _getDatalistHtml() {
    const list = this._getDatalistSymbols();
    const sig = `${list.length}:${list[0] || ''}:${list[list.length - 1] || ''}`;
    if (this._datalistHtml && this._datalistSig === sig) return this._datalistHtml;
    this._datalistSig = sig;
    this._datalistHtml = list.map((s) => `<option value="${this._escape(s)}"></option>`).join('');
    return this._datalistHtml;
  }

  _modeSwitchHtml() {
    const activeFilter = String(window.fnoSubFilter || 'all').toLowerCase();
    const dlHtml = this._getDatalistHtml();
    return `<div class="instrument-mode-stack">
      <div class="instrument-mode-switch" role="group" aria-label="Instrument category">
        <div class="instrument-mode-option"><button type="button" data-mode="equity" class="active" aria-pressed="true" onclick="setDashboardInstrumentMode('equity')">Equity</button></div>
        <div class="instrument-mode-option"><button type="button" data-mode="commodity" aria-pressed="false" onclick="setDashboardInstrumentMode('commodity')">Commodities</button></div>
        <div class="instrument-mode-option"><button type="button" data-mode="currency" aria-pressed="false" onclick="setDashboardInstrumentMode('currency')">Currency</button></div>
      </div>
      <div class="instrument-subfilter" role="group" aria-label="Filter Equity symbols by type">
        <button type="button" data-subfilter="indices" class="${activeFilter === 'indices' ? 'active' : ''}" aria-pressed="${activeFilter === 'indices'}" onclick="window.equityStockView?.setSubFilter('indices')">F&amp;O Index</button>
        <button type="button" data-subfilter="stocks" class="${activeFilter === 'stocks' ? 'active' : ''}" aria-pressed="${activeFilter === 'stocks'}" onclick="window.equityStockView?.setSubFilter('stocks')">F&amp;O Stocks</button>
        <form class="eqs-search-form eqs-header-search" onsubmit="return window.submitEquityScripSearch ? window.submitEquityScripSearch(event) : window.equityStockView?.submitSearch(event)">
          <input id="eqs-symbol-input" class="eqs-symbol-input eqs-header-search-input" list="eqs-symbol-options" value="" placeholder="Search any scrip…" aria-label="Search any NSE/BSE scrip" onfocus="window.equityStockView?._loadSymbolList?.()" onchange="window.onEquityScripInputChange?.(this)">
          <datalist id="eqs-symbol-options">${dlHtml}</datalist>
        </form>
      </div>
    </div>`;
  }

  _dockSharedPanels(container) {
    if (!container) return;
    const newsCard = document.querySelector('.commodity-news') || this._parkedNewsCard || null;
    const newsSlot = container.querySelector('#eqs-news-slot');
    if (newsCard && newsSlot) {
      newsCard.hidden = false;
      if (newsCard.parentNode !== newsSlot) newsSlot.appendChild(newsCard);
      this._parkedNewsCard = null;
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
      if (techHost) {
        const taShell = techHost.querySelector?.('.ta-shell');
        if (taShell?.dataset) delete taShell.dataset.taSubctx;
        if (techHost.parentNode !== techSlot) {
          techSlot.appendChild(techHost);
        }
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
    const newsCard = document.querySelector('.commodity-news') || this._parkedNewsCard || null;
    if (newsCard) {
      if (headerGrid && !headerGrid.contains(newsCard)) {
        if (techHost && headerGrid.contains(techHost)) techHost.before(newsCard);
        else headerGrid.appendChild(newsCard);
        this._parkedNewsCard = null;
      } else if (!headerGrid) {
        const fallbackSlot = clearAnalysisKey ? document.getElementById('commodity-dashboard-slot') : null;
        if (fallbackSlot && !fallbackSlot.contains(newsCard)) {
          fallbackSlot.appendChild(newsCard);
          this._parkedNewsCard = null;
        } else {
          this._parkedNewsCard = newsCard;
          newsCard.remove();
        }
      }
    }
    const breadthPanel = document.getElementById('market-breadth-panel');
    if (breadthPanel) {
      breadthPanel.hidden = true;
      this._parkedBreadthPanel = breadthPanel;
      breadthPanel.remove();
    }
  }

  async _loadSymbolList() {
    if (this._symbolsLoaded || this._symbolsLoading) return;
    this._symbolsLoading = true;
    try {
      const [fnoResp, eqResp] = await Promise.all([
        fetch('/api/symbols', { cache: 'no-store' }).catch(() => null),
        fetch('/api/symbols?scope=equity', { cache: 'no-store' }).catch(() => null),
      ]);
      let gotAny = false;
      if (fnoResp && fnoResp.ok) {
        const list = await fnoResp.json();
        if (Array.isArray(list) && list.length) {
          gotAny = true;
          this._symbols = Array.from(new Set([...EQUITY_QUICK_PICKS, ...list.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)])).sort();
        }
      }
      if (eqResp && eqResp.ok) {
        const eqList = await eqResp.json();
        if (Array.isArray(eqList) && eqList.length) {
          gotAny = true;
          this._searchSymbols = Array.from(new Set([...this._symbols, ...eqList.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)])).sort();
        }
      }
      if (gotAny) {
        this._symbolsLoaded = Boolean(eqResp && eqResp.ok);
        this._datalistHtml = '';
        this._datalistSig = '';
      }
      const datalist = document.getElementById('eqs-symbol-options');
      if (datalist) {
        datalist.innerHTML = this._getDatalistHtml();
      }
      const select = document.getElementById('eqs-symbol-select');
      if (select) {
        select.innerHTML = this._renderSymbolSelectOptions(this.symbol);
      }
    } catch (_) {
      this._symbolsLoaded = false;
    } finally {
      this._symbolsLoading = false;
    }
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
    const container = this._usesUnifiedCashHost() ? null : this._ensureContainer();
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
    if (typeof window.submitEquityScripSearch === 'function') {
      return window.submitEquityScripSearch(event);
    }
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
      this._lastRequestedSymbol = target;
      if (payload && payload.symbol && String(payload.symbol).trim().toUpperCase() !== target) {
        const canonical = String(payload.symbol).trim().toUpperCase();
        this.symbol = canonical;
        this._lastRequestedSymbol = canonical;
        window.stockActiveSymbol = EQUITY_INDEX_ANALYSIS_ALIAS[canonical] || canonical;
        try { localStorage.setItem('dashboard.cashEquitySymbol', canonical); } catch (_) {}
      }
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
    if (this._usesUnifiedCashHost()) {
      window.fnoHomeView.renderUnifiedCashDashboard(this, quote);
      return;
    }
    const container = this._ensureContainer();
    if (!container) return;
    const q = quote || {};
    const sym = this.symbol;
    const ltp = Number(q.ltp);
    const hasLtp = Number.isFinite(ltp) && ltp > 0;
    const chg = Number(q.change);
    const pct = Number(q.pctChange);
    const chgCls = Number.isFinite(pct) ? (pct > 0 ? 'eqs-pos' : pct < 0 ? 'eqs-neg' : 'eqs-neu') : 'eqs-neu';
    const isIndex = this._isIndexSymbol(sym);
    const idxSnap = isIndex ? this._getIndexSnapshot(sym) : null;
    const rawTags = isIndex
      ? ['NSE Index', idxSnap?.label]
      : [q.macro, q.sector, q.basicIndustry || q.industry, q.index];
    const isinText = isIndex ? '' : String(q.isin || '').trim().toUpperCase();
    const seenTags = new Set();
    const tags = rawTags.filter((t) => {
      const clean = String(t || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seenTags.has(key)) return false;
      seenTags.add(key);
      return true;
    });
    const datalistOptions = this._getDatalistSymbols().map((s) => `<option value="${this._escape(s)}"></option>`).join('');
    const symbolSelectOptions = this._renderSymbolSelectOptions(sym);
    const heroLtp = isIndex ? Number(idxSnap?.last) : ltp;
    const hasHeroLtp = Number.isFinite(heroLtp) && heroLtp > 0;
    let ltpFlashCls = '';
    if (hasHeroLtp) {
      const prevLtp = this._lastLtpBySymbol?.get(sym);
      if (Number.isFinite(prevLtp) && prevLtp > 0 && heroLtp !== prevLtp) {
        ltpFlashCls = heroLtp > prevLtp ? ' tick-flash-up' : ' tick-flash-down';
      }
      this._lastLtpBySymbol?.set(sym, heroLtp);
    }
    const heroPct = isIndex ? Number(idxSnap?.percentChange) : pct;
    const heroChgCls = Number.isFinite(heroPct) ? (heroPct > 0 ? 'eqs-pos' : heroPct < 0 ? 'eqs-neg' : 'eqs-neu') : 'eqs-neu';
    const chartCardHtml = this._renderChartCardHtml(sym, isIndex, isIndex
      ? {
          open: idxSnap?.open,
          low: idxSnap?.low,
          high: idxSnap?.high,
          yearHigh: idxSnap?.yearHigh,
          yearLow: idxSnap?.yearLow,
        }
      : {
          open: q.open,
          low: q.low,
          high: q.high,
          yearHigh: q.yearHigh,
          yearLow: q.yearLow,
        });
    const heroBodyHtml = isIndex
      ? chartCardHtml
      : `${chartCardHtml}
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
          <select id="eqs-symbol-select" class="eqs-symbol-select" aria-label="Select NSE ${this.subFilter === 'indices' ? 'index' : this.subFilter === 'stocks' ? 'equity stock' : 'index or stock'}" onchange="window.equityStockView?.select(this.value)">${symbolSelectOptions}</select>
          <form class="eqs-search-form" onsubmit="return window.equityStockView?.submitSearch(event)">
            <input id="eqs-symbol-input" class="eqs-symbol-input" list="eqs-symbol-options" value="" placeholder="${this.subFilter === 'indices' ? 'Search index…' : 'Search stock…'}" aria-label="Search NSE ${this.subFilter === 'indices' ? 'index' : 'equity stock'}">
            <datalist id="eqs-symbol-options">${datalistOptions}</datalist>
            <button type="submit" class="eqs-btn">Load</button>
          </form>
        </div>
      </div>
      ${this.lastError ? `<div class="eqs-error">${this._escape(this.lastError)}</div>` : ''}
      <div class="eqs-hero">
        <div class="eqs-hero-left">
          <div class="eqs-symbol-row">
            <span class="eqs-symbol">${this._escape(sym)}</span>
            <span class="eqs-company">${this._escape(isIndex ? (idxSnap?.index || sym) : (q.companyName || (hasLtp ? sym : 'Loading stock details…')))}</span>
            ${tags.length ? `<span class="eqs-tags-hover" tabindex="0" aria-label="Sector and industry details"><span class="eqs-tags-trigger" aria-hidden="true">i</span><span class="eqs-tags eqs-tags-popover" role="tooltip">${tags.map((t) => `<span class="eqs-tag">${this._escape(t)}</span>`).join('')}</span></span>` : ''}
          </div>
          ${isinText ? `<div class="symbol-isin">${this._escape(isinText)}</div>` : ''}
          ${(() => {
            const introHtml = window.fnoHomeView?.renderSymbolIntroHtml
              ? window.fnoHomeView.renderSymbolIntroHtml(sym, 'stock', q)
              : '';
            return `<div id="fno-symbol-intro" class="fno-symbol-intro"${introHtml ? '' : ' hidden'}>${introHtml}</div>`;
          })()}
        </div>
        <div class="eqs-hero-right">
          ${!isIndex
            ? `<span class="eqs-ltp${ltpFlashCls}" role="button" tabindex="0" aria-label="Open ${this._escape(sym)} spot investigation" title="Click to open ${this._escape(sym)} spot investigation" onclick="window.openMarketInvestigation?.('spot')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.openMarketInvestigation?.('spot');}">${hasHeroLtp ? `₹${this._escape(this._fmtNum(heroLtp))}` : '—'}</span>`
            : `<span class="eqs-ltp${ltpFlashCls}">${hasHeroLtp ? this._escape(this._fmtNum(heroLtp)) : '—'}</span>`}
          <span class="eqs-chg ${heroChgCls}">${isIndex ? (Number.isFinite(heroPct) ? `${heroPct >= 0 ? '+' : ''}${heroPct.toFixed(2)}%` : '—') : (Number.isFinite(chg) && Number.isFinite(pct) ? `${chg >= 0 ? '+' : ''}${this._fmtNum(chg)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)` : '—')}</span>
          <span class="eqs-updated">${isIndex ? 'NSE Index Snapshot' : (q.lastUpdated ? `As of ${this._escape(q.lastUpdated)}${q.source === 'BSE' ? ' · BSE' : ''}${q.stale ? ' · cached' : ''}` : (q.source === 'BSE' ? 'BSE Cash Equity' : 'NSE Cash Equity'))} <button type="button" class="eqs-btn" onclick="window.equityStockView?.refresh(true)">Refresh</button></span>
        </div>
      </div>
      <div class="eqs-tabs-row">
        <div class="eqs-tabs" role="tablist" aria-label="Equity analysis section">
          <button type="button" role="tab" data-eqs-tab="overview" class="${this.activeTab === 'overview' ? 'active' : ''}" aria-selected="${this.activeTab === 'overview'}" onclick="window.equityStockView?.setTab('overview')">Overview</button>
          <button type="button" role="tab" data-eqs-tab="market" class="" aria-selected="false" onclick="window.equityStockView?.openDestination('market')">Market</button>
          <button type="button" role="tab" data-eqs-tab="technical" class="${this.activeTab === 'technical' ? 'active' : ''}" aria-selected="${this.activeTab === 'technical'}" onclick="window.equityStockView?.setTab('technical')">Technical</button>
          <button type="button" role="tab" data-eqs-tab="analytics" class="" aria-selected="false" onclick="window.equityStockView?.openDestination('analytics')">Analytics</button>
          <button type="button" role="tab" data-eqs-tab="financials" class="${this.activeTab === 'financials' ? 'active' : ''}" aria-selected="${this.activeTab === 'financials'}" onclick="window.equityStockView?.setTab('financials')">Financials</button>
        </div>
        <div id="eqs-tab-subcontext" class="eqs-tab-subcontext" role="navigation" aria-label="Section sub-context">${this._renderSubContextHtml(this.activeTab)}</div>
      </div>
      <div id="eqs-overview-hero-slot" class="eqs-overview-hero-slot"${this.activeTab !== 'overview' ? ' hidden' : ''}>${heroBodyHtml}</div>
      <div id="eqs-news-slot"${this.activeTab !== 'overview' ? ' hidden' : ''}></div>
      <div id="eqs-financials-slot"${this.activeTab !== 'financials' ? ' hidden' : ''}></div>
      <div id="eqs-tech-slot"${this.activeTab !== 'technical' ? ' hidden' : ''}></div>
      <div id="eqs-breadth-slot"${this.activeTab !== 'overview' ? ' hidden' : ''}></div>`;

    this._dockSharedPanels(container);
    this._applySubContext(container, this.activeTab);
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
    } else if (this.activeTab === 'technical' && window.syncHomeTechnicalAnalysis) {
      const analysisSym = EQUITY_INDEX_ANALYSIS_ALIAS[sym] || sym;
      window.syncHomeTechnicalAnalysis({ symbol: analysisSym });
    } else if (this.activeTab === 'overview') {
      this._loadEquityChart(sym);
      if (this._getActiveSubContext('overview') === 'chart' && this.chartTwoCol) {
        this._loadEquitySecondaryChart(sym);
      }
    }
  }
}

window.equityStockView = new EquityStockView();
