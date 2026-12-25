// ============================================================================
// equity-financials-view.js
// Simplified dark-theme Financials tab for the Equity segment.
// Fetches GET /api/equity/financials?symbol=<SYM> on demand and renders:
//   1. Key Ratios (8-card grid + compact Margins/Valuation strip)
//   2. Statements Highlights (Annual / Quarterly toggle — Income, Balance, Cash Flow in ₹ Cr)
//   3. 2-column bottom row: Dividends (SVG donut + recent ex-dates) | Earnings (SVG bar chart + Shareholding)
// ============================================================================

class EquityFinancialsView {
  constructor() {
    this.period = 'annual';
    this.cache = new Map();
    this.loadingSymbol = null;
    this.lastSymbol = null;
    this.lastError = '';
    this.lastContainerId = 'eqs-financials-slot';
  }

  _esc(v) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(String(v ?? ''))
      : String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
  }

  _fmtNum(v, d = 2) {
    const n = Number(v);
    if (v == null || v === '' || !Number.isFinite(n)) return '—';
    return n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  _fmtCr(v, d = 0, compact = false) {
    const n = Number(v);
    if (v == null || v === '' || !Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const sign = n < 0 ? '−' : '';
    if (compact && abs >= 1e5) return `${sign}${(abs / 1e5).toFixed(2)} L`;
    return `${sign}${abs.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  }

  _fmtPct(v) {
    const n = Number(v);
    if (v == null || v === '' || !Number.isFinite(n)) return '—';
    return `${n.toFixed(2)}%`;
  }

  async load(symbol, force = false, targetEl = null) {
    const slot = targetEl || document.getElementById(this.lastContainerId || 'eqs-financials-slot') || document.getElementById('eqs-financials-slot');
    if (!slot) return;
    if (slot.id) this.lastContainerId = slot.id;
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return;
    if (!force && this.cache.has(sym)) {
      this.lastSymbol = sym;
      this.lastError = '';
      this.render(slot, this.cache.get(sym));
      return;
    }
    this.lastSymbol = sym;
    this.loadingSymbol = sym;
    this.lastError = '';
    slot.innerHTML = `<div class="eqf-loading">Loading financials for <b>${this._esc(sym)}</b>…</div>`;
    try {
      const resp = await fetch(`/api/equity/financials?symbol=${encodeURIComponent(sym)}`, { cache: 'no-store' });
      const data = await resp.json();
      if (this.loadingSymbol !== sym) return;
      if (!resp.ok) {
        throw new Error(data?.error || `Financials unavailable for ${sym}.`);
      }
      this.cache.set(sym, data);
      const activeSlot = document.getElementById(this.lastContainerId || 'eqs-financials-slot') || slot;
      this.render(activeSlot, data);
    } catch (err) {
      if (this.loadingSymbol !== sym) return;
      this.lastError = err?.message || `Unable to load financials for ${sym}.`;
      const activeSlot = document.getElementById(this.lastContainerId || 'eqs-financials-slot') || slot;
      activeSlot.innerHTML = `<div class="eqf-error">${this._esc(this.lastError)} <button type="button" class="eqs-btn" onclick="window.equityFinancialsView?.load('${this._esc(sym)}', true)">Retry</button></div>`;
    } finally {
      if (this.loadingSymbol === sym) this.loadingSymbol = null;
    }
  }

  setPeriod(period) {
    const next = period === 'quarterly' ? 'quarterly' : 'annual';
    if (this.period === next) return;
    this.period = next;
    const slot = document.getElementById(this.lastContainerId || 'eqs-financials-slot') || document.getElementById('eqs-financials-slot');
    if (slot && this.lastSymbol && this.cache.has(this.lastSymbol)) {
      this.render(slot, this.cache.get(this.lastSymbol));
    }
  }

  _yoyPct(values) {
    if (!Array.isArray(values) || values.length < 2) return null;
    const cur = Number(values[values.length - 1]);
    const prev = Number(values[values.length - 2]);
    if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
    return ((cur - prev) / Math.abs(prev)) * 100;
  }

  _renderStatementSection(title, rows, colCount) {
    if (!Array.isArray(rows) || !rows.length) return '';
    const headerRow = `<tr class="eqf-group-row"><td colspan="${colCount + 2}">${this._esc(title)}</td></tr>`;
    const bodyRows = rows.map((row) => {
      const vals = Array.isArray(row.values) ? row.values : [];
      const cells = vals.map((v) => {
        const n = Number(v);
        const cls = v != null && Number.isFinite(n) && n < 0 ? 'eqf-num eqf-neg' : 'eqf-num';
        return `<td class="${cls}">${this._esc(this._fmtCr(v, 0))}</td>`;
      }).join('');
      const chg = this._yoyPct(vals);
      const chgHtml = chg == null
        ? '<td class="eqf-num eqf-muted">—</td>'
        : `<td class="eqf-num ${chg >= 0 ? 'eqf-pos' : 'eqf-neg'}">${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%</td>`;
      return `<tr><td class="eqf-row-label">${this._esc(row.label)}</td>${cells}${chgHtml}</tr>`;
    }).join('');
    return headerRow + bodyRows;
  }

  _renderDonut(payoutPct) {
    const pct = Number.isFinite(Number(payoutPct)) ? Math.max(0, Math.min(100, Number(payoutPct))) : 0;
    const r = 34;
    const circ = 2 * Math.PI * r;
    const dash = (pct / 100) * circ;
    return `<svg viewBox="0 0 88 88" class="eqf-donut" aria-hidden="true">
      <circle cx="44" cy="44" r="${r}" class="eqf-donut-track"/>
      <circle cx="44" cy="44" r="${r}" class="eqf-donut-fill"
        stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}"
        transform="rotate(-90 44 44)"/>
      <text x="44" y="48" text-anchor="middle" class="eqf-donut-text">${pct > 0 ? `${pct.toFixed(1)}%` : '—'}</text>
    </svg>`;
  }

  _renderEarningsChart(earnings) {
    const items = (Array.isArray(earnings) ? earnings : []).filter((x) => x.revenue != null || x.netIncome != null);
    if (!items.length) return '<div class="eqf-empty">No recent earnings data available.</div>';
    const maxRev = Math.max(1, ...items.map((x) => Math.max(0, Number(x.revenue) || 0)));
    const maxNi = Math.max(1, ...items.map((x) => Math.max(0, Math.abs(Number(x.netIncome) || 0))));
    const w = 440;
    const h = 152;
    const padX = 24;
    const baseY = 122;
    const usableH = 98;
    const slotW = (w - padX * 2) / items.length;
    const barW = Math.min(26, slotW * 0.34);

    const barsSvg = items.map((item, idx) => {
      const cx = padX + slotW * idx + slotW / 2;
      const rev = Math.max(0, Number(item.revenue) || 0);
      const ni = Number(item.netIncome) || 0;
      const revH = (rev / maxRev) * usableH;
      const niH = (Math.abs(ni) / maxNi) * (usableH * 0.85);
      const niColor = ni >= 0 ? '#22c55e' : '#ef4444';
      return `<g>
        <rect x="${(cx - barW - 2).toFixed(1)}" y="${(baseY - revH).toFixed(1)}" width="${barW.toFixed(1)}" height="${revH.toFixed(1)}" rx="3" class="eqf-bar-rev">
          <title>${this._esc(item.period)} Revenue: ₹${this._esc(this._fmtCr(rev, 0))} Cr</title>
        </rect>
        <rect x="${(cx + 2).toFixed(1)}" y="${(baseY - niH).toFixed(1)}" width="${barW.toFixed(1)}" height="${niH.toFixed(1)}" rx="3" fill="${niColor}" opacity="0.88">
          <title>${this._esc(item.period)} Net Income: ₹${this._esc(this._fmtCr(ni, 0))} Cr</title>
        </rect>
        <text x="${cx.toFixed(1)}" y="140" text-anchor="middle" class="eqf-chart-lbl">${this._esc(item.period)}</text>
      </g>`;
    }).join('');

    return `<svg viewBox="0 0 ${w} ${h}" class="eqf-chart-svg" role="img" aria-label="Revenue and net income bar chart">
      <line x1="${padX}" y1="${baseY}" x2="${w - padX}" y2="${baseY}" class="eqf-chart-axis"/>
      ${barsSvg}
    </svg>`;
  }

  render(container, data) {
    if (!container || !data) return;
    const r = data.ratios || {};
    const stmt = this.period === 'quarterly' ? (data.quarterly || {}) : (data.annual || {});
    const periods = Array.isArray(stmt.periods) ? stmt.periods : [];
    const div = data.dividends || {};
    const sh = data.shareholding || null;

    const kpiCards = [
      { label: 'P/E Ratio', value: r.pe != null ? this._fmtNum(r.pe, 2) : '—' },
      { label: 'Price / Book', value: r.priceToBook != null ? this._fmtNum(r.priceToBook, 2) : '—' },
      { label: 'Debt / Equity', value: r.debtToEquity != null ? `${this._fmtNum(r.debtToEquity, 1)}%` : '—' },
      { label: 'ROE', value: r.roe != null ? this._fmtPct(r.roe) : '—' },
      { label: 'Dividend Yield', value: r.dividendYield != null ? this._fmtPct(r.dividendYield) : '—' },
      { label: 'EBITDA', value: r.ebitda != null ? `₹${this._fmtCr(r.ebitda, 0)} Cr` : '—' },
      { label: 'EPS (TTM)', value: r.eps != null ? `₹${this._fmtNum(r.eps, 2)}` : '—', sub: r.forwardEps != null ? `Fwd: ₹${this._fmtNum(r.forwardEps, 2)}` : '' },
      { label: 'Current Ratio', value: r.currentRatio != null ? this._fmtNum(r.currentRatio, 2) : '—' },
    ];

    const hasBidAsk = Number(r.bid) > 0 && Number(r.ask) > 0;
    const marginsHtml = [
      r.grossMargin != null ? `<span>Gross Margin <b>${this._fmtPct(r.grossMargin)}</b></span>` : '',
      r.operatingMargin != null ? `<span>Op Margin <b>${this._fmtPct(r.operatingMargin)}</b></span>` : '',
      r.netMargin != null ? `<span>Net Margin <b>${this._fmtPct(r.netMargin)}</b></span>` : '',
      r.roa != null ? `<span>ROA <b>${this._fmtPct(r.roa)}</b></span>` : '',
      r.evToEbitda != null ? `<span>EV/EBITDA <b>${this._fmtNum(r.evToEbitda, 1)}</b></span>` : '',
      r.beta != null ? `<span>Beta <b>${this._fmtNum(r.beta, 2)}</b></span>` : '',
      r.bookValue != null ? `<span>Book Value/Sh <b>₹${this._fmtNum(r.bookValue, 2)}</b></span>` : '',
      r.sharesOutstanding != null ? `<span>Shares Out <b>${this._fmtCr(r.sharesOutstanding, 1)} Cr</b></span>` : '',
      r.avgVolume != null ? `<span>Avg Vol (3m) <b>${Number(r.avgVolume) >= 1e7 ? `${this._fmtNum(Number(r.avgVolume) / 1e7, 2)} Cr` : Number(r.avgVolume) >= 1e5 ? `${this._fmtNum(Number(r.avgVolume) / 1e5, 2)} L` : Math.round(Number(r.avgVolume)).toLocaleString('en-IN')}</b></span>` : '',
      r.oneYearChange != null ? `<span>1Y Change <b class="${r.oneYearChange >= 0 ? 'eqf-pos' : 'eqf-neg'}">${r.oneYearChange >= 0 ? '+' : ''}${this._fmtPct(r.oneYearChange)}</b></span>` : '',
      hasBidAsk ? `<span>Bid/Ask <b>₹${this._fmtNum(r.bid, 2)} / ₹${this._fmtNum(r.ask, 2)}</b></span>` : '',
      r.targetPrice != null ? `<span>Analyst Target <b>₹${this._fmtNum(r.targetPrice, 2)}</b></span>` : '',
    ].filter(Boolean).join('');

    const periodHeaders = periods.map((p) => `<th class="eqf-num">${this._esc(p)}</th>`).join('');
    const stmtBody = periods.length
      ? (
          this._renderStatementSection('Income Statement', stmt.income, periods.length)
          + this._renderStatementSection('Balance Sheet', stmt.balance, periods.length)
          + this._renderStatementSection('Cash Flow', stmt.cashflow, periods.length)
        )
      : `<tr><td colspan="2" class="eqf-empty">Financial statement rows unavailable for this symbol.</td></tr>`;

    const recentDivsHtml = Array.isArray(div.recent) && div.recent.length
      ? `<div class="eqf-div-history">${div.recent.slice(0, 4).map((d) => (
          `<div class="eqf-div-item"><span>${this._esc(d.exDate)}</span><span class="eqf-muted">${this._esc(d.purpose)}</span></div>`
        )).join('')}</div>`
      : '';

    const shHtml = sh
      ? `<div class="eqf-sh-wrap">
          <div class="eqf-sh-head"><span>Shareholding (${this._esc(sh.asOf)})</span><span>Promoter <b>${this._fmtPct(sh.promoter)}</b> · Public <b>${this._fmtPct(sh.public)}</b></span></div>
          <div class="eqf-sh-bar">
            <span class="eqf-sh-prom" style="width:${Math.max(0, Math.min(100, Number(sh.promoter) || 0)).toFixed(1)}%"></span>
            <span class="eqf-sh-pub" style="width:${Math.max(0, Math.min(100, Number(sh.public) || 0)).toFixed(1)}%"></span>
          </div>
        </div>`
      : '';

    container.innerHTML = `<div class="eqf-shell">
      <section class="eqf-card">
        <div class="eqf-card-head">
          <span class="eqf-card-title">${this._esc(data.symbol)} Key Ratios</span>
          <span class="eqf-meta">${data.stale ? 'Cached · ' : ''}${this._esc(data.asOf || '')} <button type="button" class="eqs-btn" onclick="window.equityFinancialsView?.load('${this._esc(data.symbol)}', true)">Refresh</button></span>
        </div>
        <div class="eqf-kpi-grid">
          ${kpiCards.map((k) => `<div class="eqf-kpi"><span>${this._esc(k.label)}</span><strong>${this._esc(k.value)}</strong>${k.sub ? `<small>${this._esc(k.sub)}</small>` : ''}</div>`).join('')}
        </div>
        ${marginsHtml ? `<div class="eqf-margin-strip">${marginsHtml}</div>` : ''}
      </section>

      <section class="eqf-card">
        <div class="eqf-card-head">
          <div>
            <span class="eqf-card-title">Statements Highlights</span>
            <span class="eqf-unit">in ₹ Cr</span>
          </div>
          <div class="eqf-toggle" role="group" aria-label="Statement period">
            <button type="button" class="${this.period === 'annual' ? 'active' : ''}" onclick="window.equityFinancialsView?.setPeriod('annual')">Annual</button>
            <button type="button" class="${this.period === 'quarterly' ? 'active' : ''}" onclick="window.equityFinancialsView?.setPeriod('quarterly')">Quarterly</button>
          </div>
        </div>
        <div class="eqf-table-wrap">
          <table class="eqf-table">
            <thead>
              <tr>
                <th>Metric</th>
                ${periodHeaders}
                <th class="eqf-num">${this.period === 'quarterly' ? 'QoQ' : 'YoY'}</th>
              </tr>
            </thead>
            <tbody>${stmtBody}</tbody>
          </table>
        </div>
      </section>

      <div class="eqf-bottom-grid">
        <section class="eqf-card">
          <div class="eqf-card-head">
            <span class="eqf-card-title">Dividends</span>
            ${div.exDate ? `<span class="eqf-meta">Last Ex-Date: <b>${this._esc(div.exDate)}</b></span>` : ''}
          </div>
          <div class="eqf-div-main">
            ${this._renderDonut(div.payoutRatio)}
            <div class="eqf-div-stats">
              <div><span>Dividend Yield</span><strong>${this._fmtPct(div.dividendYield)}</strong></div>
              <div><span>Annual Rate</span><strong>${div.annualRate != null ? `₹${this._fmtNum(div.annualRate, 2)}` : '—'}</strong></div>
              <div><span>Payout Ratio</span><strong>${this._fmtPct(div.payoutRatio)}</strong></div>
              <div><span>EPS (TTM)</span><strong>${r.eps != null ? `₹${this._fmtNum(r.eps, 2)}` : '—'}</strong></div>
            </div>
          </div>
          ${recentDivsHtml}
        </section>

        <section class="eqf-card">
          <div class="eqf-card-head">
            <span class="eqf-card-title">Earnings &amp; Revenue</span>
            <div class="eqf-legend">
              ${r.nextEarningsDate ? `<span class="eqf-meta">Next: <b>${this._esc(r.nextEarningsDate)}</b></span>` : ''}
              <span><i class="eqf-dot-rev"></i>Revenue</span>
              <span><i class="eqf-dot-ni"></i>Net Income</span>
            </div>
          </div>
          ${this._renderEarningsChart(data.earnings)}
          <div class="eqf-growth-strip">
            <span>Revenue Growth (YoY): <b class="${(Number(r.revenueGrowth) || 0) >= 0 ? 'eqf-pos' : 'eqf-neg'}">${r.revenueGrowth != null ? `${r.revenueGrowth >= 0 ? '+' : ''}${this._fmtPct(r.revenueGrowth)}` : '—'}</b></span>
            <span>Earnings Growth (YoY): <b class="${(Number(r.earningsGrowth) || 0) >= 0 ? 'eqf-pos' : 'eqf-neg'}">${r.earningsGrowth != null ? `${r.earningsGrowth >= 0 ? '+' : ''}${this._fmtPct(r.earningsGrowth)}` : '—'}</b></span>
          </div>
          ${shHtml}
        </section>
      </div>
    </div>`;
    const contextHost = container.closest?.('#equity-stock-view, .market-header-grid[data-fno-home-tabs="true"]');
    const activeSubContext = contextHost?.dataset?.eqsSubctx || contextHost?.dataset?.fnoSubctx || '';
    window.equityStockView?._applyFinancialsSubContext?.(contextHost, activeSubContext);
  }
}

window.equityFinancialsView = new EquityFinancialsView();
