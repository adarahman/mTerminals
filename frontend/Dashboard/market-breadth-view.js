class MarketBreadthView {
  constructor() {
    this.timer = null;
    this.loading = false;
    this.latestPayload = null;
    this.lastError = '';
    this.pollIntervalMs = 60000;
    this._heatmapOpen = true;
    this._selectedSector = '';
    this._sectorDriversCache = new Map();
    this._sectorDetailLoading = false;
  }

  _escape(value) {
    return typeof escapeHtml === 'function' ? escapeHtml(String(value ?? '')) : String(value ?? '');
  }

  _fmtCount(value) {
    const num = Number(value);
    return Number.isFinite(num) ? Math.round(num).toLocaleString('en-IN') : '0';
  }

  _fmtPct(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
  }

  _tileBackground(pct) {
    const num = Number(pct);
    if (!Number.isFinite(num) || num === 0) return 'var(--bg-0)';
    const intensity = Math.min(44, Math.max(10, Math.round(Math.abs(num) * 14)));
    const token = num > 0 ? 'var(--pos)' : 'var(--neg)';
    return `color-mix(in srgb, ${token} ${intensity}%, var(--bg-0))`;
  }

  _ensurePanel() {
    let panel = document.getElementById('market-breadth-panel');
    if (!panel && window.equityStockView?._parkedBreadthPanel) {
      panel = window.equityStockView._parkedBreadthPanel;
    }
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'market-breadth-panel';
      panel.className = 'market-breadth-panel';
      panel.setAttribute('aria-label', 'Broad market breadth and sectoral heatmap');
      panel.innerHTML = this._buildEmptyHtml('Loading broad market breadth and sectoral heatmap…');
    }
    return panel;
  }

  _buildEmptyHtml(message) {
    return `<div class="mb-card">
        <div class="mb-card-head">
          <span class="mb-title">Broad Market View</span>
          <button type="button" class="mb-refresh-btn" onclick="window.marketBreadth?.refresh(true)">Refresh</button>
        </div>
        <div class="mb-empty">${this._escape(message)}</div>
      </div>
      <details class="mb-card mb-heatmap-details"${this._heatmapOpen ? ' open' : ''}>
        <summary class="mb-heatmap-summary">
          <span class="mb-title">Sectoral Heatmap</span>
          <span class="mb-meta">${this._escape(message)}</span>
        </summary>
      </details>`;
  }

  _isEquitySegment() {
    const mode = window.dashboardInstrumentMode || 'equity';
    return mode === 'equity' || mode === 'stock';
  }

  placePanel(dashboard = document.getElementById('dashboard')) {
    if (!dashboard) return;
    const panel = this._ensurePanel();
    const isEquity = this._isEquitySegment();
    panel.hidden = !isEquity;
    if (!isEquity) return;
    const targetSlot = document.getElementById('fno-breadth-slot')
      || document.getElementById('eqs-breadth-slot');
    if (targetSlot && panel.parentNode !== targetSlot) targetSlot.append(panel);
  }

  syncVisibility() {
    const panel = document.getElementById('market-breadth-panel');
    const isEquity = this._isEquitySegment();
    if (panel) panel.hidden = !isEquity;
    if (isEquity) {
      this.placePanel();
      if (!this.latestPayload) this.refresh();
    }
  }

  startPolling(intervalMs = this.pollIntervalMs) {
    if (typeof window.setInterval !== 'function') return;
    if (this.timer !== null && typeof window.clearInterval === 'function') {
      window.clearInterval(this.timer);
    }
    this.timer = window.setInterval(() => {
      if (!document.hidden && this._isEquitySegment()) {
        this.refresh();
      }
    }, intervalMs);
  }

  async refresh(force = false) {
    if (!this._isEquitySegment()) return;
    if (this.loading && !force) return;
    this.loading = true;
    const panel = this._ensurePanel();
    try {
      const response = await fetch('/api/market/breadth', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.error || `Breadth request failed (${response.status}).`);
      }
      this.latestPayload = payload;
      this.lastError = '';
      this._sectorDriversCache.clear();
      this.render(payload, panel);
    } catch (error) {
      this.lastError = error?.message || 'Broad market data unavailable right now.';
      if (!this.latestPayload) {
        panel.innerHTML = this._buildEmptyHtml(this.lastError);
      }
    } finally {
      this.loading = false;
    }
  }

  async selectSector(sectorIndex) {
    const key = String(sectorIndex || '').trim().toUpperCase();
    if (!key) return;
    if (this._selectedSector === key) {
      this._selectedSector = '';
      if (this.latestPayload) this.render(this.latestPayload);
      return;
    }
    this._selectedSector = key;
    this._heatmapOpen = true;
    const cached = this._sectorDriversCache.get(key);
    if (cached) {
      if (this.latestPayload) this.render(this.latestPayload);
      return;
    }
    const sectors = Array.isArray(this.latestPayload?.sectors) ? this.latestPayload.sectors : [];
    const matched = sectors.find((s) => String(s.index || '').trim().toUpperCase() === key);
    const queryName = String(matched?.indexSymbol || matched?.index || key).trim();
    const direction = Number(matched?.percentChange || 0) < 0 ? 'down' : 'up';
    this._sectorDetailLoading = true;
    if (this.latestPayload) this.render(this.latestPayload);
    try {
      const response = await fetch(
        `/api/market/breadth?sector=${encodeURIComponent(queryName)}&direction=${direction}`,
        { cache: 'no-store' },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Sector lookup failed (${response.status}).`);
      }
      this._sectorDriversCache.set(key, data);
    } catch (_) {
      this._sectorDriversCache.set(key, {
        index: matched?.index || key,
        label: matched?.label || key,
        percentChange: matched?.percentChange ?? 0,
        direction,
        drivers: [],
        error: 'Unable to load driving scrips right now.',
      });
    } finally {
      this._sectorDetailLoading = false;
      if (this.latestPayload) this.render(this.latestPayload);
    }
  }

  onHeatmapToggle(isOpen) {
    this._heatmapOpen = Boolean(isOpen);
  }

  exploreSymbol(symbol) {
    const clean = String(symbol || '').trim().toUpperCase();
    if (!clean) return;
    if (window.dashboardInstrumentMode === 'stock' && window.equityStockView && typeof window.equityStockView.select === 'function') {
      window.equityStockView.select(clean);
    } else if (typeof window.switchActiveIndex === 'function') {
      window.switchActiveIndex(clean);
    } else if (window.equityStockView && typeof window.equityStockView.select === 'function') {
      window.equityStockView.select(clean);
    }
    if (typeof window.scrollTo === 'function') {
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); }
      catch (_) { window.scrollTo(0, 0); }
    }
  }

  _renderDriverPills(drivers, direction) {
    if (!Array.isArray(drivers) || !drivers.length) {
      return '<span class="mb-driver-empty">No matching scrips</span>';
    }
    const cls = direction === 'up' ? 'mb-driver-pill--up' : 'mb-driver-pill--down';
    return drivers.map((driver) => {
      const symbol = String(driver?.symbol || '').trim().toUpperCase();
      if (!symbol) return '';
      const pct = this._fmtPct(driver?.pctChange);
      return `<button type="button" class="mb-driver-pill ${cls}" title="Explore ${this._escape(symbol)} on dashboard" onclick="window.marketBreadth?.exploreSymbol('${this._escape(symbol)}')"><span>${this._escape(symbol)}</span><b>${this._escape(pct)}</b></button>`;
    }).join('');
  }

  _renderSelectedSectorDetail() {
    if (!this._selectedSector) return '';
    const detail = this._sectorDriversCache.get(this._selectedSector);
    const sectors = Array.isArray(this.latestPayload?.sectors) ? this.latestPayload.sectors : [];
    const sector = sectors.find((s) => String(s.index || '').trim().toUpperCase() === this._selectedSector);
    const label = detail?.label || sector?.label || this._selectedSector;
    const chg = Number(detail?.percentChange ?? sector?.percentChange ?? 0);
    const isDown = (detail?.direction || (chg < 0 ? 'down' : 'up')) === 'down';
    const pctCls = chg > 0 ? 'mb-pos' : (chg < 0 ? 'mb-neg' : 'mb-neu');
    const count = Array.isArray(detail?.drivers) ? detail.drivers.length : 0;
    const heading = isDown
      ? `Declining scrips${count ? ` (${count})` : ''}`
      : `Rising scrips${count ? ` (${count})` : ''}`;
    const body = this._sectorDetailLoading && !detail
      ? '<span class="mb-driver-empty">Loading scrips…</span>'
      : detail?.error
        ? `<span class="mb-driver-empty">${this._escape(detail.error)}</span>`
        : this._renderDriverPills(detail?.drivers || [], isDown ? 'down' : 'up');
    return `<div class="mb-sector-detail ${isDown ? 'mb-sector-detail--down' : 'mb-sector-detail--up'}">
      <div class="mb-sector-detail-head">
        <div>
          <span class="mb-sector-name">${this._escape(label)}</span>
          <span class="mb-sector-pct ${pctCls}">${this._escape(this._fmtPct(chg))}</span>
          <span class="mb-meta"> · ${heading} · Click any scrip to explore</span>
        </div>
        <button type="button" class="mb-refresh-btn" onclick="window.marketBreadth?.selectSector('${this._escape(this._selectedSector)}')">Close</button>
      </div>
      <div class="mb-drivers mb-drivers--line">${body}</div>
    </div>`;
  }

  render(payload, panel = this._ensurePanel()) {
    if (!payload || typeof payload !== 'object') return;
    const broad = payload.broad || {};
    const adv = Number(broad.advances || 0);
    const dec = Number(broad.declines || 0);
    const neu = Number(broad.unchanged || 0);
    const total = Math.max(1, Number(broad.total || 0) || (adv + dec + neu));
    const advPct = (adv / total) * 100;
    const decPct = (dec / total) * 100;
    const neuPct = (neu / total) * 100;
    const ratio = dec > 0 ? (adv / dec).toFixed(2) : (adv > 0 ? '∞' : '—');
    const hasBroadChg = broad.percentChange !== null && broad.percentChange !== undefined && Number.isFinite(Number(broad.percentChange));
    const broadChg = hasBroadChg ? Number(broad.percentChange) : 0;
    const broadChgCls = broadChg > 0 ? 'mb-pos' : (broadChg < 0 ? 'mb-neg' : 'mb-neu');
    const broadMeta = hasBroadChg
      ? ` · ${this._escape(broad.index || 'NIFTY 500')} <b class="${broadChgCls}">${this._escape(this._fmtPct(broadChg))}</b>`
      : ` · ${this._escape(broad.index || 'NSE Stocks Traded')} <b>${this._escape(this._fmtCount(total))}</b>`;
    const asOnText = broad.asOnDate ? ` · ${this._escape(broad.asOnDate)}` : '';
    const updated = Number(payload.updatedAt);
    const updatedText = Number.isFinite(updated)
      ? new Date(updated * 1000).toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit',
      })
      : '';
    const benchmarks = Array.isArray(payload.benchmarks) ? payload.benchmarks : [];
    const sectors = Array.isArray(payload.sectors) ? payload.sectors : [];

    const benchHtml = benchmarks.map((item) => {
      const chg = Number(item.percentChange || 0);
      const cls = chg > 0 ? 'mb-pos' : (chg < 0 ? 'mb-neg' : 'mb-neu');
      const shortName = String(item.index || '').replace(/^NIFTY\s+/i, '').trim() || item.index;
      return `<div class="mb-bench" title="${this._escape(item.index)}">
        <span class="mb-bench-name">${this._escape(shortName)}</span>
        <span class="mb-bench-vals">
          <span class="${cls}">${this._escape(this._fmtPct(chg))}</span>
          <span class="mb-pos">${Number(item.advances || 0)}</span>/<span class="mb-neg">${Number(item.declines || 0)}</span>/<span class="mb-neu">${Number(item.unchanged || 0)}</span>
        </span>
      </div>`;
    }).join('');

    const heatmapHtml = sectors.map((sector) => {
      const key = String(sector.index || '').trim().toUpperCase();
      const label = sector.label || sector.index || 'Sector';
      const chg = Number(sector.percentChange || 0);
      const bg = this._tileBackground(chg);
      const adn = `${Number(sector.advances || 0)}/${Number(sector.declines || 0)}/${Number(sector.unchanged || 0)}`;
      const active = key && key === this._selectedSector;
      return `<button type="button" class="mb-tile${active ? ' is-active' : ''}" style="--tile-bg:${bg}" aria-pressed="${active}" title="${this._escape(sector.index)} · A/D/N ${adn} · Click to view driving scrips" onclick="window.marketBreadth?.selectSector('${this._escape(sector.index)}')">
        <span class="mb-tile-name">${this._escape(label)}</span>
        <span class="mb-tile-pct">${this._escape(this._fmtPct(chg))}</span>
        <span class="mb-tile-adn">A/D/N ${adn}</span>
      </button>`;
    }).join('');

    const topUp = sectors[0];
    const topDown = sectors.length ? sectors[sectors.length - 1] : null;
    const summaryMeta = [
      `${sectors.length} sectors`,
      topUp ? `Best ${this._escape(topUp.label || topUp.index)} ${this._escape(this._fmtPct(topUp.percentChange))}` : '',
      topDown && topDown !== topUp ? `Weakest ${this._escape(topDown.label || topDown.index)} ${this._escape(this._fmtPct(topDown.percentChange))}` : '',
      'Click sector to view driving scrips',
    ].filter(Boolean).join(' · ');

    panel.innerHTML = `<div class="mb-card">
      <div class="mb-card-head">
        <div>
          <span class="mb-title">Broad Market View</span>
          <span class="mb-meta">${broadMeta}${payload.stale ? ' · cached' : ''}${asOnText || (updatedText ? ` · ${this._escape(updatedText)}` : '')}</span>
        </div>
        <button type="button" class="mb-refresh-btn" onclick="window.marketBreadth?.refresh(true)">Refresh</button>
      </div>
      <div class="mb-bar" role="img" aria-label="Advance ${adv}, Neutral ${neu}, Decline ${dec}">
        <span class="mb-bar-seg mb-bar-adv" style="width:${advPct.toFixed(2)}%"></span>
        <span class="mb-bar-seg mb-bar-neu" style="width:${neuPct.toFixed(2)}%"></span>
        <span class="mb-bar-seg mb-bar-dec" style="width:${decPct.toFixed(2)}%"></span>
      </div>
      <div class="mb-kpi-grid">
        <div class="mb-kpi mb-kpi--adv"><span>Advances</span><strong>${this._escape(this._fmtCount(adv))}</strong><small>${advPct.toFixed(1)}%</small></div>
        <div class="mb-kpi mb-kpi--dec"><span>Declines</span><strong>${this._escape(this._fmtCount(dec))}</strong><small>${decPct.toFixed(1)}%</small></div>
        <div class="mb-kpi mb-kpi--neu"><span>Unchanged</span><strong>${this._escape(this._fmtCount(neu))}</strong><small>${neuPct.toFixed(1)}%</small></div>
        <div class="mb-kpi"><span>A/D Ratio</span><strong>${this._escape(ratio)}</strong><small>${this._escape(this._fmtCount(total))} traded</small></div>
      </div>
      ${benchHtml ? `<div class="mb-benchmarks">${benchHtml}</div>` : ''}
    </div>
    <details class="mb-card mb-heatmap-details"${this._heatmapOpen ? ' open' : ''} ontoggle="window.marketBreadth?.onHeatmapToggle(this.open)">
      <summary class="mb-heatmap-summary">
        <span class="mb-title">Sectoral Heatmap</span>
        <span class="mb-meta">${summaryMeta}</span>
      </summary>
      ${heatmapHtml ? `<div class="mb-heatmap">${heatmapHtml}</div>` : '<div class="mb-empty">No sector data available.</div>'}
      ${this._renderSelectedSectorDetail()}
    </details>`;
  }
}

window.marketBreadth = new MarketBreadthView();
if (typeof window.setInterval === 'function') {
  window.marketBreadth.startPolling();
}
