// ============================================================
// backtest-view.js
// Closes the loop on iterating on decision_engine.py's thresholds —
// previously the only way to see backtest/replay.py's output was its own
// `if __name__ == "__main__"` block, printed to a terminal. This is the
// dashboard-side view: a form for the same gating knobs
// decision/auto_executor.py reads live (min confidence, cooldown, daily
// cap, qty lots, optional account-guard simulation) plus an optional
// date range, a "Run backtest" button that calls the server's
// /api/backtest (ws_server_live.py's backtest_handler, wrapping
// backtest/replay.py's run_backtest() against captured decision history
// — see backtest/snapshot_logger.py), and a results view: summary stats,
// a cumulative-P&L equity curve, and the full trade list.
//
// Self-mounted, same pattern as algo-status.js's algoMountPanel() /
// paper-trading.js's ptMountPanel() — one JS file builds its own DOM on
// DOMContentLoaded, no changes needed to DashboardPro.html beyond the
// script/style <link> tags and one nav-rail toggle button. Uses the
// shared .u-modal-overlay (theme.css) rather than algo-panel's small
// slide-out — this view has a form + chart + table, it needs real
// screen space, not a 340px sidebar.
//
// Pure client-side rendering: fetches JSON from /api/backtest and builds
// markup from it. No websocket involvement — a backtest run is an
// explicit, on-demand request, not live tick data.
// ============================================================

