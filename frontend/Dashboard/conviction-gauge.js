// ============================================================
// conviction-gauge.js
// Conviction Multiplier Gauge — a 3-pillar alignment check that only
// flashes a directional "Go" verdict when all 3 independent
// reads agree, instead of leaving the reader to reconcile conflicting
// sub-signals themselves (e.g. PCR reading bullish while the Decision
// Engine sits neutral-weak). Each pillar casts one vote: +1 bullish,
// -1 bearish, or 0 (abstain — insufficient signal either way, and
// abstaining pillars don't count against alignment). The verdict looks
// only at non-abstaining votes: 3 agreeing bullish -> GO LONG, 3
// agreeing bearish -> GO SHORT, exactly 2 agreeing (and no opposite
// vote) -> LEAN, otherwise WAIT (mixed or too few pillars voting).
//
// Pillars, each reusing data/functions this app already computes —
// nothing here talks to the backend directly:
//   1. Gamma flip vs spot distance, via findGammaFlipStrike()
//      (chain-helpers.js) — only votes once spot clears the flip strike
//      by >= GAMMA_FLIP_MIN_DISTANCE points, else abstains. Convention:
//      spot above the flip votes bullish (dealers positioned long gamma
//      above it, short gamma below), matching the "GAMMA FLIP" alert
//      wording in chain-greeks.js's buildGreeksAlertsHtml.
//   2. Change-in-OI PCR vs total PCR expansion, from d.oiChgPCR vs
//      d.totalPCR (same fields buildChainSummaryHtml's PCR/PCR-Δ footer
//      in chain-template.js already renders) — votes only once the gap
//      exceeds OI_CHG_PCR_EXPANSION_MIN and points the same direction as
//      the absolute PCR (fresh OI genuinely extending the existing lean,
//      not just noise around 1.0).
//   3. Smart-money lean (OI dominance + writing/buying signal + GEX),
//      aggregating
//      buildInstitutionalView()'s per-strike score (chain-view-models.js)
//      across the visible chain.
//
// Plain function file (no classes) — must load after chain-helpers.js
// (findGammaFlipStrike/getFilteredChain/activeAtm) and chain-view-
// models.js (buildInstitutionalView), and before chain-renderer.js/
// chain-template.js, whose render calls use it. See DashboardPro.html's
// script order and build.mjs's page.js list.
// ============================================================

const GAMMA_FLIP_MIN_PCT = 0.25;     // % of spot price must clear flip to vote (scale-independent)
const OI_CHG_PCR_EXPANSION_MIN = 0.05; // minimum oiChgPCR-vs-totalPCR gap to count as "expansion"

// IA redesign step 2: label carries an explicit "(Regime Vote)" scope
// tag, same treatment as _convictionPillarSmartMoneyLean's "(Aggregate
// Vote)" above — this pillar reduces the visible-range gamma-flip
// strike (same one Greeks Alerts flags, see chain-greeks.js) down to a
// single +1/0/-1 vote based on which side of it spot currently sits, so
// it reads as distinct from that card's raw alert and from the
// Simulator's scenario-adjusted GEX chart (dashboard-redesign-
// proposal.md §1's "Same story for Gamma/GEX" fragmentation note).
// CORRECTION (step 6 audit): this comment previously said "live,
// whole-chain gamma-flip strike" — the `greeks` param passed in here is
// visible-range (see computeConvictionGauge above), same scope as
// Greeks Alerts itself since its own step-6 fix, not whole-chain.
function _convictionPillarGammaFlip(d, greeks, atm) {
  const LABEL = 'Gamma Flip (Regime)';
  // Prefer whole-chain gamma flip from backend gexSummary when present; fall
  // back to the visible-range helper for older payloads.
  const summaryFlip = Number(d?.gexSummary?.gammaFlipStrike);
  const flipStrike = Number.isFinite(summaryFlip) && summaryFlip > 0
    ? summaryFlip
    : Number(computeGammaFlip(greeks, atm)?.strike);
  const spot = Number(d?.spot);
  if (!Number.isFinite(flipStrike) || flipStrike <= 0 || !Number.isFinite(spot) || spot <= 0) {
    return { vote: 0, label: LABEL, detail: 'No flip available' };
  }
  const dist = spot - flipStrike;
  const distPct = (dist / spot) * 100;
  if (Math.abs(distPct) < GAMMA_FLIP_MIN_PCT) {
    return {
      vote: 0,
      label: LABEL,
      detail: `Spot within ±${GAMMA_FLIP_MIN_PCT}% of flip (${Math.round(flipStrike)})`,
    };
  }
  const vote = distPct > 0 ? 1 : -1;
  return {
    vote,
    label: LABEL,
    detail: `Spot ${distPct > 0 ? '+' : ''}${distPct.toFixed(2)}% vs flip ${Math.round(flipStrike)}`,
  };
}

