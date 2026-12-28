// ── paper-trading-shared.js ─────────────────────────────────────────────
// Split 2026-08-05 out of the old monolithic paper-trading.js (1838 lines)
// into three files: this one (state/constants/helpers shared by both
// panels), order-entry.js (#pt-order-panel: form, basket, quick order,
// strategy execution), and portfolio-tracker.js (#pt-portfolio-panel:
// P&L/fund summary, positions table, orders table, mount orchestrator).
//
// Load order in DashboardPro.html: this file first, then order-entry.js,
// then portfolio-tracker.js. Nothing here is called at parse time (all
// top-level code below is either a const/function declaration or a
// DOM-independent computation), so — same as every other pt-* global in
// this codebase — cross-file references inside function bodies resolve
// fine regardless of exact <script> order, as long as all three are
// loaded before renderPaperTradingPanel()/ptMountPanel() actually run
// (i.e. before DOMContentLoaded).
//
// What stays split out (NOT here):
//   - Anything that only reads/writes #pt-order-panel's own form fields
//     (symbol/expiry/strike/side/qty/order-type/basket) → order-entry.js
//   - Anything that only computes/paints #pt-portfolio-panel's tables
//     (P&L summary, positions, orders/trade log) → portfolio-tracker.js
// What stays here: constants and pure calculations both panels need
// (lot sizes, charges, fund summary, formatting), the order dispatch
// pipeline (both "Place Order" and "Square Off" send through it), the
// pending-order tracking list, live/paper mode (touches both panels'
// mode badges), toast notifications, and the two panels' shared
// positioning/open/close mechanics.

function sendWsMessage(type, payload){
  if(!_ws || _ws.readyState !== WebSocket.OPEN){
    err('WS not connected — cannot send ' + type);
    return false;
  }
  try{
    _ws.send(JSON.stringify({type, payload}));
    return true;
  }catch(e){
    err('WS send error: ' + e.message);
    return false;
  }
}
window.sendWsMessage = sendWsMessage;

// Lot sizes are resolved server-side (paper_trading.py's get_lot_size(),
// which reads the live AngelOne instrument master via
// smartapi_instruments.py) rather than duplicated here as a static table —
// a hardcoded copy silently goes wrong the moment NSE revises a lot size,
// or for any symbol (stock F&O, BANKEX, SENSEX50, ...) that was never
// added to the hand-maintained list.
//
// PT_LOT_SIZES is a client-side CACHE populated exclusively from backend
// authoritative sources (/api/lot-sizes and live snapshot lotSize fields).
// It starts empty and never falls back to a hardcoded lot-size table.
const PT_LOT_SIZES = {};

// First-paint fallback before the backend's full fnoSymbols universe arrives.
// The Order selector replaces this list with grouped indices/stocks as soon
// as a normal dashboard payload is received.
const PT_KNOWN_SYMBOLS = ['NIFTY', 'BANKNIFTY', 'MIDCPNIFTY', 'SENSEX', 'FINNIFTY'];

function ptSetAuthoritativeLotSize(symbol, lotSize){
  const sym = String(symbol || '').trim().toUpperCase();
  const parsed = Number(lotSize);
  if(!sym || !Number.isInteger(parsed) || parsed <= 0) return;
  PT_LOT_SIZES[sym] = parsed;
}
window.ptSetAuthoritativeLotSize = ptSetAuthoritativeLotSize;

// Synchronous lookup for hot paths (charge calcs, PnL, table renders).
// Returns the authoritative backend-cached value if resolved, else null
// (caller must fail closed / skip rather than estimating a lot size).
function ptGetLotSize(symbol){
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return null;
  if (PT_LOT_SIZES[sym] != null) return PT_LOT_SIZES[sym];
  return null;
}

// Paper order payloads remain lot-based internally. The UI uses exchange
// units, so centralize the boundary conversion and treat cash instruments
// as one unit per lot.
function ptUnitsPerLot(symbol, instrumentType, knownLotSize){
  if(instrumentType === 'INDEX' || instrumentType === 'EQ') return 1;
  const known = Number(knownLotSize);
  if(Number.isFinite(known) && known > 0) return known;
  return ptGetLotSize(symbol);
}

// Align unit-quantity <input type="number"> controls with the contract lot size
// so browser steppers/arrow keys increment and decrement by 1 lot instead of 1 unit.
function ptSyncQuantityStep(input, lotSize, options = {}){
  if(!input) return 1;
  const parsed = Number(lotSize);
  const step = Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
  input.min = String(step);
  input.step = String(step);
  if(options.resetIfUntouched && !options.touched){
    input.value = String(step);
  }
  return step;
}
window.ptSyncQuantityStep = ptSyncQuantityStep;

function _ptDepthLevels(levels){
  if(!Array.isArray(levels)) return [];
  return levels.slice(0, 5).map(lvl => {
    if(!lvl || typeof lvl !== 'object') return null;
    const priceNum = lvl.price == null ? null : Number(lvl.price);
    const qtyNum = lvl.qty == null ? null : Number(lvl.qty);
    const ordersNum = lvl.orders == null ? null : Number(lvl.orders);
    const price = priceNum != null && Number.isFinite(priceNum) && priceNum > 0 ? priceNum : null;
    const qty = qtyNum != null && Number.isFinite(qtyNum) && qtyNum >= 0 ? Math.round(qtyNum) : 0;
    const orders = ordersNum != null && Number.isFinite(ordersNum) && ordersNum >= 0 ? Math.round(ordersNum) : null;
    if(price == null && qty <= 0) return null;
    return { price, qty, orders };
  }).filter(Boolean);
}

function ptNormalizeDepth(depth, fallback = {}){
  const src = depth && typeof depth === 'object' ? depth : {};
  let buy = _ptDepthLevels(src.buy);
  let sell = _ptDepthLevels(src.sell);
  const fbBid = fallback.bidPrice != null && Number.isFinite(Number(fallback.bidPrice)) && Number(fallback.bidPrice) > 0
    ? Number(fallback.bidPrice) : null;
  const fbBidQty = fallback.bidQty != null && Number.isFinite(Number(fallback.bidQty)) && Number(fallback.bidQty) >= 0
    ? Math.round(Number(fallback.bidQty)) : null;
  const fbAsk = fallback.askPrice != null && Number.isFinite(Number(fallback.askPrice)) && Number(fallback.askPrice) > 0
    ? Number(fallback.askPrice) : null;
  const fbAskQty = fallback.askQty != null && Number.isFinite(Number(fallback.askQty)) && Number(fallback.askQty) >= 0
    ? Math.round(Number(fallback.askQty)) : null;
  if(!buy.length && (fbBid != null || (fbBidQty != null && fbBidQty > 0))){
    buy = [{ price: fbBid, qty: fbBidQty || 0, orders: null }];
  }
  if(!sell.length && (fbAsk != null || (fbAskQty != null && fbAskQty > 0))){
    sell = [{ price: fbAsk, qty: fbAskQty || 0, orders: null }];
  }
  const numOrNull = (val) => val != null && Number.isFinite(Number(val)) ? Math.round(Number(val)) : null;
  const bidPrice = src.bidPrice != null && Number(src.bidPrice) > 0 ? Number(src.bidPrice) : (buy[0] ? buy[0].price : fbBid);
  const bidQty = src.bidQty != null ? numOrNull(src.bidQty) : (buy[0] ? buy[0].qty : fbBidQty);
  const askPrice = src.askPrice != null && Number(src.askPrice) > 0 ? Number(src.askPrice) : (sell[0] ? sell[0].price : fbAsk);
  const askQty = src.askQty != null ? numOrNull(src.askQty) : (sell[0] ? sell[0].qty : fbAskQty);
  const totalBidQty = src.totalBidQty != null ? numOrNull(src.totalBidQty) : numOrNull(fallback.totalBidQty);
  const totalAskQty = src.totalAskQty != null ? numOrNull(src.totalAskQty) : numOrNull(fallback.totalAskQty);
  return { buy, sell, bidPrice, bidQty, askPrice, askQty, totalBidQty, totalAskQty };
}
window.ptNormalizeDepth = ptNormalizeDepth;

