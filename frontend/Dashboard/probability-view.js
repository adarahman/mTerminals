// ============================================================
// probability-view.js
// "Smart Money Ranking" — standalone Confirmation-zone card answering one
// question: which strikes show the strongest institutional-grade
// positioning right now.
//
// IA redesign step 7 (dashboard-redesign-proposal.md §2.3/§5): second
// sub-card pulled out of Advanced Analytics' single collapsed
// "misc analytics" wrapper into its own purpose-specific card. Content
// and behavior are unchanged from the old _aaSmartMoneyRankingHtml
// sub-card (advanced-analytics-view.js) — only the wrapper changed, from
// a grid cell inside #advanced-analytics-card to its own top-level
// <details class="card">, same treatment volatility-view.js already got
// for IV Rank details.
//
// Must load after: formatters.js (fmtI/fmtK), chain-helpers.js
// (getFilteredChain), dashboard-thresholds.js (INST_THRESHOLDS),
// engines/smart-money.js (smartMoneyBadge), chain/chain-view.js
// (ChainView). Must load before dashboard.js.
// ============================================================

// Reuses the same isInst/badge heuristic SimulatorView's Institutional
// Activity table already applies per strike (see simulator-view.js's
// rowHtml), but ranks the visible chain by strength of ΔOI among
// institutional-flagged strikes instead of grouping by near/far band —
// a "who's doing the most right now" list rather than a strike ledger.
//
// Scope is getFilteredChain(d) — the user's ±N chain-range selection,
// same scope Range PCR is honest about, not the true full chain (see
// the step-6-audit correction this label already went through:
// PROJECT-ARCHITECTURE.md §13 / dashboard-redesign-proposal.md §4).
function _probSmartMoneyRankingHtml(d) {
  const chain = getFilteredChain(d);
  if (!chain.length) return { html: `<div class="dd-empty">No chain data yet.</div>`, summary: 'Waiting for chain data' };

  const ratios = d.volOiRatios || {};
  const atm = Number(d.atm || d.ctx?.atm || d.spot || d.ctx?.spot || 0);
  const sortedStrikes = [...new Set(chain.map(row => Number(row.strike)).filter(Number.isFinite))].sort((a, b) => a - b);
  const step = sortedStrikes.length > 1
    ? sortedStrikes.slice(1).map((strike, i) => strike - sortedStrikes[i]).filter(gap => gap > 0).sort((a, b) => a - b)[0]
    : 50;

  const bandedChain = chain.map(row => ({
    row,
    band: Number.isFinite(atm) && atm > 0 && typeof instBandFor === 'function'
      ? instBandFor(Number(row.strike), atm, step)
      : 'near',
  }));
  const medianByBand = {};
  ['near', 'far'].forEach(band => {
    const totals = bandedChain.filter(item => item.band === band)
      .map(item => (item.row.ceOI || 0) + (item.row.peOI || 0))
      .sort((a, b) => a - b);
    medianByBand[band] = totals.length ? (totals[Math.floor(totals.length / 2)] || 1) : 1;
  });

  const rows = bandedChain.map(({ row: r, band }) => {
    const totalOI = (r.ceOI || 0) + (r.peOI || 0);
    const rawRatio = ratios[String(r.strike)];
    const hasRatioData = !!rawRatio;
    const volRatio = hasRatioData ? ((rawRatio.ce || 0) + (rawRatio.pe || 0)) / 2 : 0;
    const dominant = (r.ceOI || 0) >= (r.peOI || 0) ? 'CE' : 'PE';
    const oiDomChg = dominant === 'CE' ? (r.ceChgOI || 0) : (r.peChgOI || 0);
    const baseThreshold = INST_THRESHOLDS[band] || INST_THRESHOLDS.near;
    const th = band === 'far'
      ? { ...baseThreshold, oiMult: 2.5, volRatioMax: 30 }
      : baseThreshold;
    const minDirectionalChange = totalOI * (band === 'far' ? 0.06 : 0.04);
    const isInst = hasRatioData
      && totalOI > medianByBand[band] * th.oiMult
      && volRatio < th.volRatioMax
      && Math.abs(oiDomChg) >= minDirectionalChange;
    const badge = smartMoneyBadge(hasRatioData, isInst, oiDomChg, totalOI, volRatio, th);
    return { strike: r.strike, dominant, oiDomChg, badge, band };
  })
    // Only directional accumulation/distribution is strong enough for this
    // ranking. HEDGE and ROLL remain available in the detailed simulator.
    .filter(row => row.badge.label === 'ACC' || row.badge.label === 'DIST')
    .sort((a, b) => Math.abs(b.oiDomChg) - Math.abs(a.oiDomChg))
    .slice(0, 8);

  const html = rows.length
    ? rows.map((row, i) => `
      <div style="display:flex;align-items:center;gap:10px;padding:7px 2px;font-size:var(--fs-xs);${i < rows.length - 1 ? 'border-bottom:1px solid var(--border);' : ''}">
        <span>${row.badge.dot}</span>
        <span style="font-family:var(--mono);font-weight:600;flex:0 0 64px;">${fmtI(row.strike)}</span>
        <span style="flex:0 0 26px;color:var(--txt3);">${row.dominant}</span>
        <span style="flex:1;font-weight:600;color:${row.badge.color};">${row.badge.label}</span>
        <span style="flex:0 0 34px;font-size:9px;color:var(--txt3);text-transform:uppercase;">${row.band}</span>
        <span style="font-family:var(--mono);color:${row.oiDomChg >= 0 ? 'var(--green)' : 'var(--amber)'};">${row.oiDomChg >= 0 ? '+' : '\u2212'}${fmtK(Math.abs(row.oiDomChg))}</span>
      </div>`).join('')
    : `<div class="dd-empty">No institutional-grade activity flagged right now.</div>`;
  const strongest = rows[0];
  const summary = strongest
    ? `${rows.length} confirmed signal${rows.length === 1 ? '' : 's'} · strongest ${fmtI(strongest.strike)} ${strongest.dominant} · ${strongest.badge.label}`
    : 'No confirmed ACC / DIST signals';
  return { html, summary };
}

// ── top-level wrapper ──
// Open by default within the Institutional Activity workspace so the
// visible-range ranking reads alongside Capital Concentration. The user
// can collapse it; the live-refresh patch preserves that choice.
ChainView.prototype.buildProbabilityHtml = function(d) {
  const ranking = _probSmartMoneyRankingHtml(d);
  return `
  <details class="card" id="probability-card" open>
    <summary>
      <div class="card-head"><span class="ic">🧠</span><span class="probability-headline">Smart Money Ranking<small class="probability-scope">Visible-Range Ranking</small><span class="probability-headline-summary">${ranking.summary}</span></span><span class="fill"></span></div>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      <div class="probability-ranking-content">
        <div>${ranking.html}</div>
        <div class="legend-foot" style="margin-top:6px;">Only directional ACC / DIST signals are listed. Far strikes need OI above 2.5× their band median, Vol/OI below 30×, and ΔOI above 6% of OI; near ATM requires ΔOI above 4%.</div>
      </div>
    </div>
  </details>`;
};
