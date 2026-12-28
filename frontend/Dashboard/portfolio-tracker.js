// ── portfolio-tracker.js ────────────────────────────────────────────────
// Split 2026-08-05 out of the old monolithic paper-trading.js. Owns
// #pt-portfolio-panel end to end: the P&L/fund summary strip, the open
// positions table (with per-row square-off), and the order/trade log
// table. Also owns the top-level mount orchestrator (ptMountPanel) and
// renderPaperTradingPanel() — the single entry point dashboard.js's WS
// tick handler calls — since both need to reach into order-entry.js
// (ptSyncFormFromWsState) as well as this file's own render functions.
// Depends on paper-trading-shared.js (load first) and order-entry.js
// (load second; this file loads last).

// Builds #pt-portfolio-panel's DOM and wires the one listener that isn't
// a plain inline onclick (the delegated tap-to-reveal for rejected-order
// reasons). Called once by ptMountPanel() below, alongside
// ptMountSharedHosts() (paper-trading-shared.js) and ptMountOrderPanel()
// (order-entry.js).
//
// The toggle button itself is not created here — it's the static
// #pt-toggle-btn "Portfolio" sec-btn in the left #sec-nav-bar rail
// (DashboardPro.html). See order-entry.js's ptMountOrderPanel() comment
// for the fuller history of the 2026-08-04 order/portfolio panel split.
function ptMountPortfolioPanel(){
  const portfolioPanel = document.createElement('div');
  portfolioPanel.id = 'pt-portfolio-panel';
  // Keep the shared .oc-modal visibility lifecycle for restored portfolio
  // panels. On the Trade destination CSS presents it as the in-page desktop
  // workspace, while narrower layouts retain the full-screen mobile surface.
  portfolioPanel.className = 'oc-modal';
  portfolioPanel.setAttribute('role', 'region');
  portfolioPanel.setAttribute('aria-label', 'Trade workspace');
  portfolioPanel.innerHTML = `
    <div class="oc-modal-panel">
      <div class="oc-modal-bar">
        <div class="oc-modal-id">
          <button class="oc-modal-back" onclick="togglePortfolioPanel()" aria-label="Return to dashboard">←</button>
          <span class="oc-modal-title">Trade · Portfolio</span>
        </div>
        <div class="pt-portfolio-header">
          <div id="trade-context-actions" class="trade-context-actions"></div>
          <div class="pt-view-tabs" role="tablist" aria-label="Portfolio data source">
            <button type="button" id="pt-view-tab-live" class="pt-view-tab active" role="tab" aria-selected="true" aria-controls="pt-view-live" tabindex="0" onclick="ptSetPortfolioView('live')">Positions · Orders · Trades</button>
            <button type="button" id="pt-view-tab-holdings" class="pt-view-tab" role="tab" aria-selected="false" aria-controls="pt-view-holdings" tabindex="-1" onclick="ptSetPortfolioView('holdings')">Demat Holdings</button>
            <button type="button" id="pt-view-tab-paper" class="pt-view-tab" role="tab" aria-selected="false" aria-controls="pt-view-paper" tabindex="-1" onclick="ptSetPortfolioView('paper')">Paper Book</button>
            <span class="pt-tab-account">
              <select id="pt-live-broker-select" class="pt-broker-badge" aria-label="Select broker account to explore" title="Explore account funds, positions, and orders per broker (read-only for non-primary brokers)" onchange="ptSelectAccountBroker(this.value)" style="cursor:pointer;padding-right:6px"></select>
              <span class="pt-broker-badge" id="pt-live-broker-name" hidden>Broker</span>
              <span class="pt-account-code" id="pt-live-readonly-badge" hidden title="Viewing a non-primary broker account — Exit, Cancel, and Modify stay locked to your EXECUTION_BROKER." style="color:var(--warn,#f59e0b);font-weight:700">READ-ONLY</span>
              <span class="pt-account-code" id="pt-live-client-code"></span>
            </span>
          </div>
        </div>
      </div>
      <div id="trade-risk-plan-slot" class="trade-risk-plan-slot"></div>
      <div class="pt-portfolio-focus-grid">
        <div class="pt-portfolio-main">
    <div id="pt-view-live" role="tabpanel" aria-labelledby="pt-view-tab-live" tabindex="0">
      <div class="pt-section pt-simulation-note">
        <strong>LIVE POSITIONS, ORDERS &amp; TRADES</strong> — fetched from the broker selected above. Charges are estimated statutory rates. Order execution mode is set separately in Order Entry.
      </div>
      <details id="pt-live-sec-positions" class="pt-section pt-collapsible" open>
        <summary class="pt-details-summary">
          <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;">Positions (live) · P&amp;L</span>
          <span>
          <span class="pt-section-count">Open <b id="pt-live-pos-count-header">—</b></span>
          <span class="pt-section-count" title="Realised + Unrealised − Est. trade charges">Net P&amp;L <b id="pt-live-net-pnl-header">—</b></span>
          <span class="pt-section-count">Realised <b id="pt-live-realised-header">—</b></span>
          <span class="pt-section-count" title="Total estimated charges across the executed trades returned by the broker, including brokerage once per order.">Est. trade charges <b id="pt-live-charges-header">—</b></span>
          <span class="pt-section-count">Unrealised <b id="pt-live-pnl-header">—</b></span>
          <span class="pt-section-count">Notional <b id="pt-live-notional-header">—</b></span>
          <button type="button" id="pt-live-positions-order-btn" class="pt-section-order-btn" onclick="event.preventDefault();toggleOrderPanel()" title="Open Order Entry from Positions">+ Order</button>
          <button type="button" onclick="event.preventDefault();ptRefreshLiveView()" title="Reload positions, orders and trades"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">Refresh</button>
          <button type="button" onclick="event.preventDefault();ptCollapseLiveSection('positions')" title="Collapse"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">–</button>
          </span>
        </summary>
        <div class="pt-table-scroll">
        <table id="pt-live-positions-table" class="pt-table"><thead><tr>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="symbol">Contract</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="side">Side</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="qty">Qty</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="avg_buy_price">Avg buy</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="avg_sell_price">Avg sell</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="ltp">LTP</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-pos-sort="pnl">P&amp;L</button></th>
          <th aria-sort="none" title="Estimated charges for executed trades matching this contract"><button type="button" class="pt-live-sort" data-live-pos-sort="charges">Est. chg</button></th>
          <th title="Matching active stop-order quantity from the broker order-book snapshot">Stop cover</th>
          <th></th>
        </tr></thead><tbody></tbody></table>
        </div>
      </details>
      <details id="pt-live-sec-orders" class="pt-section pt-collapsible" open>
        <summary class="pt-details-summary">
          <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;">Orders (live)</span>
          <span>
          <span class="pt-section-count">Count: <b id="pt-live-order-count-header">—</b></span>
          <span class="pt-section-count">Turnover: <b id="pt-live-order-turnover-header">—</b></span>
          <span class="pt-order-filter" role="group" aria-label="Filter orders by status">
            <button type="button" class="pt-order-filter-btn active" data-order-filter="all" onclick="event.preventDefault();ptSetLiveOrdersFilter('all')">All</button>
            <button type="button" class="pt-order-filter-btn" data-order-filter="pending" onclick="event.preventDefault();ptSetLiveOrdersFilter('pending')">Pending</button>
            <button type="button" class="pt-order-filter-btn" data-order-filter="completed" onclick="event.preventDefault();ptSetLiveOrdersFilter('completed')">Completed</button>
            <button type="button" class="pt-order-filter-btn" data-order-filter="rejected" onclick="event.preventDefault();ptSetLiveOrdersFilter('rejected')">Rejected</button>
            <button type="button" class="pt-order-filter-btn" data-order-filter="cancelled" onclick="event.preventDefault();ptSetLiveOrdersFilter('cancelled')">Cancelled</button>
          </span>
          <button type="button" id="pt-live-orders-order-btn" class="pt-section-order-btn" onclick="event.preventDefault();toggleOrderPanel()" title="Open Order Entry from Orders">+ Order</button>
          <button type="button" onclick="event.preventDefault();ptRefreshLiveView()" title="Reload positions, orders and trades"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">Refresh</button>
          <button type="button" onclick="event.preventDefault();ptCollapseLiveSection('orders')" title="Collapse"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">–</button>
          </span>
        </summary>
        <div class="pt-table-scroll">
        <table id="pt-live-orders-table" class="pt-table"><thead><tr>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="time">Time</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="symbol">Symbol</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="side">Side</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="qty">Qty</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="price">Price</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="charges">Est. chg</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="order_type">Type</button></th>
          <th aria-sort="none"><button type="button" class="pt-live-sort" data-live-order-sort="status">Status</button></th><th>Actions</th>
        </tr></thead><tbody></tbody></table>
        </div>
      </details>
      <details id="pt-live-sec-trades" class="pt-section pt-collapsible">
        <summary class="pt-details-summary">
          <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;" title="Executed trades from your connected broker account (trade book). Charges are estimated statutory rates — brokers report exact deductions on the contract note;">Trades (live)</span>
          <span>
          <span class="pt-section-count">Trades <b id="pt-live-trade-count-header">—</b></span>
          <span class="pt-section-count">Avg buy <b id="pt-live-avg-buy">—</b></span>
          <span class="pt-section-count">Avg sell <b id="pt-live-avg-sell">—</b></span>
          <span class="pt-section-count">Bias <b id="pt-live-flow-bias">—</b></span>
          <button type="button" onclick="event.preventDefault();ptRefreshLiveView()" title="Reload positions, orders and trades"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">Refresh</button>
          <button type="button" onclick="event.preventDefault();ptCollapseLiveSection('trades')" title="Collapse"
            style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">–</button>
          </span>
        </summary>
        <div class="pt-table-scroll">
        <table id="pt-broker-trades-table" class="pt-table"><thead><tr>
          <th>Time</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Turnover</th><th>Charges</th>
        </tr></thead><tbody></tbody></table>
        </div>
      </details>
    </div>
    <div id="pt-view-holdings" role="tabpanel" aria-labelledby="pt-view-tab-holdings" tabindex="0" hidden>
      <div class="pt-section pt-holdings-note">
        Demat holdings — equity delivery holdings for the broker selected in the header dropdown. Read-only snapshot; switches automatically with your broker selection.
      </div>
      <div class="pt-section">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
          <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;">Holdings</span>
          <span style="display:inline-flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <span class="pt-section-count">Count <b id="pt-holdings-count-header">—</b></span>
            <span class="pt-section-count">Invested <b id="pt-holdings-invested-header">—</b></span>
            <span class="pt-section-count">Current <b id="pt-holdings-current-header">—</b></span>
            <span class="pt-section-count">P&amp;L <b id="pt-holdings-pnl-header">—</b></span>
            <span class="pt-section-count">Day <b id="pt-holdings-day-header">—</b></span>
            <button type="button" onclick="ptRefreshBrokerHoldings()" title="Reload demat holdings"
              style="font-size:11px;font-weight:700;padding:3px 9px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">Refresh</button>
          </span>
        </div>
        <div class="pt-table-scroll">
        <table id="pt-holdings-table" class="pt-table"><thead><tr>
          <th>Symbol</th><th>ISIN</th><th>Qty</th><th>T1</th><th>Pledged</th><th>Avg price</th><th>LTP</th><th>Invested</th><th>Current</th><th>P&amp;L</th><th>P&amp;L %</th>
        </tr></thead><tbody><tr><td colspan="11" style="text-align:center;opacity:.5">Open Demat holdings tab to load</td></tr></tbody></table>
        </div>
      </div>
    </div>
    <div id="pt-view-paper" role="tabpanel" aria-labelledby="pt-view-tab-paper" tabindex="0" hidden>
    <div class="pt-section pt-simulation-note" id="pt-portfolio-source-note">
      <strong>PAPER BOOK · SIMULATION ONLY</strong> — fills are not exchange confirmations. MARKET fills use the backend's latest live tick; LIMIT fills use the live tick that crosses the limit. Order execution mode is set separately in Order Entry.
    </div>
    <div class="pt-section" style="display:flex;gap:8px;align-items:center;">
      <button type="button" onclick="ptImportBrokerTrades()" title="Wipe this paper book and import every executed broker trade as FILLED paper orders at actual fill prices"
        style="font-size:12px;font-weight:700;padding:5px 12px;border:none;border-radius:4px;background:#5bc0ae;color:#06231f;cursor:pointer;">⇩ Import broker trades</button>
      <span id="pt-import-status" style="font-size:12px;color:var(--text-muted,#888);"></span>
    </div>
    <div class="pt-section">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;">Positions</span>
        <span style="display:inline-flex;gap:6px;align-items:center;">
          <button type="button" id="pt-paper-positions-order-btn" class="pt-section-order-btn" onclick="toggleOrderPanel()" title="Open Order Entry from Positions">+ Order</button>
          <button id="pt-squareoff-all-btn" onclick="ptSquareOffAll()" title="Send an opposite-side MARKET order to flatten every open position"
            style="font-size:11px;font-weight:700;padding:4px 10px;border:none;border-radius:4px;background:var(--neg,#e74c3c);color:#fff;cursor:pointer;">Square Off All</button>
        </span>
      </div>
      <div class="pt-table-scroll">
      <table id="pt-positions-table" class="pt-table"><thead><tr>
        <th>Sym</th><th>Expiry</th><th>Strike/Ty</th><th>Net (units)</th><th>Avg</th><th>LTP</th><th>uPnL</th><th></th>
      </tr></thead><tbody></tbody></table>
      </div>
    </div>
    <div class="pt-section">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span style="font-size:12px;font-weight:700;color:var(--text-muted,#888);text-transform:uppercase;letter-spacing:.05em;">Order / Trade Log</span>
        <span style="display:inline-flex;gap:6px;align-items:center;">
          <button type="button" id="pt-paper-orders-order-btn" class="pt-section-order-btn" onclick="toggleOrderPanel()" title="Open Order Entry from Orders">+ Order</button>
          <button id="pt-reset-log-btn" onclick="ptResetOrderLog()" title="Clear the order/trade log shown below (does not affect open positions or P&amp;L)"
            style="font-size:11px;font-weight:700;padding:4px 10px;border:none;border-radius:4px;background:var(--bg-2,#555);color:var(--text-primary,#fff);border:1px solid var(--border,#333);cursor:pointer;">Reset</button>
        </span>
      </div>
      <div class="pt-table-scroll">
      <table id="pt-orders-table" class="pt-table"><thead><tr>
        <th>Sym</th><th>Expiry</th><th>Side</th><th>Qty (units)</th><th>Type</th><th>Price</th><th>Charges</th><th>Status</th><th>Time</th><th>Action</th>
      </tr></thead><tbody></tbody></table>
      </div>
    </div>
    </div>
        </div>
        <aside class="focus-context-pane" aria-label="Portfolio summary">
          <div class="focus-context-grid">
            <div id="pt-ctx-live" class="pt-ctx-pane">
              <section class="focus-context-card pt-account-margin-card">
                <div class="focus-context-head">
                  <div><span class="focus-context-label">Account Profile &amp; Margin</span></div>
                  <button type="button" class="pt-ctx-refresh" onclick="ptRefreshLiveView()" title="Reload account, positions, orders and trades">Refresh</button>
                </div>
                <div class="pt-account-profile" id="pt-live-profile"></div>
                <div class="pt-account-funds" id="pt-live-funds"><span style="opacity:.5">Loading account…</span></div>
              </section>
            </div>
            <div id="pt-ctx-paper" class="pt-ctx-pane" hidden>
              <section class="focus-context-card">
                <span class="focus-context-label">P&amp;L · paper book</span>
                <div class="focus-context-row"><span>Realized</span><b id="pt-realized">—</b></div>
                <div class="focus-context-row"><span>Unrealized</span><b id="pt-unrealized">—</b></div>
                <div class="focus-context-row"><span>Total P&amp;L (gross)</span><b id="pt-total">—</b></div>
                <div class="focus-context-row"><span title="Charges on FILLED orders since the last Reset (matches the trade log) — click Reset to zero this out along with the log.">Charges (<span id="pt-charges-count">0</span> orders)</span><b id="pt-charges">—</b></div>
                <div class="focus-context-row"><span>Net P&amp;L (after charges)</span><b id="pt-net-pnl">—</b></div>
              </section>
              <section class="focus-context-card">
                <span class="focus-context-label">Funds · paper</span>
                <div class="focus-context-row"><span title="Estimated — assumes exit fills at current LTP; a real MARKET order can slip.">If squared off now (est.)</span><b id="pt-net-pnl-if-flat">—</b></div>
                <div class="focus-context-row"><span title="Approximate — long options at premium paid, short/written options at PT_SHORT_MARGIN_PCT of notional (no real SPAN+exposure calc available client-side).">Margin used (approx.)</span><b id="pt-margin-used">—</b></div>
                <div class="focus-context-row"><span title="Backend paper equity minus approximate open-position margin, minus estimated statutory charges — hover the value for the gross figure.">Fund (net of charges)</span><b id="pt-fund">—</b></div>
                <div id="pt-fund-warn" style="display:none;font-size:10px;color:var(--neg,#e74c3c);margin-top:4px;">⚠ Fund running low — consider squaring off open positions.</div>
              </section>
            </div>
          </div>
        </aside>
      </div>
    </div>
  `;
  document.body.appendChild(portfolioPanel);
  const portfolioTabs = [$i('pt-view-tab-live'), $i('pt-view-tab-paper')].filter(Boolean);
  portfolioTabs.forEach((tab, index) => tab.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : portfolioTabs.length - 1)) % portfolioTabs.length;
    const nextTab = portfolioTabs[nextIndex];
    ptSetPortfolioView(nextTab.id === 'pt-view-tab-paper' ? 'paper' : 'live');
    nextTab.focus();
  }));
  if(typeof _data !== 'undefined' && _data && typeof app !== 'undefined' && app.modal?.renderOptionChainContext){
    app.modal.renderOptionChainContext(_data);
  }
  _ptSyncOrderFilterButtons();

  // Tap-to-reveal for rejected orders' reason (see .pt-status-tap CSS note
  // in styles/paper-trading.css) — delegated once on the table body since
  // rows are rebuilt on every re-render. Lives here — that's where the
  // orders table (#pt-orders-table) actually is.
  portfolioPanel.addEventListener('click', (e)=>{
    const modifyButton = e.target.closest('[data-modify-order-id]');
    if(modifyButton){
      ptModifyOrder(modifyButton.dataset.modifyOrderId);
      return;
    }
    const liveCancelButton = e.target.closest('[data-live-cancel-id]');
    if(liveCancelButton){
      ptCancelBrokerOrder(liveCancelButton.dataset.liveCancelId);
      return;
    }
    const liveModifyButton = e.target.closest('[data-live-modify-id]');
    if(liveModifyButton){
      const row = liveModifyButton.closest('tr');
      const quantity = Number(row && row.querySelector('[data-live-quantity]')?.value);
      const price = Number(row && row.querySelector('[data-live-price]')?.value);
      const step = Number(liveModifyButton.dataset.liveStep) || 1;
      ptModifyBrokerOrder(liveModifyButton.dataset.liveModifyId, quantity, price, step);
      return;
    }
    const paperExitButton = e.target.closest('[data-paper-exit-index]');
    if(paperExitButton){
      const p = _ptPaperPositionsCache[Number(paperExitButton.dataset.paperExitIndex)];
      if(p) ptSquareOffPosition(p.symbol, p.expiry || '', p.strike == null ? null : p.strike, p.instrument_type, p.net_qty_lots);
      return;
    }
    const paperCancelButton = e.target.closest('[data-cancel-order-id]');
    if(paperCancelButton){
      ptCancelOrder(paperCancelButton.dataset.cancelOrderId);
      return;
    }
    const liveOrderPlaceBtn = e.target.closest('[data-live-order-place-index]');
    if(liveOrderPlaceBtn){
      ptOpenOrderForBrokerOrder(Number(liveOrderPlaceBtn.dataset.liveOrderPlaceIndex));
      return;
    }
    const livePosOrderBtn = e.target.closest('[data-live-pos-order-index]');
    if(livePosOrderBtn){
      ptOpenOrderForBrokerPosition(Number(livePosOrderBtn.dataset.livePosOrderIndex));
      return;
    }
    const paperPosOrderBtn = e.target.closest('[data-paper-pos-order-index]');
    if(paperPosOrderBtn){
      ptOpenOrderForPaperPosition(Number(paperPosOrderBtn.dataset.paperPosOrderIndex));
      return;
    }
    const repeatButton = e.target.closest('[data-repeat-order-id]');
    if(repeatButton){
      ptRepeatOrder(repeatButton.dataset.repeatOrderId);
      return;
    }
    const chargeToggle = e.target.closest('.pt-charge-toggle');
    if(chargeToggle){
      const tr = chargeToggle.closest('tr');
      const key = chargeToggle.dataset.chargeKey;
      const detailRow = tr && tr.nextElementSibling;
      if(detailRow && detailRow.classList.contains('pt-charge-detail-row')){
        detailRow.remove();
        _ptExpandedCharges.delete(key);
        chargeToggle.textContent = '+';
      } else {
        ptInsertChargeDetail(tr, key);
        _ptExpandedCharges.add(key);
        chargeToggle.textContent = '−';
      }
      return;
    }
    const td = e.target.closest('.pt-status-tap');
    if(td) ptToast('Rejected — ' + (td.dataset.reason || 'no reason provided'), 'err');
  });
}