function ptResolveOptionDepth(row, side){
  if(!row || typeof row !== 'object') return ptNormalizeDepth(null);
  const p = String(side || '').toUpperCase() === 'PE' ? 'pe' : 'ce';
  return ptNormalizeDepth(row[p + 'Depth'], {
    bidPrice: row[p + 'Bid'],
    bidQty: row[p + 'BidQty'],
    askPrice: row[p + 'Ask'],
    askQty: row[p + 'AskQty'],
    totalBidQty: row[p + 'TotalBidQty'],
    totalAskQty: row[p + 'TotalAskQty'],
  });
}
window.ptResolveOptionDepth = ptResolveOptionDepth;

function ptFormatDepthSummary(depth){
  const d = ptNormalizeDepth(depth);
  const fmtPx = (v) => v != null && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '—';
  const fmtQty = (v) => v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? ' ×' + Math.round(Number(v)).toLocaleString('en-IN') : '';
  if(d.bidPrice == null && d.askPrice == null) return 'Bid — / Ask —';
  return 'Bid ' + fmtPx(d.bidPrice) + fmtQty(d.bidQty) + ' / Ask ' + fmtPx(d.askPrice) + fmtQty(d.askQty);
}
window.ptFormatDepthSummary = ptFormatDepthSummary;

function ptRenderMarketDepthHtml(depth, options = {}){
  const d = ptNormalizeDepth(depth);
  const compact = Boolean(options.compact);
  const clickablePrices = Boolean(options.clickablePrices);
  const safe = (v) => typeof ptEscAttr === 'function' ? ptEscAttr(v) : String(v ?? '');
  const fmtPx = (v) => v != null && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '—';
  const fmtQty = (v) => v != null && Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString('en-IN') : '—';
  const rowCount = Math.max(d.buy.length, d.sell.length);
  const totBid = d.totalBidQty != null ? d.totalBidQty : d.buy.reduce((s, r) => s + (r.qty || 0), 0);
  const totAsk = d.totalAskQty != null ? d.totalAskQty : d.sell.reduce((s, r) => s + (r.qty || 0), 0);
  const hasAny = rowCount > 0 || (totBid > 0 || totAsk > 0);
  if(!hasAny){
    return '<div class="mt-depth-empty">No live bid/ask depth in current feed (market closed or feed omits order book).</div>';
  }
  const totalBook = Math.max(totBid + totAsk, 1);
  const bidPct = Math.round((totBid / totalBook) * 100);
  const askPct = 100 - bidPct;
  const renderPx = (px, cls, orderSide) => {
    const label = safe(fmtPx(px));
    if(!clickablePrices || px == null) return '<span class="'+cls+'">'+label+'</span>';
    const actionLabel = orderSide === 'SELL' ? 'Sell' : 'Buy';
    return '<button type="button" class="mt-depth-px-btn '+cls+'" data-depth-price="'+safe(px.toFixed(2))+'" data-depth-side="'+orderSide+'" title="'+actionLabel+' at '+label+' (limit)">'+label+'</button>';
  };
  let rowsHtml = '';
  for(let i = 0; i < rowCount; i++){
    const b = d.buy[i];
    const s = d.sell[i];
    rowsHtml += '<tr>'
      + '<td class="mt-depth-qty buy">' + (b ? safe(fmtQty(b.qty)) : '—') + '</td>'
      + (compact ? '' : '<td class="mt-depth-ord">' + (b && b.orders != null ? safe(b.orders) : '—') + '</td>')
      + '<td class="mt-depth-px">' + renderPx(b ? b.price : null, 'buy', 'SELL') + '</td>'
      + '<td class="mt-depth-px">' + renderPx(s ? s.price : null, 'sell', 'BUY') + '</td>'
      + (compact ? '' : '<td class="mt-depth-ord">' + (s && s.orders != null ? safe(s.orders) : '—') + '</td>')
      + '<td class="mt-depth-qty sell">' + (s ? safe(fmtQty(s.qty)) : '—') + '</td>'
      + '</tr>';
  }
  return '<div class="mt-depth-box' + (compact ? ' compact' : '') + '">'
    + '<div class="mt-depth-totals"><span class="buy">Tot Bid <b>' + safe(fmtQty(totBid)) + '</b></span>'
    + '<span class="sell">Tot Ask <b>' + safe(fmtQty(totAsk)) + '</b></span></div>'
    + '<div class="mt-depth-bar" aria-label="Bid/Ask depth ratio">'
    + '<i class="buy" style="width:' + bidPct + '%"></i>'
    + '<i class="sell" style="width:' + askPct + '%"></i></div>'
    + (rowCount > 0
      ? '<table class="mt-depth-table"><thead><tr>'
        + '<th>Bid Qty</th>' + (compact ? '' : '<th>Ord</th>') + '<th>Bid</th>'
        + '<th>Ask</th>' + (compact ? '' : '<th>Ord</th>') + '<th>Ask Qty</th>'
        + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>'
      : '')
    + '</div>';
}
window.ptRenderMarketDepthHtml = ptRenderMarketDepthHtml;

function ptBindDepthOrderClicks(root, resolveSpec){
  if(!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('[data-depth-price]').forEach(btn => {
    btn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const px = Number(btn.dataset.depthPrice);
      if(!Number.isFinite(px) || px <= 0) return;
      const side = btn.dataset.depthSide === 'SELL' ? 'SELL' : 'BUY';
      const base = typeof resolveSpec === 'function' ? resolveSpec(btn, side, px) : resolveSpec;
      if(!base || typeof window.ptOpenOrderFormForSpec !== 'function') return;
      window.ptOpenOrderFormForSpec({
        ...base,
        side,
        order_type: 'LIMIT',
        limit_price: px.toFixed(2),
        notice: `${side} limit prefilled at ₹${px.toFixed(2)} — review qty & price, then click Place Order.`,
      });
    });
  });
}
window.ptBindDepthOrderClicks = ptBindDepthOrderClicks;

// Every call site below used to do `ptGetLotSize(x) || 1`, which silently
// re-introduced the exact bug the null-return above was meant to prevent:
// any symbol not yet resolved from /api/lot-sizes or the live snapshot
// would price/PnL/margin against a lot size of 1 — wrong by whatever that
// symbol's real lot size is, with nothing on screen indicating the number
// was unreliable. Route unresolved lookups through here instead: log once
// per symbol (not once per render) and let each caller decide how to
// represent "unknown" (skip the contribution, show "—", skip a live
// reprice), rather than guessing 1.
const _ptLotWarned = new Set();
function ptWarnUnresolvedLot(symbol){
  if (_ptLotWarned.has(symbol)) return;
  _ptLotWarned.add(symbol);
  Logger.warn('paper-trading', 'lot size not yet resolved for "' + symbol + '" — skipping this value rather than guessing 1. Will self-correct once /api/lot-sizes responds.');
}

