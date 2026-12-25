// ============================================================
// data-service.js
// Phase 1 bootstrap cleanup (see master optimization prompt, Task
// "Dashboard bootstrap cleanup"): dashboard.js is meant to hold ONLY app
// init/wiring/coordination now. DataService owns the "state" and
// "websocket" responsibilities (file/paste loading, auto-refresh timer,
// WSManager/MarketStore wiring, and the coalesced-render scheduler) —
// pulled out verbatim into its own file, same treatment ws-manager.js/
// market-store.js already got.
//
// WSManager (ws-manager.js) owns only the socket lifecycle. MarketStore
// (market-store.js) owns the merged state and the full/delta/generic wire
// interpretation — see Phase 1 architecture split, master optimization
// prompt. Both must be loaded before this file, since DataService's
// constructor below does `new WSManager(...)` and `new MarketStore()`.
// This file itself must load before dashboard.js, since dashboard.js's
// App class does `new DataService()` at parse time (via `const app = new
// App()`). See DashboardPro.html script order.
// ============================================================

// Market-tick normalization and foreign-print sanitization live at the
// WebSocket ingestion boundary in market-store.js (`normalizeAndSanitizeMarketState`
// and `freezeMarketSnapshot`). Keep a thin helper alias for compatibility.
function _sanitizeSpotTick(state){
  if(!state || Object.isFrozen(state)) return state;
  if(typeof normalizeAndSanitizeMarketState === 'function'){
    return normalizeAndSanitizeMarketState(state);
  }
  return state;
}