// Full-screen workspace open/close — same .oc-modal pattern as the Price
// Chart / Option Chain modals (DashboardPro.html), not the rail-anchored
// popover ptTogglePanelNear() still positions #pt-order-panel with. The
// panel carries .oc-modal so .oc-modal.open's display:flex applies; the
// body class locks page scroll while it's up, matching what
// ModalManager._openModal() does for the other workspaces.
function togglePortfolioPanel(){
  const panel = $i('pt-portfolio-panel');
  if(!panel) return;
  const opening = !panel.classList.contains('open');
  if(!opening){
    ptClosePanel('pt-portfolio-panel', null);
    return;
  }
  panel.classList.add('open');
  ptPlaceDecisionRiskPlanForDestination();
  ptSyncToggleBtnActive('pt-portfolio-panel', null);
  document.body.classList.add('focus-workspace-open');
  if(document.body.dataset.dashboardDestination === 'trade' && typeof updateStickyOffsets === 'function'){
    requestAnimationFrame(() => updateStickyOffsets());
  }
  if(_ptPortfolioView === 'live') ptRefreshLiveView();
  else ptRefreshBrokerPositions();
  if(AppState.wsState) renderPaperTradingPanel(AppState.wsState);
}
window.togglePortfolioPanel = togglePortfolioPanel;

function ptPlaceDecisionRiskPlanForDestination(){
  const plan = document.querySelector('[data-risk-plan]');
  if(!plan) return;
  const isTrade = document.body.dataset.dashboardDestination === 'trade';
  const host = isTrade
    ? document.getElementById('trade-risk-plan-slot')
    : document.getElementById('decision-risk-plan-dock');
  if(host && plan.parentElement !== host) host.replaceChildren(plan);
}
window.ptPlaceDecisionRiskPlanForDestination = ptPlaceDecisionRiskPlanForDestination;

// Flattens one open position with a single opposite-side MARKET order —
// e.g. net_qty_lots=+3 (long) sends a SELL 3, net_qty_lots=-2 (short)
// sends a BUY 2. Routes through ptDispatchOrder() (paper-trading-shared.js)
// like every other order path, so it shows up as a normal FILLED order in
// the orders table and the position disappears from the positions table
// once the next portfolio broadcast lands (place_order -> _apply_fill_to_position
// nets it to zero, and get_positions() only returns net_qty_lots != 0 rows).
function ptSquareOffPosition(symbol, expiry, strike, instrument_type, net_qty_lots){
  // The table currently consumes wsState.portfolio, which is the paper
  // engine's book even while the order panel is armed for live execution.
  // Never turn a simulated position into a real opposite-side order.
  // Re-enable only when this table is sourced from a broker-position feed.
  if(_ptLiveMode){
    ptToast('Live square-off blocked — this table contains paper positions, not broker positions', 'err');
    return false;
  }
  const qty = Math.abs(net_qty_lots);
  if(!qty) return false;
  const side = net_qty_lots > 0 ? 'SELL' : 'BUY';
  const payload = {
    symbol, instrument_type, expiry, strike, side,
    qty_lots: qty, order_type: 'MARKET', limit_price: null,
  };
  ptDispatchOrder(payload, null);
  return true;
}
window.ptSquareOffPosition = ptSquareOffPosition;

function ptSquareOffAll(){
  if(_ptLiveMode){
    ptToast('Live square-off blocked — broker positions are not shown in this table', 'err');
    return;
  }
  const positions = (AppState.wsState && AppState.wsState.portfolio && AppState.wsState.portfolio.positions) || [];
  const open = positions.filter(p => p.net_qty_lots);
  if(!open.length) return;
  open.forEach(p => ptSquareOffPosition(p.symbol, p.expiry, p.strike, p.instrument_type, p.net_qty_lots));
  ptToast('Squaring off ' + open.length + ' position' + (open.length===1?'':'s'), 'ok');
}
window.ptSquareOffAll = ptSquareOffAll;

function ptCancelOrder(orderId){
  if(!orderId) return;
  if(!confirm('Cancel this pending order?')) return;
  sendWsMessage('cancel_order', { order_id: orderId });
}
window.ptCancelOrder = ptCancelOrder;

function ptModifyOrder(orderId){
  const orders = (AppState.wsState && AppState.wsState.orders) || [];
  const confirmedOrder = orders.find(item => String(item.id || item.order_id || item.client_order_id) === String(orderId));
  const order = confirmedOrder
    || _ptPending.find(item => String(item.id || item.client_order_id) === String(orderId));
  const status = String(order && order.status || '').toUpperCase();
  if(!order || (status !== 'PENDING' && !(status === 'SUBMITTED' && !confirmedOrder))
      || String(order.order_type || '').toUpperCase() !== 'LIMIT'){
    ptToast('Only pending paper LIMIT orders can be modified', 'err');
    return;
  }
  const lotSize = ptUnitsPerLot(order.symbol, order.instrument_type, order.lot_size);
  if(lotSize == null){
    ptToast('Cannot modify order until its lot size is resolved', 'err');
    return;
  }
  const currentUnits = Number(order.qty_lots) * lotSize;
  const qtyInput = prompt('New quantity in units:', String(currentUnits));
  if(qtyInput === null) return;
  const qtyUnits = Number(qtyInput);
  if(!Number.isInteger(qtyUnits) || qtyUnits <= 0){
    ptToast('Quantity must be a positive whole number of units', 'err');
    return;
  }
  if(qtyUnits % lotSize !== 0){
    ptToast('Quantity must be a multiple of lot size ' + lotSize + ' units', 'err');
    return;
  }
  const qtyLots = qtyUnits / lotSize;
  const priceInput = prompt('New limit price:', String(order.limit_price));
  if(priceInput === null) return;
  const limitPrice = Number(priceInput);
  if(!Number.isFinite(limitPrice) || limitPrice <= 0){
    ptToast('Limit price must be a positive number', 'err');
    return;
  }
  if(sendWsMessage('modify_order', {
    order_id: order.id || order.order_id || order.client_order_id,
    qty_lots: qtyLots,
    limit_price: limitPrice,
  })){
    ptToast('Order modification requested', 'ok');
  } else {
    ptToast('Order modification failed — WS not connected', 'err');
  }
}
window.ptModifyOrder = ptModifyOrder;

// Rejected orders were previously silent: they'd just show up in the log
// with status "REJECTED" and no explanation, so a rejected MARKET order
// (e.g. because the backend had no price to fill it at) looked identical
// to any other row unless you were staring at the table when it changed.
// Toast the first time each rejected order is seen, including whatever
// reason field the backend attaches, so the cause is visible immediately.
const _ptSeenOrderKeys = new Set();
function ptNotifyNewRejections(orders){
  orders.forEach(o=>{
    const key = o.id || o.order_id || [o.symbol,o.instrument_type,o.strike,o.side,o.qty_lots,o.timestamp].join('|');
    if(_ptSeenOrderKeys.has(key)) return;
    _ptSeenOrderKeys.add(key);
    if(String(o.status||'').toUpperCase() === 'REJECTED'){
      const reason = o.reason || o.reject_reason || o.rejection_reason || o.message || o.error
        || 'no price available for this instrument at fill time';
      const label = o.symbol + (o.strike ? ' ' + o.strike + ' ' + o.instrument_type : ' ' + (o.instrument_type||''));
      ptToast(label + ' — REJECTED: ' + reason, 'err');
    }
  });
}

// ── Per-order charge breakup (expandable Charges cell) ─────────────────
// ptCalcCharges already returns the full statutory split (STT, exchange
// txn, SEBI, stamp, GST, brokerage) but the log only showed the total.
// _ptOrderCharges caches each FILLED order's breakdown keyed by order id
// so the detail row can be rebuilt after every table re-render;
// _ptExpandedCharges remembers which rows the user opened so the table's
// frequent setHtmlIfChanged rebuilds don't collapse them.
const _ptOrderCharges = {};
const _ptExpandedCharges = new Set();

