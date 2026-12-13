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
    if (!indices.includes(active) && !stocks.includes(active)) indices = [active, ...indices];

    const opt = s => `<option value="${s}"${s===active?' selected':''}>${s}</option>`;
    return `<optgroup label="Indices">${indices.map(opt).join('')}</optgroup>`
      + `<optgroup label="Stocks">${stocks.map(opt).join('')}</optgroup>`
      + `<option value="__other__">Other…</option>`;
};

// DATA SOURCE options — the seven runtime market-data providers
// (SMARTAPI/UPSTOX/KITE/SHOONYA/BREEZE/KOTAK/NSE_BSE) from the backend's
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
  const spotChartTitle = casTitle
    ? `${casTitle} · Click to open ${activeSymbol} live chart`
    : `Click to open ${activeSymbol} live chart`;
  const spotChartTrigger = `role="button" tabindex="0" aria-label="Open ${escapeHtml(activeSymbol)} price chart" title="${escapeHtml(spotChartTitle)}" onclick="openPriceChartModal()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openPriceChartModal();}"`;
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
  const expiryRowHtml = (slotId, extraClass = '') => `<div class="topbar-expiry-row${extraClass ? ` ${extraClass}` : ''}"><span class="expiry-pill-label">Expiry · <b id="dte-display">${Number(d.dte) || 0}d</b></span><span id="${slotId}"></span></div>`;
  const modeSwitch = `<div class="instrument-mode-switch" role="group" aria-label="Instrument category">
    <div class="instrument-mode-option"><button type="button" data-mode="equity" class="${mode === 'equity' ? 'active' : ''}" aria-pressed="${mode === 'equity'}" onclick="setDashboardInstrumentMode('equity')">Equity</button></div>
    <div class="instrument-mode-option"><button type="button" data-mode="commodity" class="${mode === 'commodity' ? 'active' : ''}" aria-pressed="${mode === 'commodity'}" onclick="setDashboardInstrumentMode('commodity')">Commodities</button></div>
    <div class="instrument-mode-option"><button type="button" data-mode="currency" class="${mode === 'currency' ? 'active' : ''}" aria-pressed="${mode === 'currency'}" onclick="setDashboardInstrumentMode('currency')">Currency</button></div>
  </div>`;
  if (mode === 'commodity') {
    const commodityFeedState = d.quoteAvailable ? 'LIVE' : d.quoteError ? 'UNAVAILABLE' : 'CONNECTING';
    const sourceStatus = d.quoteAvailable ? 'AVAILABLE' : d.quoteError ? 'UNAVAILABLE' : 'CHECKING';
    const sourceStatusTitle = d.quoteError || `MCX quote source: ${activeDataSource.label || activeDataSource.id || d.dataSource || 'Unknown'}`;
    return `<div id="sec-topbar" class="top-bar commodity-topbar">
      <div class="topbar-primary">
        <div class="topbar-marketline">${modeSwitch}${renderIndexTicker(d)}
          <div class="expiry-strip commodity-expiry-strip topbar-feed-update">
            <div class="expiry-pill feed-health-pill">
              <span class="feed-row"><span class="expiry-pill-label">Feed</span><span id="commodity-price-status" class="feed-status-pill commodity-feed-status" data-status="${commodityFeedState.toLowerCase()}" role="status" title="MCX quote refresh status">${commodityFeedState}</span></span>
              <span class="feed-row data-source-selector-row"><select id="dataSourceSelect" class="price-source-select data-source-select" title="Market-data source — runtime switch, no server restart" onchange="onDataSourcePicked(this.value)">${this.renderDataSourceOptions(d.dataSources, d.dataSource, false)}</select><span class="feed-status-pill data-source-status-pill" data-status="${sourceStatus.toLowerCase().replaceAll('_','-')}" title="${escapeHtml(sourceStatusTitle)}">${escapeHtml(sourceStatus)}</span></span>
            </div>
            <div class="expiry-pill"><span class="expiry-pill-label">Updated</span><span class="expiry-pill-val time-val" id="commodity-updated-time">—</span></div>
          </div>
        </div>
        <div class="topbar-instrument-grid">
        <div class="instrument-picker-stack">
          <div class="active-symbol-pill"><select id="symbolSelect" class="symbol symbol-select" title="Select commodity" onchange="onSymbolPicked(this.value)">${this.renderSymbolOptions(activeSymbol, d.fnoSymbols, mode)}</select></div>
        </div>
        <div class="commodity-topbar-quote">
          <div class="commodity-topbar-price-row"><strong id="commodity-price-ltp" class="commodity-topbar-ltp">—</strong><span id="commodity-price-change" class="commodity-price-change commodity-topbar-change">—</span></div>
          <div class="commodity-topbar-contract-row"><span id="commodity-futures-expiry-slot" class="commodity-topbar-contract-slot"></span><span class="commodity-topbar-lot">Lot size <b id="commodity-price-lot-size">—</b></span></div>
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
          </span>
          <span class="spot-meta">Lot <b id="topbar-lot-size">${d.lotSize ? Number(d.lotSize).toLocaleString('en-IN') : '—'}</b></span>
          ${!isCurrency ? (() => {
            const vixDisplay = this._getIndiaVixDisplay(d);
            return `<span class="spot-meta spot-meta-vix" id="topbar-vix" title="${escapeHtml(vixDisplay.title)}">India VIX <b class="decision-vix-value">${vixDisplay.valueHtml}</b></span>`;
          })() : ''}
          ${casUnavailable ? `<span class="spot-meta cas-unavailable" role="status" title="${escapeHtml(spotDisplay.cas?.reason || 'CAS indicative unavailable')}">CAS unavailable · ${escapeHtml(casCoverageLabel)}</span>` : ''}
          ${isCurrency ? `<span class="spot-meta" id="currency-quote-status" role="status" title="${escapeHtml(d.quoteError || 'Currency futures quote status')}">${d.quoteError ? 'CDS · unavailable' : d.quoteAvailable ? 'CDS · live' : 'CDS · connecting'}</span>` : ''}
        </span>
      </span>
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
ChainView.prototype._buildMiniChartHtml = function(d) {
    const MINI_CHART_DRAW_POINTS = 150;
    const MINI_CHART_BUFFER_POINTS = 2500;
    const isCommodity = window.dashboardInstrumentMode === 'commodity';
    const isCurrency = window.dashboardInstrumentMode === 'currency';
    const historyInstrument = isCommodity ? 'MCX_FUT' : isCurrency ? 'CDS_FUT' : 'EQ';
    const historyExpiry = isCommodity
      ? String(d.futureExpiry || '').toUpperCase()
      : isCurrency
        ? String(d.futuresExpiry || 'NEAR').toUpperCase()
        : '';
    const miniChartContextKey = `${d.symbol || ''}|${historyInstrument}|${historyExpiry}`;
    let chartPrefs = { range: '1m', windowKey: '1D', type: 'candle' };
    try {
      chartPrefs = Object.assign(chartPrefs, JSON.parse(localStorage.getItem('priceChartSettings.v2') || '{}'));
    } catch (_) { /* retain the first-use chart defaults */ }
    const prefsSignature = `${chartPrefs.range}|${chartPrefs.windowKey || 'custom'}|${chartPrefs.type || 'candle'}`;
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
      const intervalMs = {
        '1m': 60 * 1000,
        '5m': 5 * 60 * 1000,
        '15m': 15 * 60 * 1000,
        '1h': 60 * 60 * 1000,
        '4h': 4 * 60 * 60 * 1000,
        '1d': 24 * 60 * 60 * 1000,
      }[chartPrefs.range] || 60 * 1000;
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
            const latestData = (typeof _data !== 'undefined' && _data) ? _data : d;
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
          const payload = (typeof _data !== 'undefined' && _data) ? _data : d;
          if (isCommodity && typeof this.patchCommodityMiniChart === 'function') {
            this.patchCommodityMiniChart(payload);
          } else if (typeof this.patchTopBarAndDecision === 'function') {
            this.patchTopBarAndDecision(payload);
          }
        });
    }

    let pts = this._miniChartHistory;
    // Day-session O/H/L overlay — derived from the same candle history
    // (last IST day's points) so both equity and commodity get it without
    // needing OHLC fields in the dashboard payload.
    const istDayKey = t => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(t));
    const histAll = Array.isArray(this._miniChartHistory) ? this._miniChartHistory : [];
    const lastDayKey = histAll.length ? istDayKey(histAll[histAll.length - 1].t) : null;
    // Drop bad prints (e.g. the ~146,000 NATURALGAS candle vs ~345) before
    // deriving day range — same 10x proximity rule the chart filter uses.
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
    // Prefer the exchange's own session OHLC when the payload carries it
    // (commodity futures quote) — exact values beat candle-derived ones.
    // Sanity-bound them against the trusted spot: a bad print can pollute
    // the broker's session High/Low fields too (146641 recorded as the
    // day's high), which would wreck both caption and chart scale.
    const payloadO = Number(d.dayOpen), payloadH = Number(d.dayHigh), payloadL = Number(d.dayLow);
    const payloadSane = v => !(spotNum > 0)
      || (Number.isFinite(v) && v >= spotNum / 10 && v <= spotNum * 10);
    if (Number.isFinite(payloadH) && Number.isFinite(payloadL) && payloadH > payloadL
        && payloadSane(payloadH) && payloadSane(payloadL)) {
      dayRange = {
        open: payloadSane(payloadO) && payloadO > 0 ? payloadO : null,
        high: payloadH,
        low: payloadL,
      };
    }
    const windowMs = {
      '5D': 5 * 86400000, '1M': 30 * 86400000, '3M': 90 * 86400000,
      '6M': 182 * 86400000, '1Y': 365 * 86400000, '5Y': 5 * 365 * 86400000
    }[chartPrefs.windowKey];
    if (pts.length && windowMs) {
      const end = pts[pts.length - 1].t;
      pts = pts.filter(p => p.t >= end - windowMs);
    } else if (pts.length && chartPrefs.windowKey === '1D') {
      const istDay = t => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(t));
      const lastDay = istDay(pts[pts.length - 1].t);
      pts = pts.filter(p => istDay(p.t) === lastDay);
    }
    // The dashboard preview is intentionally a close-up, not a miniature
    // copy of the whole session; the full modal shows the complete window.
    // Intraday candles show the latest `drawLimit` candles in fixed-width
    // slots (right-aligned), so the gap between candles is the same for
    // 1m, 5m and 15m. Intraday lines show the most recent 90 minutes.
    const isIntraday = ['1m', '5m', '15m'].includes(chartPrefs.range);
    const drawLimit = chartPrefs.type === 'candle' ? 55 : MINI_CHART_DRAW_POINTS;
    if (pts.length && isIntraday && chartPrefs.type === 'candle') {
      pts = pts.slice(-drawLimit);
    } else if (pts.length && isIntraday) {
      const previewEnd = pts[pts.length - 1].t;
      pts = pts.filter(p => p.t >= previewEnd - 90 * 60 * 1000);
    }
    // Preserve the complete selected span while keeping the tiny SVG light.
    // Candle mode aggregates each pixel group so its high/low is retained.
    if (pts.length > drawLimit && chartPrefs.type === 'candle') {
      const source = pts;
      pts = Array.from({length: drawLimit}, (_, i) => {
        const from = Math.floor(i * source.length / drawLimit);
        const to = Math.max(from + 1, Math.floor((i + 1) * source.length / drawLimit));
        const group = source.slice(from, to);
        const value = (p, key) => Number.isFinite(p[key]) ? p[key] : p.p;
        return {
          t: group[group.length - 1].t,
          o: value(group[0], 'o'), c: value(group[group.length - 1], 'c'),
          h: Math.max(...group.map(p => value(p, 'h'))),
          l: Math.min(...group.map(p => value(p, 'l')))
        };
      });
    } else if (pts.length > drawLimit) {
      const source = pts;
      pts = Array.from({length: drawLimit}, (_, i) => source[Math.round(i * (source.length - 1) / (drawLimit - 1))]);
    }
    const W = 280, H = 90, PAD = 6, AXIS_R = 36;
    const PW = W - AXIS_R;
    const safeColor = (v, fallback) => /^#[0-9a-f]{6}$/i.test(v || '') ? v : fallback;
    const upColor = safeColor(chartPrefs.upColor, '#26A69A');
    const downColor = safeColor(chartPrefs.downColor, '#EF5350');
    const axisFmt = v => Number.isFinite(v)
      ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: Math.abs(v) < 20 ? 3 : Math.abs(v) < 200 ? 2 : 0 })
      : '';
    const buildAxisChrome = (yMin, yMax, keyPrice, liveY, liveColor) => {
      const grid = [0.2, 0.5, 0.8].map((r) => {
        const gy = (PAD + (H - PAD * 2) * r).toFixed(1);
        return `<line x1="${PAD}" y1="${gy}" x2="${PW}" y2="${gy}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`;
      }).join('');
      const axisLine = `<line x1="${PW}" y1="${PAD}" x2="${PW}" y2="${H-PAD}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>`;
      const axisCx = PW + AXIS_R / 2;
      const liveLabel = axisFmt(keyPrice);
      const liveFontSize = liveLabel.length >= 7 ? 6.5 : 7.5;
      const liveGuide = `<line x1="${PAD}" y1="${liveY.toFixed(1)}" x2="${PW}" y2="${liveY.toFixed(1)}" stroke="${liveColor}" stroke-width="0.9" stroke-dasharray="2,2"/><rect x="${PW+2}" y="${(liveY-6.5).toFixed(1)}" width="${AXIS_R-4}" height="13" rx="2" fill="${liveColor}"/><text x="${axisCx}" y="${(liveY+2.5).toFixed(1)}" fill="#fff" font-size="${liveFontSize}" font-weight="700" font-family="ui-monospace,monospace" text-anchor="middle">${liveLabel}</text>`;
      const yMaxLabel = axisFmt(yMax);
      const yMinLabel = axisFmt(yMin);
      const edgeFontSize = (yMaxLabel.length >= 7 || yMinLabel.length >= 7) ? 6.2 : 7;
      const edgeLabels = `<text x="${axisCx}" y="${PAD+7}" fill="#787B86" font-size="${edgeFontSize}" font-family="ui-monospace,monospace" text-anchor="middle">${yMaxLabel}</text><text x="${axisCx}" y="${H-PAD-2}" fill="#787B86" font-size="${edgeFontSize}" font-family="ui-monospace,monospace" text-anchor="middle">${yMinLabel}</text>`;
      return { grid, axisLine, liveGuide, edgeLabels };
    };
    let svgInner;
    if (pts.length < 2) {
      // Not enough ticks yet for a meaningful trace — flat placeholder
      // line rather than an empty box, so the widget's footprint/click
      // target is identical from the very first render.
      svgInner = `<line x1="${PAD}" y1="${H/2}" x2="${W-PAD}" y2="${H/2}" stroke="var(--text-tertiary)" stroke-width="2.5" stroke-dasharray="4,4"/>`;
    } else if (chartPrefs.type === 'candle') {
      const value = (p, key) => Number.isFinite(p[key]) ? p[key] : p.p;
      const lows = pts.map(p => value(p, 'l'));
      const highs = pts.map(p => value(p, 'h'));
      const extent = robustPriceExtent([...lows, ...highs]);
      let min = extent.min, max = extent.max;
      // Keep the session key levels (the O/H/L caption) inside the visible
      // span when they sit near the displayed window — the percentile
      // trim or a wider day range can otherwise push them off-chart. A
      // level farther than ~2x the window's own span is left out so it
      // can't flatten the trace.
      if (dayRange) {
        const winSpan = Math.max(max - min, 1e-9);
        if (dayRange.low >= min - winSpan * 2) min = Math.min(min, dayRange.low);
        if (dayRange.high <= max + winSpan * 2) max = Math.max(max, dayRange.high);
      }
      // Symmetric range around the live/key price (not the data midpoint),
      // widened ~10% so the trace doesn't hug the edges.
      const keyC = value(pts[pts.length - 1], 'c');
      const keyO = value(pts[pts.length - 1], 'o');
      const keyPrice = Number.isFinite(keyC) && keyC > 0 ? keyC : min;
      const half = (Math.max(
        (max - min) / 2,
        Math.abs(keyPrice - min),
        Math.abs(max - keyPrice),
        Math.abs(keyPrice) * 0.0015
      ) * 1.1) || 1;
      const span = half * 2;
      const yMin = keyPrice - half;
      const yMax = yMin + span;
      const y = v => PAD + (H - PAD * 2) * (1 - (v - yMin) / span);
      const stepX = (PW - PAD) / drawLimit;
      const firstSlot = drawLimit - pts.length;
      const bodyW = Math.max(1.5, Math.min(4, stepX * 0.65));
      const barsSvg = pts.map((p, i) => {
        const o = value(p, 'o'), h = value(p, 'h'), l = value(p, 'l'), c = value(p, 'c');
        const x = PAD + (firstSlot + i + 0.5) * stepX;
        const color = c >= o ? upColor : downColor;
        const bodyTop = Math.min(y(o), y(c));
        const bodyH = Math.max(1, Math.abs(y(c) - y(o)));
        return `<line x1="${x.toFixed(1)}" y1="${y(h).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y(l).toFixed(1)}" stroke="${color}" stroke-width="1"/><rect x="${(x-bodyW/2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${color}"/>`;
      }).join('');
      const liveColor = keyC >= keyO ? upColor : downColor;
      const liveY = Math.max(PAD + 6, Math.min(H - PAD - 6, y(keyPrice)));
      const { grid, axisLine, liveGuide, edgeLabels } = buildAxisChrome(yMin, yMax, keyPrice, liveY, liveColor);
      svgInner = `<rect x="0" y="0" width="${W}" height="${H}" fill="#131722" rx="4"/>${grid}${axisLine}${barsSvg}${edgeLabels}${liveGuide}`;
    } else {
      const vals = pts.map(p => p.p);
      const extent = robustPriceExtent(vals);
      let min = extent.min, max = extent.max;
      // Same key-level inclusion as candle mode — see comment above.
      if (dayRange) {
        const winSpan = Math.max(max - min, 1e-9);
        if (dayRange.low >= min - winSpan * 2) min = Math.min(min, dayRange.low);
        if (dayRange.high <= max + winSpan * 2) max = Math.max(max, dayRange.high);
      }
      // Symmetric range around the latest price (the key level), widened
      // ~10% so the trace doesn't hug the edges. The half-range always
      // covers the full data extent, so nothing clips.
      const MIN_SPAN_PCT = 0.0015;
      const keyPrice = vals[vals.length - 1];
      const half = (Math.max(
        (max - min) / 2,
        Math.abs(keyPrice - min),
        Math.abs(max - keyPrice),
        Math.abs(keyPrice) * MIN_SPAN_PCT
      ) * 1.1) || 1;
      const span = half * 2;
      const yMin = keyPrice - half;
      const yMax = yMin + span;
      const stepX = (PW - PAD) / (pts.length - 1);
      const up = vals[vals.length - 1] >= vals[0];
      const color = up ? upColor : downColor;
      const ptsXY = vals.map((v, i) => {
        const x = PAD + i * stepX;
        const y = PAD + (H - PAD * 2) * (1 - (v - yMin) / span);
        return [x, y];
      });
      const coords = ptsXY.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const areaCoords = `${ptsXY[0][0].toFixed(1)},${H-PAD} ${coords} ${ptsXY[ptsXY.length-1][0].toFixed(1)},${H-PAD}`;
      const liveY = Math.max(PAD + 6, Math.min(H - PAD - 6, ptsXY[ptsXY.length - 1][1]));
      const { grid, axisLine, liveGuide, edgeLabels } = buildAxisChrome(yMin, yMax, keyPrice, liveY, color);
      svgInner = `<defs><linearGradient id="mc-area-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.28"/><stop offset="100%" stop-color="${color}" stop-opacity="0.0"/></linearGradient></defs><rect x="0" y="0" width="${W}" height="${H}" fill="#131722" rx="4"/>${grid}${axisLine}<polygon points="${areaCoords}" fill="url(#mc-area-grad)"/><polyline points="${coords}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${edgeLabels}${liveGuide}`;
    }

    const chartTrigger = isCommodity
      ? 'role="button" tabindex="0" aria-label="Open Commodity Price Chart" title="Open Commodity Price Chart" onclick="openPriceChartModal()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"'
      : 'role="button" tabindex="0" aria-label="Open Price Chart" title="Open Price Chart" onclick="openPriceChartModal()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openPriceChartModal();}"';
    const rangeFmt = v => Number.isFinite(v)
      ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
    // Vol/OI totals across the visible chain — same aggregation the OI
    // Flow card uses, surfaced as a compact legend at the chart's
    // upper-right like a trading-terminal overlay.
    const mcChain = Array.isArray(d.chain) ? d.chain : [];
    const chainVol = mcChain.reduce((s, r) => s + (Number(r.ceVol) || 0) + (Number(r.peVol) || 0), 0);
    const chainOi = mcChain.reduce((s, r) => s + (Number(r.ceOI) || 0) + (Number(r.peOI) || 0), 0);
    // Commodity carries the futures contract's own Volume/OI — use it so
    // the legend matches the stats card below the top bar exactly. Equity
    // has no futures quote, so it falls back to the option-chain totals.
    const quoteVolNum = Number(d.quoteVolume), quoteOiNum = Number(d.quoteOI);
    const mcTotalVol = d.quoteVolume != null && Number.isFinite(quoteVolNum) ? quoteVolNum : chainVol;
    const mcTotalOi = d.quoteOI != null && Number.isFinite(quoteOiNum) ? quoteOiNum : chainOi;
    const mcVolOiText = (mcTotalVol > 0 || mcTotalOi > 0)
      ? `Vol <span class="voi-vol">${fmtK(mcTotalVol)}</span> · OI <span class="voi-oi">${fmtK(mcTotalOi)}</span>` : '';
    const chartMeta = (mcVolOiText || dayRange)
      ? `<div class="verdict-mini-chart-meta">${mcVolOiText ? `<div class="verdict-mini-chart-voi">${mcVolOiText}</div>` : ''}${dayRange ? `<div class="verdict-mini-chart-range">O <span class="ohlc-o">${rangeFmt(dayRange.open)}</span> · H <span class="ohlc-h">${rangeFmt(dayRange.high)}</span> · L <span class="ohlc-l">${rangeFmt(dayRange.low)}</span></div>` : ''}</div>`
      : '';
    return `
      <div id="verdict-mini-chart" class="verdict-mini-chart" ${chartTrigger}>
        <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${svgInner}</svg>
        ${chartMeta}
      </div>`;
};

