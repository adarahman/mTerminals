// ============================================================
// chain-template.js
// Phase 2 chain-view decomposition — see chain-view.js's header comment
// for the full split rationale and load-order requirement (this file
// must load after chain-view.js, and before dashboard.js).
//
// This file holds ChainView's pure HTML-template-building methods: given
// already-computed data, they return an HTML string and touch no DOM
// themselves (the callers in chain-renderer.js are the ones that write
// the returned string into the page). Moved verbatim from chain-views.js
// — see that file's git history / the master optimization prompt for the
// original combined source.
// ============================================================

  // Builds the <option> list for the top-bar symbol picker.
  //
  // d.fnoSymbols — { indices: [...], stocks: [...] } — is sent by the
  // backend (mTerminals_json.py -> smartapi_client.get_fno_underlyings())
  // and covers EVERY NSE/BSE underlying that currently has live F&O
  // contracts, not just the old 6-symbol COMMON_SYMBOLS shortlist. It's
  // only sent on a full snapshot (not every delta tick), so it's cached
  // on the instance the first time it's seen and reused after that.
  //
  // If the currently active symbol isn't in the cached list for some
  // reason (backend hasn't sent fnoSymbols yet, or --symbol was started
  // with something the ScripMaster doesn't recognize), it's prepended to
  // "Indices" so the dropdown always shows the true current value instead
  // of silently falling back to the first option.
ChainView.prototype.renderSymbolOptions = function(active, fnoSymbols, mode) {
    if (mode === 'currency') {
      return `<optgroup label="Currency">${CURRENCY_SYMBOLS.map(s =>
        `<option value="${s}"${s === active ? ' selected' : ''}>${s}</option>`
      ).join('')}</optgroup>`;
    }
    if (mode === 'commodity') {
      return `<optgroup label="Commodities">${COMMODITY_SYMBOLS.map(s =>
        `<option value="${s}"${s === active ? ' selected' : ''}>${s}</option>`
      ).join('')}</optgroup>`;
    }
    if (fnoSymbols && (fnoSymbols.indices || fnoSymbols.stocks)) {
      this._fnoSymbolsCache = fnoSymbols;
    }
    const universe = this._fnoSymbolsCache;

    if (!universe) {
      // Fallback while waiting on the first full snapshot: the old
      // hardcoded shortlist plus a manual "Other…" entry.
      const list = COMMON_SYMBOLS.includes(active) ? COMMON_SYMBOLS : [active, ...COMMON_SYMBOLS];
      return list.map(s=>`<option value="${s}"${s===active?' selected':''}>${s}</option>`).join('')
        + `<option value="__other__">Other…</option>`;
    }

    let indices = universe.indices || [];
    const stocks = universe.stocks || [];
    const subFilter = String(window.fnoSubFilter || 'all').toLowerCase();
    const opt = s => `<option value="${s}"${s===active?' selected':''}>${s}</option>`;
    if (subFilter === 'indices') {
      const inList = indices.includes(active);
      return `${!inList ? `<option value="${active}" selected hidden>${active}</option>` : ''}`
        + `<optgroup label="Indices">${indices.map(opt).join('')}</optgroup>`;
    }
    if (subFilter === 'stocks') {
      const inList = stocks.includes(active);
      return `${!inList ? `<option value="${active}" selected hidden>${active}</option>` : ''}`
        + `<optgroup label="Stocks">${stocks.map(opt).join('')}</optgroup>`;
    }
    if (!indices.includes(active) && !stocks.includes(active)) indices = [active, ...indices];

    return `<optgroup label="Indices">${indices.map(opt).join('')}</optgroup>`
      + `<optgroup label="Stocks">${stocks.map(opt).join('')}</optgroup>`
      + `<option value="__other__">Other…</option>`;
};

// DATA SOURCE options — the runtime market-data providers from the backend's
// d.dataSources [{id,label,status,active,capabilities,
// indicativePrice,indicativeAsOf}]. Each provider's spot indication and
// status are visible in the option text and tooltip; the active provider's
// status is also shown live by the separate status pill.
// The active one is pre-selected via the backend's `active` flag.
// Static mirror of PROVIDER_SPECS in src/brokers/provider_registry.py —
// used only until the first snapshot delivers live d.dataSources (the
// commodity view renders this picker before the equity WS snapshot
// arrives). Labels match the backend display names; status stays empty so
// options render with the neutral ⚪ marker rather than a fake state.
const DATA_SOURCE_FALLBACK = [
  { id: 'SMARTAPI', label: 'ANGEL ONE' },
  { id: 'UPSTOX',   label: 'UPSTOX' },
  { id: 'SHOONYA',  label: 'SHOONYA' },
  { id: 'KITE',     label: 'ZERODHA' },
  { id: 'BREEZE',   label: 'ICICI DIRECT' },
  { id: 'KOTAK',    label: 'KOTAK NEO' },
  { id: 'PAYTM',    label: 'PAYTM MONEY' },
  { id: 'GROWW',    label: 'GROWW' },
  { id: 'NSE_BSE',  label: 'NSE/BSE API' },
];

ChainView.prototype.renderDataSourceOptions = function(sources, active, showIndicativePrice = true) {
  const list = Array.isArray(sources) && sources.length
    ? sources
    : DATA_SOURCE_FALLBACK.map(s => ({ ...s, status: '', active: s.id === (active || 'NSE_BSE') }));
  return list.map(s => {
    const id = s.id;
    const label = s.label || id;
    const status = String(s.status || "").toUpperCase();

const icon =
    status === "AVAILABLE" ? "🟢" :
    status === "POLLING" ? "🔵" :
    status === "AUTH_FAILED" || status === "SESSION_EXPIRED" ? "🟡" :
    status === "API_UNAVAILABLE" ? "🔴" :
    "⚪";

const rawPrice = Number(s.indicativePrice);
const hasPrice = s.indicativePrice != null && Number.isFinite(rawPrice) && rawPrice > 0;
const price = hasPrice
  ? rawPrice.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})
  : '—';
const display = showIndicativePrice ? `${icon} ${label} · ₹${price}` : `${icon} ${label}`;
const reason = s.error ? ` — ${s.error}` : '';
const quoteDetail = !showIndicativePrice ? '' : hasPrice
  ? ` · Indicative spot ₹${price}${s.indicativeAsOf ? ` · As of ${s.indicativeAsOf}` : ''}`
  : ' · Indicative spot unavailable';
return `<option value="${escapeHtml(id)}"${s.active ? ' selected' : ''} title="Status: ${escapeHtml(status)}${escapeHtml(reason)}${escapeHtml(quoteDetail)}">${escapeHtml(display)}</option>`;
  }).join('');
};

ChainView.prototype.patchProviderIndicativeQuotes = function(update) {
  const state = window.AppState && AppState.wsState;
  if(!state || !update
      || String(update.symbol || '').toUpperCase() !== String(state.symbol || '').toUpperCase()) return;
  const sources = Array.isArray(state.dataSources) ? state.dataSources : [];
  const quotes = update.quotes && typeof update.quotes === 'object' ? update.quotes : {};
  sources.forEach(source => {
    const quote = quotes[source.id];
    source.indicativePrice = quote && quote.price != null ? quote.price : null;
    source.indicativeAsOf = quote && quote.asOf ? quote.asOf : null;
  });
  const select = document.getElementById('dataSourceSelect');
  const selected = (select && select.value) || state.dataSource;
  if(select){
    select.innerHTML = this.renderDataSourceOptions(sources, state.dataSource, false);
    if(Array.from(select.options).some(option => option.value === selected)){
      select.value = selected;
    }
  }
};

// Commodity mode keeps its top-bar mounted across polls — renderDashboard
// only swaps #sec-decision once the commodity top-bar exists, so live
// d.dataSources arriving after the first render would never reach the
// picker (it would stay on the pre-snapshot fallback options with neutral
// markers). Sync the select options and status pill in place instead.
// Skipped while the user has the dropdown open so options don't reset
// mid-selection.
ChainView.prototype.patchDataSourcePicker = function(d) {
  if (!d) return;
  const sources = Array.isArray(d.dataSources) ? d.dataSources : [];
  const select = document.getElementById('dataSourceSelect');
  if (select && document.activeElement !== select) {
    const selected = select.value || d.dataSource;
    select.innerHTML = this.renderDataSourceOptions(sources, d.dataSource, false);
    if (Array.from(select.options).some(option => option.value === selected)) {
      select.value = selected;
    }
  }
  const active = sources.find(s => s.active)
    || sources.find(s => s.id === d.dataSource) || {};
  const status = String(active.status || '');
  const pill = document.querySelector('.data-source-status-pill');
  const row = select && select.closest('.data-source-selector-row');
  if (pill) {
    pill.hidden = !status;
    if (status) {
      pill.textContent = status;
      pill.dataset.status = status.toLowerCase();
    }
  } else if (status && row) {
    row.insertAdjacentHTML('beforeend',
      `<span class="feed-status-pill data-source-status-pill" data-status="${escapeHtml(status.toLowerCase())}" title="Active market-data source status">${escapeHtml(status)}</span>`);
  }
};

ChainView.prototype._getIndiaVixDisplay = function(d) {
  const vrd = (d && d.decision && d.decision.verdicts) || {};
  const vixNum = Number(d && d.indiaVix);
  const hasVix = Number.isFinite(vixNum) && vixNum > 0;
  const vixPctNum = Number(d && d.indiaVixChgPct);
  const hasVixPct = hasVix && Number.isFinite(vixPctNum);
  const vixUp = vixPctNum >= 0;
  const rawVerdict = String(vrd.vix || '').trim();
  const dashIdx = rawVerdict.indexOf('—');
  const shortVerdict = (dashIdx > -1 ? rawVerdict.slice(0, dashIdx) : rawVerdict).trim() || '—';
  const title = rawVerdict && rawVerdict !== '—'
    ? rawVerdict
    : 'India VIX — market volatility index';
  const valueHtml = hasVix
    ? `${fmtN(vixNum, 2)}${hasVixPct ? ` <em class="decision-vix-chg ${vixUp ? 'up' : 'down'}">${vixUp ? '▲' : '▼'}${Math.abs(vixPctNum).toFixed(2)}%</em>` : ''}`
    : escapeHtml(shortVerdict);
  return { title, valueHtml };
};

ChainView.prototype.renderTopBarHtml = function(d, isBear) {
  const mode = window.dashboardInstrumentMode || 'equity';
  const activeSymbol = mode === 'commodity'
    ? (window.commodityActiveSymbol || 'CRUDEOIL')
    : mode === 'currency'
      ? (CURRENCY_SYMBOLS.includes(String(d.symbol || '').toUpperCase()) ? String(d.symbol).toUpperCase() : (window.currencyActiveSymbol || 'USDINR'))
      : (d.symbol || 'NIFTY');
  // `symbolName` is resolved from the instrument master by the payload
  // builder. Do not maintain a partial browser-side company-name table.
  const symbolName = mode === 'commodity' || mode === 'currency' ? activeSymbol : (d.symbolName || d.companyName || d.displayName || activeSymbol);
  const spotDisplay = typeof resolveEquitySpotDisplay === 'function'
    ? resolveEquitySpotDisplay(d)
    : { spot: d.spot, spotChange: d.spotChange, spotChgPct: d.spotChgPct, isCas: false, cas: null };
  const casSession = spotDisplay.isCas;
  const casTitle = casSession
    ? `${spotDisplay.cas?.priceType === 'reference' ? 'CAS REF' : 'CAS'} · ${spotDisplay.cas?.source || 'CAS indicative'}${spotDisplay.cas?.asOf ? ` · As of ${spotDisplay.cas.asOf}` : ''}`
    : '';
  const casUnavailable = activeSymbol === 'NIFTY'
    && spotDisplay.cas?.status === 'unavailable'
    && spotDisplay.cas.reason !== 'outside_cas_window';
  const casCoverage = spotDisplay.cas?.coverage || {};
  const casCoverageLabel = `${Number(casCoverage.available) || 0}/${Number(casCoverage.total) || 0} constituents received`;
  const spotChartTitle = mode === 'currency'
    ? (casTitle ? `${casTitle} · Click to open ${activeSymbol} live chart` : `Click to open ${activeSymbol} live chart`)
    : mode === 'commodity'
      ? (casTitle ? `${casTitle} · Click to open ${activeSymbol} futures investigation` : `Click to open ${activeSymbol} futures investigation`)
      : (casTitle ? `${casTitle} · Click to open ${activeSymbol} investigation window` : `Click to open ${activeSymbol} investigation window`);
  const spotChartTrigger = mode === 'currency'
    ? `role="button" tabindex="0" aria-label="Open ${escapeHtml(activeSymbol)} price chart" title="${escapeHtml(spotChartTitle)}" onclick="openPriceChartModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openPriceChartModal();}"`
    : mode === 'commodity'
      ? `role="button" tabindex="0" aria-label="Open ${escapeHtml(activeSymbol)} futures investigation" title="${escapeHtml(spotChartTitle)}" onclick="openFuturesDetailReportModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openFuturesDetailReportModal();}"`
      : `role="button" tabindex="0" aria-label="Open ${escapeHtml(activeSymbol)} spot investigation" title="${escapeHtml(spotChartTitle)}" onclick="openMarketInvestigation('spot')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openMarketInvestigation('spot');}"`;
  const dataSources = Array.isArray(d.dataSources) ? d.dataSources : [];
  const activeDataSource = dataSources.find(source => source.id === d.dataSource)
    || dataSources.find(source => source.active)
    || {};
  const feedState = (window.AppState && AppState.feedState) || {status:'CONNECTING'};
  const rawFeedStatus = feedState.status || 'CONNECTING';
  const marketSession = feedState.marketSession || 'UNKNOWN';
  const feedReasonRaw = feedState.reason
    || (feedState.quality === 'PARTIAL' && Array.isArray(feedState.missing) && feedState.missing.length
      ? `Missing: ${feedState.missing.join(', ')}` : '');
  const feedReason = escapeHtml(feedReasonRaw);
  let feedLabel = rawFeedStatus;
  let feedStatus = rawFeedStatus.toLowerCase();
  if (marketSession === 'HOLIDAY') {
    feedLabel = rawFeedStatus === 'DISCONNECTED' ? 'HOLIDAY · OFFLINE' : 'HOLIDAY';
    feedStatus = 'holiday';
  } else if (marketSession === 'PRE_OPEN') {
    feedLabel = rawFeedStatus === 'DISCONNECTED' ? 'PRE-OPEN · OFFLINE' : 'PRE-OPEN';
    feedStatus = 'pre-open';
  } else if (marketSession === 'MARKET_CLOSED') {
    feedLabel = rawFeedStatus === 'DISCONNECTED' ? 'MARKET CLOSED · OFFLINE' : 'MARKET CLOSED';
    feedStatus = 'market-closed';
  } else if (rawFeedStatus === 'LIVE' && feedState.quality === 'PARTIAL') {
    feedLabel = 'PARTIAL';
    feedStatus = 'partial';
  }
  if (isBear === undefined) {
    isBear = isBearBias(d);
  }
  const isCurrency = mode === 'currency';
  const synFutVal = d.syntheticFuture != null && Number.isFinite(Number(d.syntheticFuture)) ? Number(d.syntheticFuture) : null;
  const synBasisVal = d.syntheticBasis != null && Number.isFinite(Number(d.syntheticBasis)) ? Number(d.syntheticBasis) : null;
  const synBasisCls = synBasisVal == null ? '' : synBasisVal >= 0 ? 'chg-pos' : 'chg-neg';
  const synDetails = d.syntheticFutureDetails && typeof d.syntheticFutureDetails === 'object' ? d.syntheticFutureDetails : null;
  const synMetaTitle = synFutVal != null
    ? `Synthetic Futures (${d.expiry || 'expiry'}) ${fmtN(synFutVal, 2)} · Basis ${synBasisVal != null ? `${synBasisVal >= 0 ? '+' : '−'}${fmtN(Math.abs(synBasisVal), 2)}` : '—'}${synDetails && synDetails.strike ? ` · Parity near ${fmtI(synDetails.strike)} (${synDetails.priceBasis || 'LTP'})` : ''}`
    : 'Synthetic Futures via Put-Call Parity';
  const synPillHtml = isCurrency ? '' : `<span class="spot-meta spot-meta-fut" id="topbar-syn-fut-segment" title="${escapeHtml(synMetaTitle)}"${synFutVal == null || casSession ? ' hidden' : ''}>
            <span class="spot-meta-fut-label">SYN</span>
            <b id="topbar-syn-future" class="spot-meta-fut-price">${synFutVal != null ? fmtI(synFutVal) : '—'}</b>
            <b id="topbar-syn-basis" class="${synBasisCls}" style="font-size:var(--fs-2xs);">${synBasisVal != null ? `${synBasisVal >= 0 ? '+' : '−'}${fmtN(Math.abs(synBasisVal), 1)}` : ''}</b>
          </span>`;
  const expiryRowHtml = (slotId, extraClass = '') => `<div class="topbar-expiry-row${extraClass ? ` ${extraClass}` : ''}"><span class="expiry-pill-label">Expiry · <b id="dte-display">${Number(d.dte) || 0}d</b></span><span id="${slotId}"></span></div>`;
  const fnoSubFilter = String(window.fnoSubFilter || 'all').toLowerCase();
  const isEquityGroup = mode === 'equity' || mode === 'stock';
  const fnoSubFilterHtml = isEquityGroup
    ? `<div class="instrument-subfilter" role="group" aria-label="Filter Equity symbols by type">
      <button type="button" data-subfilter="indices" class="${fnoSubFilter === 'indices' ? 'active' : ''}" aria-pressed="${fnoSubFilter === 'indices'}" onclick="setFnoSubFilter('indices')">F&amp;O Index</button>
      <button type="button" data-subfilter="stocks" class="${fnoSubFilter === 'stocks' ? 'active' : ''}" aria-pressed="${fnoSubFilter === 'stocks'}" onclick="setFnoSubFilter('stocks')">F&amp;O Stocks</button>
      <form class="eqs-search-form eqs-header-search" onsubmit="return window.submitEquityScripSearch?.(event)">
        <input id="eqs-symbol-input" class="eqs-symbol-input eqs-header-search-input" list="eqs-symbol-options" value="" placeholder="Search any scrip…" aria-label="Search any NSE/BSE scrip" onfocus="window.equityStockView?._loadSymbolList?.()" onchange="window.onEquityScripInputChange?.(this)">
        <datalist id="eqs-symbol-options"></datalist>
      </form>
    </div>`
    : '';
  const modeSwitch = `<div class="instrument-mode-stack">
    <div class="instrument-mode-switch" role="group" aria-label="Instrument category">
      <div class="instrument-mode-option"><button type="button" data-mode="equity" class="${isEquityGroup ? 'active' : ''}" aria-pressed="${isEquityGroup}" onclick="setDashboardInstrumentMode('equity')">Equity</button></div>
      <div class="instrument-mode-option"><button type="button" data-mode="commodity" class="${mode === 'commodity' ? 'active' : ''}" aria-pressed="${mode === 'commodity'}" onclick="setDashboardInstrumentMode('commodity')">Commodities</button></div>
      <div class="instrument-mode-option"><button type="button" data-mode="currency" class="${mode === 'currency' ? 'active' : ''}" aria-pressed="${mode === 'currency'}" onclick="setDashboardInstrumentMode('currency')">Currency</button></div>
    </div>${fnoSubFilterHtml}
  </div>`;
  if (mode === 'commodity') {
    const commoditySession = d.marketSession
      || (typeof getCommodityMarketSession === 'function' ? getCommodityMarketSession() : 'UNKNOWN');
    let commodityFeedState = d.quoteAvailable ? 'LIVE' : d.quoteError ? 'UNAVAILABLE' : 'CONNECTING';
    let commodityFeedStatus = commodityFeedState.toLowerCase();
    let commodityFeedTone = d.quoteAvailable ? 'live' : (d.quoteError ? 'error' : '');
    let commodityFeedTitle = 'MCX quote refresh status';
    if (commoditySession === 'HOLIDAY') {
      commodityFeedState = 'HOLIDAY';
      commodityFeedStatus = 'holiday';
      commodityFeedTone = 'closed';
      commodityFeedTitle = 'MCX market holiday — showing last session quote';
    } else if (commoditySession === 'MARKET_CLOSED') {
      commodityFeedState = 'MARKET CLOSED';
      commodityFeedStatus = 'market-closed';
      commodityFeedTone = 'closed';
      const closeLabel = typeof getCommodityMarketCloseLabel === 'function' ? getCommodityMarketCloseLabel() : '23:55';
      commodityFeedTitle = `MCX market closed (opens 09:00 IST · closes ${closeLabel} IST)`;
    }
    const sourceStatus = d.quoteAvailable ? 'AVAILABLE' : d.quoteError ? 'UNAVAILABLE' : 'CHECKING';
    const sourceStatusTitle = d.quoteError || `MCX quote source: ${activeDataSource.label || activeDataSource.id || d.dataSource || 'Unknown'}`;
    const commoditySpotNum = Number(d.spot);
    const hasCommodityQuote = Boolean(d.quoteAvailable) && Number.isFinite(commoditySpotNum) && commoditySpotNum > 0;
    const commodityChgNum = Number(d.spotChange);
    const commodityPctNum = Number(d.spotChgPct);
    const hasCommodityChg = hasCommodityQuote && Number.isFinite(commodityChgNum) && Number.isFinite(commodityPctNum);
    const commodityUp = commodityPctNum >= 0;
    const commodityLtpText = hasCommodityQuote ? fmtN(commoditySpotNum, 2) : '—';
    const commodityChgText = hasCommodityChg
      ? `${commodityChgNum >= 0 ? '+' : ''}${fmtN(commodityChgNum, 2)} ${commodityUp ? '▲' : '▼'} ${fmtN(Math.abs(commodityPctNum), 2)}%`
      : '—';
    const commodityDirCls = hasCommodityChg ? (commodityUp ? ' up' : ' down') : '';
    const commodityLotText = d.lotSize != null && Number.isFinite(Number(d.lotSize)) && Number(d.lotSize) > 0
      ? Number(d.lotSize).toLocaleString('en-IN')
      : '—';
    const commodityUpdatedText = d.quoteUpdatedAt || '—';
    return `<div id="sec-topbar" class="top-bar commodity-topbar">
      <div class="topbar-primary">
        <div class="topbar-marketline">${modeSwitch}${renderIndexTicker(d)}
          <div class="expiry-strip commodity-expiry-strip topbar-feed-update">
            <div class="expiry-pill feed-health-pill">
              <span class="feed-row"><span class="expiry-pill-label">Feed</span><span id="commodity-price-status" class="feed-status-pill commodity-feed-status" data-status="${commodityFeedStatus}" data-tone="${commodityFeedTone}" role="status" title="${escapeHtml(commodityFeedTitle)}">${commodityFeedState}</span></span>
              <span class="feed-row data-source-selector-row"><select id="dataSourceSelect" class="price-source-select data-source-select" title="Market-data source — runtime switch, no server restart" onchange="onDataSourcePicked(this.value)">${this.renderDataSourceOptions(d.dataSources, d.dataSource, false)}</select><span class="feed-status-pill data-source-status-pill" data-status="${sourceStatus.toLowerCase().replaceAll('_','-')}" title="${escapeHtml(sourceStatusTitle)}">${escapeHtml(sourceStatus)}</span></span>
            </div>
            <div class="expiry-pill"><span class="expiry-pill-label">Updated</span><span class="expiry-pill-val time-val" id="commodity-updated-time">${escapeHtml(commodityUpdatedText)}</span></div>
          </div>
        </div>
        <div class="topbar-instrument-grid">
        <div class="instrument-picker-stack">
          <div class="active-symbol-pill" title="${escapeHtml(activeSymbol)} · MCX Futures"><select id="symbolSelect" class="symbol symbol-select" title="Select commodity" onchange="onSymbolPicked(this.value)">${this.renderSymbolOptions(activeSymbol, d.fnoSymbols, mode)}</select><span class="symbol-name">MCX Futures</span></div>
        </div>
        <div class="commodity-topbar-quote">
          <div class="commodity-topbar-price-row" ${spotChartTrigger}><strong id="commodity-price-ltp" class="commodity-topbar-ltp${commodityDirCls}">${commodityLtpText}</strong><span id="commodity-price-change" class="commodity-price-change commodity-topbar-change${commodityDirCls}">${commodityChgText}</span></div>
          <div class="commodity-topbar-contract-row"><span id="commodity-futures-expiry-slot" class="commodity-topbar-contract-slot"></span><span class="commodity-topbar-lot">Lot size <b id="commodity-price-lot-size">${commodityLotText}</b></span>${synPillHtml}</div>
        </div>
        </div>
        ${expiryRowHtml('commodity-expiry-slot', 'topbar-commodity-expiry')}
      </div>
    </div>`;
  }
  // Flash direction vs the last tick actually rendered — see the
  // .tick-flash-up/-down keyframes in styles.css for why `animation`
  // (not `transition`) is what makes this visible despite the top-bar
  // being a brand-new DOM node every tick (outerHTML rebuild below).
  // Reset the baseline on a symbol switch first — NIFTY (~24,000) vs
  // BANKNIFTY (~51,000) are different scales entirely, comparing across
  // that boundary would flash a huge, meaningless "move" on the first
  // tick of the new symbol.
  if (d.symbol && d.symbol !== this._lastSpotSymbol) {
    this._lastSpot = null;
    this._lastSpotSymbol = d.symbol;
  }
  const spotNum = Number(spotDisplay.spot);
  let spotFlashCls = '';
  if (this._lastSpot !== null && !isNaN(spotNum) && spotNum !== this._lastSpot) {
    spotFlashCls = spotNum > this._lastSpot ? ' tick-flash-up' : ' tick-flash-down';
  }
  if (!isNaN(spotNum)) this._lastSpot = spotNum;
  // Meta row under the spot price — mirrors the commodity top-bar's
  // contract row (contract + "Lot size"): here it's Lot size + the futures
  // contract's day change %, so both modes expose the same contract facts
  // adjacent to the headline price.
  const futChgPctNum = Number(d.futureChgPct) || 0;
  const futChgCls = futChgPctNum >= 0 ? 'chg-pos' : 'chg-neg';
  const futPriceNum = Number(d.future) || 0;
  const futExpiryKey = d.futuresExpiry || 'NEAR';
  const futMetaTitle = `Futures ${fmtI(d.future)} · ${Number(d.futureChange) >= 0 ? '+' : ''}${Math.round(Number(d.futureChange) || 0)} pts`;
  const futOptions = ['NEAR', 'NEXT', 'FAR']
    .map(v => `<option value="${v}"${futExpiryKey === v ? ' selected' : ''}>${v}</option>`)
    .join('');
  return `<div id="sec-topbar" class="top-bar${isCurrency ? ' currency-topbar' : ' equity-topbar'}">
    <div class="topbar-primary">
    <div class="topbar-marketline">${modeSwitch}${renderIndexTicker(d)}
      <div class="expiry-strip topbar-feed-update">
        <div class="expiry-pill feed-health-pill">
          <span class="feed-row"><span class="expiry-pill-label">Feed</span><span class="feed-status-pill" id="feed-status-pill" data-status="${feedStatus}" title="${feedReason}">${feedLabel}</span></span>
          <span class="feed-row data-source-selector-row">
            <select id="dataSourceSelect" class="price-source-select data-source-select" title="Market-data source — runtime switch, no server restart" onchange="onDataSourcePicked(this.value)">${this.renderDataSourceOptions(d.dataSources, d.dataSource, false)}</select>
            ${(() => {
              const list = Array.isArray(d.dataSources) ? d.dataSources : [];
              const active = list.find(s => s.active) || (d.dataSource ? list.find(s => s.id === d.dataSource) : null) || {};
              const st = active.status || '';
              return st ? `<span class="feed-status-pill data-source-status-pill" data-status="${String(st).toLowerCase()}" title="Active market-data source status">${escapeHtml(st)}</span>` : '';
            })()}
          </span>
        </div>
        <div class="expiry-pill"><span class="expiry-pill-label">Updated</span><span class="expiry-pill-val time-val" id="time-display">${d.refreshTime||'--'}</span></div>
      </div>
    </div>
    <div class="topbar-instrument-grid">
      <!-- Symbol is now a picker, not static text — picking a value calls
           the same switchActiveIndex(sym) the index-ticker pills already
           use (reconnects WS with ?symbol=..., see ws_handler's
           switch_symbol() on the backend), so this single running
           DashboardPro.html instance switches to whatever symbol you pick
           instead of needing a second backend/window per symbol. The
           persistent-node re-parenting trick isn't needed here (unlike
           #expirySelect) since this rebuilds fresh each render anyway and
           doesn't need to preserve mid-edit state between ticks.
           renderSymbolOptions() below fills in the full backend-supplied
           F&O universe (d.fnoSymbols — every NSE/BSE underlying with live
           F&O contracts, grouped Indices/Stocks) plus whatever custom
           symbol is currently active if it isn't already in that list. -->
      <div class="instrument-picker-stack">
        <div class="active-symbol-pill" title="${escapeHtml(symbolName)}">
          <select id="symbolSelect" class="symbol symbol-select" title="Switch ${mode === 'currency' ? 'currency pair' : 'equity or index'}" onchange="onSymbolPicked(this.value)">${this.renderSymbolOptions(activeSymbol, d.fnoSymbols, mode)}</select>
          <span class="symbol-name">${escapeHtml(symbolName)}</span>
        </div>
      </div>
      <span class="spot-block">
        <span class="spot-row" ${spotChartTrigger}>
          <span id="topbar-spot" class="spot${isBear?' bearish':''}${spotFlashCls}"${casSession ? ' data-cas-active="true"' : ''}>${fmtI(spotDisplay.spot)}</span>
          ${spotDisplay.spotChgPct!=null?`
          <span class="spot-change-row">
            <span id="spot-chg-pts" class="chg-token ${spotDisplay.spotChgPct>=0?'chg-pos':'chg-neg'}" title="${isCurrency ? 'Currency futures change' : 'Change in points'}">${isCurrency ? fmtN(spotDisplay.spotChange, 4) : `${spotDisplay.spotChange>=0?'+':''}${Math.round(spotDisplay.spotChange||0)}`}</span>
            <span id="spot-chg-pct" class="chg-token ${spotDisplay.spotChgPct>=0?'chg-pos':'chg-neg'}">${spotDisplay.spotChgPct>=0?'▲':'▼'} ${Math.abs(spotDisplay.spotChgPct).toFixed(2)}%</span>
          </span>`:''}
        </span>
        <span class="spot-meta-row">
          <span class="spot-meta spot-meta-fut" id="topbar-fut-segment" title="${escapeHtml(futMetaTitle)}"${!isCurrency && (!isFuturesReferenceVisible() || casSession) ? ' hidden' : ''}>
            ${isCurrency ? '' : '<span class="spot-meta-fut-label">FUT</span>'}
            <select id="futuresExpirySelect" class="price-source-select futures-expiry-select" title="Futures reference contract" onchange="onFuturesExpiryPicked(this.value)">${futOptions}</select>
            ${isCurrency ? '' : `
            <b id="topbar-future" class="spot-meta-fut-price">${futPriceNum > 0 ? fmtI(futPriceNum) : '—'}</b>
            <b id="topbar-fut-chg" class="${futChgCls}">${futChgPctNum >= 0 ? '+' : ''}${futChgPctNum.toFixed(2)}%</b>`}
            ${isCurrency ? `<button type="button" class="topbar-fut-detail-btn" onclick="event.stopPropagation();openFuturesDetailReportModal()" title="Open futures market depth">Bid / Ask</button>` : ''}
          </span>
          ${synPillHtml}
          <span class="spot-meta">Lot <b id="topbar-lot-size">${d.lotSize ? Number(d.lotSize).toLocaleString('en-IN') : '—'}</b></span>
          ${!isCurrency ? (() => {
            const vixDisplay = this._getIndiaVixDisplay(d);
            return `<span class="spot-meta spot-meta-vix" id="topbar-vix" title="${escapeHtml(vixDisplay.title)}">India VIX <b class="decision-vix-value">${vixDisplay.valueHtml}</b></span>`;
          })() : ''}
          ${casUnavailable ? `<span class="spot-meta cas-unavailable" role="status" title="${escapeHtml(spotDisplay.cas?.reason || 'CAS indicative unavailable')}">CAS unavailable · ${escapeHtml(casCoverageLabel)}</span>` : ''}
          ${isCurrency ? `<span class="spot-meta" id="currency-quote-status" role="status" title="${escapeHtml(d.quoteError || 'Currency futures quote status')}">${d.quoteError ? 'CDS · unavailable' : d.quoteAvailable ? 'CDS · live' : 'CDS · connecting'}</span>` : ''}
        </span>
      </span>
      ${mode === 'equity'
        ? (() => {
            const tagsHtml = window.fnoHomeView?.renderSymbolTagsHtml
              ? window.fnoHomeView.renderSymbolTagsHtml(activeSymbol)
              : '';
            return `<div id="fno-symbol-tags" class="eqs-tags fno-symbol-tags"${tagsHtml ? '' : ' hidden'}>${tagsHtml}</div>`;
          })()
        : ''}
      <div class="commodity-inventory-slot"></div>
    </div>
    ${expiryRowHtml('expiry-slot', 'topbar-equity-expiry')}
    </div>
  </div>`;
};

  // The P&L/Fund pills that used to render here (renderFundPillHtml,
  // clickable, opening the old combined #pt-panel) have been removed
  // (2026-08-04) — that readout now lives permanently in the Portfolio
  // Tracker panel (#pt-portfolio-panel, opened from the "Portfolio"
  // #pt-toggle-btn in the left #sec-nav-bar rail) instead of duplicating
  // it in the top-bar's already-crowded expiry strip. ptComputeFundSummary()
  // in paper-trading-shared.js is still the source of that data — it's just
  // consumed directly by ptRenderPortfolioSummary() now, not here.

  // ── MINI SPARKLINE — small live price trace shown in the Decision
  // Engine card's header row, between the bias call and Confidence.
  // Clicking it opens the same standalone chart as the top-bar chart
  // icon (renderTopBarHtml above) — same URL, same new-tab behavior,
  // just a second, more glanceable entry point that also gives a
  // preview of the actual price action instead of a bare icon.
  //
  // History buffer lives on `this` (the ChainView singleton, app.chain)
  // rather than as a module-level var — same pattern as this._lastSpot
  // above — so it survives the live card refresh in
  // patchTopBarAndDecision instead of resetting to a single point each time.
  // Capped at MINI_CHART_MAX_POINTS; a symbol switch clears it the same
  // way renderTopBarHtml resets _lastSpot, so BANKNIFTY ticks never
  // trail in after a switch away from NIFTY mid-buffer.