function ptChargeDetailRowHtml(chargeKey){
  const c = _ptOrderCharges[chargeKey];
  if(!c) return '';
  const item = (label, val) =>
    '<span class="pt-charge-item"><b>'+label+'</b> '+ptFmtN(val,2)+'</span>';
  return '<span class="pt-charge-detail">'
    + item('STT', c.stt)
    + item('Exch txn', c.exchangeTxn)
    + item('SEBI', c.sebiFee)
    + item('Stamp', c.stampDuty)
    + item('Brokerage', c.brokerage)
    + item('GST', c.gst)
    + '<span class="pt-charge-total"><b>Total</b> '+ptFmtN(c.total,2)+'</span>'
    + '<small>Estimated statutory breakup — actual broker contract-note charges may differ.</small>'
    + '</span>';
}

function ptInsertChargeDetail(tr, chargeKey){
  if(!tr || tr.nextElementSibling && tr.nextElementSibling.classList.contains('pt-charge-detail-row')) return;
  const detail = document.createElement('tr');
  detail.className = 'pt-charge-detail-row';
  detail.innerHTML = '<td colspan="'+Math.max(1, tr.children.length || 10)+'">'+ptChargeDetailRowHtml(chargeKey)+'</td>';
  tr.after(detail);
}

function ptRestoreChargeDetails(tbody){
  if(!tbody) return;
  _ptExpandedCharges.forEach(key=>{
    const btn = Array.from(tbody.querySelectorAll('.pt-charge-toggle'))
      .find(b=>b.dataset.chargeKey === key);
    if(btn) ptInsertChargeDetail(btn.closest('tr'), key);
  });
}

// ── Pure calculation: wsState -> portfolio view-model ──────────────────
// No DOM access anywhere in this function. Everything renderPaperTrading-
// Panel's three render functions need — repriced positions, charges, net
// P&L, fund summary, the filtered order log — is computed once here and
// handed to them as plain data, so the P&L math can be read, tested, or
// reused (e.g. by a future export/summary feature) independently of how
// it happens to be painted to the DOM today.
function ptComputePortfolioView(wsState){
  const pf = ptLiveReprice(wsState.portfolio, wsState);

  // Realized/Unrealized/Total above are gross mark-to-market — the actual
  // amount you'd walk away with is that minus statutory charges incurred
  // on every FILLED leg (STT, exchange transaction charge, SEBI fee,
  // stamp duty, GST — see ptCalcCharges). Shown as its own line rather
  // than baked silently into "Total P&L" so gross vs. net stays visible.
  //
  // Charges/Net P&L are computed client-side (unlike Realized/Unrealized/
  // Total P&L, which are the backend's actual portfolio truth and can't
  // be reset without actually squaring off positions) — so "Reset" clears
  // them the same way it clears the visible order log: orders before
  // _ptOrdersResetAt are excluded. That means after a Reset, Net P&L is
  // only a true reconciliation of Total P&L for trades placed since the
  // reset — pre-reset charges still happened and Total P&L above still
  // reflects them, it's just this line that's been zeroed out for a
  // fresh start.
  const ordersSinceReset = (wsState.orders || []).filter(o=>{
    const tsVal = o.fill_timestamp ?? o.timestamp;
    return !tsVal || tsVal >= _ptOrdersResetAt;
  });
  const totalCharges = ptTotalCharges(ordersSinceReset);
  const filledCount = ordersSinceReset.filter(o=>String(o.status||'').toUpperCase()==='FILLED').length;
  const netPnl = pf.total_pnl - totalCharges;

  // Forward-looking: what you'd actually walk away with if every open
  // position were flattened right now, including the exit-leg charges
  // that haven't been incurred yet (see ptEstimateExitCharges).
  const estExitCharges = ptEstimateExitCharges(pf.positions || []);
  const netPnlIfFlat = netPnl - estExitCharges;

  // Fund / available margin — see ptComputeFundSummary() (paper-trading-shared.js)
  // for the capital/margin model. Uses the same wsState so this stays in
  // lockstep with Realized/Unrealized/Total rather than recomputing pf a
  // second time.
  const fundSummary = ptComputeFundSummary(wsState);

  return { pf, ordersSinceReset, totalCharges, filledCount, netPnl, estExitCharges, netPnlIfFlat, fundSummary };
}

// ── Render: P&L summary strip (realized/unrealized/total/charges/net/fund) ──
function ptRenderPortfolioSummary(view){
  const { pf, totalCharges, filledCount, netPnl, netPnlIfFlat, fundSummary } = view;
  setHtmlIfChanged($i('pt-realized'), '<span class="'+ptPnlClass(pf.realized_pnl)+'">'+ptFmtN(pf.realized_pnl)+'</span>');
  setHtmlIfChanged($i('pt-unrealized'), '<span class="'+ptPnlClass(pf.unrealized_pnl)+'">'+ptFmtN(pf.unrealized_pnl)+'</span>');
  setHtmlIfChanged($i('pt-total'), '<span class="'+ptPnlClass(pf.total_pnl)+'">'+ptFmtN(pf.total_pnl)+'</span>');
  setHtmlIfChanged($i('pt-charges'), '<span class="pt-neg">−'+ptFmtN(totalCharges)+'</span>');
  setHtmlIfChanged($i('pt-charges-count'), String(filledCount));
  setHtmlIfChanged($i('pt-net-pnl'), '<span class="'+ptPnlClass(netPnl)+'">'+ptFmtN(netPnl)+'</span>');
  setHtmlIfChanged($i('pt-net-pnl-if-flat'), '<span class="'+ptPnlClass(netPnlIfFlat)+'">'+ptFmtN(netPnlIfFlat)+'</span>');

  if (fundSummary) {
    if (fundSummary.fundSource === 'live-unavailable') {
      // No real AngelOne funds fetch exists yet (see ptComputeFundSummary's
      // comment in paper-trading-shared.js) — say so plainly rather than
      // showing a paper number that would look like a real balance.
      setHtmlIfChanged($i('pt-margin-used'), '<span title="Live account margin isn\'t wired up yet — see paper-trading-shared.js">not available (live)</span>');
      setHtmlIfChanged($i('pt-fund'), '<span title="Live account funds aren\'t wired up yet — see paper-trading-shared.js">not available (live)</span>');
    } else if (fundSummary.fundSource === 'live-real') {
      setHtmlIfChanged($i('pt-margin-used'), '<span title="From active broker funds API">'+ptFmtN(fundSummary.marginBlocked)+'</span>');
      setHtmlIfChanged($i('pt-fund'), '<span title="From active broker funds API — real account funds">'+ptFmtN(fundSummary.fund)+'</span>');
    } else {
      setHtmlIfChanged($i('pt-margin-used'), ptFmtN(fundSummary.marginBlocked));
      // Fund netted with estimated charges — gross fund minus the same
      // totalCharges used for Net P&L, so the number reflects what would
      // actually be left after statutory deductions.
      const netFund = fundSummary.fund - totalCharges;
      setHtmlIfChanged($i('pt-fund'), '<span class="'+(fundSummary.lowFund?'pt-neg':'')+'" title="Gross fund '+ptFmtN(fundSummary.fund)+' minus estimated charges −'+ptFmtN(totalCharges)+'">'+ptFmtN(netFund)+'</span>');
    }
    const warnEl = $i('pt-fund-warn');
    if (warnEl) warnEl.style.display = fundSummary.lowFund ? 'block' : 'none';
  }
}

// ── Render: open positions table ──
let _ptPaperPositionsCache = [];
function ptRenderPositionsTable(view){
  const { pf } = view;
  const positions = pf.positions || [];
  _ptPaperPositionsCache = positions.slice();
  const posRows = positions.map((p, index)=>{
    const label = (p.instrument_type === 'CE' || p.instrument_type === 'PE')
      ? p.strike + ' ' + p.instrument_type : p.instrument_type;
    const hasExpiry = p.instrument_type === 'CE' || p.instrument_type === 'PE' || p.instrument_type === 'FUT';
    const expCell = hasExpiry ? ptFmtExpiry(p.expiry) : '—';
    const orderBtn = '<button type="button" data-paper-pos-order-index="'+index+'" class="pt-row-order-btn" '
      + 'title="Open Order Entry prefilled for this contract">Order</button>';
    const exitBtn = '<button type="button" '+(_ptLiveMode?'disabled ':'')+'data-paper-exit-index="'+index+'" '
      + 'title="'+(_ptLiveMode?'Disabled: this is a paper position, not a broker position':'Exit this paper position (opposite-side MARKET order)')+'" '
      + 'style="cursor:pointer;font-size:11px;font-weight:800;padding:3px 8px;border-radius:4px;'
      + 'background:var(--neg,#e74c3c);color:#fff;border:0;opacity:'+(_ptLiveMode?'.35':'1')+';" aria-label="Exit this position">✕</button>';
    const lotSize = ptUnitsPerLot(p.symbol, p.instrument_type, p.lot_size);
    if(lotSize == null) ptWarnUnresolvedLot(p.symbol);
    const netUnits = lotSize == null ? '—' : Number(p.net_qty_lots) * lotSize;
    const absLots = Math.abs(Number(p.net_qty_lots));
    const qtyTitle = lotSize == null ? 'Lot size unresolved' : absLots + ' lots';
    const lotsSub = (lotSize != null && lotSize > 1)
      ? ' <span style="font-size:11px;opacity:.68;">('+absLots+'L)</span>'
      : '';
    return '<tr><td>'+ptEscAttr(p.symbol)+'</td><td title="'+ptEscAttr(p.expiry||'')+'">'+ptEscAttr(expCell)+'</td><td>'+ptEscAttr(label)+'</td><td title="'+ptEscAttr(qtyTitle)+'">'+ptEscAttr(netUnits)+lotsSub+'</td>'
      + '<td>'+ptFmtN(p.avg_price)+'</td><td>'+ptFmtN(p.last_price)+(p._live?' <span title="live" style="color:var(--pos,#2ecc71);">●</span>':(p._brokerLtp?' <span title="Broker position LTP" style="opacity:.6;">●</span>':''))+'</td>'
      + '<td class="'+ptPnlClass(p.unrealized_pnl)+'">'+ptFmtN(p.unrealized_pnl)+'</td>'
      + '<td><div class="pt-row-action-group">'+orderBtn+exitBtn+'</div></td></tr>';
  }).join('') || '<tr><td colspan="8" style="text-align:center;opacity:.5">No open positions</td></tr>';
  setHtmlIfChanged($i('pt-positions-table').querySelector('tbody'), posRows);
  const squareOffBtn = $i('pt-squareoff-all-btn');
  if(squareOffBtn){
    const canSquareOff = !_ptLiveMode && (pf.positions || []).length > 0;
    squareOffBtn.disabled = !canSquareOff;
    squareOffBtn.title = _ptLiveMode
      ? 'Disabled: positions shown are from the paper simulator, not the live broker book'
      : 'Send an opposite-side MARKET order to flatten every paper position';
    squareOffBtn.style.opacity = canSquareOff ? '1' : '.4';
    squareOffBtn.style.cursor = canSquareOff ? 'pointer' : 'default';
  }
}

