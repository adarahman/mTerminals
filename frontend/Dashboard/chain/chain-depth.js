// ============================================================
// chain-depth.js
// Phase 2 chain-view decomposition — see chain-view.js's header comment
// for the full split rationale and load-order requirement (this file
// must load after chain-view.js, and before dashboard.js).
//
// This file holds everything to do with per-strike row/depth data: the
// dense chain's payload -> row mapping and its expanded per-strike detail
// panel (ChainDenseView), plus the right-hand analytics panel and its own
// Bid/Ask depth box (RightPanelView). Moved verbatim from chain-views.js.
//
// tickFill() also lives here (merged in from the now-deleted chain-utils.js,
// which existed as a separate file for exactly this one method) — it's the
// striped-gradient helper used by the OI/ΔOI/velocity bars below and in the
// right-hand analytics panel, i.e. every call site was already in this file.
//
// NOTE: declared as a plain function, not ChainDenseView.prototype.tickFill
// (which is how it lived in the old chain-utils.js). Every call site below
// (RightPanelView.prototype.renderRightPanel, .rpBar) calls it bare —
// tickFill(clr), never this.tickFill(clr) — and RightPanelView is a
// different class than ChainDenseView, so a bare call could never have
// resolved to a ChainDenseView.prototype method in the first place. This
// was a pre-existing bug in chain-utils.js (a ReferenceError the moment
// renderRightPanel()/rpBar() ran), not something introduced by this merge.
// tickFill takes no `this`, so a plain function is also the more correct
// shape: nothing here is genuinely ChainDenseView-specific.
// ============================================================

function tickFill(clr) {
    return `repeating-linear-gradient(90deg, ${clr} 0px, ${clr} 2px, transparent 2px, transparent 4px)`;
}

