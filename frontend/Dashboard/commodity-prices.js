class CommodityPricesView {
  constructor() {
    this.symbol = 'CRUDEOIL';
    this.expiry = '';
    this.futureExpiry = '';
    this.futureExpiries = [];
    this.futureExpiryCache = new Map();
    this.futureExpiryLoads = new Map();
    this.futureExpiryRetryAfter = new Map();
    this.futureExpiryPartialSymbols = new Set();
    this.timer = null;
    this.chainTimer = null;
    this.chainRetryTimer = null;
    this.newsTimer = null;
    this.inventoryTimer = null;
    this.benchmarkTimer = null;
    this.benchmarksLoading = false;
    this.inventoryLoading = false;
    this.inventoryCache = new Map();
    this.inventoryRenderSignature = '';
    this.quoteLoadingSymbols = new Set();
    this.quoteRefreshPendingSymbols = new Set();
    this.chainLoading = false;
    this.chainRefreshPendingSymbol = '';
    this.chainLoads = new Map();
    this.newsLoading = false;
    this.newsRefreshPending = false;
    this._activeNewsSymbol = '';
    this._renderedNewsSymbol = '';
    this._newsPendingSymbol = '';
    this.latestQuote = null;
    this.lastLiveQuoteAt = 0;
    this.lastRestQuoteAt = 0;
    this.wsStaleThresholdMs = 6000;
    this.fallbackPollIntervalMs = 2000;
    this.restContextIntervalMs = 30000;
    this.benchmarkPollIntervalMs = 5000;
    this.latestQuoteError = '';
    this.latestProvider = '';
    this.latestBenchmarks = {};
    this.latestChainPayload = null;
    this.latestAnalysis = {};
    this.quoteCache = new Map();
    this.quoteByExpiryCache = new Map();
    this.chainCache = new Map();
    this.optionsUnavailableUntil = new Map();
    this.marketSession = 'UNKNOWN';
    this._marketSessionAt = 0;
    this.sessionHours = null;
  }

  open(symbol) {
    if (symbol) {
      const nextSymbol = String(symbol).toUpperCase();
      if (nextSymbol !== this.symbol) this._resetForSymbol(nextSymbol);
      this.symbol = nextSymbol;
    }
    if (typeof readPersistedMapEntry === 'function') {
      this.expiry = readPersistedMapEntry('dashboard.commodityExpiries', this.symbol, '');
      const savedFut = readPersistedMapEntry('dashboard.commodityFutureExpiries', this.symbol, '');
      if (savedFut) this.futureExpiry = savedFut;
    } else {
      this.expiry = '';
    }
    window.commodityActiveSymbol = this.symbol;
    this._restoreCachedSymbolView(this.symbol);
    this._bindInventoryToggle();
    this.renderDashboard();
    this._loadCommoditySymbols();
    if (this.timer !== null) window.clearInterval(this.timer);
    if (this.chainTimer !== null) window.clearInterval(this.chainTimer);
    if (this.chainRetryTimer !== null) window.clearTimeout(this.chainRetryTimer);
    this.chainRetryTimer = null;
    if (this.newsTimer !== null) window.clearInterval(this.newsTimer);
    if (this.inventoryTimer !== null) window.clearInterval(this.inventoryTimer);
    if (this.benchmarkTimer !== null) window.clearInterval(this.benchmarkTimer);
    this.refresh();
    this.timer = window.setInterval(
      () => this._pollQuoteIfNeeded(this.symbol),
      this.fallbackPollIntervalMs,
    );
    this.chainTimer = window.setInterval(() => {
      if (document.hidden) return;
      if (this._isMarketClosed() && this.latestChainPayload) return;
      this._refreshOptionChain(this.symbol);
    }, 10000);
    this.refreshNews(this.symbol);
    this.startNewsPolling();
    this.refreshInventory();
    this.inventoryTimer = window.setInterval(() => {
      if (!document.hidden) this.refreshInventory(true);
    }, 1800000);
    this.startBenchmarkPolling(this.benchmarkPollIntervalMs);
  }

  startBenchmarkPolling(intervalMs = 5000) {
    if (window.dashboardInstrumentMode === 'currency') return;
    if (this.benchmarkTimer !== null) window.clearInterval(this.benchmarkTimer);
    this.refreshBenchmarks();
    this.benchmarkTimer = window.setInterval(() => {
      if (!document.hidden) this.refreshBenchmarks();
    }, intervalMs);
  }

  stopBenchmarkPolling() {
    if (this.benchmarkTimer !== null) {
      window.clearInterval(this.benchmarkTimer);
      this.benchmarkTimer = null;
    }
  }

  async _loadCommoditySymbols() {
    try {
      const response = await fetch('/api/commodities/symbols', { cache: 'no-store' });
      if (!response.ok) return;
      const payload = await response.json();
      const symbols = Array.isArray(payload.symbols)
        ? payload.symbols.map(value => String(value || '').trim().toUpperCase()).filter(Boolean)
        : [];
      if (!symbols.length) return;
      COMMODITY_SYMBOLS.splice(0, COMMODITY_SYMBOLS.length, ...Array.from(new Set(symbols)).sort());
      if (window.dashboardInstrumentMode === 'commodity') {
        const picker = document.getElementById('symbolSelect');
        if (picker) {
          const selected = this.symbol;
          const group = document.createElement('optgroup');
          group.label = 'Commodities';
          COMMODITY_SYMBOLS.forEach(value => {
            const option = new Option(value, value);
            option.selected = value === selected;
            group.appendChild(option);
          });
          picker.replaceChildren(group);
          if (Array.from(picker.options).some(option => option.value === selected)) picker.value = selected;
        }
      }
    } catch (_) {}
  }

  _bindInventoryToggle() {
    const card = document.getElementById('commodity-inventory-outlook');
    const toggle = document.getElementById('commodity-inventory-toggle');
    const detail = document.getElementById('commodity-inventory-detail');
    if (!card || !toggle || !detail || toggle.dataset.inventoryToggleBound === 'true') return;
    toggle.dataset.inventoryToggleBound = 'true';
    const close = () => {
      toggle.setAttribute('aria-expanded', 'false');
      detail.hidden = true;
    };
    toggle.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!expanded));
      detail.hidden = expanded;
    });
    document.addEventListener('pointerdown', (event) => {
      if (!card.contains(event.target)) close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
    });
  }

  close() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.chainTimer !== null) {
      window.clearInterval(this.chainTimer);
      this.chainTimer = null;
    }
    if (this.chainRetryTimer !== null) {
      window.clearTimeout(this.chainRetryTimer);
      this.chainRetryTimer = null;
    }
    if (this.inventoryTimer !== null) {
      window.clearInterval(this.inventoryTimer);
      this.inventoryTimer = null;
    }
    if (window.dashboardInstrumentMode === 'currency') {
      this.stopBenchmarkPolling();
    } else {
      this.startBenchmarkPolling(3000);
    }
    // Rescue the persistent expiry pickers before the equity top-bar
    // rebuild. They only exist as single DOM nodes (created once in
    // DashboardPro.html inside the hidden holders); while in commodity mode
    // they live inside #sec-topbar, and the equity render path replaces that
    // element via outerHTML — destroying the <select> nodes outright. Once
    // destroyed they can never be re-inserted until a full page reload.
    const expiryPicker = document.getElementById('commodity-expiry');
    const expiryHolder = document.getElementById('commodity-expiry-holder');
    if (expiryPicker && expiryHolder) expiryHolder.appendChild(expiryPicker);
    const futurePicker = document.getElementById('commodity-futures-expiry');
    const futureHolder = document.getElementById('commodity-futures-expiry-holder');
    if (futurePicker && futureHolder) futureHolder.appendChild(futurePicker);
    this._placeInventoryOutlook();
    // Return the quote card to its home inside the dashboard slot; it is
    // retained as a hidden mode-specific source element, not shown above the
    // shared top bar/decision stack.
    const priceCard = document.querySelector('.commodity-price-card:not(#equity-momentum-stats)');
    const pricesContent = document.querySelector('.commodity-prices-content');
    if (priceCard && pricesContent && !pricesContent.contains(priceCard)) {
      pricesContent.prepend(priceCard);
    }
    const invCard = document.getElementById('commodity-inventory-outlook');
    if (invCard) invCard.hidden = true;
    this.placeNewsCard();
    const detailModal = document.getElementById('single-strike-detail-modal');
    if (detailModal?.classList.contains('open') && typeof app !== 'undefined' && app.strikeDetail) {
      app.strikeDetail.refresh();
    }
    const pulseSection = document.querySelector('#commodity-dashboard-slot [data-market-segment="pulse"]');
    if (pulseSection) pulseSection.id = 'commodity-market-pulse-section';
    const pulseHost = document.getElementById('commodity-market-pulse-shared');
    if (pulseHost) pulseHost.replaceChildren();
    const chainHost = document.getElementById('commodity-chain-shared');
    if (chainHost) chainHost.replaceChildren();
  }

  select(symbol) {
    const nextSymbol = String(symbol || '').toUpperCase();
    if (nextSymbol !== this.symbol) this._resetForSymbol(nextSymbol);
    this.symbol = nextSymbol;
    window.commodityActiveSymbol = nextSymbol;
    this._restoreCachedSymbolView(nextSymbol);
    this.renderDashboard();
    this.refresh();
    this.refreshNews(nextSymbol);
    this.refreshInventory();
  }

  selectExpiry(expiry) {
    this.expiry = String(expiry || '').toUpperCase();
    if (typeof savePersistedMapEntry === 'function') {
      savePersistedMapEntry('dashboard.commodityExpiries', this.symbol, this.expiry);
    }
    this._refreshOptionChain(this.symbol);
  }

  selectFutureExpiry(expiry) {
    const selected = String(expiry || '');
    if (!selected || selected === this.futureExpiry) return;
    this.futureExpiry = selected;
    if (typeof savePersistedMapEntry === 'function') {
      savePersistedMapEntry('dashboard.commodityFutureExpiries', this.symbol, selected);
    }
    const cached = this._getCachedQuote(this.symbol, selected);
    if (cached && Date.now() - cached.receivedAt < 30000 && cached.quote) {
      this.latestQuote = { ...cached.quote };
      this.latestProvider = cached.provider || this.latestProvider || '';
      if (String(cached.quote.FutSource || '').endsWith('_WS')) {
        this.lastLiveQuoteAt = cached.receivedAt;
      }
      this._renderQuoteFields(cached.quote, { live: true, provider: this.latestProvider });
    }
    this._refreshQuote(this.symbol);
  }

  _setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  _applyMarketSessionMetadata(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.sessionHours && typeof payload.sessionHours === 'object') {
      this.sessionHours = payload.sessionHours;
    }
    const nextSession = String(payload.marketSession || '').trim().toUpperCase();
    if (['OPEN', 'MARKET_CLOSED', 'HOLIDAY'].includes(nextSession)) {
      this.marketSession = nextSession;
      this._marketSessionAt = Date.now();
    }
  }

  getEffectiveMarketSession() {
    const now = Date.now();
    if (this.marketSession && this.marketSession !== 'UNKNOWN'
        && (now - (this._marketSessionAt || 0)) < 60000) {
      return this.marketSession;
    }
    if (typeof getCommodityMarketSession === 'function') {
      return getCommodityMarketSession();
    }
    return this.marketSession || 'UNKNOWN';
  }

  _isMarketClosed() {
    const session = this.getEffectiveMarketSession();
    return session === 'MARKET_CLOSED' || session === 'HOLIDAY';
  }

  _syncPriceStatusPill({ live = false, stale = false, error = '', provider = '', staleMsg = '' } = {}) {
    const status = document.getElementById('commodity-price-status');
    const session = this.getEffectiveMarketSession();
    if (session === 'HOLIDAY') {
      if (status) {
        status.dataset.tone = 'closed';
        status.dataset.status = 'holiday';
        status.textContent = 'HOLIDAY';
        status.title = 'MCX market holiday — showing last session quote';
      }
      return session;
    }
    if (session === 'MARKET_CLOSED') {
      const openLabel = this.sessionHours?.open || '09:00';
      const closeLabel = this.sessionHours?.close
        || (typeof getCommodityMarketCloseLabel === 'function' ? getCommodityMarketCloseLabel() : '23:55');
      if (status) {
        status.dataset.tone = 'closed';
        status.dataset.status = 'market-closed';
        status.textContent = 'MARKET CLOSED';
        status.title = `MCX market closed (opens ${openLabel} IST · closes ${closeLabel} IST)`;
      }
      return session;
    }
    if (status) {
      if (live) {
        status.dataset.tone = 'live';
        status.dataset.status = 'live';
        status.textContent = 'LIVE';
        status.title = `Live MCX quote via ${provider || this.latestProvider || 'active provider'}`;
      } else if (stale) {
        status.dataset.tone = 'stale';
        status.dataset.status = 'stale';
        status.textContent = 'STALE';
        status.title = staleMsg || 'Commodity feed stale — recovering via REST.';
      } else if (error) {
        const hasLastGoodQuote = !!this.latestQuote;
        status.dataset.tone = hasLastGoodQuote ? 'stale' : 'error';
        status.dataset.status = hasLastGoodQuote ? 'stale' : 'unavailable';
        status.textContent = hasLastGoodQuote ? 'STALE' : 'UNAVAILABLE';
        status.title = error;
      }
    }
    return session;
  }

  _markSelectedCommodityFeedFresh(symbol) {
    if (typeof app !== 'undefined' && app.data
        && typeof app.data.markExternalCommodityQuote === 'function') {
      app.data.markExternalCommodityQuote(symbol, this.getEffectiveMarketSession());
    }
  }

  _reportQuoteStale(symbol, ageMs) {
    if (typeof window !== 'undefined' && window.dashboardInstrumentMode !== 'commodity') return;
    if (symbol && symbol !== this.symbol) return;
    if (this._isMarketClosed()) {
      this._syncPriceStatusPill();
      return;
    }
    const staleSec = Number.isFinite(ageMs) ? Math.max(1, Math.round(ageMs / 1000)) : null;
    const msg = staleSec !== null
      ? `Commodity feed stale (${staleSec}s without live tick) — recovering via REST.`
      : 'Commodity feed stale — recovering via REST.';
    this._syncPriceStatusPill({ stale: true, staleMsg: msg });
    const sourceStatus = document.querySelector('.data-source-status-pill');
    if (sourceStatus) {
      sourceStatus.textContent = 'STALE';
      sourceStatus.dataset.status = 'stale';
      sourceStatus.title = msg;
    }
  }

  _pollQuoteIfNeeded(symbol = this.symbol) {
    if (typeof document !== 'undefined' && document.hidden) return Promise.resolve(false);
    const targetSymbol = String(symbol || this.symbol || '').toUpperCase();
    if (!targetSymbol || targetSymbol !== this.symbol) return Promise.resolve(false);
    const now = Date.now();
    const liveAgeMs = this.lastLiveQuoteAt ? Math.max(0, now - this.lastLiveQuoteAt) : Infinity;
    const restAgeMs = this.lastRestQuoteAt ? Math.max(0, now - this.lastRestQuoteAt) : Infinity;
    if (this._isMarketClosed()) {
      this._syncPriceStatusPill();
      if (this.latestQuote && restAgeMs < 60000) return Promise.resolve(false);
      return this._refreshQuote(targetSymbol);
    }
    const wsFresh = liveAgeMs < this.wsStaleThresholdMs;
    const depthModalOpen = Boolean(
      typeof document !== 'undefined'
      && document.querySelector('#price-chart-modal.open, #single-strike-detail-modal.open')
    );
    const hasFreshWsDepth = wsFresh
      && String(this.latestQuote?.FutSource || '').endsWith('_WS')
      && Array.isArray(this.latestQuote?.Depth?.buy)
      && this.latestQuote.Depth.buy.length > 0;
    const contextRefreshMs = depthModalOpen && !hasFreshWsDepth
      ? this.fallbackPollIntervalMs
      : this.restContextIntervalMs;
    if (wsFresh) {
      if (restAgeMs < contextRefreshMs) return Promise.resolve(false);
      return this._refreshQuote(targetSymbol);
    }
    const feedAgeMs = Math.min(liveAgeMs, restAgeMs);
    if ((this.latestQuote || this.lastLiveQuoteAt > 0 || this.lastRestQuoteAt > 0)
        && feedAgeMs >= this.wsStaleThresholdMs) {
      this._reportQuoteStale(targetSymbol, feedAgeMs);
    }
    return this._refreshQuote(targetSymbol);
  }

  _resetForSymbol(symbol) {
    this.latestQuote = null;
    this.lastLiveQuoteAt = 0;
    this.lastRestQuoteAt = 0;
    this.latestQuoteError = '';
    this.latestProvider = '';
    this.latestChainPayload = null;
    this.latestAnalysis = {};
    this.expiry = typeof readPersistedMapEntry === 'function'
      ? readPersistedMapEntry('dashboard.commodityExpiries', symbol, '')
      : '';
    this.futureExpiry = typeof readPersistedMapEntry === 'function'
      ? readPersistedMapEntry('dashboard.commodityFutureExpiries', symbol, '')
      : '';
    this.futureExpiries = [];
    this._newsExpanded = false;
    const cached = this._getCachedQuote(symbol, this.futureExpiry);
    const cachedQuoteIsFresh = cached && Date.now() - cached.receivedAt < 30000;
    this.latestQuote = cachedQuoteIsFresh ? { ...cached.quote } : null;
    this.latestProvider = cachedQuoteIsFresh ? cached.provider : '';
    this._setText('commodity-price-ltp', cachedQuoteIsFresh ? this._format(cached.quote.LTP) : '—');
    const priceRow = document.querySelector('.commodity-topbar-price-row');
    if (priceRow) {
      priceRow.setAttribute('aria-label', `Open ${symbol} price chart`);
      priceRow.title = `Click to open ${symbol} live chart`;
    }
    const ltp = document.getElementById('commodity-price-ltp');
    if (ltp) ltp.classList.remove('up', 'down');
    const change = document.getElementById('commodity-price-change');
    if (change) {
      const amount = Number(cachedQuoteIsFresh && cached.quote.Change);
      const percent = Number(cachedQuoteIsFresh && cached.quote.PctChange);
      change.textContent = Number.isFinite(amount) && Number.isFinite(percent)
        ? `${amount >= 0 ? '+' : ''}${this._format(amount)} ${percent >= 0 ? '▲' : '▼'} ${this._format(Math.abs(percent))}%`
        : '—';
      change.classList.remove('up', 'down');
      change.classList.toggle('up', Number.isFinite(percent) && percent >= 0);
      change.classList.toggle('down', Number.isFinite(percent) && percent < 0);
    }
    if (ltp && cachedQuoteIsFresh) {
      const percent = Number(cached.quote.PctChange);
      ltp.classList.toggle('up', Number.isFinite(percent) && percent >= 0);
      ltp.classList.toggle('down', Number.isFinite(percent) && percent < 0);
    }
    [
      'commodity-price-change-5m', 'commodity-price-oi-change-5m',
      'commodity-price-volume-change-5m',
    ].forEach((id) => this._setText(id, '—'));
    this._setText('commodity-price-lot-size', cachedQuoteIsFresh
      ? this._format(cached.quote.LotSize, 0) : '—');
    if (this._isMarketClosed()) {
      this._syncPriceStatusPill();
    } else {
      const priceStatus = document.getElementById('commodity-price-status');
      if (priceStatus) {
        priceStatus.dataset.tone = cachedQuoteIsFresh ? 'stale' : '';
        priceStatus.dataset.status = cachedQuoteIsFresh ? 'stale' : 'connecting';
        priceStatus.textContent = cachedQuoteIsFresh ? 'UPDATING' : 'CONNECTING';
        priceStatus.title = cachedQuoteIsFresh
          ? `Showing the latest ${symbol} quote while refreshing the feed.`
          : `Waiting for ${symbol} quote.`;
      }
    }
    this._setText('commodity-updated-time', cachedQuoteIsFresh
      ? new Date(cached.receivedAt).toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }) : '—');
    const expiryPicker = document.getElementById('commodity-expiry');
    if (expiryPicker) expiryPicker.replaceChildren();
    const futureExpiryPicker = document.getElementById('commodity-futures-expiry');
    if (futureExpiryPicker) {
      futureExpiryPicker.replaceChildren(new Option('Loading futures…', ''));
      futureExpiryPicker.disabled = true;
    }
  }

  _restoreCachedSymbolView(symbol) {
    const cached = this.chainCache.get(symbol);
    const isUsable = cached && Date.now() - cached.receivedAt < 300000;
    if (!isUsable) {
      this.latestChainPayload = null;
      this.latestAnalysis = {};
      this.expiry = '';
      this._clearOptionChain();
      return;
    }
    this.latestChainPayload = cached.payload;
    this.latestAnalysis = cached.payload.analysis || {};
    this.expiry = cached.payload.expiry || '';
    this._renderSharedOptionChain(cached.payload);
    this._renderAnalysis(this.latestAnalysis);
  }

  _clearOptionChain() {
    this.latestChainPayload = null;
    const host = document.getElementById('commodity-chain-shared');
    if (host) host.replaceChildren();
    this._renderSharedOptionChain(null);
    this._renderAnalysis({});
  }

  _showOptionsUnavailable(symbol) {
    this.optionsUnavailableUntil.set(symbol, Date.now() + 30000);
    if (this.chainRetryTimer !== null) {
      window.clearTimeout(this.chainRetryTimer);
      this.chainRetryTimer = null;
    }
    this.latestChainPayload = null;
    this.latestAnalysis = {};
    this.expiry = '';
    const picker = document.getElementById('commodity-expiry');
    if (picker) {
      picker.replaceChildren(new Option('Options unavailable', ''));
      picker.disabled = true;
    }
    this._clearOptionChain();
    this._renderAnalysis({ optionsUnavailable: true });
  }

  _quoteCacheKey(symbol, expiry) {
    return `${String(symbol || '').trim().toUpperCase()}|${this._normalizeExpiry(expiry)}`;
  }

  _hasDepthData(depth) {
    if (!depth || typeof depth !== 'object') return false;
    return Boolean(
      (Array.isArray(depth.buy) && depth.buy.length)
      || (Array.isArray(depth.sell) && depth.sell.length)
      || depth.bidPrice != null
      || depth.askPrice != null
      || depth.totalBidQty != null
      || depth.totalAskQty != null
    );
  }

  _storeCachedQuote(symbol, quote, provider = '') {
    let resolvedQuote = quote;
    const receivedAt = Date.now();
    if (resolvedQuote && this._hasDepthData(resolvedQuote.Depth)) {
      resolvedQuote = { ...resolvedQuote, DepthReceivedAt: receivedAt,
        DepthSource: resolvedQuote.FutSource || provider || 'Unknown' };
    } else if (resolvedQuote) {
      const prev = this._getCachedQuote(symbol, resolvedQuote.Expiry);
      if (prev && prev.quote && provider && prev.provider === provider
          && resolvedQuote.Contract && prev.quote.Contract === resolvedQuote.Contract
          && this._hasDepthData(prev.quote.Depth)) {
        resolvedQuote = { ...resolvedQuote, Depth: prev.quote.Depth,
          DepthReceivedAt: prev.quote.DepthReceivedAt, DepthSource: prev.quote.DepthSource };
      }
    }
    const entry = {
      quote: { ...resolvedQuote },
      provider: provider || '',
      receivedAt,
    };
    this.quoteCache.set(symbol, entry);
    if (resolvedQuote && resolvedQuote.Expiry) {
      if (!(this.quoteByExpiryCache instanceof Map)) this.quoteByExpiryCache = new Map();
      this.quoteByExpiryCache.set(this._quoteCacheKey(symbol, resolvedQuote.Expiry), entry);
    }
    return entry;
  }

  _getCachedQuote(symbol, expiry) {
    const normExpiry = this._normalizeExpiry(expiry);
    if (normExpiry && this.quoteByExpiryCache instanceof Map) {
      const byExpiry = this.quoteByExpiryCache.get(this._quoteCacheKey(symbol, normExpiry));
      if (byExpiry) return byExpiry;
    }
    const fallback = this.quoteCache instanceof Map ? this.quoteCache.get(symbol) : null;
    if (!fallback) return null;
    if (!normExpiry) return fallback;
    const fallbackExpiry = this._normalizeExpiry(fallback.quote && fallback.quote.Expiry);
    return fallbackExpiry === normExpiry ? fallback : null;
  }

  _renderQuoteFields(quote, { live = true, provider = '' } = {}) {
    if (!quote) return;
    this._syncContractLabel(quote);
    this._setText('commodity-price-ltp', this._format(quote.LTP));
    const change = quote.Change == null ? NaN : Number(quote.Change);
    const percent = quote.PctChange == null ? NaN : Number(quote.PctChange);
    const ltpElement = document.getElementById('commodity-price-ltp');
    if (ltpElement) {
      ltpElement.classList.toggle('up', Number.isFinite(percent) && percent >= 0);
      ltpElement.classList.toggle('down', Number.isFinite(percent) && percent < 0);
    }
    const changeElement = document.getElementById('commodity-price-change');
    if (changeElement) {
      changeElement.textContent = Number.isFinite(change) && Number.isFinite(percent)
        ? `${change >= 0 ? '+' : ''}${this._format(change)} ${percent >= 0 ? '▲' : '▼'} ${this._format(Math.abs(percent))}%`
        : '—';
      changeElement.classList.toggle('up', Number.isFinite(percent) && percent >= 0);
      changeElement.classList.toggle('down', Number.isFinite(percent) && percent < 0);
    }
    if (quote.LotSize != null) {
      this._setText(
        'commodity-price-lot-size',
        Number.isFinite(Number(quote.LotSize)) && Number(quote.LotSize) > 0
          ? Number(quote.LotSize).toLocaleString('en-IN')
          : 'Unavailable'
      );
    }
    this._syncPriceStatusPill({ live, provider });
    this._setText('commodity-updated-time', new Date().toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
    this._syncSharedQuoteContext();
  }

  _quoteMatchesSelectedSymbol(quote) {
    return this._quoteMatchesSymbol(quote, this.symbol);
  }

  _quoteMatchesSymbol(quote, symbol) {
    if (!quote || typeof quote !== 'object') return false;
    symbol = String(symbol || '').trim().toUpperCase();
    if (!symbol) return false;
    const underlying = String(quote.Underlying || '').trim().toUpperCase();
    if (underlying && underlying !== symbol) return false;
    const contract = String(quote.Contract || '').trim().toUpperCase();
    if (contract) {
      const rest = contract.slice(symbol.length);
      if (!contract.startsWith(symbol) || !rest || !/^[-\d\s]/.test(rest)) return false;
    }
    return true;
  }

  _format(value, digits = 2) {
    if (value === null || value === undefined || value === '') return '—';
    const number = Number(value);
    return Number.isFinite(number)
      ? number.toLocaleString('en-IN', { maximumFractionDigits: digits })
      : '—';
  }

  // Reject foreign-instrument prints (seen live as NATURALGAS flashing
  // ~143k-154k — real SILVER ticks leaking through Angel's flaky feed).
  // Three layers, mirroring the equity _sanitizeSpotTick guard:
  //  1. Identity — a quote whose own Underlying/Contract names a different
  //     commodity is rejected outright (REST rows carry the true symbol).
  //  2. Stateless PrevClose sanity — >10x away is impossible for an MCX
  //     future, catches bad prints before any baseline exists.
  //  3. Deviation >5% vs last accepted must persist ~2.5s at the same
  //     level (real gap) — foreign ticks vary or get replaced, and an
  //     instantly-accepted bad first tick can no longer poison the
  //     baseline so the whole wrong instrument's range stays accepted.
  _quoteGuardKey(provider = this.latestProvider) {
    return `${String(provider || 'unknown').toUpperCase()}|${this.symbol}|${this._normalizeExpiry(this.futureExpiry) || 'default'}`;
  }

  _acceptQuoteTick(quote, provider = this.latestProvider) {
    const ltp = Number(quote && quote.LTP);
    if (!Number.isFinite(ltp) || ltp <= 0) return false;
    const underlying = String(quote.Underlying || '').trim().toUpperCase();
    if (underlying && underlying !== this.symbol) return false;
    const contract = String(quote.Contract || '').trim().toUpperCase();
    if (contract) {
      // 'NATURALGAS28DEC26FUT' matches 'NATURALGAS'; 'GOLDM30NOV26FUT'
      // must NOT match 'GOLD' — require a digit boundary after the symbol.
      const rest = contract.slice(this.symbol.length);
      if (!contract.startsWith(this.symbol) || !/^[\d\s]/.test(rest)) return false;
    }
    const prevClose = Number(quote.PrevClose);
    if (Number.isFinite(prevClose) && prevClose > 0
        && (ltp > prevClose * 10 || ltp < prevClose / 10)) {
      return false;
    }
    const key = this._quoteGuardKey(provider);
    const guard = this._quoteGuard = this._quoteGuard || { last: {}, cand: {} };
    const prev = Number(guard.last[key]);
    const deviates = Number.isFinite(prev) && prev > 0
      && Math.abs(ltp - prev) / prev * 100 > 5;
    if (!deviates) {
      guard.cand[key] = null;
      guard.last[key] = ltp;
      return true;
    }
    const now = Date.now();
    const cand = guard.cand[key];
    const sameLevel = !!cand && Math.abs(ltp - cand.ltp) / cand.ltp * 100 <= 1;
    if (sameLevel && now - cand.firstSeen >= 2500) {
      guard.cand[key] = null;
      guard.last[key] = ltp;
      return true;
    }
    guard.cand[key] = sameLevel ? cand : { ltp, firstSeen: now };
    return false;
  }

  applyLiveQuote(payload) {
    if (window.dashboardInstrumentMode !== 'commodity' || !payload) return;
    const quote = payload.quote || {};
    const symbol = String(payload.symbol || '').trim().toUpperCase();
    const ltp = Number(quote.LTP);
    if (!COMMODITY_SYMBOLS.includes(symbol) || !Number.isFinite(ltp) || ltp <= 0
        || !this._quoteMatchesSymbol(quote, symbol)) return;
    if (symbol !== this.symbol) {
      this._storeCachedQuote(symbol, quote, payload.provider || this.latestProvider || '');
      return;
    }
    if (this.futureExpiry
        && this._normalizeExpiry(quote.Expiry) !== this._normalizeExpiry(this.futureExpiry)) return;
    // Streaming WS ticks bypass the REST market-data identity check —
    // cross-validate against the last REST-accepted LTP regardless of provider.
    if (String(quote.FutSource || '').endsWith('_WS')) {
      const wsLtp = Number(quote.LTP);
      const restLtp = Number(((this._restLtpByKey) || {})[this._quoteGuardKey(payload.provider)]);
      if (Number.isFinite(wsLtp) && wsLtp > 0 && Number.isFinite(restLtp) && restLtp > 0
          && Math.abs(wsLtp - restLtp) / restLtp * 100 > 5) return;
    }
    if (!this._acceptQuoteTick(quote, payload.provider)) return;
    const cachedEntry = this._storeCachedQuote(symbol, quote, payload.provider || this.latestProvider || '');
    const mergedQuote = cachedEntry.quote;
    this._markSelectedCommodityFeedFresh(this.symbol);
    this.lastLiveQuoteAt = Date.now();
    // Copy: the WS store merges every symbol's tick into the same object, so
    // keeping a reference lets a later COPPER/GOLD tick overwrite this quote.
    this.latestQuote = { ...mergedQuote };
    this.latestQuoteError = '';
    this.latestProvider = payload.provider || this.latestProvider || '';
    this._ensureFutureExpiriesFromQuote(symbol, mergedQuote);
    this._renderQuoteFields(mergedQuote, { live: true, provider: this.latestProvider });
  }

  _projectSharedData(data) {
    if (typeof app !== 'undefined' && app.data && typeof app.data.setProjectedData === 'function') {
      return app.data.setProjectedData(data, 'commodity');
    }
    if (typeof _data !== 'undefined') _data = data;
    return data;
  }

  _syncSharedQuoteContext() {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const sharedData = this._projectSharedData(this._toSharedDashboardData());
    const chainView = typeof app !== 'undefined' && app.chain;
    const hasDecisionSec = Boolean(document.getElementById('sec-decision'));
    const riskPlanEditing = Boolean(document.querySelector('[data-risk-plan]:focus-within'));
    if (chainView && typeof chainView.patchCommodityMiniChart === 'function'
        && (!hasDecisionSec || riskPlanEditing)) {
      chainView.patchCommodityMiniChart(sharedData);
    }
    if (chainView && typeof chainView.patchTopBarSynSegment === 'function') {
      chainView.patchTopBarSynSegment(sharedData);
    }
    if (chainView && typeof chainView.refreshDecisionBoxGuarded === 'function' && hasDecisionSec) {
      chainView.refreshDecisionBoxGuarded(sharedData);
    }
    if (document.getElementById('strategy-simulator-card')?.open) {
      if (typeof window.renderStratPayoff === 'function') window.renderStratPayoff();
      if (typeof window.simInit === 'function') window.simInit();
    }
    const chartContext = {
      symbol: this.symbol,
      instrument: 'MCX_FUT',
      expiry: this.futureExpiry,
    };
    const priceChartModal = document.getElementById('price-chart-modal');
    const priceChartOpen = priceChartModal?.classList.contains('open');
    const activeChartCtx = window.priceChart?._getContext?.();
    const viewingBenchmark = activeChartCtx?.instrument === 'BENCHMARK';
    const viewingOption = activeChartCtx?.instrument === 'OPT';
    // Commodity polling can continue while a ticker chart is open. Only let
    // it update a chart that is actually showing this commodity contract;
    // an equity ticker chart (for example BANKNIFTY) has its own quote path.
    const viewingCommodity = activeChartCtx?.instrument === 'MCX_FUT'
      && String(activeChartCtx.symbol || '').toUpperCase() === chartContext.symbol
      && this._normalizeExpiry(activeChartCtx.expiry) === this._normalizeExpiry(chartContext.expiry);
    if (window.priceChart && priceChartOpen && viewingCommodity) {
      // Keep the chart keyed to the selected futures contract. Otherwise a
      // quote for a newly selected expiry is rejected as belonging to the
      // previously plotted contract.
      window.priceChart.setContext(chartContext);
    }
    const modalManager = typeof app !== 'undefined' && app.modal;
    if (priceChartOpen && viewingOption && activeChartCtx) {
      const optRow = (sharedData.chain || []).find((r) => Number(r.strike) === Number(activeChartCtx.strike));
      const optKey = activeChartCtx.optType === 'CE' ? 'ceLTP' : 'peLTP';
      const optLtp = optRow ? Number(optRow[optKey]) : NaN;
      if (window.priceChart && Number.isFinite(optLtp) && optLtp > 0) {
        window.priceChart.addTick(optLtp, Date.now(), null, activeChartCtx);
      }
      if (modalManager && typeof modalManager.updateOptionChartContext === 'function') {
        modalManager.updateOptionChartContext(sharedData, activeChartCtx);
      }
    } else {
      const chartPrice = Number(sharedData.spot);
      if (window.priceChart && Number.isFinite(chartPrice) && chartPrice > 0) {
        window.priceChart.addTick(chartPrice, Date.now(), null, chartContext);
      }
      if (priceChartOpen && viewingCommodity && modalManager
          && typeof modalManager.updatePriceChartLiveContext === 'function') {
        modalManager.updatePriceChartLiveContext(sharedData);
      }
      if (priceChartOpen && viewingCommodity && window.priceChart && typeof window.priceChart._syncOrderPanel === 'function' && Number.isFinite(chartPrice) && chartPrice > 0) {
        window.priceChart._syncOrderPanel({ p: chartPrice });
      }
    }
    const modal = document.getElementById('option-chain-modal');
    if (modal?.classList.contains('open') && typeof app !== 'undefined' && app.modal) {
      app.modal.renderOptionChainContext(sharedData);
    }
    const detailModal = document.getElementById('single-strike-detail-modal');
    if (detailModal?.classList.contains('open') && typeof app !== 'undefined' && app.strikeDetail) {
      app.strikeDetail.refresh();
    }
    const pulseSection = document.querySelector('#commodity-dashboard-slot [data-market-segment="pulse"]');
    if (pulseSection && !pulseSection.hidden) {
      this._renderSharedMarketPulse(sharedData);
    }
    if (typeof window !== 'undefined' && typeof window.renderPaperTradingPanel === 'function'
        && window.AppState?.wsState?.portfolio?.positions?.some((pos) => String(pos.symbol || '').toUpperCase() === this.symbol)) {
      window.renderPaperTradingPanel(window.AppState.wsState);
    }
  }

  async refresh() {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const requestedSymbol = this.symbol;
    // Prioritize the selected futures quote on a cold load. Starting the
    // three expiry lookups and an option-chain request first can queue the
    // price behind several broker calls, while the chain endpoint can reuse
    // the fresh quote once it has arrived.
    this._refreshQuote(requestedSymbol);
    this._refreshOptionChain(requestedSymbol);
    this._refreshFutureExpiries(requestedSymbol);
  }

  _normalizeExpiry(expiry) {
    const value = String(expiry || '').trim().toUpperCase();
    const match = /^(\d{1,2})-?([A-Z]{3})-?(\d{4})$/.exec(value);
    return match ? `${match[1].padStart(2, '0')}${match[2]}${match[3]}` : value;
  }

  _expiryTime(expiry) {
    const normalized = this._normalizeExpiry(expiry);
    const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(normalized);
    if (!match) return Number.POSITIVE_INFINITY;
    const month = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
      .indexOf(match[2]);
    return month < 0
      ? Number.POSITIVE_INFINITY
      : Date.UTC(Number(match[3]), month, Number(match[1]));
  }

  _futureSlot(expiry = this.futureExpiry) {
    const contract = this.futureExpiries.find((item) =>
      this._normalizeExpiry(item.expiry) === this._normalizeExpiry(expiry)
    );
    return contract ? contract.which : 'NEAR';
  }

  async _refreshFutureExpiries(symbol, force = false) {
    const cached = this.futureExpiryCache.get(symbol);
    if (!force && cached && Date.now() - cached.loadedAt < 300000
        && Array.isArray(cached.contracts) && cached.contracts.length) {
      this.futureExpiryPartialSymbols.delete(symbol);
      this._applyFutureExpiries(symbol, cached.contracts);
      return cached.contracts;
    }
    if (this.futureExpiryLoads.has(symbol)) return this.futureExpiryLoads.get(symbol);

    const load = Promise.allSettled(['NEAR', 'NEXT', 'FAR'].map(async (which) => {
      const query = new URLSearchParams({ symbol, which });
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/api/commodities/quote?${query}`, {
          cache: 'no-store', signal: controller.signal,
        });
        if (response.status === 404) return null;
        const payload = await response.json();
        if (!response.ok) {
          throw new Error(payload.error || `Futures expiry request failed (${response.status}).`);
        }
        const expiry = payload.quote && payload.quote.Expiry;
        return expiry ? { expiry, which } : null;
      } finally {
        window.clearTimeout(timeout);
      }
    })).then(async (settled) => {
      const values = settled
        .filter((entry) => entry.status === 'fulfilled' && entry.value)
        .map((entry) => entry.value);
      const firstError = settled.find((entry) => entry.status === 'rejected')?.reason || null;
      const hadSlotFailure = settled.some((entry) => entry.status === 'rejected');
      let seededFromQuoteOnly = false;

      if (!values.length) {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(
            `/api/commodities/futures-expiries?symbol=${encodeURIComponent(symbol)}`,
            { cache: 'no-store', signal: controller.signal },
          );
          if (response.ok) {
            const payload = await response.json();
            if (payload && Array.isArray(payload.contracts)) {
              payload.contracts.forEach((item) => {
                if (item && item.expiry) {
                  values.push({ expiry: item.expiry, which: item.which || 'NEAR' });
                }
              });
            }
          }
        } catch (_) {
        } finally {
          window.clearTimeout(timeout);
        }
      }

      if (!values.length) {
        const cachedQuote = this.quoteCache.get(symbol);
        const fallbackQuote = (
          symbol === this.symbol && this.latestQuote && this.latestQuote.Expiry
          && this._quoteMatchesSelectedSymbol(this.latestQuote)
        )
          ? this.latestQuote
          : (cachedQuote && Date.now() - cachedQuote.receivedAt < 300000
              && cachedQuote.quote && cachedQuote.quote.Expiry)
            ? cachedQuote.quote
            : null;
        if (fallbackQuote && fallbackQuote.Expiry) {
          values.push({ expiry: fallbackQuote.Expiry, which: 'NEAR' });
          seededFromQuoteOnly = true;
        }
      }

      const unique = new Map();
      values.forEach((contract) => {
        const key = this._normalizeExpiry(contract.expiry);
        if (!unique.has(key)) unique.set(key, contract);
      });
      const contracts = Array.from(unique.values())
        .sort((a, b) => this._expiryTime(a.expiry) - this._expiryTime(b.expiry));
      if (!contracts.length) {
        if (firstError) throw firstError;
        throw new Error(`No live MCX futures expiries found for ${symbol}.`);
      }
      if (hadSlotFailure || seededFromQuoteOnly) {
        this.futureExpiryPartialSymbols.add(symbol);
        this.futureExpiryRetryAfter.set(symbol, Date.now() + 15000);
      } else {
        this.futureExpiryPartialSymbols.delete(symbol);
        this.futureExpiryRetryAfter.delete(symbol);
        this.futureExpiryCache.set(symbol, { loadedAt: Date.now(), contracts });
      }
      this._applyFutureExpiries(symbol, contracts);
      return contracts;
    }).catch((error) => {
      const message = error.name === 'AbortError'
        ? `Futures lookup timed out for ${symbol}. Try another market-data source.`
        : error.message || 'Unable to load MCX futures expiries.';
      this.futureExpiryRetryAfter.set(symbol, Date.now() + 15000);
      if (symbol === this.symbol && !this.futureExpiries.length) {
        const picker = document.getElementById('commodity-futures-expiry');
        if (picker) {
          picker.replaceChildren(new Option('Futures unavailable', ''));
          picker.disabled = true;
          picker.title = message;
        }
      }
      return [];
    }).finally(() => this.futureExpiryLoads.delete(symbol));
    this.futureExpiryLoads.set(symbol, load);
    return load;
  }

  _ensureFutureExpiriesFromQuote(symbol, quote) {
    if (window.dashboardInstrumentMode !== 'commodity' || symbol !== this.symbol) return;
    if (!this.futureExpiries.length && quote && quote.Expiry) {
      this.futureExpiryPartialSymbols.add(symbol);
      this._applyFutureExpiries(
        symbol,
        [{ expiry: quote.Expiry, which: 'NEAR' }],
        { refreshQuote: false },
      );
      this._syncContractLabel(quote);
    }
    if ((this.futureExpiries.length === 0 || this.futureExpiryPartialSymbols.has(symbol))
        && !this.futureExpiryLoads.has(symbol)
        && Date.now() >= (this.futureExpiryRetryAfter.get(symbol) || 0)) {
      this._refreshFutureExpiries(symbol, true);
    }
  }

  _applyFutureExpiries(symbol, contracts, { refreshQuote = true } = {}) {
    if (window.dashboardInstrumentMode !== 'commodity' || symbol !== this.symbol) return;
    const picker = document.getElementById('commodity-futures-expiry');
    if (!picker) return;
    const previous = this.futureExpiry;
    this.futureExpiries = contracts;
    const selected = contracts.find((item) =>
      this._normalizeExpiry(item.expiry) === this._normalizeExpiry(previous)
    ) || contracts[0];
    this.futureExpiry = selected.expiry;
    picker.replaceChildren(...contracts.map((item) => {
      const option = new Option(this._formatFutureContractLabel(item), item.expiry);
      option.title = `${item.which} · ${this._formatExpiry(item.expiry)}`;
      option.selected = item === selected;
      return option;
    }));
    picker.disabled = false;
    picker.title = 'Select futures expiry';
    if (refreshQuote && this._normalizeExpiry(previous) !== this._normalizeExpiry(this.futureExpiry)) {
      this._refreshQuote(symbol);
    }
  }

  async refreshBenchmarks() {
    if (window.dashboardInstrumentMode === 'currency' || this.benchmarksLoading) return;
    this.benchmarksLoading = true;
    try {
      const response = await fetch('/api/commodities/benchmarks', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) return;
      const benchmarks = payload.benchmarks || {};
      this.latestBenchmarks = benchmarks;
      window._globalBenchmarks = benchmarks;
      this._renderBenchmark(benchmarks);
      const modal = document.getElementById('price-chart-modal');
      const ctx = window.priceChart?._getContext?.();
      if (modal?.classList.contains('open') && ctx?.instrument === 'BENCHMARK') {
        const activeQuote = benchmarks[ctx.symbol];
        const livePrice = activeQuote && Number(activeQuote.price);
        if (Number.isFinite(livePrice) && livePrice > 0) {
          window.priceChart.addTick(livePrice, Date.now(), null, ctx);
        }
        if (typeof app !== 'undefined' && app.modal?.updateBenchmarkChartLiveContext) {
          app.modal.updateBenchmarkChartLiveContext(ctx.symbol, benchmarks);
        }
      }
    } catch (_) {}
    finally {
      this.benchmarksLoading = false;
    }
  }

  _renderBenchmark(benchmarks) {
    if (typeof applyGlobalBenchmarksToTicker !== 'function') return;
    applyGlobalBenchmarksToTicker(document.getElementById('index-ticker-bar'), benchmarks);
  }

  getActiveNewsSymbol() {
    const mode = window.dashboardInstrumentMode || 'equity';
    if (mode === 'commodity') {
      return String(this.symbol || window.commodityActiveSymbol || 'CRUDEOIL').trim().toUpperCase();
    }
    if (mode === 'currency') {
      return String(window.currencyRates?.symbol || window.currencyActiveSymbol || 'USDINR').trim().toUpperCase();
    }
    if (mode === 'stock') {
      return String(window.equityStockView?.symbol || window.stockActiveSymbol || 'RELIANCE').trim().toUpperCase();
    }
    const wsSymbol = window.AppState?.wsState?.symbol;
    const pickerSymbol = document.getElementById('symbolSelect')?.value;
    let storedEquity = '';
    try { storedEquity = localStorage.getItem('dashboard.equitySymbol') || ''; } catch (_) {}
    return String(wsSymbol || pickerSymbol || storedEquity || 'NIFTY').trim().toUpperCase();
  }

  startNewsPolling(intervalMs = 300000) {
    if (typeof window.setInterval !== 'function') return;
    if (this.newsTimer !== null && typeof window.clearInterval === 'function') {
      window.clearInterval(this.newsTimer);
    }
    this.newsTimer = window.setInterval(() => {
      if (!document.hidden) this.refreshNews();
    }, intervalMs);
  }

  placeNewsCard(dashboard = document.getElementById('dashboard')) {
    const newsCard = document.querySelector('.commodity-news');
    if (!newsCard || !dashboard) return;
    if (window.dashboardInstrumentMode === 'stock') {
      const stockSlot = document.getElementById('eqs-news-slot');
      if (stockSlot && newsCard.parentNode !== stockSlot) stockSlot.append(newsCard);
      return;
    }
    const headerGrid = dashboard.querySelector('.market-header-grid');
    const techAnalysis = headerGrid?.querySelector('#home-technical-analysis');
    if (techAnalysis) {
      if (techAnalysis.previousElementSibling !== newsCard) techAnalysis.before(newsCard);
    } else if (headerGrid) {
      if (headerGrid.nextElementSibling !== newsCard) headerGrid.after(newsCard);
    } else if (newsCard.parentNode !== dashboard) {
      dashboard.append(newsCard);
    }
  }

  refreshNewsIfSymbolChanged(symbol = '') {
    const nextSymbol = String(symbol || this.getActiveNewsSymbol() || '').trim().toUpperCase();
    if (!nextSymbol || nextSymbol === this._activeNewsSymbol) return;
    this.refreshNews(nextSymbol);
  }

  async refreshNews(requestedSymbol = '') {
    const symbol = String(requestedSymbol || this.getActiveNewsSymbol() || '').trim().toUpperCase();
    if (!symbol) return;
    const status = document.getElementById('commodity-news-status');
    const list = document.getElementById('commodity-news-list');
    if (this._activeNewsSymbol !== symbol) {
      this._activeNewsSymbol = symbol;
      this._newsExpanded = false;
      if (this._renderedNewsSymbol && this._renderedNewsSymbol !== symbol && list) {
        list.replaceChildren();
        const toggle = document.getElementById('commodity-news-toggle');
        if (toggle) toggle.hidden = true;
      }
      if (status) status.textContent = `Loading recent ${symbol} headlines…`;
    }
    if (this.newsLoading) {
      this.newsRefreshPending = true;
      this._newsPendingSymbol = symbol;
      return;
    }
    this.newsLoading = true;
    if (status) status.textContent = `Loading recent ${symbol} headlines…`;
    try {
      const response = await fetch(
        `/api/commodities/news?symbol=${encodeURIComponent(symbol)}`
      );
      const payload = await response.json();
      if (symbol !== this._activeNewsSymbol) return;
      if (!response.ok) {
        throw new Error(payload.error || `News request failed (${response.status}).`);
      }
      this._renderNews(payload);
    } catch (error) {
      if (symbol !== this._activeNewsSymbol) return;
      if (list) list.replaceChildren();
      this._renderedNewsSymbol = '';
      if (status) status.textContent = 'Headlines are unavailable right now. Try again later.';
    } finally {
      this.newsLoading = false;
      if (this.newsRefreshPending) {
        const pendingSymbol = this._newsPendingSymbol || this.getActiveNewsSymbol();
        this.newsRefreshPending = false;
        this._newsPendingSymbol = '';
        this.refreshNews(pendingSymbol);
      }
    }
  }

  _renderInventory(symbol, payload) {
    const summary = document.getElementById('commodity-inventory-summary');
    const detail = document.getElementById('commodity-inventory-detail');
    const signature = JSON.stringify([
      symbol,
      payload.report_date || null,
      payload.release_date || null,
      payload.actual ?? null,
      payload.expected ?? null,
      payload.previous ?? null,
      payload.surprise ?? null,
      payload.week_over_week_change ?? null,
      Boolean(payload.stale),
      payload.availability_note || null,
      payload.error || null,
    ]);
    if (this.inventoryRenderSignature === signature) return;
    this.inventoryRenderSignature = signature;

    const naturalGas = symbol === 'NATURALGAS';
    const fmt = (value) => value != null && value !== '' && Number.isFinite(Number(value))
      ? (naturalGas
        ? `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(1)} Bcf`
        : `${Number(value) > 0 ? '+' : ''}${(Number(value) / 1000).toFixed(1)}M`)
      : '—';
    const fullFmt = (value) => {
      const compact = fmt(value);
      return compact === '—' ? compact : naturalGas ? compact : `${compact} barrels`;
    };
    const outlook = payload.outlook || 'Inventory report unavailable';
    const hasReport = payload.actual != null;
    const availabilityNote = /TRADING_ECONOMICS_API_KEY/.test(payload.availability_note || '')
      ? ''
      : payload.availability_note;
      const fmtDate = (iso) => iso
        ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', {
          day: '2-digit', month: 'short', year: 'numeric',
        })
        : '';
      const reportDate = fmtDate(payload.report_date);
      const releaseDate = fmtDate(payload.release_date);
      const prevDate = fmtDate(payload.previous_date);
    if (summary) {
      const surprise = payload.surprise == null ? null : Number(payload.surprise);
      const actual = Number(payload.actual);
      const volume = surprise == null ? actual : surprise;
      const absVolume = Math.abs(volume);
      const strength = absVolume >= (naturalGas ? 100 : 5000) ? 'Strong'
        : absVolume >= (naturalGas ? 40 : 2000) ? 'Mild' : '';
      const direction = surprise == null
        ? (volume < 0 ? 'Positive' : volume > 0 ? 'Negative' : 'Neutral')
        : surprise < 0 ? 'Positive' : surprise > 0 ? 'Negative' : 'Neutral';
      summary.textContent = hasReport
        ? `${releaseDate ? `Published ${releaseDate} · ` : reportDate ? `Week ending ${reportDate} · ` : ''}${strength ? `${strength} ` : ''}${direction}`
        : 'Report unavailable';
      summary.dataset.tone = direction === 'Positive' ? 'bullish'
        : direction === 'Negative' ? 'bearish' : 'neutral';
      summary.title = outlook;
    }
    if (detail) {
      detail.replaceChildren();
      const addRow = (label, value) => {
        const row = document.createElement('div');
        row.className = 'commodity-inventory-row';
        const heading = document.createElement('span');
        heading.className = 'commodity-inventory-label';
        heading.textContent = label;
        const content = document.createElement('span');
        content.className = 'commodity-inventory-value';
        content.textContent = value;
        row.append(heading, content);
        detail.appendChild(row);
      };
      if (hasReport) {
        if (releaseDate) addRow('Published', releaseDate);
        if (reportDate) addRow('Week ending', reportDate);
        addRow('Actual', fullFmt(payload.actual));
        const forecastLabel = reportDate ? `Forecast (week ending ${reportDate})` : 'Forecast';
        addRow(forecastLabel, payload.expected == null ? 'Not available' : fullFmt(payload.expected));
        if (payload.expected != null && payload.expected_source) {
          addRow('Forecast source', payload.expected_source);
        }
        if (payload.surprise != null && Number.isFinite(Number(payload.surprise))) {
          addRow('Surprise', fullFmt(payload.surprise));
        }
        addRow(
          prevDate ? `Previous (week ending ${prevDate})` : 'Previous',
          fullFmt(payload.previous),
        );
        if (payload.week_over_week_change != null && Number.isFinite(Number(payload.week_over_week_change))) {
          addRow('WoW delta', fullFmt(payload.week_over_week_change));
        }
      } else {
        addRow('Status', availabilityNote || payload.error || 'Inventory report unavailable');
      }
      const sourceLine = payload.source
        ? (payload.source.includes('Energy Information Administration') ? 'EIA' : payload.source)
        : '';
      if (sourceLine) addRow('Source', sourceLine);
      if (payload.stale) addRow('Data status', 'Cached report');
      if (availabilityNote && hasReport) addRow('Note', availabilityNote);
      else if (payload.error && hasReport) addRow('Note', payload.error);
      if (payload.source_url) {
        const link = document.createElement('a');
        link.href = payload.source_url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Open EIA report ↗';
        detail.appendChild(link);
      }
      detail.hidden = document.getElementById('commodity-inventory-toggle')
        ?.getAttribute('aria-expanded') !== 'true';
    }
  }

  async refreshInventory(force = false) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const card = document.getElementById('commodity-inventory-outlook');
    if (!card) return;
    const symbol = this.symbol;
    if (!['CRUDEOIL', 'NATURALGAS'].includes(symbol)) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const cached = this.inventoryCache.get(symbol);
    const cacheFresh = cached && cached.payload?.actual != null && (Date.now() - cached.fetchedAt) < 300000;
    if (cached && cached.payload) {
      this._renderInventory(symbol, cached.payload);
      if (!force && cacheFresh) return;
    }
    if (this.inventoryLoading) {
      if (this.inventoryLoadingSymbol === symbol) return;
      this.inventoryRefreshPendingSymbol = symbol;
      return;
    }
    this.inventoryLoading = true;
    this.inventoryLoadingSymbol = symbol;
    const summary = document.getElementById('commodity-inventory-summary');
    const detail = document.getElementById('commodity-inventory-detail');
    if (!cached && summary && !summary.textContent.trim()) summary.textContent = 'Loading latest report…';
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(
        `/api/commodities/inventory?symbol=${encodeURIComponent(symbol)}`,
        { cache: 'no-store', signal: controller.signal }
      );
      const payload = await response.json();
      if (window.dashboardInstrumentMode !== 'commodity' || this.symbol !== symbol) return;
      if (response.ok && payload && payload.actual != null) {
        this.inventoryCache.set(symbol, { fetchedAt: Date.now(), payload });
      }
      this._renderInventory(symbol, payload);
      if (!response.ok) throw new Error(payload.error || 'Inventory unavailable');
    } catch (error) {
      if (!cached) {
        const message = error.name === 'AbortError'
          ? 'Inventory request timed out. Check backend internet access and try again.'
          : error.message || 'Inventory report unavailable.';
        if (summary) summary.textContent = 'Report unavailable';
        if (detail) detail.textContent = message;
      }
    } finally {
      window.clearTimeout(timeout);
      this.inventoryLoading = false;
      this.inventoryLoadingSymbol = '';
      if (this.inventoryRefreshPendingSymbol) {
        this.inventoryRefreshPendingSymbol = '';
        this.refreshInventory();
      }
    }
  }

  _renderNews(payload) {
    const status = document.getElementById('commodity-news-status');
    const list = document.getElementById('commodity-news-list');
    const items = Array.isArray(payload.items) ? payload.items : [];
    const fragment = document.createDocumentFragment();
    items.forEach((item) => {
      const row = document.createElement('li');
      let safeHref = '';
      try {
        const parsed = new URL(String(item.url || ''), window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          safeHref = parsed.href;
        }
      } catch (_) {}
      if (safeHref) {
        const link = document.createElement('a');
        link.href = safeHref;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = item.title || 'Open news article';
        row.appendChild(link);
      } else {
        const span = document.createElement('span');
        span.textContent = item.title || 'News article';
        row.appendChild(span);
      }

      const meta = document.createElement('small');
      const date = item.published_at
        ? new Date(item.published_at).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
        })
        : '';
      meta.textContent = [item.source, date].filter(Boolean).join(' · ');
      row.appendChild(meta);
      fragment.appendChild(row);
    });
    if (list) list.replaceChildren(fragment);

    const toggle = document.getElementById('commodity-news-toggle');
    if (list && toggle) {
      const collapsed = items.length > 1 && !this._newsExpanded;
      list.classList.toggle('is-collapsed', collapsed);
      toggle.hidden = items.length <= 1;
      toggle.textContent = collapsed
        ? `Show all ${items.length} stories`
        : 'Show less';
      if (toggle.dataset.bound !== 'true') {
        toggle.dataset.bound = 'true';
        toggle.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          this._newsExpanded = !this._newsExpanded;
          const nowCollapsed = items.length > 1 && !this._newsExpanded;
          list.classList.toggle('is-collapsed', nowCollapsed);
          toggle.textContent = nowCollapsed
            ? `Show all ${list.querySelectorAll('li').length} stories`
            : 'Show less';
        });
      }
    }

    const displaySymbol = String(payload.symbol || this._activeNewsSymbol || this.symbol || '').trim().toUpperCase();
    this._renderedNewsSymbol = displaySymbol;
    if (status) {
      if (!items.length) {
        status.textContent = `No matching headlines in the last 24 hours for ${displaySymbol}.`;
      } else {
        const updated = Number(payload.updated_at);
        const updatedText = Number.isFinite(updated)
          ? new Date(updated * 1000).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit',
          })
          : '';
        status.textContent = `${displaySymbol} · ${items.length} recent ${items.length === 1 ? 'story' : 'stories'} · ${payload.source || 'News'}${payload.stale ? ' · cached' : ''}${updatedText ? ` · checked ${updatedText}` : ''}`;
      }
    }
  }

  async _refreshQuote(symbol) {
    if (window.dashboardInstrumentMode !== 'commodity' || symbol !== this.symbol) return;
    if (document.hidden) return;
    if (this.quoteLoadingSymbols.has(symbol)) {
      this.quoteRefreshPendingSymbols.add(symbol);
      return;
    }
    this.quoteLoadingSymbols.add(symbol);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    const requestedAt = Date.now();
    const requestedExpiry = this.futureExpiry;
    const which = this._futureSlot(requestedExpiry);
    const status = document.getElementById('commodity-price-status');
    try {
      const response = await fetch(
        `/api/commodities/quote?symbol=${encodeURIComponent(symbol)}&which=${which}`,
        { cache: 'no-store', signal: controller.signal }
      );
      const payload = await response.json();
      this._applyMarketSessionMetadata(payload);
      if (!response.ok) {
        throw new Error(payload.error || `Quote request failed (${response.status}).`);
      }
      if (window.dashboardInstrumentMode !== 'commodity'
          || symbol !== this.symbol || requestedExpiry !== this.futureExpiry) return;
      const quote = payload.quote || {};
      if (!this._quoteMatchesSelectedSymbol(quote)) return;
      if (this.futureExpiry
          && this._normalizeExpiry(quote.Expiry) !== this._normalizeExpiry(this.futureExpiry)) return;
      if (!this._acceptQuoteTick(quote, payload.provider)) return;
      this.lastRestQuoteAt = Date.now();
      this._markSelectedCommodityFeedFresh(symbol);
      // The REST quote carries minute-bucketed price/OI/volume history even
      // when a fresher WebSocket tick owns the displayed live price. Render
      // this independent context before the live-tick guard can return.
      this._renderFiveMinuteContext(quote.FiveMinute);
      // REST getMarketData rows carry the true instrument name and are
      // identity-checked — record this LTP as the trusted reference the
      // SMARTAPI_WS tick stream is validated against in applyLiveQuote,
      // even when the fresh-WS early return below keeps it off latestQuote.
      (this._restLtpByKey = this._restLtpByKey || {})[this._quoteGuardKey(payload.provider)] = Number(quote.LTP);
      this._ensureFutureExpiriesFromQuote(symbol, quote);
      const liveQuoteIsFresh = this.lastLiveQuoteAt
        && Date.now() - this.lastLiveQuoteAt < this.wsStaleThresholdMs;
      const liveQuoteMatchesExpiry = !this.futureExpiry
        || this._normalizeExpiry(this.latestQuote && this.latestQuote.Expiry)
          === this._normalizeExpiry(this.futureExpiry);
      if (liveQuoteMatchesExpiry && (this.lastLiveQuoteAt > requestedAt || liveQuoteIsFresh)) return;
      const cachedQuote = this._storeCachedQuote(symbol, quote, payload.provider || '').quote;
      this.latestQuote = cachedQuote;
      this.latestQuoteError = '';
      this.latestProvider = payload.provider || '';
      const topBar = document.getElementById('sec-topbar');
      if (!topBar || !topBar.classList.contains('commodity-topbar')) this.renderDashboard();
      const sourceSelect = document.getElementById('dataSourceSelect');
      if (sourceSelect && Array.from(sourceSelect.options).some(option => option.value === this.latestProvider)) {
        sourceSelect.value = this.latestProvider;
      }
      const sourceStatus = document.querySelector('.data-source-status-pill');
      if (sourceStatus) {
        sourceStatus.textContent = 'AVAILABLE';
        sourceStatus.dataset.status = 'available';
        sourceStatus.title = `MCX quote available via ${payload.provider || 'active provider'}`;
      }
      this._renderQuoteFields(cachedQuote, { live: true, provider: payload.provider });
    } catch (error) {
      if (window.dashboardInstrumentMode === 'commodity' && symbol === this.symbol && status) {
        this.latestQuoteError = error.name === 'AbortError'
          ? 'Commodity quote request timed out.'
          : error.message || 'MCX quote unavailable.';
        const hasLastGoodQuote = !!this.latestQuote;
        if (this._isMarketClosed()) {
          this._syncPriceStatusPill();
        } else {
          this._syncPriceStatusPill({ error: error.name === 'AbortError'
            ? 'Commodity quote timed out. It will retry automatically.'
            : this.latestQuoteError });
        }
        const sourceStatus = document.querySelector('.data-source-status-pill');
        if (sourceStatus) {
          if (this._isMarketClosed() && hasLastGoodQuote) {
            sourceStatus.textContent = 'AVAILABLE';
            sourceStatus.dataset.status = 'available';
          } else {
            sourceStatus.textContent = hasLastGoodQuote ? 'STALE' : 'UNAVAILABLE';
            sourceStatus.dataset.status = hasLastGoodQuote ? 'stale' : 'api-unavailable';
            sourceStatus.title = this.latestQuoteError;
          }
        }
        if (!hasLastGoodQuote) {
          this._setText('commodity-price-ltp', '—');
          const ltp = document.getElementById('commodity-price-ltp');
          if (ltp) ltp.classList.remove('up', 'down');
          this._setText('commodity-price-lot-size', '—');
          this._renderFiveMinuteContext(null);
          const change = document.getElementById('commodity-price-change');
          if (change) {
            change.textContent = '—';
            change.classList.remove('up', 'down');
          }
        }
      }
    }
    finally {
      window.clearTimeout(timeout);
      this.quoteLoadingSymbols.delete(symbol);
      if (this.quoteRefreshPendingSymbols.delete(symbol)
          && window.dashboardInstrumentMode === 'commodity'
          && symbol === this.symbol) {
        this._refreshQuote(symbol);
      }
    }
  }

  async _refreshOptionChain(symbol) {
    if (window.dashboardInstrumentMode !== 'commodity' || symbol !== this.symbol) return;
    if ((this.optionsUnavailableUntil.get(symbol) || 0) > Date.now()) return;
    const requestedExpiry = this.expiry;
    const loadKey = `${symbol}:${requestedExpiry || 'NEAR'}`;
    const existing = this.chainLoads.get(loadKey);
    if (existing) return existing;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    const status = document.getElementById('commodity-chain-status');
    this.chainLoading = true;
    const query = new URLSearchParams({ symbol });
    if (requestedExpiry) query.set('expiry', requestedExpiry);
    const load = (async () => { try {
      const response = await fetch(`/api/commodities/option-chain?${query}`, {
        cache: 'no-store', signal: controller.signal,
      });
      const payload = await response.json();
      this._applyMarketSessionMetadata(payload);
      if (!response.ok) {
        if (response.status === 404 && /no MCX option expiries/i.test(payload.error || '')) {
          if (window.dashboardInstrumentMode === 'commodity' && symbol === this.symbol
              && requestedExpiry === this.expiry) {
            this._showOptionsUnavailable(symbol);
          }
          return;
        }
        if (response.status === 400 && requestedExpiry
            && /expiry is not available/i.test(payload.error || '')) {
          if (window.dashboardInstrumentMode === 'commodity' && symbol === this.symbol
              && requestedExpiry === this.expiry) {
            this.expiry = '';
            if (typeof savePersistedMapEntry === 'function') {
              savePersistedMapEntry('dashboard.commodityExpiries', symbol, '');
            }
            if (this.chainRetryTimer !== null) window.clearTimeout(this.chainRetryTimer);
            this.chainRetryTimer = window.setTimeout(() => {
              this.chainRetryTimer = null;
              if (window.dashboardInstrumentMode === 'commodity' && symbol === this.symbol) {
                this._refreshOptionChain(symbol);
              }
            }, 0);
          }
          return;
        }
        throw new Error(payload.error || `Option-chain request failed (${response.status}).`);
      }
      if (window.dashboardInstrumentMode !== 'commodity'
          || symbol !== this.symbol
          || (requestedExpiry && requestedExpiry !== this.expiry)) return;
      if (!(payload.chain?.rows || []).length) {
        throw new Error('No option quotes are available right now. Retrying…');
      }
      this.latestChainPayload = payload;
      this.latestAnalysis = payload.analysis || {};
      this.chainCache.set(symbol, { payload, receivedAt: Date.now() });
      if (this.chainRetryTimer !== null) {
        window.clearTimeout(this.chainRetryTimer);
        this.chainRetryTimer = null;
      }
      if (!requestedExpiry) this.expiry = payload.expiry;
      const expiryPicker = document.getElementById('commodity-expiry');
      if (expiryPicker) {
        expiryPicker.replaceChildren(...(payload.expiries || []).map((expiry) => {
          const option = document.createElement('option');
          option.value = expiry;
          option.textContent = this._formatExpiry(expiry);
          option.selected = expiry === this.expiry;
          return option;
        }));
      }
      this._renderSharedOptionChain(payload);
      this._renderAnalysis(payload.analysis || {});
      this._syncSharedQuoteContext();
      if (status) {
        status.dataset.tone = 'live';
        status.textContent = payload.chain.rows && payload.chain.rows.length
          ? `${payload.provider} · ATM ${this._format(payload.chain.atm_strike, 2)}`
          : 'No option quotes available for this expiry.';
      }
    } catch (error) {
      if (window.dashboardInstrumentMode === 'commodity'
          && symbol === this.symbol && requestedExpiry === this.expiry) {
        const cached = this.latestChainPayload;
        const cachedMatchesRequest = cached
          && String(cached.symbol || '').toUpperCase() === symbol
          && Array.isArray(cached.chain?.rows) && cached.chain.rows.length > 0
          && (!requestedExpiry
            || this._normalizeExpiry(cached.expiry) === this._normalizeExpiry(requestedExpiry));
        if (status) {
          status.dataset.tone = cachedMatchesRequest ? 'stale' : 'error';
          const errorMessage = error.name === 'AbortError'
            ? 'Option-chain refresh timed out.'
            : error.message || 'Unable to load commodity option chain.';
          status.textContent = cachedMatchesRequest
            ? `Showing cached ${symbol} chain · refresh delayed`
            : errorMessage;
        }
        if (!cachedMatchesRequest) this._clearOptionChain();
        if (this.chainRetryTimer !== null) window.clearTimeout(this.chainRetryTimer);
        if (!this._isMarketClosed()) {
          this.chainRetryTimer = window.setTimeout(() => {
            this.chainRetryTimer = null;
            if (window.dashboardInstrumentMode === 'commodity' && symbol === this.symbol
                && requestedExpiry === this.expiry) this._refreshOptionChain(symbol);
          }, 2500);
        }
      }
    }
    finally {
      window.clearTimeout(timeout);
      this.chainLoads.delete(loadKey);
      this.chainLoading = this.chainLoads.size > 0;
    } })();
    this.chainLoads.set(loadKey, load);
    return load;
  }

  _formatExpiry(expiry) {
    const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(String(expiry || ''));
    return match ? `${match[1]}-${match[2][0]}${match[2].slice(1).toLowerCase()}-${match[3]}` : expiry;
  }

  // The futures picker now renders where the contract name used to sit
  // under the price. Option labels are composed contract-style strings;
  // once a live quote arrives, overwrite the selected option's label with
  // the broker's exact Contract symbol (e.g. NATURALGAS24NOV26FUT).
  _syncContractLabel(quote) {
    const picker = document.getElementById('commodity-futures-expiry');
    if (!picker || !quote || !quote.Contract) return;
    const selected = Array.from(picker.options).find((option) =>
      this._normalizeExpiry(option.value) === this._normalizeExpiry(quote.Expiry));
    if (selected) selected.textContent = quote.Contract;
  }

  // Contract-style label for the futures picker (e.g. NATURALGAS24NOV26FUT)
  // — the picker now sits where the contract name used to render under the
  // price, so its options read like broker contract symbols.
  _formatFutureContractLabel(item) {
    const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(this._normalizeExpiry(item.expiry));
    if (!match) return this._formatExpiry(item.expiry);
    return `${this.symbol}${match[1]}${match[2]}${match[3].slice(2)}FUT`;
  }

  _renderFiveMinuteContext(context) {
    const pending = context && context.window_minutes
      ? `Waiting for ${Math.max(1, 5 - context.window_minutes)}m more`
      : 'Collecting 5m baseline';
    if (!context || !context.available) {
      this._setText('commodity-price-change-5m', pending);
      this._setText('commodity-price-oi-change-5m', pending);
      this._setText('commodity-price-volume-change-5m', pending);
      return;
    }
    const signed = (value, digits = 0) => {
      const number = Number(value);
      return Number.isFinite(number)
        ? `${number > 0 ? '+' : ''}${this._format(number, digits)}`
        : 'Unavailable';
    };
    const priceChange = Number(context.price_change);
    const pricePct = Number(context.price_change_pct);
    this._setText(
      'commodity-price-change-5m',
      Number.isFinite(priceChange) && Number.isFinite(pricePct)
        ? `${signed(priceChange, 2)} (${signed(pricePct, 2)}%)`
        : 'Unavailable'
    );
    this._setText('commodity-price-oi-change-5m', signed(context.oi_change));
    this._setText(
      'commodity-price-volume-change-5m',
      context.volume_change == null ? 'Unavailable' : `+${fmtCrLK(context.volume_change)}`
    );
  }

  _renderSharedMarketPulse(data = this._toSharedDashboardData()) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    if (typeof isCardClickPending === 'function' && isCardClickPending('greeksMoneyness')) return;
    const host = document.getElementById('commodity-market-pulse-shared');
    const chainView = typeof app !== 'undefined' && app.chain;
    if (!host || !chainView || typeof chainView.buildGreeksMoneynessHtml !== 'function') return;
    const existingGreeks = host.querySelector('#sec-greeks-moneyness');
    if (existingGreeks) {
      if (host.closest?.('[hidden]')) return;
      if (typeof chainView.patchGreeksMoneynessSummary === 'function') {
        chainView.patchGreeksMoneynessSummary(data, host);
      }
      if (window.updateGreeksMoneynessChart) {
        window.updateGreeksMoneynessChart(data);
      }
      return;
    }
    host.innerHTML = chainView.buildGreeksMoneynessHtml(data);
    const refreshedGreeks = host.querySelector('#sec-greeks-moneyness');
    if (typeof bindCardClickGuard === 'function' && refreshedGreeks) {
      bindCardClickGuard(refreshedGreeks, 'greeksMoneyness');
    }
    if (window.updateGreeksMoneynessChart) {
      window.updateGreeksMoneynessChart(data);
    }
  }

  _renderSharedOptionChain(payload = this.latestChainPayload) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const host = document.getElementById('commodity-chain-shared');
    const chainView = typeof app !== 'undefined' && app.chain;
    if (!host || !chainView || typeof chainView.buildChainSummaryHtml !== 'function') return;
    const data = this._projectSharedData(this._toSharedDashboardData());
    this._renderSharedMarketPulse(data);
    // Keep one physical #option-chain-table mounted inside the modal while open;
    // patch its rows in place through the shared _rerenderChainPanels path.
    if (host.querySelector('#chain-summary-card') && typeof chainView._rerenderChainPanels === 'function') {
      this._ensureAnalyticsWorkspaces(data);
      return;
    }
    const template = document.createElement('template');
    template.innerHTML = chainView.buildChainSummaryHtml(data).trim();
    const modal = document.getElementById('option-chain-modal');
    const modalTable = modal?.classList.contains('open')
      ? document.querySelector('#option-chain-modal-body #option-chain-table')
      : null;
    if (modalTable) {
      const freshTable = template.content.querySelector('#option-chain-table');
      if (freshTable) {
        if (typeof _patchExpandedLedgerRows === 'function') {
          _patchExpandedLedgerRows(modalTable, freshTable);
        }
        freshTable.remove();
      }
    }
    host.replaceChildren(template.content);
    this._ensureAnalyticsWorkspaces(data);
  }

  _renderAnalysis(analysis) {
    this.latestAnalysis = analysis || {};
    const sharedData = this._projectSharedData(this._toSharedDashboardData());
    this._renderSharedMarketPulse(sharedData);
    const chainView = typeof app !== 'undefined' && app.chain;
    const dashboard = document.getElementById('dashboard');
    if (dashboard && !dashboard.querySelector('#workspace-advanced')) {
      this.renderDashboard();
      return;
    }
    const decision = document.getElementById('sec-decision');
    if (decision && chainView && typeof chainView.refreshDecisionBoxGuarded === 'function') {
      chainView.refreshDecisionBoxGuarded(sharedData);
    } else {
      this.renderDashboard();
      return;
    }
    this._ensureAnalyticsWorkspaces(sharedData);
  }

  _toSharedDashboardData() {
    const optionsUnavailable = !!this.latestAnalysis?.optionsUnavailable;
    const quoted = this.latestQuote || {};
    const quote = this._quoteMatchesSelectedSymbol(quoted) ? quoted : {};
    const chainPayload = this.latestChainPayload || {};
    const payloadSymbol = String(
      chainPayload.symbol
      || chainPayload.chain?.symbol
      || chainPayload.chain?.underlying
      || ''
    ).trim().toUpperCase();
    const payload = payloadSymbol && payloadSymbol === this.symbol
      ? chainPayload
      : {};
    const rawChain = payload.chain || {};
    const analysis = this.latestAnalysis || {};
    const rowsByStrike = new Map();
    // Stateless sanity bound: an option premium can never exceed the
    // underlying (CE) or its own strike (PE). Angel's batch feed can key
    // a foreign FUTURES row (~143k) under an option token — that can
    // never be a real premium, so reject it even with no baseline.
    const spotBound = Number(this.latestQuote && this.latestQuote.LTP)
      || Number((payload.chain || {}).spot) || 0;
    const optionLegs = typeof normalizeOptionChainRows === 'function'
      ? normalizeOptionChainRows(rawChain.rows)
      : (Array.isArray(rawChain.rows) ? rawChain.rows : []);
    optionLegs.forEach((contract) => {
      const row = rowsByStrike.get(Number(contract.strike)) || {
        strike: Number(contract.strike), ceOI: 0, peOI: 0,
        ceLTP: null, peLTP: null, ceVol: 0, peVol: 0,
        ceIV: null, peIV: null, ceChgOI: null, peChgOI: null,
        ceChg: null, peChg: null, ceCapitalFlow: null, peCapitalFlow: null,
        cePremiumLocked: null, pePremiumLocked: null,
        ceVolChg: null, peVolChg: null,
      };
      const side = String(contract.type || '').toUpperCase() === 'CE' ? 'ce' : 'pe';
      row[`${side}OI`] = Number(contract.oi) || 0;
      const rawLtp = contract.ltp == null ? null : Number(contract.ltp);
      const premiumBound = side === 'ce'
        ? spotBound * 1.2
        : Number(contract.strike) * 1.2;
      const ltp = Number.isFinite(rawLtp) && rawLtp > 0
          && Number.isFinite(premiumBound) && premiumBound > 0
          && rawLtp > premiumBound
        ? null
        : rawLtp;
      row[`${side}LTP`] = ltp;
      const netChange = contract.net_change == null ? null : Number(contract.net_change);
      const percentChange = contract.pct_change == null ? null : Number(contract.pct_change);
      row[`${side}Chg`] = Number.isFinite(netChange) ? netChange : null;
      row[`${side}ChgPct`] = Number.isFinite(percentChange) ? percentChange : null;
      row[`${side}Vol`] = Number(contract.volume) || 0;
      const volChg = contract.volume_change == null ? null : Number(contract.volume_change);
      row[`${side}VolChg`] = Number.isFinite(volChg) ? volChg : null;
      row[`${side}IV`] = contract.iv == null ? null : Number(contract.iv);
      const oiChange = contract.oi_change == null ? null : Number(contract.oi_change);
      row[`${side}ChgOI`] = Number.isFinite(oiChange) ? oiChange : null;
      const backendRowSig = rawChain.row_signals && rawChain.row_signals[String(row.strike)];
      const explicitSig = backendRowSig && backendRowSig[`${side}Signal`];
      if (explicitSig) {
        row[`${side}Signal`] = explicitSig;
      } else if (Number.isFinite(oiChange) && Number.isFinite(netChange)) {
        row[`${side}Signal`] = (oiChange > 0 && netChange > 0) ? 'Buying BuildUp'
          : (oiChange > 0 && netChange < 0) ? 'Writing BuildUp'
          : (oiChange < 0 && netChange > 0) ? 'Short Covering'
          : (oiChange < 0 && netChange < 0) ? 'Long Unwinding'
          : '';
      }
      row[`${side}CapitalFlow`] = Number.isFinite(oiChange) && Number.isFinite(ltp)
        ? oiChange * ltp
        : null;
      row[`${side}PremiumLocked`] = Number.isFinite(Number(contract.oi))
        && Number.isFinite(ltp)
        ? Number(contract.oi) * ltp
        : null;
      const d = contract.depth && typeof contract.depth === 'object' ? contract.depth : null;
      if (d) {
        row[`${side}Bid`] = d.bidPrice ?? null;
        row[`${side}BidQty`] = d.bidQty ?? null;
        row[`${side}Ask`] = d.askPrice ?? null;
        row[`${side}AskQty`] = d.askQty ?? null;
        row[`${side}TotalBidQty`] = d.totalBidQty ?? null;
        row[`${side}TotalAskQty`] = d.totalAskQty ?? null;
        row[`${side}Depth`] = { buy: d.buy || [], sell: d.sell || [] };
      }
      rowsByStrike.set(row.strike, row);
    });
    const footprintScores = rawChain.footprint_scores && typeof rawChain.footprint_scores === 'object'
      ? rawChain.footprint_scores
      : {};
    const footprintFactors = rawChain.footprint_factors && typeof rawChain.footprint_factors === 'object'
      ? rawChain.footprint_factors
      : {};
    const rankedFootprintByStrike = new Map(
      (Array.isArray(rawChain.footprint_ranked) ? rawChain.footprint_ranked : [])
        .map(item => [Number(item.strike), Number(item.footprintScore)])
        .filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v))
    );
    const chain = Array.from(rowsByStrike.values()).sort((a, b) => a.strike - b.strike).map((row) => {
      const strikeKey = String(row.strike);
      const explicitScore = footprintScores[strikeKey];
      const fallbackScore = rankedFootprintByStrike.get(Number(row.strike));
      const footprintScore = explicitScore != null && Number.isFinite(Number(explicitScore))
        ? Number(explicitScore)
        : (fallbackScore != null ? fallbackScore : null);
      const factors = footprintFactors[strikeKey] && typeof footprintFactors[strikeKey] === 'object'
        ? footprintFactors[strikeKey]
        : null;
      return {
        ...row,
        footprintScore,
        ...(factors ? { footprintFactors: factors } : {}),
      };
    });
    const hasCeOiChangeData = chain.some(row => row.ceChgOI != null);
    const hasPeOiChangeData = chain.some(row => row.peChgOI != null);
    const totalCeOiChange = chain.reduce(
      (sum, row) => sum + (Number(row.ceChgOI) || 0), 0
    );
    const totalPeOiChange = chain.reduce(
      (sum, row) => sum + (Number(row.peChgOI) || 0), 0
    );
    const oiChgPCR = hasCeOiChangeData && hasPeOiChangeData
        && Number.isFinite(totalCeOiChange) && Number.isFinite(totalPeOiChange)
        && totalCeOiChange > 0
      ? totalPeOiChange / totalCeOiChange
      : undefined;
    const steps = chain.slice(1).map((row, index) => row.strike - chain[index].strike)
      .filter((step) => Number.isFinite(step) && step > 0);
    const bias = optionsUnavailable
      ? 'UNAVAILABLE'
      : ['BULLISH', 'BEARISH', 'NEUTRAL', 'WAIT'].includes(analysis.verdict)
        ? analysis.verdict : 'WAIT';
    const short = analysis.short_horizon || null;
    const contributors = (analysis.contributors || []).map((item) => ({
      ...item,
      weightedContribution: item.weightedContribution,
    }));
    const missingInputs = analysis.missing_inputs || [];
    const pcr = analysis.put_call_oi_ratio;
    const expiry = payload.expiry || quote.Expiry || '';
    const atmIV = rawChain.atm_iv == null || rawChain.atm_iv === ''
      ? null
      : Number(rawChain.atm_iv);
    const expiryParts = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(String(expiry).toUpperCase());
    const monthIndex = expiryParts
      ? ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'].indexOf(expiryParts[2])
      : -1;
    const today = new Date();
    const expiryUtc = monthIndex >= 0
      ? Date.UTC(Number(expiryParts[3]), monthIndex, Number(expiryParts[1]))
      : NaN;
    const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const dte = Number.isFinite(expiryUtc)
      ? Math.max(0, Math.ceil((expiryUtc - todayUtc) / 86400000)) : 0;
    const atmStrikeVal = Number(rawChain.atm_strike) || 0;
    const atmRow = chain.find((row) => row.atm || Number(row.strike) === atmStrikeVal)
      || (chain.length && Number.isFinite(spotBound) && spotBound > 0
        ? chain.reduce((best, row) => Math.abs(row.strike - spotBound) < Math.abs(best.strike - spotBound) ? row : best, chain[0])
        : null);
    const greeksList = Array.isArray(rawChain.greeks) ? rawChain.greeks : [];
    const atmGreek = greeksList.find((row) => Number(row.strike) === Number(atmRow?.strike ?? atmStrikeVal)) || null;
    const totalCeCapitalFlow = chain.reduce((sum, row) => sum + (Number(row.ceCapitalFlow) || 0), 0);
    const totalPeCapitalFlow = chain.reduce((sum, row) => sum + (Number(row.peCapitalFlow) || 0), 0);
    const hasCapitalFlow = chain.some((row) => row.ceCapitalFlow != null || row.peCapitalFlow != null);
    const netCapitalFlow = hasCapitalFlow ? (totalPeCapitalFlow - totalCeCapitalFlow) : null;
    const spotPctVal = Number(quote.PctChange);
    const priceChgPct = Number.isFinite(spotPctVal)
      ? spotPctVal
      : (Number.isFinite(Number(rawChain.future_change_pct)) ? Number(rawChain.future_change_pct) : 0);
    const priceVote = Math.abs(priceChgPct) >= 0.03 ? (priceChgPct > 0 ? 1 : -1) : 0;
    const capitalVote = netCapitalFlow != null && netCapitalFlow !== 0
      ? (netCapitalFlow > 0 ? 1 : -1) : 0;
    const lotSizeNum = Math.max(1, Number(rawChain.lot_size) || Number(quote.LotSize) || 1);
    const fallbackVolOiRatios = {};
    let totalVolScaled = 0;
    let totalOiAll = 0;
    let ceCapWall = 0, ceCapMax = 0, peCapWall = 0, peCapMax = 0;
    const capRows = [];
    let totalCapitalLocked = 0;
    chain.forEach((row) => {
      const ceOi = Number(row.ceOI) || 0;
      const peOi = Number(row.peOI) || 0;
      const ceVol = Number(row.ceVol) || 0;
      const peVol = Number(row.peVol) || 0;
      totalVolScaled += (ceVol + peVol) * lotSizeNum;
      totalOiAll += ceOi + peOi;
      fallbackVolOiRatios[String(row.strike)] = {
        ce: ceOi > 0 ? Number(((ceVol * lotSizeNum) / ceOi).toFixed(3)) : 0,
        pe: peOi > 0 ? Number(((peVol * lotSizeNum) / peOi).toFixed(3)) : 0,
        ce_vol: ceVol,
        pe_vol: peVol,
      };
      const ceLocked = Number(row.cePremiumLocked) || 0;
      const peLocked = Number(row.pePremiumLocked) || 0;
      if (ceLocked > ceCapMax) { ceCapMax = ceLocked; ceCapWall = Number(row.strike) || 0; }
      if (peLocked > peCapMax) { peCapMax = peLocked; peCapWall = Number(row.strike) || 0; }
      const strikeLocked = ceLocked + peLocked;
      if (strikeLocked > 0) {
        totalCapitalLocked += strikeLocked;
        capRows.push({ strike: Number(row.strike), capitalLocked: strikeLocked });
      }
    });
    capRows.sort((a, b) => b.capitalLocked - a.capitalLocked);
    const topCapStrikes = capRows.slice(0, 5);
    const topCapSum = topCapStrikes.reduce((sum, item) => sum + item.capitalLocked, 0);
    const fallbackCapConc = totalCapitalLocked > 0
      ? {
          topStrikes: topCapStrikes,
          topCapital: topCapSum,
          totalCapital: totalCapitalLocked,
          concentrationPct: Number(((topCapSum / totalCapitalLocked) * 100).toFixed(1)),
        }
      : {};
    const backendRegime = rawChain.market_regime && typeof rawChain.market_regime === 'object'
      ? rawChain.market_regime
      : null;
    const marketRegime = backendRegime && backendRegime.regime
      ? backendRegime
      : {
          regime: 'Indeterminate',
          confidence: 0,
          description: 'Reading market — waiting on futures OI baseline.',
          price_chg_pct: Number(priceChgPct.toFixed(3)),
          fut_oi_chg_pct: Number(rawChain.fut_oi_chg_pct) || 0,
        };
    const regimeVote = /Long Build-up|Short Covering/.test(marketRegime.regime)
      ? 1
      : /Short Build-up|Long Unwinding/.test(marketRegime.regime)
        ? -1
        : 0;
    const verdictVote = analysis.verdict === 'BULLISH' ? 1 : analysis.verdict === 'BEARISH' ? -1 : 0;
    const volumeRatio = totalOiAll > 0 ? Number((totalVolScaled / totalOiAll).toFixed(4)) : null;
    const volumeElevated = volumeRatio !== null && volumeRatio > 0.12;
    const confirmationStatus = (capitalVote && priceVote)
      ? (capitalVote === priceVote
          ? (verdictVote === priceVote ? `Confirmed ${priceVote > 0 ? 'Bullish' : 'Bearish'}` : 'Aligned')
          : 'Divergence')
      : (analysis.verdict === 'BULLISH' ? 'Bullish Evidence'
          : analysis.verdict === 'BEARISH' ? 'Bearish Evidence'
          : analysis.verdict === 'NEUTRAL' ? 'Conflict / Mixed'
          : 'Waiting for alignment');
    const backendConf = rawChain.capital_confirmation && typeof rawChain.capital_confirmation === 'object'
      ? rawChain.capital_confirmation
      : null;
    const capitalConfirmation = backendConf && backendConf.confirmation
      ? backendConf
      : {
          confirmation: confirmationStatus,
          capitalVote,
          regimeVote,
          priceVote,
          volumeElevated,
          volumeRatio,
        };
    const futuresSide = regimeVote > 0 ? 'Bullish' : regimeVote < 0 ? 'Bearish' : 'Neutral';
    const optionsSide = capitalVote > 0 ? 'Bullish' : capitalVote < 0 ? 'Bearish' : 'Neutral';
    const backendDiv = rawChain.futures_options_divergence && typeof rawChain.futures_options_divergence === 'object'
      ? rawChain.futures_options_divergence
      : null;
    const futuresOptionsDivergence = backendDiv && backendDiv.status
      ? backendDiv
      : {
          status: (futuresSide === 'Neutral' || optionsSide === 'Neutral')
            ? 'Insufficient Data'
            : (futuresSide === optionsSide ? 'Aligned' : `${futuresSide} Futures + ${optionsSide} Options`),
          futuresSide,
          optionsSide,
          description: analysis.reason || 'Regime or capital flow not established yet.',
        };
    const backendSmartMoney = rawChain.smart_money_summary && typeof rawChain.smart_money_summary === 'object'
      ? rawChain.smart_money_summary
      : null;
    const smartMoneySummary = backendSmartMoney && backendSmartMoney.bias
      ? backendSmartMoney
      : {
          bias: futuresSide,
          confidence: Number(marketRegime.confidence) || 0,
          regime: marketRegime.regime || 'Indeterminate',
          netCapitalFlow: netCapitalFlow ?? 0,
          capitalConfirms: (futuresSide === 'Neutral' || optionsSide === 'Neutral')
            ? null
            : futuresSide === optionsSide,
          futOiChgPct: Number(rawChain.fut_oi_chg_pct) || 0,
          summary: marketRegime.description || '',
        };
    const derivedAtmSkew = Number.isFinite(Number(rawChain.atm_skew))
      ? Number(rawChain.atm_skew)
      : (atmRow && Number.isFinite(Number(atmRow.ceIV)) && Number.isFinite(Number(atmRow.peIV))
          ? Number((Number(atmRow.peIV) - Number(atmRow.ceIV)).toFixed(2))
          : undefined);
    const spotNum = Number(quote.LTP) || Number(rawChain.spot) || 0;
    const atmNum = atmStrikeVal || (atmRow ? Number(atmRow.strike) : 0);
    const stepNum = Number(rawChain.strike_step) || Math.min(...steps, 200);
    const chainByStrike = new Map(chain.map(r => [Number(r.strike), r]));
    const legLtp = (type, strikeVal) => {
      const row = chainByStrike.get(Number(strikeVal));
      if (!row) return 0;
      return Number(type === 'CE' ? row.ceLTP : row.peLTP) || 0;
    };
    const buildFallbackStrategies = () => {
      if (!chain.length || !atmNum || !stepNum) return [];
      const mkLeg = (type, strikeVal, action) => ({
        type, strike: strikeVal, action, lots: 1, ltp: legLtp(type, strikeVal), expiry,
      });
      const creditOf = (legs) => Number(legs.reduce((sum, l) => sum + (l.action === 'SELL' ? l.ltp : -l.ltp), 0).toFixed(2));
      const straddleLegs = [mkLeg('CE', atmNum, 'SELL'), mkLeg('PE', atmNum, 'SELL')];
      const straddleCred = creditOf(straddleLegs);
      const icLegs = [
        mkLeg('PE', atmNum - 2 * stepNum, 'BUY'),
        mkLeg('PE', atmNum - stepNum, 'SELL'),
        mkLeg('CE', atmNum + stepNum, 'SELL'),
        mkLeg('CE', atmNum + 2 * stepNum, 'BUY'),
      ];
      const icCred = creditOf(icLegs);
      const icLoss = Number((stepNum - icCred).toFixed(2));
      const bullLegs = [mkLeg('CE', atmNum, 'BUY'), mkLeg('CE', atmNum + stepNum, 'SELL')];
      const bullDeb = Number((-creditOf(bullLegs)).toFixed(2));
      const bullProf = Number((stepNum - bullDeb).toFixed(2));
      const bearShortStrike = chainByStrike.has(atmNum + 2 * stepNum) ? atmNum + stepNum : atmNum;
      const bearLongStrike = bearShortStrike + stepNum;
      const bearLegs = [mkLeg('CE', bearShortStrike, 'SELL'), mkLeg('CE', bearLongStrike, 'BUY')];
      const bearCred = creditOf(bearLegs);
      const bearLoss = Number((stepNum - bearCred).toFixed(2));
      const out = [
        {
          name: 'Iron Condor',
          grade: 'B',
          rationale: `Range strategy around ATM ${atmNum} (±${stepNum} short / ±${2 * stepNum} wings). Net credit ₹${icCred.toFixed(0)}.`,
          legs: icLegs,
          netCredit: icCred,
          maxProfit: `₹${icCred.toFixed(0)}`,
          maxLoss: `₹${icLoss.toFixed(0)}`,
          breakevens: [Math.round(atmNum - stepNum - icCred), Math.round(atmNum + stepNum + icCred)],
        },
        {
          name: 'Short Straddle',
          grade: 'B',
          rationale: `ATM ${atmNum} CE + PE short straddle collecting ₹${straddleCred.toFixed(0)} per unit.`,
          legs: straddleLegs,
          netCredit: straddleCred,
          maxProfit: `₹${straddleCred.toFixed(0)}`,
          maxLoss: 'Unlimited',
          breakevens: [Math.round(atmNum - straddleCred), Math.round(atmNum + straddleCred)],
        },
        {
          name: 'Bull Call Spread',
          grade: bias === 'BULLISH' ? 'A' : 'B',
          rationale: `Defined-risk bullish debit spread (${atmNum} / ${atmNum + stepNum} CE). Net debit ₹${bullDeb.toFixed(0)}, max profit ₹${bullProf.toFixed(0)}.`,
          legs: bullLegs,
          netCredit: -bullDeb,
          maxProfit: `₹${bullProf.toFixed(0)}`,
          maxLoss: `₹${bullDeb.toFixed(0)}`,
          breakevens: [Math.round(atmNum + bullDeb)],
        },
        {
          name: 'Bear Call Spread',
          grade: bias === 'BEARISH' ? 'A' : 'B',
          rationale: `Defined-risk bearish credit spread (${bearShortStrike} / ${bearLongStrike} CE). Net credit ₹${bearCred.toFixed(0)}, max loss ₹${bearLoss.toFixed(0)}.`,
          legs: bearLegs,
          netCredit: bearCred,
          maxProfit: `₹${bearCred.toFixed(0)}`,
          maxLoss: `₹${bearLoss.toFixed(0)}`,
          breakevens: [Math.round(bearShortStrike + bearCred)],
        },
      ];
      if (bias === 'BULLISH') return [out[2], out[0], out[1], out[3]];
      if (bias === 'BEARISH') return [out[3], out[0], out[1], out[2]];
      return out;
    };
    const resolvedStrategies = Array.isArray(rawChain.strategies) && rawChain.strategies.length
      ? rawChain.strategies
      : buildFallbackStrategies();
    const resolvedSuggestedStrategy = String(
      rawChain.suggested_strategy || (resolvedStrategies[0] && resolvedStrategies[0].name) || ''
    );
    const resolvedAutoStrategy = (rawChain.auto_strategy && typeof rawChain.auto_strategy === 'object' && Object.keys(rawChain.auto_strategy).length)
      ? rawChain.auto_strategy
      : (resolvedStrategies[0]
          ? {
              name: resolvedStrategies[0].name,
              legs: resolvedStrategies[0].legs || [],
              netPremium: resolvedStrategies[0].netCredit ?? null,
              expiry,
              dte,
              lotSize: lotSizeNum,
            }
          : {});
    const backendSignals = Array.isArray(analysis.active_signals) && analysis.active_signals.length
      ? analysis.active_signals
      : (Array.isArray(rawChain.active_signals) ? rawChain.active_signals : []);
    const signalObservedAt = payload.captured_at || payload.fetched_at || new Date().toISOString();
    const resolvedActiveSignals = [];
    const seenSignalKeys = new Set();
    const pushSignal = (id, text, severity = 'info') => {
      const key = String(id || text || '').trim().toLowerCase();
      if (!key || !text || seenSignalKeys.has(key)) return;
      seenSignalKeys.add(key);
      resolvedActiveSignals.push({
        id: id || key,
        text: String(text),
        severity: ['warn', 'ok', 'info'].includes(severity) ? severity : 'info',
        observedAt: signalObservedAt,
      });
    };
    backendSignals.forEach((sig) => {
      if (sig && sig.text) {
        pushSignal(sig.id || sig.text, sig.text, sig.severity || 'info');
      }
    });
    if (!resolvedActiveSignals.length && chain.length) {
      if (marketRegime.regime && marketRegime.regime !== 'Indeterminate') {
        const regSev = /Long Build-up|Short Covering/.test(marketRegime.regime)
          ? 'ok'
          : /Short Build-up|Long Unwinding/.test(marketRegime.regime)
            ? 'warn' : 'info';
        pushSignal(`regime:${marketRegime.regime.toLowerCase()}`, `Futures regime: ${marketRegime.regime}`, regSev);
      }
      if (pcr != null && Number.isFinite(Number(pcr))) {
        const pcrNum = Number(pcr);
        pushSignal(
          'pcr:summary',
          pcrNum >= 1.2 ? `PCR ${pcrNum.toFixed(2)} — Put-heavy OI positioning`
            : pcrNum <= 0.8 ? `PCR ${pcrNum.toFixed(2)} — Call-heavy OI positioning`
            : `PCR ${pcrNum.toFixed(2)} — Balanced option OI`,
          pcrNum >= 1.2 ? 'ok' : pcrNum <= 0.8 ? 'warn' : 'info'
        );
      }
      const hasDivergence = Boolean(
        futuresOptionsDivergence.status
        && !['Aligned', 'Insufficient Data'].includes(futuresOptionsDivergence.status)
      );
      if (hasDivergence) {
        pushSignal(`div:${futuresOptionsDivergence.status.toLowerCase()}`, `Capital Flow diverges: ${futuresOptionsDivergence.status}`, 'warn');
      } else if (capitalConfirmation.confirmation && capitalConfirmation.confirmation !== 'Waiting for alignment') {
        pushSignal(
          `cap:${capitalConfirmation.confirmation.toLowerCase()}`,
          `Capital Flow: ${capitalConfirmation.confirmation}`,
          /Divergence|Conflict/i.test(capitalConfirmation.confirmation)
            ? 'warn'
            : /Confirmed|Aligned/i.test(capitalConfirmation.confirmation) ? 'ok' : 'info'
        );
      }
      const nearRows = chain.slice().sort((a, b) => Math.abs(a.strike - atmNum) - Math.abs(b.strike - atmNum)).slice(0, 4);
      let strikeCount = 0;
      nearRows.forEach((r) => {
        if (strikeCount < 4 && r.ceSignal) {
          const ceSev = /Writing|Long Unwind/i.test(r.ceSignal) ? 'warn' : 'ok';
          pushSignal(`ce:${r.strike}:${r.ceSignal}`, `Strike ${r.strike} CE ${r.ceSignal}`, ceSev);
          strikeCount += 1;
        }
        if (strikeCount < 4 && r.peSignal) {
          const peSev = /Writing|Long Unwind/i.test(r.peSignal) ? 'ok' : 'warn';
          pushSignal(`pe:${r.strike}:${r.peSignal}`, `Strike ${r.strike} PE ${r.peSignal}`, peSev);
          strikeCount += 1;
        }
      });
    }
    const confNum = Number(analysis.confidence) || 0;
    const conflictFlag = analysis.verdict === 'NEUTRAL' || Boolean(analysis.momentum_conflict);
    const requiredMissing = missingInputs.some((key) => key === 'pcr' || key === 'futures')
      || analysis.verdict === 'WAIT';
    const autoLegs = Array.isArray(resolvedAutoStrategy?.legs) ? resolvedAutoStrategy.legs : [];
    const hasPriceableLegs = autoLegs.length > 0 && autoLegs.every((leg) => {
      const strikeNum = Number(leg?.strike);
      if (!Number.isFinite(strikeNum) || strikeNum <= 0) return false;
      const sideKey = String(leg?.type || '').toUpperCase() === 'PE' ? 'pe' : 'ce';
      const row = chainByStrike.get(strikeNum);
      const ltpVal = Number(leg?.ltp) > 0 ? Number(leg.ltp) : Number(row?.[`${sideKey}LTP`]);
      return Number.isFinite(ltpVal) && ltpVal > 0;
    });
    const quoteBlockers = [];
    if (hasPriceableLegs) {
      autoLegs.forEach((leg) => {
        const strikeNum = Number(leg?.strike);
        const side = String(leg?.type || '').toUpperCase() === 'PE' ? 'PE' : 'CE';
        const sideKey = side.toLowerCase();
        const row = chainByStrike.get(strikeNum);
        const bid = row?.[`${sideKey}Bid`];
        const ask = row?.[`${sideKey}Ask`];
        if (bid != null && ask != null && Number(bid) > 0 && Number(ask) >= Number(bid)) {
          const spreadPct = ((Number(ask) - Number(bid)) / ((Number(ask) + Number(bid)) / 2)) * 100;
          if (spreadPct > 10.0) {
            quoteBlockers.push(`${side} ${strikeNum}: spread ${spreadPct.toFixed(2)}%`);
          }
        }
      });
    }
    const isDirectional = (bias === 'BULLISH' || bias === 'BEARISH') && !optionsUnavailable;
    const executionEligible = isDirectional && !requiredMissing && !conflictFlag
      && confNum >= 40 && hasPriceableLegs && quoteBlockers.length === 0;
    let tradeability = 'NO_TRADE';
    let tradeabilityReason = analysis.reason || 'Waiting for commodity option-chain evidence.';
    let action = 'Wait — insufficient directional edge';
    let strategyCaution = '';
    if (optionsUnavailable) {
      tradeabilityReason = `Options are not listed for ${this.symbol}.`;
      action = 'Wait — options unavailable';
      strategyCaution = tradeabilityReason;
    } else if (requiredMissing) {
      tradeabilityReason = analysis.reason || 'Required decision evidence is missing.';
      strategyCaution = tradeabilityReason;
    } else if (conflictFlag) {
      tradeabilityReason = analysis.reason || 'Sub-signals are split.';
      strategyCaution = tradeabilityReason;
    } else if (confNum < 40) {
      tradeabilityReason = `Confidence ${confNum}% below 40% execution threshold.`;
      strategyCaution = tradeabilityReason;
    } else if (!hasPriceableLegs) {
      tradeabilityReason = 'No priceable option strategy legs available.';
      strategyCaution = tradeabilityReason;
    } else if (quoteBlockers.length) {
      tradeabilityReason = `Readiness checks incomplete: ${quoteBlockers.join('; ')}`;
      strategyCaution = quoteBlockers.join(' · ');
    } else {
      tradeability = 'CONDITIONAL';
      tradeabilityReason = 'Complete the per-trade risk plan before entry';
      action = resolvedSuggestedStrategy ? `${resolvedSuggestedStrategy} (${bias})` : `${bias} setup`;
      strategyCaution = tradeabilityReason;
    }
    const readinessGates = [
      { key: 'risk_invalidation', label: 'Invalidation point', passed: false, available: false, detail: 'Define what invalidates the setup.' },
      { key: 'risk_position_size', label: 'Position size', passed: false, available: false, detail: 'Set position size within your risk limit.' },
      { key: 'risk_maximum_loss', label: 'Maximum loss', passed: false, available: false, detail: 'Set the maximum acceptable loss.' },
      { key: 'risk_exit_plan', label: 'Exit plan', passed: false, available: false, detail: 'Define stop, profit-taking, and time-based exit.' },
    ];
    const data = {
      instrumentMode: 'commodity',
      marketSession: this.getEffectiveMarketSession(),
      symbol: this.symbol,
      symbolName: this.symbol,
      instrument: 'MCX_FUT',
      futureExpiry: this.futureExpiry,
      futureContract: quote.Contract || '',
      futureDepth: quote.Depth || null,
      futureDepthReceivedAt: quote.DepthReceivedAt || null,
      futureDepthSource: quote.DepthSource || '',
      syntheticFuture: rawChain.synthetic_future != null && Number.isFinite(Number(rawChain.synthetic_future))
        ? Number(rawChain.synthetic_future)
        : undefined,
      syntheticBasis: rawChain.synthetic_basis != null && Number.isFinite(Number(rawChain.synthetic_basis))
        ? Number(rawChain.synthetic_basis)
        : undefined,
      syntheticFutureDetails: rawChain.synthetic_future_details && typeof rawChain.synthetic_future_details === 'object'
        ? rawChain.synthetic_future_details
        : null,
      capitalFlowBaseline: rawChain.flow_baseline || '',
      capitalFlowBaselineStatus: rawChain.flow_baseline_status || 'pending',
      spot: Number(quote.LTP) || Number(rawChain.spot) || 0,
      spotChange: Number(quote.Change) || 0,
      spotChgPct: Number(quote.PctChange) || 0,
      // Exact futures-session OHLC + volume/OI — lets the mini chart show
      // the same values the stats card does instead of deriving approximations.
      dayOpen: quote.Open ?? null,
      dayHigh: quote.High ?? null,
      dayLow: quote.Low ?? null,
      quoteVolume: quote.Volume ?? null,
      quoteOI: quote.OI ?? null,
      quoteAvailable: !!this.latestQuote,
      quoteError: this.latestQuoteError,
      quoteProvider: this.latestProvider,
      quoteUpdatedAt: (() => {
        const ts = this.lastLiveQuoteAt || this.quoteCache.get(this.symbol)?.receivedAt;
        return ts
          ? new Date(ts).toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit',
          })
          : '';
      })(),
      allIndices: Array.isArray(window.AppState?.wsState?.allIndices)
        ? window.AppState.wsState.allIndices : [],
      dataSources: Array.isArray(window.AppState?.wsState?.dataSources)
        ? window.AppState.wsState.dataSources : [],
      dataSource: window.AppState?.wsState?.dataSource || this.latestProvider || '',
      expiry,
      dte,
      lotSize: (() => {
        const resolved = Number(rawChain.lot_size) || Number(quote.LotSize) || undefined;
        if (this.symbol && resolved && typeof window.ptSetAuthoritativeLotSize === 'function') {
          window.ptSetAuthoritativeLotSize(this.symbol, resolved);
        }
        return resolved;
      })(),
      atm: atmNum,
      strikeStep: stepNum,
      step: stepNum,
      ctx: {
        spot: spotNum,
        atm: atmNum,
        baseIv: Number.isFinite(atmIV) ? atmIV : 15,
      },
      strategies: resolvedStrategies,
      fiiDiiSentiment: {},
      fiiDiiBias: {},
      chain,
      totalPCR: undefined,
      oiChgPCR,
      callPremium: atmRow?.ceLTP ?? undefined,
      putPremium: atmRow?.peLTP ?? undefined,
      greeks: greeksList,
      atmIV: Number.isFinite(atmIV) ? atmIV : undefined,
      atmCeIV: rawChain.iv_skew_metrics?.atmCeIv ?? (atmRow && Number.isFinite(Number(atmRow.ceIV)) ? Number(atmRow.ceIV) : undefined),
      atmPeIV: rawChain.iv_skew_metrics?.atmPeIv ?? (atmRow && Number.isFinite(Number(atmRow.peIV)) ? Number(atmRow.peIV) : undefined),
      atmSkew: derivedAtmSkew,
      ivSkewMetrics: rawChain.iv_skew_metrics && typeof rawChain.iv_skew_metrics === 'object'
        ? rawChain.iv_skew_metrics
        : {
            atmCeIv: atmRow && Number.isFinite(Number(atmRow.ceIV)) ? Number(atmRow.ceIV) : null,
            atmPeIv: atmRow && Number.isFinite(Number(atmRow.peIV)) ? Number(atmRow.peIV) : null,
            atmIvSkew: derivedAtmSkew ?? null,
            otmPutIv25d: null,
            otmCallIv25d: null,
            wingSkew25d: null,
            smileSlope: null,
            skewRegime: 'Unavailable',
          },
      ivTermStructure: Array.isArray(rawChain.iv_term_structure) ? rawChain.iv_term_structure : [],
      impliedDistribution: rawChain.implied_distribution && rawChain.implied_distribution.available
        ? rawChain.implied_distribution
        : null,
      microstructure: rawChain.microstructure && rawChain.microstructure.available
        ? rawChain.microstructure
        : null,
      roundNumberAnchors: rawChain.round_number_anchors && rawChain.round_number_anchors.available
        ? rawChain.round_number_anchors
        : null,
      higherOrderGreeks: rawChain.higher_order_greeks && rawChain.higher_order_greeks.available
        ? rawChain.higher_order_greeks
        : null,
      sviFit: rawChain.svi_fit && rawChain.svi_fit.available
        ? rawChain.svi_fit
        : null,
      varSwapStrip: rawChain.var_swap_strip && rawChain.var_swap_strip.available
        ? rawChain.var_swap_strip
        : null,
      roughVol: rawChain.rough_vol && rawChain.rough_vol.available
        ? rawChain.rough_vol
        : null,
      marginReliefWings: rawChain.margin_relief_wings && rawChain.margin_relief_wings.available
        ? rawChain.margin_relief_wings
        : null,
      tickFriction: rawChain.tick_friction && rawChain.tick_friction.available
        ? rawChain.tick_friction
        : null,
      straddle: (atmRow && Number.isFinite(Number(atmRow.ceLTP)) && Number.isFinite(Number(atmRow.peLTP)))
        ? Number((Number(atmRow.ceLTP) + Number(atmRow.peLTP)).toFixed(2))
        : undefined,
      atmDelta: atmGreek?.cDelta ?? undefined,
      atmGamma: atmGreek?.cGamma ?? undefined,
      atmTheta: atmGreek?.cTheta ?? undefined,
      atmVega: atmGreek?.cVega ?? undefined,
      netCapitalFlow: netCapitalFlow ?? undefined,
      volOiRatios: (rawChain.vol_oi_ratios && Object.keys(rawChain.vol_oi_ratios).length)
        ? rawChain.vol_oi_ratios
        : fallbackVolOiRatios,
      footprintRanked: Array.isArray(rawChain.footprint_ranked) ? rawChain.footprint_ranked : [],
      capitalConcentration: (rawChain.capital_concentration && Array.isArray(rawChain.capital_concentration.topStrikes) && rawChain.capital_concentration.topStrikes.length)
        ? rawChain.capital_concentration
        : fallbackCapConc,
      capitalCeWallStrike: Number(rawChain.capital_ce_wall_strike) || ceCapWall,
      capitalPeWallStrike: Number(rawChain.capital_pe_wall_strike) || peCapWall,
      futOi: rawChain.fut_oi ?? quote.OI ?? undefined,
      futOiChg: rawChain.fut_oi_chg ?? undefined,
      futOiChgPct: rawChain.fut_oi_chg_pct ?? undefined,
      marketRegime,
      smartMoneySummary,
      capitalConfirmation,
      futuresOptionsDivergence,
      oiVelocity: Array.isArray(rawChain.oi_velocity) ? rawChain.oi_velocity : [],
      compositeBias: bias,
      optionsUnavailable,
      maxPain: analysis.visible_window_max_pain,
      maxPainDetails: analysis.visible_window_max_pain_details || null,
      ceWall: analysis.call_oi_wall,
      peWall: analysis.put_oi_wall,
      risk: {
        tradeGrade: 'Not rated',
        ivRegime: Number.isFinite(atmIV) ? `${atmIV.toFixed(2)}%` : 'Unavailable',
        trapWarn: 'none',
      },
      decision: {
        bias,
        unavailableReason: optionsUnavailable
          ? `Options are not listed for ${this.symbol}.`
          : '',
        biasStrength: analysis.bias_strength || '',
        confidence: Number(analysis.confidence) || 0,
        evidenceCoverage: Number(analysis.evidence_coverage) || 0,
        contributors,
        missingInputs,
        degraded: requiredMissing,
        conflictFlag,
        action,
        actionNote: '',
        tradeability,
        tradeabilityReason,
        strategyCaution,
        suggestedStrategy: resolvedSuggestedStrategy,
        autoStrategy: resolvedAutoStrategy,
        executionEligible,
        executeRecommended: false,
        confirmationLevels: {
          atm: atmNum || null,
          aboveResistance: analysis.call_oi_wall ?? null,
          belowSupport: analysis.put_oi_wall ?? null,
        },
        readinessGates,
        verdicts: {
          pcr: pcr == null ? '—' : `${pcr} — Put / call open interest`,
          vix: 'Unavailable — not applicable to MCX contracts',
          atmIV: Number.isFinite(atmIV) ? `${atmIV.toFixed(2)}%` : undefined,
        },
        activeSignals: resolvedActiveSignals,
        shortHorizon: short ? {
          horizon: short.horizon || '5–15m',
          direction: short.direction || 'NEUTRAL',
          state: short.state || 'NEUTRAL',
          probability: short.probability,
          probabilityCalibrated: Boolean(short.probabilityCalibrated),
          score: short.score,
          price: short.price || {},
          oi: short.oi || {},
          futures: short.futures || {},
          compression: short.compression || {},
          ...(short.oscillatingRange ? { oscillatingRange: short.oscillatingRange } : {}),
          evidence: Array.isArray(short.evidence) ? short.evidence : [],
        } : null,
      },
    };
    if (typeof computeRangeChainTotals === 'function') {
      data.totalPCR = computeRangeChainTotals(getFilteredChain(data)).pcr;
    }
    if (rawChain.pcr_contrarian) {
      data.pcrContrarian = rawChain.pcr_contrarian;
    } else if (Number.isFinite(Number(data.totalPCR))) {
      const pcrVal = Number(data.totalPCR);
      data.pcrContrarian = pcrVal >= 1.65
        ? 'Overbought'
        : (pcrVal > 0 && pcrVal <= 0.50 ? 'Oversold' : 'Normal');
    } else {
      data.pcrContrarian = 'Normal';
    }
    if (data.decision && data.decision.verdicts) {
      data.decision.verdicts.pcrContrarian = data.pcrContrarian === 'Overbought'
        ? 'Overbought — stretched put-heavy sentiment (contrarian caution)'
        : data.pcrContrarian === 'Oversold'
          ? 'Oversold — stretched call-heavy sentiment (contrarian bounce watch)'
          : 'Normal';
    }
    if (typeof computeNetGEX === 'function' && typeof getVisibleRangeGreeks === 'function') {
      data.totalGEX = computeNetGEX(getVisibleRangeGreeks(data));
    }
    return data;
  }

  _ensureAnalyticsWorkspaces(data = this._toSharedDashboardData()) {
    const dashboard = document.getElementById('dashboard');
    const chainView = typeof app !== 'undefined' && app.chain;
    if (!dashboard || !chainView || typeof chainView.buildAnalyticsWorkspacesHtml !== 'function') return;
    const hasWorkspaces = Boolean(dashboard.querySelector('#workspace-advanced'));
    if (!hasWorkspaces) {
      const ui = typeof app !== 'undefined' && app.ui;
      const activeDest = ui?.dashboardDestination || document.body.dataset.dashboardDestination || 'home';
      const activeSeg = ui?.analyticsSegment || 'overview';
      const visibleWorkspaces = new Set(
        activeDest === 'analytics'
          ? (activeSeg && activeSeg !== 'overview'
            ? [activeSeg]
            : ['flow', 'institutional', 'advanced', 'validation'])
          : []
      );
      dashboard.insertAdjacentHTML(
        'beforeend',
        chainView.buildAnalyticsWorkspacesHtml(data, {
          includeOverview: true,
          activeAnalyticsSegment: activeSeg,
          visibleWorkspaces,
        }) + (document.getElementById('decision-risk-plan-dock') ? '' : '<div id="decision-risk-plan-dock"></div>')
      );
      if (typeof renderVelocity === 'function') renderVelocity(typeof _velWin !== 'undefined' ? _velWin : 5);
      if (typeof bindCardClickGuard === 'function') {
        bindCardClickGuard(document.getElementById('fiidii-summary-card'), 'fiiDiiSummary');
        bindCardClickGuard(document.getElementById('inst-activity-summary-card'), 'instActivity');
      }
      if (typeof simInit === 'function') simInit();
    } else {
      let simCard = document.getElementById('strategy-simulator-card');
      const advancedWorkspace = document.getElementById('workspace-advanced');
      if (!simCard && advancedWorkspace && typeof chainView.buildStrategySimulatorCardHtml === 'function') {
        const simCardHtml = chainView.buildStrategySimulatorCardHtml(data);
        if (simCardHtml) {
          advancedWorkspace.insertAdjacentHTML('beforeend', simCardHtml);
          simCard = document.getElementById('strategy-simulator-card');
          if (typeof simInit === 'function' && document.getElementById('sim-gex-canvas')) simInit();
        }
      }
      const hasStratsUi = Boolean(document.getElementById('sec-strats'));
      const wantsStratsUi = Array.isArray(data.strategies) && data.strategies.length > 0;
      const stratsSig = wantsStratsUi
        ? `${data.symbol || ''}:${data.expiry || ''}:${data.strategies.map((s) => {
          const pg = s.portfolioGreeks || {};
          return `${s.name || ''}:${pg.netDelta != null ? 1 : 0}:${pg.netDelta ?? ''}:${s.netCredit ?? ''}`;
        }).join('|')}`
        : '';
      const stratsChanged = simCard && (hasStratsUi !== wantsStratsUi || simCard.dataset.stratsSig !== stratsSig);
      if (simCard && stratsChanged && typeof chainView.buildStratSimulatorHtml === 'function') {
        const wasOpen = simCard.open;
        const headEl = simCard.querySelector('.card-head');
        if (headEl) {
          headEl.innerHTML = `<span class="ic">🧪</span>${wantsStratsUi ? 'Strategy Payoff &amp; ' : ''}Institutional F&amp;O Simulator<span class="fill"></span>`;
        }
        const bodyEl = simCard.querySelector('.detail-body');
        if (bodyEl) bodyEl.innerHTML = chainView.buildStratSimulatorHtml(data);
        simCard.dataset.stratsSig = stratsSig;
        simCard.open = wasOpen;
        if (wantsStratsUi && typeof renderStratPayoff === 'function') renderStratPayoff();
        if (typeof simInit === 'function' && document.getElementById('sim-gex-canvas')) simInit();
      }
      if (typeof chainView._rerenderChainPanels === 'function') {
        chainView._rerenderChainPanels();
      }
      if (wantsStratsUi && document.getElementById('strategy-simulator-card')?.open
          && typeof renderStratPayoff === 'function') {
        renderStratPayoff();
      }
    }
  }

  renderDashboard() {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const dashboard = document.getElementById('dashboard');
    const slot = document.getElementById('commodity-dashboard-slot');
    const chainView = typeof app !== 'undefined' && app.chain;
    if (!dashboard || !slot || !chainView) return;
    const legacyLoader = document.getElementById('loader');
    if (legacyLoader) legacyLoader.style.display = 'none';
    const data = this._projectSharedData(this._toSharedDashboardData());
    chainView.patchTopBarDte?.(data);
    chainView.patchTopBarSynSegment?.(data);
    const existingTopBar = dashboard.querySelector('#sec-topbar');
    const hasCommodityTopBar = existingTopBar?.classList.contains('commodity-topbar');
    const existingDecision = dashboard.querySelector('#sec-decision');
    const expiryPicker = document.getElementById('commodity-expiry');
    const expiryHolder = document.getElementById('commodity-expiry-holder');
    if (expiryPicker && expiryHolder && expiryPicker.parentNode !== expiryHolder) {
      expiryHolder.appendChild(expiryPicker);
    }
    const futureExpiryPicker = document.getElementById('commodity-futures-expiry');
    const futureExpiryHolder = document.getElementById('commodity-futures-expiry-holder');
    if (futureExpiryPicker && futureExpiryHolder
        && futureExpiryPicker.parentNode !== futureExpiryHolder) {
      futureExpiryHolder.appendChild(futureExpiryPicker);
    }
    const newsCard = document.querySelector('.commodity-news');
    const pricesContent = slot.querySelector('.commodity-prices-content');
    if (!hasCommodityTopBar && newsCard && pricesContent && !pricesContent.contains(newsCard)) {
      pricesContent.appendChild(newsCard);
    }
    dashboard.style.display = 'block';
    // Quote polling runs independently from option-chain polling. Keep the
    // live quote DOM while rebuilding the decision view so a chain update
    // cannot reset the displayed price to the template's placeholder.
    if (hasCommodityTopBar) {
      if (existingDecision && typeof chainView.refreshDecisionBoxGuarded === 'function') {
        chainView.refreshDecisionBoxGuarded(data);
      } else {
        const decisionParts = chainView.splitDecisionBoxHtml(chainView.renderDecisionBoxHtml(data));
        chainView.patchDecisionSupplementalDocks?.(decisionParts);
        if (existingDecision) {
          existingDecision.outerHTML = decisionParts.supportingHtml;
        }
        const engineCard = dashboard.querySelector('#decision-engine-card');
        if (engineCard && decisionParts.decisionEngineHtml) engineCard.outerHTML = decisionParts.decisionEngineHtml;
      }
      // The top-bar (and its broker picker) stays mounted across polls, so
      // push live provider statuses into it when the WS snapshot's
      // dataSources actually change — otherwise the picker keeps whatever
      // options the first render produced.
      if (data.dataSources !== this._lastDataSources
          && typeof chainView.patchDataSourcePicker === 'function') {
        this._lastDataSources = data.dataSources;
        chainView.patchDataSourcePicker(data);
      }
    } else {
      const decisionParts = chainView.splitDecisionBoxHtml(chainView.renderDecisionBoxHtml(data));
      dashboard.innerHTML = chainView.renderMarketHeaderHtml(data, data.compositeBias === 'BEARISH', decisionParts);
      chainView.renderMiniChartCanvas?.();
      this._lastDataSources = data.dataSources;
    }
    window.fnoHomeView?.sync(data);
    slot.hidden = false;
    const marketOverview = document.getElementById('commodity-market-overview-host');
    if (marketOverview && typeof chainView.buildMarketOverviewHtml === 'function') {
      marketOverview.innerHTML = chainView.buildMarketOverviewHtml(
        (typeof app !== 'undefined' && app.ui && app.ui.marketSegment) || '',
        { pulse: 'commodity-market-pulse-section', snapshot: 'commodity-option-chain' },
      );
    }
    dashboard.append(slot);
    this._ensureAnalyticsWorkspaces(data);
    // Keep #decision-detail-card docked outside #sec-decision so subsequent
    // refreshDecisionBoxGuarded() swaps never orphan or remove Suggested Strategy
    // and Active Signals when replacing #sec-decision.
    const decisionDetail = dashboard.querySelector('#sec-decision #decision-detail-card');
    const decisionDetailDock = document.getElementById('decision-detail-dock');
    if (decisionDetail && decisionDetailDock) {
      const oldDocked = decisionDetailDock.querySelector('#decision-detail-card');
      if (oldDocked) oldDocked.replaceWith(decisionDetail);
      else decisionDetailDock.prepend(decisionDetail);
    }
    const riskPlan = dashboard.querySelector('#sec-decision [data-risk-plan]');
    const riskPlanDock = document.getElementById('decision-risk-plan-dock');
    if (riskPlan && riskPlanDock) riskPlanDock.replaceChildren(riskPlan);
    window.ptPlaceDecisionRiskPlanForDestination?.();
    // The commodity quote is already displayed in the shared top bar. Keep
    // the full MCX stats source card inside its dashboard slot so it cannot
    // add an extra row above the shared decision panel.
    const priceCard = dashboard.querySelector('.commodity-price-card:not(#equity-momentum-stats)');
    const priceCardHome = slot.querySelector('.commodity-prices-content');
    if (priceCard && priceCardHome && !priceCardHome.contains(priceCard)) priceCardHome.prepend(priceCard);
    this.placeNewsCard(dashboard);
    this._placeInventoryOutlook();
    const expirySlot = document.getElementById('commodity-expiry-slot');
    if (expiryPicker && expirySlot) expirySlot.appendChild(expiryPicker);
    const futuresExpirySlot = document.getElementById('commodity-futures-expiry-slot');
    if (futureExpiryPicker && futuresExpirySlot) futuresExpirySlot.appendChild(futureExpiryPicker);
    this._renderSharedOptionChain(this.latestChainPayload);
    chainView._bindDecisionDetailGuard();
    const ui = typeof app !== 'undefined' && app.ui;
    if (ui && typeof ui.switchDashboardDestination === 'function') {
      const savedRestoring = ui._restoringUiState;
      ui._restoringUiState = true;
      try {
        ui.switchDashboardDestination(document.body.dataset.dashboardDestination || ui.dashboardDestination || 'home');
      } finally {
        ui._restoringUiState = savedRestoring;
      }
      if (typeof ui.restoreAfterInitialRender === 'function') {
        ui.restoreAfterInitialRender();
      }
    }
    this.refreshBenchmarks();
  }

  _placeInventoryOutlook() {
    const card = document.getElementById('commodity-inventory-outlook');
    if (!card) return;
    if (window.dashboardInstrumentMode !== 'commodity') {
      card.hidden = true;
      return;
    }
    const newsHeader = document.querySelector('.commodity-news .commodity-inventory-slot');
    if (newsHeader && card.parentElement !== newsHeader) newsHeader.appendChild(card);
  }

  _renderShortHorizon(shortHorizon) {
    const horizon = shortHorizon && typeof shortHorizon === 'object' ? shortHorizon : {};
    const direction = String(horizon.direction || 'NEUTRAL').toUpperCase();
    const insufficientHistory = !Array.isArray(horizon.evidence)
      || horizon.evidence.includes('Insufficient 1-minute history');
    const rawState = String(horizon.state || 'NEUTRAL').replaceAll('_', ' ');
    const state = insufficientHistory
      ? 'Insufficient history'
      : direction === 'NEUTRAL' && rawState === 'NEUTRAL'
        ? 'No strong pressure'
        : direction !== 'NEUTRAL' && rawState === 'NEUTRAL'
          ? 'Early directional lean'
        : rawState;
    const directionElement = document.getElementById('commodity-short-direction');
    if (directionElement) {
      directionElement.textContent = insufficientHistory ? 'WAIT' : direction;
      directionElement.dataset.direction = direction;
    }
    this._setText('commodity-short-state', state);
    const probability = Number(horizon.probability);
    this._setText(
      'commodity-short-probability',
      Number.isFinite(probability) && !insufficientHistory
        ? `${probability}%`
        : '—%'
    );
    const evidenceItems = Array.isArray(horizon.evidence) ? horizon.evidence : [];
    const hasUpEvidence = evidenceItems.some((item) => /upside|upward/i.test(item));
    const hasDownEvidence = evidenceItems.some((item) => /downside|downward/i.test(item));
    const evidence = insufficientHistory
      ? 'Collecting minute-by-minute futures history.'
      : direction === 'NEUTRAL' && hasUpEvidence && hasDownEvidence
        ? 'Mixed short-period signals; no clear directional edge.'
        : evidenceItems.join(' · ') || 'No strong short-period pressure.';
    this._setText('commodity-short-evidence', evidence);
  }

}

window.commodityPrices = new CommodityPricesView();
if (window.dashboardInstrumentMode === 'equity') {
  window.commodityPrices.startBenchmarkPolling(3000);
}
if (typeof window.setInterval === 'function') {
  window.commodityPrices.startNewsPolling();
}
