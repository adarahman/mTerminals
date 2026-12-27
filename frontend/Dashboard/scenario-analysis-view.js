// ============================================================
// scenario-analysis-view.js
// "Scenario P&L" — standalone Confirmation-zone card showing discrete
// expiry P&L across −3%…+3% spot moves for the currently selected
// strategy (lot-adjusted, reusing _legPnl), falling back to a 1-unit
// long ATM straddle only when no strategy legs are available.
//
// Must load after: formatters.js (fmtI/fmtN), chain-helpers.js
// (activeAtm, _legPnl), chain/chain-view.js (ChainView). Must load
// before dashboard.js.
// ============================================================

function _resolveScenarioContext(d) {
  const safeD = d && typeof d === 'object' ? d : {};
  const spot = Number(safeD.spot || safeD.spotPrice || 0);
  const atm = typeof activeAtm === 'function' ? activeAtm(safeD) : (Number(safeD.atm) || spot);
  const defaultLot = Number(safeD.lotSize) > 0 ? Number(safeD.lotSize) : 1;

  // Prefer the exact shifted legs published by StrategyView.renderStratPayoff()
  const active = (typeof app !== 'undefined' && app && app.strategy && app.strategy.activePayoff)
    ? app.strategy.activePayoff
    : null;
  if (active && Array.isArray(active.legs) && active.legs.length && (!active.symbol || !safeD.symbol || active.symbol === safeD.symbol)) {
    return {
      mode: 'strategy',
      spot,
      name: String(active.name || 'Selected Strategy'),
      legs: active.legs,
      lotSize: Number(active.lotSize) > 0 ? Number(active.lotSize) : defaultLot,
      atm,
      straddle: (Number(safeD.callPremium) || 0) + (Number(safeD.putPremium) || 0),
    };
  }

  // Fallback on initial render before StrategyView runs: pick the selected
  // (or first) strategy from the payload directly.
  const strats = Array.isArray(safeD.strategies) ? safeD.strategies : [];
  const idx = (typeof app !== 'undefined' && app && app.strategy && Number.isFinite(app.strategy.selStratIdx))
    ? app.strategy.selStratIdx
    : 0;
  const strat = strats[idx] || strats[0] || null;
  const decision = safeD.decision && typeof safeD.decision === 'object' ? safeD.decision : {};
  const autoStrategy = decision.autoStrategy && typeof decision.autoStrategy === 'object' ? decision.autoStrategy : null;
  const autoName = String((autoStrategy && autoStrategy.name) || '').trim().toLowerCase();
  const stratName = String((strat && strat.name) || '').trim().toLowerCase();
  const autoLegs = autoStrategy && Array.isArray(autoStrategy.legs) ? autoStrategy.legs : [];
  const useAutoLegs = Boolean(autoName && stratName && autoName === stratName && autoLegs.length);
  const legs = useAutoLegs ? autoLegs : ((strat && Array.isArray(strat.legs)) ? strat.legs : []);
  if (legs.length && typeof _legPnl === 'function') {
    return {
      mode: 'strategy',
      spot,
      name: String((strat && strat.name) || (autoStrategy && autoStrategy.name) || 'Selected Strategy'),
      legs: legs.map((l) => ({ ...l, lots: l.lots || 1 })),
      lotSize: defaultLot,
      atm,
      straddle: (Number(safeD.callPremium) || 0) + (Number(safeD.putPremium) || 0),
    };
  }

  return {
    mode: 'straddle',
    spot,
    name: 'Long ATM Straddle',
    legs: [],
    lotSize: 1,
    atm,
    straddle: (Number(safeD.callPremium) || 0) + (Number(safeD.putPremium) || 0),
  };
}