// Populates PT_LOT_SIZES from the backend. Wire this to whatever endpoint
// exposes paper_trading.get_lot_size() per symbol — e.g. a REST route like
// GET /api/lot-sizes returning {"NIFTY":75,"BANKNIFTY":35,...}, or a WS
// request/response message if ws_server_live.py already has a channel for
// this. Call once on panel init, and re-call periodically (e.g. once at
// market open) since lot sizes can change on NSE's quarterly review.
async function ptRefreshLotSizes(){
  try{
    const res = await fetch(Config.api.lotSizes);
    if(!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if(data && typeof data === 'object'){
      Object.entries(data).forEach(([sym, val]) => ptSetAuthoritativeLotSize(sym, val));
    }
    ptUpdateLotSizeHint();
    if(typeof renderPaperTradingPanel === 'function' && typeof AppState !== 'undefined' && AppState.wsState){
      renderPaperTradingPanel(AppState.wsState);
    }
  }catch(e){
    Logger.warn('paper-trading', 'lot size refresh failed, keeping authoritative cached values only', e);
  }
}

// ── Fund / available margin (paper-trading estimate) ───────────────────
// paper_trading.py's portfolio payload only carries realized/unrealized
// P&L per position — there's no backend "capital" or "margin" concept to
// read. This block is a client-side approximation so Profit and Fund can
// be surfaced at a glance (top-bar pill + Paper Trading panel) without
// waiting on a backend margin engine. If/when paper_trading.py starts
// sending real capital/margin figures on the portfolio payload, wire
// those in here instead of estimating.
const PT_STARTING_CAPITAL = 100000; // ₹1,00,000 paper capital
// Real SPAN+exposure margin for short/written options isn't modeled
// anywhere in this app — approximated as a flat % of notional (spot ×
// lot × qty). This is intentionally rough; treat "Fund" as a quick
// sanity check ("am I close to zero, should I square off?"), not an
// exact margin figure a real broker would quote.
const PT_SHORT_MARGIN_PCT = 0.12;
// Fund below this fraction of starting capital flags the top-bar pill
// and panel red as a "consider squaring off" signal.
const PT_LOW_FUND_PCT = 0.20;

// ── Statutory / regulatory charges (NSE F&O — Index Options) ───────────
// The Realized/Unrealized/Total P&L above are pure (LTP − avg_price) ×
// qty × lot_size — i.e. gross mark-to-market only. That number alone
// overstates actual profit (and understates actual loss), because every
// FILLED leg also incurs statutory charges that a real broker would
// deduct. These rates are the standard NSE/SEBI/government schedule for
// index options, current as of the Budget 2026 STT revision (effective
// 1 April 2026: STT on options premium raised to 0.15%, from the 0.10%
// set by the earlier Budget 2024 revision). They're set by regulation,
// not by this app, and do change — revisit periodically rather than
// treating as permanent. Brokerage is a flat ₹20/order (matching the
// broker's actual per-order charge) — GST below already applies to it
// along with the exchange txn charge and SEBI fee.
const PT_CHARGE_RATES = {
  sttSellRate:      0.0015,     // STT: 0.15% of premium, SELL side only
                                 // (raised from 0.10% by Budget 2026, effective
                                 // 1 April 2026 — also applies to exercised/ITM
                                 // options, previously a separate 0.125% rate on
                                 // intrinsic value; both now unified at 0.15%.
                                 // Was 0.10% under the earlier Budget 2024 revision.)
  exchangeTxnRate:  0.0003503,  // NSE transaction charge: 0.03503% of premium, both sides
  sebiFeeRate:      0.000001,   // SEBI turnover fee: ₹10/crore = 0.0001% of premium, both sides
  stampDutyRate:    0.00003,    // Stamp duty: 0.003% of premium, BUY side only
  gstRate:          0.18,       // GST: 18% on (exchange txn charge + SEBI fee + brokerage)
  brokeragePerOrder:20,         // flat ₹20/order brokerage (matches broker's actual charge)
};

let _ptActiveBrokerLabel = 'Broker';

function ptSetActiveBrokerLabel(label) {
  const cleaned = String(label || '').trim();
  if (cleaned) _ptActiveBrokerLabel = cleaned;
  return _ptActiveBrokerLabel;
}

function ptActiveBrokerLabel() {
  return _ptActiveBrokerLabel || 'Broker';
}

function ptSyncChargeRates(rates) {
  if (!rates || typeof rates !== 'object') return PT_CHARGE_RATES;
  Object.keys(PT_CHARGE_RATES).forEach((key) => {
    const val = Number(rates[key]);
    if (Number.isFinite(val) && val >= 0) PT_CHARGE_RATES[key] = val;
  });
  return PT_CHARGE_RATES;
}

// Per-leg statutory charges on one FILLED order's premium turnover
// (price × qty_lots × lot_size). Returns the breakdown plus a `total`,
// so callers can either show the full breakdown or just net it off P&L.
function ptCalcCharges(premium, qtyLots, lotSize, side, includeBrokerage = true){
  const turnover = Math.max(0, Number(premium)||0) * Math.max(0, Number(qtyLots)||0) * Math.max(0, Number(lotSize)||0);
  if(!turnover) return { stt:0, exchangeTxn:0, sebiFee:0, stampDuty:0, gst:0, brokerage:0, total:0 };
  const stt         = side === 'SELL' ? turnover * PT_CHARGE_RATES.sttSellRate : 0;
  const exchangeTxn = turnover * PT_CHARGE_RATES.exchangeTxnRate;
  const sebiFee     = turnover * PT_CHARGE_RATES.sebiFeeRate;
  const stampDuty   = side === 'BUY' ? turnover * PT_CHARGE_RATES.stampDutyRate : 0;
  const brokerage   = includeBrokerage ? PT_CHARGE_RATES.brokeragePerOrder : 0;
  const gst         = (exchangeTxn + sebiFee + brokerage) * PT_CHARGE_RATES.gstRate;
  const total = stt + exchangeTxn + sebiFee + stampDuty + gst + brokerage;
  return { stt, exchangeTxn, sebiFee, stampDuty, gst, brokerage, total };
}

// Sum statutory charges across every FILLED order in the account's full
// history (not just the last-15 slice the trade log displays) — charges
// are incurred at execution time on each leg, whether the position it
// opened is still open (unrealized) or has since been squared off
// (realized), so this is netted against Total P&L, not Realized alone.
function ptTotalCharges(orders){
  return (orders || []).reduce((sum, o)=>{
    if(String(o.status||'').toUpperCase() !== 'FILLED') return sum;
    const lot = o.lot_size != null ? o.lot_size : ptGetLotSize(o.symbol);
    if(lot == null){ ptWarnUnresolvedLot(o.symbol); return sum; }
    const premium = o.fill_price ?? o.limit_price ?? 0;
    return sum + ptCalcCharges(premium, o.qty_lots, lot, o.side).total;
  }, 0);
}

// ptTotalCharges only counts charges on legs that have actually executed —
// for an OPEN position that's just the entry leg. It never includes the
// exit leg, because no exit order exists yet. That's correct for "charges
// incurred so far," but understates what a position would actually cost
// to close: the exit leg (especially SELL-side STT) hasn't been charged
// yet either. This estimates that hypothetical exit-leg charge, at each
// position's current LTP, so "if I squared off everything right now" can
// be shown as its own (explicitly estimated) figure rather than silently
// baked into — or silently missing from — the main Net P&L line. A real
// MARKET order can still fill at a slightly different price than the
// LTP shown here, so treat this as an estimate, not a guarantee.
function ptEstimateExitCharges(positions){
  return (positions || []).reduce((sum, p)=>{
    if(!p.net_qty_lots) return sum;
    const lot = p.lot_size != null ? p.lot_size : ptGetLotSize(p.symbol);
    if(lot == null){ ptWarnUnresolvedLot(p.symbol); return sum; }
    const exitPrice = p.last_price ?? p.avg_price ?? 0;
    const exitSide = p.net_qty_lots > 0 ? 'SELL' : 'BUY'; // opposite of the open side
    return sum + ptCalcCharges(exitPrice, Math.abs(p.net_qty_lots), lot, exitSide).total;
  }, 0);
}

// Approximate margin currently locked up by open positions:
//  - Long (net_qty_lots > 0): the premium already paid — that cash is
//    spent, not "blocked", but it's no longer available either way.
//  - Short/written (net_qty_lots < 0): no real SPAN+exposure calc exists
//    in this app, so approximated as PT_SHORT_MARGIN_PCT of notional
//    (current spot × lot size × qty). See the PT_SHORT_MARGIN_PCT comment
//    above for why this is a rough estimate, not a broker-accurate figure.
function ptEstimateMarginBlocked(positions, wsState){
  const spot = Number(wsState && wsState.spot) || 0;
  return (positions || []).reduce((sum, p) => {
    const qty = Math.abs(p.net_qty_lots || 0);
    if (!qty) return sum;
    const lot = p.lot_size != null ? p.lot_size : ptGetLotSize(p.symbol);
    if (lot == null) { ptWarnUnresolvedLot(p.symbol); return sum; }
    if (p.net_qty_lots > 0 && p.instrument_type !== 'FUT') {
      return sum + (Number(p.avg_price) || 0) * qty * lot;
    }
    const notional = (spot || Number(p.avg_price) || 0) * qty * lot;
    return sum + notional * PT_SHORT_MARGIN_PCT;
  }, 0);
}

// Backend-agnostic "live portfolio" fix: paper_trading.py's last_price /
// unrealized_pnl on each position only reflect whatever LTP it had at
// the time it last recomputed (typically on order/fill events). Rather
// than wait for a backend change, re-price every open CE/PE/FUT/INDEX
// position here against whatever chain/spot data this tick's AppState.wsState
// already carries, so the portfolio panel tracks the live market tick
// by tick instead of freezing between orders.
//
// Used by both ptComputeFundSummary (below, for the top-bar pill) and
// portfolio-tracker.js's ptComputePortfolioView (for the panel's own P&L
// strip/positions table) — both need the same repriced positions so the
// two can never drift out of sync with each other.
function ptResolveMarketSnapshotForSymbol(symbol, primaryData){
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return primaryData || null;
  if (primaryData && String(primaryData.symbol || '').trim().toUpperCase() === sym) {
    return primaryData;
  }
  if (typeof _data !== 'undefined' && _data && String(_data.symbol || '').trim().toUpperCase() === sym) {
    return _data;
  }
  const mcx = typeof window !== 'undefined' ? window.commodityPrices : null;
  if (mcx) {
    if (String(mcx.symbol || '').trim().toUpperCase() === sym && typeof mcx._toSharedDashboardData === 'function') {
      return mcx._toSharedDashboardData();
    }
    const q = mcx.quoteCache?.get?.(sym)?.quote;
    const ch = mcx.chainCache?.get?.(sym)?.payload;
    if (q || ch) {
      const chainRows = Array.isArray(ch?.chain?.rows) ? ch.chain.rows : [];
      const byStrike = new Map();
      chainRows.forEach(c => {
        const k = Number(c.strike);
        if (!Number.isFinite(k)) return;
        const r = byStrike.get(k) || { strike: k };
        if (String(c.type || '').toUpperCase() === 'CE') r.ceLTP = Number(c.ltp);
        else if (String(c.type || '').toUpperCase() === 'PE') r.peLTP = Number(c.ltp);
        byStrike.set(k, r);
      });
      const exp = ch?.expiry || q?.Expiry || '';
      const mapped = Array.from(byStrike.values());
      return {
        symbol: sym,
        spot: Number(q?.LTP) || Number(ch?.chain?.spot) || null,
        futLTP: Number(q?.LTP) || Number(ch?.chain?.spot) || null,
        expiry: exp,
        futureExpiry: q?.Expiry || exp,
        chains: exp ? { [exp]: mapped } : {},
        chain: mapped,
      };
    }
  }
  return primaryData || null;
}

function ptLiveReprice(pf, d){
  if(!pf || !pf.positions || !d) return pf;
  pf.positions.forEach(p=>{
    const snap = ptResolveMarketSnapshotForSymbol(p.symbol, d);
    const activeExpiryNorm = ptNormalizeExpiry(snap && (snap.futureExpiry || snap.expiry));
    const chainExpiryNorm = ptNormalizeExpiry(snap && snap.expiry);
    let liveLtp = null;
    if(snap){
      if(p.instrument_type === 'INDEX' || p.instrument_type === 'EQ'){
        liveLtp = parseFloat(snap.spot) || null;
      } else if(p.instrument_type === 'FUT'){
        const posExpiryNorm = ptNormalizeExpiry(p.expiry);
        if(!posExpiryNorm || posExpiryNorm === activeExpiryNorm){
          liveLtp = parseFloat(snap.futLTP || snap.spot) || null;
        }
      } else if(p.instrument_type === 'CE' || p.instrument_type === 'PE'){
        const posExpiryNorm = ptNormalizeExpiry(p.expiry);
        let rows = [];
        if(snap.chains && p.expiry){
          if(snap.chains[p.expiry]){
            rows = snap.chains[p.expiry];
          } else if(posExpiryNorm){
            const matchedKey = Object.keys(snap.chains).find(k => ptNormalizeExpiry(k) === posExpiryNorm);
            if(matchedKey) rows = snap.chains[matchedKey];
          }
        }
        if(!rows.length && (!posExpiryNorm || posExpiryNorm === chainExpiryNorm)){
          rows = snap.chain || [];
        }
        const row = rows.find(r=>r.strike === p.strike);
        if(row) liveLtp = p.instrument_type === 'CE' ? row.ceLTP : row.peLTP;
      }
    }
    const symMatches = snap && String(p.symbol||'').trim().toUpperCase() === String(snap.symbol||'').trim().toUpperCase();
    if(liveLtp != null && !symMatches){
      const key = '_ptSymMismatchLogged_' + p.symbol + '_' + (snap && snap.symbol);
      if(!window[key]){
        window[key] = true;
        Logger.warn('paper-trading', 'position symbol "'+p.symbol+'" did not match active tick symbol "'+(snap && snap.symbol)+'" — live reprice skipped for this position. If these are supposed to be the same symbol, check for case/whitespace differences at the source.');
      }
    }
    if(liveLtp != null && symMatches){
      const lot = ptUnitsPerLot(p.symbol, p.instrument_type, p.lot_size);
      if(lot == null){
        ptWarnUnresolvedLot(p.symbol);
      } else {
        p.last_price = liveLtp;
        p.unrealized_pnl = (liveLtp - p.avg_price) * p.net_qty_lots * lot;
        p._live = true;
        p._brokerLtp = false;
      }
    } else if(liveLtp == null && (p.last_price == null || p._brokerLtp) && typeof window.ptResolveBrokerPositionLtp === 'function'){
      const brokerLtp = window.ptResolveBrokerPositionLtp(p);
      if(brokerLtp != null){
        const lot = ptUnitsPerLot(p.symbol, p.instrument_type, p.lot_size);
        if(lot == null){
          ptWarnUnresolvedLot(p.symbol);
        } else {
          p.last_price = brokerLtp;
          p.unrealized_pnl = (brokerLtp - p.avg_price) * p.net_qty_lots * lot;
          p._live = false;
          p._brokerLtp = true;
        }
      }
    }
  });

  pf.unrealized_pnl = pf.positions.reduce((s,p)=>s+(p.unrealized_pnl||0), 0);
  pf.total_pnl = (pf.realized_pnl||0) + pf.unrealized_pnl;
  return pf;
}

// Single entry point for "Profit and Fund at a glance" — used by both the
// top-bar pill (chain-views.js's renderTopBarHtml) and the Paper Trading
// panel below. Returns null until the backend's portfolio feed exists,
// matching the same guard renderPaperTradingPanel() already uses.
//
// capital = starting capital, running with ALL-TIME net P&L (gross P&L
// minus statutory charges across full order history — not just the
// since-last-Reset slice the trade log/Charges line show, since Fund
// must keep tracking true available money regardless of that cosmetic
// reset). fund = capital minus margin currently tied up in open
// positions — i.e. what's actually free to place a new order with.
//
// LIVE MODE: there is currently no wiring anywhere (frontend or, as far
// as this file can see, backend) that fetches real AngelOne account
// funds/margin — _ptLiveMode only changes the per-order confirmation
// flow, it was never connected to a real funds source. So when live mode
// is on, `fund`/`marginBlocked`/`lowFund` are deliberately nulled out
// here instead of continuing to show the ₹1,00,000 paper-capital number,
// which would look like a real balance but isn't one. netPnl/capital
// are left as-is (still just the paper P&L model) but callers should
// label them "(paper)" while live — see fundSource below. Once a real
// funds fetch exists (e.g. a `{type:"funds",...}` WS message populating
// wsState.funds from smartapi_client.py's rmsLimit()), this is the place
// to switch `fund` over to that real figure when isLive is true.
function ptComputeFundSummary(wsState){
  if (!wsState || !wsState.portfolio) return null;
  const pf = ptLiveReprice(wsState.portfolio, wsState);
  const totalCharges = ptTotalCharges(wsState.orders || []);
  const netPnl = (pf.total_pnl || 0) - totalCharges;
  const capital = PT_STARTING_CAPITAL + netPnl;
  const marginBlocked = ptEstimateMarginBlocked(pf.positions || [], wsState);
  const fund = capital - marginBlocked;
  if (_ptLiveMode) {
    // Real account funds arrive as wsState.funds — a generic
    // `{type:"funds", payload:{...}}` WS message that Dashboard.js's
    // deepMerge(AppState.wsState, {[msg.type]: msg.payload}) already lands there
    // automatically, same as .portfolio/.chain/etc, no extra frontend
    // wiring needed once the backend actually sends it (see
    // smartapi_client.py's get_funds(), which wraps rmsLimit() — as of
    // this commit ws_server_live.py still needs to call that and
    // broadcast it; until then this branch is never hit and Live mode
    // falls through to the "unavailable" state below).
    const rf = wsState.funds;
    if (rf) {
      const realNetPnl = (Number(rf.m2m_realized) || 0) + (Number(rf.m2m_unrealized) || 0);
      return {
        netPnl: realNetPnl,
        capital: (Number(rf.available_cash) || 0) + (Number(rf.utilised_margin) || 0),
        marginBlocked: Number(rf.utilised_margin) || 0,
        fund: Number(rf.available_margin ?? rf.available_cash) || 0,
        // No auto "low fund" flag for real money yet — the 20% paper
        // threshold above means nothing against a real account's actual
        // risk limits, and guessing at one could give false comfort or a
        // false alarm with real capital on the line. Add a real
        // threshold here once you tell me what should trigger it.
        lowFund: false,
        isLive: true,
        fundSource: 'live-real'
      };
    }
    return {
      netPnl, capital,
      marginBlocked: null,
      fund: null,
      lowFund: false,
      isLive: true,
      fundSource: 'live-unavailable'
    };
  }
  const backendFunds = wsState.portfolio.funds;
  if(backendFunds){
    return {
      netPnl: Number(backendFunds.realized_pnl||0) + Number(backendFunds.unrealized_pnl||0),
      capital: Number(backendFunds.equity ?? backendFunds.capital) || 0,
      marginBlocked: Number(backendFunds.margin_blocked) || 0,
      fund: Number(backendFunds.fund) || 0,
      lowFund: !!backendFunds.low_fund,
      isLive: false,
      fundSource: 'paper-backend'
    };
  }
  return {
    netPnl, capital, marginBlocked, fund,
    lowFund: fund < PT_STARTING_CAPITAL * PT_LOW_FUND_PCT,
    isLive: false,
    fundSource: 'paper-estimate'
  };
}
window.ptComputeFundSummary = ptComputeFundSummary;

function ptFmtN(n, d){
  if(n===null||n===undefined||n===''||isNaN(n)) return '—';
  return Number(n).toLocaleString('en-IN', {minimumFractionDigits:d??2, maximumFractionDigits:d??2});
}

// Escapes text for safe use inside an HTML attribute (e.g. a rejection
// reason dropped into data-reason="..."). Reasons come from the backend
// and may contain quotes/HTML-ish characters we don't control.
function ptEscAttr(s){
  return escapeHtml(s);
}

function ptPnlClass(v){
  if(v===null||v===undefined||isNaN(v)) return '';
  return v > 0 ? 'pt-pos' : (v < 0 ? 'pt-neg' : '');
}

const _PT_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function ptNormalizeExpiry(expiry){
  const raw = String(expiry || '').trim();
  if(!raw) return '';
  let m = raw.match(/^(\d{2})[- ]?([A-Za-z]{3})[- ]?(\d{4})$/);
  if(m){
    const mon = _PT_MONTHS.find(x => x.toUpperCase() === m[2].toUpperCase());
    if(mon) return m[1] + '-' + mon + '-' + m[3];
  }
  m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(m){
    const mon = _PT_MONTHS[Number(m[2]) - 1];
    if(mon) return m[3] + '-' + mon + '-' + m[1];
  }
  return raw;
}

// Compact "DD-Mon" rendering of the "DD-Mon-YYYY" expiry strings used
// throughout the option chain — expiry is the single most important field
// for a CE/PE/FUT order or position (and the defining field of a calendar
// spread, where two legs share a strike but differ ONLY by expiry), so it
// must never be silently dropped from the trade log / positions tables.
function ptFmtExpiry(expiry){
  if(!expiry) return '—';
  const norm = ptNormalizeExpiry(expiry);
  const parts = String(norm).split('-');
  return parts.length >= 2 ? (parts[0]+'-'+parts[1]) : expiry;
}

function ptToast(message, kind){
  const wrap = $i('pt-toast-wrap');
  if(!wrap) return;
  const el = document.createElement('div');
  el.className = 'pt-toast ' + (kind==='err' ? 'pt-toast-err' : 'pt-toast-ok');
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(()=>{ el.style.opacity='0'; el.style.transition='opacity .2s'; setTimeout(()=>el.remove(), 220); }, 3500);
}

// Global paper/live mode switch. Deliberately NOT persisted to
// localStorage/sessionStorage — every fresh page load starts back in
// Paper mode. A page reload should never silently carry live mode forward;
// re-enabling it is a deliberate action the person has to take again each
// session.
//
// Lives here (not in order-entry.js) because it's read by ptComputeFundSummary
// and ptDispatchOrder above/below; the order panel exposes the mode switch.
let _ptLiveMode = false;
function ptIsLiveMode(){ return _ptLiveMode; }
window.ptIsLiveMode = ptIsLiveMode;

function ptToggleLiveMode(){
  if(!_ptLiveMode){
    const serverStatus = AppState.wsState && AppState.wsState.algoStatus;
    if(serverStatus && !serverStatus.liveTradingEnabled){
      ptToast('Live orders are disabled by the server. Enable LIVE_TRADING_ENABLED and restart the trading service.', 'err');
      return;
    }
    if(serverStatus && serverStatus.exitOnly){
      ptToast('Loss guard tripped: only orders that close a position will be accepted.', 'err');
    } else if(serverStatus && (serverStatus.killSwitchActive || serverStatus.accountGuard?.tripped)){
      const reason = serverStatus.accountGuard?.trip_reason || 'kill switch is active';
      ptToast('Live mode blocked — ' + reason, 'err');
      return;
    }
  }
  _ptLiveMode = !_ptLiveMode;
  const pills = [$i('pt-mode-toggle'), $i('pt-qp-mode-toggle')].filter(Boolean);
  const panel = $i('pt-order-panel');
  for(const pill of pills){
    pill.textContent = _ptLiveMode ? 'Switch to Paper' : 'Switch to Live';
    pill.title = _ptLiveMode ? 'Switch back to paper trading' : 'Enable live trading mode';
    pill.setAttribute('aria-label', _ptLiveMode ? 'Switch to paper trading' : 'Switch to live trading');
    pill.classList.toggle('live', _ptLiveMode);
    pill.classList.toggle('paper', !_ptLiveMode);
  }
  const title = $i('pt-panel-title');
  if(title) title.textContent = _ptLiveMode ? 'Order Entry · Live' : 'Order Entry';
  const label = $i('pt-mode-label');
  if(label) label.textContent = _ptLiveMode ? 'LIVE TRADING' : 'PAPER TRADING';
  const quickLabel = $i('pt-qp-mode-label');
  if(quickLabel) quickLabel.textContent = _ptLiveMode ? 'LIVE TRADING' : 'PAPER TRADING';
  const notice = $i('pt-mode-notice');
  if(notice){
    notice.textContent = _ptLiveMode
      ? 'Live mode · each order requires confirmation'
      : 'Paper trading · simulated orders only';
    notice.classList.toggle('live', _ptLiveMode);
  }
  if(panel) panel.classList.toggle('live-mode', _ptLiveMode);
  $i('pt-quick-popover')?.classList.toggle('live-mode', _ptLiveMode);
  ptToast(_ptLiveMode ? 'LIVE trading mode enabled' : 'Back to Paper trading mode', _ptLiveMode ? 'err' : 'ok');
  // Directs the socket to start/stop real funds polling, the same way
  // switching the top-bar symbol dropdown directs it to switch feeds —
  // no server restart involved. This ONLY controls funds polling; it does
  // NOT enable real order placement, which stays gated server-side by
  // LIVE_TRADING_ENABLED (a deliberate restart-only decision — see
  // ws_server_live.py) regardless of what this sends.
  sendWsMessage('toggle_live_mode', { enabled: _ptLiveMode });
  if(AppState.wsState) renderPaperTradingPanel(AppState.wsState);
}
window.ptToggleLiveMode = ptToggleLiveMode;

// Mirrors ui-controls.js's toggleControlSidebar() / algo-status.js's
// toggleAlgoPanel(): the panel isn't docked to a fixed corner anymore,
// so position it next to wherever the "Paper" rail button actually is,
// clamped so it can never render partially off-screen. #pt-panel is
// wide (min(660px, 96vw)), so this is what most needs the clamp — a
// naive right-of-button placement would routinely run off the right
// edge on anything narrower than a wide desktop viewport.
// Shared positioning helper for the two split panels (order/portfolio) —
// opens `panelId` next to `btnId`, clamped so it never renders partially
// off-screen. Extracted from the old single-panel togglePtPanel() when
// the panel was split 2026-08-04; #pt-order-panel/#pt-portfolio-panel
// are each min(660px, 96vw) wide, so this is what most needs the clamp.
// Keeps the rail button's .active state in sync with whether its panel is
// currently open. Previously #pt-order-toggle-btn / #pt-toggle-btn looked
// identical whether the panel was open or closed — the only way to tell
// which (if either) was open was to spot the floating panel itself, easy
// to lose track of since panels are positioned dynamically next to the
// rail rather than docked to it. Reuses .sec-btn.active (navigation.css) —
// the same left-edge accent bar + glow already used for section-nav
// selection — so both buttons get a "this window is open" indicator for
// free, no new CSS needed, as long as they carry the shared .sec-btn class
// (see DashboardPro.html; they're documented as sec-btns in #sec-nav-bar).
function ptSyncToggleBtnActive(panelId, btnId){
  const panel = $i(panelId), btn = btnId ? $i(btnId) : null;
  if(panel && btn) btn.classList.toggle('active', panel.classList.contains('open'));
  if(typeof saveDashboardUiState === 'function' && !(typeof app !== 'undefined' && app.ui?._restoringUiState)){
    saveDashboardUiState({
      tradePanels: {
        portfolioOpen: Boolean($i('pt-portfolio-panel')?.classList.contains('open')),
        orderOpen: Boolean($i('pt-order-panel')?.classList.contains('open')),
      },
    });
  }
}

// Single close path for both panels' ✕ buttons, so closing always also
// clears the rail button's .active state — closing used to be a bare
// classList.remove('open') inline on the panel only, which would have
// left the button showing "open" after the user explicitly closed it.
function ptClosePanel(panelId, btnId){
  const panel = $i(panelId);
  const wasOpen = Boolean(panel && panel.classList.contains('open'));
  if(panel) panel.classList.remove('open');
  if(panelId === 'pt-order-panel') window.ptToggleOrderDepth?.(false);
  if(panelId === 'pt-portfolio-panel' && wasOpen){
    const orderPanel = $i('pt-order-panel');
    if(orderPanel && orderPanel.classList.contains('open')){
      ptClosePanel('pt-order-panel', 'pt-order-toggle-btn');
    }
    orderPanel?.classList.remove('trade-panel-foreground');
    panel?.classList.remove('trade-panel-background');
  }
  ptSyncToggleBtnActive(panelId, btnId);
  // #pt-portfolio-panel is an .oc-modal workspace — keep body scroll
  // locked while any modal is still open (same rule ModalManager uses),
  // don't just clear it unconditionally on every popover close.
  document.body.classList.toggle('focus-workspace-open', !!document.querySelector('.oc-modal.open'));
  if(panelId === 'pt-portfolio-panel' && wasOpen && typeof app !== 'undefined' && app.ui && typeof app.ui.returnFromTrade === 'function' && !app.ui._restoringUiState){
    app.ui.returnFromTrade();
  }
}
window.ptClosePanel = ptClosePanel;

function ptPositionPanelNear(panelId, btnId){
  const el = $i(panelId);
  if(!el || !el.classList.contains('open')) return;
  if(panelId === 'pt-order-panel' && typeof app !== 'undefined' && app.ui?.dashboardDestination === 'trade'){
    if(window.innerWidth <= 900){
      el.style.left = '12px';
      el.style.right = '12px';
      el.style.top = 'auto';
      el.style.bottom = '12px';
    }else{
      el.style.left = 'auto';
      el.style.right = '16px';
      el.style.top = 'calc(var(--panel-top, 60px) + 10px)';
      el.style.bottom = 'auto';
    }
    return;
  }
  {
    const proxyBtn = $i(btnId);
    const btn = proxyBtn && proxyBtn.offsetParent ? proxyBtn : $i('rail-tools-toggle');
    if(btn){
      const r = btn.getBoundingClientRect();
      const vw = window.innerWidth, vh = window.innerHeight;
      const EDGE_MARGIN = 16;
      let left = Math.max(r.right + 8, EDGE_MARGIN);
      let top  = Math.max(EDGE_MARGIN, r.top);
      requestAnimationFrame(()=>{
        const pw = el.offsetWidth || 660;
        const ph = el.offsetHeight || 400;
        left = Math.min(left, Math.max(EDGE_MARGIN, vw - pw - EDGE_MARGIN));
        top = Math.min(top, Math.max(EDGE_MARGIN, vh - ph - EDGE_MARGIN));
        el.style.left = left + 'px';
        el.style.top  = top + 'px';
      });
      el.style.left = left + 'px';
      el.style.top  = top + 'px';
    }
  }
}
window.ptPositionPanelNear = ptPositionPanelNear;

function ptTogglePanelNear(panelId, btnId){
  const el = $i(panelId);
  if(!el) return;
  el.classList.toggle('open');
  ptSyncToggleBtnActive(panelId, btnId);
  if(el.classList.contains('open')) ptPositionPanelNear(panelId, btnId);
}
window.addEventListener('resize', () => {
  ptPositionPanelNear('pt-order-panel', 'pt-order-toggle-btn');
});

// ── Pending-order tracking + order dispatch pipeline ────────────────────
// Both panels feed into this: the order form/basket/quick-popover/strategy
// execution (order-entry.js) all send NEW orders through ptDispatchOrder,
// and the Positions table's per-row exit / "Square Off All" buttons
// (portfolio-tracker.js) also flatten positions by sending an opposite-side
// order through the same pipeline — so toasts, the pending-row placeholder,
// and the live-mode confirmation modal behave identically no matter which
// panel an order originated from.
let _ptPending = []; // {id, symbol, side, qty_lots, order_type, limit_price, strike, instrument_type, ts, status}

function ptHandleOrderResult(result){
  const clientOrderId = String(result && result.client_order_id || '');
  if(!clientOrderId) return;
  const pending = _ptPending.find(order => String(order.client_order_id || order.id) === clientOrderId);
  if(!pending) return;
  const isLive = Boolean(pending.live || clientOrderId.startsWith('l'));
  const status = String(result.status || 'failed').toUpperCase();
  const reason = String(result.reason || result.message || 'The broker did not accept the order');
  pending.status = status;
  pending.resolved = true;
  if(status === 'REJECTED' || status === 'FAILED'){
    pending.reason = reason;
    const error = $i('pt-err');
    if(error){
      error.style.color = 'var(--neg,#e74c3c)';
      error.textContent = `Order not executed: ${reason}`;
    }
    ptToast(`${isLive ? 'Live order' : 'Paper order'} not executed: ${reason}`, 'err');
    if(isLive){
      _ptPending = _ptPending.filter(order => order !== pending);
    }
  } else if(status === 'PLACED' || status === 'FILLED' || status === 'PENDING'){
    const orderId = result.order_id ? ` · ${result.order_id}` : '';
    if(isLive){
      ptToast(`Broker accepted order${orderId}`, 'ok');
      _ptPending = _ptPending.filter(order => order !== pending);
      if(typeof window.ptRefreshLiveView === 'function'){
        window.setTimeout(() => window.ptRefreshLiveView(), 600);
      }
    } else {
      ptToast(`Paper order ${status.toLowerCase()}${orderId}`, 'ok');
    }
  }
  if(AppState.wsState && typeof renderPaperTradingPanel === 'function'){
    renderPaperTradingPanel(AppState.wsState);
  }
}
window.ptHandleOrderResult = ptHandleOrderResult;

// A pending row and its eventual backend confirmation don't share an id
// at send time (the id only exists once the backend assigns one), so
// match on the order's identifying fields instead: same instrument, same
// side/qty/type, confirmed at-or-after the moment it was sent (with a
// couple seconds' grace for clock skew between browser and server).
function ptFindMatchingConfirmedOrder(pending, orders){
  return (orders || []).some(o=>{
    if(pending.client_order_id && o.client_order_id){
      return pending.client_order_id === o.client_order_id;
    }
    const tsVal = o.fill_timestamp ?? o.timestamp;
    const tsMs = tsVal ? tsVal * 1000 : null;
    if(tsMs != null && tsMs < pending.ts - 2000) return false;
    return o.symbol === pending.symbol
      && o.side === pending.side
      && o.instrument_type === pending.instrument_type
      && (o.strike ?? null) === (pending.strike ?? null)
      && (o.expiry || '') === (pending.expiry || '')
      && Number(o.qty_lots) === Number(pending.qty_lots)
      && o.order_type === pending.order_type;
  });
}

function _ptSendOrderNow(payload, errEl, btn){
  // Stable, broker-compatible submission identity: paper orders deduplicate
  // durably, while live retries reuse the AngelOne order tag and cannot
  // submit the same confirmed intent twice. Keep it alphanumeric and <=20.
  if(!payload.client_order_id){
    payload.client_order_id = (payload.live ? 'l' : 'p')
      + Date.now().toString(36) + Math.random().toString(36).slice(2,10);
  }
  const ok = sendWsMessage('place_order', payload);
  const priceBit = {
    'LIMIT': ptFmtN(payload.limit_price,2),
    'SL':    'trig ' + ptFmtN(payload.trigger_price,2) + ' → lim ' + ptFmtN(payload.limit_price,2),
    'SL-M':  'trig ' + ptFmtN(payload.trigger_price,2) + ' → MKT',
    'TSL':   'trail ' + ptFmtN(payload.trail_value,2) + ' pts',
    'GTT':   'trig ' + ptFmtN(payload.trigger_price,2) + ' → lim ' + ptFmtN(payload.limit_price,2)
             + ' (valid ' + payload.gtt_expiry_days + 'd)',
  }[payload.order_type] || 'MKT';
  const lotSize = ptUnitsPerLot(payload.symbol, payload.instrument_type);
  const totalUnits = lotSize == null ? null : Number(payload.qty_lots) * lotSize;
  const label = payload.symbol + ' ' + (payload.strike ? payload.strike+' '+payload.instrument_type : payload.instrument_type)
    + ' — ' + payload.side + ' ' + (totalUnits == null ? 'quantity unresolved' : totalUnits + ' units (' + payload.qty_lots + ' lot' + (payload.qty_lots===1?'':'s') + ')')
    + ' @ ' + priceBit;
  if(ok){
    const pending = Object.assign({}, payload, {id:payload.client_order_id||('pend_'+Date.now()+'_'+Math.random().toString(36).slice(2)), status:'SUBMITTED', ts:Date.now()});
    _ptPending.unshift(pending);
    // BUGFIX: this used to unconditionally delete the pending row after
    // 10s ("by then the real order should have arrived and superseded
    // it") — but if the backend never actually confirms (an order_type
    // it doesn't recognize yet, like SL/SL-M/TSL/GTT before the backend
    // side is wired up, or a dropped WS message), that deletion made the
    // order look like it vanished into nothing: SENT, then nothing, no
    // error, no trace. Now it only clears if a matching confirmed order
    // has actually shown up; otherwise it flips to a visible TIMEOUT
    // state instead of disappearing. A LIMIT order is different: once
    // accepted it can legitimately remain open indefinitely, so keep its
    // local placeholder in PENDING until the order feed confirms it.
    setTimeout(()=>{
      const row = _ptPending.find(p=>p.id===pending.id);
      if(row){
        if(ptFindMatchingConfirmedOrder(row, (AppState.wsState && AppState.wsState.orders) || [])){
          _ptPending = _ptPending.filter(p=>p.id!==pending.id);
        } else if(row.resolved){
          if(row.live) _ptPending = _ptPending.filter(p=>p.id!==pending.id);
        } else if(row.order_type === 'LIMIT'){
          row.status = 'PENDING';
        } else {
          row.status = 'TIMEOUT';
        }
        if(AppState.wsState) renderPaperTradingPanel(AppState.wsState);
      }
    }, 10000);
    ptToast((payload.live ? '🔴 LIVE — ' : '') + label + ' — sent', 'ok');
    if(errEl){
      errEl.style.color = 'var(--pos,#2ecc71)';
      errEl.textContent = 'Order sent';
      setTimeout(()=>{ if(errEl.textContent==='Order sent') errEl.textContent=''; }, 2000);
    }
    // Make sure the confirmation + orders table are actually visible —
    // this was the core of "no trade/order information after order
    // sent": ordering from the option-chain popover left the panel
    // closed the whole time.
    const panel = $i('pt-order-panel');
    if(panel) panel.classList.add('open');
    ptSyncToggleBtnActive('pt-order-panel', 'pt-order-toggle-btn');
    if(AppState.wsState) renderPaperTradingPanel(AppState.wsState);
  } else {
    ptToast(label + ' — failed to send (WS not connected)', 'err');
    if(errEl) errEl.textContent = 'WS not connected — order not sent';
    if(btn && btn.setError) btn.setError('WS not connected');
  }
  return ok;
}

// Single choke point every order path (main form, quick-order popover,
// strategy legs, square-off) routes through. In Paper mode this just
// forwards straight to _ptSendOrderNow() — behavior is byte-for-byte
// identical to before live trading existed. In Live mode, it intercepts
// here and shows a per-order confirmation modal; the actual send (with
// payload.live=true, payload.confirmed=true set) only happens if the
// person explicitly clicks "Place Real Order". Cancelling sends nothing
// at all — not even a paper order — since the person's intent was to
// place a live order and back out, not to silently fall back to paper.
function ptDispatchOrder(payload, errEl, btn){
  const serverStatus = AppState.wsState && AppState.wsState.algoStatus;
  if((_ptLiveMode || payload.forceLive) && serverStatus && !serverStatus.liveTradingEnabled){
    ptToast('Live order not sent: live trading is disabled by the server.', 'err');
    if(errEl) errEl.textContent = 'Live trading is disabled by the server.';
    return false;
  }
  if(!_ptLiveMode && !payload.forceLive){
    return _ptSendOrderNow(payload, errEl, btn);
  }

  const priceBit = {
    'LIMIT': ptFmtN(payload.limit_price,2),
    'SL':    'trig ' + ptFmtN(payload.trigger_price,2) + ' → lim ' + ptFmtN(payload.limit_price,2),
    'SL-M':  'trig ' + ptFmtN(payload.trigger_price,2) + ' → MKT',
    'TSL':   'trail ' + ptFmtN(payload.trail_value,2) + ' pts',
    'GTT':   'trig ' + ptFmtN(payload.trigger_price,2) + ' → lim ' + ptFmtN(payload.limit_price,2)
             + ' (valid ' + payload.gtt_expiry_days + 'd)',
  }[payload.order_type] || 'MKT';
  const label = payload.symbol + ' ' + (payload.strike ? payload.strike+' '+payload.instrument_type : payload.instrument_type);
  const sideColor = payload.side === 'BUY' ? 'var(--pos,#2ecc71)' : 'var(--neg,#e74c3c)';
  const lotSize = ptUnitsPerLot(payload.symbol, payload.instrument_type);
  const totalUnits = lotSize == null ? null : Number(payload.qty_lots) * lotSize;
  const liveLtp = typeof ptResolveLtp === 'function'
    ? ptResolveLtp(payload.symbol, payload.instrument_type, payload.expiry, Number(payload.strike))
    : null;
  const referencePrice = payload.order_type === 'LIMIT' ? Number(payload.limit_price) : Number(liveLtp);
  const estimatedValue = totalUnits != null && Number.isFinite(referencePrice) && referencePrice > 0
    ? totalUnits * referencePrice : null;
  const safeLabel = ptEscAttr(label);
  const safeExpiry = ptEscAttr(payload.expiry || 'N/A');

  const body = $i('pt-live-confirm-body');
  if(body){
    body.innerHTML =
      '<b>' + safeLabel + '</b><br>' +
      'Expiry: <b>' + safeExpiry + '</b><br>' +
      'Side: <b style="color:' + sideColor + '">' + ptEscAttr(payload.side) + '</b> &nbsp; ' +
      'Qty: <b>' + (totalUnits == null ? 'unresolved' : totalUnits + ' units') + '</b>' +
      (totalUnits == null ? '' : ' · <b>' + payload.qty_lots + ' lot' + (payload.qty_lots===1?'':'s') + '</b>') + '<br>' +
      'Lot size: <b>' + (lotSize == null ? 'unresolved' : lotSize) + '</b><br>' +
      'Type: <b>' + ptEscAttr(payload.order_type) + '</b> &nbsp; Price: <b>' + ptEscAttr(priceBit) + '</b><br>' +
      'Estimated value: <b>' + (estimatedValue == null ? 'unavailable' : '₹' + ptFmtN(estimatedValue,2)) + '</b><br>' +
      '<span style="opacity:.7;font-size:11px;">This will place a REAL order on your ' + ptEscAttr(typeof ptActiveBrokerLabel === 'function' ? ptActiveBrokerLabel() : 'broker') + ' account.</span>';
  }

  const overlay = $i('pt-live-confirm-overlay');
  const yesBtn = $i('pt-live-confirm-yes');
  const noBtn = $i('pt-live-confirm-no');
  if(!overlay || !yesBtn || !noBtn){
    // Modal DOM missing somehow — fail SAFE: do not place a live order
    // without the confirmation step ever having been shown.
    ptToast('Live confirmation dialog unavailable — order NOT sent', 'err');
    if(btn && btn.setError) btn.setError('Confirm dialog unavailable');
    return false;
  }

  const prevFocus = document.activeElement && document.activeElement !== document.body
    ? document.activeElement : null;
  const cleanup = () => {
    overlay.classList.remove('open');
    overlay.style.display = 'none';
    yesBtn.onclick = null;
    noBtn.onclick = null;
    overlay.onkeydown = null;
    if(prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected){
      prevFocus.focus({ preventScroll: true });
    }
  };

  yesBtn.onclick = () => {
    cleanup();
    delete payload.forceLive;
    payload.live = true;
    payload.confirmed = true;
    _ptSendOrderNow(payload, errEl, btn);
  };
  noBtn.onclick = () => {
    cleanup();
    ptToast('Live order cancelled — nothing sent', 'ok');
  };
  overlay.onkeydown = (event) => {
    if(event.key !== 'Tab') return;
    event.preventDefault();
    const target = document.activeElement === noBtn ? yesBtn : noBtn;
    target.focus();
  };

  overlay.classList.add('open');
  // Explicitly set the display as well as the state class so the live
  // checkpoint remains visible if stylesheet caching or an older rule
  // overrides the overlay's `.open` selector.
  overlay.style.display = 'flex';
  overlay.style.removeProperty('z-index');
  noBtn.focus({ preventScroll: true });
  return true; // modal shown; actual send is deferred to the confirm click
}

// ── Shared DOM hosts ─────────────────────────────────────────────────
// Mounts the pieces neither panel owns individually: the toast stack
// (#pt-toast-wrap, used by both), the quick-order popover host (opened
// from the option chain — order-entry.js builds its contents, but the
// host node + click-away/Escape dismissal are generic), and the live-order
// confirmation overlay (shown by ptDispatchOrder above regardless of which
// panel triggered it). Called once by portfolio-tracker.js's ptMountPanel()
// orchestrator, before the two panels themselves are mounted.
function ptMountSharedHosts(){
  // Toast host (for order-sent / order-failed confirmations) — CSS for
  // #pt-toast-wrap already exists in styles/paper-trading.css, it just
  // needs a DOM node.
  const toastWrap = document.createElement('div');
  toastWrap.id = 'pt-toast-wrap';
  document.body.appendChild(toastWrap);

  // Quick BUY/SELL popover host, opened by clicking an LTP cell in the
  // option chain (order-entry.js's ptOpenQuickOrder). Hidden until populated.
  const qp = document.createElement('div');
  qp.id = 'pt-quick-popover';
  qp.style.display = 'none';
  document.body.appendChild(qp);
  document.addEventListener('click', (e)=>{
    const pop = $i('pt-quick-popover');
    const ltpButton = e.target.closest && e.target.closest('.pt-ltp-click');
    if(pop && pop.style.display !== 'none' && !pop.contains(e.target) && !ltpButton){
      pop.style.display = 'none';
    }
  });
  document.addEventListener('keydown', (e)=>{
    if(e.key === 'Escape'){ const pop=$i('pt-quick-popover'); if(pop) pop.style.display='none'; }
  });

  // Live-order confirmation modal — the last checkpoint before a real
  // order reaches the broker. Populated per-order by ptDispatchOrder()
  // above when _ptLiveMode is on; Confirm/Cancel handlers are wired fresh
  // each time it's shown (see ptDispatchOrder) rather than once here,
  // since each order needs its own closure over that specific payload/errEl.
  const liveOverlay = document.createElement('div');
  liveOverlay.id = 'pt-live-confirm-overlay';
  liveOverlay.innerHTML = `
    <div id="pt-live-confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="pt-live-confirm-title">
      <h5 id="pt-live-confirm-title">⚠ Confirm LIVE Order</h5>
      <div id="pt-live-confirm-body"></div>
      <div id="pt-live-confirm-btns">
        <button type="button" id="pt-live-confirm-no">Cancel</button>
        <button type="button" id="pt-live-confirm-yes">Place Real Order</button>
      </div>
    </div>
  `;
  document.body.appendChild(liveOverlay);
  const confirmBox = liveOverlay.querySelector('#pt-live-confirm-box');
  const dragHandle = confirmBox && confirmBox.querySelector('h5');
  if (confirmBox && dragHandle) {
    let drag = null;
    const keepInViewport = () => {
      if (!confirmBox.dataset.userMoved) return;
      const rect = confirmBox.getBoundingClientRect();
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - rect.width - 8));
      const top = Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - rect.height - 8));
      confirmBox.style.left = `${left}px`;
      confirmBox.style.top = `${top}px`;
    };
    dragHandle.addEventListener('pointerdown', event => {
      if (event.button !== 0 && event.pointerType !== 'touch') return;
      const rect = confirmBox.getBoundingClientRect();
      confirmBox.style.left = `${rect.left}px`;
      confirmBox.style.top = `${rect.top}px`;
      confirmBox.style.transform = 'none';
      confirmBox.dataset.userMoved = 'true';
      drag = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      dragHandle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    dragHandle.addEventListener('pointermove', event => {
      if (!drag) return;
      const rect = confirmBox.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
      confirmBox.style.left = `${Math.min(maxLeft, Math.max(8, drag.left + event.clientX - drag.x))}px`;
      confirmBox.style.top = `${Math.min(maxTop, Math.max(8, drag.top + event.clientY - drag.y))}px`;
    });
    const stopDrag = () => { drag = null; };
    dragHandle.addEventListener('pointerup', stopDrag);
    dragHandle.addEventListener('pointercancel', stopDrag);
    window.addEventListener('resize', keepInViewport);
  }
  // Click on the dark backdrop (not the box itself) also cancels.
  liveOverlay.addEventListener('click', (e)=>{
    if(e.target === liveOverlay) $i('pt-live-confirm-no').click();
  });
}
