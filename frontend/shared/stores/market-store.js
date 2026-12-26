// ============================================================
// market-store.js
// Phase 1 architecture split (see master optimization prompt):
// "Introduce a centralized MarketStore to own _wsState" +
// "Move merge/patch logic (applyDelta, deepMerge) out of WSManager."
//
// MarketStore is the single owner of the live market/portfolio state
// object that the rest of the dashboard reads as `_wsState`. It knows
// nothing about sockets — it only knows how to interpret one parsed wire
// message (full / delta / generic) and fold it into `this.state`, then
// notify subscribers. WSManager hands it raw messages via 'message';
// DataService.updateDashboard() subscribes to MarketStore's 'change'
// event instead of reading WSManager.state directly.
//
// Must load AFTER ws-manager.js and BEFORE dashboard.js (DataService's
// constructor instantiates both at parse time). See DashboardPro.html
// script order.
// ============================================================

// Applies one shallow/deep merge of src into target, recursing into plain
// objects and replacing arrays/primitives wholesale. Only ever called from
// MarketStore.ingest()'s generic (non-"full", non-"delta") branch.
function deepMerge(target, src){
  if(!src || typeof src!=='object') return target;
  for(const k in src){
    if(src[k] && typeof src[k]==='object' && !Array.isArray(src[k]) &&
       target[k] && typeof target[k]==='object' && !Array.isArray(target[k])){
      deepMerge(target[k], src[k]);
    } else {
      target[k]=src[k]; // arrays (e.g. chain) and primitives are replaced wholesale
    }
  }
  return target;
}

// Applies a diff produced by ws_server_live.py's compute_diff() onto the
// live state in place. Unlike deepMerge, this understands the special
// {_keyed, _key_field, changed, _removed_keys} shape compute_diff uses for
// arrays of dicts (e.g. the option chain, keyed by "strike"), plus the
// {_removed:[...]} marker for deleted object keys — deepMerge would just
// overwrite target[k] with that metadata object instead of patching it.
function applyDelta(target, diff, keyField='strike'){
  if(!diff || typeof diff !== 'object') return target;
  for(const k in diff){
    if(k === '_removed') continue;
    const v = diff[k];
    if(v && typeof v === 'object' && v._keyed){
      const kf = v._key_field || keyField;
      const arr = Array.isArray(target[k]) ? target[k] : [];
      const byKey = new Map(arr.map(row => [row[kf], row]));
      for(const row of v.changed){
        const existingRow = byKey.get(row[kf]);
        if(existingRow){
          // Patch only the fields present in this delta (e.g. SmartAPI's
          // partial ceLTP/ceOI ticks) instead of replacing the whole row —
          // a wholesale replace here was wiping out ce_oi_chg/net_oi/Greeks
          // for any strike a partial tick touched, until the next full
          // NSE-driven compute_diff() cycle happened to restore them.
          const removedFields = Array.isArray(row._removed) ? row._removed : [];
          const patch = { ...row };
          delete patch._removed;
          // Broker overlays occasionally emit an OI field as zero while
          // that leg is absent from one incremental response. OI does not
          // genuinely vanish and reappear between adjacent ticks, yet
          // accepting that placeholder zero makes individual ledger rows,
          // aggregate snapshot totals, PCR, and wall OI all flash to zero.
          // Preserve a known positive value across delta patches only.
          // A coherent `full` snapshot still replaces state wholesale and
          // can therefore establish a legitimate zero when required.
          for(const oiField of ['ceOI', 'peOI']){
            const incoming = Number(patch[oiField]);
            const previous = Number(existingRow[oiField]);
            if(Object.prototype.hasOwnProperty.call(patch, oiField) &&
               incoming === 0 && Number.isFinite(previous) && previous > 0){
              delete patch[oiField];
            }
          }
          // ceVolChg/peVolChg are 5-minute window metrics computed only on
          // full snapshot builds (serializer's compute_volume_changes).
          // Tick deltas carry per-tick new_vol - prev_vol instead, which
          // would overwrite the windowed figure with near-zero noise
          // between fulls — drop them from delta patches so the last
          // full-build value survives until the next snapshot.
          delete patch.ceVolChg;
          delete patch.peVolChg;
          Object.assign(existingRow, patch);
          for(const field of removedFields) delete existingRow[field];
        } else {
          const inserted = { ...row };
          delete inserted._removed;
          byKey.set(row[kf], inserted); // brand-new row, nothing to merge into
        }
      }
      if(v._removed_keys) for(const rk of v._removed_keys) byKey.delete(rk);
      const existing = new Set(arr.map(row => row[kf]));
      const patched = arr.filter(row => byKey.has(row[kf])).map(row => byKey.get(row[kf]));
      for(const row of v.changed) if(!existing.has(row[kf])) patched.push(row);
      target[k] = patched;
    } else if(k === 'cobPrints' && Array.isArray(v)){
      const existingPrints = Array.isArray(target[k]) ? target[k] : [];
      target[k] = v.concat(existingPrints).slice(0, 10);
    } else if(v && typeof v === 'object' && !Array.isArray(v)){
      if(!target[k] || typeof target[k] !== 'object') target[k] = {};
      applyDelta(target[k], v, keyField);
    } else {
      target[k] = v; // scalar or wholesale-replaced list
    }
  }
  if(diff._removed) for(const rk of diff._removed) delete target[rk];
  return target;
}