function _scenPnlParts(d) {
  const ctx = _resolveScenarioContext(d);
  const { mode, spot, name, legs, lotSize, atm, straddle } = ctx;
  const esc = typeof escapeHtml === 'function' ? escapeHtml : (v) => String(v);
  const hasStrategy = mode === 'strategy' && spot > 0 && legs.length > 0 && typeof _legPnl === 'function';
  const hasStraddle = spot > 0 && straddle > 0;

  if (!hasStrategy && !hasStraddle) {
    return {
      tableHtml: `<div class="dd-empty">No strategy or premium data yet.</div>`,
      note: 'Scenario estimate only — held to expiry; intrinsic payoff only; excludes brokerage, taxes, fees and slippage.',
    };
  }

  const moves = [-0.03, -0.02, -0.01, 0, 0.01, 0.02, 0.03];
  const pnlColHeader = hasStrategy ? 'Est. P&amp;L (gross)' : 'P&amp;L / unit (gross)';
  const rows = moves.map((m) => {
    const scenSpot = spot * (1 + m);
    const pnl = hasStrategy
      ? legs.reduce((acc, l) => acc + _legPnl(l, scenSpot, lotSize), 0)
      : (Math.max(scenSpot - atm, 0) + Math.max(atm - scenSpot, 0) - straddle);
    const isBase = m === 0;
    const formatted = hasStrategy ? fmtI(Math.round(Math.abs(pnl))) : fmtN(Math.abs(pnl), 2);
    return `<tr>
      <td class="${isBase ? 'atm-sc' : 'sc'}">${m > 0 ? '+' : ''}${(m * 100).toFixed(0)}%</td>
      <td style="font-family:var(--mono);">${fmtI(scenSpot)}</td>
      <td style="font-family:var(--mono);color:${pnl >= 0 ? 'var(--green)' : 'var(--red)'};">${pnl >= 0 ? '+' : '\u2212'}\u20b9${formatted}</td>
    </tr>`;
  }).join('');

  const subtitle = hasStrategy
    ? `<div style="font-size:10px;color:var(--muted);padding:0 2px 5px;font-family:var(--mono);">${esc(name)} · ${legs.length} leg${legs.length === 1 ? '' : 's'} · lot ${fmtI(lotSize)}</div>`
    : '';
  const assumptionsNote = hasStrategy
    ? `Assumptions: ${name} (${legs.length} leg${legs.length === 1 ? '' : 's'}) · lot size ${fmtI(lotSize)} · held to expiry · intrinsic payoff only · excludes brokerage, taxes, fees and slippage.`
    : `Assumptions: ATM ${fmtI(atm)} · entry premium ₹${fmtN(straddle, 2)} per option unit · held to expiry · intrinsic payoff only · excludes lot multiplier, brokerage, taxes, fees and slippage.`;
  const note = hasStrategy
    ? `Scenario estimate only — ${name} payoff if held to expiry; not a live mark-to-market price or expected return. ${assumptionsNote}`
    : `Scenario estimate only — long ATM straddle payoff if held to expiry; not a live mark-to-market price or expected return. ${assumptionsNote}`;

  return {
    tableHtml: `${subtitle}<table class="t"><thead><tr><th>Spot Move</th><th>Scenario Spot</th><th>${pnlColHeader}</th></tr></thead><tbody>${rows}</tbody></table>`,
    note,
  };
}

function _scenPnlHtml(d) {
  return _scenPnlParts(d).tableHtml;
}

function refreshScenarioPnlCard(d) {
  const source = d || (typeof _data !== 'undefined' ? _data : null);
  if (!source) return;
  const bodyEl = document.getElementById('scenario-pnl-body');
  if (!bodyEl) return;
  const { tableHtml, note } = _scenPnlParts(source);
  bodyEl.innerHTML = tableHtml;
  const tipEl = document.getElementById('scenario-info-tip');
  if (tipEl) {
    tipEl.setAttribute('aria-label', note);
    tipEl.setAttribute('data-tip', note);
  }
}

if (typeof window !== 'undefined') {
  window.refreshScenarioPnlCard = refreshScenarioPnlCard;
}

// ── top-level wrapper ──
ChainView.prototype.buildScenarioAnalysisHtml = function(d) {
  const { tableHtml, note: rawNote } = _scenPnlParts(d);
  const escAttr = (v) => (typeof escapeHtml === 'function' ? escapeHtml(String(v)) : String(v).replace(/"/g, '&quot;'));
  const scenarioEstimateNote = escAttr(rawNote);
  return `
  <details class="card" id="scenario-analysis-card" open>
    <summary onclick="if(!this.parentElement.open)requestAnimationFrame(()=>app.ui.scrollExpandedCardIntoView(this.parentElement))">
      <div class="card-head"><span class="ic">\ud83c\udfaf</span>Scenario P&amp;L<span id="scenario-info-tip" class="advanced-analytics-info info-tip scenario-info-tip" tabindex="0" role="img" aria-label="${scenarioEstimateNote}" data-tip="${scenarioEstimateNote}" onclick="event.preventDefault();event.stopPropagation()">i</span><span class="fill"></span></div>
      <span class="chev">\u25b6</span>
    </summary>
    <div class="detail-body">
      <div class="scenario-pnl-card" style="min-width:0;">
        <div id="scenario-pnl-body">${tableHtml}</div>
      </div>
    </div>
  </details>`;
};