// ── Render: order/trade log table (confirmed + still-pending rows) ──
function ptRenderOrdersTable(view, wsState){
  // Real backend-confirmed orders first, then any not-yet-confirmed
  // orders sent from this tab, so something always shows up the instant
  // "Place Order"/BUY/SELL is clicked instead of an empty table until
  // the next `orders` WS message arrives.
  // Orders/pending older than _ptOrdersResetAt are filtered out by the
  // "Reset" button (ptResetOrderLog) — same ordersSinceReset computed by
  // ptComputePortfolioView, reused here so the visible log and the
  // charges total can never drift out of sync with each other.
  const orders = view.ordersSinceReset;
  ptNotifyNewRejections(wsState.orders || []);
  const rowsAll = orders.slice(0, 50).map(o=>{
    const hasExpiry = o.instrument_type==='CE' || o.instrument_type==='PE' || o.instrument_type==='FUT';
    const label = (o.instrument_type==='CE'||o.instrument_type==='PE') ? (o.strike ? o.strike+' '+o.instrument_type : o.instrument_type) : (o.instrument_type||'');
    const priceVal = o.fill_price ?? o.limit_price;
    const tsVal = o.fill_timestamp ?? o.timestamp;
    const symText = o.symbol+(label?' '+label:'');
    const expCell = hasExpiry ? ptFmtExpiry(o.expiry) : '—';
    const sideCls = o.side === 'BUY' ? 'pt-side-buy' : 'pt-side-sell';
    const statusReason = o.reason || o.reject_reason || o.rejection_reason || o.message || o.error || '';
    const isRejected = String(o.status||'').toUpperCase()==='REJECTED';
    const isFilled = String(o.status||'').toUpperCase()==='FILLED';
    const isPending = String(o.status||'').toUpperCase()==='PENDING';
    const orderId = o.id || o.order_id || o.client_order_id;

    const displayStatus = isFilled ? 'SIM FILLED' : ptEscAttr(o.status);
    let statusTd = '<td title="Paper lifecycle: Submitted → '+displayStatus+' → Position/Closed">'+displayStatus+'</td>';
    if(isRejected){
      statusTd = '<td class="pt-neg pt-status-tap" data-reason="'+ptEscAttr(statusReason || 'No reason provided by engine')+'" title="Paper simulation rejected — tap for reason">SIM REJECTED</td>';
    } else if(isPending){
      const cancelBtn = '<button type="button" data-cancel-order-id="'+ptEscAttr(o.id)+'" title="Cancel this pending order" '
        + 'style="cursor:pointer;margin-left:6px;font-size:9px;font-weight:800;padding:1px 4px;border-radius:3px;'
        + 'background:var(--neg,#e74c3c);color:#fff;border:0;" aria-label="Cancel this pending order">✕</button>';
      statusTd = '<td>'+ptEscAttr(o.status) + cancelBtn + '</td>';
    }
    const repeatTd = orderId && !isPending
      ? '<td><button type="button" class="pt-repeat-order-btn" data-repeat-order-id="'+ptEscAttr(orderId)+'" title="Copy this order to Order Entry for review">Repeat</button></td>'
      : '<td></td>';
    const modifyTd = orderId && isPending && String(o.order_type||'').toUpperCase()==='LIMIT'
      ? '<td><div class="pt-row-action-group"><button type="button" class="pt-modify-order-btn" data-modify-order-id="'+ptEscAttr(orderId)+'" title="Modify pending paper LIMIT order">Modify</button><button type="button" class="pt-repeat-order-btn" data-repeat-order-id="'+ptEscAttr(orderId)+'" title="Open Order Entry prefilled with this order">Order</button></div></td>'
      : repeatTd;

    // Only a FILLED order actually incurs statutory charges — a REJECTED
    // or still-PENDING order never executed, so there's no turnover to
    // charge against.
    let chargesTd = '<td style="opacity:.4;">—</td>';
    if(isFilled){
      const lot = o.lot_size != null ? o.lot_size : ptGetLotSize(o.symbol);
      if(lot == null){
        ptWarnUnresolvedLot(o.symbol);
        chargesTd = '<td style="opacity:.4;" title="Lot size not resolved yet">…</td>';
      } else {
        const c = ptCalcCharges(priceVal, o.qty_lots, lot, o.side);
        const chargeKey = String(orderId || [o.symbol, o.expiry, o.strike, o.side, o.qty_lots, tsVal].join('|'));
        _ptOrderCharges[chargeKey] = c;
        chargesTd = '<td class="pt-neg">'
          +'<button type="button" class="pt-charge-toggle" data-charge-key="'+ptEscAttr(chargeKey)+'" '
          +'title="Show statutory charge breakup (STT · exch txn · SEBI · stamp · brokerage · GST)">'
          +(_ptExpandedCharges.has(chargeKey)?'−':'+')+'</button> −'
          +ptFmtN(c.total,2)+'</td>';
      }
    }
    const lotSize = ptUnitsPerLot(o.symbol, o.instrument_type, o.lot_size);
    if(lotSize == null) ptWarnUnresolvedLot(o.symbol);
    const quantityUnits = lotSize == null ? '—' : Number(o.qty_lots) * lotSize;
    return '<tr><td title="'+ptEscAttr(symText)+'">'+ptEscAttr(symText)+'</td><td title="'+ptEscAttr(o.expiry||'')+'">'+ptEscAttr(expCell)+'</td>'
      + '<td><span class="pt-side-badge '+sideCls+'">'+ptEscAttr(o.side)+'</span></td><td title="'+ptEscAttr(lotSize == null ? 'Lot size unresolved' : o.qty_lots+' lots')+'">'+ptEscAttr(quantityUnits)+'</td>'
      + '<td>'+ptEscAttr(o.order_type)+'</td><td>'+ptFmtN(priceVal, 2)+'</td>' + chargesTd
      + statusTd + '<td>'+(tsVal ? new Date(tsVal*1000).toLocaleString('en-IN', {
  day: '2-digit', month: 'short', year: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: true
}) : '—')+'</td>' + modifyTd + '</tr>';
  });
  const rowsPending = _ptPending
    .filter(p=>!p.live && p.ts >= _ptOrdersResetAt*1000)
    // A pending row whose matching confirmed order has already arrived
    // (FILLED or REJECTED, now visible in rowsAll above) doesn't need to
    // keep showing separately — this used to only get cleaned up at the
    // 10s mark, so a normal fast fill briefly showed as two rows.
    .filter(p=>!ptFindMatchingConfirmedOrder(p, orders))
    .map(p=>{
    const hasExpiry = p.instrument_type==='CE' || p.instrument_type==='PE' || p.instrument_type==='FUT';
    const label = (p.instrument_type==='CE'||p.instrument_type==='PE') ? (p.strike ? p.strike+' '+p.instrument_type : p.instrument_type) : (p.instrument_type||'');
    const symText = p.symbol+(label?' '+label:'');
    const expCell = hasExpiry ? ptFmtExpiry(p.expiry) : '—';
    const sideCls = p.side === 'BUY' ? 'pt-side-buy' : 'pt-side-sell';
    const isTimeout = p.status === 'TIMEOUT';
    const statusTd = isTimeout
      ? '<td class="pt-neg pt-status-tap" data-reason="'+ptEscAttr('No confirmation received from the server for this order — it may not have been processed (e.g. an order type the backend doesn\'t support yet), or the response was lost. It was NOT necessarily filled; check Positions before assuming otherwise.')+'" title="Tap for details">No response</td>'
      : '<td>'+ptEscAttr(p.status)+'…</td>';
    const modifyTd = !isTimeout && !p.live && p.order_type === 'LIMIT'
      ? '<td><button type="button" class="pt-modify-order-btn" data-modify-order-id="'+ptEscAttr(p.client_order_id || p.id)+'" title="Modify this pending paper LIMIT order">Modify</button></td>'
      : '<td></td>';
    const lotSize = ptUnitsPerLot(p.symbol, p.instrument_type);
    if(lotSize == null) ptWarnUnresolvedLot(p.symbol);
    const quantityUnits = lotSize == null ? '—' : Number(p.qty_lots) * lotSize;
    return '<tr style="opacity:'+(isTimeout?'1':'.7')+';"><td title="'+ptEscAttr(symText)+'">'+ptEscAttr(symText)+'</td><td title="'+ptEscAttr(p.expiry||'')+'">'+ptEscAttr(expCell)+'</td>'
      + '<td><span class="pt-side-badge '+sideCls+'">'+ptEscAttr(p.side)+'</span></td><td title="'+ptEscAttr(lotSize == null ? 'Lot size unresolved' : p.qty_lots+' lots')+'">'+ptEscAttr(quantityUnits)+'</td>'
      + '<td>'+ptEscAttr(p.order_type)+'</td><td>'+ptFmtN(p.limit_price, 2)+'</td><td style="opacity:.4;">—</td>'
      + statusTd + '<td>'+new Date(p.ts).toLocaleTimeString()+'</td>'+modifyTd+'</tr>';
  });
  const ordRows = (rowsPending.join('') + rowsAll.join(''))
    || '<tr><td colspan="10" style="text-align:center;opacity:.5">No orders yet</td></tr>';
  const ordersTbody = $i('pt-orders-table').querySelector('tbody');
  setHtmlIfChanged(ordersTbody, ordRows);
  ptRestoreChargeDetails(ordersTbody);
}

// ── Portfolio view tabs (Live | Paper) ────────────────────────────────
// Live pane pulls the real Angel One book (positions / orders / trades)
// via /api/broker/*; Paper pane keeps the simulated engine's data.
let _ptPortfolioView = 'live';

// Wipes the paper book and re-imports every executed AngelOne fill at its
// actual price/time, so the paper GUI mirrors the real trading day.
async function ptImportBrokerTrades(){
  const brokerName = typeof ptActiveBrokerLabel === 'function' ? ptActiveBrokerLabel() : 'broker';
  if(!confirm('This CLEARS all paper trading history, then imports your real ' + brokerName + ' trades as FILLED orders at actual prices. Continue?')) return;
  const st = $i('pt-import-status');
  if(st) st.textContent = 'Importing…';
  try{
    const res = await fetch('/api/paper/import-broker', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({reset:true}),
    });
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if(st) st.textContent = 'Imported ' + data.imported + ' orders'
      + (data.fills ? ' (' + data.fills + ' fills)' : '')
      + (data.skipped ? ' · ' + data.skipped + ' skipped' : '');
    // Imported fills carry their REAL fill timestamps (earlier today) —
    // a previously-set "Reset" cutoff would filter the entire book out
    // of the order log, so clear it on successful import.
    _ptOrdersResetAt = 0;
    try{ localStorage.removeItem('pt_orders_reset_at'); }catch(e){}
    sendWsMessage('refresh_portfolio', {});
    ptToast('Imported ' + data.imported + ' broker orders into paper trading', 'ok');
  }catch(e){
    if(st) st.textContent = 'Import failed: ' + (e && e.message || e);
    ptToast('Broker import failed: ' + (e && e.message || e), 'err');
  }
}
window.ptImportBrokerTrades = ptImportBrokerTrades;

function ptSetPortfolioView(mode){
  _ptPortfolioView = mode === 'paper' ? 'paper' : (mode === 'holdings' ? 'holdings' : 'live');
  const livePane = $i('pt-view-live');
  const holdingsPane = $i('pt-view-holdings');
  const paperPane = $i('pt-view-paper');
  const liveTab = $i('pt-view-tab-live');
  const holdingsTab = $i('pt-view-tab-holdings');
  const paperTab = $i('pt-view-tab-paper');
  const liveCtx = $i('pt-ctx-live');
  const paperCtx = $i('pt-ctx-paper');
  if(livePane) livePane.hidden = _ptPortfolioView !== 'live';
  if(holdingsPane) holdingsPane.hidden = _ptPortfolioView !== 'holdings';
  if(paperPane) paperPane.hidden = _ptPortfolioView !== 'paper';
  if(liveCtx) liveCtx.hidden = _ptPortfolioView === 'paper';
  if(paperCtx) paperCtx.hidden = _ptPortfolioView !== 'paper';
  if(liveTab) liveTab.classList.toggle('active', _ptPortfolioView === 'live');
  if(holdingsTab) holdingsTab.classList.toggle('active', _ptPortfolioView === 'holdings');
  if(paperTab) paperTab.classList.toggle('active', _ptPortfolioView === 'paper');
  if(liveTab){ liveTab.setAttribute('aria-selected', String(_ptPortfolioView === 'live')); liveTab.tabIndex = _ptPortfolioView === 'live' ? 0 : -1; }
  if(holdingsTab){ holdingsTab.setAttribute('aria-selected', String(_ptPortfolioView === 'holdings')); holdingsTab.tabIndex = _ptPortfolioView === 'holdings' ? 0 : -1; }
  if(paperTab){ paperTab.setAttribute('aria-selected', String(_ptPortfolioView === 'paper')); paperTab.tabIndex = _ptPortfolioView === 'paper' ? 0 : -1; }
  if(_ptPortfolioView === 'live') ptRefreshLiveView();
  if(_ptPortfolioView === 'holdings'){
    ptRefreshBrokerAccount();
    ptRefreshBrokerHoldings();
  }
}
window.ptSetPortfolioView = ptSetPortfolioView;

// Live sections are an accordion — at most one of positions / orders /
// trades is expanded at a time. Clicking a summary count (or the section
// header) toggles it; opening one collapses the others. ptCollapseLiveSection
// gives each header a one-click "–" collapse without scrolling away.
const _PT_LIVE_SECTIONS = ['positions', 'orders', 'trades'];
function ptSetLiveSection(which, open){
  _PT_LIVE_SECTIONS.forEach(k=>{
    const el = $i('pt-live-sec-' + k);
    if(el) el.open = (k === which) ? !!open : false;
  });
  if(open){
    const el = $i('pt-live-sec-' + which);
    if(el) el.scrollIntoView({block:'nearest', behavior:'smooth'});
  }
}
function ptToggleLiveSection(which){
  const el = $i('pt-live-sec-' + which);
  if(!el) return;
  ptSetLiveSection(which, !el.open);
}
function ptCollapseLiveSection(which){
  ptSetLiveSection(which, false);
}
window.ptToggleLiveSection = ptToggleLiveSection;
window.ptCollapseLiveSection = ptCollapseLiveSection;

async function ptRefreshLiveView(){
  if(document.hidden || !_ptLivePanelOpen()) return;
  if(_ptPortfolioView === 'paper'){
    ptRefreshBrokerPositions();
    return;
  }
  ptRefreshBrokerAccount();
  ptRefreshBrokerPositions();
  ptRefreshBrokerOrders();
  ptRefreshBrokerTrades();
}
window.ptRefreshLiveView = ptRefreshLiveView;

// Broker identity + live funds/margin (/api/broker/account) — the strip at
// the top of the Live tab. Auto-refreshes on the same 30s timer as the
// rest of the live book.
let _ptSelectedAccountBroker = (function(){
  try{ return String(sessionStorage.getItem('pt_selected_account_broker') || '').trim().toUpperCase(); }
  catch(_){ return ''; }
})();
let _ptViewingPrimaryBroker = true;

function _ptBrokerQuery(){
  return _ptSelectedAccountBroker ? ('?broker=' + encodeURIComponent(_ptSelectedAccountBroker)) : '';
}

function ptSelectAccountBroker(brokerKey){
  const next = String(brokerKey || '').trim().toUpperCase();
  _ptSelectedAccountBroker = next;
  try{
    if(next) sessionStorage.setItem('pt_selected_account_broker', next);
    else sessionStorage.removeItem('pt_selected_account_broker');
  }catch(_){}
  if(_ptPortfolioView === 'holdings'){
    ptRefreshBrokerAccount();
    ptRefreshBrokerHoldings();
  } else {
    ptRefreshLiveView();
  }
}
window.ptSelectAccountBroker = ptSelectAccountBroker;

async function ptRefreshBrokerHoldings(){
  if(!_ptLivePanelOpen()) return;
  const tbody = $i('pt-holdings-table') && $i('pt-holdings-table').querySelector('tbody');
  if(!tbody) return;
  try{
    const res = await fetch('/api/broker/holdings' + _ptBrokerQuery(), {cache:'no-store'});
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    ptRenderBrokerHoldings(data);
  }catch(e){
    ['pt-holdings-count-header','pt-holdings-invested-header','pt-holdings-current-header','pt-holdings-pnl-header','pt-holdings-day-header'].forEach(id => {
      const el = $i(id); if(el){ el.textContent = '—'; el.className = ''; }
    });
    setHtmlIfChanged(tbody, '<tr><td colspan="11" style="text-align:center;color:var(--neg,#e74c3c)">'
      +ptEscAttr('Holdings unavailable: ' + (e && e.message || e))+'</td></tr>');
  }
}
window.ptRefreshBrokerHoldings = ptRefreshBrokerHoldings;