class DataService {
  constructor() {
    this.fsaHandle = null;
    this.legacyFile = null;
    this.data = null;
    this.projectedVersion = 0;
    this.activeMode = 'equity';
    this.autoRefreshTimer = null;
    this.countdownTimer = null;
    this.timerMins = Config.refresh.defaultAutoRefreshMins;
    this.renderScheduled = false;
    this.store = new MarketStore();
    if (typeof AppState !== 'undefined' && typeof AppState.bindMarketStore === 'function') {
      AppState.bindMarketStore(this.store);
    }
    this.wsManager = new WSManager(Config.ws.url);
    this.feedStatusTimer = null;
    this.lastStaleRecoveryAt = 0;
    this.snapshotRecoveryTimer = null;
    this.awaitingMarketSnapshot = true;
    this.pendingSymbol = null;
    this.pendingWireSymbol = null;
    this.symbolSwitchTimer = null;
    this._symbolSnapshotCache = new Map();
    this._snapshotCacheSource = null;
    this._setFeedStatus('CONNECTING');
    this.wsManager.on('open', () => {
      if (window.dashboardInstrumentMode === 'commodity') {
        this.pendingWireSymbol = null;
        return;
      }
      if (this.pendingWireSymbol) {
        const symbol = this.pendingWireSymbol;
        this.pendingWireSymbol = null;
        this.wsManager.send({ type: 'switch_symbol', payload: { symbol } });
      }
      err('');
      const dot=$i('ws-status'); if(dot) dot.style.background='var(--warn)';
      // Socket open is not the same thing as a coherent market snapshot.
      // Stay RECOVERING until the first message actually arrives.
      this._setFeedStatus('RECOVERING');
      this.awaitingMarketSnapshot = true;
      this._armSnapshotRecovery();
    });
    this.wsManager.on('close', () => {
      this._clearSnapshotRecovery();
      if (window.dashboardInstrumentMode === 'commodity') return;
      const dot=$i('ws-status'); if(dot) dot.style.background='var(--red)';
      this._setFeedStatus('DISCONNECTED', 'WebSocket closed');
    });
    // Raw wire message -> MarketStore interprets it -> 'change' fires with
    // the merged state, which is what actually drives a re-render. Feed
    // market freshness is updated BEFORE ingest so the top bar built by the
    // same tick already renders LIVE rather than one tick behind. Auxiliary
    // messages (portfolio, orders, funds, algoStatus, indexQuotes) prove the
    // transport is active but must not keep a frozen market snapshot LIVE.
    this.wsManager.on('message', (raw) => {
      this._markTransportMessage();

      if (raw && raw.type === 'order_result') {
        if (typeof window.ptHandleOrderResult === 'function') {
          window.ptHandleOrderResult(raw.payload || {});
        }
        return;
      }

      if (raw && raw.type === 'control_ack' && raw.action === 'switch_data_source') {
        if (typeof window.applyDataSourceStatus === 'function') {
          window.applyDataSourceStatus(raw.status, raw.error);
        }
      } else if (raw && raw.type === 'control_error' && raw.action === 'switch_data_source') {
        if (typeof window.applyDataSourceStatus === 'function') {
          window.applyDataSourceStatus('unknown', raw.error);
        }
      } else if (raw && raw.type === 'control_ack' && raw.action === 'switch_symbol') {
        const ackSymbol = String(raw.symbol || '').trim().toUpperCase();
        if (raw.result === null && (!this.pendingSymbol || !ackSymbol || ackSymbol === this.pendingSymbol)) {
          this.pendingSymbol = null;
          this.awaitingMarketSnapshot = false;
          if (typeof window.endSymbolSwitch === 'function') window.endSymbolSwitch();
          this._markFeedMessage();
          this._restoreSpotDisplay();
        }
      } else if (raw && raw.type === 'control_error' && raw.action === 'switch_symbol') {
        const errSymbol = String(raw.symbol || '').trim().toUpperCase();
        if (!this.pendingSymbol || !errSymbol || errSymbol === this.pendingSymbol) {
          this.pendingSymbol = null;
          this.awaitingMarketSnapshot = false;
          if (typeof window.endSymbolSwitch === 'function') window.endSymbolSwitch();
          this._setFeedStatus(AppState.wsState ? 'LIVE' : 'RECOVERING', raw.error || `Failed to switch to ${errSymbol || 'symbol'}`);
          this._restoreSpotDisplay();
          err(`Symbol switch failed${errSymbol ? ` for ${errSymbol}` : ''}${raw.error ? `: ${raw.error}` : ''}.`);
        }
      }

      const commodityQuotePayload = raw && raw.type === 'commodityQuote'
        ? (raw.payload || raw) : null;
      const commodityQuoteLtp = Number(commodityQuotePayload?.quote?.LTP);
      const normExpiry = typeof window.commodityPrices?._normalizeExpiry === 'function'
        ? (v) => window.commodityPrices._normalizeExpiry(v)
        : (v) => String(v || '').trim().toUpperCase();
      const activeCommodityExpiry = normExpiry(window.commodityPrices?.futureExpiry);
      const incomingCommodityExpiry = normExpiry(commodityQuotePayload?.quote?.Expiry);
      const commodityExpiryMatches = !activeCommodityExpiry || !incomingCommodityExpiry
        || activeCommodityExpiry === incomingCommodityExpiry;
      const selectedCommodityQuote = window.dashboardInstrumentMode === 'commodity'
        && commodityQuotePayload
        && Number.isFinite(commodityQuoteLtp) && commodityQuoteLtp > 0
        && commodityExpiryMatches
        && String(commodityQuotePayload.symbol || '').trim().toUpperCase()
          === String(window.commodityActiveSymbol || '').trim().toUpperCase();

      if (this.pendingSymbol && this._isMarketSnapshotMessage(raw)) {
        // A closing socket can have one buffered payload, and a newly opened
        // socket must establish a full baseline before any deltas are safe.
        // During a symbol handoff, accept only a full snapshot explicitly
        // belonging to the requested symbol.
        const isFull = !raw || !raw.type || raw.type === 'full';
        const payload = raw && raw.type === 'full' ? raw.payload : raw;
        const incomingSymbol = payload && payload.symbol
          ? String(payload.symbol).trim().toUpperCase() : '';
        if (!isFull || incomingSymbol !== this.pendingSymbol) return;
        this.pendingSymbol = null;
        if (typeof window.endSymbolSwitch === 'function') window.endSymbolSwitch();
      }
      if (this._isMarketSnapshotMessage(raw)
          && window.dashboardInstrumentMode !== 'commodity') {
        this.awaitingMarketSnapshot = false;
        this._clearSnapshotRecovery();
        this._markFeedMessage();
      } else if (selectedCommodityQuote) {
        // Commodity quotes use their own feed message instead of equity
        // full/delta snapshots. They still prove fresh market data for the
        // selected instrument and must keep the shared status from declaring
        // the healthy commodity feed stale.
        this._markFeedMessage();
      }
      this.store.ingest(raw);
      if (this._isMarketSnapshotMessage(raw) && (!raw || !raw.type || raw.type === 'full')) {
        const fullPayload = raw && raw.type === 'full' ? raw.payload : raw;
        this._cacheSymbolSnapshot(fullPayload);
      }
    });
    this.feedStatusTimer = setInterval(() => this._checkFeedFreshness(), 1000);
    this.store.on('change', (state, change) => this.updateDashboard(state, change));
    this.store.on('baselineMismatch', () => {
      if (window.dashboardInstrumentMode === 'commodity') return;
      if (!this.store.state) {
        // An initial live delta can race ahead of the handshake full snapshot;
        // wait for the full snapshot or recovery timer instead of dropping the socket.
        this.awaitingMarketSnapshot = true;
        if (!this.snapshotRecoveryTimer) this._armSnapshotRecovery();
        return;
      }
      this._setFeedStatus('RECOVERING', 'Refreshing incompatible market snapshot');
      this.wsManager.connect(undefined, true);
    });
    // Tracks which symbol's DOM is currently built, so scheduleRender() can
    // force a full rebuild on a scrip switch instead of patching in place —
    // see the notYetBuilt/symbolChanged check in scheduleRender().
    this.lastRenderedSymbol = null;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const last = (AppState.feedState && AppState.feedState.lastMessageAt) || 0;
      const staleAfter = (Config.ws && Config.ws.staleAfterMs) || 30000;
      const needsSnapshot = this.awaitingMarketSnapshot || Date.now() - last > staleAfter;
      this.wsManager.ensureConnected(needsSnapshot);
      if (!needsSnapshot && AppState.wsState) this.scheduleRender();
    });
    window.addEventListener('online', () => {
      this.wsManager.ensureConnected(true);
    });
  }

  _clearSnapshotRecovery(){
    if (this.snapshotRecoveryTimer) {
      clearTimeout(this.snapshotRecoveryTimer);
      this.snapshotRecoveryTimer = null;
    }
  }

  _armSnapshotRecovery(){
    this._clearSnapshotRecovery();
    this.snapshotRecoveryTimer = setTimeout(() => {
      this.snapshotRecoveryTimer = null;
      if (window.dashboardInstrumentMode === 'commodity') return;
      if (!this.awaitingMarketSnapshot) return;
      this._setFeedStatus('RECOVERING', 'Connected without a market snapshot; resyncing');
      this.wsManager.connect(undefined, true);
    }, 15000);
  }

  _setFeedStatus(status, reason){
    const prev = AppState.feedState || {};
    AppState.feedState = {
      status: status,
      quality: prev.quality || 'UNKNOWN',
      missing: prev.missing || [],
      marketSession: prev.marketSession || 'UNKNOWN',
      lastMessageAt: prev.lastMessageAt || null,
      lastTransportAt: prev.lastTransportAt || null,
      lastStatusAt: Date.now(),
      reason: reason || '',
      pipelineDelayed: prev.pipelineDelayed || false,
      pipelineReason: prev.pipelineReason || '',
    };
    this._updateFeedStatusDom();
    if (window.eventBus) window.eventBus.emit('feed:status', AppState.feedState);
  }

  _isMarketSnapshotMessage(raw){
    // A missing envelope is the legacy plain full-snapshot shape. Only the
    // versioned full/delta stream owns chain/Greeks/decision freshness.
    return !raw || !raw.type || raw.type === 'full' || raw.type === 'delta';
  }

  _applyPipelineStatus(status){
    if(!status) return;
    if(status.status === 'DELAYED'){
      const prev = AppState.feedState || {};
      const pipelineReason = status.reason || 'Analytics delayed; live prices continue';
      AppState.feedState = {
        ...prev,
        pipelineDelayed: true,
        pipelineReason,
        // Pipeline health is supplementary. It must not overwrite the
        // market transport state or its visible reason. The pipeline can
        // alternate DELAYED/LIVE every pass, which must not make the Feed
        // header flash or change size while WebSocket prices remain live.
        reason: prev.reason === prev.pipelineReason ? '' : prev.reason,
      };
      this._updateFeedStatusDom();
    } else if(status.status === 'LIVE'){
      const prev = AppState.feedState || {};
      AppState.feedState = {
        ...prev,
        pipelineDelayed: false,
        pipelineReason: '',
        reason: prev.reason === prev.pipelineReason ? '' : prev.reason,
      };
      this._updateFeedStatusDom();
    }
  }

  _markTransportMessage(){
    const prev = AppState.feedState || {};
    AppState.feedState = { ...prev, lastTransportAt: Date.now() };
  }

  _markFeedMessage(marketSession){
    const now = Date.now();
    const prev = AppState.feedState || {};
    const resolvedSession = window.dashboardInstrumentMode === 'commodity'
      ? (marketSession
        || (typeof window.commodityPrices?.getEffectiveMarketSession === 'function'
          ? window.commodityPrices.getEffectiveMarketSession()
          : (typeof getCommodityMarketSession === 'function' ? getCommodityMarketSession() : prev.marketSession || 'UNKNOWN')))
      : (prev.marketSession || 'UNKNOWN');
    AppState.feedState = {
      status: 'LIVE',
      quality: prev.quality || 'UNKNOWN',
      missing: prev.missing || [],
      marketSession: resolvedSession,
      lastMessageAt: now,
      lastTransportAt: prev.lastTransportAt || now,
      lastStatusAt: prev.status === 'LIVE' ? (prev.lastStatusAt || now) : now,
      reason: '',
      pipelineDelayed: !!prev.pipelineDelayed,
      pipelineReason: prev.pipelineReason || '',
    };
    this._updateFeedStatusDom();
    if (window.eventBus && (prev.status !== AppState.feedState.status || prev.marketSession !== AppState.feedState.marketSession)) {
      window.eventBus.emit('feed:status', AppState.feedState);
    }
  }

  markExternalCommodityQuote(symbol, marketSession){
    if (window.dashboardInstrumentMode !== 'commodity'
        || String(symbol || '').trim().toUpperCase()
          !== String(window.commodityActiveSymbol || '').trim().toUpperCase()) return;
    this._markFeedMessage(marketSession);
  }

  _updateDataQuality(state){
    const prev = AppState.feedState || {};
    const missing = [];
    if (!state || !Array.isArray(state.chain) || !state.chain.length) missing.push('chain');
    if (!state || !Array.isArray(state.greeks) || !state.greeks.length) missing.push('greeks');
    if (!state || !state.decision) missing.push('decision');
    const resolvedSession = window.dashboardInstrumentMode === 'commodity'
      ? (prev.marketSession && prev.marketSession !== 'UNKNOWN'
        ? prev.marketSession
        : (typeof getCommodityMarketSession === 'function' ? getCommodityMarketSession() : 'UNKNOWN'))
      : ((state && state.marketSession) || prev.marketSession || 'UNKNOWN');
    AppState.feedState = {
      ...prev,
      quality: missing.length ? 'PARTIAL' : 'FULL',
      missing,
      marketSession: resolvedSession,
    };
    this._updateFeedStatusDom();
    if (window.eventBus && (prev.quality !== AppState.feedState.quality || prev.marketSession !== AppState.feedState.marketSession)) {
      window.eventBus.emit('feed:status', AppState.feedState);
    }
  }

  _checkFeedFreshness(){
    // Commodity mode has its own quote and option-chain health indicators.
    // The equity snapshot timer must not reconnect the equity stream simply
    // because the active commodity provider does not publish equity deltas.
    if (window.dashboardInstrumentMode === 'commodity') return;
    const fs = AppState.feedState || {};
    if (!fs.lastMessageAt) return;
    if (fs.status === 'DISCONNECTED' || fs.status === 'CONNECTING') return;
    const age = Date.now() - fs.lastMessageAt;
    const staleAfter = (Config.ws && Config.ws.staleAfterMs) || 30000;
    if (age > staleAfter) {
      const reason = `No market snapshot for ${Math.floor(age/1000)}s`;
      if (fs.status !== 'STALE' && fs.status !== 'RECOVERING') {
        this._setFeedStatus('STALE', reason);
      }
      const cooldown = (Config.ws && Config.ws.staleRecoveryCooldownMs) || staleAfter;
      if (Date.now() - this.lastStaleRecoveryAt >= cooldown) {
        this.lastStaleRecoveryAt = Date.now();
        this._setFeedStatus('RECOVERING', `${reason}; reconnecting`);
        this.wsManager.connect(undefined, true);
      }
    } else if (fs.status === 'STALE') {
      // Keep the age label moving without causing a Dashboard re-render.
      this._updateFeedStatusDom();
    }
  }

  _updateFeedStatusDom(){
    const el = $i('feed-status-pill');
    const fs = AppState.feedState || {status:'CONNECTING'};
    const status = fs.status || 'CONNECTING';
    const session = fs.marketSession || 'UNKNOWN';
    let visualStatus = status;
    let label = status;
    if (session === 'HOLIDAY') {
      visualStatus = 'HOLIDAY';
      label = status === 'DISCONNECTED' ? 'HOLIDAY · OFFLINE' : 'HOLIDAY';
    } else if (session === 'PRE_OPEN') {
      visualStatus = 'PRE_OPEN';
      label = status === 'DISCONNECTED' ? 'PRE-OPEN · OFFLINE' : 'PRE-OPEN';
    } else if (session === 'MARKET_CLOSED') {
      visualStatus = 'MARKET_CLOSED';
      label = status === 'DISCONNECTED' ? 'MARKET CLOSED · OFFLINE' : 'MARKET CLOSED';
    } else if (status === 'LIVE' && fs.quality === 'PARTIAL') {
      visualStatus = 'PARTIAL';
      label = 'PARTIAL';
    } else if (status === 'STALE' && fs.lastMessageAt) {
      label += ` ${Math.max(1, Math.floor((Date.now()-fs.lastMessageAt)/1000))}s`;
    }
    const missingTxt = fs.missing && fs.missing.length ? ` Missing: ${fs.missing.join(', ')}.` : '';
    const rawReasonText = fs.reason || (fs.quality === 'PARTIAL' ? missingTxt.trim() : '');
    // The MARKET CLOSED / HOLIDAY badge already communicates the normal
    // session state. Repeating "Market session is market closed" beside
    // it wastes top-bar width; preserve only actionable/non-redundant
    // reasons here. The full reason remains in the badge title above.
    const redundantSessionReason = (fs.marketSession === 'MARKET_CLOSED' || fs.marketSession === 'HOLIDAY')
      && /market session|market closed|holiday/i.test(rawReasonText);
    const reasonText = redundantSessionReason ? '' : rawReasonText;
    if (el) {
      el.textContent = label;
      el.dataset.status = visualStatus.toLowerCase().replace('_','-');
      const pipelineDetail = fs.pipelineDelayed && fs.pipelineReason ? ` Analytics: ${fs.pipelineReason}.` : '';
      el.title = (fs.reason || (fs.lastMessageAt ? `Last market snapshot ${new Date(fs.lastMessageAt).toLocaleTimeString()}` : status)) + missingTxt + pipelineDetail;
    }
    const reasonEl = $i('feed-status-reason');
    if (reasonEl) {
      reasonEl.textContent = reasonText;
      reasonEl.hidden = !reasonText;
    }
  }

  connectWebSocket(url){
    this._setFeedStatus('CONNECTING');
    this.wsManager.connect(url);
    this._renderStreamingControls();
  }

  switchSymbol(symbol){
    const command = {
      type: 'switch_symbol',
      payload: { symbol: String(symbol || '').trim().toUpperCase() },
    };
    if (this.wsManager.send(command)) return true;
    if (this.wsManager.ws
        && this.wsManager.ws.readyState === WebSocket.CONNECTING) {
      this.pendingWireSymbol = command.payload.symbol;
      return true;
    }
    return false;
  }

  setBrokerFeed(enabled){
    const sent = this.wsManager.send({type:'control_feed', payload:{enabled:!!enabled}});
    if (!sent) err('Connect the dashboard before controlling the broker feed.');
    return sent;
  }

  _renderStreamingControls(feedControl){
    if (!feedControl) return;
    const feedButton = $i('broker-feed-toggle');
    if (!feedButton) return;
    const enabled = !!feedControl.enabled;
    feedButton.dataset.running = enabled ? 'true' : 'false';
    feedButton.innerHTML = enabled
      ? '<span>■</span>Stop Stream' : '<span>▶</span>Start Stream';
    feedButton.title = feedControl.reason || `${enabled ? 'Stop' : 'Start'} the complete market-data cycle`;
  }

  _cacheSymbolSnapshot(payload){
    if (!payload || typeof payload !== 'object' || !payload.symbol) return;
    if (window.dashboardInstrumentMode === 'commodity') return;
    const sym = String(payload.symbol).trim().toUpperCase();
    if (!sym) return;
    const src = String(payload.dataSource || '').trim().toUpperCase();
    if (src && this._snapshotCacheSource && src !== this._snapshotCacheSource) {
      this._symbolSnapshotCache.clear();
    }
    if (src) this._snapshotCacheSource = src;
    this._symbolSnapshotCache.delete(sym);
    this._symbolSnapshotCache.set(sym, payload);
    if (this._symbolSnapshotCache.size > 25) {
      const oldest = this._symbolSnapshotCache.keys().next().value;
      if (oldest) this._symbolSnapshotCache.delete(oldest);
    }
  }

  _getCachedSymbolSnapshot(symbol){
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || !this._symbolSnapshotCache) return null;
    return this._symbolSnapshotCache.get(sym) || null;
  }

  _ensureSymbolSwitchBanner(messageText){
    const dashboard = $i('dashboard');
    if (!dashboard) return;
    dashboard.classList.add('symbol-switch-pending');
    dashboard.setAttribute('aria-busy', 'true');
    let banner = $i('symbol-switch-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'symbol-switch-banner';
      banner.className = 'symbol-switch-banner';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      banner.innerHTML = '<span class="symbol-switch-indicator" aria-hidden="true"></span><span id="symbol-switch-message"></span>';
      dashboard.insertBefore(banner, dashboard.firstChild);
    }
    const message = $i('symbol-switch-message');
    if (message && messageText != null) message.textContent = messageText;
  }

  beginSymbolSwitch(symbol){
    this.pendingSymbol = String(symbol || '').trim().toUpperCase() || null;
    this.awaitingMarketSnapshot = true;
    if (this.symbolSwitchTimer !== null) window.clearTimeout(this.symbolSwitchTimer);
    const socketOpen = this.wsManager.ws?.readyState === WebSocket.OPEN;
    const cached = this._getCachedSymbolSnapshot(this.pendingSymbol);
    const initialMsg = this.pendingSymbol
      ? (cached
          ? `Refreshing ${this.pendingSymbol} · showing cached snapshot`
          : `Loading ${this.pendingSymbol} · showing the last complete snapshot`)
      : 'Loading symbol · showing the last complete snapshot';
    this._symbolSwitchBannerText = initialMsg;
    this._setFeedStatus(socketOpen ? 'SWITCHING' : 'RECOVERING', this.pendingSymbol
      ? (cached ? `Refreshing ${this.pendingSymbol}` : `Loading ${this.pendingSymbol}`)
      : 'Loading symbol');

    if (cached && typeof renderDashboard === 'function' && $i('dashboard')) {
      try {
        AppState.wsState = cached;
        this.lastRenderedSymbol = this.pendingSymbol;
        this.renderPayload(cached);
        if (typeof app !== 'undefined' && app.chainDense && typeof app.chainDense.refreshView === 'function') {
          app.chainDense.refreshView(AppState.wsState || cached);
        }
      } catch (_) {}
    }

    const dashboard = $i('dashboard');
    if (dashboard) {
      this._ensureSymbolSwitchBanner(initialMsg);
      this.symbolSwitchTimer = window.setTimeout(() => {
        this.symbolSwitchTimer = null;
        if (!this.pendingSymbol) return;
        const slowMsg = cached
          ? `${this.pendingSymbol} is taking longer than usual · showing cached snapshot`
          : `${this.pendingSymbol} is taking longer than usual · showing the last complete snapshot`;
        this._symbolSwitchBannerText = slowMsg;
        const currentMessage = $i('symbol-switch-message');
        if (currentMessage) currentMessage.textContent = slowMsg;
      }, 8000);
    }

    // Never present the previous instrument's spot/change as if it belongs
    // to the newly selected symbol while the replacement snapshot is in
    // flight. If we already painted this exact symbol's cached snapshot
    // above, leave its own values visible while refreshing.
    if (!cached) {
      ['topbar-spot', 'spot-chg-pts', 'spot-chg-pct'].forEach((id) => {
        const node = $i(id);
        if (!node) return;
        node.textContent = '—';
        node.classList.remove('tick-flash-up', 'tick-flash-down', 'chg-pos', 'chg-neg');
      });
      this._fetchFastSpotPreview(this.pendingSymbol);
    }
  }

  _fetchFastSpotPreview(symbol){
    if (!symbol || typeof fetch !== 'function') return;
    if (typeof window !== 'undefined' && window.dashboardInstrumentMode === 'commodity') return;
    const requested = String(symbol).trim().toUpperCase();
    fetch(`/api/history?${new URLSearchParams({ spotQuote: '1', symbol: requested })}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((quote) => {
        if (!quote || this.pendingSymbol !== requested) return;
        const ltp = Number(quote.ltp);
        if (!Number.isFinite(ltp) || ltp <= 0) return;
        const spotEl = $i('topbar-spot');
        if (spotEl) {
          spotEl.textContent = typeof fmtI === 'function' ? fmtI(ltp) : ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 });
          spotEl.classList.remove('tick-flash-up', 'tick-flash-down');
        }
        const msg = `Loading ${requested} chain · live spot ₹${ltp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        this._symbolSwitchBannerText = msg;
        const messageEl = $i('symbol-switch-message');
        if (messageEl) messageEl.textContent = msg;
      })
      .catch(() => {});
  }

  _restoreSpotDisplay(){
    const state = AppState.wsState;
    if (!state) return;
    if (window.patchTopBarAndDecision && typeof window.patchTopBarAndDecision === 'function') {
      window.patchTopBarAndDecision(state);
      return;
    }
    const spotEl = $i('topbar-spot');
    if (spotEl && state.spot != null && Number.isFinite(Number(state.spot))) {
      spotEl.textContent = typeof fmtI === 'function' ? fmtI(state.spot) : String(state.spot);
    }
  }

  endSymbolSwitch(){
    if (this.symbolSwitchTimer !== null) {
      window.clearTimeout(this.symbolSwitchTimer);
      this.symbolSwitchTimer = null;
    }
    const dashboard = $i('dashboard');
    if (!dashboard) return;
    dashboard.classList.remove('symbol-switch-pending');
    dashboard.removeAttribute('aria-busy');
    const banner = $i('symbol-switch-banner');
    if (banner) banner.remove();
  }

  setProjectedData(snapshot, mode = null){
    if(!snapshot || typeof snapshot !== 'object'){
      this.data = snapshot || null;
      return this.data;
    }
    const resolvedMode = mode
      || snapshot._projectedMode
      || (typeof window !== 'undefined' && window.dashboardInstrumentMode)
      || 'equity';
    this.activeMode = resolvedMode;
    if(Object.isFrozen(snapshot) && snapshot._projectedMode === resolvedMode){
      this.data = snapshot;
      return snapshot;
    }
    const version = snapshot._snapshotVersion != null
      ? snapshot._snapshotVersion
      : (this.projectedVersion += 1);
    const projected = typeof freezeMarketSnapshot === 'function'
      ? freezeMarketSnapshot(snapshot, {
          snapshotVersion: version,
          baselineVersion: snapshot._baselineVersion,
          mode: resolvedMode,
        })
      : Object.freeze({ ...snapshot, _snapshotVersion: version, _projectedMode: resolvedMode });
    this.data = projected;
    return projected;
  }

  getProjectedData(){
    return this.data;
  }

  // Called with the normalized frozen snapshot (MarketStore.ingest ran before
  // emitting 'change') — this function is now pure side-effects.
  updateDashboard(state, change){
  if(!state) return;
  if(!state._snapshotVersion){
    _sanitizeSpotTick(state);
  }
  if(!this.store || this.store.getSnapshot() !== state){
    AppState.wsState = state;
  }
  if(!AppState.wsState) return;
  const messageType = change && change.messageType;

  // Generic side-channel messages share the socket/store but do not change
  // chain, Greeks, decisions, charts, or market summaries. Route each one
  // directly to its owner instead of scheduling the entire dashboard pass.
  if(messageType === 'portfolio' || messageType === 'orders' || messageType === 'funds'){
    if(window.renderPaperTradingPanel) window.renderPaperTradingPanel(AppState.wsState);
    return;
  }
  if(messageType === 'pipelineStatus'){
    this._applyPipelineStatus(AppState.wsState.pipelineStatus);
    return;
  }
  if(messageType === 'feedControl'){
    this._renderStreamingControls(AppState.wsState.feedControl);
    const result = AppState.wsState.feedControl || {};
    if(result.reason) err(result.reason); else err('');
    return;
  }
  if(messageType === 'algoStatus'){
    if(window.renderAlgoStatusPanel) window.renderAlgoStatusPanel(AppState.wsState);
    return;
  }
  if(messageType === 'reconciliationAlert'){
    if(window.renderReconciliationAlerts) renderReconciliationAlerts(AppState.wsState);
    return;
  }
  if(messageType === 'indexQuotes'){
    if(window.patchIndexTicker) window.patchIndexTicker(AppState.wsState);
    return;
  }
  if(messageType === 'providerIndicativeQuotes'){
    if(app.chain && app.chain.patchProviderIndicativeQuotes){
      app.chain.patchProviderIndicativeQuotes(AppState.wsState.providerIndicativeQuotes);
    }
    return;
  }
  if(messageType === 'commodityQuote'){
    if(window.commodityPrices && typeof window.commodityPrices.applyLiveQuote === 'function'){
      window.commodityPrices.applyLiveQuote(AppState.wsState.commodityQuote);
    }
    return;
  }
  this._updateDataQuality(AppState.wsState);

  // Keep the native Price Chart buffer current even while its modal is
  // closed, so opening it never starts from an empty live series.
  const activeChartCtx = window.priceChart && window.priceChart._getContext
    ? window.priceChart._getContext()
    : null;
  if(activeChartCtx && activeChartCtx.instrument === 'OPT'){
    const optRows = (AppState.wsState.chains && AppState.wsState.chains[activeChartCtx.expiry])
      || AppState.wsState.chain || [];
    const optRow = optRows.find(r => Number(r.strike) === Number(activeChartCtx.strike));
    const optKey = activeChartCtx.optType === 'CE' ? 'ceLTP' : 'peLTP';
    const optLtp = optRow ? Number(optRow[optKey]) : NaN;
    if(Number.isFinite(optLtp) && optLtp > 0){
      window.priceChart.addTick(optLtp, Date.now(), null, activeChartCtx);
    }
    const chartModal = document.getElementById('price-chart-modal');
    if(chartModal && chartModal.classList.contains('open') && typeof app !== 'undefined' && app.modal?.updateOptionChartContext){
      app.modal.updateOptionChartContext(AppState.wsState, activeChartCtx);
    }
  } else {
    const chartSpot = typeof resolveEquitySpotDisplay === 'function'
      ? resolveEquitySpotDisplay(AppState.wsState).spot
      : AppState.wsState.spot;
    if(window.priceChart && chartSpot != null){
      window.priceChart.addTick(chartSpot, Date.now(), null);
    }
  }

  // applyExpirySelection() call removed (dead code — see chain-helpers.js):
  // expiry switching is handled by ChainView.onExpiryChange reconnecting
  // the WebSocket with ?expiry=..., not by splicing an alternate expiry's
  // chain into this tick's payload. This call was always a no-op since
  // app.chain.selectedExpiry (_selectedExpiry) is never written anywhere.

  // Multiple WS messages (e.g. spot+oi+greeks) often arrive back-to-back
  // for the same logical tick. Coalesce them (including dense-chain view
  // mapping/rendering) into a single render per animation frame instead of
  // rebuilding on every burst message.
  scheduleRender();
}

  scheduleRender(){
  if(this.renderScheduled) return;
  this.renderScheduled = true;
  // ── WATCHDOG FIX ──
  // requestAnimationFrame alone silently stalls the entire live-update
  // pipeline (top bar, Decision Box, chain panels — everything gated
  // behind scheduleRender) whenever the browser throttles/suspends rAF
  // for this tab. Chromium does this for any tab that isn't the active
  // foreground tab UNLESS DevTools is attached to it, which is why this
  // used to "work fine with F12 open" and freeze solid with it closed —
  // WS messages kept arriving and MarketStore kept merging state the
  // whole time (that path isn't rAF-gated), but nothing ever got drawn
  // because the only thing turning state into DOM updates was stuck
  // waiting on a clamped/paused rAF callback.
  //
  // Fix: race the real rAF callback against a plain setTimeout watchdog.
  // Whichever fires first runs the render and cancels the other, so a
  // throttled rAF (typically clamped to ~1fps, not fully frozen) just
  // means the timeout wins most ticks instead — not that rendering stops.
  const runOnce = () => {
    if (!this.renderScheduled) return; // already run by the other trigger
    this.renderScheduled = false;
    if (rafId != null) cancelAnimationFrame(rafId);
    if (timeoutId != null) clearTimeout(timeoutId);
    doRender();
  };
  const rafId = requestAnimationFrame(runOnce);
  const timeoutId = setTimeout(runOnce, 250);
  const doRender = () => {
    if(!AppState.wsState) return;
    // Commodity quotes and option-chain data come from CommodityPricesView's
    // MCX endpoints. Equity WebSocket ticks must not replace its shared
    // `_data` payload or repaint the chain modal's underlying price.
    if (window.dashboardInstrumentMode === 'commodity' || window.dashboardInstrumentMode === 'stock') {
      this.lastRenderedSymbol = AppState.wsState.symbol || this.lastRenderedSymbol;
      if (window.renderPaperTradingPanel) window.renderPaperTradingPanel(AppState.wsState);
      if (window.renderAlgoStatusPanel) window.renderAlgoStatusPanel(AppState.wsState);
      if (window.renderReconciliationAlerts) renderReconciliationAlerts(AppState.wsState);
      return;
    }
    // ── FLICKER FIX ──
    // Every live tick used to go through parseAndRender() -> renderDashboard(),
    // which nukes and rebuilds the ENTIRE #dashboard subtree from a fresh
    // HTML string every time — that's what made every card flicker on every
    // tick. OI Flow never flickered because it was always patched in place
    // via #oi-flow-body.innerHTML only. The fix: give every tick that same
    // treatment. _rerenderChainPanels() already patches the chain table, DTE,
    // right panel, OI buildup/movers, IV surface, Greeks/GEX, OI velocity,
    // Simulator, and exec-grid in place, without touching unrelated DOM.
    // A full rebuild now only happens once, on the very first tick (when
    // #dashboard is still empty) or when the scrip itself changes.
    const dashEl = $i('dashboard');
    // Also treat "present but still hidden" as not-yet-built: #dashboard can
    // ship with non-empty skeleton/placeholder markup baked into the page
    // before any live data arrives, which made the old (innerHTML-only)
    // check false on tick #1 — skipping parseAndRender() entirely, which is
    // the ONLY code that ever flips #dashboard's display from none to block.
    // Net effect was the whole dashboard silently staying display:none
    // forever on the live-WS path even once real data was flowing.
    const notYetBuilt = !dashEl || !dashEl.innerHTML.trim() || dashEl.style.display === 'none';
    // The equity WebSocket remains the transport while currency mode uses
    // the separate CDS quote/chain endpoints. Always project that transport
    // snapshot before updating any shared dashboard panel; otherwise the
    // top bar stays on CDS while chain and Capital Flow fall back to NIFTY.
    if (window.dashboardInstrumentMode === 'currency') {
      const source = AppState.wsState;
      const sourceSymbolChanged = source.symbol && this.lastRenderedSymbol
        && source.symbol !== this.lastRenderedSymbol;
      const currencyVersion = window.currencyRates?._dataVersion ?? 0;
      const unchangedCurrencyTick = !notYetBuilt && !sourceSymbolChanged
        && this._lastCurrencyDataVersion === currencyVersion
        && this._lastCurrencyDataSources === source.dataSources
        && this._lastCurrencyRefreshTime === (source.refreshTime || '');
      if (unchangedCurrencyTick) return;
      const currencyData = window.currencyRates?.projectPayload(source);
      if (!currencyData) return;
      this.lastRenderedSymbol = source.symbol || this.lastRenderedSymbol;
      this._lastCurrencyDataVersion = currencyVersion;
      this._lastCurrencyDataSources = source.dataSources;
      this._lastCurrencyRefreshTime = source.refreshTime || '';
      if (notYetBuilt || sourceSymbolChanged) {
        this.renderPayload(currencyData);
        if (app.chainDense && typeof app.chainDense.refreshView === 'function') {
          app.chainDense.refreshView(currencyData);
        }
        if (dashEl) dashEl.style.display = 'block';
        const loader = $i('loader');
        if (loader) loader.style.display = 'none';
      } else {
        this.setProjectedData(currencyData, 'currency');
        if (app.chainDense && typeof app.chainDense.refreshView === 'function') {
          app.chainDense.refreshView(this.data);
        }
        const simVisible = Boolean(
      document.getElementById('strategy-simulator-card')?.open
      || document.getElementById('strat-payoff-modal')?.classList.contains('open')
    );
    if (simVisible && window._afterRenderStratPayoff) _afterRenderStratPayoff();
        if (window._rerenderChainPanels) app.chain._rerenderChainPanels();
        if (window.patchTopBarAndDecision) patchTopBarAndDecision(currencyData);
        if (window.updateGreeksMoneynessChart) window.updateGreeksMoneynessChart(currencyData);
      }
      return;
    }
    // ── SCRIP-SWITCH FIX ──
    // Symptom: switching symbol (NIFTY -> BANKNIFTY etc, e.g. reconnecting
    // to a different --symbol backend) updated the expiry dropdown and
    // chain table correctly (both driven through _rerenderChainPanels /
    // applyExpirySelection off the fresh AppState.wsState), but the Decision Engine
    // box kept showing the OLD scrip's bias/confidence/strategy until a
    // manual page refresh. Root cause: patchTopBarAndDecision() only ever
    // patches individual fields/DOM nodes in place — it was never designed
    // to detect "this is an entirely different instrument now", so nothing
    // forced it to redraw fields it assumes change rarely. Rather than
    // patch that assumption inside every incremental-update function, we
    // detect the scrip change once, here, at the dispatch point, and fall
    // back to a full rebuild — the same one already used for the very
    // first tick — which rebuilds the Decision Engine box (and everything
    // else) from scratch off the new symbol's data.
    const symbolChanged = AppState.wsState.symbol && this.lastRenderedSymbol && AppState.wsState.symbol !== this.lastRenderedSymbol;
    if (notYetBuilt || symbolChanged) {
      this.lastRenderedSymbol = AppState.wsState.symbol || this.lastRenderedSymbol;
      this.renderPayload(AppState.wsState);
      if (app.chainDense && typeof app.chainDense.refreshView === 'function') {
        app.chainDense.refreshView(AppState.wsState);
      }
      if (window.renderPaperTradingPanel) window.renderPaperTradingPanel(AppState.wsState);
      if (window.renderAlgoStatusPanel) window.renderAlgoStatusPanel(AppState.wsState);
      if (window.renderReconciliationAlerts) renderReconciliationAlerts(AppState.wsState);
      return;
    }
          this.lastRenderedSymbol = AppState.wsState.symbol || this.lastRenderedSymbol;
    const equityProjection = this.setProjectedData(AppState.wsState, 'equity');
    if (app.chainDense && typeof app.chainDense.refreshView === 'function') {
      app.chainDense.refreshView(equityProjection);
    }
    const simVisible = Boolean(
      document.getElementById('strategy-simulator-card')?.open
      || document.getElementById('strat-payoff-modal')?.classList.contains('open')
    );
    if (simVisible && window._afterRenderStratPayoff) _afterRenderStratPayoff();
    if (window._rerenderChainPanels) app.chain._rerenderChainPanels();
    // Decision Engine box + top-bar spot/badge/DTE strip are cheap to patch
    // in place too, so they stay live without rebuilding their containers.
    if (window.patchTopBarAndDecision) patchTopBarAndDecision(AppState.wsState);
    // Paper trading panel — lives outside #dashboard (self-mounted, see
    // bottom of file), so it's never touched by the rebuild above and just
    // needs its own cheap patch-in-place call here, same pattern as the
    // other panels on this line.
    if (window.renderPaperTradingPanel) window.renderPaperTradingPanel(AppState.wsState);
    // Algo status panel — same self-mounted, outside-#dashboard treatment
    // as the paper trading panel above. Its own setHtmlIfChanged guard
    // (algo-status.js) keeps this a no-op on ticks where algoStatus
    // itself hasn't changed since algo_status_loop() broadcasts on its
    // own slow independent timer, not tick-cadence.
    if (window.renderAlgoStatusPanel) window.renderAlgoStatusPanel(AppState.wsState);
    // Reconciliation alerts (risk/position_reconciler.py) — same
    // self-mounted, outside-#dashboard treatment, toast-based rather than
    // a persistent panel patch, so its own internal dedupe (algo-status.js's
    // _reconSeenTs) is what keeps this a no-op once an alert's already
    // been shown, not a setHtmlIfChanged guard like the panels above.
    if (window.renderReconciliationAlerts) renderReconciliationAlerts(AppState.wsState);
  };
}

  async triggerFile(){
  if(window.showOpenFilePicker){
    try{
      const [h]=await window.showOpenFilePicker({types:[{description:'JSON',accept:{'application/json':['.json']}}],multiple:false});
      this.fsaHandle=h;this.legacyFile=null;err('');
      await this._readAndRender();
      this.startAutoRefresh(this.timerMins);
    }catch(e){
      if(e.name!=='AbortError') err('File open error: '+e.message);
    }
  }else{
    $i('file-input').click();
  }
}

  handleFile(e){
  const f=e.target.files[0];
  if(!f)return;
  this.legacyFile=f;this.fsaHandle=null;err('');
  const r=new FileReader();
  r.onload=ev=>{this.parseAndRender(ev.target.result);this.startAutoRefresh(this.timerMins);};
  r.onerror=()=>err('File read error.');
  r.readAsText(f,'utf-8');
}

  triggerPaste(){
    const details = $i('loader-advanced-details');
    if (details) details.open = true;
    const area = $i('paste-area');
    if (area) area.focus();
    err('');
  }

  loadFromPaste(){
  this.parseAndRender($i('paste-area').value.trim());
}

  async _readAndRender(){
  try{
    let txt='';
    if(this.fsaHandle){
      const file=await this.fsaHandle.getFile();
      txt=await file.text();
    }else if(this.legacyFile){
      txt=await this.legacyFile.text();
    }else{
      err('No file loaded — use Open file first.');
      return;
    }
    if(!txt || txt.trim()===''){
      err('File is empty.');
      return;
    }
    this.parseAndRender(txt);
    err('');
  }catch(e){
    err('Read error: '+e.message);
  }
}

  async refreshDashboardFromExport(){
  if(!this.fsaHandle && !this.legacyFile){
    await this.triggerFile();
    return;
  }
  await this._readAndRender();
}

  startAutoRefresh(mins=5){
  if(this.autoRefreshTimer) clearInterval(this.autoRefreshTimer);
  if(this.countdownTimer) clearInterval(this.countdownTimer);
  
  const intervalMs = mins * 60 * 1000;
  let remaining = intervalMs;
  
  function tick(){
    remaining -= 1000;
    if(remaining <= 0) remaining = intervalMs;
    const m = Math.floor(remaining / 60000);
    const s = Math.floor((remaining % 60000) / 1000);
    const timeStr = m + ':' + (s < 10 ? '0' : '') + s;
    
    const cd = document.getElementById('countdown-range');
    if(cd) cd.textContent = timeStr;
  }
  
  tick();
  this.countdownTimer = setInterval(tick, 1000);
  
  this.autoRefreshTimer = setInterval(async() => {
    if((this.fsaHandle || this.legacyFile) && document.getElementById('dashboard')?.style.display === 'block'){
      await this._readAndRender();
      remaining = intervalMs;
    }
  }, intervalMs);
}

  parseAndRender(raw){
  if(!raw || raw.trim()===''){
    err('No data.');
    return;
  }
  let d;
  try{
    d=JSON.parse(raw);
  }catch(e){
    err('Parse error: '+e.message);
    return;
  }
  d=_fixMojibakeDeep(d);
  return this.renderPayload(d);
}

  // Render an already-parsed live payload without serializing and parsing
  // the complete WebSocket state or recursively normalizing every field.
  // File/paste imports continue through parseAndRender() above, where
  // mojibake repair is still needed for user-provided exports.
  renderPayload(d){
  if(!d || typeof d !== 'object'){
    err('Invalid dashboard data.');
    return false;
  }
  if(!d.spot){ err('Missing: spot'); return false; }
  if(!d.chain || !d.chain.length){ err('Missing: chain'); return false; }
  try{
    const projected = this.setProjectedData(
      d,
      (typeof window !== 'undefined' && window.dashboardInstrumentMode) || 'equity',
    );
    renderDashboard(projected);
    if (window.updateGreeksMoneynessChart) window.updateGreeksMoneynessChart(projected);
    $i('loader').style.display='none';
    $i('dashboard').style.display='block';
    if (this.pendingSymbol) {
      this._ensureSymbolSwitchBanner(this._symbolSwitchBannerText || `Refreshing ${this.pendingSymbol} · showing cached snapshot`);
    }
    if (typeof app !== 'undefined' && app.ui && typeof app.ui.restoreAfterInitialRender === 'function') {
      app.ui.restoreAfterInitialRender();
    }
    err('');
  }catch(e){
    err('Render error: '+e.message);
    Logger.error('DataService', 'renderDashboard failed', e);
    return false;
  }
  return true;
}

  async doStickyRefresh(){
  const btn=document.getElementById('sticky-refresh-btn');
  if(btn){btn.classList.add('running');btn.textContent='🔄 Running…';}
  
  const cd=document.getElementById('countdown-range');
  if(cd) cd.textContent=this.timerMins+':00';
  
  if(this.autoRefreshTimer){clearInterval(this.autoRefreshTimer);this.autoRefreshTimer=null;}
  if(this.countdownTimer){clearInterval(this.countdownTimer);this.countdownTimer=null;}
  
  try{
    await this._readAndRender();
  }catch(e){
    const em=document.getElementById('err-msg');
    if(em) em.textContent='Refresh error: '+e.message;
  }finally{
    this.startAutoRefresh(this.timerMins);
    if(btn){btn.classList.remove('running');btn.textContent='🔄 Refresh';}
  }
}
}