ChainDenseView.prototype.mapPayloadToRows = function(payload) {
    const chainArr = payload.chain || [];
    const expiryKey = payload.expiry || "";
    const velLookup = buildVelocityLookup(payload);
    // Resolved ATM strike, same helper used everywhere else in this file
    // (IV surface, GEX table, etc.) to fall back past a possibly-unset
    // per-row `.atm` flag — see activeAtm() in dashboard.js for the
    // fallback chain (payload.atm -> row.atm -> row.atmStrike -> nearest
    // strike to spot). Without this, isAtm below was `!!row.atm` only,
    // which is false for every row whenever the backend doesn't stamp
    // that flag on the chain rows themselves.
    const atmStrike = (typeof activeAtm === "function") ? activeAtm(payload) : payload.atm;

    let totalCeOi = 0, totalPeOi = 0;
    chainArr.forEach((r) => {
      totalCeOi += r.ceOI || 0;
      totalPeOi += r.peOI || 0;
    });

    const rows = chainArr.map((row) => {
      const rowKey = expiryKey + "_" + row.strike;
      const vel = velLookup[row.strike] || {};
      const prev = this.prevSnapshot[rowKey] || {};

      const ceIvChg = prev.ceIV != null && row.ceIV != null ? +(row.ceIV - prev.ceIV).toFixed(2) : null;
      const peIvChg = prev.peIV != null && row.peIV != null ? +(row.peIV - prev.peIV).toFixed(2) : null;
      const ceVolVel = prev.ceVol != null && row.ceVol != null ? row.ceVol - prev.ceVol : null;
      const peVolVel = prev.peVol != null && row.peVol != null ? row.peVol - prev.peVol : null;
      const ceLtpChg = row.ceChg != null ? row.ceChg : null;
      const peLtpChg = row.peChg != null ? row.peChg : null;

      const ce = {
        iv: row.ceIV, ivChg: ceIvChg, vol: row.ceVol, volChg: row.ceVolChg,
        volPct: row.ceOI ? (((row.ceVol || 0) / row.ceOI) * 100).toFixed(1) : null,
        ltp: row.ceLTP, chg: ceLtpChg, oi: row.ceOI, oiChg: row.ceChgOI,
        oiVel: vel.ceVel, velTrend: vel.ceTrend, volVel: ceVolVel, signal: row.ceSignal,
        bid: row.ceBid, bidQty: row.ceBidQty, ask: row.ceAsk, askQty: row.ceAskQty,
        totalBidQty: row.ceTotalBidQty, totalAskQty: row.ceTotalAskQty,
        // oi.capital_metrics fields (see mTerminals_json.py's _build_chain_rows) —
        // premiumLocked = OI x LTP, capitalFlow = day-session ChgOI x LTP.
        premiumLocked: row.cePremiumLocked,
        capitalFlow: (row.ceChgOI != null && row.ceLTP != null && Number.isFinite(Number(row.ceChgOI)) && Number.isFinite(Number(row.ceLTP)))
          ? Number(row.ceChgOI) * Number(row.ceLTP) : row.ceCapitalFlow,
      };
      const pe = {
        iv: row.peIV, ivChg: peIvChg, vol: row.peVol, volChg: row.peVolChg,
        volPct: row.peOI ? (((row.peVol || 0) / row.peOI) * 100).toFixed(1) : null,
        ltp: row.peLTP, chg: peLtpChg, oi: row.peOI, oiChg: row.peChgOI,
        oiVel: vel.peVel, velTrend: vel.peTrend, volVel: peVolVel, signal: row.peSignal,
        bid: row.peBid, bidQty: row.peBidQty, ask: row.peAsk, askQty: row.peAskQty,
        totalBidQty: row.peTotalBidQty, totalAskQty: row.peTotalAskQty,
        premiumLocked: row.pePremiumLocked,
        capitalFlow: (row.peChgOI != null && row.peLTP != null && Number.isFinite(Number(row.peChgOI)) && Number.isFinite(Number(row.peLTP)))
          ? Number(row.peChgOI) * Number(row.peLTP) : row.peCapitalFlow,
      };

      let pcr = ce.oi && pe.oi ? pe.oi / Math.max(ce.oi, 1) : null;
      let pcrChg = null;
      if (ce.oi != null && pe.oi != null && ce.oiChg != null && pe.oiChg != null) {
        const prevCe = ce.oi - ce.oiChg;
        const prevPe = pe.oi - pe.oiChg;
        pcrChg = (pcr != null && prevCe > 0 && prevPe > 0)
          ? pcr - (prevPe / prevCe)
          : null;
      }

      return {
        strike: row.strike, isAtm: !!row.atm || row.strike === atmStrike,
        // Canonical institutional primitive from backend/oi/footprint_score.py.
        // The standalone D-05 surface must present this value rather than
        // re-running its own institutional threshold engine.
        footprintScore: row.footprintScore,
        pcr: pcr != null ? pcr.toFixed(2) : "—",
        pcrChg: pcrChg != null ? sign(pcrChg.toFixed(2)) : "—",
        ce, pe, totalCeOi, totalPeOi,
      };
    });

    const newSnapshot = Object.assign({}, this.prevSnapshot);
    chainArr.forEach((r) => {
      newSnapshot[expiryKey + "_" + r.strike] = { ceIV: r.ceIV, peIV: r.peIV, ceVol: r.ceVol, peVol: r.peVol };
    });
    this.prevSnapshot = newSnapshot;

    return rows.sort((a, b) => a.strike - b.strike);
};