// Shared chart metadata & unzoomed window helpers used by both the dashboard
// mini-chart preview and the full interactive Price Chart modal.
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
    const gammaFlipRes = (!isCurrency && typeof computeGammaFlip === 'function' && Array.isArray(d.greeks) && d.greeks.length)
      ? computeGammaFlip(d.greeks, d.atm)
      : null;
    const gammaFlipStrike = gammaFlipRes && gammaFlipRes.strike != null ? Number(gammaFlipRes.strike) : null;
    const computedMeta = buildChartMarketMeta(d, rawPtsForMeta, spotNum);
    if (!this._miniChartMetaCache) this._miniChartMetaCache = { key: '', volOiHtml: '', dayRange: null, indications: [] };
    const chartMeta = mergeChartMarketMeta(this._miniChartMetaCache, miniChartContextKey, computedMeta, d);
    const rangeConfig = (typeof PRICE_CHART_RANGES !== 'undefined' && PRICE_CHART_RANGES[chartPrefs.range]) || {
      bucketMs: (MINI_CHART_BUCKET_MS[chartPrefs.range] || 60000),
      candles: 60,
    };
    const windowStart = series.length ? series[0].t : Date.now() - rangeConfig.bucketMs;
    const windowEnd = series.length ? Math.max(windowStart + rangeConfig.bucketMs, series[series.length - 1].t) : Date.now();
    const oiLevels = !isCurrency ? {
      symbol: d.symbol || 'NIFTY',
      ceWall: d.ceWall != null ? Number(d.ceWall) : null,
      peWall: d.peWall != null ? Number(d.peWall) : null,
      maxPain: d.maxPain != null ? Number(d.maxPain) : null,
      gammaFlip: gammaFlipStrike,
    } : null;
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
    };

    const chartTrigger = isCommodity
      ? 'role="button" tabindex="0" aria-label="Open Commodity Price Chart" title="Open Commodity Price Chart" onclick="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover\'))return;openPriceChartModal()" onkeydown="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover\'))return;if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"'
      : 'role="button" tabindex="0" aria-label="Open Price Chart" title="Open Price Chart" onclick="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover\'))return;openPriceChartModal()" onkeydown="if(event.target.closest(\'.verdict-mini-chart-popovers,.max-pain-popover\'))return;if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"';
    const chartRangesInner = (!isCommodity && !isCurrency && window.fnoHomeView?.renderChartRangesHtml)
      ? window.fnoHomeView.renderChartRangesHtml(d, chartMeta.dayRange)
      : '';
    const hasEmbeddedRanges = !isCommodity && !isCurrency && Boolean(chartRangesInner);
    const metaCore = renderChartMetaHtml(chartMeta, { showDayRange: !hasEmbeddedRanges });
    const chartRangesHtml = (!isCommodity && !isCurrency && window.fnoHomeView?.renderChartRangesHtml)
      ? `<div class="verdict-mini-chart-ranges"${chartRangesInner ? '' : ' data-empty="true"'}>${chartRangesInner}</div>`
      : '';
    const metaInner = hasEmbeddedRanges
      ? `${metaCore ? `<div class="verdict-mini-chart-meta-left">${metaCore}</div>` : ''}${chartRangesHtml}`
      : `${metaCore}${chartRangesHtml}`;
    const chartMetaHtml = `<div class="verdict-mini-chart-meta"${metaCore || chartRangesInner ? '' : ' data-empty="true"'}>${metaInner}</div>`;
    return `
      <div id="verdict-mini-chart" class="verdict-mini-chart" data-has-series="${series.length >= 2 ? 'true' : 'false'}" ${chartTrigger}>
        ${chartMetaHtml}
        <div class="verdict-mini-chart-stage" data-mini-chart-stage>
          <canvas id="verdict-mini-chart-canvas" class="verdict-mini-chart-canvas" aria-label="Price chart preview with CE Wall, PE Wall, and Max Pain"></canvas>
        </div>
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
          includeLevels: explicitLevels,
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
          includeLevels: explicitLevels,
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
    rCtx.rect(renderResult.PAD.l, renderResult.PAD.t, renderResult.PW, renderResult.PH);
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
    rCtx.restore();

    if (s.showOiLevels !== false && state.oiLevels && typeof renderer.drawOiLevels === 'function') {
      renderer.drawOiLevels(renderResult, state.oiLevels, { compact: true });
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

ChainView.prototype.patchCommodityMiniChart = function(d) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const current = document.getElementById('verdict-mini-chart');
    if (!current || !current.parentElement) return;
    const popoversEl = current.querySelector('.verdict-mini-chart-popovers');
    const keyLevelsHtml = popoversEl ? popoversEl.outerHTML : '';
    this._patchMiniChartDom(current.parentElement, this._buildMiniChartHtml(d, { keyLevelsHtml }).trim());
    this.renderMiniChartCanvas();
};

ChainView.prototype._mergeActiveSignalTimeline = function(d, rawSigs) {
  const MAX_EVENT_LOG = 200;
  const incoming = Array.isArray(rawSigs) ? rawSigs : [];
  if (!this._activeSignalTimelines) this._activeSignalTimelines = new Map();
  const symbol = String((d && d.symbol) || 'MARKET').toUpperCase();
  const expiry = String((d && d.expiry) || '');
  const scopeKey = `${symbol}::${expiry}`;
  this._lastActiveSignalScopeKey = scopeKey;
  let state = this._activeSignalTimelines.get(scopeKey);
  if (!state) {
    state = { symbol, expiry, scopeKey, batchSeq: 0, eventSeq: 0, entries: new Map(), eventLog: [] };
    this._activeSignalTimelines.set(scopeKey, state);
  }
  if (!Array.isArray(state.eventLog)) state.eventLog = [];
  if (typeof state.eventSeq !== 'number') state.eventSeq = 0;
  if (!incoming.length && state.entries.size === 0) {
    return { signals: [], latestSeq: state.batchSeq };
  }

  // Collapse mutually exclusive states of the same underlying subject into one
  // timeline slot so state flips overwrite cleanly instead of stacking OLD rows.
  const slotKeyFor = (rawId) => {
    const key = String(rawId || '').trim();
    const low = key.toLowerCase();
    if (/^vix:(low|elevated|high|panic)$/.test(low)) return 'vix:regime';
    if (/^max-pain:(pin|gravity)$/.test(low)) return 'max-pain';
    if (/^pcr:contrarian-/.test(low)) return 'pcr:contrarian';
    if (/^pcr:(bull|bear|balanced|summary)$/.test(low)) return 'pcr:summary';
    if (low.startsWith('confirmation:price-action:')) return 'confirmation:price-action';
    if (low.startsWith('confirmation:volume-price:')) return 'confirmation:volume-price';
    const oiVel = low.match(/^oi-velocity:(ce|pe):([^:]+):/);
    if (oiVel) return `oi-velocity:${oiVel[1]}:${oiVel[2]}`;
    const mcStrike = low.match(/^strike:([^:]+):(ce|pe):/);
    if (mcStrike) return `strike:${mcStrike[1]}:${mcStrike[2]}`;
    const fbStrike = low.match(/^(ce|pe):([^:]+):/);
    if (fbStrike) return `strike:${fbStrike[2]}:${fbStrike[1]}`;
    if (low.startsWith('regime:')) return 'regime';
    if (
      low.startsWith('capital-conf:')
      || low.startsWith('cap:')
      || low.startsWith('fut-opt-div:')
      || low.startsWith('div:')
    ) return 'capital-conf';
    if (low.startsWith('iv-skew:')) return 'iv-skew';
    if (low.startsWith('short-horizon:')) return 'short-horizon';
    return key;
  };

  const isCapitalDivergence = (rawId, rawText) => {
    const lowId = String(rawId || '').trim().toLowerCase();
    if (lowId.startsWith('fut-opt-div:')
      || lowId.startsWith('div:')
      || lowId === 'capital-conf:divergence'
      || lowId === 'cap:divergence') return true;
    const text = String(rawText || '');
    return !/\bfrom divergence\b/i.test(text) && /\bdiverg/i.test(text);
  };
  const capitalDirectionLabel = (rawId, rawText) => {
    const combined = `${String(rawId || '')} ${String(rawText || '')}`;
    if (/\bbearish\b/i.test(combined)) return 'Bearish';
    if (/\bbullish\b/i.test(combined)) return 'Bullish';
    return null;
  };

  const appendEvent = (entry) => {
    state.eventSeq += 1;
    state.eventLog.unshift({
      eventSeq: state.eventSeq,
      ...entry,
    });
    if (state.eventLog.length > MAX_EVENT_LOG) {
      state.eventLog.length = MAX_EVENT_LOG;
    }
  };

  const decTs = (d && d.decision && d.decision.decisionTimestamp) || '';
  const parsedDecMs = decTs ? Date.parse(decTs) : NaN;
  const fallbackMs = Number.isFinite(parsedDecMs) ? parsedDecMs : Date.now();
  const activeSlots = new Set();
  const newlyTriggered = [];
  incoming.forEach((s, idx) => {
    if (!s || !s.text) return;
    const id = String(s.id || s.text);
    const slotKey = slotKeyFor(id);
    activeSlots.add(slotKey);
    const prev = state.entries.get(slotKey);
    const obsIso = String(s.observedAt || decTs || '');
    const parsedMs = obsIso ? Date.parse(obsIso) : NaN;
    const obsMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
    // Only bump timeline sequence on a genuinely new alert, re-activation,
    // state-id flip, or severity change — not numeric tick jitter in text.
    const changed = !prev || !prev.isCurrent || prev.id !== id || prev.severity !== s.severity;
    let displayText = s.text;
    let fromDivergence = false;
    if (slotKey === 'capital-conf') {
      const incomingIsDiv = isCapitalDivergence(id, s.text);
      const incomingDir = !incomingIsDiv ? capitalDirectionLabel(id, s.text) : null;
      if (prev && prev.id !== id) {
        if (isCapitalDivergence(prev.id, prev.text) && incomingDir) {
          displayText = `Capital Flow: ${incomingDir} from Divergence`;
          fromDivergence = true;
        }
      } else if (prev && prev._fromDivergence && incomingDir) {
        displayText = `Capital Flow: ${incomingDir} from Divergence`;
        fromDivergence = true;
      }
    }
    if (changed) {
      const eventType = !prev
        ? 'NEW'
        : prev.isCurrent === false
          ? 'REACTIVATED'
          : prev.id !== id
            ? 'FLIPPED'
            : 'SEVERITY';
      const prevText = prev && prev.text && prev.text !== displayText ? prev.text : '';
      const prevId = prev && prev.id && prev.id !== id ? prev.id : '';
      const prevSeverity = prev && prev.severity && prev.severity !== (s.severity || 'info') ? prev.severity : '';
      newlyTriggered.push({
        slotKey,
        id,
        s: { ...s, text: displayText },
        fromDivergence,
        idx,
        obsIso,
        obsMs,
        eventType,
        prevText,
        prevId,
        prevSeverity,
      });
    } else {
      prev.isCurrent = true;
      prev.text = displayText;
      prev._fromDivergence = fromDivergence;
      prev.priority = s.priority;
    }
  });

  for (const [slotKey, entry] of state.entries.entries()) {
    if (!activeSlots.has(slotKey) && entry.isCurrent !== false) {
      entry.isCurrent = false;
      appendEvent({
        id: entry.id,
        slotKey,
        text: entry.text,
        severity: entry.severity || 'info',
        observedAt: decTs || new Date(fallbackMs).toISOString(),
        _observedMs: fallbackMs,
        eventType: 'CLEARED',
        previousText: '',
        previousId: '',
        previousSeverity: '',
      });
    }
  }

  if (newlyTriggered.length > 0) {
    state.batchSeq += 1;
    const seq = state.batchSeq;
    newlyTriggered.forEach(({ slotKey, id, s, fromDivergence, idx, obsIso, obsMs, eventType, prevText, prevId, prevSeverity }) => {
      const resolvedObsAt = obsIso || new Date(obsMs).toISOString();
      state.entries.set(slotKey, {
        ...s,
        id,
        _slotKey: slotKey,
        _fromDivergence: Boolean(fromDivergence),
        observedAt: resolvedObsAt,
        _observedMs: obsMs,
        _batchSeq: seq,
        _batchIndex: idx,
        isCurrent: true,
      });
      appendEvent({
        id,
        slotKey,
        text: s.text,
        severity: s.severity || 'info',
        observedAt: resolvedObsAt,
        _observedMs: obsMs,
        eventType,
        previousText: prevText,
        previousId: prevId,
        previousSeverity: prevSeverity,
      });
    });
  }

  const ordered = [...state.entries.values()].sort((a, b) => {
    const aCurr = a.isCurrent !== false ? 1 : 0;
    const bCurr = b.isCurrent !== false ? 1 : 0;
    if (bCurr !== aCurr) return bCurr - aCurr;
    if (b._batchSeq !== a._batchSeq) return b._batchSeq - a._batchSeq;
    if (b._observedMs !== a._observedMs) return b._observedMs - a._observedMs;
    return a._batchIndex - b._batchIndex;
  });

  const currentEntries = ordered.filter(entry => entry.isCurrent !== false);
  const oldEntries = ordered.filter(entry => entry.isCurrent === false).slice(0, 8);
  const kept = [...currentEntries, ...oldEntries].slice(0, 24);
  const keptSlots = new Set(kept.map(entry => entry._slotKey || slotKeyFor(entry.id)));
  for (const slotKey of state.entries.keys()) {
    if (!keptSlots.has(slotKey)) {
      state.entries.delete(slotKey);
    }
  }

  return { signals: kept, latestSeq: state.batchSeq };
};

ChainView.prototype.getActiveSignalLog = function(requestedScopeKey) {
  const timelines = this._activeSignalTimelines;
  if (!timelines || !timelines.size) {
    return { scopeKey: '', symbol: '', expiry: '', latestEventSeq: 0, currentSlotIds: new Map(), events: [] };
  }
  const key = requestedScopeKey && timelines.has(requestedScopeKey)
    ? requestedScopeKey
    : (this._lastActiveSignalScopeKey && timelines.has(this._lastActiveSignalScopeKey)
      ? this._lastActiveSignalScopeKey
      : timelines.keys().next().value);
  const state = timelines.get(key);
  if (!state) {
    return { scopeKey: '', symbol: '', expiry: '', latestEventSeq: 0, currentSlotIds: new Map(), events: [] };
  }
  const currentSlotIds = new Map();
  for (const [slotKey, entry] of state.entries.entries()) {
    if (entry && entry.isCurrent !== false) {
      currentSlotIds.set(slotKey, entry.id);
    }
  }
  return {
    scopeKey: state.scopeKey || key,
    symbol: state.symbol || '',
    expiry: state.expiry || '',
    latestEventSeq: Number(state.eventSeq) || 0,
    currentSlotIds,
    events: (state.eventLog || []).map((ev) => ({ ...ev })),
  };
};

// ── EQUITY 5-MINUTE MOMENTUM STRIP ──
ChainView.prototype.renderDecisionBoxHtml = function(d, opts) {
    const dec  = d.decision || {};
    const vrd  = dec.verdicts || {};
    const rawSigs = dec.activeSignals || [];
    const { signals: sigs, latestSeq: latestSignalSeq } = this._mergeActiveSignalTimeline(d, rawSigs);
    const bias = d.optionsUnavailable
      ? 'OPTIONS UNAVAILABLE'
      : dec.bias || d.compositeBias || '—';
    const str  = dec.biasStrength || '';
    const conf = dec.confidence || 0;
    const act  = dec.action || '—';
    const isWaitAction = /^wait\b/i.test(String(act).trim());
    const actionLabel = isWaitAction ? 'WAIT' : act;
    const actionTip = isWaitAction
      ? [act, dec.actionNote].filter((detail, index, all) => detail && all.indexOf(detail) === index).join(' · ')
      : dec.actionNote;
    const isCommodity = d.instrument === 'MCX_FUT';
    const conflict = dec.conflictFlag || false;

    // Canonical tradeability comes from the backend DecisionResult.
    // The frontend renders it; it must not infer/recompute readiness.
    const tradeability = String(dec.tradeability || 'NO_TRADE').toUpperCase();
    const tradeabilityReason = String(
      dec.tradeabilityReason || dec.strategyCaution || 'Decision state unavailable'
    );
    const confirmationLevels =
      dec.confirmationLevels && typeof dec.confirmationLevels === 'object'
        ? dec.confirmationLevels
        : {};
    const priceAction = dec.priceActionConfirmation && typeof dec.priceActionConfirmation === 'object'
      ? dec.priceActionConfirmation
      : null;
    const priceActionLabel = priceAction?.state === 'confirms' ? 'Confirms direction'
      : priceAction?.state === 'conflicts' ? 'Conflicts with direction'
        : priceAction?.state === 'mixed' ? 'Mixed signals'
          : priceAction?.state === 'direction_unavailable' ? 'Direction unavailable'
            : 'No clear confirmation';
    const volumePrice = dec.volumePriceConfirmation && typeof dec.volumePriceConfirmation === 'object'
      ? dec.volumePriceConfirmation
      : null;
    const volumePriceLabel = volumePrice?.state === 'confirms' ? 'Confirms session move'
      : volumePrice?.state === 'conflicts' ? 'Conflicts with session move'
        : volumePrice?.state === 'mixed' ? 'Mixed / weak confirmation'
          : volumePrice?.state === 'waiting_for_price_direction' ? 'Waiting for a clear spot move'
            : 'Unavailable';
    const volumePriceDetail = volumePrice?.callReturnPct != null
      && volumePrice?.putReturnPct != null
      && Number.isFinite(Number(volumePrice.callReturnPct))
      ? `CE ${Number(volumePrice.callReturnPct) >= 0 ? '+' : ''}${Number(volumePrice.callReturnPct).toFixed(2)}% · PE ${Number(volumePrice.putReturnPct) >= 0 ? '+' : ''}${Number(volumePrice.putReturnPct).toFixed(2)}% · ${Number(volumePrice.matchedStrikes) || 0} strikes`
      : `Needs a clear session move and usable near-ATM option volume/price data · ${Number(volumePrice?.matchedStrikes) || 0} matched strikes`;

    const tradeabilityLabel = tradeability === 'TRADEABLE'
      ? 'TRADEABLE'
      : tradeability === 'CONDITIONAL'
        ? 'CONDITIONAL'
        : 'NO TRADE';

    const tradeabilityCls = tradeability === 'TRADEABLE'
      ? 'tradeable'
      : tradeability === 'CONDITIONAL'
        ? 'conditional'
        : 'no-trade';
    const contributors = Array.isArray(dec.contributors) ? dec.contributors : [];
    // Required evidence remains visible even when a degraded/legacy decision
    // payload omits contributor records. Backend contributor records carry
    // normalized effective weights (summing active available factors to 100%)
    // plus baseline target weights (`baseWeight`) across the unified model.
    const requiredEvidence = [
      ['pcr', 'PCR positioning'],
      ['futures', 'Futures positioning'],
      ['engine_bias', 'Combined market bias'],
      ['oi_velocity', 'OI velocity'],
      ['capital_flow', 'Capital flow'],
      ['max_pain', 'Max-pain gravity'],
      ...(!isCommodity ? [['oversold_oi_support', 'Oversold + OI Support']] : []),
    ];
    const visibleContributors = contributors.slice();
    const contributorKeys = new Set(visibleContributors.map(c => c && c.key));
    requiredEvidence.forEach(([key, label]) => {
      if (!contributorKeys.has(key)) {
        visibleContributors.push({ key, label, available: false });
      }
    });
    // Confirmation factors are deliberately outside the weighted directional
    // composite, but belong in the visible factor list so the factor count
    // reflects the full decision evidence surface.
    [
      priceAction && {
        key: 'price_action_confirmation',
        label: 'Price action & key levels',
        role: 'confirmation',
        available: priceAction.score != null,
        state: priceActionLabel,
        detail: (priceAction.evidence || []).join(' · ') || priceAction.keyLevelState || 'No clear confirmation',
        confidenceAdjustment: Number(priceAction.confidenceAdjustment) || 0,
      },
      volumePrice && {
        key: 'volume_price_confirmation',
        label: 'Volume + price confirmation',
        role: 'confirmation',
        available: volumePrice.available === true,
        state: volumePriceLabel,
        detail: volumePriceDetail,
        confidenceAdjustment: Number(volumePrice.confidenceAdjustment) || 0,
      },
    ].filter(Boolean).forEach((factor) => {
      if (!contributorKeys.has(factor.key)) {
        visibleContributors.push(factor);
        contributorKeys.add(factor.key);
      }
    });
    const evidenceCoverage = Number.isFinite(Number(dec.evidenceCoverage)) ? Number(dec.evidenceCoverage) : 0;
    const readinessGates = Array.isArray(dec.readinessGates) ? dec.readinessGates : [];
    const riskPlan = dec.riskPlan && typeof dec.riskPlan === 'object' ? dec.riskPlan : {};
    const riskContext = {symbol: d.symbol || '', expiry: d.expiry || ''};
    const riskPlanKey = window.ptDecisionRiskPlanKey ? window.ptDecisionRiskPlanKey(dec, riskContext) : '';
    const riskAutoFillOn = window.ptIsRiskPlanAutoFillEnabled ? window.ptIsRiskPlanAutoFillEnabled() : false;
    const riskDraft = window.ptResolveDecisionRiskPlan
      ? window.ptResolveDecisionRiskPlan(d, dec, riskContext)
      : (window.ptGetDecisionRiskPlan ? window.ptGetDecisionRiskPlan(dec, riskContext) : {});
    const riskGateFields = {
      risk_invalidation: Boolean(String(riskDraft.invalidation || '').trim()),
      risk_position_size: Number.isInteger(Number(riskDraft.positionSizeLots)) && Number(riskDraft.positionSizeLots) > 0,
      risk_maximum_loss: Number.isFinite(Number(riskDraft.maximumLoss)) && Number(riskDraft.maximumLoss) > 0,
      risk_exit_plan: Boolean(String(riskDraft.exitPlan || '').trim()),
    };
    const outstandingReadiness = readinessGates.filter(g => {
      if (Object.prototype.hasOwnProperty.call(riskGateFields, g.key)) return !riskGateFields[g.key];
      return g.passed !== true;
    });
    const remainingBlocker = outstandingReadiness.map(g => g.detail || g.label).filter(Boolean).join('; ')
      || (dec.degraded ? 'Required decision evidence is missing.'
        : dec.conflictFlag ? 'Decision signals conflict.'
          : Number(dec.confidence) < 40 ? 'Decision confidence is below the execution threshold.'
            : (dec.actionType === 'WAIT' || isWaitAction) ? 'The decision engine is still at WAIT.' : '');
    const visibleTradeability = riskDraft.complete
      ? (dec.executionEligible === true ? 'PAPER READY' : 'CONDITIONAL')
      : tradeabilityLabel;
    const visibleTradeabilityReason = riskDraft.complete
      ? (dec.executionEligible === true
        ? 'Risk plan complete; user-triggered paper strategy is available.'
        : `Risk plan saved. Setup blocked: ${remainingBlocker || tradeabilityReason}`)
      : tradeabilityReason;
    const decisionDegraded = dec.degraded === true;
    const decisionMissing = Array.isArray(dec.missingInputs) ? dec.missingInputs : [];
    const feedState = (window.AppState && AppState.feedState) || {};
    const partialData = feedState.quality === 'PARTIAL';
    const partialMissing = Array.isArray(feedState.missing) ? feedState.missing : [];
    const signalObservedAt = (sigs.find(s=>s.observedAt) || {}).observedAt || dec.decisionTimestamp || '';
    const signalObservedLabel = signalObservedAt
      ? new Date(signalObservedAt).toLocaleTimeString('en-IN', {hour:'2-digit', minute:'2-digit', second:'2-digit'})
      : 'time unavailable';
    const signalFreshness = window.dashboardInstrumentMode === 'commodity'
      ? (document.getElementById('commodity-price-status')?.dataset.tone === 'live' ? 'MCX' : 'MCX DATA')
      : String(feedState.status || 'UNKNOWN').toUpperCase();

    const biasIsBull = bias === 'BULLISH';
    const biasIsBear = bias === 'BEARISH';
    const biasCardCls = biasIsBull ? 'bullish' : biasIsBear ? 'bearish' : 'neutral';
    const confColor  = conf >= 65 ? 'var(--pos)' : conf >= 40 ? 'var(--warn)' : 'var(--neg)';

    const sevDot = s => s === 'warn' ? '\u26A0' : s === 'ok' ? '\u2713' : '\u00B7';
    const sevClr = s => s === 'warn' ? 'var(--neg)' : s === 'ok' ? 'var(--pos)' : 'var(--text-tertiary)';

    // Strike-level signals are observations, not 32 independent decision
    // votes. Collapse repeated CE/PE structures into directional families
    // so agreement is visible before the raw audit trail.
    const classifyActiveSignal = (signal) => {
      const text = String(signal && signal.text || '').toLowerCase();
      if(/\b(ce|call)\b.*\b(writing|short build)/.test(text)) return {key:'ce-writing', label:'CE writing', direction:'bearish'};
      if(/\b(pe|put)\b.*\bunwind/.test(text)) return {key:'pe-unwinding', label:'PE unwinding', direction:'bearish'};
      if(/\b(pe|put)\b.*\b(writing|short build)/.test(text)) return {key:'pe-writing', label:'PE writing', direction:'bullish'};
      if(/\b(ce|call)\b.*\bunwind/.test(text)) return {key:'ce-unwinding', label:'CE unwinding', direction:'bullish'};
      if(/\b(ce|call)\b.*\b(buying|long build)/.test(text)) return {key:'ce-buying', label:'CE buying', direction:'bullish'};
      if(/\b(pe|put)\b.*\b(buying|long build)/.test(text)) return {key:'pe-buying', label:'PE buying', direction:'bearish'};
      return {key:'other', label:'Other evidence', direction:'neutral'};
    };
    const currentSigs = sigs.filter(signal => signal && signal.isCurrent !== false);
    const signalFamilies = new Map();
    currentSigs.forEach(signal => {
      const family = classifyActiveSignal(signal);
      const current = signalFamilies.get(family.key) || {...family, count:0};
      current.count += 1;
      signalFamilies.set(family.key, current);
    });
    const signalFamilySummaryHtml = [...signalFamilies.values()]
      .sort((a,b)=>b.count-a.count)
      .map(f => `<span class="signal-family-chip ${f.direction}" title="${escapeHtml(`${f.label}: ${f.count} active observation${f.count === 1 ? '' : 's'}`)}">${escapeHtml(f.label)} <strong>${f.count}</strong></span>`)
      .join('');
    const activeSignalCountLabel = currentSigs.length > 0 || !sigs.length
      ? `${currentSigs.length} observation${currentSigs.length === 1 ? '' : 's'}`
      : `${sigs.length} recent`;
    const directionalFamilies = [...signalFamilies.values()].filter(f => f.direction !== 'neutral');
    const bullishSignalCount = directionalFamilies.filter(f => f.direction === 'bullish').reduce((sum,f) => sum+f.count,0);
    const bearishSignalCount = directionalFamilies.filter(f => f.direction === 'bearish').reduce((sum,f) => sum+f.count,0);
    const directionalSignalCount = bullishSignalCount + bearishSignalCount;
    const dominantSignalDirection = bearishSignalCount > bullishSignalCount ? 'Bearish' : bullishSignalCount > bearishSignalCount ? 'Bullish' : 'Mixed';

    // ── Risk row (Trade Grade / IV Regime / CE Wall / PE Wall / Trap
    // Warning) — previously its own standalone "🛡️ Risk Dashboard"
    // section-card lower on the page (#sec-risk); folded up into the
    // Tier-1 verdict card as a second always-visible row so these get
    // seen without scrolling, instead of being one more competing card.
    // CE Wall/PE Wall pulled straight from d.ceWall/d.peWall — same
    // source as the R1/S1 cells in the S&R Levels grid below (they're
    // the same two numbers, just under their trading-desk names here vs.
    // support/resistance names there).
    const risk = d.risk || {};
    const ivRgColor = risk.ivRegime === 'Rich'
      ? 'var(--neg)'
      : risk.ivRegime === 'Cheap'
        ? 'var(--pos)'
        : (!risk.ivRegime || risk.ivRegime === 'Unavailable' || risk.ivRegime === '—')
          ? 'var(--text-tertiary)'
          : /%$/.test(String(risk.ivRegime))
            ? 'var(--text-primary)'
            : 'var(--warn)';
    const gradeColor = risk.tradeGrade && risk.tradeGrade.startsWith('A') ? 'var(--pos)' : risk.tradeGrade && risk.tradeGrade.startsWith('B') ? 'var(--warn)' : 'var(--text-tertiary)';
    const hasTrapWarn = risk.trapWarn && risk.trapWarn.toLowerCase() !== 'none';

    // PCR/VIX verdict fields carry a full narrative sentence (e.g. "0.85
    // — Balanced OI · no clear directional edge"), not a short number —
    // fine for the old wider layout, but it force-wraps to 2+ lines in
    // this compact 4-column strip and throws off the row's height/
    // alignment against the neighboring 2-line boxes. Show just the lead
    // figure/segment here; the full sentence is still reachable via the
    // title tooltip on hover.
    const shortVal = (s) => {
      if (!s) return '—';
      const idx = s.indexOf('—');
      return (idx > -1 ? s.slice(0, idx) : s).trim() || '—';
    };
    // Companion to shortVal — the narrative segment that shortVal trims
    // off, restored as its own clamped single line under the value/pair
    // lines rather than dropped. Clamped (not left to wrap freely) so a
    // long sentence can't blow the row height out again the way the
    // untruncated value did; full text still reachable via title tooltip.
    const explainVal = (s) => {
      if (!s) return '';
      const idx = s.indexOf('—');
      return idx > -1 ? s.slice(idx + 1).trim() : '';
    };
    const atm = (typeof activeAtm === 'function') ? activeAtm(d) : (d.atm || 0);

    const showRiskPlan = !d._currencyPayload && window.dashboardInstrumentMode !== 'currency' && !d.optionsUnavailable;
    const decisionEvidenceDetailsHtml = `<div id="decision-engine-evidence" class="decision-engine-evidence" role="tooltip">
        <div class="decision-engine-evidence-title">Decision Evidence · ${visibleContributors.length} factors</div>
        <div class="decision-engine-evidence-summary">
          <span><small>Coverage</small><strong>${evidenceCoverage}%</strong></span>
          <span><small>Grade</small><strong style="color:${gradeColor};">${risk.tradeGrade || '—'}</strong></span>
          <span><small>IV</small><strong style="color:${ivRgColor};">${risk.ivRegime || '—'}</strong></span>
        </div>
        <div class="decision-engine-evidence-columns">
          <section class="decision-engine-evidence-factors" aria-label="Directional evidence factors">
            <div class="decision-engine-evidence-factor-head"><span>Factor</span><span>Value</span><span>Weight</span></div>
            <div class="decision-engine-evidence-factor-list">
          ${visibleContributors.map(c => {
            if (c.role === 'confirmation') {
              const confirmationColor = /confirms/i.test(c.state) ? 'var(--pos)'
                : /conflicts|mixed/i.test(c.state) ? 'var(--neg)' : 'var(--text-tertiary)';
              const state = c.available ? c.state : (c.state || 'Unavailable');
              const adjustment = Number(c.confidenceAdjustment) || 0;
              const adjustmentLabel = adjustment ? ` · ${adjustment > 0 ? '+' : ''}${adjustment} confidence points` : '';
              return `<div class="decision-engine-evidence-factor-row decision-engine-evidence-confirmation" title="${escapeHtml(c.detail || '')}"><span class="decision-engine-evidence-factor-name">${escapeHtml(c.label)}</span><span class="decision-engine-evidence-factor-value" style="color:${confirmationColor};">${escapeHtml(state)}${adjustmentLabel}</span><strong class="decision-engine-evidence-factor-weight">—</strong></div>`;
            }
            const contribution = Number(c.weightedContribution);
            const weightPct = Number(c.weight) || 0;
            const baseWeightPct = Number(c.baseWeight);
            const available = c.available !== false && c.weightedContribution != null && Number.isFinite(contribution);
            const contextOnly = available && weightPct <= 0;
            const color = !available || contextOnly ? 'var(--text-tertiary)' : contribution > 0 ? 'var(--pos)' : contribution < 0 ? 'var(--neg)' : 'var(--text-tertiary)';
            const value = contextOnly
              ? 'Context only'
              : available ? `${contribution > 0 ? '+' : ''}${contribution.toFixed(5)}` : 'Unavailable';
            const weightTitle = ` title="${escapeHtml([c.rationale, Number.isFinite(baseWeightPct) ? `Baseline ${baseWeightPct}%. Effective ${weightPct}%.` : 'Weight unavailable.'].filter(Boolean).join(' '))}"`;
            return `<div class="decision-engine-evidence-factor-row"${weightTitle}><span class="decision-engine-evidence-factor-name">${escapeHtml(c.label || c.key || 'Evidence')}</span><span class="decision-engine-evidence-factor-value" style="color:${color};">${value}</span><strong class="decision-engine-evidence-factor-weight">${available ? `${weightPct}%` : '—'}</strong></div>`;
          }).join('')}
            </div>
            <details class="decision-engine-evidence-reason">
              <summary>How weights are applied</summary>
              <p>Baseline weights are heuristic. Available active factors are rescaled to 100%. Expiry and oversold checks can change the allocation. Confirmation factors adjust confidence separately.</p>
              ${visibleContributors.filter(c => c.role !== 'confirmation' && c.rationale).map(c => `<p><strong>${escapeHtml(c.label)}</strong> · ${escapeHtml(c.rationale)}${c.baseWeight != null ? ` Baseline ${Number(c.baseWeight)}%.` : ''}</p>`).join('')}
            </details>
          </section>
          <section class="decision-engine-evidence-context" aria-label="Decision context and readiness">
            <div class="decision-engine-evidence-reason">${escapeHtml(visibleTradeabilityReason)}</div>
            ${readinessGates.length ? `<div class="decision-engine-evidence-title">Readiness checks</div>
              <div class="decision-engine-evidence-list">${readinessGates.map(g => {
                const riskGate = Object.prototype.hasOwnProperty.call(riskGateFields, g.key);
                const passed = riskGate ? riskGateFields[g.key] : g.passed === true;
                const state = passed ? 'Pass' : riskGate ? 'Required' : g.available === false ? 'Unavailable / required' : 'Check';
                return `<div class="decision-engine-evidence-row"><span>${escapeHtml(g.label || g.key || 'Check')}<small>${escapeHtml(g.detail || '')}</small></span><strong>${state}</strong></div>`;
              }).join('')}</div>` : ''}
            ${riskDraft.missing && riskDraft.missing.length ? `<div class="decision-engine-evidence-reason">Before entry, complete: ${riskDraft.missing.map(escapeHtml).join(', ')}. These are mandatory per-trade checks and are not part of the directional score.${showRiskPlan ? ` <button type="button" class="decision-risk-plan-trade-link" onclick="desktopPrimaryNav('trade', document.querySelector('[data-primary-nav=&quot;trade&quot;]'))">Complete in Trade →</button>` : ''}</div>` : ''}
            <div class="decision-engine-evidence-execution"><span>Execution</span><strong>${confirmationLevels.belowSupport != null || confirmationLevels.aboveResistance != null
                  ? `${tradeability === 'NO_TRADE' ? 'Upgrade when' : 'Confirm at'} ${confirmationLevels.belowSupport != null ? `below ${fmtI(confirmationLevels.belowSupport)}` : ''}${confirmationLevels.belowSupport != null && confirmationLevels.aboveResistance != null ? ' · ' : ''}${confirmationLevels.aboveResistance != null ? `above ${fmtI(confirmationLevels.aboveResistance)}` : ''}`
                  : `ATM ${confirmationLevels.atm != null ? fmtI(confirmationLevels.atm) : '—'}`}</strong></div>
            ${actionTip ? `<div class="decision-engine-evidence-reason">${escapeHtml(actionTip)}</div>` : ''}
            <div class="decision-engine-evidence-footer">
              <span>${sigs.length} signals · ${bullishSignalCount} bullish · ${bearishSignalCount} bearish</span>
              <span>Feed ${escapeHtml(signalFreshness)} · observed ${escapeHtml(signalObservedLabel)}</span>
            </div>
            ${decisionMissing.length ? `<div class="decision-engine-evidence-missing">Missing inputs: ${decisionMissing.map(escapeHtml).join(', ')}</div>` : ''}
          </section>
        </div>
    </div>`;

    // Use the wall strikes computed from the coherent backend snapshot.
    // Recomputing them here from the filtered, incrementally patched chain
    // made a partial broker tick briefly become the largest OI row; the
    // next complete snapshot then restored the real wall, causing a visible
    // one-frame jump. The chain is used only to obtain the OI displayed next
    // to the authoritative wall strike.
    // Walls are the highest-OI strikes — usually far OTM, outside the
    // visible getFilteredChain() window, so the OI lookup must use the
    // FULL d.chain or the wall strike resolves to no row and shows '—'.
    const wallChain = Array.isArray(d.chain) && d.chain.length
      ? d.chain
      : ((typeof getFilteredChain === 'function') ? getFilteredChain(d) : []);
    const wallRow = strike => wallChain.find(row => Number(row.strike) === Number(strike));
    const ceWallStrike = Number(d.ceWall) || null;
    const peWallStrike = Number(d.peWall) || null;
    // A keyed delta can briefly leave the authoritative wall outside the
    // currently filtered rows. Missing is not zero OI: keep the last valid
    // value for that same side/strike until a positive replacement arrives.
    // Keying by strike prevents an old wall's OI leaking into a new wall.
    this._wallOiCache = this._wallOiCache || { ce: new Map(), pe: new Map() };
    this._wallPremCache = this._wallPremCache || { ce: new Map(), pe: new Map() };
    const stableWallMetric = (cache, side, strike, value) => {
      if (strike == null) return null;
      const current = Number(value);
      if (Number.isFinite(current) && current > 0) {
        cache[side].set(strike, current);
        return current;
      }
      return cache[side].get(strike) ?? null;
    };
    const rowSidePremium = (row, side) => {
      if (!row) return null;
      const lockedField = side === 'ce' ? 'cePremiumLocked' : 'pePremiumLocked';
      const lockedVal = Number(row[lockedField]);
      if (Number.isFinite(lockedVal) && lockedVal >= 0) return lockedVal;
      const oiVal = Number(row[side === 'ce' ? 'ceOI' : 'peOI']);
      const ltpVal = Number(row[side === 'ce' ? 'ceLTP' : 'peLTP']);
      if (Number.isFinite(oiVal) && oiVal > 0 && Number.isFinite(ltpVal) && ltpVal >= 0) {
        return oiVal * ltpVal;
      }
      return null;
    };
    const resolveCapitalWallStrike = (side, explicitStrike) => {
      const explicit = Number(explicitStrike);
      if (Number.isFinite(explicit) && explicit > 0) return explicit;
      let bestStrike = null, bestPrem = -1;
      const refSpot = Number(d.spot);
      wallChain.forEach(row => {
        const k = Number(row && row.strike);
        if (!Number.isFinite(k)) return;
        if (Number.isFinite(refSpot) && refSpot > 0) {
          if (side === 'ce' && k < refSpot) return;
          if (side === 'pe' && k > refSpot) return;
        }
        const prem = rowSidePremium(row, side);
        if (prem != null && prem > bestPrem) {
          bestPrem = prem;
          bestStrike = k;
        }
      });
      return bestStrike;
    };
    const buildWallSide = (side, oiStrikeRaw, capStrikeExplicit) => {
      const oiStrike = Number(oiStrikeRaw) || null;
      const capStrike = resolveCapitalWallStrike(side, capStrikeExplicit);
      const oiRow = oiStrike == null ? null : wallRow(oiStrike);
      const capRow = capStrike == null ? null : wallRow(capStrike);
      const oiField = side === 'ce' ? 'ceOI' : 'peOI';
      const oiVal = stableWallMetric(this._wallOiCache, side, oiStrike, oiRow ? oiRow[oiField] : null);
      const oiPrem = stableWallMetric(this._wallPremCache, side, oiStrike, rowSidePremium(oiRow, side));
      const capPrem = stableWallMetric(this._wallPremCache, side, capStrike, rowSidePremium(capRow, side));
      let sideTotalPrem = 0, hasPrem = false;
      wallChain.forEach(row => {
        const p = rowSidePremium(row, side);
        if (p != null) { sideTotalPrem += p; hasPrem = true; }
      });
      return {
        oiStrike,
        oiVal,
        oiPrem,
        capStrike,
        capPrem,
        sideTotalPrem: hasPrem && sideTotalPrem > 0 ? sideTotalPrem : null,
      };
    };
    const ceWallData = buildWallSide('ce', ceWallStrike, d.capitalCeWallStrike);
    const peWallData = buildWallSide('pe', peWallStrike, d.capitalPeWallStrike);
    const wallBuild = {
      ceStrike: ceWallData.oiStrike,
      ceVal: ceWallData.oiVal,
      peStrike: peWallData.oiStrike,
      peVal: peWallData.oiVal,
      ce: ceWallData,
      pe: peWallData,
    };

    // ── SHORT HORIZON ─────────────────────────────────────────
    // Forward-looking 2–3 minute observation. This is deliberately
    // separate from Evidence Confidence: confidence describes the
    // current decision, while probability describes experimental
    // short-horizon move likelihood.
    const sh = dec.shortHorizon || {};
    const shPrice = sh.price || {};
    const shOi = sh.oi || {};
    const shFutures = sh.futures || {};
    const shCompression = sh.compression || {};

    const shDirection = String(sh.direction || 'NEUTRAL').toUpperCase();
    const shState = String(sh.state || 'NEUTRAL').toUpperCase();
    const shStateLabel = shDirection === 'NEUTRAL' && shState === 'NEUTRAL'
      ? 'No strong pressure'
      : shState.replaceAll('_', ' ');

    const shProbability = Number.isFinite(Number(sh.probability))
      ? Number(sh.probability)
      : 0;

    const shScore = Number.isFinite(Number(sh.score))
      ? Number(sh.score)
      : 0;

    const shVelocity = Number.isFinite(Number(shPrice.velocityPctPerMin))
      ? Number(shPrice.velocityPctPerMin)
      : 0;

    const shAcceleration = Number.isFinite(Number(shPrice.accelerationPctPerMin2))
      ? Number(shPrice.accelerationPctPerMin2)
      : 0;

    const shDirectionColor =
      shDirection === 'UP' ? 'var(--pos)' :
      shDirection === 'DOWN' ? 'var(--neg)' :
      'var(--text-tertiary)';

    const shStateColor =
      shState === 'MOVE' ? shDirectionColor :
      shState === 'BREAKOUT_TRIGGER' ? 'var(--warn)' :
      shState === 'PRESSURE_BUILDING' ? 'var(--warn)' :
      'var(--text-tertiary)';

    const shCompressionText =
      shCompression.active && shCompression.expanding
        ? 'Active → Expanding'
        : shCompression.active
          ? 'Active'
          : shCompression.expanding
            ? 'Expanding'
            : 'Inactive';

    // Human-readable reasons computed by detect_short_horizon() — surfaced
    // as chips so the card explains itself instead of only showing numbers.
    const shEvidence = Array.isArray(sh.evidence)
      ? sh.evidence.filter(e => typeof e === 'string' && e.trim()
        && !(shDirection === 'NEUTRAL' && /no strong short[- ]horizon pressure/i.test(e)))
      : [];

    const shPct = v => (v != null && Number.isFinite(Number(v))) ? `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(3)}%` : '—';
    const shMoveColor = v => (v != null && Number.isFinite(Number(v)) && Number(v) !== 0)
      ? (Number(v) > 0 ? 'var(--pos)' : 'var(--neg)')
      : 'var(--text-primary)';

    const shHasData = !!dec.shortHorizon
      || window.dashboardInstrumentMode === 'equity'
      || window.dashboardInstrumentMode === 'commodity';
    const shAvailable = !!dec.shortHorizon;

    // Track-record line from the recorder's resolved outcomes. Fetched
    // once per symbol (5-minute cache) — observation-only, never feeds
    // the decision. Only the equity pipeline records observations.
    const shCalSymbol = (window.dashboardInstrumentMode || 'equity') === 'equity'
      ? String(d.symbol || '').toUpperCase()
      : '';
    if (shCalSymbol && shAvailable) this._ensureShCalibration(shCalSymbol);
    const shCal = shCalSymbol ? (this._shCal || {})[shCalSymbol] : null;
    const shCalHorizon = shCal && shCal.horizons
      ? (shCal.horizons['15m'] && shCal.horizons['15m'].calls >= 10
        ? ['15m', shCal.horizons['15m']]
        : shCal.horizons['5m'] && shCal.horizons['5m'].calls >= 10
          ? ['5m', shCal.horizons['5m']]
          : ['3m', shCal.horizons['3m']])
      : null;
    const shCalHorizonLabel = shCalHorizon ? shCalHorizon[0] : '5m';
    const shCalStat = shCalHorizon ? shCalHorizon[1] : null;
    const shCalBuckets = shCalStat && Array.isArray(shCalStat.buckets) ? shCalStat.buckets : [];
    const shCalLine = shCalStat && shCalStat.calls >= 10 && shCalStat.accuracy != null
      ? `Track record · ${shCalStat.calls} resolved · ${Math.round(shCalStat.accuracy * 100)}% hit @ +${shCalHorizonLabel}`
      : '';
    const shCalTitle = shCalBuckets
      .filter(b => b && b.calls > 0)
      .map(b => `|score| ${Number(b.minScore).toFixed(2)}–${Number(b.maxScore) > 1 ? '1.0' : Number(b.maxScore).toFixed(2)}: ${Math.round((b.accuracy || 0) * 100)}% (n=${b.calls})`)
      .join(' · ');
    const shHasOsc = shAvailable && Object.prototype.hasOwnProperty.call(sh, 'oscillatingRange');
    const shOsc = (shHasOsc && sh.oscillatingRange && typeof sh.oscillatingRange === 'object') ? sh.oscillatingRange : {};
    const shOscStatus = String(shOsc.status || 'Insufficient history');
    const shOscColor = shOscStatus === 'Trending Up'
      ? 'var(--pos)'
      : shOscStatus === 'Trending Down'
        ? 'var(--neg)'
        : (shOscStatus === 'Oscillating range' || shOscStatus === 'Tight coil')
          ? 'var(--warn)'
          : shOscStatus === 'Early range'
            ? 'var(--info)'
            : 'var(--text-tertiary)';
    const shOscHasRange = shOsc.rangePoints != null && Number.isFinite(Number(shOsc.rangePoints));
    const shOscPos = shOsc.positionPct != null && Number.isFinite(Number(shOsc.positionPct))
      ? Math.max(0, Math.min(100, Number(shOsc.positionPct)))
      : null;
    const shOscZone = String(shOsc.zone || '');
    const shOscRate = shOsc.reversalsPerHour != null && Number.isFinite(Number(shOsc.reversalsPerHour))
      ? Number(shOsc.reversalsPerHour)
      : null;
    const shOscDuration = Number(shOsc.durationMinutes) || 0;
    const shOscDurationLabel = shOscDuration >= 60
      ? `${Math.floor(shOscDuration / 60)}h ${shOscDuration % 60}m`
      : `${shOscDuration}m`;
    const shRepeated = shOsc.repeatedRange && typeof shOsc.repeatedRange === 'object' ? shOsc.repeatedRange : null;
    const shRepeatedAlert = shRepeated && shRepeated.detected && Number(shRepeated.occasionCount) > 2
      ? `Repeated range alert · ${Number(shRepeated.occasionCount)} occasions in ${fmtN(shRepeated.lower, 2)}–${fmtN(shRepeated.upper, 2)}`
      : '';
    const shOscDetailNote = shOscHasRange
      ? `${shOsc.description || 'Multi-hour intraday price range.'} ${shOsc.reversalCount || 0} confirmed reversals over ${shOscDurationLabel}; observational context, not a breakout prediction.`
      : `${shOsc.description || 'Collecting intraday price history.'} Collected ${shOscDurationLabel} of minute history (${shOsc.sampleCount || 0} samples); at least 15 minutes are required for an early band.`;
    const autoStrategy = dec.autoStrategy && typeof dec.autoStrategy === 'object' ? dec.autoStrategy : {};

    const riskExample = window.ptComputeAutoRiskPlan ? window.ptComputeAutoRiskPlan(d, dec) : null;
    const fmtExampleLevel = (n) => Number(n).toLocaleString('en-IN', {
      maximumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2,
    });
    const lotSizeNum = Number(d.lotSize);
    const exampleLots = riskExample?.positionSizeLots || '1';
    const exampleMaxLossNum = riskExample?.maximumLoss || (autoStrategy.maxLoss != null && Number.isFinite(Number(autoStrategy.maxLoss)) && Number(autoStrategy.maxLoss) > 0
      ? Math.round(Number(autoStrategy.maxLoss))
      : autoStrategy.netPremium != null && Number.isFinite(Number(autoStrategy.netPremium)) && Number(autoStrategy.netPremium) !== 0 && Number.isFinite(lotSizeNum) && lotSizeNum > 0
        ? Math.max(100, Math.round(Math.abs(Number(autoStrategy.netPremium)) * lotSizeNum * 0.5))
        : Math.max(500, Math.round((Number.isFinite(lotSizeNum) && lotSizeNum > 0 ? lotSizeNum : 50) * 35)));
    const exampleInvalidation = riskExample?.invalidation || (biasIsBull
      ? (wallBuild.peStrike != null ? `Spot below ${fmtExampleLevel(wallBuild.peStrike)} (PE wall)` : atm ? `Spot below ${fmtExampleLevel(atm)}` : 'Spot breaks intraday support')
      : biasIsBear
        ? (wallBuild.ceStrike != null ? `Spot above ${fmtExampleLevel(wallBuild.ceStrike)} (CE wall)` : atm ? `Spot above ${fmtExampleLevel(atm)}` : 'Spot breaks intraday resistance')
        : (wallBuild.peStrike != null && wallBuild.ceStrike != null
          ? `Spot breaks ${fmtExampleLevel(wallBuild.peStrike)}–${fmtExampleLevel(wallBuild.ceStrike)} range`
          : atm ? `Spot breaks outside ${fmtExampleLevel(atm)} straddle band` : 'Spot breaks intraday range'));
    const exampleTarget = biasIsBull && wallBuild.ceStrike != null
      ? `target ${fmtExampleLevel(wallBuild.ceStrike)} (CE wall)`
      : biasIsBear && wallBuild.peStrike != null
        ? `target ${fmtExampleLevel(wallBuild.peStrike)} (PE wall)`
        : 'target 50% max profit';
    const commodityExitTime = typeof getCommodityIntradayExitTime === 'function' ? getCommodityIntradayExitTime() : '23:15';
    const exampleExitPlan = riskExample?.exitPlan || `Stop at invalidation or ₹${fmtExampleLevel(exampleMaxLossNum)}; ${exampleTarget}; exit by ${isCommodity ? commodityExitTime : '15:15'}`;
    const lotHint = riskExample?.lotHint || (Number.isFinite(lotSizeNum) && lotSizeNum > 0 ? `1 (${lotSizeNum.toLocaleString('en-IN')} qty/lot)` : '1 lot');

    const capitalConfirmation = d.capitalConfirmation || {};
    const futuresOptionsDiv = d.futuresOptionsDivergence || {};
    const confirmationStatus = futuresOptionsDiv.status || capitalConfirmation.confirmation || 'Confirmation unavailable';
    const confirmationTone = /aligned|confirmed/i.test(confirmationStatus)
      ? 'positive'
      : /divergence|conflict|futures.*\+.*options/i.test(confirmationStatus)
        ? 'caution'
        : 'neutral';
    const confirmationTitle = futuresOptionsDiv.description
      || capitalConfirmation.confirmation
      || 'Compare price action with futures and option activity.';

    const shGlanceChips = this._buildGlanceChipsHtml(d);

    const riskPlanHtml = showRiskPlan ? `
        <details class="decision-risk-plan" data-risk-plan data-risk-plan-key="${escapeHtml(riskPlanKey)}" data-risk-symbol="${escapeHtml(riskContext.symbol)}" data-risk-expiry="${escapeHtml(riskContext.expiry)}" data-execution-eligible="${dec.executionEligible === true}" data-blocking-reason="${escapeHtml(remainingBlocker || tradeabilityReason)}" aria-label="Per-trade risk plan" ${riskDraft.complete ? '' : 'open'}>
          <summary class="decision-risk-plan-heading"><strong>${riskDraft.complete ? 'Per-trade risk plan' : 'Before entry: complete your risk plan'}</strong><span class="decision-risk-plan-state">${riskDraft.complete ? (dec.executionEligible ? 'Complete' : 'Plan complete · setup blocked') : 'Required'}</span></summary>
          <div class="decision-risk-plan-help">
            <span>Type your own limits and exit conditions, or let the algo auto-fill from capital &amp; OI levels.</span>
            <span class="decision-risk-plan-actions">
              <button type="button" class="decision-risk-plan-autofill-btn${riskAutoFillOn ? ' active' : ''}" aria-pressed="${riskAutoFillOn ? 'true' : 'false'}" onclick="ptToggleDecisionRiskPlanAutoFill(this)" title="Automatically compute and keep all four fields filled using 1.5% capital sizing and live OI levels unless manually edited">${riskAutoFillOn ? 'Auto-fill: ON' : 'Auto-fill: OFF'}</button>
              <button type="button" class="decision-risk-plan-example-btn" onclick="ptFillDecisionRiskPlanExample(this)" title="Populate all four fields once with an example based on the current setup — review and adjust to your own limits">Fill example</button>
            </span>
          </div>
          <div class="decision-risk-plan-grid">
            <label>1 · Invalidation point<input data-risk-field="invalidation" data-risk-example="${escapeHtml(exampleInvalidation)}" type="text" value="${escapeHtml(riskDraft.invalidation || '')}" placeholder="e.g. ${escapeHtml(exampleInvalidation)}" oninput="ptSaveDecisionRiskPlan(this)"><small>What price or event proves the setup wrong?</small></label>
            <label>2 · Position size<input data-risk-field="positionSizeLots" data-risk-example="${exampleLots}" type="number" min="1" step="1" value="${escapeHtml(riskDraft.positionSizeLots || '')}" placeholder="e.g. ${escapeHtml(lotHint)}" oninput="ptSaveDecisionRiskPlan(this)"><small>How many lots will you take?</small></label>
            <label>3 · Maximum loss<input data-risk-field="maximumLoss" data-risk-example="${exampleMaxLossNum}" type="number" min="0.01" step="0.01" value="${escapeHtml(riskDraft.maximumLoss || '')}" placeholder="e.g. ${exampleMaxLossNum}" oninput="ptSaveDecisionRiskPlan(this)"><small>Largest loss you will accept (₹).</small></label>
            <label>4 · Exit plan<input data-risk-field="exitPlan" data-risk-example="${escapeHtml(exampleExitPlan)}" type="text" value="${escapeHtml(riskDraft.exitPlan || '')}" placeholder="e.g. ${escapeHtml(exampleExitPlan)}" oninput="ptSaveDecisionRiskPlan(this)"><small>State your stop, target, and time exit.</small></label>
          </div>
          <div class="decision-risk-plan-status" aria-live="polite">${riskDraft.complete ? (dec.executionEligible ? (riskDraft.source === 'algo' ? 'Auto-filled by risk algo (1.5% capital cap). Review or edit anytime; user-triggered paper strategy is available.' : 'Saved for this setup. The user-triggered paper strategy is available.') : `${riskDraft.source === 'algo' ? 'Auto-filled by risk algo' : 'Saved'}. Setup blocked: ${escapeHtml(remainingBlocker || tradeabilityReason)}`) : `Complete ${riskDraft.missing && riskDraft.missing.length ? riskDraft.missing.map(escapeHtml).join(', ') : 'all four fields'} to enable the user-triggered paper strategy action.`}</div>
        </details>` : '';

    const shortHorizonOpen = Boolean(window._marketDisclosureState?.shortHorizon);
    const shSummaryScore = shAvailable ? `${shScore >= 0 ? '+' : ''}${shScore.toFixed(2)}` : '—';
    const shSummaryVel = shAvailable ? `${shVelocity >= 0 ? '+' : ''}${shVelocity.toFixed(3)}%/m` : '—';
    const shSummaryConfirm = shAvailable
      ? `OI ${shOi.confirmed ? '✓' : '·'} · Fut ${shFutures.confirmed ? '✓' : '·'}`
      : 'Collecting';
    const shSummaryOscBand = shOscHasRange
      ? `${fmtN(shOsc.lower, 0)}–${fmtN(shOsc.upper, 0)}${shOscPos != null ? ` (${Math.round(shOscPos)}%)` : ''}`
      : '';
    const shRepeatedShort = shRepeated && shRepeated.detected && Number(shRepeated.occasionCount) > 2
      ? `${Number(shRepeated.occasionCount)}x stall`
      : '';
    const shHorizonText = String(sh.horizon || '5–15m');
    const shHoverPopoverHtml = shAvailable ? `
      <div class="short-horizon-hover-popover" role="tooltip">
        <div class="short-horizon-hover-head">
          <span>Short Horizon · ${escapeHtml(shHorizonText)}</span>
          <strong style="color:${shDirectionColor};">${escapeHtml(shDirection)}${shDirection === 'NEUTRAL' ? '' : ` · ${shProbability}%`}</strong>
        </div>
        <div class="short-horizon-hover-meta">
          <span>Score <strong>${escapeHtml(shSummaryScore)}</strong></span>
          <span>Vel <strong>${escapeHtml(shSummaryVel)}</strong></span>
          <span>Confirm <strong>${escapeHtml(shSummaryConfirm)}</strong></span>
          ${shCompression.active || shCompression.expanding ? `<span>Comp <strong>${escapeHtml(shCompressionText)}</strong></span>` : ''}
        </div>
        ${shEvidence.length ? `<div class="short-horizon-hover-evidence">${shEvidence.slice(0, 3).map(item => `<span>• ${escapeHtml(item)}</span>`).join('')}</div>` : `<div class="short-horizon-hover-note">${escapeHtml(shStateLabel)}${shSummaryOscBand ? ` · Range ${escapeHtml(shSummaryOscBand)}` : ''}</div>`}
      </div>` : `
      <div class="short-horizon-hover-popover" role="tooltip">
        <div class="short-horizon-hover-head"><span>Short Horizon · ${escapeHtml(shHorizonText)}</span></div>
        <div class="short-horizon-hover-note">Collecting ${escapeHtml(shHorizonText)} minute closes and flow inputs.</div>
      </div>`;

    const paColor = priceAction?.state === 'confirms' ? 'var(--pos)'
      : priceAction?.state === 'conflicts' || priceAction?.state === 'mixed' ? 'var(--neg)' : 'var(--text-tertiary)';
    const paAdj = Number(priceAction?.confidenceAdjustment) || 0;
    const paStateText = `${priceActionLabel}${paAdj ? ` (${paAdj > 0 ? '+' : ''}${paAdj})` : ''}`;
    const vpColor = volumePrice?.state === 'confirms' ? 'var(--pos)'
      : volumePrice?.state === 'conflicts' || volumePrice?.state === 'mixed' ? 'var(--neg)' : 'var(--text-tertiary)';
    const vpAdj = Number(volumePrice?.confidenceAdjustment) || 0;
    const vpStateText = `${volumePriceLabel}${vpAdj ? ` (${vpAdj > 0 ? '+' : ''}${vpAdj})` : ''}`;
    const regimeText = (d.marketRegime && d.marketRegime.regime) ? String(d.marketRegime.regime) : '—';
    const confirmationCardRows = [
      `<div class="dec-confirm-row" title="${escapeHtml((priceAction?.evidence || []).join(' · ') || priceAction?.keyLevelState || '')}"><span>Price action</span><strong style="color:${paColor};">${escapeHtml(paStateText)}</strong></div>`,
      `<div class="dec-confirm-row" title="${escapeHtml(volumePriceDetail)}"><span>Volume + price</span><strong style="color:${vpColor};">${escapeHtml(vpStateText)}</strong></div>`,
      `<div class="dec-confirm-row"><span>Trade Grade / IV</span><strong><span style="color:${gradeColor};">${escapeHtml(risk.tradeGrade || '—')}</span> · <span style="color:${ivRgColor};">${escapeHtml(risk.ivRegime || '—')}</span></strong></div>`,
      `<div class="dec-confirm-row"><span>Futures regime</span><strong>${escapeHtml(regimeText)}</strong></div>`,
    ].join('');
    const execLevelText = confirmationLevels.belowSupport != null || confirmationLevels.aboveResistance != null
      ? `${confirmationLevels.belowSupport != null ? `Below ${fmtI(confirmationLevels.belowSupport)}` : ''}${confirmationLevels.belowSupport != null && confirmationLevels.aboveResistance != null ? ' · ' : ''}${confirmationLevels.aboveResistance != null ? `Above ${fmtI(confirmationLevels.aboveResistance)}` : ''}`
      : `ATM ${confirmationLevels.atm != null ? fmtI(confirmationLevels.atm) : '—'}`;
    const confirmationDockCardHtml = `
      <section class="decision-confirmation-card" aria-label="Price confirmation and trade profile">
        <div class="decision-confirmation-card-head">
          <span class="decision-flow-label">Price Confirmations</span>
          <small class="decision-confirmation-cov">${evidenceCoverage}% cov</small>
        </div>
        <div class="dec-confirm-list">${confirmationCardRows}</div>
        <div class="dec-confirm-exec"><span>Confirm levels</span><strong>${escapeHtml(execLevelText)}</strong></div>
      </section>`;

    const enginePickName = String(dec.suggestedStrategy || autoStrategy.name || '').trim();
    const waitState = dec.actionType === 'WAIT' || isWaitAction;
    const actionSubText = enginePickName
      ? (actionLabel.toLowerCase().includes(enginePickName.toLowerCase()) ? '\u00a0' : enginePickName)
      : (waitState ? 'Standby' : 'Signal active');
    const weightedTotal = visibleContributors.some(c => c && c.role !== 'confirmation' && c.available !== false && c.weightedContribution != null && Number.isFinite(Number(c.weightedContribution)))
      ? visibleContributors.reduce((sum, c) => sum + ((c && c.role !== 'confirmation' && c.available !== false && c.weightedContribution != null && Number.isFinite(Number(c.weightedContribution))) ? Number(c.weightedContribution) : 0), 0)
      : (Number.isFinite(Number(dec.compositeScore)) ? Number(dec.compositeScore) : null);
    const netScoreText = weightedTotal != null ? `${weightedTotal >= 0 ? '+' : '−'}${Math.abs(weightedTotal).toFixed(2)}` : '—';
    const netScoreColor = weightedTotal == null
      ? 'var(--text-tertiary)'
      : weightedTotal > 0.05 ? 'var(--pos)' : weightedTotal < -0.05 ? 'var(--neg)' : 'var(--text-secondary)';
    const gatesTotal = readinessGates.length;
    const gatesPassed = Math.max(0, gatesTotal - outstandingReadiness.length);
    const actionToneColor = isWaitAction
      ? 'var(--warn)'
      : biasIsBull ? 'var(--pos)' : biasIsBear ? 'var(--neg)' : 'var(--text-primary)';
    const readinessStateText = gatesTotal > 0
      ? `${gatesPassed}/${gatesTotal} pass`
      : (waitState ? 'Standby' : `${evidenceCoverage}% cov`);
    const readinessSubText = hasTrapWarn
      ? '⚠ Trap risk'
      : conflict
        ? '⚡ Conflict'
        : riskDraft.complete && dec.executionEligible
          ? 'Paper ready'
          : (outstandingReadiness[0]?.label || (waitState ? 'On hold' : 'Check gates'));
    const decisionEngineCriticalHtml = `
      <div class="decision-engine-critical-grid" aria-label="Critical decision metrics">
        <div class="decision-engine-critical-tile" title="${escapeHtml(enginePickName || act)}">
          <span>Action</span>
          <strong style="color:${actionToneColor};">${escapeHtml(actionLabel)}</strong>
          <small>${escapeHtml(actionSubText)}</small>
        </div>
        <div class="decision-engine-critical-tile" title="Weighted composite direction score and active signals">
          <span>Net Score</span>
          <strong style="color:${netScoreColor};">${netScoreText}</strong>
          <small>${evidenceCoverage}% cov${directionalSignalCount ? ` · ${bullishSignalCount}B/${bearishSignalCount}S` : ''}</small>
        </div>
        <div class="decision-engine-critical-tile" title="${escapeHtml(remainingBlocker || 'All execution readiness checks clear')}">
          <span>Readiness</span>
          <strong style="color:${gatesTotal > 0 && gatesPassed === gatesTotal ? 'var(--pos)' : hasTrapWarn || conflict ? 'var(--warn)' : 'var(--text-primary)'};">${escapeHtml(readinessStateText)}</strong>
          <small>${escapeHtml(readinessSubText)}</small>
        </div>
      </div>`;
    const historicalExperienceHtml = this._buildHistoricalExperienceHtml(d, dec);

    return `
