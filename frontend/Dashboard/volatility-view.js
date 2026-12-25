// ============================================================
// volatility-view.js
// "Volatility" — standalone Confirmation-zone card answering one
// question: is IV rich or cheap right now, and relative to what.
//
// IA redesign step 7 (dashboard-redesign-proposal.md §2.3/§5): first
// sub-card pulled out of Advanced Analytics' single collapsed
// "misc analytics" wrapper into its own purpose-specific card. Content
// and behavior are unchanged from the old _aaIvRankHtml sub-card
// (advanced-analytics-view.js) — only the wrapper changed, from a grid
// cell inside #advanced-analytics-card to its own top-level
// <details class="card">, so it can render, collapse, and (in a later
// step 7 pass) hold future volatility content independently of the
// remaining Advanced Analytics sub-cards.
//
// Must load after: formatters.js (fmtN), chain/chain-view.js (ChainView).
// Must load before: chain/chain-renderer.js's incremental-refresh pass
// runs (i.e. before any render call — script tag order in
// DashboardPro.html satisfies this same as advanced-analytics-view.js).
// ============================================================

// Distilled metric strip: same fields, same "Full Surface →" destination
// as the old standalone IV/HV/Skew Tier-3 card (removed 2026-08-01, see
// chain-template.js's history comment) — this card's job is the raw
// numbers, not alerts (those live inline on the always-visible Greeks /
// Net GEX card).
function _volIvRankHtml(d) {
  const hasRank = d.ivRank != null && Number.isFinite(Number(d.ivRank));
  const hasIvp = d.ivPercentile != null && Number.isFinite(Number(d.ivPercentile));
  const hasIv = d.atmIV != null && Number.isFinite(Number(d.atmIV));
  const hasHv = d.hv30 != null && Number.isFinite(Number(d.hv30));
  const hasSkew = d.atmSkew != null && Number.isFinite(Number(d.atmSkew));
  const skewMetrics = d.ivSkewMetrics && typeof d.ivSkewMetrics === 'object' ? d.ivSkewMetrics : null;
  const wingSkew = skewMetrics && skewMetrics.wingSkew25d != null && Number.isFinite(Number(skewMetrics.wingSkew25d))
    ? Number(skewMetrics.wingSkew25d)
    : null;
  const smileSlope = skewMetrics && skewMetrics.smileSlope != null && Number.isFinite(Number(skewMetrics.smileSlope))
    ? Number(skewMetrics.smileSlope)
    : null;
  const ivVsHv = hasIv && hasHv ? Number(d.atmIV) - Number(d.hv30) : null;
  const richCheap = ivVsHv == null ? '' : ivVsHv >= 0 ? 'rich' : 'cheap';
  const termPts = Array.isArray(d.ivTermStructure)
    ? d.ivTermStructure.filter((pt) => pt && pt.atmIV != null && Number.isFinite(Number(pt.atmIV)))
    : [];
  let termHtml = '';
  if (termPts.length >= 2) {
    const first = termPts[0];
    const last = termPts[termPts.length - 1];
    const slope = Number(last.atmIV) - Number(first.atmIV);
    const shape = slope >= 0.35 ? 'Contango' : slope <= -0.35 ? 'Backwardation' : 'Flat';
    const shapeCls = slope >= 0.35 ? 'bull' : slope <= -0.35 ? 'bear' : '';
    const chips = termPts
      .map((pt) => `<span>${escapeHtml(String(pt.expiry || ''))} (${Number(pt.dte || 0)}d) <strong>${fmtN(pt.atmIV, 1)}%</strong></span>`)
      .join('<span style="color:var(--border);">→</span>');
    termHtml = `<div class="vol-term-strip" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:8px;padding-top:6px;border-top:1px solid var(--border);font-size:11px;color:var(--txt3);">
      <span>Term: <strong class="${shapeCls}">${shape}</strong></span>
      <span style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">${chips}</span>
    </div>`;
  }
  return `<div class="metric-strip">
      <div class="metric-cell"><div class="k">IV Rank</div><div class="v">${hasRank ? `${Math.round(Number(d.ivRank))}/100` : '—'}</div></div>
      <div class="metric-cell" title="True IV Percentile: % of prior ATM observations with lower IV"><div class="k">IV Percentile</div><div class="v">${hasIvp ? `${Math.round(Number(d.ivPercentile))}%` : '—'}</div></div>
      <div class="metric-cell"><div class="k">ATM IV</div><div class="v">${hasIv ? `${fmtN(d.atmIV, 2)}%` : '—'}</div></div>
      <div class="metric-cell"><div class="k">HV (30d)</div><div class="v">${hasHv ? `${fmtN(d.hv30, 2)}%` : '—'}</div></div>
      <div class="metric-cell"><div class="k">IV vs HV</div><div class="v ${ivVsHv == null ? '' : ivVsHv >= 0 ? 'bear' : 'bull'}">${ivVsHv == null ? '—' : `${fmtN(ivVsHv, 2)}% ${richCheap}`}</div></div>
      <div class="metric-cell"><div class="k">25Δ Wing Skew</div><div class="v ${wingSkew == null ? '' : wingSkew >= 1 ? 'bear' : wingSkew <= -1 ? 'bull' : ''}" title="OTM 25-delta Put IV minus OTM 25-delta Call IV">${wingSkew == null ? (hasSkew ? `${fmtN(d.atmSkew, 2)}%` : '—') : `${wingSkew > 0 ? '+' : ''}${fmtN(wingSkew, 2)}%`}</div></div>
      ${smileSlope != null ? `<div class="metric-cell"><div class="k">Smile Slope</div><div class="v" title="Average 25-delta wing IV minus ATM IV">${smileSlope > 0 ? '+' : ''}${fmtN(smileSlope, 2)}%</div></div>` : ''}
    </div>${termHtml}`;
}

// ── top-level wrapper ──
// Collapsed by default, matching every other <details class="card">
// in the Risk & Validation zone — one question, one card, opened after
// the Tier-1 verdict rather than competing with it for always-visible
// space (§3 of the IA redesign proposal).
ChainView.prototype.buildVolatilityHtml = function(d) {
  return `
  <details class="card" id="volatility-card" open>
    <summary onclick="if(!this.parentElement.open)requestAnimationFrame(()=>app.ui.scrollExpandedCardIntoView(this.parentElement))">
      <div class="card-head"><span class="ic">📉</span>Volatility<span class="fill"></span></div>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      <div class="section-card sc-neutral" style="min-width:0;">
        <button type="button" class="section-header nav-card-header" onclick="openIvSurfaceModal()"
           aria-label="Open IV Rank Details — view full surface" title="Open full IV surface">
          <span class="section-title nav-card-header-label"><span class="section-icon">📉</span>IV Rank Details</span>
          <span class="nav-card-header-arrow" aria-hidden="true">↗</span>
        </button>
        <div style="padding:2px 0;">${_volIvRankHtml(d)}</div>
      </div>
    </div>
  </details>`;
};
