const CURRENCY_CONTRACT_UNITS = Object.freeze({
  USDINR: 1000,
  EURINR: 1000,
  GBPINR: 1000,
  JPYINR: 100000,
});

function currencyExpiryDte(expiry) {
  const match = String(expiry || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const expiryDay = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = new Date();
  const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.max(0, Math.floor((expiryDay - todayDay) / 86400000));
}

class CurrencyRatesView {
  constructor() {
    this.symbol = 'USDINR';
    this.timer = null;
    this.chainTimer = null;
    this.loading = false;
    this.chainLoading = false;
    this.expiry = '';
    this.futuresExpiry = 'NEAR';
    this.latestQuote = null;
    this.latestChain = null;
    this.previousChainOi = null;
    this.quoteError = '';
    this.chainError = '';
    this._renderedTopBarKey = '';
    this._dataVersion = 0;
  }

  open(symbol = this.symbol) {
    this.symbol = String(symbol || 'USDINR').toUpperCase();
    if (typeof readPersistedMapEntry === 'function') {
      this.expiry = readPersistedMapEntry('dashboard.currencyExpiries', this.symbol, '');
      const savedFut = readPersistedMapEntry('dashboard.currencyFutureExpiries', this.symbol, 'NEAR').toUpperCase();
      this.futuresExpiry = ['NEAR', 'NEXT', 'FAR'].includes(savedFut) ? savedFut : 'NEAR';
    }
    if (this.timer !== null) window.clearInterval(this.timer);
    if (this.chainTimer !== null) window.clearInterval(this.chainTimer);
    this.refresh();
    this.refreshChain();
    this.timer = window.setInterval(() => { if (!document.hidden) this.refresh(); }, 2000);
    this.chainTimer = window.setInterval(() => { if (!document.hidden) this.refreshChain(); }, 10000);
  }

  close() {
    if (this.timer !== null) window.clearInterval(this.timer);
    if (this.chainTimer !== null) window.clearInterval(this.chainTimer);
    this.timer = null;
    this.chainTimer = null;
  }

  select(symbol) {
    this.symbol = String(symbol || 'USDINR').toUpperCase();
    this._renderedTopBarKey = '';
    this.expiry = typeof readPersistedMapEntry === 'function'
      ? readPersistedMapEntry('dashboard.currencyExpiries', this.symbol, '')
      : '';
    const savedFut = typeof readPersistedMapEntry === 'function'
      ? readPersistedMapEntry('dashboard.currencyFutureExpiries', this.symbol, 'NEAR').toUpperCase()
      : 'NEAR';
    this.futuresExpiry = ['NEAR', 'NEXT', 'FAR'].includes(savedFut) ? savedFut : 'NEAR';
    this.latestQuote = null;
    this.latestChain = null;
    this.previousChainOi = null;
    this.quoteError = '';
    this.chainError = '';
    this._dataVersion += 1;
    try { localStorage.setItem('dashboard.currencySymbol', this.symbol); } catch (_) {}
    this.refresh();
    this.refreshChain();
    this.refreshDashboard();
    window.commodityPrices?.refreshNews?.(this.symbol);
  }

  selectExpiry(expiry) {
    this.expiry = String(expiry || '');
    if (typeof savePersistedMapEntry === 'function') {
      savePersistedMapEntry('dashboard.currencyExpiries', this.symbol, this.expiry);
    }
    this.refreshChain();
  }

  selectFutureExpiry(which) {
    const next = String(which || 'NEAR').toUpperCase();
    if (!['NEAR', 'NEXT', 'FAR'].includes(next) || next === this.futuresExpiry) return;
    this.futuresExpiry = next;
    if (typeof savePersistedMapEntry === 'function') {
      savePersistedMapEntry('dashboard.currencyFutureExpiries', this.symbol, next);
    }
    this._renderedTopBarKey = '';
    this.latestQuote = null;
    this.latestChain = null;
    this.previousChainOi = null;
    this.quoteError = '';
    this.chainError = '';
    this._dataVersion += 1;
    this.refresh();
    this.refreshChain();
    this.refreshDashboard();
  }

  projectPayload(base = {}) {
    const quote = this.latestQuote || {};
    const chainData = this.latestChain?.chain || {};
    const rows = typeof normalizeOptionChainRows === 'function'
      ? normalizeOptionChainRows(chainData.rows)
      : (Array.isArray(chainData.rows) ? chainData.rows : []);
    // CDS option strikes and the displayed currency price are referenced to
    // the selected futures contract; there is no separate spot quote here.
    const spot = Number(quote.LTP ?? chainData.spot);
    const finite = value => value === null || value === undefined || value === ''
      ? null
      : Number.isFinite(Number(value)) ? Number(value) : null;
    const strikeRows = rows.filter(row => Number.isFinite(Number(row.strike)));
    const atm = strikeRows.length && Number.isFinite(spot)
      ? strikeRows.reduce((best, row) => Math.abs(Number(row.strike) - spot) < Math.abs(Number(best.strike) - spot) ? row : best, strikeRows[0])
      : null;
    const pct = finite(quote.PctChange);
    const legsByStrike = new Map();
    rows.forEach(row => {
      const strike = Number(row.strike);
      const side = String(row.type || '').toUpperCase();
      if (!Number.isFinite(strike) || !['CE', 'PE'].includes(side)) return;
      const legs = legsByStrike.get(strike) || { strike };
      legs[side === 'CE' ? 'call' : 'put'] = row;
      legsByStrike.set(strike, legs);
    });
    const projectedChain = Array.from(legsByStrike.values()).map(row => {
      const call = row.call || {};
      const put = row.put || {};
      const chainKey = `${this.symbol}|${this.futuresExpiry}|${chainData.expiry || this.expiry || ''}`;
      const previous = this.previousChainOi?.key === chainKey
        ? this.previousChainOi.rows.get(Number(row.strike))
        : null;
      const callOi = finite(call.oi);
      const putOi = finite(put.oi);
      const callChangeOi = callOi != null && previous?.ce != null ? callOi - previous.ce : null;
      const putChangeOi = putOi != null && previous?.pe != null ? putOi - previous.pe : null;
      const callLtp = finite(call.ltp);
      const putLtp = finite(put.ltp);
      return {
        strike: Number(row.strike),
        atm: Boolean(atm && Number(row.strike) === Number(atm.strike)),
        ceLTP: callLtp, peLTP: putLtp,
        ceOI: callOi, peOI: putOi,
        ceVol: finite(call.volume), peVol: finite(put.volume),
        ceChgOI: callChangeOi,
        peChgOI: putChangeOi,
        ceCapitalFlow: callChangeOi != null && callLtp != null ? callChangeOi * callLtp : null,
        peCapitalFlow: putChangeOi != null && putLtp != null ? putChangeOi * putLtp : null,
        ceChg: finite(call.change), peChg: finite(put.change),
        ceChgPct: finite(call.pct_change), peChgPct: finite(put.pct_change),
        ceIV: null, peIV: null, ceSignal: '', peSignal: '',
      };
    });
    const atmLegs = atm ? legsByStrike.get(Number(atm.strike)) : null;
    const callPremium = finite(atmLegs?.call?.ltp);
    const putPremium = finite(atmLegs?.put?.ltp);
    const expiry = chainData.expiry || this.expiry || '';

    // Start from the regular snapshot for fields the shared renderer expects,
    // then explicitly remove Equity-only evidence and calculations.
    return {
      // Whitelist shared presentation metadata. Carrying the whole websocket
      // snapshot here would also carry its NIFTY-only signals, participant
      // flows, Greeks, and cached price-chart context into the currency view.
      dataSources: Array.isArray(base.dataSources) ? base.dataSources : [],
      dataSource: base.dataSource || '',
      refreshTime: base.refreshTime || '',
      symbol: this.symbol,
      symbolName: this.symbol,
      instrument: 'CDS_FUT',
      exchange: 'CDS',
      spot: Number.isFinite(spot) ? spot : null,
      spotChange: finite(quote.Change),
      spotChgPct: pct,
      future: finite(quote.LTP),
      futureChange: finite(quote.Change),
      futureChgPct: pct,
      futuresExpiry: this.futuresExpiry,
      basis: 0,
      // Use the exchange contract unit size. Some running backends/broker
      // masters still send lotsize=1, which is an order-lot count, not units.
      lotSize: (() => {
        const resolved = CURRENCY_CONTRACT_UNITS[this.symbol] || finite(quote.LotSize ?? chainData.lot_size);
        if (this.symbol && resolved && typeof window.ptSetAuthoritativeLotSize === 'function') {
          window.ptSetAuthoritativeLotSize(this.symbol, resolved);
        }
        return resolved;
      })(),
      expiry,
      expiryDates: chainData.expiries || (expiry ? [expiry] : []),
      dte: currencyExpiryDte(expiry),
      chain: projectedChain,
      chains: {},
      atm: atm ? Number(atm.strike) : null,
      callPremium,
      putPremium,
      totalPCR: null,
      maxPain: null,
      ceWall: null,
      peWall: null,
      greeks: [],
      atmIV: null,
      atmDelta: null,
      atmGamma: null,
      atmTheta: null,
      atmVega: null,
      oiVelocity: [],
      signals: [],
      contributors: [],
      futSignal: '',
      marketRegime: { regime: 'Indeterminate', description: 'Currency regime model unavailable.' },
      smartMoneySummary: { bias: 'Neutral', summary: '', capitalConfirms: null },
      risk: {},
      futuresPositioning: {},
      allIndices: Array.isArray(base.allIndices) ? base.allIndices : [],
      indexQuotes: {},
      indiaVix: null,
      indiaVixChgPct: null,
      decision: {
        bias: 'NEUTRAL', biasStrength: '', confidence: 0,
        action: 'WAIT', actionNote: 'Currency instrument data only; no CDS signal model is available.',
        tradeability: 'NO_TRADE', tradeabilityReason: 'Currency signal model unavailable',
        activeSignals: [], verdicts: {}, contributors: [], evidenceCoverage: 0,
        // Keep the shared short-horizon panel present in currency mode. The
        // CDS feed currently supplies live quotes but no minute-history
        // signal inputs, so report a neutral reading until those exist.
        shortHorizon: {
          horizon: '5-15m', state: 'NEUTRAL', direction: 'NEUTRAL',
          probability: 0, probabilityCalibrated: false, score: 0,
          price: { move1mPct: 0, move2mPct: 0, move3mPct: 0,
            velocityPctPerMin: 0, accelerationPctPerMin2: 0 },
          oi: { direction: 'NEUTRAL', confirmed: false, score: 0 },
          futures: { direction: 'NEUTRAL', confirmed: false, score: 0,
            ltp: 0, vwap: 0, priceVsVwapPct: 0 },
          compression: { active: false, expanding: false,
            range3mPct: 0, previousRange3mPct: 0 },
          oscillatingRange: {
            status: 'Unavailable',
            description: 'Intraday oscillation analysis is not available for currency feeds.',
            durationMinutes: 0,
            sampleCount: 0,
            reversalCount: 0,
            lower: null,
            upper: null,
            center: null,
            rangePoints: null,
            rangePct: null,
          },
          evidence: ['Currency minute-history signal unavailable'],
        },
      },
      compositeBias: 'NEUTRAL',
      optionsUnavailable: !rows.length,
      quoteAvailable: Boolean(quote.LTP),
      quoteError: this.quoteError || this.chainError,
      // CDS exposes current OI but not prior-close OI. These are refresh-to-
      // refresh deltas, so keep them distinct from full-session capital flow.
      capitalFlowBaselineStatus: 'refresh_delta',
      _currencyPayload: true,
    };
  }

  refreshDashboard({ full = false } = {}) {
    if (window.dashboardInstrumentMode !== 'currency' || typeof app === 'undefined' || !app.chain) return;
    const current = window.AppState?.wsState || (this.latestQuote || this.latestChain || this.quoteError || this.chainError ? {} : null);
    if (!current) return;
    const loader = document.getElementById('loader');
    const dashboard = document.getElementById('dashboard');
    if (loader) loader.style.display = 'none';
    if (dashboard) dashboard.style.display = 'block';
    const projected = this.projectPayload(current);
    const topBar = document.getElementById('sec-topbar');
    const key = `${this.symbol}|${this.futuresExpiry}`;
    if (!full && topBar && topBar.classList.contains('currency-topbar') && this._renderedTopBarKey === key) {
      // Currency quote polling is faster than the equity websocket. Patch the
      // existing price node instead of rebuilding the entire dashboard twice
      // per second (which caused alternating prices and visible flashing).
      if (typeof app.chain.patchTopBarAndDecision === 'function') {
        app.chain.patchTopBarAndDecision(projected);
      }
      if (typeof window.renderExpiryOptions === 'function' && (projected.expiryDates.length || projected.expiry)) {
        window.renderExpiryOptions(projected);
      }
      return;
    }
    app.chain.renderDashboard(current);
    if (typeof window.renderExpiryOptions === 'function' && (projected.expiryDates.length || projected.expiry)) {
      window.renderExpiryOptions(projected);
    }
    this._renderedTopBarKey = key;
  }

  async refresh() {
    if (this.loading || !window.Config?.api?.currencyQuote) return;
    this.loading = true;
    const requestSymbol = this.symbol;
    const requestExpiry = this.futuresExpiry;
    try {
      const query = new URLSearchParams({ symbol: requestSymbol, which: requestExpiry });
      const response = await fetch(`${Config.api.currencyQuote}?${query}`, { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || `Quote unavailable (${response.status})`);
      if (requestSymbol !== this.symbol || requestExpiry !== this.futuresExpiry) return;
      this.latestQuote = payload.quote || null;
      this.quoteError = '';
      this._dataVersion += 1;
      const ltp = Number(this.latestQuote?.LTP);
      const chartContext = {
        symbol: this.symbol,
        instrument: 'CDS_FUT',
        expiry: this.futuresExpiry,
      };
      if (window.priceChart && Number.isFinite(ltp) && ltp > 0) {
        window.priceChart.addTick(ltp, Date.now(), null, chartContext);
      }
      const priceChartModal = document.getElementById('price-chart-modal');
      const modalManager = typeof app !== 'undefined' && app.modal;
      const activeInst = window.priceChart?._getContext?.().instrument;
      if (priceChartModal?.classList.contains('open') && modalManager
          && activeInst !== 'OPT' && activeInst !== 'BENCHMARK') {
        modalManager.updatePriceChartLiveContext(
          this.projectPayload(window.AppState?.wsState || {})
        );
      }
      this.refreshDashboard();
    } catch (error) {
      console.warn('[currency] quote refresh failed:', error?.message || error);
      if (requestSymbol === this.symbol && requestExpiry === this.futuresExpiry) {
        this.quoteError = error?.message || 'Currency quote unavailable';
        this._dataVersion += 1;
        this.refreshDashboard();
      }
    } finally { this.loading = false; }
  }

  async refreshChain() {
    if (this.chainLoading || !window.Config?.api?.currencyOptionChain) return;
    this.chainLoading = true;
    const requestSymbol = this.symbol;
    const requestExpiry = this.expiry;
    const requestFuturesExpiry = this.futuresExpiry;
    try {
      const query = new URLSearchParams({ symbol: requestSymbol, which: requestFuturesExpiry });
      if (requestExpiry) query.set('expiry', requestExpiry);
      const response = await fetch(`${Config.api.currencyOptionChain}?${query}`, { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || `Option chain unavailable (${response.status})`);
      if (requestSymbol !== this.symbol || requestExpiry !== this.expiry
          || requestFuturesExpiry !== this.futuresExpiry) return;
      const previousChain = this.latestChain?.chain;
      const previousExpiry = previousChain?.expiry || '';
      const currentExpiry = payload.chain?.expiry || '';
      this.previousChainOi = previousChain && previousExpiry === currentExpiry
        ? {
            key: `${requestSymbol}|${requestFuturesExpiry}|${previousExpiry}`,
            rows: new Map(previousChain.rows.map(row => [Number(row.strike), {
              ce: row.call?.oi == null ? null : Number(row.call.oi),
              pe: row.put?.oi == null ? null : Number(row.put.oi),
            }])),
          }
        : null;
      this.latestChain = payload;
      this.expiry = payload.chain?.expiry || this.expiry;
      this.chainError = '';
      this._dataVersion += 1;
      // Chain values update at a slower cadence than the live futures quote.
      // Rebuild the chain once per chain response; quote ticks patch the price
      // nodes in place and do not repeatedly replace the snapshot table.
      this.refreshDashboard({ full: true });
    } catch (error) {
      console.warn('[currency] option-chain refresh failed:', error?.message || error);
      if (requestSymbol === this.symbol && requestExpiry === this.expiry
          && requestFuturesExpiry === this.futuresExpiry) {
        this.chainError = error?.message || 'Currency option chain unavailable';
        this._dataVersion += 1;
        this.refreshDashboard();
      }
    } finally { this.chainLoading = false; }
  }
}

window.currencyRates = new CurrencyRatesView();