const _MS_SPOT_MAX_JUMP_PCT = 5.0;
const _MS_SPOT_CONFIRM_MS = 2500;
const _MS_GUARDED_PRICE_FIELDS = {
  spot:    { aux: ['spotChange', 'spotChgPct'] },
  future:  { aux: ['futureChange', 'basis'] },
  dayOpen: { aux: [] },
  dayHigh: { aux: [] },
  dayLow:  { aux: [] },
};
const _msLastGoodPrice = {};
const _msPriceCandidates = {};
const _msLastGoodChainLtp = {};
let _msChainGuardKey = null;
const _msLastGoodPill = {};
const _msPillCandidates = {};
const _msLastGoodIndexQuote = {};
const _msIndexQuoteCandidates = {};
const _msLastGoodProviderQuote = {};
const _msProviderQuoteCandidates = {};
const _MS_NUMERIC_SCALARS = [
  'spot', 'spotChange', 'spotChgPct', 'future', 'futureChange', 'basis',
  'atm', 'dte', 'totalPCR', 'maxPain', 'ceWall', 'peWall', 'atmIV', 'lotSize',
  'dayOpen', 'dayHigh', 'dayLow', 'callPremium', 'putPremium',
];

function _msGuardPriceTick(state, field, auxKeys) {
  const symbol = state.symbol ? String(state.symbol).toUpperCase() : '';
  const value = Number(state[field]);
  if (!symbol || !Number.isFinite(value) || value <= 0) return;
  const last = (_msLastGoodPrice[field]
    && _msLastGoodPrice[field].symbol === symbol)
    ? _msLastGoodPrice[field] : null;
  const deviates = !!last
    && Math.abs(value - last.value) / last.value * 100 > _MS_SPOT_MAX_JUMP_PCT;
  const aux = {};
  auxKeys.forEach(k => { aux[k] = state[k]; });
  if (!deviates) {
    _msPriceCandidates[field] = null;
    _msLastGoodPrice[field] = { symbol, value, aux };
    return;
  }
  const now = Date.now();
  const candidate = _msPriceCandidates[field];
  const sameLevel = !!candidate
    && candidate.symbol === symbol
    && Math.abs(value - candidate.value) / candidate.value * 100 <= 1.0;
  if (sameLevel && now - candidate.firstSeen >= _MS_SPOT_CONFIRM_MS) {
    _msPriceCandidates[field] = null;
    _msLastGoodPrice[field] = { symbol, value, aux };
    return;
  }
  _msPriceCandidates[field] = sameLevel
    ? candidate
    : { symbol, value, firstSeen: now };
  state[field] = last.value;
  auxKeys.forEach(k => { state[k] = last.aux[k]; });
}

