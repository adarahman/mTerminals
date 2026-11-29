import assert from 'node:assert/strict';
import fs from 'node:fs';

const shared = fs.readFileSync(new URL('../Dashboard/paper-trading-shared.js', import.meta.url), 'utf8');
const tracker = fs.readFileSync(new URL('../Dashboard/portfolio-tracker.js', import.meta.url), 'utf8');
const paperTradingCss = fs.readFileSync(new URL('../styles/paper-trading.css', import.meta.url), 'utf8');

assert.match(shared, /client_order_id/, 'paper submissions need durable client identity');
assert.match(shared, /payload\.live \? 'l' : 'p'/,
  'every live and paper submission must receive a bounded mode-specific identity');
assert.match(shared, /status:'SUBMITTED'/, 'submitted lifecycle state must be explicit');
assert.match(shared, /else if\(row\.order_type === 'LIMIT'\)\{\s*row\.status = 'PENDING';/,
  'unconfirmed LIMIT orders must remain visibly pending rather than timing out');
assert.match(shared, /portfolio\.funds/, 'paper funds must consume the backend account snapshot');
assert.match(tracker, /SIMULATION ONLY/, 'paper fill assumptions must be visible');
assert.match(tracker, /SIM FILLED/, 'paper fills must not resemble exchange confirmations');
assert.match(tracker, /SIM REJECTED/, 'paper rejection lifecycle must be explicit');
assert.match(tracker, /No added slippage or artificial delay/, 'simulation assumptions must document slippage and delay');
assert.match(tracker, /data-modify-order-id=/, 'pending paper LIMIT orders must expose a modify action');
assert.match(tracker, /sendWsMessage\('modify_order'/, 'the modify action must update the existing order');
assert.match(tracker, /const modifyTd = !isTimeout && !p\.live && p\.order_type === 'LIMIT'/,
  'local pending paper LIMIT placeholders must expose the modify action before confirmation');
assert.match(tracker, /_ptPending\.find\(item => String\(item\.id \|\| item\.client_order_id\)/,
  'the modify action must resolve the selected unconfirmed local order');
assert.match(tracker, /data-repeat-order-id/, 'order history must expose a repeat action for submitted orders');
assert.match(tracker, /ptRepeatOrder\(repeatButton\.dataset\.repeatOrderId\)/,
  'repeat action must use the selected historical order');
assert.match(paperTradingCss, /#pt-portfolio-panel #pt-orders-table th:last-child,#pt-portfolio-panel #pt-orders-table td:last-child\{position:sticky;right:0/,
  'order repeat action must remain visible while scrolling the order log horizontally');
const orderEntry = fs.readFileSync(new URL('../Dashboard/order-entry.js', import.meta.url), 'utf8');
assert.match(orderEntry, /window\.ptRepeatOrder = ptRepeatOrder/,
  'historical repeat action must be wired into Order Entry');
assert.match(orderEntry, /Order copied from history — review details, then click Place Order/,
  'repeating an order must prefill for review rather than submit immediately');
assert.doesNotMatch(orderEntry, /pt-repeat-row|ptGetRepeatConfig/,
  'repeat controls must live in order history, not the new-order form');
assert.doesNotMatch(orderEntry, /sendWsMessage\('place_basket_order'/,
  'UI must not expose an unhandled basket submission path');
assert.doesNotMatch(orderEntry, /data-value="(?:SL|SL-M|TSL|GTT)"/,
  'UI must expose only paper order types implemented by the backend');
assert.match(orderEntry, /Bulk live strategy blocked/,
  'multi-leg live strategies must fail closed until basket confirmation is atomic');
assert.match(orderEntry, /function ptMonthlyFuturesExpiries/,
  'futures orders must derive monthly expiries separately from weekly options');
assert.match(orderEntry, /if\(instype === 'FUT'\) expiries = ptMonthlyFuturesExpiries/,
  'FUT expiry selector must use only monthly futures dates');
assert.match(orderEntry, /qtyInput\.placeholder = 'Shares'/,
  'EQ quantity must be presented as shares rather than lots');
assert.match(orderEntry, /hint\.style\.display = 'none'/,
  'EQ selection must hide the derivative lot-size hint');
assert.match(orderEntry, /LTP: Loading.*symbol/,
  'changing the order symbol must visibly load its live feed');
assert.match(orderEntry, /AppState\.wsState\.future/,
  'FUT LTP must use the canonical futures price field');
assert.match(orderEntry, /const liveLtp = ptResolveLtp\(symbol, instrument_type, expiry, Number\(strike\)\)/,
  'strategy execution must reprice each displayed leg from the live chain');
assert.match(orderEntry, /if\(decision\.executeRecommended !== true\)/,
  'Decision Engine strategy execution must fail closed when execution is not recommended');
assert.match(orderEntry, /Strategy not sent — no displayed leg has a live priceable contract/,
  'strategy execution must report complete failure instead of false success');
assert.match(tracker, /if\(_ptLiveMode\).*Live square-off blocked/s,
  'paper positions must never generate real square-off orders');
assert.match(tracker, /LIVE FUNDS · PAPER POSITIONS/,
  'portfolio must identify its mixed live-funds and paper-position sources');
assert.match(shared, /Estimated value:/,
  'live confirmation must show the estimated order value');
assert.match(shared, /totalUnits/,
  'live confirmation must show lot-adjusted total units');

console.log('Paper trading contracts passed');