<!-- Single root wrapper is required here: chain-renderer.js's live-tick
     path does document.getElementById('sec-decision').outerHTML =
     renderDecisionBoxHtml(d) — a one-node-for-one-node swap. Returning two
     sibling top-level elements (the .verdict card + the Decision Detail
     <details>) broke that contract — only the element carrying the
     #sec-decision id got replaced each tick, while the <details> sibling
     inserted next to it was never targeted for removal, so a new one
     piled up on top of the last on every single tick. Wrapping both in
     one #sec-decision container restores the 1-for-1 swap. -->
<div id="sec-decision">

  <!-- ── TIER 1 — the decision, at a glance. Header row: label + big bias
       call (left), Confidence + action message stacked as two lines
       (center-right), Trade Grade alone (far right). Strip below: PCR /
       India VIX (with IV Regime as an inline badge) / Max Pain + ATM
       Strike stacked / CE Wall + PE Wall stacked — Spot dropped from this
       strip since the top bar's big spot readout already covers it (see
       renderTopBarHtml/renderIndexTicker in dashboard.js). Trade Grade/IV
       Regime/CE Wall/PE Wall are folded up from the standalone Risk
       Dashboard section, which has been removed (see chain-renderer.js);
       Trap Warning from that same section moved to the Decision Detail
       collapsible below instead, since it's supporting detail rather than
       an at-a-glance number. Everything else that used to live in this
       card (Active Signals, the Verdicts breakdown, S&R Levels, Strategy
       name) is likewise supporting detail, so it moved to Decision Detail
       — same Tier-3 treatment as ATM Greeks / IV vs HV further down the
       page. ── -->
  <div id="decision-engine-card" class="verdict ${biasCardCls}${d.optionsUnavailable ? ' options-unavailable' : ''}">
    <div class="verdict-top">
      <div class="verdict-decision-core">
        <div class="verdict-heading-row">
          <div class="verdict-label">Decision Engine</div>
          <div class="verdict-reason-hover">
            <button type="button" class="verdict-tradeability ${riskDraft.complete ? 'conditional' : tradeabilityCls}" data-default-label="${escapeHtml(tradeabilityLabel)}" data-default-class="${escapeHtml(tradeabilityCls)}" aria-expanded="false" aria-describedby="decision-engine-evidence" title="Hover or click for decision evidence and blockers">
              ${visibleTradeability}
            </button>
            ${decisionEvidenceDetailsHtml}
          </div>
          <div class="verdict-confidence-chip" title="Decision confidence"><span>CONF</span><strong>${conf}%</strong></div>
        </div>
        <div class="verdict-call verdict-bias">${bias}${str?` · <span class="verdict-bias-strength">${str}</span>`:''}${conflict?' ⚡':''}</div>
        ${d.futSignal && d.futSignal !== bias ? `<div class="verdict-fut">Fut: <strong style="color:${biasCls(d.futSignal).includes('bull')?'var(--pos)':biasCls(d.futSignal).includes('bear')?'var(--neg)':'var(--warn)'}">${d.futSignal}</strong></div>` : ''}
        ${decisionEngineCriticalHtml}
        ${historicalExperienceHtml}
      </div>
      ${(() => {
        const mpVal = d.maxPain != null ? Number(d.maxPain) : null;
        const mpDetails = d.maxPainDetails && typeof d.maxPainDetails === 'object' ? d.maxPainDetails : null;
        let ceWorthZero = mpDetails ? Number(mpDetails.ceWorthlessAbove) : NaN;
        let peWorthZero = mpDetails ? Number(mpDetails.peWorthlessBelow) : NaN;
        let isPremiumAdjusted = Boolean(mpDetails && mpDetails.premiumAdjusted);
        if ((!Number.isFinite(ceWorthZero) || !Number.isFinite(peWorthZero)) && mpVal != null && Array.isArray(d.chain)) {
          ceWorthZero = 0;
          peWorthZero = 0;
          d.chain.forEach(row => {
            const k = Number(row && row.strike);
            if (!Number.isFinite(k)) return;
            const cOi = Math.max(0, Number(row.ceOI) || 0);
            const pOi = Math.max(0, Number(row.peOI) || 0);
            const cLtp = Math.max(0, Number(row.ceLTP) || 0);
            const pLtp = Math.max(0, Number(row.peLTP) || 0);
            if (cLtp > 0 || pLtp > 0) isPremiumAdjusted = true;
            if (k >= mpVal) ceWorthZero += cOi * cLtp;
            if (k <= mpVal) peWorthZero += pOi * pLtp;
          });
        }
        const totalWorthZero = (Number.isFinite(ceWorthZero) ? ceWorthZero : 0) + (Number.isFinite(peWorthZero) ? peWorthZero : 0);
        const hasWorthZero = mpVal != null && totalWorthZero > 0;
        const aboveMaxWorthZero = hasWorthZero && ceWorthZero > peWorthZero;
        const mpDirHtml = hasWorthZero
          ? `<span class="max-pain-dir ${aboveMaxWorthZero ? 'up' : 'down'}" aria-label="${aboveMaxWorthZero ? 'Above max worth zero' : 'Below max worth zero'}">${aboveMaxWorthZero ? '▲' : '▼'}</span>`
          : '';
        const mpStrikeLabel = mpVal != null ? fmtI(mpVal) : '—';
        const popoverHtml = mpVal != null ? `
          <div id="max-pain-breakdown" class="max-pain-popover" role="tooltip">
            <div class="max-pain-popover-head">
              <span class="max-pain-popover-title">Max Pain · ${mpStrikeLabel} ${mpDirHtml}</span>
              <span class="max-pain-popover-badge">${isPremiumAdjusted ? 'Premium-adjusted' : 'OI-only'}</span>
            </div>
            ${hasWorthZero ? `
            <div class="max-pain-popover-rows">
              <div class="max-pain-popover-row">
                <span class="max-pain-popover-label">Above (≥ ${mpStrikeLabel})</span>
                <strong class="max-pain-popover-val ce">₹${fmtCrLK(ceWorthZero)}</strong>
                <small>CE worth zero</small>
              </div>
              <div class="max-pain-popover-row">
                <span class="max-pain-popover-label">Below (≤ ${mpStrikeLabel})</span>
                <strong class="max-pain-popover-val pe">₹${fmtCrLK(peWorthZero)}</strong>
                <small>PE worth zero</small>
              </div>
              <div class="max-pain-popover-row max-pain-popover-row--total">
                <span class="max-pain-popover-label">Total worth zero</span>
                <strong class="max-pain-popover-val">₹${fmtCrLK(totalWorthZero)}</strong>
                <small>at expiry</small>
              </div>
            </div>` : `
            <div class="max-pain-popover-note">Breakeven-adjusted expiry level (premiums unavailable for breakdown).</div>`}
          </div>` : '';
        const maxPainTileHtml = mpVal != null
          ? `<div class="decision-flow-level-max-pain max-pain-hover" data-level-key="maxPain" aria-expanded="false" aria-describedby="max-pain-breakdown">${popoverHtml}</div>`
          : '';
        const spotRef = Number(d.spot);
        const renderWallTile = (side, label, wall) => {
          const primaryStrike = wall.oiStrike ?? wall.capStrike;
          if (primaryStrike == null) return '';
          const sideUpper = side.toUpperCase();
          const isSplit = wall.capStrike != null && wall.oiStrike != null && wall.capStrike !== wall.oiStrike;
          const aligned = wall.capStrike != null && wall.oiStrike != null && wall.capStrike === wall.oiStrike;
          const capSharePct = (wall.capPrem != null && wall.sideTotalPrem > 0)
            ? (wall.capPrem / wall.sideTotalPrem) * 100
            : null;
          const refStrike = wall.capStrike ?? wall.oiStrike;
          const distPts = (Number.isFinite(spotRef) && spotRef > 0 && refStrike != null)
            ? (refStrike - spotRef)
            : null;
          const distPct = (distPts != null && spotRef > 0) ? (distPts / spotRef) * 100 : null;
          const distLabel = distPts == null
            ? '—'
            : `${distPts >= 0 ? '+' : '−'}${Math.round(Math.abs(distPts)).toLocaleString('en-IN')} pts (${distPct >= 0 ? '+' : '−'}${Math.abs(distPct).toFixed(1)}%)`;
          const badgeText = aligned ? 'OI + Capital aligned' : isSplit ? 'OI vs Capital' : 'OI Wall';
          const popoverId = `${side}-wall-breakdown`;
          const roleLabel = side === 'ce' ? 'Resistance' : 'Support';
          return `
          <div class="oic-build-row oic-build-row--${side} max-pain-hover" data-level-key="${side}Wall" aria-expanded="false" aria-describedby="${popoverId}">
            <div id="${popoverId}" class="max-pain-popover wall-popover wall-popover--${side}" role="tooltip">
              <div class="max-pain-popover-head">
                <span class="max-pain-popover-title">${label} · ${roleLabel}</span>
                <span class="wall-popover-head-actions">
                  <span class="max-pain-popover-badge">${badgeText}</span>
                  <button type="button" class="wall-popover-close" aria-label="Close ${label} breakdown">×</button>
                </span>
              </div>
              <div class="max-pain-popover-rows">
                <div class="max-pain-popover-row">
                  <span class="max-pain-popover-label">OI Wall · ${wall.oiStrike != null ? fmtI(wall.oiStrike) : '—'}</span>
                  <strong class="max-pain-popover-val ${side}">${wall.oiVal == null ? '—' : `${fmtK(wall.oiVal)} OI`}</strong>
                  <small>${wall.oiPrem != null ? `₹${fmtCrLK(wall.oiPrem)}` : 'no LTP'}</small>
                </div>
                <div class="max-pain-popover-row">
                  <span class="max-pain-popover-label">Cap Wall · ${wall.capStrike != null ? fmtI(wall.capStrike) : '—'}</span>
                  <strong class="max-pain-popover-val ${side}">${wall.capPrem != null ? `₹${fmtCrLK(wall.capPrem)}` : '—'}</strong>
                  <small>${capSharePct != null ? `${capSharePct.toFixed(1)}% of ${sideUpper}` : 'premium'}</small>
                </div>
                <div class="max-pain-popover-row max-pain-popover-row--total">
                  <span class="max-pain-popover-label">From Spot · ${distLabel}</span>
                  <strong class="max-pain-popover-val">${wall.sideTotalPrem != null ? `₹${fmtCrLK(wall.sideTotalPrem)}` : '—'}</strong>
                  <small>total ${sideUpper}</small>
                </div>
              </div>
            </div>
          </div>`;
        };
        const ceHtml = renderWallTile('ce', 'CE Wall', wallBuild.ce);
        const peHtml = renderWallTile('pe', 'PE Wall', wallBuild.pe);
        const popoversHtml = (maxPainTileHtml || ceHtml || peHtml)
          ? `<div class="verdict-mini-chart-popovers" aria-label="Chart key level breakdowns">${maxPainTileHtml}${ceHtml}${peHtml}</div>`
          : '';
        return `${this._buildMiniChartHtml(d, { keyLevelsHtml: popoversHtml })}
      <section class="decision-flow-block decision-flow-levels verdict-key-levels" aria-label="Market context and positioning">
        <div class="decision-flow-levels-head">
          <div class="decision-flow-label">Market Context</div>
          <button type="button" class="decision-confirmation-chip decision-confirmation-chip--${confirmationTone}" onclick="secJump('zone-advanced-analytics')" title="${escapeHtml(confirmationTitle)}" aria-label="Confirmation: ${escapeHtml(confirmationStatus)}. Open Advanced Analytics"><span>Confirmation</span><strong>${escapeHtml(confirmationStatus)}</strong></button>
        </div>
      </section>`;
      })()}
    </div>
    ${shHasData ? `
    <section class="short-horizon" style="--short-horizon-accent:${shDirectionColor};" aria-label="Short horizon move observation">
      <details class="short-horizon-details" data-short-horizon-details open ontoggle="if(!this.open)this.open=true;">
        <summary class="short-horizon-summary-bar" aria-label="Short Horizon summary" onclick="event.preventDefault();">
          <div class="short-horizon-summary-primary">
            <span class="short-horizon-label">Short Horizon</span>
            <div class="short-horizon-primary-row">
              <span class="short-horizon-horizon-pill" title="Observation horizon window">${escapeHtml(shHorizonText)}</span>
              ${shAvailable ? `
              <span class="short-horizon-msg-hover">
                <span class="short-horizon-decision-badge" style="--short-horizon-accent:${shDirectionColor};">
                  <span class="short-horizon-direction">${escapeHtml(shDirection)}</span>
                  <span class="short-horizon-state">${escapeHtml(shStateLabel)}</span>
                </span>
                ${shHoverPopoverHtml}
              </span>
              <span class="short-horizon-probability-badge">
                <span class="short-horizon-prob-label">Likelihood</span>
                <strong class="short-horizon-prob-value" style="color:${shDirectionColor};">${shDirection === 'NEUTRAL' ? '—' : `${shProbability}%`}</strong>
              </span>
              ` : `
              <span class="short-horizon-msg-hover">
                <span class="short-horizon-pending">Collecting ${escapeHtml(shHorizonText)} inputs</span>
                ${shHoverPopoverHtml}
              </span>`}
            </div>
          </div>
          <div class="short-horizon-summary-mid">
            ${shAvailable ? `
            <div class="short-horizon-summary-item">
              <span>Score / Vel</span>
              <strong>${escapeHtml(shSummaryScore)} · ${escapeHtml(shSummaryVel)}</strong>
            </div>
            <div class="short-horizon-summary-item">
              <span>Confirm</span>
              <strong>${escapeHtml(shSummaryConfirm)}</strong>
            </div>` : `<div class="short-horizon-summary-item"><span>Momentum</span><strong>Waiting for closes</strong></div>`}
          </div>
          ${shRepeatedShort ? `<div class="short-horizon-summary-end"><span class="short-horizon-summary-alert">⚠ ${escapeHtml(shRepeatedShort)}</span></div>` : ''}
        </summary>
      <div class="short-horizon-layout">
      <div class="short-horizon-column short-horizon-primary-column">
      <div class="short-horizon-osc-head">
        <span class="short-horizon-osc-kicker">Minute Impulse &amp; VWAP</span>
        ${shAvailable ? `<span class="short-horizon-comp-badge${shCompression.active || shCompression.expanding ? ' is-active' : ''}">Comp · ${escapeHtml(shCompressionText)}</span>` : ''}
      </div>
      ${shAvailable ? `
      <div class="short-horizon-grid" aria-label="Minute impulse and VWAP metrics">
        <div class="short-horizon-metric short-horizon-metric--hero">
          <span>1m Move</span>
          <strong style="color:${shMoveColor(shPrice.move1mPct)};">${shPct(shPrice.move1mPct)}</strong>
        </div>

        <div class="short-horizon-metric short-horizon-metric--hero">
          <span>2m Move</span>
          <strong style="color:${shMoveColor(shPrice.move2mPct)};">${shPct(shPrice.move2mPct)}</strong>
        </div>

        <div class="short-horizon-metric short-horizon-metric--hero">
          <span>3m Move</span>
          <strong style="color:${shMoveColor(shPrice.move3mPct)};">${shPct(shPrice.move3mPct)}</strong>
        </div>

        <div class="short-horizon-metric short-horizon-metric--muted" title="Change in 1-minute velocity">
          <span>Acceleration</span>
          <strong>${shAcceleration >= 0 ? '+' : ''}${shAcceleration.toFixed(3)}%/min²</strong>
        </div>

        <div class="short-horizon-metric short-horizon-metric--muted" title="Futures distance from session VWAP">
          <span>Fut vs VWAP</span>
          <strong style="color:${shMoveColor(shFutures.priceVsVwapPct)};">${shPct(shFutures.priceVsVwapPct)}</strong>
        </div>

        <div class="short-horizon-metric short-horizon-metric--muted" title="Recent 3m range percentage vs prior 3m range">
          <span>3m Range</span>
          <strong>${Number.isFinite(Number(shCompression.range3mPct)) ? `${Number(shCompression.range3mPct).toFixed(2)}%${Number(shCompression.previousRange3mPct) > 0 ? ` / ${Number(shCompression.previousRange3mPct).toFixed(2)}%` : ''}` : '—'}</strong>
        </div>
      </div>
      ` : `
      <div class="short-horizon-grid short-horizon-grid--unavailable" aria-label="Short horizon data availability">
        <div class="short-horizon-metric short-horizon-metric--hero"><span>1m Move</span><strong>—</strong></div>
        <div class="short-horizon-metric short-horizon-metric--hero"><span>2m Move</span><strong>—</strong></div>
        <div class="short-horizon-metric short-horizon-metric--hero"><span>3m Move</span><strong>—</strong></div>
        <div class="short-horizon-metric short-horizon-metric--muted"><span>Acceleration</span><strong>—</strong></div>
        <div class="short-horizon-metric short-horizon-metric--muted"><span>Fut vs VWAP</span><strong>${window.dashboardInstrumentMode === 'commodity' ? 'Unavailable' : 'Waiting'}</strong></div>
        <div class="short-horizon-metric short-horizon-metric--muted"><span>3m Range</span><strong>${window.dashboardInstrumentMode === 'commodity' ? 'Unavailable' : 'Waiting'}</strong></div>
      </div>`}
      </div>
      <div class="short-horizon-column short-horizon-osc-column">
      ${shHasOsc ? `
      <div class="short-horizon-osc" aria-label="Intraday oscillation context">
        <div class="short-horizon-osc-head">
          <span class="short-horizon-osc-kicker">Intraday Oscillation</span>
          <strong class="short-horizon-osc-status" style="color:${shOscColor};">${escapeHtml(shOscStatus)}</strong>
          <span class="advanced-analytics-info" tabindex="0" role="img" aria-label="${escapeHtml(shOscDetailNote)}" title="${escapeHtml(shOscDetailNote)}">i</span>
        </div>
        ${shOscHasRange ? `
        ${shOscPos != null ? `
        <div class="short-horizon-osc-pos" title="Current spot position inside the observed intraday band">
          <span class="short-horizon-osc-pos-label">Spot in band</span>
          <div class="short-horizon-osc-track"><span class="short-horizon-osc-dot" style="left:${shOscPos.toFixed(1)}%;background:${shOscColor};"></span></div>
          <strong class="short-horizon-osc-pos-val" style="color:${shOscColor};">${Math.round(shOscPos)}%${shOscZone ? ` · ${escapeHtml(shOscZone)}` : ''}</strong>
        </div>` : ''}
        <div class="short-horizon-osc-stats">
          <div class="short-horizon-metric"><span>Observed band</span><strong>${fmtN(shOsc.lower, Math.abs(Number(shOsc.lower)) >= 100 ? 0 : 2)} – ${fmtN(shOsc.upper, Math.abs(Number(shOsc.upper)) >= 100 ? 0 : 2)}</strong></div>
          <div class="short-horizon-metric"><span>Width / midpoint</span><strong>${fmtN(shOsc.rangePoints, Math.abs(Number(shOsc.rangePoints)) >= 100 ? 0 : 1)} pts${shOsc.coiling && shOsc.recent60RangePoints != null ? ` (60m ${fmtN(shOsc.recent60RangePoints, 0)})` : ` · ${fmtN(shOsc.center, Math.abs(Number(shOsc.center)) >= 100 ? 0 : 2)}`}</strong></div>
          <div class="short-horizon-metric"><span>Reversals</span><strong>${Number(shOsc.reversalCount) || 0}${shOscRate != null && shOscDuration >= 30 ? ` (${shOscRate.toFixed(1)}/hr)` : ''} · ${escapeHtml(shOscDurationLabel)}</strong></div>
        </div>
        ${shRepeatedAlert ? `<div class="short-horizon-osc-alert">⚠ ${escapeHtml(shRepeatedAlert)}</div>` : ''}` : `
        <div class="short-horizon-osc-note">${escapeHtml(shOsc.description || `Collected ${shOscDurationLabel} of minute history (${shOsc.sampleCount || 0} samples); at least 15 minutes are required.`)}</div>`}
      </div>` : ''}
      ${!shHasOsc && window.dashboardInstrumentMode === 'commodity' ? `<div class="short-horizon-osc" aria-label="Intraday oscillation context"><div class="short-horizon-osc-head"><span class="short-horizon-osc-kicker">Intraday Oscillation</span><strong class="short-horizon-osc-status" style="color:var(--text-tertiary);">Unavailable</strong></div><div class="short-horizon-osc-note">Collecting commodity futures history for the short-horizon view.</div></div>` : ''}
      ${!shHasOsc && window.dashboardInstrumentMode !== 'commodity' ? `<div class="short-horizon-osc" aria-label="Intraday oscillation context"><div class="short-horizon-osc-head"><span class="short-horizon-osc-kicker">Intraday Oscillation</span><strong class="short-horizon-osc-status" style="color:var(--text-tertiary);">Unavailable</strong></div><div class="short-horizon-osc-note">Collecting minute history for the oscillation view.</div></div>` : ''}
      </div>
      <div class="short-horizon-column short-horizon-context-column">
      ${shGlanceChips ? `<div class="short-horizon-glance">${shGlanceChips}</div>` : ''}
      <div class="short-horizon-context-summary">
        <div class="short-horizon-context-signals">
          <span class="short-horizon-osc-kicker">Evidence</span>
          ${shEvidence.length ? `<div class="short-horizon-evidence">${shEvidence.map(e => `<span class="short-horizon-evidence-chip">${escapeHtml(e)}</span>`).join('')}</div>` : '<span class="short-horizon-osc-note">No directional triggers active.</span>'}
        </div>
        ${(shCalLine || (shRepeated && shRepeated.recorded)) ? `
        <div class="short-horizon-context-records">
          ${shCalLine ? `<span class="short-horizon-cal" title="${escapeHtml(shCalTitle)}">${escapeHtml(shCalLine)}</span>` : ''}
          ${shRepeated && shRepeated.recorded ? `<span class="short-horizon-cal">Recorded: <strong>${Number(shRepeated.occasionCount) || 0}×</strong>${shRepeated.lower != null ? ` (${fmtN(shRepeated.lower, 0)}–${fmtN(shRepeated.upper, 0)})` : ''}</span>` : ''}
        </div>` : ''}
      </div>
      </div>
      </div>
      </details>
    </section>
    ` : ''}
    ${confirmationDockCardHtml}

  </div>

  <!-- ── Supporting signals; mounted always-expanded at the dashboard end ── -->
  <section class="card decision-detail-card" id="decision-detail-card" style="margin-bottom:10px;" aria-label="Active Signals">
    <div class="detail-body">
      <!-- Key levels are shown in the top decision grid. -->
      <div class="dd-grid dd-grid-signals">
        <div class="dd-col">
          <div class="dd-col-title active-signals-header">
            <span class="active-signals-title"><span class="ic">🧭</span> Active Signals · ${escapeHtml(activeSignalCountLabel)} · ${escapeHtml(signalFreshness)}</span>
            ${currentSigs.length ? `<div class="signal-family-summary" aria-label="Active signal families">${signalFamilySummaryHtml}</div>` : ''}
            <span class="active-signals-observed">Observed ${escapeHtml(signalObservedLabel)}</span>
            <button type="button" class="dd-sig-review-btn" data-open-signal-modal="all" aria-label="Review full signal history" title="Open frozen Signal Builder message history">Review ↗</button>
          </div>
          ${hasTrapWarn ? `
          <div class="dd-trap">
            <span class="ic">\u26A0</span>
            <span class="lbl">Trap Warning</span>
            <span class="txt" title="${escapeHtml(risk.trapWarn)}">${escapeHtml(risk.trapWarn)}</span>
          </div>` : ''}
          ${sigs.length ? `
          <div class="dd-sig-list" data-latest-signal-seq="${latestSignalSeq}">
          ${sigs.map(s=>{
            const sigTime = s.observedAt
              ? new Date(s.observedAt).toLocaleTimeString('en-IN', {hour:'2-digit', minute:'2-digit', second:'2-digit'})
              : '';
            const badgeText = s.isCurrent === false
              ? 'OLD'
              : (s.severity==='warn'?'WARNING':s.severity==='ok'?'CONFIRM':'INFO');
            const sigSlot = s._slotKey || s.id || s.text;
            return `
            <div class="dd-sig${s.isCurrent === false ? ' is-old' : ''}" role="button" tabindex="0" data-signal-id="${escapeHtml(s.id || s.text)}" data-signal-slot="${escapeHtml(sigSlot)}" title="Click to read full message &amp; transition history">
              <span style="color:${sevClr(s.severity)};font-weight:700;flex-shrink:0;">${sevDot(s.severity)}</span>
              <span style="color:${s.severity==='warn'||s.severity==='ok'?'var(--text-primary)':'var(--text-tertiary)'};">${escapeHtml(s.text)}</span>
              <span class="dd-sig-meta">
                ${sigTime ? `<span class="dd-sig-time">${escapeHtml(sigTime)}</span>` : ''}
                <span class="dd-sig-badge" style="color:${s.isCurrent === false ? 'var(--text-tertiary)' : sevClr(s.severity)};">${badgeText}</span>
              </span>
            </div>`;
          }).join('')}
          </div>` : '<div class="dd-empty">No active signals.</div>'}
        </div>


      </div>
    </div>
  </section>
  ${riskPlanHtml}