ChainView.prototype.patchCommodityMiniChart = function(d) {
    if (window.dashboardInstrumentMode !== 'commodity') return;
    const current = document.getElementById('verdict-mini-chart');
    if (!current) return;
    const template = document.createElement('template');
    template.innerHTML = this._buildMiniChartHtml(d).trim();
    const chart = template.content.firstElementChild;
    if (chart) current.replaceWith(chart);
};

// ── EQUITY 5-MINUTE MOMENTUM STRIP ──
ChainView.prototype.renderDecisionBoxHtml = function(d, opts) {
    const dec  = d.decision || {};
    const vrd  = dec.verdicts || {};
    const sigs = dec.activeSignals || [];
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
      ['oi_velocity', 'OI velocity', 22],
      ['futures', 'Futures positioning', 22],
      ['pcr', 'PCR positioning', 20],
      ['capital_flow', 'Capital flow', 16],
      ['engine_bias', 'Combined market bias', 15],
      ['max_pain', 'Max-pain gravity', 5],
      ...(!isCommodity ? [['oversold_oi_support', 'Oversold + OI Support', 0]] : []),
    ];
    const visibleContributors = contributors.slice();
    const contributorKeys = new Set(visibleContributors.map(c => c && c.key));
    requiredEvidence.forEach(([key, label, weight]) => {
      if (!contributorKeys.has(key)) {
        visibleContributors.push({ key, label, weight, available: false });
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
            : dec.actionType === 'WAIT' ? 'The decision engine is still at WAIT.' : '');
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
    const signalFamilies = new Map();
    sigs.forEach(signal => {
      const family = classifyActiveSignal(signal);
      const current = signalFamilies.get(family.key) || {...family, count:0};
      current.count += 1;
      signalFamilies.set(family.key, current);
    });
    const signalFamilySummaryHtml = [...signalFamilies.values()]
      .sort((a,b)=>b.count-a.count)
      .map(f => `<span class="signal-family-chip ${f.direction}" title="${escapeHtml(`${f.label}: ${f.count} active observation${f.count === 1 ? '' : 's'}`)}">${escapeHtml(f.label)} <strong>${f.count}</strong></span>`)
      .join('');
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
    const ivRgColor = risk.ivRegime === 'Rich' ? 'var(--neg)' : risk.ivRegime === 'Cheap' ? 'var(--pos)' : 'var(--warn)';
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

    // "Why" explains the weighted decision calculation; Active Signals
    // below remains the single owner of live alerts and confirmations.
    // Ranking by absolute weighted contribution surfaces the evidence that
    // moved the composite score most, irrespective of bullish/bearish sign.
    const heroContributors = visibleContributors
      .filter(c => c.role !== 'confirmation' && c.available !== false && c.weightedContribution != null && Number.isFinite(Number(c.weightedContribution)))
      .sort((a,b) => Math.abs(Number(b.weightedContribution)) - Math.abs(Number(a.weightedContribution)))
      .slice(0,3);
    const heroWhyHtml = heroContributors.length
      ? heroContributors.map(c => {
          const contribution = Number(c.weightedContribution);
          const direction = contribution > 0 ? 'Bullish' : contribution < 0 ? 'Bearish' : 'Neutral';
          const color = contribution > 0 ? 'var(--pos)' : contribution < 0 ? 'var(--neg)' : 'var(--text-tertiary)';
          const marker = contribution > 0 ? '\u2191' : contribution < 0 ? '\u2193' : '\u00b7';
          const label = escapeHtml(c.label || c.key || 'Evidence');
          const title = escapeHtml(`${c.weight || 0}% weight · ${contribution >= 0 ? '+' : ''}${contribution.toFixed(5)} contribution`);
          return `<div class="decision-flow-line decision-flow-evidence-row">
            <span class="decision-flow-dot" style="color:${color};">${marker}</span>
            <span title="${title}">${label} · ${direction} · ${Number(c.weight)||0}%</span>
            <strong style="color:${color};">${contribution > 0 ? '+' : ''}${contribution.toFixed(5)}</strong>
          </div>`;
        }).join('')
      : `<div class="decision-flow-line"><span class="decision-flow-dot">·</span><span>${explainVal(vrd.pcr) || explainVal(vrd.vix) || 'No strong confirming signal yet.'}</span></div>`;
    const showRiskPlan = !d._currencyPayload && window.dashboardInstrumentMode !== 'currency' && !d.optionsUnavailable;
    const decisionEvidenceHtml = `<div class="decision-evidence-top"><div class="decision-flow-content">${heroWhyHtml}</div></div>`;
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
            const weightTitle = Number.isFinite(baseWeightPct) && baseWeightPct > 0 && baseWeightPct !== weightPct
              ? ` title="${escapeHtml(`Effective ${weightPct}% (baseline ${baseWeightPct}%)`)}"`
              : '';
            return `<div class="decision-engine-evidence-factor-row"${weightTitle}><span class="decision-engine-evidence-factor-name">${escapeHtml(c.label || c.key || 'Evidence')}</span><span class="decision-engine-evidence-factor-value" style="color:${color};">${value}</span><strong class="decision-engine-evidence-factor-weight">${weightPct}%</strong></div>`;
          }).join('')}
            </div>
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

    const shConfirmed = value =>
      value === true ? '✓ Confirmed' : '· Neutral';

    const shConfirmedColor = value =>
      value === true ? 'var(--pos)' : 'var(--text-tertiary)';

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

    const shPct = v => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(3)}%`;
    const shVelocityTitle = [shPrice.move1mPct, shPrice.move2mPct, shPrice.move3mPct]
      .every(Number.isFinite)
      ? `Spot change — 1m ${shPct(shPrice.move1mPct)} · 2m ${shPct(shPrice.move2mPct)} · 3m ${shPct(shPrice.move3mPct)}`
      : 'Spot change per minute';
    const shFuturesTitle = Number.isFinite(Number(shFutures.priceVsVwapPct))
      ? `Futures vs VWAP: ${shPct(shFutures.priceVsVwapPct)}`
      : 'Futures directional confirmation';
    const shCompressionTitle = Number.isFinite(Number(shCompression.range3mPct))
      ? `3m range ${shCompression.range3mPct}% · expanding past prior range`
      : 'Recent range compression / expansion';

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
    const shCal3m = shCal && shCal.horizons ? shCal.horizons['3m'] : null;
    const shCalBuckets = shCal3m && Array.isArray(shCal3m.buckets) ? shCal3m.buckets : [];
    const shCalLine = shCal3m && shCal3m.calls >= 10 && shCal3m.accuracy != null
      ? `Track record · ${shCal3m.calls} resolved · ${Math.round(shCal3m.accuracy * 100)}% hit @ +3m`
      : '';
    const shCalTitle = shCalBuckets
      .filter(b => b && b.calls > 0)
      .map(b => `|score| ${Number(b.minScore).toFixed(2)}–${Number(b.maxScore) > 1 ? '1.0' : Number(b.maxScore).toFixed(2)}: ${Math.round((b.accuracy || 0) * 100)}% (n=${b.calls})`)
      .join(' · ');
    const shHasOsc = shAvailable && Object.prototype.hasOwnProperty.call(sh, 'oscillatingRange');
    const shOsc = (shHasOsc && sh.oscillatingRange && typeof sh.oscillatingRange === 'object') ? sh.oscillatingRange : {};
    const shOscStatus = String(shOsc.status || 'Insufficient history');
    const shOscColor = shOscStatus === 'Oscillating range' ? 'var(--warn)' : 'var(--text-tertiary)';
    const shOscHasRange = shOsc.rangePoints != null && Number.isFinite(Number(shOsc.rangePoints));
    const shOscDuration = Number(shOsc.durationMinutes) || 0;
    const shOscDurationLabel = shOscDuration >= 60
      ? `${Math.floor(shOscDuration / 60)}h ${shOscDuration % 60}m`
      : `${shOscDuration}m`;
    const shOscDetailNote = shOscHasRange
      ? `${shOsc.description || 'Multi-hour intraday price range.'} ${shOsc.reversalCount || 0} confirmed reversals over ${shOscDurationLabel}; observational context, not a breakout prediction.`
      : `${shOsc.description || 'Collecting intraday price history.'} Collected ${shOscDurationLabel} of minute history (${shOsc.sampleCount || 0} samples); at least one hour is required.`;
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
    const exampleExitPlan = riskExample?.exitPlan || `Stop at invalidation or ₹${fmtExampleLevel(exampleMaxLossNum)}; ${exampleTarget}; exit by ${isCommodity ? '23:15' : '15:15'}`;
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
        ${decisionEvidenceHtml}
      </div>
      ${this._buildMiniChartHtml(d)}
      <section class="decision-flow-block decision-flow-levels verdict-key-levels">
        <div class="decision-flow-levels-head">
          <div class="decision-flow-label">Key Levels</div>
          <button type="button" class="decision-confirmation-chip decision-confirmation-chip--${confirmationTone}" onclick="secJump('zone-advanced-analytics')" title="${escapeHtml(confirmationTitle)}" aria-label="Confirmation: ${escapeHtml(confirmationStatus)}. Open Advanced Analytics"><span>Confirmation</span><strong>${escapeHtml(confirmationStatus)}</strong></button>
        </div>
        <div class="decision-flow-level-grid">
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
                  <span class="max-pain-popover-title">Max Pain · ${mpStrikeLabel}</span>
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
            const mpValueHtml = mpVal != null
              ? `<button type="button" class="strike-link max-pain-strike-link" onclick="event.stopPropagation();openOptionChainAtStrike(${mpVal})" title="Investigate ${mpStrikeLabel} strike" aria-label="Investigate Max Pain strike ${mpStrikeLabel}">${mpStrikeLabel}</button>${mpDirHtml}`
              : mpStrikeLabel;
            return `<div class="decision-flow-level-max-pain${mpVal != null ? ' max-pain-hover' : ''}"${mpVal != null ? ' tabindex="0" aria-expanded="false" aria-describedby="max-pain-breakdown"' : ''}><span class="${mpVal != null ? 'info-tip-label' : ''}">Max Pain</span><strong>${mpValueHtml}</strong>${popoverHtml}</div>`;
          })()}
          <div class="decision-flow-level-atm"><span>ATM</span><strong>${atm?fmtI(atm):'—'}</strong></div>
        </div>
        <div class="oic-tile decision-flow-walls">
          ${(() => {
            const spotRef = Number(d.spot);
            const renderWallTile = (side, label, wall) => {
              const primaryStrike = wall.oiStrike ?? wall.capStrike;
              if (primaryStrike == null) return '';
              const sideUpper = side.toUpperCase();
              const isSplit = wall.capStrike != null && wall.oiStrike != null && wall.capStrike !== wall.oiStrike;
              const aligned = wall.capStrike != null && wall.oiStrike != null && wall.capStrike === wall.oiStrike;
              const capStrike = wall.capStrike ?? wall.oiStrike;
              const capPremVal = wall.capPrem ?? wall.oiPrem;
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
          <div class="oic-build-row oic-build-row--${side} max-pain-hover" tabindex="0" aria-expanded="false" aria-describedby="${popoverId}">
            <span class="wall-side-label info-tip-label">${label}</span>
            <span class="wall-stack wall-stack--oi">
              <button class="strike-link ${side}" onclick="event.stopPropagation();openOptionChainAtStrike(${primaryStrike})">${fmtI(primaryStrike)}</button>
              <span class="delta up">${wall.oiVal == null ? '—' : `▲${fmtK(wall.oiVal)}`}</span>
            </span>
            <span class="wall-stack wall-stack--cap">
              <span class="wall-cap-line"><span class="wall-cap-tag">Cap</span>${capStrike != null ? `<button class="strike-link ${side}" onclick="event.stopPropagation();openOptionChainAtStrike(${capStrike})">${fmtI(capStrike)}</button>` : '<span>—</span>'}</span>
              <span class="wall-cap-val">${capPremVal != null ? `₹${fmtCrLK(capPremVal)}` : '—'}</span>
            </span>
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
            return (ceHtml || peHtml) ? `${ceHtml}${peHtml}` : '<div class="oic-empty">—</div>';
          })()}
        </div>
      </section>
    </div>
    ${shHasData ? `
    <section class="short-horizon" aria-label="Short horizon move observation">
      <div class="short-horizon-three-grid">
      <div class="short-horizon-column short-horizon-primary-column">
      <div class="short-horizon-head">
        <div>
          <div class="short-horizon-label">Short Horizon · ${escapeHtml(String(sh.horizon || '2–3m'))}</div>
          ${shAvailable ? `
          <div class="short-horizon-decision-badge" style="--short-horizon-accent:${shDirectionColor};">
            <span class="short-horizon-direction">${escapeHtml(shDirection)}</span>
            <span class="short-horizon-state">${escapeHtml(shStateLabel)}</span>
          </div>
          ` : '<div class="short-horizon-pending">Collecting live inputs for the 2–3 minute read</div>'}
        </div>

        ${shAvailable ? `
        <div class="short-horizon-probability short-horizon-probability-badge info-tip" data-tip="${sh.probabilityCalibrated === true
          ? 'Calibrated'
          : 'Experimental · uncalibrated'}">
          <span class="short-horizon-prob-label info-tip-label">Likelihood</span>
          <strong class="short-horizon-prob-value" style="color:${shDirectionColor};">
            ${shDirection === 'NEUTRAL' ? '—' : shProbability + '%'}
          </strong>
        </div>
        ` : ''}
      </div>

      ${shAvailable ? `
      <div class="short-horizon-grid short-horizon-grid--row-one">
        <div class="short-horizon-metric">
          <span>Score</span>
          <strong>${shScore >= 0 ? '+' : ''}${shScore.toFixed(2)}</strong>
        </div>

        <div class="short-horizon-metric" title="${escapeHtml(shVelocityTitle)}">
          <span>Velocity</span>
          <strong>${shVelocity >= 0 ? '+' : ''}${shVelocity.toFixed(3)}%/min</strong>
        </div>

        <div class="short-horizon-metric" title="Change in 1-minute velocity">
          <span>Acceleration</span>
          <strong>${shAcceleration >= 0 ? '+' : ''}${shAcceleration.toFixed(3)}%/min²</strong>
        </div>

        <div class="short-horizon-metric">
          <span>OI</span>
          <strong style="color:${shConfirmedColor(shOi.confirmed)};">
            ${shConfirmed(shOi.confirmed)}
          </strong>
        </div>
      </div>
      <div class="short-horizon-bottom-row">
      <div class="short-horizon-grid short-horizon-grid--row-two">
        <div class="short-horizon-metric" title="${escapeHtml(shFuturesTitle)}">
          <span>Futures</span>
          <strong style="color:${shConfirmedColor(shFutures.confirmed)};">
            ${shConfirmed(shFutures.confirmed)}
          </strong>
        </div>

        <div class="short-horizon-metric" title="${escapeHtml(shCompressionTitle)}">
          <span>Compression</span>
          <strong>${escapeHtml(shCompressionText)}</strong>
        </div>
      </div>
      ${(shEvidence.length || shCalLine) ? `<div class="short-horizon-summary">
        ${shEvidence.length ? `<div class="short-horizon-evidence">${shEvidence.map(e => `<span class="short-horizon-evidence-chip">${escapeHtml(e)}</span>`).join('')}</div>` : ''}
        ${shCalLine ? `<div class="short-horizon-cal" title="${escapeHtml(shCalTitle)}">${escapeHtml(shCalLine)}</div>` : ''}
      </div>` : ''}
      </div>
      ` : (window.dashboardInstrumentMode === 'commodity' ? `
      <div class="short-horizon-grid short-horizon-grid--unavailable" aria-label="Short horizon data availability">
        <div class="short-horizon-metric"><span>Score</span><strong>—</strong></div>
        <div class="short-horizon-metric"><span>Velocity</span><strong>—</strong></div>
        <div class="short-horizon-metric"><span>Acceleration</span><strong>—</strong></div>
        <div class="short-horizon-metric"><span>OI</span><strong>Unavailable</strong></div>
        <div class="short-horizon-metric"><span>Futures</span><strong>Unavailable</strong></div>
        <div class="short-horizon-metric"><span>Compression</span><strong>Unavailable</strong></div>
      </div>` : '')}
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
        <div class="short-horizon-osc-stats">
          <div class="short-horizon-metric"><span>Observed band</span><strong>${fmtN(shOsc.lower, 2)} – ${fmtN(shOsc.upper, 2)}</strong></div>
          <div class="short-horizon-metric"><span>Width / midpoint</span><strong>${fmtN(shOsc.rangePoints, 1)} pts / ${fmtN(shOsc.center, 2)}</strong></div>
          <div class="short-horizon-metric"><span>Reversals</span><strong>${Number(shOsc.reversalCount) || 0} over ${escapeHtml(shOscDurationLabel)}</strong></div>
        </div>` : `
        <div class="short-horizon-osc-note">${escapeHtml(shOsc.description || `Collected ${shOscDurationLabel} of minute history (${shOsc.sampleCount || 0} samples); at least one hour is required.`)}</div>`}
      </div>` : ''}
      ${!shHasOsc && window.dashboardInstrumentMode === 'commodity' ? `<div class="short-horizon-osc" aria-label="Intraday oscillation context"><div class="short-horizon-osc-head"><span class="short-horizon-osc-kicker">Intraday Oscillation</span><strong class="short-horizon-osc-status" style="color:var(--text-tertiary);">Unavailable</strong></div><div class="short-horizon-osc-note">Collecting commodity futures history for the short-horizon view.</div></div>` : ''}
      ${!shHasOsc && window.dashboardInstrumentMode !== 'commodity' ? `<div class="short-horizon-osc" aria-label="Intraday oscillation context"><div class="short-horizon-osc-head"><span class="short-horizon-osc-kicker">Intraday Oscillation</span><strong class="short-horizon-osc-status" style="color:var(--text-tertiary);">Unavailable</strong></div><div class="short-horizon-osc-note">Collecting minute history for the oscillation view.</div></div>` : ''}
      </div>
      <div class="short-horizon-column short-horizon-context-column">
      ${shGlanceChips ? `<div class="short-horizon-glance">${shGlanceChips}</div>` : ''}
      </div>
      </div>
    </section>
    ` : ''}

  </div>

  <!-- ── Supporting signals; mounted always-expanded at the dashboard end ── -->
  <section class="card decision-detail-card" id="decision-detail-card" style="margin-bottom:10px;" aria-label="Active Signals">
    <div class="detail-body">
      <!-- Key levels are shown in the top decision grid. -->
      <div class="dd-grid dd-grid-signals">
        <div class="dd-col">
          <div class="dd-col-title active-signals-header">
            <span class="active-signals-title"><span class="ic">🧭</span> Active Signals · ${sigs.length} observations · ${escapeHtml(signalFreshness)}</span>
            ${sigs.length ? `<div class="signal-family-summary" aria-label="Active signal families">${signalFamilySummaryHtml}</div>` : ''}
            <span class="active-signals-observed">Observed ${escapeHtml(signalObservedLabel)}</span>
          </div>
          ${hasTrapWarn ? `
          <div class="dd-trap">
            <span class="ic">\u26A0</span>
            <span class="lbl">Trap Warning</span>
            <span class="txt" title="${escapeHtml(risk.trapWarn)}">${escapeHtml(risk.trapWarn)}</span>
          </div>` : ''}
          ${sigs.length ? `
          <div class="dd-sig-list">
          ${sigs.map(s=>`
            <div class="dd-sig" data-signal-id="${escapeHtml(s.id || s.text)}">
              <span style="color:${sevClr(s.severity)};font-weight:700;flex-shrink:0;">${sevDot(s.severity)}</span>
              <span style="color:${s.severity==='warn'||s.severity==='ok'?'var(--text-primary)':'var(--text-tertiary)'};">${escapeHtml(s.text)}</span>
              <span style="margin-left:auto;font-size:8px;font-weight:800;color:${sevClr(s.severity)};">${s.severity==='warn'?'WARNING':s.severity==='ok'?'CONFIRM':'INFO'}</span>
            </div>`).join('')}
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
  const overviewHtml = miniChart || keyLevels
    ? `<div class="decision-overview-pair">${miniChart?.outerHTML || ''}${keyLevels?.outerHTML || ''}</div>`
    : '';
  miniChart?.remove();
  keyLevels?.remove();
  let strategyHtml = '';
  if (glanceChips.length) {
    const gexSupportGroup = document.createElement('div');
    gexSupportGroup.className = 'gex-support-group';
    glanceChips.forEach(chip => gexSupportGroup.append(chip));
    strategyHtml = gexSupportGroup.outerHTML;
  }
  glance?.remove();
  return { decisionEngineHtml, overviewHtml, strategyHtml, supportingHtml: root ? root.outerHTML : html };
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
          <div class="oi-snap-icon pos">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--pos)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>
          </div>
          <div class="oi-snap-title">OI Summary</div>
          <span class="oi-snap-head-range-pcr" aria-label="Range PCR ${fmtN(pcr,2)}, ${positioningLabel}"><small>Range PCR</small><strong data-live-chain-pcr>${fmtN(pcr,2)}</strong><em class="oi-snap-positioning ${positioningClass}" data-live-chain-position>${positioningLabel}</em></span>
          <span class="oi-snap-head-net"><small>Net OI · PE−CE</small><strong data-live-chain-net-oi style="color:${hasOiSummaryData?signColor(netOi):'var(--text-tertiary)'}">${hasOiSummaryData?signedFmt(netOi):'—'}</strong></span>
          ${hasOiSummaryData?'<span class="oi-snap-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>':''}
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
          <div class="oi-snap-inline-metrics" aria-label="Volume to open interest ratios">
            <div class="oi-snap-inline-heading"><strong>Vol/OI</strong></div>
            <div class="oi-snap-inline-grid two">
              <span><small>CE Vol/OI</small><strong class="ce">${fmtN(ceVolOi,2)}x</strong></span>
              <span><small>PE Vol/OI</small><strong class="pe">${fmtN(peVolOi,2)}x</strong></span>
            </div>
          </div>
        </div>`:'<div class="oi-snap-empty-note">Waiting for open interest data</div>'}
      </${hasOiSummaryData?'details':'div'}>

      <${hasOiChangeDetails?'details':'div'} class="oi-snap-card info oi-snap-card--change${hasOiChangeDetails?'':' oi-snap-card--empty'}" ${hasOiChangeDetails?`${disclosureState.oiSummary?'open':''} ontoggle="window._marketDisclosureState.oiSummary=this.open;document.querySelectorAll('#chain-summary-card details.oi-snap-card:not(.oi-snap-card--empty)').forEach(card=>{if(card!==this&&card.open!==this.open)card.open=this.open})"`:''}>
        <${hasOiChangeDetails?'summary':'div'} class="oi-snap-card-top" ${hasOiChangeDetails?'aria-label="Toggle Chg OI Summary details"':''}>
          <div class="oi-snap-icon info">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--info)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 17 9 11 13 15 21 5"/><polyline points="15 5 21 5 21 11"/></svg>
          </div>
          <div class="oi-snap-title">Chg OI Summary</div>
          <span class="oi-snap-head-pcr-change" aria-label="PCR change ${signedPcrDelta(pcrShift)}"><small>PCR change</small><strong data-live-chain-pcr-change>${signedPcrDelta(pcrShift)}</strong></span>
          <span class="oi-snap-head-net"><small>Net ΔOI · PE−CE</small><strong data-live-chain-net-chg-oi style="color:${hasOiChangeData?signColor(netChgOi):'var(--text-tertiary)'}">${hasOiChangeData?signedFmt(netChgOi):'Unavailable'}</strong></span>
          ${hasOiChangeDetails?'<span class="oi-snap-expand-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></span>':''}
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
          <div class="oi-snap-inline-metrics" aria-label="Net OI flow and velocity">
            <div class="oi-snap-inline-heading"><strong>Net OI change</strong></div>
            <div class="oi-snap-inline-grid three">
              ${oiChangePeriods.map(({label,value}) => `<span><small>${label}</small><strong style="color:${value==null?'var(--text-tertiary)':signColor(value)}">${fmtNetOiVelocity(value)}</strong></span>`).join('')}
            </div>
          </div>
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
  chain.forEach(r => {
    structureOi[Number(r.strike)] = {
      ce: Number(r.ceOI) || 0,
      pe: Number(r.peOI) || 0,
      ceChg: Number(r.ceChgOI) || 0,
      peChg: Number(r.peChgOI) || 0,
    };
  });
  const structureByStrike = typeof marketStructureLabels === 'function'
    ? marketStructureLabels(chain, activeAtm(d), structureOi, Number(d.maxPain))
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
  const hasOiChangeData = chain.some(r=>r.ceChgOI!=null||r.peChgOI!=null);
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
  // BUGFIX: this used to ignore the `chain` array it was given (which
  // getFilteredChain() already filtered to the globally-selected range)
  // and re-sliced its own fixed ATM±3 window every time — so the ±3/±5/
  // ±10/±15/All buttons in the modal's header visibly highlighted but the
  // row count never changed. `chain` is already the right window; just
  // use it directly.
  const ivRows = chain;
  const maxIV = Math.max(...ivRows.map(r => Math.max(r.ceIV||0, r.peIV||0)), 1);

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
  const minIV = Math.min(...ivRows.map(r => Math.min(r.ceIV||0, r.peIV||0)));

  return `<div class="iv-surface-plot">${headerHtml}<div class="iv-surface-rows">${rowsHtml}</div></div>
    <div class="iv-surface-footer">
      <span>Skew <strong style="color:var(--warn);">${fmtN(d.atmSkew,2)}%</strong> at ATM</span>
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