// NOTE on what this panel shows: LTP/IV/OI/OI-Velocity/Volume are already
// visible in the collapsed row directly above this panel (and
// PCR/Combined Signal in the strike cell + rightmost column), so
// repeating them here just made every expanded strike look identical at
// a glance. This panel only shows what ISN'T already on screen: Bid/Ask
// depth, the per-leg Greeks, Net GEX, and the per-leg (CE/PE) Signal.
//
// Phase 3 split: the calculations that used to live in this function body
// (hasGreeks, per-leg color/delta/gamma/theta/vega selection, bid/ask
// strings, Net GEX sign-based color) now live in
// buildStrikeDetailViewModel() (chain-view-models.js) as plain-object
// derivation; the markup itself now lives in renderStrikeDetailTemplate()
// (chain-templates.js). This method is kept as a thin wrapper — same
// signature, same return value — for any existing caller.
ChainDenseView.prototype.buildStrikeDetailHtml = function(r, g) {
    // No caller today passes maxOI (dead/legacy entry point — see
    // chain-view-models.js/chain-renderer.js comments: the live path is
    // buildRowsHtml -> buildChainRowViewModel -> buildStrikeDetailViewModel,
    // which already has the visible range's maxOI on hand). Fall back to
    // this single row's own larger leg so the new combined-OI-bar still
    // has something sane to size against if this wrapper is ever called
    // directly.
    const maxOI = Math.max(r.ce.oi || 0, r.pe.oi || 0, 1);
    return renderStrikeDetailTemplate(buildStrikeDetailViewModel(r, g, maxOI));
};

ChainDenseView.prototype.filterRowsByRange = function(rows) {
    if (currentRange === "all") return rows;
    const n = parseInt(currentRange, 10);
    const atmIndex = rows.findIndex((r) => r.isAtm);
    if (atmIndex === -1) return rows;
    return rows.slice(Math.max(0, atmIndex - n), atmIndex + n + 1);
};

ChainDenseView.prototype.buildVelocityLookup = function(payload) {
    const lookup = {};
    const windows = payload.oiVelocity || [];

    // Active-window scalar — unchanged from before. This is what the main
    // dashboard's own OI-velocity column / right-panel sum reads (via
    // row.ce.oiVel / row.pe.oiVel), and it always reflects whichever single
    // 5m/15m/30m window the sidebar toggle currently has selected.
    const activeWin = windows.find((w) => w.window === this.velocityWindowMin);
    if (activeWin && activeWin.rows) {
      activeWin.rows.forEach((r) => {
        lookup[r.strike] = lookup[r.strike] || {};
        lookup[r.strike].ceVel = r.ceDOI;
        lookup[r.strike].peVel = r.peDOI;
      });
    }

    // All-windows trend arrays, fixed [5m, 15m, 30m] order. Feeds
    // row.ce.velTrend / row.pe.velTrend, consumed by the standalone
    // Option Chain tab's tri-bar velocity sparkline (option-chain.js's
    // velBars()), which needs all three windows at once rather than just
    // whichever one is currently active on the main dashboard.
    const TREND_WINDOWS = [5, 15, 30];
    TREND_WINDOWS.forEach((winMin, idx) => {
      const wBlock = windows.find((w) => w.window === winMin);
      if (!wBlock || !wBlock.rows) return;
      wBlock.rows.forEach((r) => {
        lookup[r.strike] = lookup[r.strike] || {};
        if (!lookup[r.strike].ceTrend) lookup[r.strike].ceTrend = [null, null, null];
        if (!lookup[r.strike].peTrend) lookup[r.strike].peTrend = [null, null, null];
        lookup[r.strike].ceTrend[idx] = r.ceDOI;
        lookup[r.strike].peTrend[idx] = r.peDOI;
      });
    });

    return lookup;
};

ChainDenseView.prototype.selectDepthStrike = function(strike) {
    _selectedDepthStrike = _selectedDepthStrike === strike ? null : strike;
    if (app.chainDense.lastRows) {
      const _visRows = filterRowsByRange(app.chainDense.lastRows);
      buildRowsHtml(_visRows);
      renderRightPanel(_visRows);
      if (_greeksVisible) document.querySelectorAll('[id^="grk-row-"]').forEach((el) => { el.style.display = ""; });
    }
};