function _msGuardChainLtpTicks(state) {
  const symbol = String(state.symbol || '').toUpperCase();
  const expiry = String(state.expiry || '').toUpperCase();
  const scope = `${symbol}|${expiry}`;
  if (scope !== _msChainGuardKey) {
    for (const k in _msLastGoodChainLtp) delete _msLastGoodChainLtp[k];
    _msChainGuardKey = scope;
  }
  state.chain.forEach(row => {
    if (!row || typeof row !== 'object') return;
    const strike = Number(row.strike);
    if (!Number.isFinite(strike)) return;
    ['ceLTP', 'peLTP'].forEach(field => {
      const side = field === 'ceLTP' ? 'CE' : 'PE';
      const ltp = Number(row[field]);
      if (!Number.isFinite(ltp)) return;
      const key = `${scope}|${strike}|${side}`;
      const last = _msLastGoodChainLtp[key];
      const spotRef = Number(state.spot);
      if (ltp > 0 && Number.isFinite(spotRef) && spotRef > 0) {
        const bound = side === 'CE' ? spotRef * 1.2 : strike * 1.2;
        if (ltp > bound) {
          row[field] = last > 0 ? last : null;
          return;
        }
      }
      if (ltp > 0 && last > 0 && (ltp > last * 10 || ltp < last / 10)) {
        row[field] = last;
        return;
      }
      _msLastGoodChainLtp[key] = ltp;
    });
  });
}

function _msGuardIndexPillTick(entry) {
  if (!entry || typeof entry !== 'object') return;
  const symbol = String(entry.BackendSymbol || entry.Symbol || '').trim().toUpperCase();
  const value = Number(entry['Last Price']);
  if (!symbol || !Number.isFinite(value) || value <= 0) return;
  const last = _msLastGoodPill[symbol] || null;
  const deviates = !!last
    && Math.abs(value - last.value) / last.value * 100 > _MS_SPOT_MAX_JUMP_PCT;
  if (!deviates) {
    _msPillCandidates[symbol] = null;
    _msLastGoodPill[symbol] = {
      value,
      change: entry['Change'],
      pct: entry['% Change'],
    };
    return;
  }
  const now = Date.now();
  const candidate = _msPillCandidates[symbol];
  const sameLevel = !!candidate
    && Math.abs(value - candidate.value) / candidate.value * 100 <= 1.0;
  if (sameLevel && now - candidate.firstSeen >= _MS_SPOT_CONFIRM_MS) {
    _msPillCandidates[symbol] = null;
    _msLastGoodPill[symbol] = {
      value,
      change: entry['Change'],
      pct: entry['% Change'],
    };
    return;
  }
  _msPillCandidates[symbol] = sameLevel
    ? candidate
    : { value, firstSeen: now };
  entry['Last Price'] = last.value;
  entry['Change'] = last.change;
  entry['% Change'] = last.pct;
}

function _msGuardIndexQuotesMap(map) {
  Object.keys(map).forEach(symbol => {
    const entry = map[symbol];
    if (!entry || typeof entry !== 'object') return;
    const key = String(symbol).toUpperCase();
    const value = Number(entry.spot);
    if (!Number.isFinite(value) || value <= 0) return;
    const last = _msLastGoodIndexQuote[key] || null;
    const deviates = !!last
      && Math.abs(value - last.spot) / last.spot * 100 > _MS_SPOT_MAX_JUMP_PCT;
    if (!deviates) {
      _msIndexQuoteCandidates[key] = null;
      _msLastGoodIndexQuote[key] = { spot: value, chgPct: entry.spotChgPct };
      return;
    }
    const now = Date.now();
    const candidate = _msIndexQuoteCandidates[key];
    const sameLevel = !!candidate
      && Math.abs(value - candidate.spot) / candidate.spot * 100 <= 1.0;
    if (sameLevel && now - candidate.firstSeen >= _MS_SPOT_CONFIRM_MS) {
      _msIndexQuoteCandidates[key] = null;
      _msLastGoodIndexQuote[key] = { spot: value, chgPct: entry.spotChgPct };
      return;
    }
    _msIndexQuoteCandidates[key] = sameLevel
      ? candidate
      : { spot: value, firstSeen: now };
    entry.spot = last.spot;
    entry.spotChgPct = last.chgPct;
  });
}