function btMountModal(){
  if($i('backtest-modal')) return; // already mounted (e.g. bfcache reload)

  const overlay = document.createElement('div');
  overlay.id = 'backtest-modal';
  overlay.className = 'u-modal-overlay';
  overlay.innerHTML = `
    <div class="bt-panel bt-panel--wide">
      <div class="bt-bar">
        <div class="bt-bar-left">
          <span class="bt-title" id="bt-modal-title">📈 Backtest &amp; Chain Replay</span>
          <div class="bt-tabs" role="tablist" aria-label="Backtest and Chain Replay modes">
            <button type="button" class="bt-tab is-active" data-bt-tab="backtest" role="tab" aria-selected="true" onclick="btSwitchTab('backtest')">Decision Backtest</button>
            <button type="button" class="bt-tab" data-bt-tab="replay" role="tab" aria-selected="false" onclick="btSwitchTab('replay')">Chain Replay</button>
          </div>
        </div>
        <button type="button" class="bt-close" onclick="toggleBacktestModal(false)" aria-label="Close backtest">✕</button>
      </div>
      <div class="bt-body">
        <div id="bt-backtest-pane">
          <div class="bt-form" id="bt-form"></div>
          <div class="bt-results" id="bt-results">
            <div class="bt-empty">Set your parameters above and run a backtest to see results here.</div>
          </div>
        </div>
        <div id="bt-replay-pane" hidden>
          <div class="bt-form" id="cr-form"></div>
          <div class="bt-results" id="cr-results">
            <div class="bt-empty">Load captured snapshots to scrub or play back historical OI, IV, Greeks, and Max Pain.</div>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  // Click on the dark backdrop (not the panel itself) closes it — same
  // affordance as every other overlay-based modal.
  overlay.addEventListener('click', (e) => { if(e.target === overlay) toggleBacktestModal(false); });

  btRenderForm();
  crRenderForm();
}

// Rebuilt fresh every time the modal opens (not just once at mount) so
// the symbol field can default to whatever the dashboard's currently
// showing — a user backtesting BANKNIFTY after switching symbols
// shouldn't have to remember to change a stale NIFTY default.
function btRenderForm(){
  const form = $i('bt-form');
  if(!form) return;
  const currentSymbol = (AppState.wsState && AppState.wsState.symbol) || 'NIFTY';
  form.innerHTML = `
    <div class="bt-field">
      <label>Symbol</label>
      <input id="bt-symbol" type="text" value="${ptEscAttr(currentSymbol)}" />
    </div>
    <div class="bt-field">
      <label>Start date</label>
      <input id="bt-start" type="date" />
    </div>
    <div class="bt-field">
      <label>End date</label>
      <input id="bt-end" type="date" />
    </div>
    <div class="bt-field">
      <label>Min confidence</label>
      <input id="bt-min-confidence" type="number" min="0" max="100" value="40" />
    </div>
    <div class="bt-field">
      <label>Cooldown (sec)</label>
      <input id="bt-cooldown" type="number" min="0" value="300" />
    </div>
    <div class="bt-field">
      <label>Max trades/day</label>
      <input id="bt-max-trades" type="number" min="1" value="10" />
    </div>
    <div class="bt-field">
      <label>Qty (lots)</label>
      <input id="bt-qty-lots" type="number" min="1" value="1" />
    </div>
    <div class="bt-field bt-field-checkbox">
      <label><input id="bt-use-guard" type="checkbox" /> Simulate account guard</label>
    </div>
    <div class="bt-field bt-field-checkbox" title="Replay captured setups even when executeRecommended was false due to an unfilled live risk plan">
      <label><input id="bt-override-exec" type="checkbox" /> Ignore risk-plan gate</label>
    </div>
    <div class="bt-field bt-field-checkbox" title="Simulate multi-leg spread setups (SPREAD_BULL / SPREAD_BEAR) alongside single-leg AutoExecutor trades">
      <label><input id="bt-include-spreads" type="checkbox" /> Include spreads</label>
    </div>
    <div class="bt-field bt-field-run">
      <button id="bt-run-btn" onclick="btRunBacktest()">Run backtest</button>
    </div>
  `;
}

function _btParamsFromForm(){
  const val = id => { const el = $i(id); return el ? el.value : ''; };
  const params = new URLSearchParams();
  params.set('symbol', (val('bt-symbol') || 'NIFTY').trim().toUpperCase());
  if(val('bt-start')) params.set('start', val('bt-start'));
  if(val('bt-end')) params.set('end', val('bt-end'));
  params.set('minConfidence', val('bt-min-confidence') || '40');
  params.set('cooldownSeconds', val('bt-cooldown') || '300');
  params.set('maxTradesPerSymbolPerDay', val('bt-max-trades') || '10');
  params.set('qtyLots', val('bt-qty-lots') || '1');
  params.set('useAccountGuard', $i('bt-use-guard') && $i('bt-use-guard').checked ? 'true' : 'false');
  params.set('overrideExecuteRecommended', $i('bt-override-exec') && $i('bt-override-exec').checked ? 'true' : 'false');
  params.set('includeSpreads', $i('bt-include-spreads') && $i('bt-include-spreads').checked ? 'true' : 'false');
  return params;
}

async function btRunBacktest(){
  const resultsEl = $i('bt-results');
  const runBtn = $i('bt-run-btn');
  if(!resultsEl) return;

  const params = _btParamsFromForm();
  resultsEl.innerHTML = '<div class="bt-loading">Running backtest — replaying decision history through AutoExecutor…</div>';
  if(runBtn){ runBtn.disabled = true; runBtn.textContent = 'Running…'; }

  try{
    const resp = await fetch('/api/backtest?' + params.toString());
    const data = await resp.json();
    if(!resp.ok){
      resultsEl.innerHTML = `<div class="bt-error">⚠ ${ptEscAttr(data.error || ('HTTP ' + resp.status))}</div>`;
      return;
    }
    btRenderResults(data);
  } catch(e){
    resultsEl.innerHTML = `<div class="bt-error">⚠ Request failed: ${ptEscAttr(String(e && e.message || e))}</div>`;
  } finally {
    if(runBtn){ runBtn.disabled = false; runBtn.textContent = 'Run backtest'; }
  }
}
window.btRunBacktest = btRunBacktest;

function _btFmtRupees(n){
  if(n == null || Number.isNaN(n)) return '—';
  const sign = n < 0 ? '−' : '';
  return sign + '₹' + Math.abs(n).toLocaleString('en-IN', {maximumFractionDigits: 0});
}

function btRenderResults(data){
  const resultsEl = $i('bt-results');
  if(!resultsEl) return;

  const s = data.summary || {};
  const m = data.metadata || {};
  const pnlCls = (s.total_pnl || 0) < 0 ? 'bt-neg' : 'bt-pos';
  const coverage = m.dataStart && m.dataEnd
    ? `${ptEscAttr(m.dataStart)} → ${ptEscAttr(m.dataEnd)}`
    : 'No captured snapshots in the requested range';
  const assumptionsHtml = `
    <div class="bt-empty" style="text-align:left;margin-bottom:10px;">
      <strong>Coverage:</strong> ${coverage} · ${m.snapshotCount ?? 0} decision snapshots.<br>
      <strong>Fill model:</strong> ${ptEscAttr(m.entryFillModel || 'not reported')}; exits use ${ptEscAttr(m.exitFillModel || 'not reported')}.<br>
      <strong>P&amp;L basis:</strong> ${ptEscAttr(m.pnlBasis || 'gross')} — transaction costs ${m.transactionCostsIncluded ? 'included' : 'excluded'}; slippage ${m.slippageIncluded ? 'included' : 'excluded'}.<br>
      <strong>Scope:</strong> replays captured decisions; it does not recompute historical Decision Engine scoring. Session ${ptEscAttr(m.marketSession || 'not reported')}.
    </div>`;

  if(!s.num_trades){
    const diag = m.diagnostics || {};
    const parts = [];
    if(diag.waitSignals) parts.push(`${diag.waitSignals} WAIT`);
    if(diag.multiLegSkippedSignals) parts.push(`${diag.multiLegSkippedSignals} multi-leg spread(s) skipped by single-leg AutoExecutor`);
    if(diag.blockedByRiskPlanSignals) parts.push(`${diag.blockedByRiskPlanSignals} blocked by incomplete live risk plan (executeRecommended=false)`);
    if(diag.conflictSignals) parts.push(`${diag.conflictSignals} conflicted`);
    if(diag.lowConfidenceSignals) parts.push(`${diag.lowConfidenceSignals} below min confidence`);
    const canReplayWithRelaxed = (diag.blockedByRiskPlanSignals > 0 || diag.multiLegSkippedSignals > 0)
      && (!($i('bt-override-exec')?.checked) || !($i('bt-include-spreads')?.checked));
    const relaxedBtn = canReplayWithRelaxed
      ? `<div style="margin-top:8px;"><button type="button" onclick="btReplayWithSpreadsAndOverride()" style="padding:5px 10px;border-radius:5px;border:1px solid var(--border);background:var(--accent,#3b82f6);color:#fff;font-size:12px;font-weight:600;cursor:pointer;">Replay ignoring risk-plan gate &amp; including spreads</button></div>`
      : '';
    resultsEl.innerHTML = assumptionsHtml + `
      <div class="bt-empty">
        No trades in this range/threshold combination.
        ${parts.length ? `<div style="margin-top:6px;opacity:.85;">In-session breakdown: ${ptEscAttr(parts.join(' · '))}.</div>` : ''}
        ${s.unpriced_signals ? `<div style="margin-top:6px;">${s.unpriced_signals} signal(s) cleared AutoExecutor's gates but had no LTP data to fill against — try a wider date range or check backtest/snapshot_logger.py's captured history for this symbol.</div>` : ''}
        ${relaxedBtn}
      </div>
    `;
    return;
  }

  const summaryHtml = `
    <div class="bt-summary">
      <div class="bt-stat"><span class="bt-stat-label">Trades</span><span class="bt-stat-value">${s.num_trades}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Total P&amp;L</span><span class="bt-stat-value ${pnlCls}">${_btFmtRupees(s.total_pnl)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Win rate</span><span class="bt-stat-value">${s.win_rate != null ? Math.round(s.win_rate * 100) + '%' : '—'}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Avg P&amp;L / trade</span><span class="bt-stat-value">${_btFmtRupees(s.avg_pnl)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Max drawdown</span><span class="bt-stat-value bt-neg">${_btFmtRupees(s.max_drawdown)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Unpriced signals</span><span class="bt-stat-value">${s.unpriced_signals ?? 0}</span></div>
    </div>
  `;

  resultsEl.innerHTML = assumptionsHtml + summaryHtml
    + `<div class="bt-section-title">Equity curve</div>`
    + `<div id="bt-equity-curve">${_btBuildEquityCurveSvg(data.equityCurve || [])}</div>`
    + `<div class="bt-section-title">Trades (${(data.trades || []).length})</div>`
    + `<div id="bt-trades-table">${_btBuildTradesTable(data.trades || [])}</div>`;
}

function btReplayWithSpreadsAndOverride(){
  const ov = $i('bt-override-exec');
  const sp = $i('bt-include-spreads');
  if(ov) ov.checked = true;
  if(sp) sp.checked = true;
  btRunBacktest();
}
window.btReplayWithSpreadsAndOverride = btReplayWithSpreadsAndOverride;

// Deliberately hand-rolled SVG (no chart library dependency, matching
// this codebase's other inline-SVG views) — just a polyline over
// {seq, cumPnl} points, since a backtest's equity curve is exactly that:
// one point per closed trade, in execution order, nothing more.
function _btBuildEquityCurveSvg(points){
  if(!points.length){
    return '<div class="bt-empty">No closed trades to plot.</div>';
  }
  const W = 760, H = 200, PAD = 28;
  const values = points.map(p => p.cumPnl);
  const minV = Math.min(0, ...values);
  const maxV = Math.max(0, ...values);
  const span = (maxV - minV) || 1;

  const xAt = i => points.length === 1
    ? W / 2
    : PAD + (i / (points.length - 1)) * (W - 2 * PAD);
  const yAt = v => H - PAD - ((v - minV) / span) * (H - 2 * PAD);

  const coords = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.cumPnl).toFixed(1)}`);
  const zeroY = yAt(0).toFixed(1);
  const finalCls = values[values.length - 1] < 0 ? 'bt-equity-neg' : 'bt-equity-pos';

  // Area fill under the line, closed back down to the zero line rather
  // than the chart's bottom edge — makes drawdowns below zero visually
  // read as "underwater" instead of just a lower positive fill.
  const areaPoints = `${xAt(0).toFixed(1)},${zeroY} ${coords.join(' ')} ${xAt(points.length - 1).toFixed(1)},${zeroY}`;

  return `
    <svg viewBox="0 0 ${W} ${H}" class="bt-equity-svg ${finalCls}" preserveAspectRatio="none">
      <line x1="${PAD}" y1="${zeroY}" x2="${W - PAD}" y2="${zeroY}" class="bt-equity-zeroline" />
      <polygon points="${areaPoints}" class="bt-equity-area" />
      <polyline points="${coords.join(' ')}" class="bt-equity-line" />
    </svg>
  `;
}

function _btBuildTradesTable(trades){
  if(!trades.length) return '<div class="bt-empty">No trades.</div>';
  const rows = trades.map(t => {
    const closed = t.pnl != null;
    const pnlCls = closed ? (t.pnl < 0 ? 'bt-neg' : 'bt-pos') : '';
    return `
      <tr class="${closed ? '' : 'bt-row-open'}">
        <td>${ptEscAttr(t.side)} ${t.strike} ${ptEscAttr(t.instrumentType)}</td>
        <td>${t.qtyLots}</td>
        <td>${ptEscAttr(t.entryTime || '')}<br><span class="bt-price">@ ${t.entryPrice}</span></td>
        <td>${closed ? ptEscAttr(t.exitTime) + '<br><span class="bt-price">@ ' + t.exitPrice + '</span>' : '<span class="bt-open-tag">OPEN</span>'}</td>
        <td>${ptEscAttr(t.exitReason || '')}</td>
        <td class="${pnlCls}">${closed ? _btFmtRupees(t.pnl) : '—'}</td>
      </tr>
    `;
  }).join('');
  return `
    <table class="bt-table">
      <thead><tr>
        <th>Leg</th><th>Lots</th><th>Entry</th><th>Exit</th><th>Reason</th><th>P&amp;L</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function toggleBacktestModal(open){
  const el = $i('backtest-modal');
  if(!el) return;
  const opening = open !== undefined ? open : !el.classList.contains('open');
  if(opening){
    btRenderForm(); // refresh symbol default each time it's opened
    crRenderForm();
    app.modal._openModal(el, () => toggleBacktestModal(false), { dialog: true });
  } else {
    crStopPlayback();
    app.modal._closeModal(el);
  }
}
window.toggleBacktestModal = toggleBacktestModal;

const _crState = {
  frames: [],
  expiries: [],
  selectedExpiry: '',
  index: 0,
  playing: false,
  timerId: 0,
  speedMs: 800,
};

function btSwitchTab(tab){
  const isReplay = tab === 'replay';
  const backPane = $i('bt-backtest-pane');
  const replayPane = $i('bt-replay-pane');
  if(backPane) backPane.hidden = isReplay;
  if(replayPane) replayPane.hidden = !isReplay;
  if(!isReplay) crStopPlayback();
  document.querySelectorAll('[data-bt-tab]').forEach((btn) => {
    const active = btn.dataset.btTab === (isReplay ? 'replay' : 'backtest');
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}
window.btSwitchTab = btSwitchTab;

function crRenderForm(){
  const form = $i('cr-form');
  if(!form) return;
  const currentSymbol = (AppState.wsState && AppState.wsState.symbol) || 'NIFTY';
  const expOptions = _crState.expiries.length
    ? ['<option value="">Auto (most active)</option>']
      .concat(_crState.expiries.map((exp) => `<option value="${ptEscAttr(exp)}"${exp === _crState.selectedExpiry ? ' selected' : ''}>${ptEscAttr(exp)}</option>`))
      .join('')
    : '<option value="">Auto (most active)</option>';
  form.innerHTML = `
    <div class="bt-field">
      <label>Symbol</label>
      <input id="cr-symbol" type="text" value="${ptEscAttr(currentSymbol)}" />
    </div>
    <div class="bt-field">
      <label>Expiry</label>
      <select id="cr-expiry">${expOptions}</select>
    </div>
    <div class="bt-field">
      <label>Start date</label>
      <input id="cr-start" type="date" />
    </div>
    <div class="bt-field">
      <label>End date</label>
      <input id="cr-end" type="date" />
    </div>
    <div class="bt-field bt-field-run">
      <button id="cr-load-btn" type="button" onclick="crLoadReplay()">Load replay</button>
    </div>
  `;
}

function crStopPlayback(){
  _crState.playing = false;
  if(_crState.timerId){
    clearInterval(_crState.timerId);
    _crState.timerId = 0;
  }
  const btn = $i('cr-play-btn');
  if(btn) btn.textContent = '▶ Play';
}

function crTogglePlay(){
  if(!_crState.frames.length) return;
  if(_crState.playing){
    crStopPlayback();
    return;
  }
  if(_crState.index >= _crState.frames.length - 1){
    _crState.index = 0;
  }
  _crState.playing = true;
  const btn = $i('cr-play-btn');
  if(btn) btn.textContent = '⏸ Pause';
  _crState.timerId = setInterval(() => {
    if(_crState.index >= _crState.frames.length - 1){
      crStopPlayback();
      return;
    }
    crSeekFrame(_crState.index + 1);
  }, _crState.speedMs);
}
window.crTogglePlay = crTogglePlay;

function crSetSpeed(ms){
  const parsed = parseInt(ms, 10);
  _crState.speedMs = Number.isFinite(parsed) && parsed > 0 ? parsed : 800;
  if(_crState.playing){
    crStopPlayback();
    crTogglePlay();
  }
}
window.crSetSpeed = crSetSpeed;

function crSeekFrame(idx){
  if(!_crState.frames.length) return;
  const clamped = Math.max(0, Math.min(_crState.frames.length - 1, Number(idx) || 0));
  _crState.index = clamped;
  const slider = $i('cr-slider');
  if(slider && Number(slider.value) !== clamped) slider.value = String(clamped);
  _crRenderCurrentFrame();
}
window.crSeekFrame = crSeekFrame;

async function crLoadReplay(){
  crStopPlayback();
  const resultsEl = $i('cr-results');
  const loadBtn = $i('cr-load-btn');
  if(!resultsEl) return;

  const val = (id) => { const el = $i(id); return el ? el.value : ''; };
  const params = new URLSearchParams();
  params.set('symbol', (val('cr-symbol') || 'NIFTY').trim().toUpperCase());
  if(val('cr-expiry')) params.set('expiry', val('cr-expiry'));
  if(val('cr-start')) params.set('start', val('cr-start'));
  if(val('cr-end')) params.set('end', val('cr-end'));

  resultsEl.innerHTML = '<div class="bt-loading">Loading historical option-chain snapshots…</div>';
  if(loadBtn){ loadBtn.disabled = true; loadBtn.textContent = 'Loading…'; }

  try{
    const resp = await fetch('/api/chain-replay?' + params.toString());
    const data = await resp.json();
    if(!resp.ok){
      resultsEl.innerHTML = `<div class="bt-error">⚠ ${ptEscAttr(data.error || ('HTTP ' + resp.status))}</div>`;
      return;
    }
    _crState.frames = Array.isArray(data.frames) ? data.frames : [];
    _crState.expiries = Array.isArray(data.expiries) ? data.expiries : [];
    _crState.selectedExpiry = data.selectedExpiry || '';
    _crState.index = 0;

    const expSel = $i('cr-expiry');
    if(expSel){
      expSel.innerHTML = ['<option value="">Auto (most active)</option>']
        .concat(_crState.expiries.map((exp) => `<option value="${ptEscAttr(exp)}"${exp === _crState.selectedExpiry ? ' selected' : ''}>${ptEscAttr(exp)}</option>`))
        .join('');
    }
    _crRenderReplayShell();
  } catch(e){
    resultsEl.innerHTML = `<div class="bt-error">⚠ Request failed: ${ptEscAttr(String(e && e.message || e))}</div>`;
  } finally{
    if(loadBtn){ loadBtn.disabled = false; loadBtn.textContent = 'Load replay'; }
  }
}
window.crLoadReplay = crLoadReplay;

function _crRenderReplayShell(){
  const resultsEl = $i('cr-results');
  if(!resultsEl) return;
  if(!_crState.frames.length){
    resultsEl.innerHTML = '<div class="bt-empty">No captured option-chain snapshots found for this filter. Start live polling to archive snapshots into decision_market_history.db.</div>';
    return;
  }
  const maxIdx = _crState.frames.length - 1;
  resultsEl.innerHTML = `
    <div class="cr-controls">
      <div class="cr-transport">
        <button type="button" class="cr-btn" onclick="crSeekFrame(0)" title="First frame">⏮</button>
        <button type="button" class="cr-btn" onclick="crSeekFrame(_crState.index - 1)" title="Previous frame">◀</button>
        <button type="button" class="cr-btn cr-btn-play" id="cr-play-btn" onclick="crTogglePlay()">▶ Play</button>
        <button type="button" class="cr-btn" onclick="crSeekFrame(_crState.index + 1)" title="Next frame">▶</button>
        <button type="button" class="cr-btn" onclick="crSeekFrame(${maxIdx})" title="Last frame">⏭</button>
        <select class="cr-speed" aria-label="Replay speed" onchange="crSetSpeed(this.value)">
          <option value="1200">0.7x</option>
          <option value="800" selected>1x</option>
          <option value="400">2x</option>
          <option value="200">4x</option>
        </select>
      </div>
      <div class="cr-scrubber">
        <input id="cr-slider" type="range" min="0" max="${maxIdx}" value="0" oninput="crSeekFrame(this.value)" aria-label="Replay timeline" />
        <span class="cr-time" id="cr-time-label">—</span>
      </div>
    </div>
    <div class="bt-summary" id="cr-frame-summary"></div>
    <div class="cr-table-wrap" id="cr-frame-table"></div>
  `;
  _crRenderCurrentFrame();
}

function _crFormatStamp(ts){
  if(!ts) return '—';
  const dt = new Date(ts);
  if(Number.isNaN(dt.getTime())) return String(ts);
  return dt.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function _crRenderCurrentFrame(){
  const frame = _crState.frames[_crState.index];
  if(!frame) return;
  const timeEl = $i('cr-time-label');
  if(timeEl){
    timeEl.textContent = `${_crState.index + 1} / ${_crState.frames.length} · ${_crFormatStamp(frame.timestamp)}`;
  }
  const fmtNum = (v, d = 2) => (v != null && Number.isFinite(Number(v)) ? fmtN(Number(v), d) : '—');
  const fmtStrike = (v) => (v != null && Number.isFinite(Number(v)) ? fmtI(Number(v)) : '—');
  const dec = frame.decision && typeof frame.decision === 'object' ? frame.decision : null;
  const decText = dec && dec.bias ? `${dec.bias}${dec.confidence != null ? ` (${dec.confidence}%)` : ''}` : '—';

  const summaryEl = $i('cr-frame-summary');
  if(summaryEl){
    summaryEl.innerHTML = `
      <div class="bt-stat"><span class="bt-stat-label">Spot</span><span class="bt-stat-value">${fmtNum(frame.spot, 2)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">ATM · DTE</span><span class="bt-stat-value">${fmtStrike(frame.atm)} · ${frame.dte ?? '—'}d</span></div>
      <div class="bt-stat"><span class="bt-stat-label">PCR</span><span class="bt-stat-value">${fmtNum(frame.totalPCR, 2)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Max Pain</span><span class="bt-stat-value">${fmtStrike(frame.maxPain)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">CE / PE Wall</span><span class="bt-stat-value">${fmtStrike(frame.ceWall)} / ${fmtStrike(frame.peWall)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Syn Fut</span><span class="bt-stat-value">${fmtNum(frame.syntheticFuture, 2)}</span></div>
      <div class="bt-stat"><span class="bt-stat-label">Decision</span><span class="bt-stat-value">${ptEscAttr(decText)}</span></div>
    `;
  }

  const tableEl = $i('cr-frame-table');
  if(!tableEl) return;
  const rows = Array.isArray(frame.rows) ? frame.rows : [];
  if(!rows.length){
    tableEl.innerHTML = '<div class="bt-empty">No strike rows in this frame.</div>';
    return;
  }
  const fmtDelta = (v) => {
    if(v == null || !Number.isFinite(Number(v)) || Number(v) === 0) return '';
    const n = Number(v);
    const cls = n > 0 ? 'bt-pos' : 'bt-neg';
    return `<small class="${cls}">(${n > 0 ? '+' : ''}${fmtCrLK(n)})</small>`;
  };
  const bodyHtml = rows.map((r) => {
    const badges = [];
    if(r.atm) badges.push('<span class="cr-badge atm">ATM</span>');
    if(frame.ceWall && r.strike === frame.ceWall) badges.push('<span class="cr-badge ce">CE WALL</span>');
    if(frame.peWall && r.strike === frame.peWall) badges.push('<span class="cr-badge pe">PE WALL</span>');
    if(frame.maxPain && r.strike === frame.maxPain) badges.push('<span class="cr-badge mp">MP</span>');
    const ceDeltaOi = r.ceDeltaOi != null ? r.ceDeltaOi : r.ceChgOI;
    const peDeltaOi = r.peDeltaOi != null ? r.peDeltaOi : r.peChgOI;
    return `<tr class="${r.atm ? 'cr-row-atm' : ''}">
      <td>${fmtNum(r.cDelta, 2)}</td>
      <td>${r.ceIV != null ? `${fmtNum(r.ceIV, 1)}%` : '—'}</td>
      <td>${r.ceOI != null ? fmtCrLK(r.ceOI) : '—'} ${fmtDelta(ceDeltaOi)}</td>
      <td class="cr-ltp ce">${fmtNum(r.ceLTP, 2)}</td>
      <td class="cr-strike"><strong>${fmtStrike(r.strike)}</strong>${badges.length ? `<div class="cr-badges">${badges.join('')}</div>` : ''}</td>
      <td class="cr-ltp pe">${fmtNum(r.peLTP, 2)}</td>
      <td>${r.peOI != null ? fmtCrLK(r.peOI) : '—'} ${fmtDelta(peDeltaOi)}</td>
      <td>${r.peIV != null ? `${fmtNum(r.peIV, 1)}%` : '—'}</td>
      <td>${fmtNum(r.pDelta, 2)}</td>
      <td>${fmtNum(r.cTheta, 1)} / ${fmtNum(r.cVega, 1)}</td>
    </tr>`;
  }).join('');

  tableEl.innerHTML = `
    <table class="bt-table cr-table">
      <thead><tr>
        <th>CE Δ</th><th>CE IV</th><th>CE OI (Δ)</th><th>CE LTP</th>
        <th>Strike</th>
        <th>PE LTP</th><th>PE OI (Δ)</th><th>PE IV</th><th>PE Δ</th><th>Θ / Vega</th>
      </tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table>
  `;
}

window.addEventListener('DOMContentLoaded', btMountModal);
window.addEventListener('keydown', (e) => {
  if(e.key === 'Escape'){
    const el = $i('backtest-modal');
    if(el && el.classList.contains('open')) toggleBacktestModal(false);
  }
});