function ptRenderBrokerHoldings(data){
  const rows = Array.isArray(data && data.holdings) ? data.holdings : [];
  const cntEl = $i('pt-holdings-count-header');
  const invEl = $i('pt-holdings-invested-header');
  const curEl = $i('pt-holdings-current-header');
  const pnlEl = $i('pt-holdings-pnl-header');
  const dayEl = $i('pt-holdings-day-header');
  if(cntEl) cntEl.textContent = String(rows.length);
  if(invEl) invEl.textContent = data.invested_total == null ? '—' : ptFmtN(data.invested_total, 2);
  if(curEl) curEl.textContent = data.current_total == null ? '—' : ptFmtN(data.current_total, 2);
  if(pnlEl){
    const pct = data.pnl_pct == null ? '' : (' (' + (data.pnl_pct >= 0 ? '+' : '') + ptFmtN(data.pnl_pct, 2) + '%)');
    pnlEl.textContent = data.pnl_total == null ? '—' : (ptFmtN(data.pnl_total, 2) + pct);
    pnlEl.className = data.pnl_total == null ? '' : (data.pnl_total >= 0 ? 'pt-pos' : 'pt-neg');
  }
  if(dayEl){
    dayEl.textContent = data.day_pnl_total == null ? '—' : ptFmtN(data.day_pnl_total, 2);
    dayEl.className = data.day_pnl_total == null ? '' : (data.day_pnl_total >= 0 ? 'pt-pos' : 'pt-neg');
  }
  const tbody = $i('pt-holdings-table') && $i('pt-holdings-table').querySelector('tbody');
  if(!tbody) return;
  if(!rows.length){
    setHtmlIfChanged(tbody, '<tr><td colspan="11" style="text-align:center;opacity:.5">No demat holdings</td></tr>');
    return;
  }
  const html = rows.map(h => {
    const pCls = h.pnl == null ? '' : (h.pnl >= 0 ? 'pt-pos' : 'pt-neg');
    const sym = h.symbol + (h.exchange ? ' · ' + h.exchange : '');
    const isin = h.isin || '';
    return '<tr>'
      + '<td class="pt-holdings-symbol" title="' + ptEscAttr(sym) + '">' + ptEscAttr(sym) + '</td>'
      + '<td class="pt-holdings-isin" title="' + ptEscAttr(isin || 'ISIN unavailable') + '">' + ptEscAttr(isin || '—') + '</td>'
      + '<td>' + ptFmtN(h.qty, 0) + '</td>'
      + '<td>' + (h.t1_qty ? ptFmtN(h.t1_qty, 0) : '—') + '</td>'
      + '<td>' + (h.pledged_qty ? ptFmtN(h.pledged_qty, 0) : '—') + '</td>'
      + '<td>' + (h.avg_price == null ? '—' : ptFmtN(h.avg_price, 2)) + '</td>'
      + '<td>' + (h.ltp == null ? '—' : ptFmtN(h.ltp, 2)) + '</td>'
      + '<td>' + (h.invested == null ? '—' : ptFmtN(h.invested, 2)) + '</td>'
      + '<td>' + (h.current_value == null ? '—' : ptFmtN(h.current_value, 2)) + '</td>'
      + '<td class="' + pCls + '">' + (h.pnl == null ? '—' : ptFmtN(h.pnl, 2)) + '</td>'
      + '<td class="' + pCls + '">' + (h.pnl_pct == null ? '—' : ((h.pnl_pct >= 0 ? '+' : '') + ptFmtN(h.pnl_pct, 2) + '%')) + '</td>'
      + '</tr>';
  }).join('');
  setHtmlIfChanged(tbody, html);
}
window.ptRenderBrokerHoldings = ptRenderBrokerHoldings;

async function ptRefreshBrokerAccount(){
  if(!_ptLivePanelOpen()) return;
  const fundsEl = $i('pt-live-funds');
  if(!fundsEl) return;
  try{
    const res = await fetch('/api/broker/account' + _ptBrokerQuery(), {cache:'no-store'});
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    ptRenderBrokerAccount(data);
  }catch(e){
    setHtmlIfChanged(fundsEl, '<span style="color:var(--neg,#e74c3c)">'
      +ptEscAttr('Account unavailable: ' + (e && e.message || e))+'</span>');
  }
}
window.ptRefreshBrokerAccount = ptRefreshBrokerAccount;

function _ptFundChip(label, value, cls, title){
  return '<span class="pt-fund-chip"'+(title?' title="'+ptEscAttr(title)+'"':'')+'><em>'+ptEscAttr(label)+'</em>'
    +'<b class="'+(cls||'')+'">'+(value==null?'—':ptFmtN(value,2))+'</b></span>';
}

function ptRenderBrokerAccount(data){
  const resolvedLabel = String(data.broker_label || data.broker || 'Broker');
  _ptViewingPrimaryBroker = data.is_primary !== false;
  if(typeof ptSetActiveBrokerLabel === 'function') ptSetActiveBrokerLabel(resolvedLabel);
  if(data.charge_rates && typeof ptSyncChargeRates === 'function') ptSyncChargeRates(data.charge_rates);
  const selectEl = $i('pt-live-broker-select');
  const nameEl = $i('pt-live-broker-name');
  if(selectEl && Array.isArray(data.available_brokers) && data.available_brokers.length){
    selectEl.hidden = false;
    if(nameEl) nameEl.hidden = true;
    const activeVal = String(data.broker || '').toUpperCase();
    const sig = data.available_brokers.map(b => `${b.id}:${b.primary ? 1 : 0}:${b.configured ? 1 : 0}`).join('|');
    if(selectEl.dataset.sig !== sig){
      selectEl.replaceChildren();
      data.available_brokers.forEach(b => {
        const suffix = b.primary ? ' (Orders)' : (b.configured ? '' : ' (No key)');
        selectEl.appendChild(new Option(`${b.label || b.id}${suffix}`, b.id));
      });
      selectEl.dataset.sig = sig;
    }
    if(document.activeElement !== selectEl && activeVal) selectEl.value = activeVal;
  } else {
    if(selectEl) selectEl.hidden = true;
    if(nameEl){ nameEl.hidden = false; nameEl.textContent = resolvedLabel; }
  }
  const roEl = $i('pt-live-readonly-badge');
  if(roEl) roEl.hidden = _ptViewingPrimaryBroker;
  const codeEl = $i('pt-live-client-code');
  if(codeEl) codeEl.textContent = data.client_code ? ('A/C ' + data.client_code) : '';
  const profileEl = $i('pt-live-profile');
  if(profileEl){
    const p = data.profile || {};
    const rows = [];
    const addRow = (lbl, val) => {
      if(val != null && String(val).trim() !== ''){
        rows.push('<div class="pt-profile-row"><span>'+ptEscAttr(lbl)+'</span><b>'+ptEscAttr(String(val))+'</b></div>');
      }
    };
    addRow('Broker', resolvedLabel);
    addRow('Access', _ptViewingPrimaryBroker ? 'Primary (Orders)' : 'Read-only view');
    addRow('Client ID', p.client_id || data.client_code);
    addRow('Name', p.name);
    addRow('Email', p.email);
    if(Array.isArray(p.segments) && p.segments.length) addRow('Segments', p.segments.join(', '));
    if(Array.isArray(p.exchanges) && p.exchanges.length) addRow('Exchanges', p.exchanges.join(', '));
    if(Array.isArray(p.products) && p.products.length) addRow('Products', p.products.join(', '));
    if(typeof p.ddpi === 'boolean') addRow('DDPI', p.ddpi ? 'Enabled' : 'Disabled');
    setHtmlIfChanged(profileEl, rows.join(''));
  }
  const fundsEl = $i('pt-live-funds');
  if(!fundsEl) return;
  if(data.funds_error){
    setHtmlIfChanged(fundsEl, '<span style="color:var(--neg,#e74c3c)">'
      +ptEscAttr('Funds unavailable: ' + data.funds_error)+'</span>');
    return;
  }
  const f = data.funds || {};
  const chips = [
    _ptFundChip('Available', f.available_margin),
    _ptFundChip('Cash', f.available_cash),
    _ptFundChip('Margin used (net)', f.utilised_margin,
      (Number(f.utilised_margin)||0) < 0 ? 'pt-pos' : 'pt-neg',
      'Collateral blocked by your open positions/orders, net of booked profit — NOT charges. Green (negative) means profit was credited against your margin (profit received), not that you owe anything.'),
    _ptFundChip('SPAN', f.utilised_span, 'pt-neg'),
    _ptFundChip('Exposure', f.utilised_exposure, 'pt-neg'),
    _ptFundChip('Collateral', f.collateral),
    _ptFundChip('M2M unreal.', f.m2m_unrealized, (Number(f.m2m_unrealized)||0)>=0?'pt-pos':'pt-neg'),
    _ptFundChip('M2M real.', f.m2m_realized, (Number(f.m2m_realized)||0)>=0?'pt-pos':'pt-neg'),
  ].join('');
  setHtmlIfChanged(fundsEl, chips);
}
window.ptRenderBrokerAccount = ptRenderBrokerAccount;

function _ptLivePanelOpen(){
  const panel = $i('pt-portfolio-panel');
  return !panel || panel.classList.contains('open');
}

async function ptRefreshBrokerPositions(){
  if(!_ptLivePanelOpen()) return;
  const tbody = $i('pt-live-positions-table') && $i('pt-live-positions-table').querySelector('tbody');
  if(!tbody) return;
  try{
    const res = await fetch('/api/broker/positions' + _ptBrokerQuery(), {cache:'no-store'});
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    ptRenderBrokerPositions(data.positions || [], data.realised_total);
    if(AppState.wsState && typeof renderPaperTradingPanel === 'function'){
      renderPaperTradingPanel(AppState.wsState);
    }
  }catch(e){
    setHtmlIfChanged(tbody, '<tr><td colspan="10" style="text-align:center;opacity:.6">'
      +ptEscAttr('Positions unavailable: ' + (e && e.message || e))+'</td></tr>');
  }
}
window.ptRefreshBrokerPositions = ptRefreshBrokerPositions;

function ptResolveBrokerPositionLtp(pos){
  if(!pos || !_ptBrokerPositionsCache.length) return null;
  const sym = String(pos.symbol || '').trim().toUpperCase();
  const exp = ptNormalizeExpiry(pos.expiry || '');
  const itype = String(pos.instrument_type || '').trim().toUpperCase();
  const strike = pos.strike != null ? Number(pos.strike) : null;
  for(const bp of _ptBrokerPositionsCache){
    const ltp = Number(bp && bp.ltp);
    if(!Number.isFinite(ltp) || ltp <= 0) continue;
    const c = ptParseContract(bp.symbol, bp);
    if(String(c.underlying || '').trim().toUpperCase() !== sym) continue;
    const bpType = String(c.instrumentType || '').trim().toUpperCase();
    if(itype === 'CE' || itype === 'PE'){
      if(bpType !== itype) continue;
      if(exp && ptNormalizeExpiry(c.expiry) !== exp) continue;
      if(strike != null && Number(c.strike) !== strike) continue;
      return ltp;
    }
    if(itype === 'FUT' && bpType === 'FUT'){
      if(!exp || ptNormalizeExpiry(c.expiry) === exp) return ltp;
    }
  }
  return null;
}
window.ptResolveBrokerPositionLtp = ptResolveBrokerPositionLtp;

// "NIFTY01DEC2626000CE" → { underlying:'NIFTY', expiry:'01DEC26', strike:26000, type:'CE' }
// Falls back gracefully for futures/equity symbols we can't parse.
function ptParseContract(symbol, p){
  const sym = String(symbol || '');
  const m = sym.match(/^([A-Za-z]+?)(\d{2}[A-Za-z]{3}(?:\d{4}(?=(?:CE|PE|FUT|$))|\d{2}))(?:(\d+(?:\.\d+)?)(CE|PE)|(FUT))?$/i);
  const underlying = (m && m[1]) || String(p.underlying || '').toUpperCase()
    || sym.replace(/\d.*$/, '') || sym;
  const rawExpiry = String(p.expiry || (m && m[2]) || '');
  const expiryMatch = rawExpiry.match(/^(\d{2})-?([A-Za-z]{3})-?(\d{2,4})$/);
  const expiry = expiryMatch
    ? `${expiryMatch[1]}-${expiryMatch[2][0].toUpperCase()}${expiryMatch[2].slice(1).toLowerCase()}-${expiryMatch[3].length === 2 ? '20' + expiryMatch[3] : expiryMatch[3]}`
    : rawExpiry;
  const expiryLabel = expiryMatch
    ? `${expiryMatch[1]} ${expiryMatch[2][0].toUpperCase()}${expiryMatch[2].slice(1).toLowerCase()}'${expiryMatch[3].slice(-2)}`
    : expiry;
  const strike = p.strike != null ? Number(p.strike) : (m && m[3] ? Number(m[3]) : null);
  const otype = String(p.option_type || (m && (m[4] || m[5])) || '').toUpperCase();
  const isOpt = /OPT/i.test(String(p.instrument_type || '')) || otype === 'CE' || otype === 'PE';
  const isFut = /FUT$/i.test(sym) || /^FUT/i.test(String(p.instrument_type || '')) || otype === 'FUT';
  const exch = String(p.exchange || '').toUpperCase();
  const instrumentType = isOpt ? (otype === 'PE' ? 'PE' : 'CE') : isFut ? 'FUT' : ((exch === 'NSE' || exch === 'BSE') ? 'EQ' : '');
  let desc = underlying;
  if(isOpt && strike != null) desc += ' ' + ptFmtN(strike, strike % 1 ? 2 : 0) + ' ' + otype;
  else if(isFut) desc += ' FUT';
  if(expiryLabel) desc += ' · ' + expiryLabel;
  return { desc, sym, underlying, expiry, strike, instrumentType };
}

function ptOpenOrderForBrokerPosition(index){
  const p = _ptBrokerPositionsCache[index];
  if(!p || typeof ptOpenOrderFormForSpec !== 'function') return false;
  const c = ptParseContract(p.symbol, p);
  const qtyUnits = Math.abs(Number(p.qty) || 0);
  const tbody = $i('pt-live-positions-table')?.querySelector('tbody');
  const exitTypeEl = tbody?.querySelector('[data-live-exit-type="'+index+'"]');
  const exitPriceEl = tbody?.querySelector('[data-live-exit-price="'+index+'"]');
  const rowOrderType = String(exitTypeEl?.value || 'MARKET').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
  const rowPrice = Number(exitPriceEl?.value);
  const ltp = Number(p.ltp);
  const limitPrice = rowOrderType === 'LIMIT' && Number.isFinite(rowPrice) && rowPrice > 0
    ? rowPrice
    : (Number.isFinite(ltp) && ltp > 0 ? ltp : null);
  return ptOpenOrderFormForSpec({
    symbol: c.underlying,
    exchange: p.exchange,
    instrument_type: c.instrumentType || 'CE',
    expiry: c.expiry,
    strike: c.strike,
    side: Number(p.qty) < 0 ? 'SELL' : 'BUY',
    qty_units: qtyUnits > 0 ? qtyUnits : null,
    lot_size: p.lot_size,
    order_type: rowOrderType,
    limit_price: limitPrice,
    notice: 'Prefilled from Position — choose BUY/SELL, qty & price, then place order.',
  });
}
window.ptOpenOrderForBrokerPosition = ptOpenOrderForBrokerPosition;