function _msGuardProviderQuotes(payload) {
  const quotes = payload.quotes;
  if (!quotes || typeof quotes !== 'object') return;
  const symbol = String(payload.symbol || '').toUpperCase();
  if (!symbol) return;
  Object.keys(quotes).forEach(provider => {
    const entry = quotes[provider];
    if (!entry || typeof entry !== 'object') return;
    const value = Number(entry.price);
    if (!Number.isFinite(value) || value <= 0) return;
    const key = `${symbol}|${String(provider).toUpperCase()}`;
    const last = _msLastGoodProviderQuote[key] || null;
    const deviates = !!last
      && Math.abs(value - last.price) / last.price * 100 > _MS_SPOT_MAX_JUMP_PCT;
    if (!deviates) {
      _msProviderQuoteCandidates[key] = null;
      _msLastGoodProviderQuote[key] = { price: value };
      return;
    }
    const now = Date.now();
    const candidate = _msProviderQuoteCandidates[key];
    const sameLevel = !!candidate
      && Math.abs(value - candidate.price) / candidate.price * 100 <= 1.0;
    if (sameLevel && now - candidate.firstSeen >= _MS_SPOT_CONFIRM_MS) {
      _msProviderQuoteCandidates[key] = null;
      _msLastGoodProviderQuote[key] = { price: value };
      return;
    }
    _msProviderQuoteCandidates[key] = sameLevel
      ? candidate
      : { price: value, firstSeen: now };
    entry.price = last.price;
  });
}

/**
 * Normalize and sanitize merged market state at the WebSocket store boundary.
 */
function normalizeAndSanitizeMarketState(state) {
  if (!state || typeof state !== 'object') return state;
  if (typeof state.symbol === 'string') {
    state.symbol = state.symbol.trim().toUpperCase();
  }
  for (let i = 0; i < _MS_NUMERIC_SCALARS.length; i += 1) {
    const field = _MS_NUMERIC_SCALARS[i];
    if (typeof state[field] === 'string' && state[field].trim() !== '') {
      const parsed = Number(state[field]);
      if (Number.isFinite(parsed)) state[field] = parsed;
    }
  }
  Object.keys(_MS_GUARDED_PRICE_FIELDS).forEach(field => {
    _msGuardPriceTick(state, field, _MS_GUARDED_PRICE_FIELDS[field].aux);
  });
  if (Array.isArray(state.allIndices)) {
    state.allIndices.forEach(entry => _msGuardIndexPillTick(entry));
  }
  if (state.indexQuotes && typeof state.indexQuotes === 'object') {
    _msGuardIndexQuotesMap(state.indexQuotes);
  }
  if (state.providerIndicativeQuotes && typeof state.providerIndicativeQuotes === 'object') {
    _msGuardProviderQuotes(state.providerIndicativeQuotes);
  }
  const cas = state.casIndicative;
  if (cas && typeof cas === 'object' && cas.status === 'live') {
    const casValue = Number(cas.value);
    if (Number.isFinite(casValue) && casValue > 0) {
      const spotRef = Number(state.spot);
      if (Number.isFinite(spotRef) && spotRef > 0
          && Math.abs(casValue - spotRef) / spotRef * 100 > 5) {
        cas.value = null;
        cas.status = 'unavailable';
        cas.reason = 'guarded_foreign_print';
      }
    }
  }
  if (Array.isArray(state.chain) && state.chain.length) {
    _msGuardChainLtpTicks(state);
  }
  return state;
}

/**
 * Produce a versioned, shallow-immutable snapshot object for downstream renderers.
 */
function freezeMarketSnapshot(source, meta = {}) {
  if (!source || typeof source !== 'object') return source;
  const snap = { ...source };
  if (Array.isArray(source.chain)) snap.chain = Object.freeze(source.chain.slice());
  if (Array.isArray(source.greeks)) snap.greeks = Object.freeze(source.greeks.slice());
  if (Array.isArray(source.signals)) snap.signals = Object.freeze(source.signals.slice());
  if (meta.snapshotVersion != null) snap._snapshotVersion = meta.snapshotVersion;
  if (meta.baselineVersion !== undefined) snap._baselineVersion = meta.baselineVersion;
  if (meta.mode) snap._projectedMode = meta.mode;
  return Object.freeze(snap);
}