function _convictionPillarPcrExpansion(d) {
  const totalPcr = d.totalPCR;
  const chgPcr = d.oiChgPCR;
  if (totalPcr == null || chgPcr == null) {
    return { vote: 0, label: 'PCR Expansion', detail: 'No data' };
  }
  const gap = chgPcr - totalPcr;
  if (gap > OI_CHG_PCR_EXPANSION_MIN && chgPcr > 1) {
    return {
      vote: 1,
      label: 'PCR Expansion',
      detail: `Chg-OI PCR ${chgPcr.toFixed(2)} > Total ${totalPcr.toFixed(2)}`,
    };
  }
  if (gap < -OI_CHG_PCR_EXPANSION_MIN && chgPcr < 1) {
    return {
      vote: -1,
      label: 'PCR Expansion',
      detail: `Chg-OI PCR ${chgPcr.toFixed(2)} < Total ${totalPcr.toFixed(2)}`,
    };
  }
  return {
    vote: 0,
    label: 'PCR Expansion',
    detail: `Chg-OI PCR ${chgPcr.toFixed(2)} vs Total ${totalPcr.toFixed(2)} (flat)`,
  };
}

// NOTE: labeled "Smart Money Lean", not "Block Prints" — this pillar
// averages buildInstitutionalView().score (OI dominance + call/put
// writing-vs-buying signal + GEX sign) across the whole chain. It has
// nothing to do with block-size prints; actual block-print detection
// (Vol/OI ratio spikes per strike) lives in the Institutional F&O
// Simulator's Vol/OI Velocity panel (simulator-view.js). The two used to
// share the "Block Prints" label despite measuring different things,
// which read as the same fact shown twice even though it wasn't.
// IA redesign step 2: label carries an explicit "(Aggregate Vote)" scope
// tag so this pillar reads as distinct from Institutional Activity
// Crux's "Near-ATM Ledger" and Smart Money Ranking's "Visible-Range
// Ranking" (renamed step 6 — see that file's comment) — same underlying
// per-strike score, three different aggregations, no longer
// distinguishable only by which file each lives in (dashboard-redesign-
// proposal.md §1's fragmentation table).
function _convictionPillarSmartMoneyLean(chain, greeks) {
  const LABEL = 'Smart Money Lean';
  if (!chain.length) {
    return { vote: 0, label: LABEL, detail: 'No data' };
  }
  const greeksByStrike = new Map();
  (Array.isArray(greeks) ? greeks : []).forEach((g) => {
    if (g && g.strike != null) greeksByStrike.set(Number(g.strike), g);
  });
  let totalScore = 0;
  chain.forEach(r => {
    const g = greeksByStrike.get(Number(r.strike)) || {};
    const rowModel = (r && r.ce && r.pe)
      ? r
      : {
          strike: r.strike,
          ce: { oi: r.ceOI || 0, oiChange: r.ceChgOI || 0, signal: r.ceSignal || '' },
          pe: { oi: r.peOI || 0, oiChange: r.peChgOI || 0, signal: r.peSignal || '' },
        };
    totalScore += buildInstitutionalView(rowModel, g).score;
  });
  const avgScore = totalScore / chain.length;
  if (avgScore >= 0.5) {
    return { vote: 1, label: LABEL, detail: `Net institutional score +${avgScore.toFixed(2)}` };
  }
  if (avgScore <= -0.5) {
    return { vote: -1, label: LABEL, detail: `Net institutional score ${avgScore.toFixed(2)}` };
  }
  return { vote: 0, label: LABEL, detail: `Net institutional score ${avgScore.toFixed(2)} (flat)` };
}

