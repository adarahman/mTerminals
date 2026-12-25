// ============================================================================
// technical-analysis-view.js
// Full-page Investing.com-style Technical Analysis renderer for the Equity
// segment (and reusable fallback for modal timeframe analysis).
// Renders:
//   - Timeframe selector strip with live signal verdicts per period
//   - 3 SVG semicircle gauges (Technical Indicators, Summary, Moving Averages)
//   - Summary breakdown strip
//   - 2-column grid: Technical Indicators | Moving Averages (SMA + EMA)
//   - Full-width Pivot Points matrix (Classic, Fibonacci, Camarilla, Woodie's, DeMark's)
//   - Collapsible Multi-Timeframe comparison matrix
// ============================================================================

(function () {
  const TA_TIMEFRAME_LABELS = {
    '1m': '1 Min',
    '5m': '5 Min',
    '15m': '15 Min',
    '30m': '30 Min',
    '1h': '1 Hour',
    '4h': '4 Hours',
    '1d': 'Daily',
    '1w': 'Weekly',
    '1mo': 'Monthly',
    '1y': 'Yearly',
  };

  const TA_PIVOT_ROWS = [
    { key: 'classic', label: 'Classic' },
    { key: 'fibonacci', label: 'Fibonacci' },
    { key: 'camarilla', label: 'Camarilla' },
    { key: 'woodie', label: "Woodie's" },
    { key: 'demark', label: "DeMark's" },
  ];

  const TA_SUBCONTEXT_ITEMS = [
    { key: 'summary', label: 'Summary' },
    { key: 'indicators', label: 'Indicators' },
    { key: 'ma', label: 'Moving Averages' },
    { key: 'pivots', label: 'Pivot Points' },
    { key: 'matrix', label: 'All Timeframes' },
  ];

  function _taReadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem('technicalAnalysisView.v2') || '{}') || {};
      return saved && typeof saved === 'object' ? saved : {};
    } catch (_) {
      return {};
    }
  }

  function _taWritePrefs(patch) {
    try {
      const next = { ..._taReadPrefs(), ...patch };
      localStorage.setItem('technicalAnalysisView.v2', JSON.stringify(next));
    } catch (_) {}
  }

  function _taNormalizeSubContext(key) {
    const normalized = String(key || '').trim().toLowerCase();
    return TA_SUBCONTEXT_ITEMS.some((item) => item.key === normalized) ? normalized : '';
  }

  function _taEsc(value) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(String(value ?? ''))
      : String(value ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
  }

  function _taFmt(value, digits = 2) {
    const n = Number(value);
    if (value == null || value === '' || !Number.isFinite(n)) return '—';
    return n.toLocaleString('en-IN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function _taTone(label) {
    const s = String(label || '').trim().toLowerCase();
    if (s === 'strong buy') return 'strong-buy';
    if (s === 'buy' || s === 'bullish' || s === 'oversold') return 'buy';
    if (s === 'strong sell') return 'strong-sell';
    if (s === 'sell' || s === 'bearish' || s === 'overbought') return 'sell';
    if (s === 'neutral' || s === 'mixed' || s === 'less volatility' || s === 'high volatility') return 'neutral';
    return 'unavailable';
  }

  function _taFormatAsOf(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    try {
      return new Date(n).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' IST';
    } catch (_) {
      return '';
    }
  }

  function _taSummaryFromFallback(row) {
    if (row && row.summary && row.summary.overall) return row.summary;
    const trend = String(row?.trend || '');
    const build = (label, score) => ({
      label,
      buy: score > 0 ? 1 : 0,
      neutral: score === 0 ? 1 : 0,
      sell: score < 0 ? 1 : 0,
      score,
    });
    const fallback = trend === 'Bullish'
      ? build('Buy', 0.5)
      : trend === 'Bearish'
        ? build('Sell', -0.5)
        : trend === 'Mixed'
          ? build('Neutral', 0)
          : build('Unavailable', 0);
    return { overall: fallback, indicators: fallback, movingAverages: fallback };
  }

  function _taGaugeSvg(summary, isCenter) {
    const score = Number.isFinite(Number(summary?.score))
      ? Math.max(-1, Math.min(1, Number(summary.score)))
      : 0;
    const angle = score * 72; // -72 deg (Strong Sell) .. +72 deg (Strong Buy)
    const sizeCls = isCenter ? 'ta-gauge-svg ta-gauge-svg--main' : 'ta-gauge-svg';
    const labels = isCenter
      ? `<text x="20" y="96" class="ta-gauge-tick" text-anchor="middle">Strong</text>
         <text x="20" y="106" class="ta-gauge-tick" text-anchor="middle">Sell</text>
         <text x="48" y="42" class="ta-gauge-tick" text-anchor="middle">Sell</text>
         <text x="110" y="18" class="ta-gauge-tick" text-anchor="middle">Neutral</text>
         <text x="172" y="42" class="ta-gauge-tick" text-anchor="middle">Buy</text>
         <text x="200" y="96" class="ta-gauge-tick" text-anchor="middle">Strong</text>
         <text x="200" y="106" class="ta-gauge-tick" text-anchor="middle">Buy</text>`
      : '';
    const viewBox = isCenter ? '0 8 220 110' : '0 26 220 90';
    // Semicircle centered at (110, 108) with radius 74 divided into 5 segments (36 deg each).
    return `<svg viewBox="${viewBox}" class="${sizeCls}" aria-hidden="true">
      <path d="M 36 108 A 74 74 0 0 1 50.1 64.5" class="ta-arc ta-arc--strong-sell"/>
      <path d="M 52.8 61.1 A 74 74 0 0 1 85.1 38.3" class="ta-arc ta-arc--sell"/>
      <path d="M 89.2 37.0 A 74 74 0 0 1 130.8 37.0" class="ta-arc ta-arc--neutral"/>
      <path d="M 134.9 38.3 A 74 74 0 0 1 167.2 61.1" class="ta-arc ta-arc--buy"/>
      <path d="M 169.9 64.5 A 74 74 0 0 1 184 108" class="ta-arc ta-arc--strong-buy"/>
      ${labels}
      <g class="ta-needle-group" transform="rotate(${angle.toFixed(1)} 110 108)">
        <line x1="110" y1="108" x2="110" y2="48" class="ta-needle-line"/>
      </g>
      <circle cx="110" cy="108" r="6" class="ta-needle-hub"/>
    </svg>`;
  }

  function _taGaugeCard(title, summary, isCenter) {
    const label = summary?.label || 'Unavailable';
    const tone = _taTone(label);
    const buy = Number(summary?.buy) || 0;
    const neutral = Number(summary?.neutral) || 0;
    const sell = Number(summary?.sell) || 0;
    const total = Math.max(1, buy + neutral + sell);
    const barHtml = isCenter
      ? `<div class="ta-consensus-bar" aria-hidden="true">
          <span class="ta-bar-sell" style="width:${((sell / total) * 100).toFixed(1)}%"></span>
          <span class="ta-bar-neutral" style="width:${((neutral / total) * 100).toFixed(1)}%"></span>
          <span class="ta-bar-buy" style="width:${((buy / total) * 100).toFixed(1)}%"></span>
        </div>`
      : '';
    return `<div class="ta-gauge-card${isCenter ? ' ta-gauge-card--main' : ''}">
      <div class="ta-gauge-title">${_taEsc(title)}</div>
      ${_taGaugeSvg(summary, isCenter)}
      <span class="ta-verdict-pill ta-tone-${tone}">${_taEsc(label)}</span>
      ${barHtml}
      <div class="ta-gauge-counts">
        <span class="ta-cnt-buy">Buy <b>${buy}</b></span>
        <span class="ta-cnt-neutral">Neutral <b>${neutral}</b></span>
        <span class="ta-cnt-sell">Sell <b>${sell}</b></span>
      </div>
    </div>`;
  }

  const TA_INDICATOR_PRIORITY = [
    'RSI(14)',
    'MACD(12,26)',
    'ADX(14)',
    'STOCH(9,6)',
    'ATR(14)',
    'CCI(14)',
  ];

  function _taSortIndicators(items) {
    if (!Array.isArray(items) || items.length <= 1) return items || [];
    const rank = (name) => {
      const idx = TA_INDICATOR_PRIORITY.indexOf(name);
      return idx === -1 ? TA_INDICATOR_PRIORITY.length : idx;
    };
    return items
      .map((item, index) => ({ item, index, r: rank(item?.name) }))
      .sort((a, b) => (a.r - b.r) || (a.index - b.index))
      .map((entry) => entry.item);
  }

  function _taRenderIndicatorsTable(row, summary) {
    const items = _taSortIndicators(Array.isArray(row?.indicators) ? row.indicators : []);
    const indSum = summary?.indicators || {};
    const tone = _taTone(indSum.label);
    const hasScroll = items.length > 6;
    const bodyHtml = items.length
      ? items.map((item) => {
          const itemTone = item.tone || _taTone(item.action);
          const digits = item.name === 'ROC(10)' ? 3 : 2;
          return `<tr>
            <td class="ta-name-cell">${_taEsc(item.name)}</td>
            <td class="ta-num-cell">${_taEsc(_taFmt(item.value, digits))}</td>
            <td class="ta-action-cell"><span class="ta-action-text ta-text-${itemTone}">${_taEsc(item.action)}</span></td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="3" class="ta-empty-cell">More candle history is required to compute oscillators.</td></tr>`;

    return `<section class="ta-card">
      <div class="ta-card-head">
        <div class="ta-card-title">Technical Indicators${hasScroll ? ` <span class="ta-card-hint">(${items.length} · scroll for more)</span>` : ''}</div>
        <div class="ta-card-meta">
          <span class="ta-text-${tone}"><b>${_taEsc(indSum.label || 'Unavailable')}</b></span>
          <span>Buy: <b>${indSum.buy ?? 0}</b></span>
          <span>Neutral: <b>${indSum.neutral ?? 0}</b></span>
          <span>Sell: <b>${indSum.sell ?? 0}</b></span>
        </div>
      </div>
      <div class="ta-table-wrap${hasScroll ? ' ta-table-wrap--scroll-6' : ''}">
        <table class="ta-table">
          <thead>
            <tr>
              <th>Name</th>
              <th class="ta-num-col">Value</th>
              <th class="ta-action-col">Action</th>
            </tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
    </section>`;
  }

  function _taRenderMovingAveragesTable(row, summary) {
    const items = Array.isArray(row?.movingAverages) ? row.movingAverages : [];
    const maSum = summary?.movingAverages || {};
    const tone = _taTone(maSum.label);
    const bodyHtml = items.length
      ? items.map((item) => {
          const smaTone = _taTone(item.smaAction);
          const emaTone = _taTone(item.emaAction);
          return `<tr>
            <td class="ta-name-cell">${_taEsc(item.name)}</td>
            <td class="ta-num-cell">${_taEsc(_taFmt(item.sma, 2))}</td>
            <td class="ta-action-cell"><span class="ta-action-text ta-text-${smaTone}">${_taEsc(item.smaAction || '—')}</span></td>
            <td class="ta-num-cell">${_taEsc(_taFmt(item.ema, 2))}</td>
            <td class="ta-action-cell"><span class="ta-action-text ta-text-${emaTone}">${_taEsc(item.emaAction || '—')}</span></td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="5" class="ta-empty-cell">More candle history is required to compute moving averages.</td></tr>`;

    return `<section class="ta-card">
      <div class="ta-card-head">
        <div class="ta-card-title">Moving Averages</div>
        <div class="ta-card-meta">
          <span class="ta-text-${tone}"><b>${_taEsc(maSum.label || 'Unavailable')}</b></span>
          <span>Buy: <b>${maSum.buy ?? 0}</b></span>
          <span>Neutral: <b>${maSum.neutral ?? 0}</b></span>
          <span>Sell: <b>${maSum.sell ?? 0}</b></span>
        </div>
      </div>
      <div class="ta-table-wrap">
        <table class="ta-table">
          <thead>
            <tr>
              <th>Name</th>
              <th class="ta-num-col" colspan="2">Simple</th>
              <th class="ta-num-col" colspan="2">Exponential</th>
            </tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
    </section>`;
  }

  function _taPivotCell(val, close) {
    if (val == null || !Number.isFinite(Number(val))) {
      return '<td class="ta-num-cell ta-muted">—</td>';
    }
    const n = Number(val);
    let cls = 'ta-num-cell';
    if (Number.isFinite(close) && close > 0) {
      if (Math.abs(n - close) / close < 0.004) cls += ' ta-pivot-near';
    }
    return `<td class="${cls}">${_taEsc(_taFmt(n, 2))}</td>`;
  }

  function _taRenderPivotsTable(row) {
    const pivots = row?.pivots;
    const close = Number(row?.close);
    const bodyHtml = pivots
      ? TA_PIVOT_ROWS.map(({ key, label }) => {
          const p = pivots[key] || {};
          return `<tr>
            <td class="ta-name-cell">${_taEsc(label)}</td>
            ${_taPivotCell(p.s3, close)}
            ${_taPivotCell(p.s2, close)}
            ${_taPivotCell(p.s1, close)}
            <td class="ta-num-cell ta-pivot-col">${_taEsc(_taFmt(p.pivot, 2))}</td>
            ${_taPivotCell(p.r1, close)}
            ${_taPivotCell(p.r2, close)}
            ${_taPivotCell(p.r3, close)}
          </tr>`;
        }).join('')
      : `<tr><td colspan="8" class="ta-empty-cell">At least 2 completed candles are required to compute pivot points.</td></tr>`;

    return `<section class="ta-card ta-card--full">
      <div class="ta-card-head">
        <div class="ta-card-title">Pivot Points</div>
        <div class="ta-card-meta">
          ${Number.isFinite(close) && close > 0 ? `<span class="ta-close-chip">Close: <b>${_taEsc(_taFmt(close, 2))}</b></span>` : ''}
          <span>Prior bar H/L/C</span>
        </div>
      </div>
      <div class="ta-table-wrap">
        <table class="ta-table ta-pivot-table">
          <thead>
            <tr>
              <th>Method</th>
              <th class="ta-num-col ta-sup-hdr">S3</th>
              <th class="ta-num-col ta-sup-hdr">S2</th>
              <th class="ta-num-col ta-sup-hdr">S1</th>
              <th class="ta-num-col ta-pivot-hdr">Pivot Points</th>
              <th class="ta-num-col ta-res-hdr">R1</th>
              <th class="ta-num-col ta-res-hdr">R2</th>
              <th class="ta-num-col ta-res-hdr">R3</th>
            </tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
    </section>`;
  }

  function _taRenderAllTimeframesMatrix(timeframes, selectedTf) {
    const rowsHtml = timeframes.map((row) => {
      const sum = _taSummaryFromFallback(row);
      const tone = _taTone(sum.overall?.label);
      const range = row.support20 == null ? '—' : `${_taFmt(row.support20, 2)} – ${_taFmt(row.resistance20, 2)}`;
      return `<tr class="${row.timeframe === selectedTf ? 'ta-row-active' : ''}" data-ta-tf="${_taEsc(row.timeframe)}">
        <td class="ta-name-cell">${_taEsc(TA_TIMEFRAME_LABELS[row.timeframe] || row.timeframe)}</td>
        <td><span class="ta-verdict-pill ta-verdict-pill--sm ta-tone-${tone}">${_taEsc(sum.overall?.label || 'Unavailable')}</span></td>
        <td>${_taEsc(row.trend || '—')}</td>
        <td class="ta-num-cell">${_taEsc(_taFmt(row.close, 2))}</td>
        <td class="ta-num-cell">${_taEsc(_taFmt(row.ema20, 2))} / ${_taEsc(_taFmt(row.ema50, 2))}</td>
        <td class="ta-num-cell">${_taEsc(_taFmt(row.rsi14, 2))}</td>
        <td class="ta-num-cell">${_taEsc(_taFmt(row.atr14, 2))}</td>
        <td class="ta-num-cell">${_taEsc(range)}</td>
        <td class="ta-muted">${_taEsc(row.source || '—')}</td>
      </tr>`;
    }).join('');
    return `<details class="ta-card ta-card--full ta-matrix-details">
      <summary class="ta-matrix-summary">All Timeframes Overview <span class="ta-muted">(${timeframes.length} periods)</span></summary>
      <div class="ta-table-wrap">
        <table class="ta-table ta-matrix-table">
          <thead>
            <tr>
              <th>Period</th>
              <th>Signal</th>
              <th>Trend</th>
              <th class="ta-num-col">Close</th>
              <th class="ta-num-col">EMA 20 / 50</th>
              <th class="ta-num-col">RSI 14</th>
              <th class="ta-num-col">ATR 14</th>
              <th class="ta-num-col">20-Bar Range</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </details>`;
  }

  window.renderFullTechnicalAnalysis = function (container, data, options = {}) {
    if (!container) return;
    const timeframes = Array.isArray(data?.timeframes) ? data.timeframes : [];
    if (!timeframes.length) {
      container.innerHTML = '<div class="ta-empty-state">No candle history available for technical analysis.</div>';
      return;
    }

    const saved = _taReadPrefs();
    const savedTf = saved.timeframe || '1d';
    const showSubContext = options.showSubContext !== undefined
      ? Boolean(options.showSubContext)
      : !Boolean(container.closest?.('#equity-stock-view, .market-header-grid[data-fno-home-tabs="true"]'));
    let selectedSubCtx = showSubContext && options.subContext !== undefined
      ? _taNormalizeSubContext(options.subContext)
      : '';

    let selectedTf = options.timeframe || savedTf;
    if (!timeframes.some((row) => row.timeframe === selectedTf)) {
      selectedTf = timeframes.some((row) => row.timeframe === '1d') ? '1d' : timeframes[0].timeframe;
    }

    const applySubContextToDom = (subCtx) => {
      const shell = container.querySelector?.('.ta-shell');
      if (shell && shell.dataset) {
        if (showSubContext) shell.dataset.taSubctx = subCtx;
        else delete shell.dataset.taSubctx;
      }
      if (!showSubContext) return;
      container.querySelectorAll?.('.ta-subctx-pill[data-ta-subctx-key]').forEach((btn) => {
        const active = btn.dataset.taSubctxKey === subCtx;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      if (subCtx === 'matrix') {
        const details = container.querySelector?.('.ta-matrix-details');
        if (details && details.tagName === 'DETAILS') details.open = true;
      }
    };

    const paint = (tf) => {
      const row = timeframes.find((item) => item.timeframe === tf) || timeframes[0];
      const summary = _taSummaryFromFallback(row);
      const overallTone = _taTone(summary.overall?.label);
      const maTone = _taTone(summary.movingAverages?.label);
      const indTone = _taTone(summary.indicators?.label);
      const asOfText = _taFormatAsOf(row.asOf);
      const tfButtonsHtml = timeframes.map((item) => {
        const s = _taSummaryFromFallback(item);
        const label = s.overall?.label || 'Unavailable';
        const tone = _taTone(label);
        const active = item.timeframe === row.timeframe;
        return `<button type="button" class="ta-tf-btn${active ? ' active' : ''}" data-ta-select-tf="${_taEsc(item.timeframe)}" aria-pressed="${active}">
          <span class="ta-tf-name">${_taEsc(TA_TIMEFRAME_LABELS[item.timeframe] || item.timeframe)}</span>
          <span class="ta-tf-signal ta-text-${tone}">${_taEsc(label)}</span>
        </button>`;
      }).join('');
      const subContextStripHtml = showSubContext
        ? `<div class="ta-subctx-strip" role="group" aria-label="Technical analysis section">${TA_SUBCONTEXT_ITEMS.map((item) => {
            const active = item.key === selectedSubCtx;
            return `<button type="button" class="ta-subctx-pill${active ? ' active' : ''}" data-ta-subctx-key="${_taEsc(item.key)}" aria-pressed="${active}">${_taEsc(item.label)}</button>`;
          }).join('')}</div>`
        : '';

      container.innerHTML = `<div class="ta-shell"${showSubContext ? ` data-ta-subctx="${_taEsc(selectedSubCtx)}"` : ''}>
        <div class="ta-tf-strip" role="group" aria-label="Technical analysis timeframe">${tfButtonsHtml}</div>
        ${subContextStripHtml}
        <div class="ta-meta-strip">
          <span>Period: <b>${_taEsc(TA_TIMEFRAME_LABELS[row.timeframe] || row.timeframe)}</b></span>
          ${row.close != null ? `<span>Close: <b>${_taEsc(_taFmt(row.close, 2))}</b></span>` : ''}
          ${row.count ? `<span>Bars: <b>${row.count}</b></span>` : ''}
          ${asOfText ? `<span>Updated: <b>${_taEsc(asOfText)}</b></span>` : ''}
          ${row.source ? `<span>Source: <b>${_taEsc(row.source)}</b></span>` : ''}
        </div>
        <div class="ta-gauges-grid">
          ${_taGaugeCard('Technical Indicators', summary.indicators, false)}
          ${_taGaugeCard('Summary', summary.overall, true)}
          ${_taGaugeCard('Moving Averages', summary.movingAverages, false)}
          <div class="ta-summary-strip">
            <div class="ta-summary-overall">Summary: <span class="ta-text-${overallTone}"><b>${_taEsc(summary.overall?.label || 'Unavailable')}</b></span></div>
            <div class="ta-summary-row">
              <div class="ta-summary-row-head">
                <span class="ta-summary-label">Moving Averages:</span>
                <span class="ta-text-${maTone}"><b>${_taEsc(summary.movingAverages?.label || 'Unavailable')}</b></span>
              </div>
              <div class="ta-summary-stats">
                <span class="ta-summary-stat">Buy: <b>(${summary.movingAverages?.buy ?? 0})</b></span>
                <span class="ta-summary-stat">Neutral: <b>(${summary.movingAverages?.neutral ?? 0})</b></span>
                <span class="ta-summary-stat">Sell: <b>(${summary.movingAverages?.sell ?? 0})</b></span>
              </div>
            </div>
            <div class="ta-summary-row">
              <div class="ta-summary-row-head">
                <span class="ta-summary-label">Technical Indicators:</span>
                <span class="ta-text-${indTone}"><b>${_taEsc(summary.indicators?.label || 'Unavailable')}</b></span>
              </div>
              <div class="ta-summary-stats">
                <span class="ta-summary-stat">Buy: <b>(${summary.indicators?.buy ?? 0})</b></span>
                <span class="ta-summary-stat">Neutral: <b>(${summary.indicators?.neutral ?? 0})</b></span>
                <span class="ta-summary-stat">Sell: <b>(${summary.indicators?.sell ?? 0})</b></span>
              </div>
            </div>
            ${data.note ? `<p class="ta-footnote">${_taEsc(data.note)}</p>` : ''}
          </div>
        </div>
        <div class="ta-detail-grid">
          ${_taRenderIndicatorsTable(row, summary)}
          ${_taRenderMovingAveragesTable(row, summary)}
        </div>
        ${_taRenderPivotsTable(row)}
        ${_taRenderAllTimeframesMatrix(timeframes, row.timeframe)}
      </div>`;

      if (showSubContext) {
        applySubContextToDom(selectedSubCtx);
      } else {
        const grid = container.closest?.('.market-header-grid[data-fno-home-tabs="true"]');
        const activeSubContext = grid?.dataset?.eqsSubctx || grid?.dataset?.fnoSubctx || '';
        window.equityStockView?._applyTechnicalSubContext?.(grid, activeSubContext);
      }

      container.querySelectorAll('[data-ta-select-tf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextTf = btn.dataset.taSelectTf;
          _taWritePrefs({ timeframe: nextTf });
          paint(nextTf);
        });
      });
      container.querySelectorAll('[data-ta-tf]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const nextTf = tr.dataset.taTf;
          _taWritePrefs({ timeframe: nextTf });
          paint(nextTf);
        });
      });
      container.querySelectorAll('[data-ta-subctx-key]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = _taNormalizeSubContext(btn.dataset.taSubctxKey);
          if (!key) return;
          selectedSubCtx = selectedSubCtx === key ? '' : key;
          applySubContextToDom(selectedSubCtx);
        });
      });
    };

    paint(selectedTf);
  };
})();