function ptOpenOrderForPaperPosition(index){
  const p = _ptPaperPositionsCache[index];
  if(!p || typeof ptOpenOrderFormForSpec !== 'function') return false;
  const qtyLots = Math.abs(Number(p.net_qty_lots) || 0);
  const lastPrice = Number(p.last_price);
  return ptOpenOrderFormForSpec({
    symbol: p.symbol,
    instrument_type: p.instrument_type,
    expiry: p.expiry,
    strike: p.strike,
    side: Number(p.net_qty_lots) < 0 ? 'SELL' : 'BUY',
    qty_lots: qtyLots > 0 ? qtyLots : 1,
    lot_size: p.lot_size,
    order_type: 'MARKET',
    limit_price: Number.isFinite(lastPrice) && lastPrice > 0 ? lastPrice : null,
    notice: 'Prefilled from Paper Position — choose BUY/SELL, qty & price, then place order.',
  });
}
window.ptOpenOrderForPaperPosition = ptOpenOrderForPaperPosition;

function ptOpenOrderForBrokerOrder(index){
  const o = _ptBrokerOrdersCache[index];
  if(!o || typeof ptOpenOrderFormForSpec !== 'function') return false;
  const c = ptParseContract(o.symbol, o);
  const qtyUnits = Math.abs(Number(o.qty) || 0);
  const orderType = String(o.order_type || '').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
  const rawPrice = Number(o.limit_price) > 0 ? Number(o.limit_price) : Number(o.price);
  return ptOpenOrderFormForSpec({
    symbol: c.underlying,
    exchange: o.exchange,
    instrument_type: c.instrumentType || 'CE',
    expiry: c.expiry,
    strike: c.strike,
    side: String(o.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
    qty_units: qtyUnits > 0 ? qtyUnits : null,
    lot_size: o.lot_size,
    order_type: orderType,
    limit_price: orderType === 'LIMIT' && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null,
    notice: 'Prefilled from Order — review side, qty & price, then place order.',
  });
}
window.ptOpenOrderForBrokerOrder = ptOpenOrderForBrokerOrder;

let _ptBrokerPositionsCache = [];
let _ptLivePositionSort = { key: null, direction: 1 };
let _ptBrokerPositionCharges = new Map();
function _ptCompareTableValues(a, b, direction){
  if (a == null || a === '') return b == null || b === '' ? 0 : 1;
  if (b == null || b === '') return -1;
  const an = Number(a), bn = Number(b);
  if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * direction;
  return String(a).localeCompare(String(b), undefined, {numeric:true, sensitivity:'base'}) * direction;
}
function _ptSyncSortHeaders(table, attr, sort){
  if (!table) return;
  table.querySelectorAll('['+attr+']').forEach(button=>{
    const active = button.dataset[attr.replace(/^data-/, '').replace(/-([a-z])/g, (_,c)=>c.toUpperCase())] === sort.key;
    button.parentElement.setAttribute('aria-sort', active ? (sort.direction === 1 ? 'ascending' : 'descending') : 'none');
    const label = button.dataset.sortLabel || button.textContent.replace(/ [▲▼]$/, '');
    button.dataset.sortLabel = label;
    button.textContent = label + (active ? (sort.direction === 1 ? ' ▲' : ' ▼') : '');
  });
}
function ptSquareOffBrokerPosition(index, orderType, limitPrice){
  const p = _ptBrokerPositionsCache[index];
  if(!p || p.closed || !Number(p.qty)) return false;
  const c = ptParseContract(p.symbol, p);
  const lotSize = Number(p.lot_size) || ptGetLotSize(c.underlying);
  const units = Math.abs(Number(p.qty));
  if(!c.instrumentType || !c.expiry || !Number.isFinite(lotSize) || lotSize <= 0 || units % lotSize !== 0){
    ptToast('Cannot safely size this exit from the broker position data', 'err');
    return false;
  }
  if(!['CE','PE','FUT'].includes(c.instrumentType)){
    ptToast('This live contract type cannot be exited from the portfolio yet', 'err');
    return false;
  }
  const rawProduct = String(p.product || p.producttype || p.productType || '').trim().toUpperCase();
  const productType = ({
    I: 'INTRADAY', MIS: 'INTRADAY', INTRADAY: 'INTRADAY',
    D: 'DELIVERY', CNC: 'DELIVERY', DELIVERY: 'DELIVERY',
    NRML: 'CARRYFORWARD', CARRYFORWARD: 'CARRYFORWARD',
    MTF: 'MARGIN', MARGIN: 'MARGIN',
  })[rawProduct];
  if(!productType){
    ptToast('Cannot safely exit: broker position has no recognized product type', 'err');
    return false;
  }
  const type = String(orderType || 'MARKET').toUpperCase();
  const price = type === 'LIMIT' ? Number(limitPrice) : null;
  if(!['MARKET','LIMIT'].includes(type) || (type === 'LIMIT' && (!Number.isFinite(price) || price <= 0))){
    ptToast('Enter a valid limit price or choose Market', 'err');
    return false;
  }
  return ptDispatchOrder({
    symbol: c.underlying,
    instrument_type: c.instrumentType,
    expiry: c.expiry,
    strike: c.strike,
    side: Number(p.qty) > 0 ? 'SELL' : 'BUY',
    qty_lots: units / lotSize,
    order_type: type,
    limit_price: price,
    product_type: productType,
    forceLive: true,
  });
}
window.ptSquareOffBrokerPosition = ptSquareOffBrokerPosition;

function ptResolveBrokerExitLtp(pos){
  if(!pos) return null;
  const direct = Number(pos.ltp);
  if(Number.isFinite(direct) && direct > 0) return direct;
  if(typeof ptParseContract === 'function' && typeof ptResolveLtp === 'function'){
    const c = ptParseContract(pos.symbol, pos);
    const live = Number(ptResolveLtp(c.underlying, c.instrumentType, c.expiry, c.strike));
    if(Number.isFinite(live) && live > 0) return live;
  }
  return null;
}

function ptRenderBrokerPositions(positions, realisedTotal){
  const tbody = $i('pt-live-positions-table') && $i('pt-live-positions-table').querySelector('tbody');
  if(!tbody) return;
  const list = positions || [];
  if(realisedTotal != null && Number.isFinite(Number(realisedTotal))) _ptBrokerRealisedTotal=Number(realisedTotal);
  _ptBrokerPositionsCache = list.slice(0, 80);
  if (!tbody.dataset.exitActionBound) {
    tbody.dataset.exitActionBound = 'true';
    tbody.addEventListener('change', event => {
      const select = event.target.closest('[data-live-exit-type]');
      if(!select) return;
      const index = Number(select.dataset.liveExitType);
      const price = tbody.querySelector('[data-live-exit-price="'+select.dataset.liveExitType+'"]');
      if(!price) return;
      const isLimit = select.value === 'LIMIT';
      price.disabled = !isLimit;
      if(isLimit){
        if(!String(price.value || '').trim()){
          const ltp = ptResolveBrokerExitLtp(_ptBrokerPositionsCache[index]);
          if(ltp != null) price.value = (Math.round(ltp * 20) / 20).toFixed(2);
        }
      }else{
        price.value = '';
      }
    });
    tbody.addEventListener('click', event => {
      const button = event.target.closest('[data-live-exit-index]');
      if (button && !button.disabled){
        const index = button.dataset.liveExitIndex;
        const type = tbody.querySelector('[data-live-exit-type="'+index+'"]');
        const price = tbody.querySelector('[data-live-exit-price="'+index+'"]');
        ptSquareOffBrokerPosition(Number(index), type && type.value, price && price.value);
      }
    });
  }
  const savedExitDrafts = new Map();
  tbody.querySelectorAll('tr[data-live-pos-symbol]').forEach(tr => {
    const select = tr.querySelector('[data-live-exit-type]');
    const price = tr.querySelector('[data-live-exit-price]');
    if(select && select.value === 'LIMIT' && price){
      savedExitDrafts.set(tr.dataset.livePosSymbol, String(price.value || ''));
    }
  });
  const displayList = list.slice(0, 80);
  if (_ptLivePositionSort.key) {
    const {key, direction} = _ptLivePositionSort;
    displayList.sort((a, b) => {
      const chargeA = _ptBrokerPositionCharges.get(String(a.symbol||'').toUpperCase());
      const chargeB = _ptBrokerPositionCharges.get(String(b.symbol||'').toUpperCase());
      const av = key === 'side' ? (Number(a.qty) >= 0 ? 'LONG' : 'SHORT') : key === 'symbol' ? ptParseContract(a.symbol, a).desc : key === 'charges' ? chargeA : a[key];
      const bv = key === 'side' ? (Number(b.qty) >= 0 ? 'LONG' : 'SHORT') : key === 'symbol' ? ptParseContract(b.symbol, b).desc : key === 'charges' ? chargeB : b[key];
      return _ptCompareTableValues(av, bv, direction);
    });
  }
  const table = $i('pt-live-positions-table');
  if (table && !table.dataset.sortBound) {
    table.dataset.sortBound = 'true';
    table.querySelector('thead').addEventListener('click', event => {
      const button = event.target.closest('[data-live-pos-sort]');
      if (!button) return;
      const key = button.dataset.livePosSort;
      _ptLivePositionSort = {key, direction: _ptLivePositionSort.key === key ? -_ptLivePositionSort.direction : 1};
      ptRenderBrokerPositions(_ptBrokerPositionsCache, _ptBrokerRealisedTotal);
    });
  }
  _ptSyncSortHeaders(table, 'data-live-pos-sort', _ptLivePositionSort);
  const rows = displayList.map(p=>{
    const qty = Number(p.qty) || 0;
    const closed = !!p.closed || !qty;
    // Open rows show unrealised P&L; closed (squared-off) rows show the
    // realised figure Angel books on them.
    const pnl = closed ? (p.realised != null ? Number(p.realised) : null)
                       : (p.pnl == null ? null : Number(p.pnl));
    const pnlCls = pnl == null ? '' : (pnl >= 0 ? 'pt-pos' : 'pt-neg');
    const sideCls = closed ? '' : (qty >= 0 ? 'pt-side-buy' : 'pt-side-sell');
    const sideTxt = closed ? 'CLOSED' : (qty > 0 ? 'LONG' : 'SHORT');
    const c = ptParseContract(p.symbol, p);
    const lotSize = Number(p.lot_size) || ptGetLotSize(c.underlying);
    const canExit = _ptViewingPrimaryBroker && !closed && !!c.instrumentType && !!c.expiry && Number.isFinite(lotSize)
      && lotSize > 0 && Math.abs(qty) % lotSize === 0;
    const liveLots = (!closed && Number.isFinite(lotSize) && lotSize > 1 && Math.abs(qty) % lotSize === 0)
      ? Math.abs(qty) / lotSize : null;
    const liveLotsSub = liveLots != null
      ? ' <span style="font-size:11px;opacity:.68;" title="'+ptFmtN(liveLots,0)+' lot'+(liveLots===1?'':'s')+'">('+ptFmtN(liveLots,0)+'L)</span>'
      : '';
    const symKey = String(p.symbol || '').toUpperCase();
    const coverage = p.exit_coverage && typeof p.exit_coverage === 'object' ? p.exit_coverage : null;
    const coverageStatus = coverage ? String(coverage.status || 'unverified') : 'unverified';
    const coverageText = coverageStatus === 'covered' ? 'Covered'
      : coverageStatus === 'partial' ? `Partial ${ptFmtN(coverage.protected_qty, 0)}/${ptFmtN(Math.abs(qty), 0)}`
      : coverageStatus === 'unprotected' ? 'No stop'
      : coverageStatus === 'closed' ? 'Closed' : 'Unverified';
    const coverageClass = coverageStatus === 'covered' ? 'pt-pos'
      : coverageStatus === 'unprotected' ? 'pt-neg' : '';
    const coverageTitle = coverageStatus === 'unverified'
      ? 'Could not verify matching stop orders in the broker order book.'
      : 'Active matching stop quantity: ' + (coverage && coverage.protected_qty != null ? ptFmtN(coverage.protected_qty, 0) : 'not verified');
    return '<tr data-live-pos-symbol="'+ptEscAttr(symKey)+'"'+(closed?' style="opacity:.55"':'')+'><td class="pt-live-contract-cell" title="'+ptEscAttr(c.sym)+'"><div class="pt-live-contract-name">'+ptEscAttr(c.desc)+'</div>'
      +'<div class="pt-live-contract-symbol">'+ptEscAttr(c.sym)
      +(p.exchange ? ' · '+ptEscAttr(String(p.exchange)) : '')+'</div></td>'
      +'<td><span class="pt-side-badge '+sideCls+'">'+sideTxt+'</span></td>'
      +'<td title="'+(liveLots!=null?(ptFmtN(liveLots,0)+' lots'):'')+'">'+(closed?'—':((qty>0?'+':'')+ptFmtN(qty,0)+liveLotsSub))+'</td><td>'+ptFmtN(p.avg_buy_price,2)+'</td><td>'+ptFmtN(p.avg_sell_price,2)+'</td><td>'+ptFmtN(p.ltp,2)+'</td>'
      +'<td class="'+pnlCls+'" title="'+(closed?'Realised':'Unrealised')+' P&L">'
      +(pnl==null?'—':ptFmtN(pnl,2))+'</td><td class="pt-neg" title="Estimated charges on executed trades for this contract">'+(_ptBrokerPositionCharges.has(String(p.symbol||'').toUpperCase())?'−'+ptFmtN(_ptBrokerPositionCharges.get(String(p.symbol||'').toUpperCase()),2):'—')+'</td>'
      +'<td class="'+coverageClass+'" title="'+ptEscAttr(coverageTitle)+'">'+ptEscAttr(coverageText)+'</td><td>'
      +'<div style="display:flex;gap:4px;align-items:center;justify-content:center;flex-wrap:nowrap">'
      +'<button type="button" data-live-pos-order-index="'+list.indexOf(p)+'" class="pt-live-order-action pt-row-order-btn" style="flex-shrink:0" title="Open Order Entry prefilled for this contract">Order</button>'
      +(closed?'':('<select data-live-exit-type="'+list.indexOf(p)+'" style="width:64px;flex-shrink:0;font-size:11px"><option value="MARKET">Market</option><option value="LIMIT">Limit</option></select><input data-live-exit-price="'+list.indexOf(p)+'" type="number" min="0.05" step="0.05" placeholder="Price" disabled style="width:62px;flex-shrink:0;font-size:11px"><button type="button" data-live-exit-index="'+list.indexOf(p)+'" '+(canExit?'':'disabled')+' title="'+(canExit?'Review and place a confirmed Market or Limit exit order':'Contract or lot size could not be resolved safely')+'" style="flex-shrink:0;padding:4px 8px;border:0;border-radius:4px;background:var(--neg,#e74c3c);color:#fff;font-size:11px;font-weight:800;cursor:'+(canExit?'pointer':'default')+';opacity:'+(canExit?'1':'.4')+'">Exit</button>'))
      +'</div></td></tr>';
  }).join('') || '<tr><td colspan="10" style="text-align:center;opacity:.5">No positions</td></tr>';
  setHtmlIfChanged(tbody, rows);
  if(savedExitDrafts.size){
    tbody.querySelectorAll('tr[data-live-pos-symbol]').forEach(tr => {
      const draft = savedExitDrafts.get(tr.dataset.livePosSymbol);
      if(draft == null) return;
      const select = tr.querySelector('[data-live-exit-type]');
      const price = tr.querySelector('[data-live-exit-price]');
      if(select && price){
        select.value = 'LIMIT';
        price.disabled = false;
        price.value = draft;
      }
    });
  }

  const openList = list.filter(p=>!p.closed && Number(p.qty));
  const notional = openList.reduce((sum,p)=>sum+Math.abs(Number(p.qty)||0)*(Number(p.ltp)||0),0);
  const notionalEl=$i('pt-live-notional-header');
  if(notionalEl) notionalEl.textContent=notional>0?'₹'+ptFmtN(notional,0):'—';
  const countHeaderEl = $i('pt-live-pos-count-header');
  if(countHeaderEl) countHeaderEl.textContent = String(openList.length);
  const total = openList.reduce((s,p)=>s+(p.pnl==null?0:Number(p.pnl)||0),0);
  const any = openList.some(p=>p.pnl!=null);
  _ptBrokerUnrealisedTotal = any ? total : null;
  const pnlHeader=$i('pt-live-pnl-header');
  if(pnlHeader){pnlHeader.textContent=any?ptFmtN(total,2):'—';pnlHeader.className=any?(total>=0?'pt-pos':'pt-neg'):'';}
  if(realisedTotal != null){
    const realisedText=ptFmtN(realisedTotal,2);
    const realisedClass=Number(realisedTotal)>=0?'pt-pos':'pt-neg';
    const realisedHeader=$i('pt-live-realised-header');
    if(realisedHeader){realisedHeader.textContent=realisedText;realisedHeader.className=realisedClass;}
  }
  ptUpdateLiveNetPnlHeader();
}
window.ptRenderBrokerPositions = ptRenderBrokerPositions;

let _ptBrokerRealisedTotal = null;
let _ptBrokerUnrealisedTotal = null;
let _ptBrokerEstimatedCharges = null;
function ptUpdateLiveNetPnlHeader(){
  const el=$i('pt-live-net-pnl-header');
  if(!el) return;
  if(_ptBrokerRealisedTotal==null && _ptBrokerUnrealisedTotal==null){el.textContent='—';el.className='';return;}
  if(_ptBrokerEstimatedCharges==null && _ptBrokerRealisedTotal==null){el.textContent='—';el.className='';return;}
  const net=(_ptBrokerRealisedTotal||0)+(_ptBrokerUnrealisedTotal||0)-(_ptBrokerEstimatedCharges||0);
  el.textContent=ptFmtN(net,2);
  el.className=net>=0?'pt-pos':'pt-neg';
}

async function ptRefreshBrokerOrders(){
  if(!_ptLivePanelOpen()) return;
  const tbody = $i('pt-live-orders-table') && $i('pt-live-orders-table').querySelector('tbody');
  if(!tbody) return;
  try{
    const res = await fetch('/api/broker/orders' + _ptBrokerQuery(), {cache:'no-store'});
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    ptRenderBrokerOrders(data.orders || [], !!data.can_manage);
  }catch(e){
    setHtmlIfChanged(tbody, '<tr><td colspan="9" style="text-align:center;opacity:.6">'
      +ptEscAttr('Order book unavailable: ' + (e && e.message || e))+'</td></tr>');
  }
}
window.ptRefreshBrokerOrders = ptRefreshBrokerOrders;

// Live order-book status filter — All / Pending / Completed chips in the
// Orders (live) section header. "Pending" is everything still working at
// the exchange (OPEN, TRIGGER PENDING, MODIFIED, …); "Completed" is only
// orders that actually filled (COMPLETE / EXECUTED / FILLED). CANCELLED,
// REJECTED and EXPIRED are terminal but not completions, so they show
// under All only — never under Pending or Completed.
// The last fetched book is cached so switching filters re-renders
// instantly without another /api/broker/orders round-trip.
const _PT_LIVE_ORDER_COMPLETE = new Set(['COMPLETE','EXECUTED','FILLED']);
const _PT_LIVE_ORDER_TERMINAL = new Set(['COMPLETE','EXECUTED','FILLED','CANCELLED','REJECTED','EXPIRED']);
const _PT_LIVE_ORDER_OPEN = new Set(['OPEN','PENDING','TRIGGER_PENDING','TRIGGER PENDING','MODIFIED']);
let _ptLiveOrdersFilter = (function(){
  try{
    const v = localStorage.getItem('pt_live_orders_filter');
    return ['pending','completed','rejected','cancelled'].includes(v) ? v : 'all';
  }catch(e){ return 'all'; }
})();
let _ptBrokerOrdersCache = [];
let _ptCanManageBrokerOrders = false;
let _ptLiveOrderSort = {key:null, direction:1};

function _ptSyncOrderFilterButtons(){
  document.querySelectorAll('#pt-live-sec-orders [data-order-filter]').forEach(btn=>{
    btn.classList.toggle('active', btn.dataset.orderFilter === _ptLiveOrdersFilter);
  });
}

function ptSetLiveOrdersFilter(mode){
  _ptLiveOrdersFilter = ['pending','completed','rejected','cancelled'].includes(mode) ? mode : 'all';
  try{ localStorage.setItem('pt_live_orders_filter', _ptLiveOrdersFilter); }catch(e){}
  _ptSyncOrderFilterButtons();
  ptRenderBrokerOrders(_ptBrokerOrdersCache);
}
window.ptSetLiveOrdersFilter = ptSetLiveOrdersFilter;

function ptRenderBrokerOrders(orders, canManage){
  const tbody = $i('pt-live-orders-table') && $i('pt-live-orders-table').querySelector('tbody');
  if(!tbody) return;
  if(Array.isArray(orders)) {
    _ptBrokerOrdersCache = orders.filter(o => o && (String(o.order_id || '').trim() || String(o.status || '').trim()));
  }
  if(typeof canManage === 'boolean') _ptCanManageBrokerOrders = canManage;
  const table = $i('pt-live-orders-table');
  if (table && !table.dataset.sortBound) {
    table.dataset.sortBound = 'true';
    table.querySelector('thead').addEventListener('click', event=>{
      const button = event.target.closest('[data-live-order-sort]');
      if (!button) return;
      const key = button.dataset.liveOrderSort;
      _ptLiveOrderSort = {key, direction:_ptLiveOrderSort.key === key ? -_ptLiveOrderSort.direction : 1};
      ptRenderBrokerOrders(_ptBrokerOrdersCache);
    });
  }
  const all = _ptBrokerOrdersCache;
  const headerCountEl = $i('pt-live-order-count-header');
  if(headerCountEl) headerCountEl.textContent = String(all.length);
  const turnoverEl = $i('pt-live-order-turnover-header');
  const turnover = all.reduce((sum,o)=>{
    const qty=Number(o.qty)||0;
    const price=Number(o.price)||Number(o.limit_price)||0;
    return sum+(qty>0&&price>0?qty*price:0);
  },0);
  if(turnoverEl){
    turnoverEl.textContent=turnover>=10000000
      ? '₹'+ptFmtN(turnover/10000000,2)+' Cr'
      : turnover>0?'₹'+ptFmtN(turnover/100000,2)+' L':'—';
  }
  const list = all.filter(o=>{
    if(_ptLiveOrdersFilter === 'all') return true;
    const status = String(o.status || '').toUpperCase();
    if(_ptLiveOrdersFilter === 'completed') return _PT_LIVE_ORDER_COMPLETE.has(status);
    if(_ptLiveOrdersFilter === 'pending') return status !== '' && !_PT_LIVE_ORDER_TERMINAL.has(status);
    if(_ptLiveOrdersFilter === 'rejected') return status==='REJECTED';
    return status==='CANCELLED';
  }).slice();
  if (_ptLiveOrderSort.key) {
    const {key,direction} = _ptLiveOrderSort;
    list.sort((a,b)=>{
      const value = order => {
        if (key === 'side') return String(order.side || '').toUpperCase();
        if (key === 'symbol') return String(order.symbol || '');
        if (key === 'time') {
          const parsed = Date.parse(order.time || '');
          return Number.isFinite(parsed) ? parsed : String(order.time || '');
        }
        if (key === 'charges') {
          const charge = _ptBrokerTradeCharge({side:order.side, qty:Number(order.qty)||0, price:Number(order.price)||Number(order.limit_price)||0, product:order.product});
          return charge ? charge.total : null;
        }
        return order[key];
      };
      return _ptCompareTableValues(value(a), value(b), direction);
    });
  } else {
    list.sort((a,b)=>Number(_PT_LIVE_ORDER_OPEN.has(String(b.status || '').toUpperCase()))-Number(_PT_LIVE_ORDER_OPEN.has(String(a.status || '').toUpperCase())));
  }
  _ptSyncSortHeaders(table, 'data-live-order-sort', _ptLiveOrderSort);
  if(tbody.querySelector('details.pt-live-modify[open]') && tbody.contains(document.activeElement)){
    return;
  }
  const openModifyState = new Map();
  tbody.querySelectorAll('details.pt-live-modify[open]').forEach(details => {
    const id = details.querySelector('[data-live-modify-id]')?.dataset.liveModifyId;
    if(!id) return;
    openModifyState.set(id, {
      qty: details.querySelector('[data-live-quantity]')?.value,
      price: details.querySelector('[data-live-price]')?.value,
    });
  });
  const rows = list.map(o=>{
    const side = String(o.side || '').toUpperCase();
    const sideCls = side === 'BUY' ? 'pt-side-buy' : 'pt-side-sell';
    const status = String(o.status || '').toUpperCase();
    const isCompleted = _PT_LIVE_ORDER_COMPLETE.has(status);
    const statusCls = isCompleted ? 'pt-pos'
      : (status === 'REJECTED' || status === 'CANCELLED' || status === 'EXPIRED' ? 'pt-neg' : '');
    const timeText = String(o.time || '—');
    const orderCharge = isCompleted
      ? _ptBrokerTradeCharge({side, qty:Number(o.qty)||0, price:Number(o.price)||Number(o.limit_price)||0, product:o.product})
      : null;
    const orderChargeText = orderCharge ? '−'+ptFmtN(orderCharge.total,2) : '—';
    const orderId = String(o.order_id || '');
    const isOpen = _PT_LIVE_ORDER_OPEN.has(status);
    const parsedOrder = ptParseContract(o.symbol, o);
    const liveExchange = String(o.exchange || '').toUpperCase();
    const liveStep = (liveExchange === 'NSE' || liveExchange === 'BSE')
      ? 1
      : (ptUnitsPerLot(parsedOrder.underlying, parsedOrder.instrumentType || o.instrument_type || 'OPT', o.lot_size) || 1);
    const cacheIdx = _ptBrokerOrdersCache.indexOf(o);
    const orderBtn = cacheIdx >= 0
      ? '<button type="button" data-live-order-place-index="'+cacheIdx+'" class="pt-live-order-action pt-row-order-btn" title="Open Order Entry prefilled from this order">Order</button>'
      : '';
    const manageBtns = _ptCanManageBrokerOrders && isOpen && orderId
      ? '<button type="button" data-live-cancel-id="'+ptEscAttr(orderId)+'" class="pt-live-order-action">Cancel</button>'
        +(String(o.order_type || '').toUpperCase() === 'LIMIT'
          ? '<details class="pt-live-modify"><summary>Modify</summary><label>Qty <input data-live-quantity type="number" min="'+ptEscAttr(String(liveStep))+'" step="'+ptEscAttr(String(liveStep))+'" value="'+ptEscAttr(String(o.qty || liveStep))+'"></label><label>Limit <input data-live-price type="number" min="0.05" step="0.05" value="'+ptEscAttr(String(o.limit_price || o.price || ''))+'"></label><button type="button" data-live-modify-id="'+ptEscAttr(orderId)+'" data-live-step="'+ptEscAttr(String(liveStep))+'" class="pt-live-order-action">Save</button></details>'
          : '')
      : '';
    const actions = (orderBtn || manageBtns)
      ? '<div class="pt-row-action-group">'+orderBtn+manageBtns+'</div>'
      : '—';
    const statusTd = status === 'REJECTED'
      ? '<td class="pt-neg pt-status-tap" data-reason="'+ptEscAttr(o.reason || 'No rejection reason provided by broker')+'" title="Tap for rejection reason">REJECTED</td>'
      : '<td class="'+statusCls+'">'+ptEscAttr(status || '—')+'</td>';
    return '<tr><td class="pt-live-order-time" title="'+ptEscAttr(timeText)+'">'+ptEscAttr(timeText)+'</td>'
      +'<td class="pt-live-order-symbol-cell" title="'+ptEscAttr(String(o.symbol||''))+'"><span class="pt-live-order-symbol">'+ptEscAttr(String(o.symbol||'—'))+'</span>'
      +(o.exchange ? ' <span class="pt-live-order-exchange">'+ptEscAttr(String(o.exchange))+'</span>' : '')+'</td>'
      +'<td><span class="pt-side-badge '+sideCls+'">'+ptEscAttr(side || '—')+'</span></td>'
      +'<td>'+ptFmtN(o.qty,0)+'</td><td>'+ptFmtN(o.price,2)+'</td><td class="'+(orderCharge ? 'pt-neg' : '')+'" title="'+(orderCharge ? 'Estimated charges for this order' : 'No charges on unexecuted orders')+'">'+orderChargeText+'</td>'
      +'<td>'+ptEscAttr(String(o.order_type || '—'))+'</td>'
      +statusTd+'<td>'+actions+'</td></tr>';
  }).join('') || '<tr><td colspan="9" style="text-align:center;opacity:.5">No '
    +(_ptLiveOrdersFilter === 'all' ? '' : _ptLiveOrdersFilter + ' ')+'orders</td></tr>';
  setHtmlIfChanged(tbody, rows);
  if(openModifyState.size){
    tbody.querySelectorAll('[data-live-modify-id]').forEach(btn => {
      const saved = openModifyState.get(btn.dataset.liveModifyId);
      const details = btn.closest('details.pt-live-modify');
      if(!saved || !details) return;
      details.open = true;
      const qtyInput = details.querySelector('[data-live-quantity]');
      const priceInput = details.querySelector('[data-live-price]');
      if(qtyInput && saved.qty != null) qtyInput.value = saved.qty;
      if(priceInput && saved.price != null) priceInput.value = saved.price;
    });
  }
}
window.ptRenderBrokerOrders = ptRenderBrokerOrders;

async function ptBrokerOrderAction(payload, verb){
  try{
    const res = await fetch('/api/broker/orders/action', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
    });
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP '+res.status));
    ptToast(verb+' request sent to broker', 'ok');
    window.setTimeout(ptRefreshBrokerOrders, 700);
  }catch(e){
    ptToast(verb+' failed — '+(e && e.message || e), 'err');
  }
}
function ptCancelBrokerOrder(orderId){
  if(!orderId || !confirm('Cancel this live broker order?')) return;
  ptBrokerOrderAction({action:'cancel', order_id:orderId}, 'Cancel');
}
function ptModifyBrokerOrder(orderId, quantity, price, step = 1){
  if(!orderId) return;
  if(!Number.isInteger(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0){
    ptToast('Enter a positive whole quantity and a positive limit price', 'err');
    return;
  }
  if(step > 1 && quantity % step !== 0){
    ptToast('Quantity must be a multiple of lot size ' + step + ' units', 'err');
    return;
  }
  if(!confirm('Modify this live order to '+quantity+' units at '+price+'?')) return;
  ptBrokerOrderAction({action:'modify', order_id:orderId, quantity, price}, 'Modify');
}

// ── AngelOne live trade book (/api/broker/trades) ──────────────────────
// Real executed trades from the broker account — separate from the paper
// order log above. Charges are NOT in Angel One's tradeBook feed, so the
// Charges cell reuses ptCalcCharges (NFO statutory rates) purely as an
// estimate and says so in the expanded breakup.
let _ptBrokerTradesTimer = null;

async function ptRefreshBrokerTrades(){
  if(!_ptLivePanelOpen()) return;
  const tbody = $i('pt-broker-trades-table') && $i('pt-broker-trades-table').querySelector('tbody');
  if(!tbody) return;
  try{
    const res = await fetch('/api/broker/trades' + _ptBrokerQuery(), {cache:'no-store'});
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if(data.charge_rates && typeof ptSyncChargeRates === 'function') ptSyncChargeRates(data.charge_rates);
    if(data.error && !(data.trades || []).length){
      setHtmlIfChanged(tbody, '<tr><td colspan="7" style="text-align:center;opacity:.6">'
        +ptEscAttr(data.error)+'</td></tr>');
      return;
    }
    ptRenderBrokerTrades(data.trades || []);
  }catch(e){
    setHtmlIfChanged(tbody, '<tr><td colspan="7" style="text-align:center;opacity:.6">'
      +ptEscAttr('Broker trades unavailable: ' + (e && e.message || e))+'</td></tr>');
  }
}
window.ptRefreshBrokerTrades = ptRefreshBrokerTrades;

// Statutory charge estimate for one broker trade row — same ptCalcCharges
// the paper engine uses. Returns null for delivery (CNC) trades or rows
// missing qty/price/side.
function _ptBrokerTradeCharge(t, includeBrokerage = true){
  const side = String(t.side || '').toUpperCase();
  const qty = Number(t.qty) || 0;
  const price = Number(t.price) || 0;
  if(String(t.product || '').toUpperCase() === 'CNC') return null;
  if(!(qty > 0) || !(price > 0) || (side !== 'BUY' && side !== 'SELL')) return null;
  return ptCalcCharges(price, qty, 1, side, includeBrokerage);
}

function _ptBrokerTradeCharges(trades){
  const seenOrders = new Set();
  return (trades || []).map((trade, index) => {
    if (trade && Object.prototype.hasOwnProperty.call(trade, 'charges')) {
      return trade.charges || null;
    }
    const orderId = String(trade.order_id || '').trim();
    const orderKey = orderId ? `order:${orderId}` : `trade:${index}`;
    const includeBrokerage = !seenOrders.has(orderKey);
    seenOrders.add(orderKey);
    return _ptBrokerTradeCharge(trade, includeBrokerage);
  });
}

function ptRenderBrokerTrades(trades){
  const tbody = $i('pt-broker-trades-table') && $i('pt-broker-trades-table').querySelector('tbody');
  if(!tbody) return;
  const list = trades || [];
  let buyQty = 0, sellQty = 0, buyTurnover = 0, sellTurnover = 0, buyCount = 0, sellCount = 0;
  list.forEach(t=>{
    const qty = Number(t.qty)||0, price=Number(t.price)||0;
    const side=String(t.side||'').toUpperCase();
    if(side==='BUY'){ buyQty += qty; buyTurnover += qty*price; buyCount++; }
    if(side==='SELL'){ sellQty += qty; sellCount++; sellTurnover += qty*price; }
  });
  const avgBuyEl=$i('pt-live-avg-buy'), avgSellEl=$i('pt-live-avg-sell'), flowBiasEl=$i('pt-live-flow-bias');
  if(avgBuyEl) avgBuyEl.textContent=buyQty>0?'₹'+ptFmtN(buyTurnover/buyQty,2):'—';
  if(avgSellEl) avgSellEl.textContent=sellQty>0?'₹'+ptFmtN(sellTurnover/sellQty,2):'—';
  if(flowBiasEl){
    const bias=buyQty>sellQty?'Bullish':sellQty>buyQty?'Bearish':'Balanced';
    flowBiasEl.textContent=bias;
    flowBiasEl.className=buyQty>sellQty?'pt-pos':sellQty>buyQty?'pt-neg':'';
  }
  // Total covers EVERY trade in the book, not just the 30 rows rendered —
  // otherwise the figure jumps as fills enter/leave the visible slice.
  // tradeBook rows are per-FILL. _ptBrokerTradeCharges calculates the
  // turnover-based fees on each fill and allocates the flat brokerage plus
  // its GST once to the first fill for each broker order id.
  let chargesSum = 0;
  let chargesCount = 0;
  const tradeCharges = _ptBrokerTradeCharges(list);
  tradeCharges.forEach((c)=>{
    if(!c) return;
    chargesSum += c.total;
    chargesCount++;
  });
  const rows = list.slice(0, 30).map((t, i)=>{
    const side = String(t.side || '').toUpperCase();
    const sideCls = side === 'BUY' ? 'pt-side-buy' : 'pt-side-sell';
    const qty = Number(t.qty) || 0;
    const price = Number(t.price) || 0;
    const turnover = qty * price;
    let chargesTd = '<td style="opacity:.4;">—</td>';
    const c = tradeCharges[i];
    if(c){
      const key = 'bt-' + String(t.order_id || (t.time + '|' + t.symbol + '|' + i)) + '|' + i;
      _ptOrderCharges[key] = c;
      chargesTd = '<td class="pt-neg">'
        +'<button type="button" class="pt-charge-toggle" data-charge-key="'+ptEscAttr(key)+'" '
        +'title="Estimated statutory charge breakup (STT · exch txn · SEBI · stamp · brokerage · GST)">'
        +(_ptExpandedCharges.has(key) ? '−' : '+')+'</button> −'
        +ptFmtN(c.total,2)+'</td>';
    }
    const timeText = String(t.time || '—');
    const tc = ptParseContract(t.symbol, {});
    return '<tr><td title="'+ptEscAttr(timeText)+'">'+ptEscAttr(timeText)+'</td>'
      +'<td title="'+ptEscAttr(tc.sym)+'"><div style="font-weight:600">'+ptEscAttr(tc.desc)+'</div>'
      +'<div style="font-size:11px;opacity:.65">'+ptEscAttr(tc.sym)
      +(t.exchange ? ' · '+ptEscAttr(String(t.exchange)) : '')+'</div></td>'
      +'<td><span class="pt-side-badge '+sideCls+'">'+ptEscAttr(side || '—')+'</span></td>'
      +'<td>'+ptFmtN(qty,0)+'</td><td>'+ptFmtN(price,2)+'</td><td>'+ptFmtN(turnover,2)+'</td>'
      + chargesTd + '</tr>';
  }).join('') || '<tr><td colspan="7" style="text-align:center;opacity:.5">No trades yet this session</td></tr>';
  setHtmlIfChanged(tbody, rows);
  ptRestoreChargeDetails(tbody);

  const headerCountEl = $i('pt-live-trade-count-header');
  if(headerCountEl) headerCountEl.textContent = String(list.length);
  // Sum charges computed in THIS render only — _ptOrderCharges keeps
  // stale 'bt-' keys around across polls (index-based keys shift when
  // the trade book reorders), which made this total grow forever.
  const chargesHeader=$i('pt-live-charges-header');
  if(chargesHeader) chargesHeader.textContent=chargesCount?('−'+ptFmtN(chargesSum,2)):'—';
  _ptBrokerEstimatedCharges=chargesSum;
  _ptBrokerPositionCharges = new Map();
  list.forEach((trade, index) => {
    const charge = tradeCharges[index];
    if (!charge) return;
    const symbol = String(trade.symbol || '').trim().toUpperCase();
    if (symbol) _ptBrokerPositionCharges.set(symbol, (_ptBrokerPositionCharges.get(symbol) || 0) + charge.total);
  });
  if (_ptBrokerPositionsCache.length) ptRenderBrokerPositions(_ptBrokerPositionsCache);
  ptUpdateLiveNetPnlHeader();
}
window.ptRenderBrokerTrades = ptRenderBrokerTrades;

// ── Mount orchestrator ── guards on already-mounted, then wires up the
// three pieces in order: shared DOM hosts (toast/quick-popover/live-confirm
// overlay — paper-trading-shared.js), the order panel (order-entry.js),
// and finally this file's own portfolio panel.
function ptMountPanel(){
  if($i('pt-order-panel')) {
    if(document.body.dataset.dashboardDestination === 'trade'
        && !$i('pt-portfolio-panel')?.classList.contains('open')) togglePortfolioPanel();
    return; // already mounted, e.g. after bfcache-forced reload path
  }
  const savedUi = typeof loadDashboardUiState === 'function' ? loadDashboardUiState() : {};
  const savedTrade = savedUi && savedUi.tradePanels ? savedUi.tradePanels : {};
  ptMountSharedHosts();
  ptMountOrderPanel();
  ptMountPortfolioPanel();
  if(typeof ptRefreshLotSizes === 'function') ptRefreshLotSizes();
  const isTradeDest = document.body.dataset.dashboardDestination === 'trade';
  if(isTradeDest || savedTrade.portfolioOpen || savedTrade.orderOpen){
    const hadRestoring = typeof app !== 'undefined' && app.ui ? app.ui._restoringUiState : false;
    if(typeof app !== 'undefined' && app.ui) app.ui._restoringUiState = true;
    try{
      if((isTradeDest || savedTrade.portfolioOpen) && !$i('pt-portfolio-panel')?.classList.contains('open')){
        togglePortfolioPanel();
      }
      if(savedTrade.orderOpen && typeof toggleOrderPanel === 'function' && !$i('pt-order-panel')?.classList.contains('open')){
        toggleOrderPanel({ preserveForm: true });
      }
    }finally{
      if(typeof app !== 'undefined' && app.ui) app.ui._restoringUiState = hadRestoring;
    }
  }
  if(_ptBrokerTradesTimer === null){
    ptRefreshLiveView();
    _ptBrokerTradesTimer = window.setInterval(ptRefreshLiveView, 30000);
  }
}

// ── Orchestrator ── unchanged entry point / call signature, now just
// wires: mount -> form sync (order-entry.js, always) -> guard -> compute
// -> render x3 (this file).
function renderPaperTradingPanel(wsState){
  if(!$i('pt-order-panel')) ptMountPanel();
  if(!wsState) return;

  // Must not be blocked on `portfolio` existing — see order-entry.js's
  // ptSyncFormFromWsState comment.
  ptSyncFormFromWsState(wsState);

  // Everything from here on (P&L summary, positions table, orders table)
  // genuinely does need the backend's paper-trading portfolio feed, so
  // this is the right place — and the ONLY place — to bail on it missing.
  if(!wsState.portfolio) return;
  // The trade workspace refreshes from the latest socket snapshot when it
  // opens. Avoid rebuilding its tables for every background market tick.
  if(!_ptLivePanelOpen()) return;

  const sourceNote = $i('pt-portfolio-source-note');
  if(sourceNote){
    sourceNote.innerHTML = _ptLiveMode
      ? '<strong>LIVE FUNDS · PAPER POSITIONS</strong> — ' + ptEscAttr(typeof ptActiveBrokerLabel === 'function' ? ptActiveBrokerLabel() : 'Broker') + ' funds are shown when available, but P&amp;L, positions and trade history below remain from the simulator. Live square-off is disabled until broker positions are wired into this table.'
      : '<strong>SIMULATION ONLY</strong> — fills are not exchange confirmations. MARKET fills use the backend\'s latest live tick; LIMIT fills use the live tick that crosses the limit. No added slippage or artificial delay; quantity is lots × resolved lot size.';
  }

  const view = ptComputePortfolioView(wsState);
  ptRenderPortfolioSummary(view);
  ptRenderPositionsTable(view);
  ptRenderOrdersTable(view, wsState);
}

// Clears what the Order/Trade Log table displays. This is a display-only
// reset (filters rows by timestamp), not a backend wipe — realized P&L
// and position history are computed server-side and are untouched, which
// is the correct behavior: "reset the log" should not silently rewrite
// the actual trading record. Persisted in localStorage so the cleared
// view survives a page reload.
let _ptOrdersResetAt = parseFloat(localStorage.getItem('pt_orders_reset_at') || '0') || 0;
function ptResetOrderLog(){
  if(!confirm('Clear the Order/Trade log, Charges, and Net P&L shown here? Positions and Total P&L (gross) are backend state and are not affected — only these display figures reset.')) return;
  _ptOrdersResetAt = Date.now() / 1000;
  try{ localStorage.setItem('pt_orders_reset_at', String(_ptOrdersResetAt)); }catch(e){}
  _ptPending = [];
  ptToast('Order/Trade log, Charges & Net P&L cleared', 'ok');
  if(AppState.wsState) renderPaperTradingPanel(AppState.wsState);
}
window.ptResetOrderLog = ptResetOrderLog;
window.renderPaperTradingPanel = renderPaperTradingPanel;


window.addEventListener('DOMContentLoaded', ptMountPanel);