</div>`;
};

ChainView.prototype.splitDecisionBoxHtml = function(html) {
  const template = document.createElement('template');
  template.innerHTML = html || '';
  const root = template.content.querySelector('#sec-decision');
  const card = root && root.querySelector('#decision-engine-card');
  const core = card && card.querySelector('.verdict-decision-core');
  const miniChart = root && root.querySelector('.verdict-mini-chart');
  const keyLevels = root && root.querySelector('.verdict-key-levels');
  const confirmationCard = root && root.querySelector('.decision-confirmation-card');
  const shortHorizon = root && root.querySelector('.short-horizon');
  const glance = root && root.querySelector('.short-horizon-glance');
  const glanceChips = glance ? [...glance.querySelectorAll('.glance-chip')] : [];
  let decisionEngineHtml = '';
  if (card && core) {
    const engineCard = card.cloneNode(false);
    engineCard.innerHTML = core.outerHTML;
    engineCard.setAttribute('aria-label', 'Decision Engine');
    decisionEngineHtml = engineCard.outerHTML;
    core.remove();
    card.removeAttribute('id');
    card.classList.add('verdict-supporting-card');
    card.querySelector('.verdict-top')?.classList.add('verdict-top-supporting');
  }
  const contentChips = glanceChips.filter(chip => !chip.classList.contains('glance-chip--link'));
  if (contentChips.length && keyLevels) {
    const gexSupportGroup = document.createElement('div');
    gexSupportGroup.className = 'gex-support-group';
    contentChips.forEach(chip => gexSupportGroup.append(chip));
    keyLevels.append(gexSupportGroup);
  }
  const overviewHtml = miniChart ? miniChart.outerHTML : '';
  const strategyHtml = keyLevels ? keyLevels.outerHTML : '';
  const confirmationHtml = confirmationCard ? confirmationCard.outerHTML : '';
  miniChart?.remove();
  keyLevels?.remove();
  confirmationCard?.remove();
  glance?.remove();
  const shortHorizonHtml = shortHorizon ? shortHorizon.outerHTML : '';
  if (card && !shortHorizon) card.remove();
  const supportingHtml = root ? root.outerHTML : html;
  return { decisionEngineHtml, shortHorizonHtml, overviewHtml, strategyHtml, confirmationHtml, supportingHtml };
};

  // Compact "Option Chain Snapshot" card — sits between the Executive
  // boxes and OI Flow (see renderDashboard below). This was previously
  // the canonical Option Chain surface. It deliberately uses only red for
  // CE and green for PE; strike links open the dashboard-native detail view.
ChainView.prototype.buildChainSummaryCardsHtml = function(d, chainInput = null) {
  const disclosureState = window._marketDisclosureState || (window._marketDisclosureState = {});
  const chain = chainInput || getFilteredChainForRange(d, _summaryRange);
  const signedFmt = (v) => (v>0?'+':'') + fmtCrLK(v);
  const signedPcrDelta = (v) => v == null || !Number.isFinite(Number(v))
    ? '—'
    : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtN(Math.abs(v), 3)}`;

  // ── Positioning summary ─────────────────────────────────────────
  // D-04 owns aggregate positioning only. Intraday OI/capital FLOW has
  // moved to D-07 so this card answers one question: where is positioning
  // concentrated across the currently visible strike range?
  const {totalCe, totalPe, pcr} = computeRangeChainTotals(chain);

  const hasOiSummaryData = chain.some(r=>r.ceOI!=null||r.peOI!=null);
  const hasOiChangeData = chain.some(r=>r.ceChgOI!=null||r.peChgOI!=null);
  const totalCeChg = hasOiChangeData ? chain.reduce((s,r)=>s+(r.ceChgOI||0),0) : null;
  const totalPeChg = hasOiChangeData ? chain.reduce((s,r)=>s+(r.peChgOI||0),0) : null;
  const netOi = totalPe-totalCe;
  const netChgOi = hasOiChangeData ? totalPeChg-totalCeChg : null;
  const prevCe = totalCe-(totalCeChg||0), prevPe = totalPe-(totalPeChg||0);
  const prevPcr = hasOiChangeData ? prevPe/(prevCe||1) : null;
  const pcrShift = hasOiChangeData ? pcr-prevPcr : null;

  const totalCeVol = chain.reduce((sum,r)=>sum+(r.ceVol||0),0);
  const totalPeVol = chain.reduce((sum,r)=>sum+(r.peVol||0),0);
  const ceVolOi = totalCeVol/(totalCe||1);
  const peVolOi = totalPeVol/(totalPe||1);
  const oiTotal = totalCe + totalPe;
  const ceOiPct = oiTotal > 0 ? (totalCe / oiTotal) * 100 : 50;
  const peOiPct = 100 - ceOiPct;
  const chgMagnitude = Math.abs(totalCeChg||0) + Math.abs(totalPeChg||0);
  const ceChgPct = chgMagnitude > 0 ? (Math.abs(totalCeChg) / chgMagnitude) * 100 : 50;
  const peChgPct = 100 - ceChgPct;
  const positioningLabel = pcr > 1.05 ? 'Put-heavy' : pcr < 0.95 ? 'Call-heavy' : 'Balanced';
  const positioningClass = pcr > 1.05 ? 'bull' : pcr < 0.95 ? 'bear' : 'neutral';

  const visibleStrikes = new Set(chain.map(r => Number(r.strike)));
  const netOiVelocityFor = (windowMin) => {
    const block = (d.oiVelocity || []).find(b => Number(b.window) === windowMin);
    if(!block || !Array.isArray(block.rows)) return null;
    let ce = 0, pe = 0, hasValue = false;
    block.rows.forEach((r) => {
      if(!visibleStrikes.has(Number(r.strike))) return;
      const ceV = Number(r.ceDOI), peV = Number(r.peDOI);
      if(Number.isFinite(ceV)){ ce += ceV; hasValue = true; }
      if(Number.isFinite(peV)){ pe += peV; hasValue = true; }
    });
    return hasValue ? pe - ce : null;
  };
  const oiChangePeriods = [5,15,30].map(windowMin => ({
    label:`${windowMin}m`, value:netOiVelocityFor(windowMin),
  }));
  // Keep the expanded change summary available as soon as chain rows exist;
  // velocity windows should remain visible as 5m/15m/30m placeholders while
  // their rolling baselines are still warming up.
  const hasOiChangeDetails = chain.length > 0;
  const fmtNetOiVelocity = (v) => v==null || !Number.isFinite(v) ? '—' : `${v>0?'+':''}${fmtK(v)}`;

  return `
    <div class="oi-snap-grid">

      <${hasOiSummaryData?'details':'div'} class="oi-snap-card pos${hasOiSummaryData?'':' oi-snap-card--empty'}" ${hasOiSummaryData?`${disclosureState.oiSummary?'open':''} ontoggle="window._marketDisclosureState.oiSummary=this.open;document.querySelectorAll('#chain-summary-card details.oi-snap-card:not(.oi-snap-card--empty)').forEach(card=>{if(card!==this&&card.open!==this.open)card.open=this.open})"`:''}>
        <${hasOiSummaryData?'summary':'div'} class="oi-snap-card-top" ${hasOiSummaryData?'aria-label="Toggle OI Summary details"':''}>
          <div class="oi-snap-title">OI Summary</div>
          <span class="oi-snap-head-range-pcr" aria-label="Range PCR ${fmtN(pcr,2)}, ${positioningLabel}"><small>Range PCR</small><strong data-live-chain-pcr>${fmtN(pcr,2)}</strong><em class="oi-snap-positioning ${positioningClass}" data-live-chain-position>${positioningLabel}</em></span>
          <span class="oi-snap-head-net"><small>Net OI · PE−CE</small><strong data-live-chain-net-oi style="color:${hasOiSummaryData?signColor(netOi):'var(--text-tertiary)'}">${hasOiSummaryData?signedFmt(netOi):'—'}</strong></span>
          ${hasOiSummaryData?'<span class="oi-snap-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>':''}
          ${hasOiSummaryData?`<div class="oi-snap-inline-metrics oi-snap-head-metrics" aria-label="Volume to open interest ratios">
            <div class="oi-snap-inline-heading"><strong>Vol/OI</strong></div>
            <div class="oi-snap-inline-grid two">
              <span><small>CE Vol/OI</small><strong class="ce">${fmtN(ceVolOi,2)}x</strong></span>
              <span><small>PE Vol/OI</small><strong class="pe">${fmtN(peVolOi,2)}x</strong></span>
            </div>
          </div>`:''}
        </${hasOiSummaryData?'summary':'div'}>
        ${hasOiSummaryData?`<div class="oi-snap-details-body">
          <div class="oi-snap-balance" aria-label="CE ${fmtN(ceOiPct,0)} percent, PE ${fmtN(peOiPct,0)} percent">
            <div class="oi-snap-balance-labels"><span class="ce">CE ${fmtN(ceOiPct,0)}%</span><span class="pe">PE ${fmtN(peOiPct,0)}%</span></div>
            <div class="oi-snap-balance-track"><i class="ce" style="width:${ceOiPct}%"></i><i class="pe" style="width:${peOiPct}%"></i></div>
          </div>
          <div class="oi-snap-sides" aria-label="Call and put open interest totals">
            <span class="ce"><small>CE OI</small><strong>${fmtCrLK(totalCe)}</strong></span>
            <span class="pe"><small>PE OI</small><strong>${fmtCrLK(totalPe)}</strong></span>
          </div>
        </div>`:'<div class="oi-snap-empty-note">Waiting for open interest data</div>'}
      </${hasOiSummaryData?'details':'div'}>

      <${hasOiChangeDetails?'details':'div'} class="oi-snap-card info oi-snap-card--change${hasOiChangeDetails?'':' oi-snap-card--empty'}" ${hasOiChangeDetails?`${disclosureState.oiSummary?'open':''} ontoggle="window._marketDisclosureState.oiSummary=this.open;document.querySelectorAll('#chain-summary-card details.oi-snap-card:not(.oi-snap-card--empty)').forEach(card=>{if(card!==this&&card.open!==this.open)card.open=this.open})"`:''}>
        <${hasOiChangeDetails?'summary':'div'} class="oi-snap-card-top" ${hasOiChangeDetails?'aria-label="Toggle Chg OI Summary details"':''}>
          <div class="oi-snap-title">Chg OI Summary</div>
          <span class="oi-snap-head-pcr-change" aria-label="PCR change ${signedPcrDelta(pcrShift)}"><small>PCR change</small><strong data-live-chain-pcr-change>${signedPcrDelta(pcrShift)}</strong></span>
          <span class="oi-snap-head-net"><small>Net ΔOI · PE−CE</small><strong data-live-chain-net-chg-oi style="color:${hasOiChangeData?signColor(netChgOi):'var(--text-tertiary)'}">${hasOiChangeData?signedFmt(netChgOi):'Unavailable'}</strong></span>
          ${hasOiChangeDetails?'<span class="oi-snap-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>':''}
          ${hasOiChangeDetails?`<div class="oi-snap-inline-metrics oi-snap-head-metrics" aria-label="Net OI flow and velocity">
            <div class="oi-snap-inline-heading"><strong>Net OI change</strong></div>
            <div class="oi-snap-inline-grid three">
              ${oiChangePeriods.map(({label,value}) => `<span><small>${label}</small><strong style="color:${value==null?'var(--text-tertiary)':signColor(value)}">${fmtNetOiVelocity(value)}</strong></span>`).join('')}
            </div>
          </div>`:''}
        </${hasOiChangeDetails?'summary':'div'}>
        ${hasOiChangeDetails?`<div class="oi-snap-details-body">
          ${hasOiChangeData?`
          <div class="oi-snap-balance" aria-label="${hasOiChangeData?`Absolute change split: CE ${fmtN(ceChgPct,0)} percent, PE ${fmtN(peChgPct,0)} percent`:'Open-interest change data unavailable'}">
            <div class="oi-snap-balance-labels">${hasOiChangeData?`<span class="ce">CE share ${fmtN(ceChgPct,0)}%</span><span class="pe">PE share ${fmtN(peChgPct,0)}%</span>`:'<span>Change split unavailable</span>'}</div>
            <div class="oi-snap-balance-track"><i class="ce" style="width:${hasOiChangeData?ceChgPct:0}%"></i><i class="pe" style="width:${hasOiChangeData?peChgPct:0}%"></i></div>
          </div>
          <div class="oi-snap-sides" aria-label="Call and put change in open interest totals">
            <span class="ce"><small>CE ΔOI</small><strong>${hasOiChangeData?signedFmt(totalCeChg):'Unavailable'}</strong></span>
            <span class="pe"><small>PE ΔOI</small><strong>${hasOiChangeData?signedFmt(totalPeChg):'Unavailable'}</strong></span>
          </div>
          `:''}
        </div>`:'<div class="oi-snap-empty-note">Waiting for OI change data</div>'}
      </${hasOiChangeDetails?'details':'div'}>

      ${app.oiFlow.buildCapitalFlowSnapshotHtml(chain,d,disclosureState.oiSummary)}

    </div>`;
};