class MarketStore {
  constructor() {
    this.state = null;
    this.snapshot = null;
    this.snapshotVersion = 0;
    this.baselineVersion = null;
    this.listeners = { change: [], baselineMismatch: [] };
  }

  getSnapshot() {
    return this.snapshot || this.state;
  }

  on(event, fn) {
    (this.listeners[event] || (this.listeners[event] = [])).push(fn);
    return this;
  }

  emit(event, ...args) {
    (this.listeners[event] || []).forEach(fn => fn(...args));
  }

  // Feed one raw parsed WS message in. Normalized & sanitized at the boundary
  // and published downstream as a versioned, immutable snapshot.
  ingest(msg) {
    const messageType = msg && msg.type ? msg.type : 'full';
    if (!msg || !msg.type) { // backend sent a plain full snapshot, no envelope
      this.state = msg;
    } else if (msg.type === 'full') {
      const prevPortfolio = this.state && this.state.portfolio;
      const prevOrders = this.state && this.state.orders;
      this.state = msg.payload ? { ...msg.payload } : msg.payload;
      this.baselineVersion = msg.version || null;
      if (prevPortfolio !== undefined && this.state) this.state.portfolio = prevPortfolio;
      if (prevOrders !== undefined && this.state) this.state.orders = prevOrders;
    } else if (msg.type === 'delta') {
      if (!this.state || !msg.baseVersion || msg.baseVersion !== this.baselineVersion) {
        this.emit('baselineMismatch', {
          expected: this.baselineVersion,
          received: msg.baseVersion || null,
        });
        return this.getSnapshot();
      }
      applyDelta(this.state, msg.payload);
      if (
        msg.payload
        && msg.payload.spot !== undefined
        && this.state.casIndicative
        && this.state.casIndicative.status === 'live'
        && this.state.casIndicative.source !== 'Kotak Neo CAS IEP'
      ) {
        this.state.casIndicative.value = this.state.spot;
        if (msg.payload.spotChange !== undefined) {
          this.state.casIndicative.change = msg.payload.spotChange;
        }
        if (msg.payload.spotChgPct !== undefined) {
          this.state.casIndicative.chgPct = msg.payload.spotChgPct;
        }
      }
    } else {
      if (!this.state) this.state = {};
      deepMerge(this.state, { [msg.type]: msg.payload });
    }
    if (this.state && (messageType === 'full' || messageType === 'delta')) {
      normalizeAndSanitizeMarketState(this.state);
    } else if (this.state && messageType === 'indexQuotes' && this.state.indexQuotes) {
      _msGuardIndexQuotesMap(this.state.indexQuotes);
    } else if (this.state && messageType === 'providerIndicativeQuotes' && this.state.providerIndicativeQuotes) {
      _msGuardProviderQuotes(this.state.providerIndicativeQuotes);
    }
    this.snapshotVersion += 1;
    this.snapshot = this.state
      ? freezeMarketSnapshot(this.state, {
          snapshotVersion: this.snapshotVersion,
          baselineVersion: this.baselineVersion,
        })
      : this.state;
    const emittedSnapshot = this.getSnapshot();
    this.emit('change', emittedSnapshot, {
      messageType: msg && msg.type ? msg.type : 'full',
      snapshotVersion: this.snapshotVersion,
    });
    if (typeof window !== 'undefined' && window.eventBus) {
      window.eventBus.emit('market:update', {
        messageType: msg && msg.type ? msg.type : 'full',
        version: this.baselineVersion,
        snapshotVersion: this.snapshotVersion,
      });
      if (emittedSnapshot && emittedSnapshot.decision) {
        window.eventBus.emit('decision:update', {
          stateVersion: emittedSnapshot.decision.stateVersion || null,
          snapshotVersion: this.snapshotVersion,
        });
      }
      if (msg && (msg.type === 'portfolio' || msg.type === 'orders')) {
        window.eventBus.emit('paper:portfolio-update', { source: msg.type });
      }
    }
    return emittedSnapshot;
  }
}