// Computes the full gauge: all 3 pillar reads + the aggregate verdict.
// Exposed separately from buildConvictionGaugeHtml() so other panels
// (e.g. a future alert banner) can read the verdict without re-rendering
// the card's markup.
function computeConvictionGauge(d) {
  const atm = activeAtm(d);
  const chain = getFilteredChain(d);
  // getVisibleRangeGreeks (metrics.js, IA redesign step 6) — same
  // visible-range filter as the Greeks Alerts card / Smart Money
  // Ranking / Greeks modal, replacing this file's own independent copy
  // of the identical filter logic.
  const greeks = getVisibleRangeGreeks(d, chain);

  const pillars = [
    _convictionPillarGammaFlip(d, greeks, atm),
    _convictionPillarPcrExpansion(d),
    _convictionPillarSmartMoneyLean(chain, greeks),
  ];

  const bullish = pillars.filter(p => p.vote > 0).length;
  const bearish = pillars.filter(p => p.vote < 0).length;
  const degraded = Boolean(d && d.decision && d.decision.degraded);

  let verdict, verdictColor, verdictCls, direction;
  if (degraded) {
    verdict = 'DEGRADED'; verdictColor = 'var(--warn)'; verdictCls = 'wait'; direction = 0;
  } else if (bullish === 3) {
    verdict = '3/3 Bullish'; verdictColor = 'var(--pos)'; verdictCls = 'go-long'; direction = 1;
  } else if (bearish === 3) {
    verdict = '3/3 Bearish'; verdictColor = 'var(--neg)'; verdictCls = 'go-short'; direction = -1;
  } else if (bullish === 2 && bearish === 0) {
    verdict = '2/3 Bullish'; verdictColor = 'var(--info)'; verdictCls = 'lean-long'; direction = 1;
  } else if (bearish === 2 && bullish === 0) {
    verdict = '2/3 Bearish'; verdictColor = 'var(--warn)'; verdictCls = 'lean-short'; direction = -1;
  } else if (bullish > 0 && bearish > 0) {
    verdict = `Mixed (${bullish}B / ${bearish}S)`; verdictColor = 'var(--text-tertiary)'; verdictCls = 'wait'; direction = 0;
  } else {
    const active = bullish + bearish;
    verdict = active ? `${active}/3 ${bullish > 0 ? 'Bullish' : 'Bearish'}` : 'Flat';
    verdictColor = 'var(--text-tertiary)'; verdictCls = 'wait'; direction = 0;
  }

  const reasons = direction === 0
    ? pillars.filter(p => p.vote !== 0)
    : pillars.filter(p => p.vote === direction);

  return { pillars, bullish, bearish, degraded, verdict, verdictColor, verdictCls, direction, reasons };
}

function _cgEsc(value) {
  return typeof escapeHtml === 'function'
    ? escapeHtml(String(value ?? ''))
    : String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildConvictionGaugeHtml(d) {
  const gauge = computeConvictionGauge(d);

  const pillarChips = gauge.pillars.map(p => {
    const cls = p.vote > 0 ? 'cg-bull' : p.vote < 0 ? 'cg-bear' : 'cg-abstain';
    const icon = p.vote > 0 ? '▲' : p.vote < 0 ? '▼' : '·';
    return `
      <div class="cg-pillar ${cls}">
        <div class="cg-pillar-icon">${icon}</div>
        <div class="cg-pillar-body">
          <div class="cg-pillar-label">${_cgEsc(p.label)}</div>
          <div class="cg-pillar-detail">${_cgEsc(p.detail)}</div>
        </div>
      </div>`;
  }).join('');

  const abstain = gauge.pillars.length - gauge.bullish - gauge.bearish;
  const footerText = gauge.degraded
    ? 'Chain quality degraded — verify Decision Engine before acting'
    : `${gauge.bullish} bullish · ${gauge.bearish} bearish · ${abstain} flat — secondary check (Decision Engine governs action)`;

  return `
  <div class="section-card sc-neutral" id="conviction-gauge-card">
    <div class="section-header">
      <span class="section-title"><span class="section-icon">🎯</span>Alignment Check</span>
      <span class="cg-verdict ${gauge.verdictCls}" style="color:${gauge.verdictColor};">${_cgEsc(gauge.verdict)}</span>
    </div>
    <div class="cg-pillars-grid">${pillarChips}</div>
    <div class="cg-footer">${_cgEsc(footerText)}</div>
  </div>`;
}