// Compact market-context chips rendered inside the Short Horizon card
// (below its content, right-aligned): PCR, GEX regime, theta decay — all
// figures already computed for Market Pulse. The 2–3m read itself is not
// repeated here because the card already shows it. Rendered inside
// #sec-decision so the per-tick outerHTML swap keeps the chips live.
ChainView.prototype._buildGlanceChipsHtml = function(d) {
  const glanceMode = window.dashboardInstrumentMode || 'equity';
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

  const theta = typeof getThetaDecayMetric === 'function' ? getThetaDecayMetric(greeks, atm, d) : null;
  if (theta && theta.available) {
    const fast = theta.thetaPct > (typeof THETA_DECAY_ALERT_THRESHOLD_PCT === 'number' ? THETA_DECAY_ALERT_THRESHOLD_PCT : Infinity);
    chip('Theta', `${fmtN(theta.thetaPct, 1)}%/day${fast ? ' · fast decay' : ''}`,
      fast ? 'caution' : '', 'Estimated daily theta decay at the ATM strike');
  }

  const netGex = greeks.length && !d.optionsUnavailable && typeof computeNetGEX === 'function'
    ? computeNetGEX(greeks)
    : NaN;
  if (Number.isFinite(netGex)) {
    const flip = typeof computeGammaFlip === 'function' ? computeGammaFlip(greeks, atm) : null;
    const flipHtml = flip ? `<small class="glance-chip-sub">Flip ${fmtI(flip.strike)}</small>` : '';
    chip('GEX', `${netGex < 0 ? 'Short gamma' : 'Long gamma'} · ${fmtN(netGex, 2)}B${flipHtml}`,
      netGex < 0 ? 'caution' : 'positive', 'Net gamma exposure across visible strikes');
  }

  const pcrChain = typeof getFilteredChain === 'function' ? getFilteredChain(d) : (Array.isArray(d.chain) ? d.chain : []);
  const fallbackChain = !finite(d.totalPCR) && Array.isArray(pcrChain) && pcrChain.length
    && typeof computeRangeChainTotals === 'function'
    ? computeRangeChainTotals(pcrChain)
    : null;
  const resolvedPcr = finite(d.totalPCR) ? Number(d.totalPCR)
    : (fallbackChain && finite(fallbackChain.pcr) ? Number(fallbackChain.pcr) : null);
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
    chip('PCR', `${fmtN(resolvedPcr, 2)}${shiftHtml}${doi}`, '', 'Put/Call open-interest ratio and PCR change across visible strikes');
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
    const participationTitle = flowReady
      ? '5-minute OI and volume change — open Participation evidence'
      : 'Participation flow data is not available for this instrument yet';
    chips.push(`<button type="button" class="glance-chip glance-chip--action${flowReady ? '' : ' glance-chip--unavailable'}" onclick="secJump('zone-capital-flow')" title="${participationTitle}"><span>Participation</span><strong>${participationValue}</strong></button>`);
  }

  return linkChip + chips.join('');
};
