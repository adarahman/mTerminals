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
  const safeD = d && typeof d === 'object' ? d : {};
  const hasNum = (v) => v != null && v !== '' && Number.isFinite(Number(v));
  const hasRank = hasNum(safeD.ivRank);
  const hasIvp = hasNum(safeD.ivPercentile);
  const hasIv = hasNum(safeD.atmIV);
  const hasHv = hasNum(safeD.hv30);
  const hasVix = hasNum(safeD.indiaVix) && Number(safeD.indiaVix) > 0;
  const hasVixPct = hasVix && hasNum(safeD.indiaVixChgPct);
  const skewMetrics = safeD.ivSkewMetrics && typeof safeD.ivSkewMetrics === 'object' ? safeD.ivSkewMetrics : null;
  const atmIvSkew = skewMetrics && hasNum(skewMetrics.atmIvSkew) ? Number(skewMetrics.atmIvSkew) : null;
  const wingSkew = skewMetrics && hasNum(skewMetrics.wingSkew25d) ? Number(skewMetrics.wingSkew25d) : null;
  const smileSlope = skewMetrics && hasNum(skewMetrics.smileSlope) ? Number(skewMetrics.smileSlope) : null;
  const skewRegime = skewMetrics && skewMetrics.skewRegime ? String(skewMetrics.skewRegime) : '';
  const ivVsHv = hasIv && hasHv ? Number(safeD.atmIV) - Number(safeD.hv30) : null;
  const richCheap = ivVsHv == null ? '' : ivVsHv >= 0 ? 'rich' : 'cheap';
  const em = typeof resolveExpectedMove === 'function' ? resolveExpectedMove(safeD) : (safeD.expectedMove || null);
  const gs = safeD.gexSummary && typeof safeD.gexSummary === 'object' ? safeD.gexSummary : null;
  const totalGex = gs && hasNum(gs.totalGex) ? Number(gs.totalGex) : (hasNum(safeD.totalGEX) ? Number(safeD.totalGEX) : null);
  const flipStrike = gs && hasNum(gs.gammaFlipStrike) ? Number(gs.gammaFlipStrike) : null;
  const totalVex = gs && hasNum(gs.totalVex) ? Number(gs.totalVex) : null;
  const totalCex = gs && hasNum(gs.totalCex) ? Number(gs.totalCex) : null;
  const pinStrike = gs && hasNum(gs.pinStrike) ? Number(gs.pinStrike) : null;
  const pinActive = Boolean(gs && gs.pinActive && pinStrike != null);
  const vixRegimeRaw = String(safeD.vixRegime || '').trim();
  const vixNum = hasVix ? Number(safeD.indiaVix) : null;
  const regimeLabel = vixRegimeRaw || (vixNum == null ? '' : vixNum < 13 ? 'Low · Sell-premium' : vixNum < 18 ? 'Normal' : vixNum < 22 ? 'Elevated' : 'High');
  const regimeCls = /low|complacency/i.test(regimeLabel) ? 'bull' : /high|elevated|panic/i.test(regimeLabel) ? 'bear' : '';
  const fmtSigned = (v, digits = 2, suffix = '') => `${Number(v) > 0 ? '+' : ''}${fmtN(v, digits)}${suffix}`;
  const synDetails = safeD.syntheticFutureDetails && typeof safeD.syntheticFutureDetails === 'object' ? safeD.syntheticFutureDetails : null;
  const synPx = hasNum(safeD.syntheticFuture) ? Number(safeD.syntheticFuture) : null;
  const futPx = hasNum(safeD.future) ? Number(safeD.future) : null;
  const parityGap = synPx != null && futPx != null ? synPx - futPx : null;
  const micro = safeD.microstructure && safeD.microstructure.available ? safeD.microstructure : null;
  const snapshotAge = (() => {
    const ts = Date.parse(safeD.lastUpdated || '');
    return Number.isFinite(ts) ? Math.max(0, Math.round((Date.now() - ts) / 1000)) : null;
  })();
  const evidenceHtml = `
    <div class="gv-group gv-evidence-group">
      <div class="gv-group-head"><span>Flow &amp; Parity Evidence</span><span class="gv-regime-badge">Snapshot signals</span></div>
      <div class="metric-strip">
        <div class="metric-cell" title="ATM synthetic future minus the displayed futures reference. Carry, expiry, quote quality, and feed timing affect this spread; it is not a standalone directional trigger."><div class="k">Parity Gap</div><div class="v ${parityGap == null ? '' : Math.abs(parityGap) >= Math.max(5, (synPx || 1) * 0.0002) ? (parityGap > 0 ? 'bull' : 'bear') : ''}">${parityGap == null ? '—' : fmtSigned(parityGap, 2, ' pts')} <small>${synDetails ? `${escapeHtml(String(synDetails.priceBasis || 'quote'))} · ${fmtI(synDetails.strikesUsed || 0)} strikes` : 'unavailable'}</small></div></div>
        <div class="metric-cell" title="Displayed bid/ask quantity imbalance is a book snapshot. It does not identify which side initiated trades."><div class="k">Book Imbalance</div><div class="v">${micro ? `${micro.ceImbalance == null ? '—' : fmtSigned(micro.ceImbalance, 2)} CE <small>/ ${micro.peImbalance == null ? '—' : fmtSigned(micro.peImbalance, 2)} PE</small>` : 'Unavailable'}</div></div>
        <div class="metric-cell" title="Trade-by-trade aggressor delta requires timestamped executions matched to contemporaneous quotes. It is not inferred from displayed depth."><div class="k">Aggressor Delta</div><div class="v">${micro && micro.hasAggFlow ? `Approx. · CE ${fmtI(micro.ceAggDelta)} / PE ${fmtI(micro.peAggDelta)}` : 'Unavailable'} <small>${micro && micro.hasAggFlow ? 'quote-rule estimate' : 'no trade prints'}</small></div></div>
        <div class="metric-cell" title="Age of the latest dashboard snapshot, not an exchange-level quote timestamp."><div class="k">Snapshot Age</div><div class="v">${snapshotAge == null ? '—' : `${fmtI(snapshotAge)}s`}</div></div>
      </div>
      <div class="gv-evidence-note">Treat parity gaps and book imbalance as corroborating evidence. Quote snapshots do not establish trade direction; check liquidity and freshness before acting.</div>
    </div>`;

  const termPts = Array.isArray(safeD.ivTermStructure)
    ? safeD.ivTermStructure.filter((pt) => pt && hasNum(pt.atmIV))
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
      .join('<span class="gv-term-sep">→</span>');
    termHtml = `<div class="gv-term-strip">
      <span>Term: <strong class="${shapeCls}">${shape}</strong></span>
      <span class="gv-term-chips">${chips}</span>
    </div>`;
  }

  const exposureCls = (v) => (v == null ? '' : v >= 0 ? 'bull' : 'bear');
  const hasAnyGreek = [safeD.atmDelta, safeD.atmGamma, safeD.atmTheta, safeD.atmVega].some(hasNum);
  const atmLabel = hasNum(safeD.atm) ? ` · ATM ${fmtI(safeD.atm)}` : '';

  const vs = safeD.vixStraddle && safeD.vixStraddle.available ? safeD.vixStraddle : null;
  const rna = safeD.roundNumberAnchors && safeD.roundNumberAnchors.available ? safeD.roundNumberAnchors : null;
  const stt = safeD.expirySttRisk && safeD.expirySttRisk.available ? safeD.expirySttRisk : null;
  const ps = safeD.physicalSettlement && safeD.physicalSettlement.available && safeD.physicalSettlement.active ? safeD.physicalSettlement : null;
  const mc = safeD.marginCascade && safeD.marginCascade.available ? safeD.marginCascade : null;
  const rnd = safeD.impliedDistribution && safeD.impliedDistribution.available ? safeD.impliedDistribution : null;
  const disp = safeD.dispersion && safeD.dispersion.available ? safeD.dispersion : null;
  const liqPull = micro && micro.liquidityPull && micro.liquidityPull.active ? micro.liquidityPull : null;
  const cobPrints = Array.isArray(safeD.cobPrints) ? safeD.cobPrints : [];
  const hasQuantSignals = Boolean(vs || rna || stt || ps || mc || rnd || micro || disp || cobPrints.length);
  const quantSignalsHtml = hasQuantSignals ? `
    <div class="gv-group">
      <div class="gv-group-head">
        <span>VIX vs. Straddle, Implied Distribution &amp; Microstructure</span>
        ${vs && vs.regime ? `<span class="gv-regime-badge ${/rich/i.test(vs.regime) ? 'bear' : /cheap/i.test(vs.regime) ? 'bull' : ''}">${escapeHtml(String(vs.regime))}</span>` : ''}
      </div>
      <div class="metric-strip">
        ${vs ? `<div class="metric-cell" title="${escapeHtml(String(vs.note || ''))}"><div class="k">Straddle IV / VIX</div><div class="v ${hasNum(vs.ivToVixRatio) && Number(vs.ivToVixRatio) >= 1.15 ? 'bear' : hasNum(vs.ivToVixRatio) && Number(vs.ivToVixRatio) <= 0.85 ? 'bull' : ''}">${fmtN(vs.ivToVixRatio, 2)}× <small>(${fmtN(vs.straddleImpliedIv, 1)}%)</small></div></div>` : ''}
        ${vs ? `<div class="metric-cell" title="India VIX implied 1-day move (VIX / √252) vs live ATM straddle %"><div class="k">VIX 1d / Straddle</div><div class="v">${fmtN(vs.vixDailyPct, 2)}% <small>/ ${fmtN(vs.straddlePct, 2)}%</small></div></div>` : ''}
        ${rnd ? `<div class="metric-cell" title="${escapeHtml(`Breeden-Litzenberger RND (${rnd.strikesUsed} strikes, ${rnd.smoother}); P(>Spot)=${rnd.probAboveSpot}%, Ex.Kurt=${rnd.impliedExcessKurtosis}`)}"><div class="k">Implied Tails</div><div class="v ${rnd.isBimodal ? 'bear' : ''}">${rnd.isBimodal ? 'Bimodal' : escapeHtml(String(rnd.tailFatness || 'Normal'))} <small>(${rnd.impliedSkewness >= 0 ? '+' : ''}${fmtN(rnd.impliedSkewness, 2)} sk)</small></div></div>` : ''}
        ${rnd ? `<div class="metric-cell" title="Implied excess kurtosis and risk-neutral probability of finishing above spot"><div class="k">Kurt / P(&gt;Spot)</div><div class="v">${rnd.impliedExcessKurtosis >= 0 ? '+' : ''}${fmtN(rnd.impliedExcessKurtosis, 2)} <small>/ ${fmtN(rnd.probAboveSpot, 1)}%</small></div></div>` : ''}
        ${disp ? `<div class="metric-cell" title="${escapeHtml(String(disp.summary || ''))}"><div class="k">Dispersion (Stk−Idx)</div><div class="v">${disp.dispersionSpread >= 0 ? '+' : ''}${fmtN(disp.dispersionSpread, 1)}% <small>${disp.impliedCorrelation != null ? `(ρ ${fmtN(disp.impliedCorrelation, 2)})` : ''}</small></div></div>` : ''}
        ${micro ? `<div class="metric-cell" title="${escapeHtml(`${micro.summary || ''} (${micro.bias || ''})`)}"><div class="k">Book Imb (CE/PE)</div><div class="v">${micro.ceImbalance != null ? `${micro.ceImbalance >= 0 ? '+' : ''}${fmtN(micro.ceImbalance, 2)}` : '—'} <small>/ ${micro.peImbalance != null ? `${micro.peImbalance >= 0 ? '+' : ''}${fmtN(micro.peImbalance, 2)}` : '—'}</small></div></div>` : ''}
        ${micro && (micro.ceAvgSpreadPct != null || micro.peAvgSpreadPct != null) ? `<div class="metric-cell" title="Average relative bid-ask spread across near-ATM strikes"><div class="k">Spread (CE/PE)</div><div class="v ${micro.spreadWidening ? 'bear' : ''}">${micro.ceAvgSpreadPct != null ? `${fmtN(micro.ceAvgSpreadPct, 2)}%` : '—'} <small>/ ${micro.peAvgSpreadPct != null ? `${fmtN(micro.peAvgSpreadPct, 2)}%` : '—'}</small></div></div>` : ''}
        ${micro && micro.hasAggFlow ? `<div class="metric-cell" title="Snapshot-approximated quote-rule aggressive flow delta (Buy − Sell volume)"><div class="k">Agg Flow Δ (approx)</div><div class="v">CE ${fmtI(micro.ceAggDelta)} <small>/ PE ${fmtI(micro.peAggDelta)}</small></div></div>` : ''}
        ${liqPull ? `<div class="metric-cell" title="${escapeHtml(String(liqPull.summary || ''))}"><div class="k">Liquidity Pull</div><div class="v ${liqPull.direction === 'BULLISH' ? 'bull' : 'bear'}">${escapeHtml(String(liqPull.direction))}</div></div>` : ''}
        ${cobPrints.length ? `<div class="metric-cell" title="${escapeHtml(`Heuristic flush co-movement: ${cobPrints[0].pattern || ''}`)}"><div class="k">COB Prints (approx)</div><div class="v">${cobPrints.length} <small>${escapeHtml(String((cobPrints[0].pattern || '').replace(' (approx)', '')))}</small></div></div>` : ''}
        ${rna ? `<div class="metric-cell" title="${escapeHtml(`Nearest ${rna.nearestRoundTier || 'round'} strike (${rna.nearestRoundStrike}); round strikes hold ${rna.roundOiSharePct != null ? `${rna.roundOiSharePct}%` : '—'} of OI`)}"><div class="k">Round Anchor</div><div class="v ${rna.inMagnetZone ? 'gv-pin-active' : ''}">${fmtI(rna.nearestRoundStrike)} <small>(${rna.distancePts >= 0 ? '+' : ''}${fmtN(rna.distancePts, 0)})</small></div></div>` : ''}
        ${rna && hasNum(rna.clusteringRatio) ? `<div class="metric-cell" title="Average OI at psychological round strikes divided by adjacent non-round strikes"><div class="k">Round OI Cluster</div><div class="v ${Number(rna.clusteringRatio) >= 1.3 ? 'gv-pin-active' : ''}">${fmtN(rna.clusteringRatio, 2)}×</div></div>` : ''}
        ${stt && stt.isExpiryDay ? `<div class="metric-cell" title="${escapeHtml(String(stt.summary || ''))}"><div class="k">0DTE STT Trap</div><div class="v ${stt.severity === 'critical' || stt.severity === 'high' ? 'bear' : ''}">${escapeHtml(String(stt.severity || 'active').toUpperCase())}${stt.lastHourActive ? ' · ITM!' : ''}</div></div>` : ''}
        ${ps ? `<div class="metric-cell" title="${escapeHtml(String(ps.summary || ''))}"><div class="k">Phys. Settle</div><div class="v ${ps.severity === 'critical' || ps.severity === 'high' ? 'bear' : 'gv-pin-active'}">${escapeHtml(String(ps.severity || 'watch').toUpperCase())} <small>(${fmtN(ps.dte, 1)}d)</small></div></div>` : ''}
        ${mc ? `<div class="metric-cell" title="${escapeHtml(String(mc.summary || ''))}"><div class="k">Margin Cascade</div><div class="v ${mc.active ? 'bear' : mc.watch ? 'gv-pin-active' : 'bull'}">${mc.active ? `ALERT (${escapeHtml(String(mc.side))})` : mc.watch ? `Watch (${escapeHtml(String(mc.side))})` : 'Normal'}</div></div>` : ''}
      </div>
    </div>` : '';

  const hog = safeD.higherOrderGreeks && safeD.higherOrderGreeks.available ? safeD.higherOrderGreeks : null;
  const arb = safeD.staticArbitrage && safeD.staticArbitrage.available ? safeD.staticArbitrage : null;
  const sticky = safeD.stickyRegime && safeD.stickyRegime.available ? safeD.stickyRegime : null;
  const box = safeD.boxSpreadRate && safeD.boxSpreadRate.available ? safeD.boxSpreadRate : null;
  const svi = safeD.sviFit && safeD.sviFit.available ? safeD.sviFit : null;
  const vsw = safeD.varSwapStrip && safeD.varSwapStrip.available ? safeD.varSwapStrip : null;
  const pca = safeD.surfacePca && safeD.surfacePca.available ? safeD.surfacePca : null;
  const rv = safeD.roughVol && safeD.roughVol.available ? safeD.roughVol : null;
  const tox = safeD.flowToxicity && safeD.flowToxicity.available ? safeD.flowToxicity : null;
  const mrw = safeD.marginReliefWings && safeD.marginReliefWings.available ? safeD.marginReliefWings : null;
  const tf = safeD.tickFriction && safeD.tickFriction.available ? safeD.tickFriction : null;
  const hasFrontier = Boolean(hog || arb || sticky || box || svi || vsw || pca || rv || tox || mrw || tf);
  const frontierHtml = hasFrontier ? `
    <div class="gv-group">
      <div class="gv-group-head">
        <span>Frontier Surface, 3rd-Order Greeks &amp; Bedrock Proxies</span>
        ${sticky && sticky.regime ? `<span class="gv-regime-badge">${escapeHtml(String(sticky.regime))}</span>` : ''}
      </div>
      <div class="metric-strip">
        ${hog ? `<div class="metric-cell" title="ATM Speed (dGamma/dSpot scaled per lot × spot)"><div class="k">Speed</div><div class="v">${fmtN(hog.atmSpeed, 4)}</div></div>` : ''}
        ${hog ? `<div class="metric-cell" title="ATM Zomma (dGamma/dVol per 1% IV × lot)"><div class="k">Zomma</div><div class="v">${fmtN(hog.atmZomma, 4)}</div></div>` : ''}
        ${hog ? `<div class="metric-cell" title="ATM Color (dGamma/dTime per day × lot)"><div class="k">Color / day</div><div class="v">${fmtN(hog.atmColor, 4)}</div></div>` : ''}
        ${hog ? `<div class="metric-cell" title="ATM Vomma (dVega/dVol per 1%² × lot)"><div class="k">Vomma</div><div class="v">${fmtN(hog.atmVomma, 3)}</div></div>` : ''}
        ${hog ? `<div class="metric-cell" title="ATM Ultima (dVomma/dVol × lot)"><div class="k">Ultima</div><div class="v">${fmtN(hog.atmUltima, 3)}</div></div>` : ''}
        ${svi ? `<div class="metric-cell" title="${escapeHtml(`SVI ρ=${svi.params?.rho ?? '—'}, σ=${svi.params?.sigma ?? '—'}, RMSE=${svi.rmseIvPct}% IV, butterfly-safe=${svi.butterflySafe}`)}"><div class="k">SVI Fit RMSE</div><div class="v ${svi.butterflySafe ? 'bull' : 'bear'}">${fmtN(svi.rmseIvPct, 2)}% <small>${svi.butterflySafe ? 'OK' : 'arb'}</small></div></div>` : ''}
        ${arb ? `<div class="metric-cell" title="${escapeHtml(`Butterfly violations: ${arb.butterflyCount}, Calendar inversions: ${arb.calendarCount}`)}"><div class="k">Static Arb</div><div class="v ${arb.status === 'Arbitrage Flag' ? 'bear' : 'bull'}">${arb.status === 'Arbitrage Flag' ? `${arb.butterflyCount}F/${arb.calendarCount}C` : 'Clean'}</div></div>` : ''}
        ${box ? `<div class="metric-cell" title="${escapeHtml(`Implied box financing rate across ${box.pairsUsed} pairs (${box.priceBasis}) vs ${box.benchmarkRatePct}% benchmark`)}"><div class="k">Box Rate</div><div class="v">${fmtN(box.impliedRatePct, 2)}% <small>(${box.spreadBps >= 0 ? '+' : ''}${box.spreadBps}bp)</small></div></div>` : ''}
        ${vsw ? `<div class="metric-cell" title="${escapeHtml(String(vsw.summary || ''))}"><div class="k">VarSwap Strip</div><div class="v ${vsw.active ? 'gv-pin-active' : ''}">${vsw.active ? 'ACTIVE' : 'Normal'} <small>(${Math.round(vsw.putBreadthPct)}/${Math.round(vsw.callBreadthPct)}%)</small></div></div>` : ''}
        ${pca ? `<div class="metric-cell" title="${escapeHtml(`PCA Level/Slope/Curvature (${pca.samples} samples)${pca.pcaReady ? ` · PC1 ${pca.pc1VarPct}% / PC2 ${pca.pc2VarPct}% / PC3 ${pca.pc3VarPct}%` : ''}`)}"><div class="k">IV PCA${pca.regimeShift ? ' ⚠' : ''}</div><div class="v ${pca.regimeShift ? 'bear' : ''}">${pca.regimeShift ? `${escapeHtml(String(pca.dominantFactor))} shift` : `${fmtN(pca.level, 1)} / ${fmtN(pca.slope, 1)}`}</div></div>` : ''}
        ${rv ? `<div class="metric-cell" title="${escapeHtml(`Skew power law α=${rv.skewPowerLawExp} (${rv.skewBasis}, ${rv.expiriesUsed} expiries) — ${rv.regime}`)}"><div class="k">Hurst Proxy</div><div class="v ${rv.hurstProxy <= 0.25 ? 'gv-pin-active' : ''}">H ${fmtN(rv.hurstProxy, 2)} <small>(α ${rv.skewPowerLawExp >= 0 ? '+' : ''}${fmtN(rv.skewPowerLawExp, 2)})</small></div></div>` : ''}
        ${tox ? `<div class="metric-cell" title="${escapeHtml(`Snapshot-approx VPIN (${tox.bucketsReady} buckets), Kyle's λ=${tox.kylesLambda ?? '—'} pts/1k vol`)}"><div class="k">VPIN (approx)</div><div class="v ${tox.toxicityRegime === 'High Toxicity' ? 'bear' : tox.toxicityRegime === 'Elevated' ? 'gv-pin-active' : ''}">${tox.vpin != null ? fmtN(tox.vpin, 2) : '—'} <small>${escapeHtml(String(tox.toxicityRegime))}</small></div></div>` : ''}
        ${mrw ? `<div class="metric-cell" title="${escapeHtml(String(mrw.summary || ''))}"><div class="k">Margin-Relief Wings</div><div class="v ${mrw.active ? 'gv-pin-active' : ''}">${mrw.active ? `${mrw.wingCount} active` : 'None'}</div></div>` : ''}
        ${tf ? `<div class="metric-cell" title="${escapeHtml(`₹${tf.tickSize} tick floor median ${tf.medianTickFloorPct}%; ${tf.tickBoundCount} tight 1–2 tick legs`)}"><div class="k">Tick Friction</div><div class="v ${tf.highFrictionCount > 0 ? 'gv-pin-active' : ''}">${tf.highFrictionCount} <small>≥5% (${fmtN(tf.medianTickFloorPct, 2)}%)</small></div></div>` : ''}
      </div>
    </div>` : '';

  const meta = safeD.metaHypothesis && safeD.metaHypothesis.available ? safeD.metaHypothesis : null;
  const hypothesisHtml = meta ? `
    <div class="gv-hypothesis-bar tone-${escapeHtml(String(meta.tone || 'neutral'))}" title="${escapeHtml(String(meta.rationale || ''))}">
      <span class="gv-hyp-label">Primary Hypothesis</span>
      <strong class="gv-hyp-value">${escapeHtml(String(meta.hypothesis || ''))}</strong>
      ${meta.crowdedTrap ? `<span class="gv-regime-badge bear" title="${escapeHtml(`Goodhart / squeeze risk: ${(meta.crowdingCues || []).join(' · ')}`)}">Crowded / Trap Risk</span>` : ''}
      <span class="gv-hyp-rationale">${escapeHtml(String(meta.rationale || ''))}</span>
    </div>` : '';

  const labAlertCount = meta ? Number(meta.alertCount || 0) : 0;
  const labSummaryTxt = labAlertCount > 0
    ? `${labAlertCount} active alert${labAlertCount === 1 ? '' : 's'}${meta && Array.isArray(meta.alerts) && meta.alerts.length ? ` · ${meta.alerts.join(', ')}` : ''}`
    : 'Microstructure, RND, SVI, 3rd-order Greeks & bedrock proxies';
  const quantLabHtml = (quantSignalsHtml || frontierHtml) ? `
    <details class="gv-quant-lab">
      <summary>
        <span>Advanced Quant Lab</span>
        <span class="gv-quant-lab-summary${labAlertCount > 0 ? ' has-alerts' : ''}">${escapeHtml(labSummaryTxt)}</span>
      </summary>
      <div class="gv-quant-lab-body">
        ${quantSignalsHtml}
        ${frontierHtml}
      </div>
    </details>` : '';

  // ── 10-Second Decision Matrix (pure presentation over existing fields) ──
  const tenSecHtml = (() => {
    const chainRows = Array.isArray(safeD.chain) ? safeD.chain : [];
    const atmNum = hasNum(safeD.atm) ? Number(safeD.atm) : null;
    const spotNum = hasNum(safeD.spot) ? Number(safeD.spot) : null;
    let ceAtmDoi = null, peAtmDoi = null;
    if (chainRows.length && atmNum != null) {
      const sorted = chainRows.filter((r) => r && hasNum(r.strike)).sort((a, b) => Number(a.strike) - Number(b.strike));
      const atmIdx = sorted.reduce((best, r, i) => (
        Math.abs(Number(r.strike) - atmNum) < Math.abs(Number(sorted[best].strike) - atmNum) ? i : best
      ), 0);
      const band = sorted.slice(Math.max(0, atmIdx - 2), atmIdx + 3);
      if (band.length) {
        ceAtmDoi = band.reduce((s, r) => s + (hasNum(r.ceChgOI) ? Number(r.ceChgOI) : 0), 0);
        peAtmDoi = band.reduce((s, r) => s + (hasNum(r.peChgOI) ? Number(r.peChgOI) : 0), 0);
      }
    }
    const doiDiff = (ceAtmDoi != null && peAtmDoi != null) ? peAtmDoi - ceAtmDoi : null;
    const doiTotalAbs = (ceAtmDoi != null && peAtmDoi != null) ? Math.abs(ceAtmDoi) + Math.abs(peAtmDoi) : 0;
    const doiBalanced = doiDiff != null && doiTotalAbs > 0 ? Math.abs(doiDiff) / doiTotalAbs < 0.25 : false;
    const doiUnwinding = (ceAtmDoi != null && ceAtmDoi < 0) || (peAtmDoi != null && peAtmDoi < 0);
    const doiAdding = (ceAtmDoi != null && ceAtmDoi > 0) || (peAtmDoi != null && peAtmDoi > 0);
    const doiLabel = ceAtmDoi == null ? '—' : `CE ${ceAtmDoi >= 0 ? '+' : '−'}${fmtK(Math.abs(ceAtmDoi))} / PE ${peAtmDoi >= 0 ? '+' : '−'}${fmtK(Math.abs(peAtmDoi))}`;

    const ipc = safeD.ivPremiumContext && safeD.ivPremiumContext.available ? safeD.ivPremiumContext : null;
    const ceIvChg = ipc && ipc.ce && hasNum(ipc.ce.ivChange) ? Number(ipc.ce.ivChange) : null;
    const peIvChg = ipc && ipc.pe && hasNum(ipc.pe.ivChange) ? Number(ipc.pe.ivChange) : null;
    const ivDirNum = ceIvChg != null && peIvChg != null ? (ceIvChg + peIvChg) / 2 : (hasVixPct ? Number(safeD.indiaVixChgPct) : null);
    const ivRising = ivDirNum != null && ivDirNum > 0.2;
    const ivFalling = ivDirNum != null && ivDirNum < -0.2;
    const ivDirTxt = ivDirNum == null ? '—' : `${ivDirNum >= 0 ? '+' : ''}${fmtN(ivDirNum, 2)}% ${ivRising ? '↑' : ivFalling ? '↓' : '→'}`;

    const ceWall = hasNum(safeD.ceWall) ? Number(safeD.ceWall) : null;
    const peWall = hasNum(safeD.peWall) ? Number(safeD.peWall) : null;
    const nearWall = spotNum != null && (
      (ceWall != null && Math.abs(spotNum - ceWall) / spotNum <= 0.004)
      || (peWall != null && Math.abs(spotNum - peWall) / spotNum <= 0.004)
    );

    const gammaLabel = flipStrike != null && spotNum != null
      ? (spotNum >= flipStrike ? '+GEX Pin' : '−GEX Break')
      : (totalGex != null ? (totalGex >= 0 ? '+GEX Pin' : '−GEX Break') : '—');
    const gammaCls = gammaLabel.startsWith('+') ? 'bull' : gammaLabel.startsWith('−') ? 'bear' : '';

    const ratios = safeD.volOiRatios && typeof safeD.volOiRatios === 'object' ? safeD.volOiRatios : {};
    const atmRatio = atmNum != null ? ratios[String(atmNum)] : null;
    const atmVolOi = atmRatio ? Math.max(Number(atmRatio.ce || 0), Number(atmRatio.pe || 0)) : null;
    const avgSp = micro && (micro.ceAvgSpreadPct != null || micro.peAvgSpreadPct != null)
      ? Math.max(Number(micro.ceAvgSpreadPct || 0), Number(micro.peAvgSpreadPct || 0))
      : null;

    let regime = 'Mixed / Wait';
    let bias = 'No clean matrix alignment — wait for ΔOI + IV confirmation';
    let cls = 'neutral';
    if (doiUnwinding && ivRising && nearWall) {
      regime = 'Short-Covering Squeeze';
      bias = 'Favor directional debit spreads / momentum with the break';
      cls = 'bear';
    } else if (nearWall && doiAdding && !ivRising) {
      regime = 'Strong Defense';
      bias = 'Favor fade / reversal using OI wall as stop-loss';
      cls = 'warn';
    } else if (doiBalanced && ivFalling && gammaLabel.startsWith('+')) {
      regime = 'Range / Pinning';
      bias = 'Favor credit spreads / iron condors inside ±EM';
      cls = 'bull';
    } else if (em == null && ceAtmDoi == null && ivDirNum == null) {
      return '';
    }

    return `<div class="gv-ten-sec tone-${cls}">
      <div class="gv-ten-sec-head">
        <span class="gv-hyp-label">10-Second Read</span>
        <strong class="gv-ten-sec-regime">${escapeHtml(regime)}</strong>
        <span class="gv-ten-sec-bias">${escapeHtml(bias)}</span>
      </div>
      <div class="gv-ten-sec-grid">
        <div><span>ATM ±2 ΔOI</span><strong>${escapeHtml(doiLabel)}</strong></div>
        <div><span>ATM Straddle</span><strong>${em ? `±${fmtN(em.move, 1)} (${em.movePct != null ? `${em.movePct.toFixed(2)}%` : '—'})` : '—'}</strong></div>
        <div><span>IV Dir</span><strong>${escapeHtml(ivDirTxt)}</strong></div>
        <div><span>Gamma Zone</span><strong class="${gammaCls}">${escapeHtml(gammaLabel)}</strong></div>
        <div><span>Vol/OI · Spread</span><strong>${atmVolOi != null ? `${fmtN(atmVolOi, 2)}×` : '—'}${avgSp != null ? ` · ${fmtN(avgSp, 2)}%` : ''}</strong></div>
      </div>
    </div>`;
  })();

  return `<div class="gv-hub">
    ${hypothesisHtml}
    ${tenSecHtml}
    ${evidenceHtml}
    <div class="gv-core-grid">
    <div class="gv-group">
      <div class="gv-group-head">
        <span>Volatility Regime</span>
        ${regimeLabel ? `<span class="gv-regime-badge ${regimeCls}">${escapeHtml(regimeLabel)}</span>` : ''}
      </div>
      <div class="metric-strip">
        <div class="metric-cell"><div class="k">India VIX</div><div class="v">${hasVix ? `${fmtN(vixNum, 2)}${hasVixPct ? ` <small class="${Number(safeD.indiaVixChgPct) >= 0 ? 'bull' : 'bear'}">${Number(safeD.indiaVixChgPct) >= 0 ? '▲' : '▼'}${Math.abs(Number(safeD.indiaVixChgPct)).toFixed(2)}%</small>` : ''}` : '—'}</div></div>
        <div class="metric-cell"><div class="k">ATM IV</div><div class="v">${hasIv ? `${fmtN(safeD.atmIV, 2)}%` : '—'}</div></div>
        <div class="metric-cell"><div class="k">HV (30d)</div><div class="v">${hasHv ? `${fmtN(safeD.hv30, 2)}%` : '—'}</div></div>
        <div class="metric-cell"><div class="k">IV vs HV</div><div class="v ${ivVsHv == null ? '' : ivVsHv >= 0 ? 'bear' : 'bull'}">${ivVsHv == null ? '—' : `${fmtSigned(ivVsHv, 2, '%')} ${richCheap}`}</div></div>
        <div class="metric-cell" title="IV Rank compares current ATM implied volatility with daily observations from the last 45 calendar days. It appears after at least two distinct IV observations; saved history continues accumulating up to 252 sessions."><div class="k">IV Rank (45d)</div><div class="v">${hasRank ? `${Math.round(Number(safeD.ivRank))}/100` : 'Insufficient history'}${Number(safeD.ivRankSamples) > 0 ? ` <small>${Number(safeD.ivRankSamples)} samples</small>` : ''}</div></div>
        <div class="metric-cell" title="True IV Percentile: % of prior ATM observations with lower IV"><div class="k">IV Percentile</div><div class="v">${hasIvp ? `${Math.round(Number(safeD.ivPercentile))}%` : '—'}</div></div>
        ${em ? `<div class="metric-cell" title="${escapeHtml(`${em.basis === 'straddle' ? 'ATM straddle' : '1σ IV'} expected move: ${fmtN(em.lower, 2)} – ${fmtN(em.upper, 2)}`)}"><div class="k">Expected Move</div><div class="v gv-em-val">±${fmtN(em.move, 2)}${em.movePct != null ? ` (${em.movePct.toFixed(2)}%)` : ''}</div></div>` : ''}
      </div>
    </div>

    <div class="gv-group">
      <div class="gv-group-head">
        <span>Skew &amp; Term Structure</span>
        ${skewRegime ? `<span class="gv-regime-badge">${escapeHtml(skewRegime)}</span>` : ''}
      </div>
      <div class="metric-strip">
        <div class="metric-cell"><div class="k">25Δ Wing Skew</div><div class="v ${wingSkew == null ? '' : wingSkew >= 1 ? 'bear' : wingSkew <= -1 ? 'bull' : ''}" title="OTM 25-delta Put IV minus OTM 25-delta Call IV">${wingSkew == null ? '—' : fmtSigned(wingSkew, 2, '%')}</div></div>
        <div class="metric-cell"><div class="k">ATM IV Skew</div><div class="v ${atmIvSkew == null ? '' : atmIvSkew >= 1 ? 'bear' : atmIvSkew <= -1 ? 'bull' : ''}" title="ATM Put IV minus ATM Call IV">${atmIvSkew == null ? '—' : fmtSigned(atmIvSkew, 2, '%')}</div></div>
        ${smileSlope != null ? `<div class="metric-cell"><div class="k">Smile Slope</div><div class="v" title="Average 25-delta wing IV minus ATM IV">${fmtSigned(smileSlope, 2, '%')}</div></div>` : ''}
      </div>
      ${termHtml}
    </div>

    <div class="gv-group">
      <div class="gv-group-head"><span>ATM Greeks (1st-order)${escapeHtml(atmLabel)}</span></div>
      <div class="metric-strip">
        <div class="metric-cell"><div class="k">Delta</div><div class="v">${hasNum(safeD.atmDelta) ? fmtN(safeD.atmDelta, 4) : '—'}</div></div>
        <div class="metric-cell" title="Per-lot gamma for a 1% spot move (bs_gamma × lot × spot / 100)"><div class="k">Gamma (1% spot/lot)</div><div class="v">${hasNum(safeD.atmGamma) ? fmtN(safeD.atmGamma, 4) : '—'}</div></div>
        <div class="metric-cell" title="Daily ATM call time decay per unit (₹/day). Home chip shows combined CE+PE straddle %/day."><div class="k">Theta / day (CE)</div><div class="v bear">${hasAnyGreek && hasNum(safeD.atmTheta) ? fmtN(safeD.atmTheta, 2) : '—'}</div></div>
        <div class="metric-cell"><div class="k">Vega</div><div class="v">${hasNum(safeD.atmVega) ? fmtN(safeD.atmVega, 2) : '—'}</div></div>
      </div>
    </div>

    <div class="gv-group">
      <div class="gv-group-head">
        <span>Dealer Exposure (2nd-order &amp; Pin)</span>
        <button type="button" class="gv-action-link" onclick="typeof openGreeksModal==='function'&&openGreeksModal()">Full Strike Table ↗</button>
      </div>
      <div class="metric-strip">
        <div class="metric-cell" title="Net Gamma Exposure (₹B)"><div class="k">Total GEX</div><div class="v ${exposureCls(totalGex)}">${totalGex != null ? `${fmtSigned(totalGex, 3, 'B')}` : '—'}</div></div>
        <div class="metric-cell" title="Cumulative GEX zero-crossing strike"><div class="k">γ Flip</div><div class="v">${flipStrike != null ? fmtI(flipStrike) : '—'}</div></div>
        <div class="metric-cell" title="Aggregate Vanna Exposure per 1% IV move (OI × Vanna × 0.01 × Spot, ₹B)"><div class="k">VEX (per 1% IV)</div><div class="v ${exposureCls(totalVex)}">${totalVex != null ? fmtSigned(totalVex, 3, 'B') : '—'}</div></div>
        <div class="metric-cell" title="Aggregate Charm Exposure per calendar day (OI × Charm ÷ 365 × Spot, ₹B)"><div class="k">CEX (per day)</div><div class="v ${exposureCls(totalCex)}">${totalCex != null ? fmtSigned(totalCex, 3, 'B') : '—'}</div></div>
        <div class="metric-cell" title="Dominant |GEX| strike (highlighted within 2 DTE)"><div class="k">Gamma Pin</div><div class="v${pinActive ? ' gv-pin-active' : ''}">${pinStrike != null ? `${fmtI(pinStrike)}${pinActive ? ' · active' : ''}` : '—'}</div></div>
      </div>
    </div>
    </div>
    ${quantLabHtml}
  </div>`;
}

// ── top-level wrapper ──
ChainView.prototype.buildVolatilityHtml = function(d) {
  return `
  <details class="card" id="volatility-card" open>
    <summary onclick="if(event.target.closest('.gv-summary-link'))return;if(!this.parentElement.open)requestAnimationFrame(()=>app.ui.scrollExpandedCardIntoView(this.parentElement))">
      <div class="card-head"><span class="ic">📉</span>Greeks, Skew &amp; Volatility Hub<span class="fill"></span></div>
      <button type="button" class="gv-action-link gv-summary-link" onclick="event.preventDefault();event.stopPropagation();openIvSurfaceModal()"
         aria-label="Open IV Surface Details — view full surface" title="Open full IV surface">IV Surface ↗</button>
      <span class="chev">▶</span>
    </summary>
    <div class="detail-body">
      <div class="section-card sc-neutral" style="min-width:0;">
        <div style="padding:2px 0;">${_volIvRankHtml(d)}</div>
      </div>
    </div>
  </details>`;
};