RightPanelView.prototype.renderRightPanel = function(rows) {
    const el = document.getElementById("rightPanel");
    if (!el) return;
    if (!rows || !rows.length) { el.innerHTML = ""; return; }

    const totCeOI = rows.reduce((s, r) => s + (r.ce.oi || 0), 0);
    const totPeOI = rows.reduce((s, r) => s + (r.pe.oi || 0), 0);
    const totCeDOI = rows.reduce((s, r) => s + (r.ce.oiChg || 0), 0);
    const totPeDOI = rows.reduce((s, r) => s + (r.pe.oiChg || 0), 0);
    const totCeVel = rows.reduce((s, r) => s + (r.ce.oiVel || 0), 0);
    const totPeVel = rows.reduce((s, r) => s + (r.pe.oiVel || 0), 0);
    const totCeVol = rows.reduce((s, r) => s + (r.ce.vol || 0), 0);
    const totPeVol = rows.reduce((s, r) => s + (r.pe.vol || 0), 0);
    const totCeVolChg = rows.reduce((s, r) => s + (r.ce.volChg || 0), 0);
    const totPeVolChg = rows.reduce((s, r) => s + (r.pe.volChg || 0), 0);
    const totCeVelVol = rows.reduce((s, r) => s + (r.ce.volVel || 0), 0);
    const totPeVelVol = rows.reduce((s, r) => s + (r.pe.volVel || 0), 0);

    const maxOIBox = Math.max(Math.abs(totCeDOI), Math.abs(totPeDOI), Math.abs(totCeVel), Math.abs(totPeVel), 1);
    const maxVolBox = Math.max(Math.abs(totCeVolChg), Math.abs(totPeVolChg), Math.abs(totCeVelVol), Math.abs(totPeVelVol), 1);

    const bullStrikes = rows.filter((r) => {
      const cs = chainCombinedSignal(r.ce.signal, r.pe.signal);
      return cs.cls === "sig-strongbull" || cs.cls === "sig-bull";
    }).length;
    const bearStrikes = rows.filter((r) => {
      const cs = chainCombinedSignal(r.ce.signal, r.pe.signal);
      return cs.cls === "sig-strongbear" || cs.cls === "sig-bear";
    }).length;
    const aggBias = bullStrikes > bearStrikes ? { label: "Bullish", cls: "sig-bull" }
      : bearStrikes > bullStrikes ? { label: "Bearish", cls: "sig-bear" }
      : { label: "Mixed", cls: "sig-mixed" };

    const panelPCR = totCeOI > 0 ? (totPeOI / totCeOI).toFixed(2) : "—";
    const pcrColor = parseFloat(panelPCR) >= 1.2 ? "var(--pos)" : parseFloat(panelPCR) <= 0.8 ? "var(--neg)" : "var(--oc-amber)";

    const netOI = totPeOI - totCeOI;
    const netDOI = totPeDOI - totCeDOI;
    const netVel = totPeVel - totCeVel;
    const netAbsMax = Math.max(Math.abs(netOI), Math.abs(netDOI), Math.abs(netVel), 1);
    const arpBarW = (v, max) => Math.max(Math.round((Math.abs(v) / max) * 158), 3);
    // arpClr removed — was using --ce/--pe (option-side identity colors
    // per theme.css), which is a semantic misuse for a sign indicator.
    // Now uses the shared signColor() from formatters.js (--pos/--neg).
    const ceShare = totCeOI + totPeOI > 0 ? Math.round((totCeOI / (totCeOI + totPeOI)) * 100) : 50;
    const peShare = 100 - ceShare;

    el.innerHTML = `
    <div class="rp-box">
      <div class="arp-row" style="padding-bottom:5px;margin-bottom:4px;border-bottom:1px solid var(--oc-border);">
        <span class="arp-key">Signal</span>
        <div class="arp-val"><span class="sig ${aggBias.cls}" style="font-size:10px;">${aggBias.label}</span><span style="font-size:9px;color:var(--text-faint);margin-left:4px;">${bullStrikes}↑ ${bearStrikes}↓</span></div>
      </div>
      <div class="arp-row"><span class="arp-key">Net OI</span><div class="arp-val"><span class="arp-num" style="color:${signColor(netOI)};">${netOI >= 0 ? "+" : ""}${fmt(netOI)}</span><div class="arp-bar" style="width:${arpBarW(netOI, netAbsMax)}px;background-image:${tickFill(signColor(netOI))};"></div></div></div>
      <div class="arp-row"><span class="arp-key">Session ΔOI</span><div class="arp-val"><span class="arp-num" style="color:${signColor(netDOI)};">${netDOI >= 0 ? "+" : ""}${fmt(netDOI)}</span><div class="arp-bar" style="width:${arpBarW(netDOI, netAbsMax)}px;background-image:${tickFill(signColor(netDOI))};"></div></div></div>
      <div class="arp-row"><span class="arp-key">Vel OI</span><div class="arp-val"><span class="arp-num" style="color:${signColor(netVel)};">${netVel >= 0 ? "+" : ""}${fmt(netVel)}</span><div class="arp-bar" style="width:${arpBarW(netVel, netAbsMax)}px;background-image:${tickFill(signColor(netVel))};"></div></div></div>
      <div style="padding-top:5px;margin-top:4px;border-top:1px solid var(--oc-border);">
        <div style="margin-bottom:6px;">
          <div style="display:flex;justify-content:space-between;font-size:8px;font-family:var(--mono);margin-bottom:2px;padding:0 3px;">
            <span style="color:var(--ce);">CE ${ceShare}%</span>
            <span style="color:var(--text-faint);font-size:7px;text-transform:uppercase;letter-spacing:.05em;">OI Split</span>
            <span style="color:var(--pe);">PE ${peShare}%</span>
          </div>
          <div class="oi-flow-bar">
            <div class="oi-flow-ce" style="flex:${ceShare};"></div>
            <div class="oi-flow-pe" style="flex:${peShare};"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="arp-key">PCR <span style="font-size:8px;font-weight:400;text-transform:none;">(visible)</span></span>
          <span style="font-size:14px;font-weight:700;font-family:var(--mono);color:${pcrColor};">${panelPCR}</span>
        </div>
      </div>
    </div>

    <div class="rp-box">
      <div class="crp-title" style="display:flex;justify-content:space-between;align-items:center;">
        <span>OI Analytics <span style="color:var(--text-faint);font-weight:400;">(${this.velocityWindowMin}m)</span></span>
      </div>
      <div style="display:grid;grid-template-columns:60px 1fr 1fr;gap:2px;margin-bottom:4px;">
        <div></div><div class="crp-head-ce">CE</div><div class="crp-head-pe">PE</div>
      </div>
      <div class="crp-row"><span class="crp-label">OI</span><div class="crp-ce">${fmt(totCeOI)}</div><div class="crp-pe">${fmt(totPeOI)}</div></div>
      <div class="crp-row"><span class="crp-label">Session ΔOI</span>${rpBar(totCeDOI, maxOIBox, totCeDOI >= 0 ? "var(--pe)" : "var(--ce)")}${rpBar(totPeDOI, maxOIBox, totPeDOI >= 0 ? "var(--ce)" : "var(--pe)")}</div>
      <div class="crp-row"><span class="crp-label">${this.velocityWindowMin}m OI Vel</span>${rpBar(totCeVel, maxOIBox, totCeVel >= 0 ? "var(--pe)" : "var(--ce)")}${rpBar(totPeVel, maxOIBox, totPeVel >= 0 ? "var(--ce)" : "var(--pe)")}</div>
    </div>

    <div class="rp-box">
      <div class="crp-title">Volume Analytics <span style="color:var(--text-faint);font-weight:400;">(live)</span></div>
      <div style="display:grid;grid-template-columns:60px 1fr 1fr;gap:2px;margin-bottom:4px;">
        <div></div><div class="crp-head-ce">CE</div><div class="crp-head-pe">PE</div>
      </div>
      <div class="crp-row"><span class="crp-label">Vol</span><div class="crp-ce">${fmt(totCeVol)}</div><div class="crp-pe">${fmt(totPeVol)}</div></div>
      <div class="crp-row"><span class="crp-label">Vol Chg</span>${rpBar(totCeVolChg, maxVolBox, totCeVolChg >= 0 ? "var(--pe)" : "var(--ce)")}${rpBar(totPeVolChg, maxVolBox, totPeVolChg >= 0 ? "var(--ce)" : "var(--pe)")}</div>
      <div class="crp-row"><span class="crp-label">Vol Vel</span>${rpBar(totCeVelVol, maxVolBox, totCeVelVol >= 0 ? "var(--pe)" : "var(--ce)")}${rpBar(totPeVelVol, maxVolBox, totPeVelVol >= 0 ? "var(--ce)" : "var(--pe)")}</div>
    </div>

    ${buildDepthBoxHtml(rows)}`;
};