ChainView.prototype.buildOptionChainTableHtml = function(d, tableOpen = this.chainTableOpen === true) {
  const chain = getFilteredChainForRange(d, _summaryRange);
  const ledgerChain = getFilteredChain(d);
  // The summary can be rendered off-cycle (for example while the dashboard
  // mode is switching). Use the payload's instrument identity so an equity
  // websocket tick cannot change commodity summary formatting.
  const isCommodity = d.instrumentMode === 'commodity'
    || window.dashboardInstrumentMode === 'commodity';
  const ledgerView = this.chainLedgerView || 'positioning';
  const greeksByStrike = new Map((d.greeks || []).map(g => [Number(g.strike), g]));
  const structureOi = {};
  ledgerChain.forEach(r => {
    structureOi[Number(r.strike)] = {
      ce: Number(r.ceOI) || 0,
      pe: Number(r.peOI) || 0,
      ceChg: Number(r.ceChgOI) || 0,
      peChg: Number(r.peChgOI) || 0,
    };
  });
  const structureByStrike = typeof marketStructureLabels === 'function'
    ? marketStructureLabels(ledgerChain, activeAtm(d), structureOi, Number(d.maxPain))
    : {};

  // Unit-aware K/L/Cr formatting comes from shared/utils/formatters.js.
  const signedFmt = (v) => (v>0?'+':'') + fmtCrLK(v);
  const formatLtpAmount = change => {
    if (change == null || !Number.isFinite(Number(change))) return '—';
    const amount = Number(change);
    return `${amount > 0 ? '+' : amount < 0 ? '−' : ''}${fmtN(Math.abs(amount), 2)}`;
  };
  const formatLtpPercent = pctChange => {
    if (pctChange == null || !Number.isFinite(Number(pctChange))) return 'Percent change unavailable';
    const percent = Number(pctChange);
    return `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${fmtN(Math.abs(percent), 2)}%`;
  };
  const deriveLtpPercent = (ltp, change) => {
    const currentLtp = Number(ltp);
    const priceChange = Number(change);
    const previousLtp = currentLtp - priceChange;
    if (!Number.isFinite(currentLtp) || !Number.isFinite(priceChange)
        || !Number.isFinite(previousLtp) || previousLtp <= 0) return null;
    return (priceChange / previousLtp) * 100;
  };
  const changeClass = value => Number(value) > 0 ? 'up' : Number(value) < 0 ? 'down' : '';
  const fmtCapital = (v) => {
    if (v == null || isNaN(v)) return '—';
    const a = Math.abs(v), sign = v > 0 ? '+' : v < 0 ? '-' : '';
    if (a >= 1e12) return sign + '₹' + (a / 1e12).toFixed(2) + ' lakh Cr';
    if (a >= 1e7) return sign + '₹' + (a / 1e7).toFixed(2) + 'Cr';
    if (a >= 1e5) return sign + '₹' + (a / 1e5).toFixed(2) + 'L';
    if (a >= 1e3) return sign + '₹' + (a / 1e3).toFixed(1) + 'K';
    return sign + '₹' + Math.round(a);
  };
  const rowCapitalFlow = (chgRaw, ltpRaw, fallback) => {
    const chg = chgRaw == null || chgRaw === '' ? NaN : Number(chgRaw);
    const ltp = ltpRaw == null || ltpRaw === '' ? NaN : Number(ltpRaw);
    if (Number.isFinite(chg) && Number.isFinite(ltp)) return chg * ltp;
    return fallback;
  };
  const hasOiChangeData = ledgerChain.some(r=>r.ceChgOI!=null||r.peChgOI!=null);
  const fmtDepthCell = (row, side) => {
    const p = side === 'pe' ? 'pe' : 'ce';
    const totB = row[p + 'TotalBidQty'], totA = row[p + 'TotalAskQty'];
    return `${totB != null ? fmtCrLK(totB) : '—'} / ${totA != null ? fmtCrLK(totA) : '—'}`;
  };
  const ceWallStrike = Number(d.ceWall) || 0;
  const peWallStrike = Number(d.peWall) || 0;
  const maxPainStrike = Number(d.maxPain) || 0;
  const spotPrice = Number(d.spot) || 0;
  const atmStrikeVal = activeAtm(d);
  const symEsc = escapeHtml(d.symbol || 'NIFTY');
  const expEsc = escapeHtml(d.expiry || '');
  const maxLedgerOi = Math.max(1, ...ledgerChain.map(r => Math.max(Number(r.ceOI) || 0, Number(r.peOI) || 0)));
  const maxLedgerChgOi = Math.max(1, ...ledgerChain.map(r => Math.max(Math.abs(Number(r.ceChgOI) || 0), Math.abs(Number(r.peChgOI) || 0))));
  const barPct = (val, maxVal) => maxVal > 0 && Number.isFinite(Number(val))
    ? Math.min(100, Math.max(0, Math.round((Math.abs(Number(val)) / maxVal) * 100)))
    : 0;
  const renderLtpCell = (side, r) => {
    const isCe = side === 'ce';
    const sideLabel = isCe ? 'CE' : 'PE';
    const ltp = r[side + 'LTP'];
    const chg = r[side + 'Chg'];
    const chgPct = r[side + 'ChgPct'];
    const strike = Number(r.strike);
    const ltpArg = ltp == null ? 'null' : Number(ltp);
    const chgArg = chg == null ? 'null' : Number(chg);
    const pctArg = chgPct == null ? 'null' : Number(chgPct);
    const chartCall = `openOptionChartModal('${symEsc}','${expEsc}',${strike},'${sideLabel}',${ltpArg},${chgArg},${pctArg})`;
    const percentValue = chgPct != null && Number.isFinite(Number(chgPct))
      ? Number(chgPct)
      : deriveLtpPercent(ltp, chg);
    const percentChange = formatLtpPercent(percentValue);
    const percentSuffix = percentChange === 'Percent change unavailable' ? '' : ` (${percentChange})`;
    const changeHtml = chg == null
      ? '<small>—</small>'
      : `<small class="${changeClass(chg)}" title="${percentChange}">${isCommodity ? formatLtpAmount(chg) : signedFmt(chg)}${percentSuffix}</small>`;
    const primaryClick = `ptOpenQuickOrder(event,${strike},'${sideLabel}',${ltpArg})`;
    const primaryLabel = `Buy or sell ${fmtI(strike)} ${sideLabel}`;
    return `<td class="ltp ${side}"><div class="oc-ltp-cell"><button type="button" class="pt-ltp-click" onclick="event.stopPropagation();${primaryClick}" aria-label="${primaryLabel}"><strong>${fmtN(ltp, 2)}</strong>${changeHtml}</button><span role="button" tabindex="0" class="oc-ltp-chart-btn" onclick="event.stopPropagation();${chartCall}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();${chartCall}}" aria-label="Open ${fmtI(strike)} ${sideLabel} live chart" title="Open ${fmtI(strike)} ${sideLabel} chart">📈</span></div></td>`;
  };
  return `
    <div class="oc-native-chain" id="option-chain-table" ${tableOpen?'':'hidden'}>
      <div class="oc-native-scroll">
        <table class="oc-ledger-table" data-view="${ledgerView}" aria-label="Option Chain ledger by strike">
          <colgroup>
            <col class="c-depth"><col class="c-sig"><col class="c-vol"><col class="c-iv"><col class="c-prem"><col class="c-ltp"><col class="c-strike"><col class="c-ltp"><col class="c-oi"><col class="c-chg"><col class="c-capital">
            <col class="c-delta"><col class="c-gamma"><col class="c-theta"><col class="c-vega"><col class="c-foot"><col class="c-struct">
          </colgroup>
          <thead>
            <tr>
              <th class="oc-metric depth">Depth <small>Bid total / Ask total</small></th>
              <th class="oc-metric positioning">Signal <small>composite</small></th>
              <th class="oc-metric activity positioning">Volume <small>PE / CE</small></th>
              <th class="oc-metric activity positioning greeks">IV <small>PE / CE</small></th>
              <th class="oc-metric activity positioning">Premium ₹ <small>PE / CE</small></th>
              <th class="ce">CE LTP <small>change</small></th>
              <th class="strike">Strike <small>PCR</small></th>
              <th class="pe">PE LTP <small>change</small></th>
              <th class="oc-metric positioning">Open Int <small>PE / CE</small></th>
              <th class="oc-metric positioning">Chg OI <small>${window.dashboardInstrumentMode === 'currency' ? 'PE / CE · since update' : 'PE / CE'}</small></th>
              <th class="oc-metric positioning">Capital Flow <small>${d.instrument==='MCX_FUT'?'Day ΔOI × LTP':window.dashboardInstrumentMode==='currency'?'PE / CE · since update':'PE / CE'}</small></th>
              <th class="oc-metric greeks">Delta <small>PE / CE</small></th>
              <th class="oc-metric greeks">Gamma <small>PE / CE</small></th>
              <th class="oc-metric greeks">Theta <small>PE / CE</small></th>
              <th class="oc-metric greeks">Vega <small>PE / CE</small></th>
              <th class="oc-metric advanced">Footprint <small>0–100</small></th>
              <th class="oc-metric advanced">Structure <small>strike</small></th>
            </tr>
          </thead>
          <tbody>
            ${ledgerChain.map((r, rowIdx) => { const strikeNum=Number(r.strike); const sig=chainCombinedSignal(r.ceSignal,r.peSignal); const isAtm=strikeNum===atmStrikeVal; const g=greeksByStrike.get(strikeNum)||{}; const structure=structureByStrike[Number(r.strike)]; const structureText=structure?structure.text:(isAtm?'ATM':'—'); const structureStyle=structure&&structure.color?` style="color:${structure.color}"`:''; const oiWinner=(Number(r.peOI)||0)===(Number(r.ceOI)||0)?'':((Number(r.peOI)||0)>(Number(r.ceOI)||0)?'pe':'ce'); const chgWinner=Math.abs(Number(r.peChgOI)||0)===Math.abs(Number(r.ceChgOI)||0)?'':(Math.abs(Number(r.peChgOI)||0)>Math.abs(Number(r.ceChgOI)||0)?'pe':'ce'); const itmClass=spotPrice>0?(strikeNum<spotPrice?' itm-ce':strikeNum>spotPrice?' itm-pe':''):''; const nextStrike=rowIdx<ledgerChain.length-1?Number(ledgerChain[rowIdx+1].strike):null; const isSpotBelow=spotPrice>0&&nextStrike!=null&&((strikeNum<=spotPrice&&nextStrike>spotPrice)||(strikeNum>=spotPrice&&nextStrike<spotPrice)); const badges=[]; if(ceWallStrike>0&&strikeNum===ceWallStrike)badges.push('<span class="oc-strike-badge ce" title="Call OI Resistance Wall">CE WALL</span>'); if(peWallStrike>0&&strikeNum===peWallStrike)badges.push('<span class="oc-strike-badge pe" title="Put OI Support Wall">PE WALL</span>'); if(maxPainStrike>0&&strikeNum===maxPainStrike)badges.push('<span class="oc-strike-badge mp" title="Max Pain Level">MP</span>'); const strikeBadges=badges.length?`<span class="oc-strike-badges">${badges.join('')}</span>`:''; return `<tr class="oc-ledger-row ${isAtm?'atm':''}${itmClass}${isSpotBelow?' spot-below':''}" data-strike="${strikeNum}">
              <td class="oc-metric depth"><div class="oc-ledger-stack"><span class="side-value pe">${fmtDepthCell(r,'pe')}</span><span class="side-value ce">${fmtDepthCell(r,'ce')}</span></div></td>
              <td class="oc-metric positioning signal"><span class="oc-ledger-signal ${sig.cls||''}">${escapeHtml(sig.label||'Mixed')}</span></td>
              <td class="oc-metric activity positioning"><div class="oc-ledger-stack"><span class="pe">${fmtCrLK(r.peVol)}</span><span class="ce">${fmtCrLK(r.ceVol)}</span></div></td>
              <td class="oc-metric activity positioning greeks"><div class="oc-ledger-stack"><span class="pe">${fmtN(r.peIV,2)}%</span><span class="ce">${fmtN(r.ceIV,2)}%</span></div></td>
              <td class="oc-metric activity positioning"><div class="oc-ledger-stack"><span class="pe">₹${fmtCrLK(r.pePremiumLocked)}</span><span class="ce">₹${fmtCrLK(r.cePremiumLocked)}</span></div></td>
              ${renderLtpCell('ce', r)}
              <td class="strike"><button type="button" onclick="event.stopPropagation();openOptionChainAtStrike(${Number(r.strike)})" aria-label="Open Strike Detail for ${fmtI(r.strike)}"><strong>${fmtI(r.strike)}</strong><small>PCR ${r.ceOI?fmtN((r.peOI||0)/r.ceOI,2):'—'}</small>${strikeBadges}</button></td>
              ${renderLtpCell('pe', r)}
              <td class="oc-metric positioning"><div class="oc-ledger-stack"><span class="side-value pe oc-oi-bar ${oiWinner==='pe'?'dominant':''}" style="--oc-bar:${barPct(r.peOI,maxLedgerOi)}%">${fmtCrLK(r.peOI)}</span><span class="side-value ce oc-oi-bar ${oiWinner==='ce'?'dominant':''}" style="--oc-bar:${barPct(r.ceOI,maxLedgerOi)}%">${fmtCrLK(r.ceOI)}</span></div></td>
              <td class="oc-metric positioning"><div class="oc-ledger-stack"><span class="side-value pe oc-oi-bar ${chgWinner==='pe'?'dominant':''}" style="--oc-bar:${hasOiChangeData?barPct(r.peChgOI,maxLedgerChgOi):0}%">${hasOiChangeData?signedFmt(r.peChgOI):'—'}</span><span class="side-value ce oc-oi-bar ${chgWinner==='ce'?'dominant':''}" style="--oc-bar:${hasOiChangeData?barPct(r.ceChgOI,maxLedgerChgOi):0}%">${hasOiChangeData?signedFmt(r.ceChgOI):'—'}</span></div></td>
             <td class="oc-metric positioning"><div class="oc-ledger-stack"><span class="side-value pe">${fmtCapital(rowCapitalFlow(r.peChgOI, r.peLTP, r.peCapitalFlow))}</span><span class="side-value ce">${fmtCapital(rowCapitalFlow(r.ceChgOI, r.ceLTP, r.ceCapitalFlow))}</span></div></td>
              <td class="oc-metric greeks"><div class="oc-ledger-stack"><span class="pe">${fmtN(g.pDelta,3)}</span><span class="ce">${fmtN(g.cDelta,3)}</span></div></td>
              <td class="oc-metric greeks"><div class="oc-ledger-stack"><span class="pe">${fmtN(g.pGamma,5)}</span><span class="ce">${fmtN(g.cGamma,5)}</span></div></td>
              <td class="oc-metric greeks"><div class="oc-ledger-stack"><span class="pe">${fmtN(g.pTheta,2)}</span><span class="ce">${fmtN(g.cTheta,2)}</span></div></td>
              <td class="oc-metric greeks"><div class="oc-ledger-stack"><span class="pe">${fmtN(g.pVega,2)}</span><span class="ce">${fmtN(g.cVega,2)}</span></div></td>
              <td class="oc-metric advanced footprint"><strong>${r.footprintScore==null?'—':fmtN(r.footprintScore,0)}</strong></td>
              <td class="oc-metric advanced structure"${structureStyle} title="${escapeHtml(structureText)}">${escapeHtml(structureText)}</td>
            </tr>`; }).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
};

ChainView.prototype.syncOptionChainTable = function(d) {
  const currentTable = document.getElementById('option-chain-table');
  if (!currentTable || !d) return false;
  const range = typeof _chainRange !== 'undefined' ? _chainRange : '';
  if (currentTable._syncedPayload === d && currentTable._syncedRange === range) return false;
  const template = document.createElement('template');
  template.innerHTML = this.buildOptionChainTableHtml(d, !currentTable.hidden).trim();
  const freshTable = template.content.firstElementChild;
  if (!freshTable) return false;
  if (typeof _patchExpandedLedgerRows === 'function') {
    _patchExpandedLedgerRows(currentTable, freshTable);
  }
  currentTable._syncedPayload = d;
  currentTable._syncedRange = range;
  return true;
};

ChainView.prototype.buildChainSummaryHtml = function(d) {
  const chain = getFilteredChainForRange(d, _summaryRange);
  if(!chain.length){
    return `
  <div class="section-card sc-green" id="chain-summary-card">
    <div class="section-header oi-snap-toolbar">
      <div class="oi-snap-title-group">
        <span class="section-title nav-card-header-label"><span class="section-icon">📊</span>Option Snapshot</span>
      </div>
      <div class="oi-snap-header-actions">
        <label class="oi-snap-range"><span>Range</span><select data-summary-range-select onchange="switchSummaryRange(Number(this.value),this)" aria-label="Summary strike range">${typeof buildRangeSelectOptionsHtml === 'function' ? buildRangeSelectOptionsHtml(_summaryRange) : ''}</select></label>
      </div>
    </div>
    <div class="dd-empty">Awaiting chain data…</div>
  </div>`;
  }

  return `
  <div class="section-card sc-green" id="chain-summary-card">
    <div class="section-header oi-snap-toolbar">
      <div class="oi-snap-title-group">
        <span class="oi-snap-heading nav-card-header-label">
          <svg width="20" height="16" viewBox="0 0 20 16" fill="none"><rect x="1" y="5" width="7" height="11" rx="1" fill="var(--ce)"/><rect x="12" y="1" width="7" height="15" rx="1" fill="var(--pe)"/></svg>
          Option Snapshot
        </span>
      </div>
      <nav class="oi-snap-center-actions" aria-label="Option Snapshot tools">
        <button type="button" onclick="app.ui.markMarketAction('option-chain');openOptionChainModal()" aria-label="Open the full Option Chain">Option Chain <span aria-hidden="true">↗</span></button>
        <button type="button" onclick="app.ui.markMarketAction('oi-flow');app.oiFlow.nativeChartMode='chg';openOIDashboardModal()" aria-label="Open the OI change summary">OI Flow <span aria-hidden="true">↗</span></button>
        <button type="button" onclick="openGreeksModal()" aria-label="Open the per-strike Greeks and Net GEX table" title="Open the per-strike Greeks &amp; Net GEX table">Greeks / GEX <span aria-hidden="true">↗</span></button>
      </nav>
      <div class="oi-snap-header-actions">
        <label class="oi-snap-range"><span>Range</span><select data-summary-range-select onchange="switchSummaryRange(Number(this.value),this)" aria-label="Summary strike range">${typeof buildRangeSelectOptionsHtml === 'function' ? buildRangeSelectOptionsHtml(_summaryRange) : ''}</select></label>
      </div>
    </div>

    <div class="oi-snap-content">
    ${this.buildChainSummaryCardsHtml(d, chain)}
    ${this.buildOptionChainTableHtml(d, this.chainTableOpen === true)}
    </div>
  </div>`;
};

  // dOI · 5/15/30m detail card remains removed. Intraday flow now belongs
  // to D-07 (Vol/OI Velocity + OI Flow), not this D-04 positioning card.
  // Its old mount point remains intentionally absent from row3.

  // ── Volume & Vol/OI DETAIL (Tier-3 collapsible) ──
  // Same treatment as buildDoiDetailHtml above: previously the 3rd
  // arp-sum-card inside buildChainSummaryHtml, moved out to its own
  // collapsible card so the always-visible Snapshot grid shows 2 cards
  // (OI Summary, Chg OI Summary) instead of 3. Same calculation and
  // arp-vratio-* markup as before, just relocated + collapsed by default;
ChainView.prototype.buildVolOiDetailHtml = function(d) {
  const chain = getFilteredChain(d);
  if(!chain.length) return '';

  // computeRangeChainTotals (metrics.js, IA redesign step 6) — same OI
  // totals as buildChainSummaryHtml above; only totalCe/totalPe are used
  // here (as vol-ratio denominators), .pcr is unused in this function.
  const {totalCe, totalPe} = computeRangeChainTotals(chain);
  const totalCeVol = chain.reduce((s,r)=>s+(r.ceVol||0),0);
  const totalPeVol = chain.reduce((s,r)=>s+(r.peVol||0),0);
  const ratioCap = 3;
  const ceRatio = totalCeVol/(totalCe||1);
  const peRatio = totalPeVol/(totalPe||1);

  return `
  <details class="card" id="voloi-detail-card">
    <summary>
      <div class="card-head"><span class="ic">📶</span>Volume &amp; Vol/OI</div>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      <div class="arp-vratio-rows">
        <div class="arp-vratio-row">
          <span class="arp-vratio-side" style="color:var(--neg);">CE</span>
          <span class="arp-vratio-num" style="color:var(--neg);">${fmtCrLK(totalCeVol)}</span>
          <div class="arp-vratio-track"><div class="arp-vratio-fill ce" style="width:${Math.min(100,(ceRatio/ratioCap)*100)}%;"></div></div>
          <span class="arp-vratio-val">${fmtN(ceRatio,2)}x</span>
        </div>
        <div class="arp-vratio-row">
          <span class="arp-vratio-side" style="color:var(--pos);">PE</span>
          <span class="arp-vratio-num" style="color:var(--pos);">${fmtCrLK(totalPeVol)}</span>
          <div class="arp-vratio-track"><div class="arp-vratio-fill pe" style="width:${Math.min(100,(peRatio/ratioCap)*100)}%;"></div></div>
          <span class="arp-vratio-val">${fmtN(peRatio,2)}x</span>
        </div>
      </div>
      <div class="legend-foot"><span><b>Vol/OI</b> today's traded volume divided by open interest, summed across visible strikes</span></div>
    </div>
  </details>`;
};


  // ── FULL IV SURFACE (modal content) ──
  // NOTE: the old standalone "IV Surface" alerts card (buildIvAlertsHtml)
  // that used to render here into its own always-visible #sec-iv section
  // has been removed — its alerts and "Full Surface →" link now live
  // inside chain-greeks.js's buildIvHvSkewDetailHtml (the Tier-3
  // "IV vs HV / Skew" collapsible), since that card had no role of its
  // own beyond "No IV alerts right now" most of the time.
  // Same per-strike CE/PE bar table + Skew/Max IV/Min IV footer that used
  // to render inline in the main template. Pulled out into its own method
  // so it can be (a) written once into the modal's static content div and
  // (b) refreshed from that same place on every tick / expiry switch via
  // renderIvSurfaceModal() below, instead of duplicating this markup in
  // both the initial template and the incremental-refresh path.
  //
  // SIZE FIX: the previous version bumped bar height/font-size to near-
  // double the original compact mockup to fix a "too-tiny" complaint, but
  // that overcorrected — full-width modal rows ballooned to ~90px each.
  // Pulled padding/gap/bar-height/font-size back down to a middle ground
  // (still bigger than the original 8px/9-10px cramped version, well
  // short of the 15px/1rem oversized one) so more strikes are visible per
  // screen without scrolling.
ChainView.prototype.buildIvSurfaceHtml = function(d, chain, atm) {
  const ivRows = Array.isArray(chain) ? chain : [];
  const maxIV = Math.max(...ivRows.map(r => Math.max(r.ceIV||0, r.peIV||0)), 1);
  const finitePos = v => v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0;

  // ── 1. IV Smile SVG (Strike vs CE IV & PE IV) ──
  const buildSmileSvg = () => {
    const pts = ivRows.filter(r => finitePos(r.strike) && (finitePos(r.ceIV) || finitePos(r.peIV)));
    if (pts.length < 2) {
      return '<div class="iv-empty-sub">Insufficient strike IV points to plot smile curve.</div>';
    }
    const W = 540, H = 148, L = 38, R = 14, T = 14, B = 24;
    const pw = W - L - R, ph = H - T - B;
    const hvVal = finitePos(d.hv30) ? Number(d.hv30) : null;
    const ivVals = pts.flatMap(r => [finitePos(r.ceIV) ? Number(r.ceIV) : null, finitePos(r.peIV) ? Number(r.peIV) : null]).filter(v => v != null);
    if (hvVal != null) ivVals.push(hvVal);
    const minY = Math.max(0, Math.min(...ivVals) - 1);
    const maxY = Math.max(minY + 1, Math.max(...ivVals) + 1);
    const minK = Number(pts[0].strike), maxK = Number(pts[pts.length - 1].strike);
    const kSpan = (maxK - minK) || 1;
    const xAt = k => L + ((Number(k) - minK) / kSpan) * pw;
    const yAt = v => T + ph - ((v - minY) / (maxY - minY)) * ph;

    const cePts = pts.filter(r => finitePos(r.ceIV)).map(r => `${xAt(r.strike).toFixed(1)},${yAt(Number(r.ceIV)).toFixed(1)}`);
    const pePts = pts.filter(r => finitePos(r.peIV)).map(r => `${xAt(r.strike).toFixed(1)},${yAt(Number(r.peIV)).toFixed(1)}`);
    const atmX = (atm != null && Number(atm) >= minK && Number(atm) <= maxK) ? xAt(Number(atm)) : null;
    const hvY = hvVal != null ? yAt(hvVal) : null;

    const midK = pts[Math.floor(pts.length / 2)].strike;
    return `<svg viewBox="0 0 ${W} ${H}" class="iv-smile-svg" role="img" aria-label="Implied volatility smile across strikes">
      <line x1="${L}" y1="${T}" x2="${W - R}" y2="${T}" stroke="var(--border)" stroke-dasharray="2 3" />
      <line x1="${L}" y1="${T + ph}" x2="${W - R}" y2="${T + ph}" stroke="var(--border)" />
      <text x="${L - 4}" y="${T + 4}" text-anchor="end" fill="var(--text-tertiary)" font-size="9">${fmtN(maxY, 1)}%</text>
      <text x="${L - 4}" y="${T + ph}" text-anchor="end" fill="var(--text-tertiary)" font-size="9">${fmtN(minY, 1)}%</text>
      <text x="${L}" y="${H - 6}" text-anchor="start" fill="var(--text-tertiary)" font-size="9">${fmtI(minK)}</text>
      <text x="${xAt(midK).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="var(--text-tertiary)" font-size="9">${fmtI(midK)}</text>
      <text x="${W - R}" y="${H - 6}" text-anchor="end" fill="var(--text-tertiary)" font-size="9">${fmtI(maxK)}</text>
      ${atmX != null ? `<line x1="${atmX.toFixed(1)}" y1="${T}" x2="${atmX.toFixed(1)}" y2="${T + ph}" stroke="var(--warn)" stroke-width="1" stroke-dasharray="3 3" />` : ''}
      ${hvY != null ? `<line x1="${L}" y1="${hvY.toFixed(1)}" x2="${W - R}" y2="${hvY.toFixed(1)}" stroke="var(--info)" stroke-width="1" stroke-dasharray="2 3" />` : ''}
      ${cePts.length >= 2 ? `<polyline fill="none" stroke="var(--neg)" stroke-width="1.8" points="${cePts.join(' ')}" />` : ''}
      ${pePts.length >= 2 ? `<polyline fill="none" stroke="var(--pos)" stroke-width="1.8" points="${pePts.join(' ')}" />` : ''}
    </svg>`;
  };

  // ── 2. Cross-Expiry IV Term Structure ──
  const buildTermHtml = () => {
    let pts = Array.isArray(d.ivTermStructure) && d.ivTermStructure.length
      ? d.ivTermStructure.slice()
      : [];
    if (!pts.length) {
      const seen = new Set();
      if (d.expiry) {
        seen.add(d.expiry);
        pts.push({
          expiry: d.expiry, dte: Number(d.dte || 0),
          atmIV: d.atmIV, straddle: d.straddle,
          wingSkew25d: d.ivSkewMetrics?.wingSkew25d ?? null, isPrimary: true,
        });
      }
      Object.entries(d.chainMeta || {}).forEach(([exp, meta]) => {
        if (!exp || seen.has(exp) || !meta) return;
        seen.add(exp);
        pts.push({
          expiry: exp, dte: Number(meta.dte || 0),
          atmIV: meta.atmIV, straddle: meta.straddle,
          wingSkew25d: meta.wingSkew25d ?? null, isPrimary: false,
        });
      });
      pts.sort((a, b) => (a.dte || 0) - (b.dte || 0));
    }
    const validPts = pts.filter(p => finitePos(p.atmIV));
    let badge = '<span class="iv-term-badge">Single expiry</span>';
    if (validPts.length >= 2) {
      const diff = Number(validPts[validPts.length - 1].atmIV) - Number(validPts[0].atmIV);
      const label = diff >= 0.35 ? 'Contango' : diff <= -0.35 ? 'Backwardation' : 'Flat';
      const cls = diff >= 0.35 ? 'bull' : diff <= -0.35 ? 'bear' : '';
      badge = `<span class="iv-term-badge ${cls}">${label} (${diff > 0 ? '+' : ''}${fmtN(diff, 2)}%)</span>`;
    }
    const maxTermIv = Math.max(...validPts.map(p => Number(p.atmIV)), 1);
    const termRows = pts.length
      ? pts.map(p => {
        const w = finitePos(p.atmIV) ? Math.max(8, Math.round((Number(p.atmIV) / maxTermIv) * 100)) : 0;
        const skewStr = p.wingSkew25d != null && Number.isFinite(Number(p.wingSkew25d))
          ? `${Number(p.wingSkew25d) > 0 ? '+' : ''}${fmtN(p.wingSkew25d, 1)}%`
          : '—';
        return `<div class="iv-term-row${p.isPrimary ? ' is-primary' : ''}">
          <span class="iv-term-exp">${escapeHtml(p.expiry || '—')} <small>(${Number(p.dte || 0)}d)</small></span>
          <span class="iv-term-bar-wrap"><i style="width:${w}%"></i></span>
          <strong class="iv-term-val">${finitePos(p.atmIV) ? `${fmtN(p.atmIV, 2)}%` : '—'}</strong>
          <small class="iv-term-skew" title="25-delta wing skew">Skew ${skewStr}</small>
        </div>`;
      }).join('')
      : '<div class="iv-empty-sub">No multi-expiry metadata available.</div>';
    return `<div class="iv-term-card">
      <div class="iv-subhead"><span>Term Structure</span>${badge}</div>
      <div class="iv-term-rows">${termRows}</div>
    </div>`;
  };

  const headerHtml = `<div style="display:grid;grid-template-columns:1fr 84px 1fr;align-items:center;gap:8px;padding:0 10px 6px;border-bottom:1px solid var(--border);margin-bottom:4px;">
      <div style="text-align:right;font-size:0.6875rem;font-weight:700;color:var(--neg);text-transform:uppercase;letter-spacing:.06em;">CE IV</div>
      <div style="text-align:center;font-size:0.6875rem;font-weight:700;color:var(--text-tertiary);text-transform:uppercase;letter-spacing:.06em;">Strike</div>
      <div style="text-align:left;font-size:0.6875rem;font-weight:700;color:var(--pos);text-transform:uppercase;letter-spacing:.06em;">PE IV</div>
    </div>`;

  let rowsHtml = '';
  ivRows.forEach(r => {
    const ia = r.atm || r.strike === atm;
    const ceIV = r.ceIV || 0;
    const peIV = r.peIV || 0;
    const ceWidthPct = Math.max((ceIV / maxIV) * 100, 3);
    const peWidthPct = Math.max((peIV / maxIV) * 100, 3);
    rowsHtml += `<div style="display:grid;grid-template-columns:1fr 84px 1fr;align-items:center;gap:8px;padding:2px 10px;${ia?'background:rgba(18,184,134,0.08);border-radius:6px;':''}">
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;">
        <span style="font-size:0.75rem;font-family:var(--mono);color:var(--neg);font-weight:600;white-space:nowrap;min-width:44px;text-align:right;">${fmtN(ceIV,2)}%</span>
        <div style="flex:1 1 auto;min-width:0;display:flex;justify-content:flex-end;">
          <div style="height:7px;border-radius:2px 0 0 2px;background:var(--neg);width:${ceWidthPct}%;min-width:4px;"></div>
        </div>
      </div>
      <div style="text-align:center;padding:0 4px;">
        <span style="font-family:var(--mono);font-size:0.75rem;font-weight:${ia?700:500};color:${ia?'var(--pos)':'var(--text-secondary)'};white-space:nowrap;">${fmtI(r.strike)}${ia?' ★':''}</span>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-start;gap:6px;">
        <div style="flex:1 1 auto;min-width:0;">
          <div style="height:7px;border-radius:0 2px 2px 0;background:var(--pos);width:${peWidthPct}%;min-width:4px;"></div>
        </div>
        <span style="font-size:0.75rem;font-family:var(--mono);color:var(--pos);font-weight:600;white-space:nowrap;min-width:44px;">${fmtN(peIV,2)}%</span>
      </div>
    </div>`;
  });
  const ivCandidates = ivRows.flatMap(r => [r.ceIV, r.peIV]).filter(v => v != null && Number.isFinite(Number(v)));
  const minIV = ivCandidates.length ? Math.min(...ivCandidates) : 0;
  const skewM = d.ivSkewMetrics && typeof d.ivSkewMetrics === 'object' ? d.ivSkewMetrics : {};
  const wingSkewStr = skewM.wingSkew25d != null ? `${skewM.wingSkew25d > 0 ? '+' : ''}${fmtN(skewM.wingSkew25d, 2)}% (${escapeHtml(skewM.skewRegime || '')})` : '—';
  const smileSlopeStr = skewM.smileSlope != null ? `${skewM.smileSlope > 0 ? '+' : ''}${fmtN(skewM.smileSlope, 2)}%` : '—';

  return `<div class="iv-surface-plot">
    <div class="iv-analytics-strip">
      <div class="iv-smile-card">
        <div class="iv-subhead">
          <span>IV Smile</span>
          <span class="iv-smile-legend"><i class="ce">■ CE</i> <i class="pe">■ PE</i> <i class="atm">┆ ATM</i>${finitePos(d.hv30) ? ` <i class="hv">┈ HV30 ${fmtN(d.hv30, 1)}%</i>` : ''}</span>
        </div>
        ${buildSmileSvg()}
      </div>
      ${buildTermHtml()}
    </div>
    ${headerHtml}<div class="iv-surface-rows">${rowsHtml}</div>
  </div>
    <div class="iv-surface-footer">
      <span>25Δ Wing Skew <strong style="color:var(--warn);">${wingSkewStr}</strong></span>
      <span>Smile Slope <strong>${smileSlopeStr}</strong></span>
      <span>Wall Skew <strong style="color:var(--warn);">${fmtN(d.atmSkew,2)}%</strong></span>
      <span>Max IV <strong style="color:var(--neg);">${fmtN(maxIV,2)}%</strong></span>
      <span>Min IV <strong style="color:var(--pos);">${fmtN(minIV,2)}%</strong></span>
    </div>`;
};

// Fetches (and caches for 5 minutes) the recorder's resolved hit-rate
// stats for the Short Horizon card's track-record line. Read-only —
// the stats never influence the decision itself.
ChainView.prototype._ensureShCalibration = function(symbol) {
  this._shCal = this._shCal || {};
  this._shCalInflight = this._shCalInflight || {};
  const cached = this._shCal[symbol];
  if ((cached && Date.now() - (cached._fetchedAt || 0) < 300000)
      || this._shCalInflight[symbol]) return;
  this._shCalInflight[symbol] = true;
  if (typeof fetch !== 'function') { delete this._shCalInflight[symbol]; return; }
  fetch(`/api/short-horizon/calibration?symbol=${encodeURIComponent(symbol)}`)
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (data && !data.error) {
        data._fetchedAt = Date.now();
        this._shCal[symbol] = data;
        const payload = (typeof _data !== 'undefined' && _data) ? _data : null;
        if (payload && String(payload.symbol || '').toUpperCase() === symbol
            && (window.dashboardInstrumentMode || 'equity') === 'equity'
            && typeof this.patchTopBarAndDecision === 'function') {
          this.patchTopBarAndDecision(payload);
        }
      }
    })
    .catch(() => {})
    .finally(() => { delete this._shCalInflight[symbol]; });
};

ChainView.prototype._extractHistoricalSetupQuery = function(d, dec) {
  const symbol = String(d?.symbol || '').trim().toUpperCase();
  const actionType = String(dec?.actionType || 'WAIT').trim().toUpperCase();
  const bias = String(dec?.bias || 'NEUTRAL').trim().toUpperCase();
  const regime = String((dec?.market && dec.market.regime) || (d?.marketRegime && d.marketRegime.regime) || 'Indeterminate').trim();
  const dte = Number.isFinite(Number(d?.dte)) ? Math.max(0, Math.round(Number(d.dte))) : null;
  const confidence = Number.isFinite(Number(dec?.confidence)) ? Math.round(Number(dec.confidence)) : 0;
  const paState = String((dec?.priceActionConfirmation && dec.priceActionConfirmation.state) || '').trim();
  const trapPrefixes = ['max-pain:pin', 'wall:pe', 'wall:ce', 'range-hang', 'confirmation:oversold-oi-support', 'iv-crush'];
  const trapsSet = new Set();
  (Array.isArray(dec?.activeSignals) ? dec.activeSignals : []).forEach((sig) => {
    const sid = String((sig && sig.id) || '').trim().toLowerCase();
    for (const prefix of trapPrefixes) {
      if (sid.startsWith(prefix)) {
        trapsSet.add(prefix === 'confirmation:oversold-oi-support' ? 'oversold-oi-support' : prefix);
        break;
      }
    }
  });
  const traps = [...trapsSet].sort().join(',');
  const dteBucket = dte == null ? '2+' : dte <= 0 ? '0' : dte === 1 ? '1' : '2+';
  const confBucket = confidence >= 60 ? '60+' : confidence >= 40 ? '40-59' : '<40';
  const cacheKey = [symbol, actionType, bias, regime, dteBucket, confBucket, traps, paState].join('|');
  return { symbol, actionType, bias, regime, dte, confidence, traps, paState, cacheKey };
};

ChainView.prototype._ensureHistoricalExperience = function(query) {
  if (!query || !query.symbol || typeof fetch !== 'function') return;
  this._histExp = this._histExp || {};
  this._histExpInflight = this._histExpInflight || {};
  const cached = this._histExp[query.cacheKey];
  if ((cached && Date.now() - (cached._fetchedAt || 0) < 300000)
      || this._histExpInflight[query.cacheKey]) return;
  this._histExpInflight[query.cacheKey] = true;
  const params = [
    `symbol=${encodeURIComponent(query.symbol)}`,
    `action_type=${encodeURIComponent(query.actionType)}`,
    `bias=${encodeURIComponent(query.bias)}`,
    `regime=${encodeURIComponent(query.regime)}`,
    query.dte != null ? `dte=${encodeURIComponent(String(query.dte))}` : '',
    `confidence=${encodeURIComponent(String(query.confidence))}`,
    query.traps ? `traps=${encodeURIComponent(query.traps)}` : '',
    query.paState ? `pa_state=${encodeURIComponent(query.paState)}` : '',
  ].filter(Boolean).join('&');
  fetch(`/api/decision/historical-experience?${params}`)
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (data && !data.error) {
        data._fetchedAt = Date.now();
        this._histExp[query.cacheKey] = data;
        this._histExpLastBySymbol = this._histExpLastBySymbol || {};
        this._histExpLastBySymbol[query.symbol] = data;
        const payload = (typeof _data !== 'undefined' && _data) ? _data : null;
        if (payload && String(payload.symbol || '').trim().toUpperCase() === query.symbol
            && (window.dashboardInstrumentMode || 'equity') === 'equity'
            && typeof this.refreshDecisionBoxGuarded === 'function') {
          this.refreshDecisionBoxGuarded(payload);
        }
      }
    })
    .catch(() => {})
    .finally(() => { delete this._histExpInflight[query.cacheKey]; });
};

ChainView.prototype._buildHistoricalExperienceHtml = function(d, dec) {
  if ((window.dashboardInstrumentMode || 'equity') !== 'equity' || d?._currencyPayload) return '';
  const query = this._extractHistoricalSetupQuery(d, dec);
  if (!query.symbol) return '';
  this._ensureHistoricalExperience(query);
  const exact = (this._histExp && this._histExp[query.cacheKey]) || null;
  // A previous setup for this symbol can have different action/regime filters.
  const hist = exact;
  if (!hist || hist.available === false) {
    if (!hist) {
      return `<div class="decision-history-hover"><button type="button" class="decision-history-strip decision-history-strip--neutral" aria-expanded="false" aria-describedby="decision-history-popover" title="Loading past market analogues for this setup"><span class="decision-history-badge">Past Exp</span><span class="decision-history-headline">Scanning similar past setups…</span></button></div>`;
    }
    return '';
  }

  const rawTone = String(hist?.verdict?.tone || 'neutral').toLowerCase();
  const toneCls = (rawTone === 'positive' || rawTone === 'caution') ? rawTone : 'neutral';
  const badgeLabel = toneCls === 'positive' ? 'Past Edge' : toneCls === 'caution' ? 'Past Caution' : 'Past Exp';
  const match = hist.match || {};
  const winInfo = hist.historyWindow || {};
  const spotOutcomes = hist.spotOutcomes || {};
  const stratOutcomes = hist.strategyOutcomes || {};
  const modifiers = Array.isArray(hist.modifiers) ? hist.modifiers : [];
  const analogues = Array.isArray(hist.recentAnalogues) ? hist.recentAnalogues : [];
  const validation = hist.validation || {};

  const fmtPts = (v) => (v != null && Number.isFinite(Number(v)))
    ? `${Number(v) >= 0 ? '+' : '−'}${Math.abs(Number(v)).toFixed(1)}`
    : '—';
  const ptsTone = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) !== 0)
    ? (Number(v) > 0 ? 'var(--pos)' : 'var(--neg)')
    : 'var(--text-secondary)';
  const fmtWin = (v) => (v != null && Number.isFinite(Number(v))) ? `${Math.round(Number(v))}%` : '—';

  const s15 = spotOutcomes['15m'];
  const s60 = spotOutcomes['60m'];
  const sEod = spotOutcomes.eod;
  const optEod = stratOutcomes.eod;
  const metaBits = [];
  if (Number.isFinite(Number(match.spells))) metaBits.push(`${Number(match.spells)} spells`);
  if (Number.isFinite(Number(match.days))) metaBits.push(`${Number(match.days)}d`);
  if (optEod && Number.isFinite(Number(optEod.meanPts))) {
    metaBits.push(`Opt EOD ${fmtPts(optEod.meanPts)}`);
  } else if (sEod && Number.isFinite(Number(sEod.meanSignedPts))) {
    metaBits.push(`EOD ${fmtPts(sEod.meanSignedPts)}`);
  }
  const metaLabel = metaBits.join(' · ');

  const horizonRows = [['15m', '+15m'], ['30m', '+30m'], ['60m', '+60m'], ['eod', 'EOD']]
    .map(([key, label]) => {
      const s = spotOutcomes[key];
      const o = stratOutcomes[key];
      if (!s && !o) return '';
      const sText = s ? `${fmtWin(s.winRatePct)} (${fmtPts(s.meanSignedPts)})` : '—';
      const oText = o ? `${fmtWin(o.winRatePct)} (${fmtPts(o.meanPts)})` : '—';
      return `<div class="decision-history-row">
        <span>${label}</span>
        <strong style="color:${ptsTone(s?.meanSignedPts)};">${escapeHtml(sText)}${s ? `<small class="decision-history-sample">n=${Number(s.samples) || 0} · ${Number(s.spells) || 0} spells</small>` : ''}</strong>
        <strong style="color:${ptsTone(o?.meanPts)};">${escapeHtml(oText)}</strong>
      </div>`;
    })
    .filter(Boolean)
    .join('');

  const modifiersHtml = modifiers.length
    ? `<div class="decision-history-modifiers">${modifiers.slice(0, 3).map((m) => {
        const mTone = m?.tone === 'positive' ? 'positive' : m?.tone === 'caution' ? 'caution' : 'neutral';
        return `<div class="decision-history-mod decision-history-mod--${mTone}"><strong>${escapeHtml(m?.label || 'Context')}</strong><span>${escapeHtml(m?.detail || '')}</span></div>`;
      }).join('')}</div>`
    : '';

  const validationRows = [['15m', '+15m'], ['30m', '+30m'], ['60m', '+60m'], ['eod', 'EOD']]
    .map(([key, label]) => {
      const v = validation.horizons?.[key];
      if (!v) return '';
      const interval = Array.isArray(v.liftInterval95) ? ` · 95% range ${fmtPts(v.liftInterval95[0])} to ${fmtPts(v.liftInterval95[1])}` : ' · 95% range unavailable';
      return `<div class="decision-history-mod"><strong>${label} · Lift ${escapeHtml(fmtPts(v.lift))} pts</strong><span>Baseline ${escapeHtml(fmtPts(v.baselineMean))} · Setup ${escapeHtml(fmtPts(v.meanMove))} · ${Number(v.spells) || 0} spells / ${Number(v.days) || 0} days${escapeHtml(interval)}</span></div>`;
    }).filter(Boolean).join('');
  const validationHtml = validationRows
    ? `<div class="decision-history-col-title">Walk-forward comparison</div><div class="decision-history-modifiers">${validationRows}</div><div class="decision-history-empty">Prior-day matching; baseline uses the same day and hour. Day-clustered intervals require at least 5 days. Positive lift means a larger signed move than baseline.</div>`
    : `<div class="decision-history-empty">Walk-forward comparison unavailable until enough prior days and completed outcomes exist.</div>`;

  const analoguesHtml = analogues.length
    ? analogues.slice(0, 5).map((a) => `
      <div class="decision-history-analogue-row">
        <span>${escapeHtml(`${a?.date || ''} ${a?.time || ''}`.trim())}</span>
        <strong>${a?.spot != null && Number.isFinite(Number(a.spot)) ? fmtI(Number(a.spot)) : '—'}</strong>
        <strong style="color:${ptsTone(a?.spot15mPts)};">${escapeHtml(fmtPts(a?.spot15mPts))}</strong>
        <strong style="color:${ptsTone(a?.spotEodPts)};">${escapeHtml(fmtPts(a?.spotEodPts))}</strong>
        <strong style="color:${ptsTone(a?.strategyEodPts)};">${escapeHtml(fmtPts(a?.strategyEodPts))}</strong>
      </div>`).join('')
    : '<div class="decision-history-empty">No spaced spell analogues found for this setup yet.</div>';

  const staleNotice = !exact ? ' (updating for current setup…)' : '';

  return `
    <div class="decision-history-hover">
      <button type="button" class="decision-history-strip decision-history-strip--${toneCls}" aria-expanded="false" aria-describedby="decision-history-popover" title="${escapeHtml(hist?.verdict?.summary || 'Click or hover for past similar-setup outcomes')}">
        <span class="decision-history-badge">${badgeLabel}</span>
        <span class="decision-history-headline">${escapeHtml(hist?.verdict?.headline || match.label || 'Past history')}${staleNotice}</span>
        ${metaLabel ? `<span class="decision-history-meta">${escapeHtml(metaLabel)}</span>` : ''}
        <span class="decision-history-caret" aria-hidden="true">▾</span>
      </button>
      <div id="decision-history-popover" class="decision-history-popover" role="tooltip">
        <div class="decision-history-popover-head">
          <div>
            <strong>Past Experience · ${escapeHtml(match.label || 'Setup')}</strong>
            <small>${escapeHtml(hist?.verdict?.summary || '')}</small>
          </div>
          <span class="decision-history-window">Archive ${Number(winInfo.tradingDays) || 0}d · ${Number(winInfo.minuteBars) || 0}m</span>
        </div>
        <div class="decision-history-columns">
          <section class="decision-history-col">
            <div class="decision-history-col-title">Outcome by Horizon</div>
            <div class="decision-history-empty">${Number(match.bars) || 0} matched minutes · ${Number(match.spells) || 0} spells · ${Number(match.days) || 0} days</div>
            <div class="decision-history-empty">${match.spotOutcomeMode === 'spot_change' ? 'Spot up rate and average price change.' : 'Positive directional outcome rate and average signed move.'} Spells may overlap in forward time.</div>
            <div class="decision-history-empty">Matching uses the criteria shown below. Confidence and price action are context only.</div>
            <div class="decision-history-table">
              <div class="decision-history-row decision-history-row--head"><span>Horizon</span><span>${match.spotOutcomeMode === 'spot_change' ? 'Spot up (avg)' : 'Spot positive (avg)'}</span><span>Opt/Spread</span></div>
              ${horizonRows || '<div class="decision-history-empty">Insufficient forward horizon bars.</div>'}
            </div>
            ${validationHtml}
            ${modifiersHtml}
          </section>
          <section class="decision-history-col decision-history-col--right">
            <div class="decision-history-col-title">Recent Similar Instances</div>
            <div class="decision-history-analogue-table">
              <div class="decision-history-analogue-row decision-history-analogue-row--head"><span>Date / Time</span><span>Spot</span><span>+15m</span><span>EOD</span><span>Opt</span></div>
              ${analoguesHtml}
            </div>
          </section>
        </div>
        <div class="decision-history-popover-foot">Observation-only · Matched: ${escapeHtml(match.label || '')}${match.priceActionContext && match.priceActionContext !== 'unavailable' ? ` · Current PA: ${escapeHtml(match.priceActionContext)} (context only)` : ''} · Never alters live confidence or action</div>
      </div>
    </div>`;
};

// Compact market-context chips rendered inside the Short Horizon card
// (below its content, right-aligned): PCR, GEX regime, theta decay — all
// figures already computed for Market Pulse. The 2–3m read itself is not
// repeated here because the card already shows it. Rendered inside
// #sec-decision so the per-tick outerHTML swap keeps the chips live.
ChainView.prototype._buildGlanceChipsHtml = function(d) {
  const glanceMode = window.dashboardInstrumentMode || 'equity';
  if (glanceMode === 'currency') {
    const pcrChain = typeof getFilteredChain === 'function' ? getFilteredChain(d) : (Array.isArray(d.chain) ? d.chain : []);
    const totals = pcrChain.length && typeof computeRangeChainTotals === 'function'
      ? computeRangeChainTotals(pcrChain)
      : null;
    const pcrText = totals && Number.isFinite(Number(totals.pcr)) ? fmtN(totals.pcr, 2) : '—';
    const oiSum = pcrChain.reduce((s, r) => s + (Number(r.ceOI) || 0) + (Number(r.peOI) || 0), 0);
    const oiText = oiSum > 0 ? (typeof fmtCrLK === 'function' ? fmtCrLK(oiSum) : fmtN(oiSum, 0)) : '—';
    return `<div class="glance-chip" title="Currency option-chain positioning summary"><span>CDS Chain</span><strong>${oiSum > 0 ? `OI ${oiText}` : 'Awaiting chain'}<small class="glance-chip-sub glance-chip-subline">PCR ${pcrText} · Greeks &amp; 5m flow unavailable</small></strong></div>`;
  }
  if (glanceMode !== 'equity' && glanceMode !== 'commodity') return '';
  const finite = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const chips = [];
  const chip = (label, valueHtml, tone, title) => chips.push(
    `<div class="glance-chip${tone ? ` glance-chip--${tone}` : ''}" title="${escapeHtml(title || '')}"><span>${escapeHtml(label)}</span><strong>${valueHtml}</strong></div>`);

  const greeks = typeof getVisibleRangeGreeks === 'function' ? getVisibleRangeGreeks(d) : [];
  const atm = typeof activeAtm === 'function' ? activeAtm(d) : null;
  const linkChip = greeks.length
    ? `<button type="button" class="glance-chip glance-chip--link" onclick="openGreeksModal()" title="Open the per-strike Greeks &amp; Net GEX table"><span>Chart</span><strong>Greeks / GEX ↗</strong></button>`
    : '';

  // Net GEX regime and theta decay share one "Greeks" chip — GEX is the
  // headline line, theta rides as the sub-line (same pattern as the PCR
  // line inside the Participation badge).
  const netGex = greeks.length && !d.optionsUnavailable && typeof computeNetGEX === 'function'
    ? computeNetGEX(greeks)
    : NaN;
  const theta = typeof getThetaDecayMetric === 'function' ? getThetaDecayMetric(greeks, atm, d) : null;
  const thetaFast = !!(theta && theta.available
    && theta.thetaPct > (typeof THETA_DECAY_ALERT_THRESHOLD_PCT === 'number' ? THETA_DECAY_ALERT_THRESHOLD_PCT : Infinity));
  const gexLine = Number.isFinite(netGex)
    ? (() => {
        const flip = typeof computeGammaFlip === 'function' ? computeGammaFlip(greeks, atm) : null;
        return `${netGex < 0 ? 'Short gamma' : 'Long gamma'} · ${fmtN(netGex, 2)}B${flip ? ` · Flip ${fmtI(flip.strike)}` : ''}`;
      })()
    : '';
  const thetaLine = theta && theta.available
    ? `Theta ${fmtN(theta.thetaPct, 1)}%/day${thetaFast ? ' · fast decay' : ''}`
    : '';
  if (gexLine || thetaLine) {
    const valueHtml = gexLine && thetaLine
      ? `${gexLine}<small class="glance-chip-sub glance-chip-subline">${thetaLine}</small>`
      : (gexLine || thetaLine);
    const tone = (Number.isFinite(netGex) && netGex < 0) || thetaFast
      ? 'caution'
      : (Number.isFinite(netGex) && netGex > 0 ? 'positive' : '');
    chip('Greeks', valueHtml, tone, 'Net gamma exposure and theta decay across visible strikes');
  }

  const pcrChain = typeof getFilteredChain === 'function' ? getFilteredChain(d) : (Array.isArray(d.chain) ? d.chain : []);
  const fallbackChain = !finite(d.totalPCR) && Array.isArray(pcrChain) && pcrChain.length
    && typeof computeRangeChainTotals === 'function'
    ? computeRangeChainTotals(pcrChain)
    : null;
  const resolvedPcr = finite(d.totalPCR) ? Number(d.totalPCR)
    : (fallbackChain && finite(fallbackChain.pcr) ? Number(fallbackChain.pcr) : null);
  // PCR context rides inside the Participation badge as a second line
  // instead of occupying its own chip — keeps the glance row to the
  // metrics that need standalone attention (Theta/GEX) plus the action.
  let pcrBadgeHtml = '';
  if (resolvedPcr != null) {
    const chgRows = Array.isArray(d.chain) && d.chain.length ? d.chain : pcrChain;
    const hasOiChg = Array.isArray(chgRows) && chgRows.some(r => finite(r.ceChgOI) || finite(r.peChgOI));
    let pcrShift = null;
    if (hasOiChg) {
      const sumCe = chgRows.reduce((s, r) => s + (Number(r.ceOI) || 0), 0);
      const sumPe = chgRows.reduce((s, r) => s + (Number(r.peOI) || 0), 0);
      const sumCeChg = chgRows.reduce((s, r) => s + (Number(r.ceChgOI) || 0), 0);
      const sumPeChg = chgRows.reduce((s, r) => s + (Number(r.peChgOI) || 0), 0);
      const prevCe = sumCe - sumCeChg;
      const prevPe = sumPe - sumPeChg;
      if (sumCe > 0 && prevCe > 0) {
        pcrShift = (sumPe / sumCe) - (prevPe / prevCe);
      }
    }
    const shiftCls = pcrShift > 0 ? 'up' : pcrShift < 0 ? 'down' : 'flat';
    const shiftHtml = pcrShift != null && Number.isFinite(pcrShift)
      ? ` <em class="glance-pcr-shift ${shiftCls}">${pcrShift >= 0 ? '▲' : '▼'}${fmtN(Math.abs(pcrShift), 2)}</em>`
      : '';
    const doi = finite(d.oiChgPCR) ? ` · ΔOI ${fmtN(d.oiChgPCR, 2)}` : '';
    const contrarianMode = d.pcrContrarian === 'Overbought' || resolvedPcr >= 1.65
      ? 'Overbought'
      : (d.pcrContrarian === 'Oversold' || (resolvedPcr > 0 && resolvedPcr <= 0.50))
        ? 'Oversold'
        : null;
    const contrarianTag = contrarianMode ? ` · ${contrarianMode}` : '';
    pcrBadgeHtml = `${fmtN(resolvedPcr, 2)}${shiftHtml}${doi}${contrarianTag}`;
  }

  const vel5 = (d.oiVelocity || []).find(b => Number(b.window) === 5);
  const flowReady = Boolean(vel5?.rows?.length
    || (d.chain || []).some(r => finite(r.ceVolChg) || finite(r.peVolChg)));
  {
    const oiDelta = (vel5?.rows || []).reduce((s, r) => s + (Number(r.ceDOI) || 0) + (Number(r.peDOI) || 0), 0);
    const volDelta = (d.chain || []).reduce((s, r) => s + (Number(r.ceVolChg) || 0) + (Number(r.peVolChg) || 0), 0);
    const fmtSignedCompact = typeof fmtCrLK === 'function'
      ? v => `${Number(v) > 0 ? '+' : ''}${fmtCrLK(v)}`
      : v => fmtN(v, 0);
    const participationValue = flowReady
      ? `OI ${fmtSignedCompact(oiDelta)} · Vol ${fmtSignedCompact(volDelta)} ↗`
      : 'Unavailable';
    const pcrLine = pcrBadgeHtml
      ? `<small class="glance-chip-sub glance-chip-subline">PCR ${pcrBadgeHtml}</small>`
      : '';
    const participationTitle = flowReady
      ? '5-minute OI and volume change plus PCR context — open Participation evidence'
      : 'Participation flow data is not available for this instrument yet';
    chips.push(`<button type="button" class="glance-chip glance-chip--action${flowReady ? '' : ' glance-chip--unavailable'}" onclick="secJump('zone-capital-flow')" title="${participationTitle}"><span>Participation</span><strong>${participationValue}${pcrLine}</strong></button>`);
  }

  return linkChip + chips.join('');
};