RightPanelView.prototype.buildDepthBoxHtml =function(rows) {
    const atmRow = rows.find((r) => r.isAtm) || rows[Math.floor(rows.length / 2)];
    const pinnedRow = _selectedDepthStrike != null ? rows.find((r) => r.strike === _selectedDepthStrike) : null;
    const depthRow = pinnedRow || atmRow;
    if (!depthRow) return "";

    const isPinned = !!pinnedRow;
    const titleLabel = isPinned ? `Strike ${depthRow.strike}` : `ATM ${depthRow.strike}`;
    const resetLink = isPinned ? ` <button type="button" class="depth-reset" onclick="selectDepthStrike(${depthRow.strike})" aria-label="Reset Bid Ask depth to ATM">reset to ATM</button>` : "";

    const hasDepth = depthRow.ce.totalBidQty != null || depthRow.ce.totalAskQty != null
      || depthRow.pe.totalBidQty != null || depthRow.pe.totalAskQty != null;

    if (!hasDepth) {
      return `
      <div class="rp-box">
        <div class="crp-title">Bid/Ask Depth <span style="color:var(--text-faint);font-weight:400;">(${titleLabel})</span>${resetLink}</div>
        <div style="font-size:10px;color:var(--text-faint);line-height:1.5;padding:4px 0;">
          No live bid/ask orders in feed (market closed or provider omits depth).
        </div>
      </div>`;
    }

    const formatTotal = value => value != null ? fmt(value) : "—";
    const side = (label, totBid, totAsk) => `
      <div style="display:grid;grid-template-columns:36px 1fr 1fr;gap:4px;font-size:10px;font-family:var(--mono);margin-bottom:6px;padding:2px 3px;">
        <strong style="color:var(--${label.toLowerCase()});">${label}</strong>
        <span>Bid ${formatTotal(totBid)}</span>
        <span>Ask ${formatTotal(totAsk)}</span>
      </div>`;

    return `
    <div class="rp-box">
      <div class="crp-title">Bid/Ask Depth <span style="color:var(--text-faint);font-weight:400;">(${titleLabel})</span>${resetLink}</div>
      ${side("CE", depthRow.ce.totalBidQty, depthRow.ce.totalAskQty)}
      ${side("PE", depthRow.pe.totalBidQty, depthRow.pe.totalAskQty)}
    </div>`;
};

RightPanelView.prototype.rpBar = function(v, max, clr) {
    const w = Math.max(Math.round((Math.abs(v) / max) * 128), 2);
    return `<div class="crp-spark-wrap"><div class="crp-spark" style="width:${w}px;background-image:${tickFill(clr)};"></div><span style="font-size:9px;font-family:var(--mono);color:${clr};">${fmt(v)}</span></div>`;
};
