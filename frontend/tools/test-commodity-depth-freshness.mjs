import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../Dashboard/commodity-prices.js', import.meta.url), 'utf8');
const context = vm.createContext({ Date, Map });
vm.runInContext(source.slice(0, source.indexOf('window.commodityPrices =')) +
  '\nglobalThis.View = CommodityPricesView;', context);
const view = Object.create(context.View.prototype);
view.quoteCache = new Map();
view.quoteByExpiryCache = new Map();
const base = { Contract: 'CRUDEOIL19JAN27FUT', Expiry: '2027-01-19', LTP: 7520 };
const first = view._storeCachedQuote('CRUDEOIL', {
  ...base, FutSource: 'SMARTAPI_WS', Depth: { bidPrice: 7519, askPrice: 7521 }
}, 'SMARTAPI');
const sparse = view._storeCachedQuote('CRUDEOIL', { ...base }, 'SMARTAPI');
assert.equal(sparse.quote.DepthReceivedAt, first.quote.DepthReceivedAt);
assert.equal(sparse.quote.DepthSource, 'SMARTAPI_WS');
assert.equal(sparse.quote.Depth.bidPrice, 7519);
const differentProvider = view._storeCachedQuote('CRUDEOIL', { ...base }, 'KITE');
assert.equal(differentProvider.quote.Depth, undefined);
view._storeCachedQuote('CRUDEOIL', { ...base, Depth: { bidPrice: 7519 } }, 'SMARTAPI');
const differentContract = view._storeCachedQuote('CRUDEOIL', {
  ...base, Contract: 'CRUDEOIL20JAN27FUT'
}, 'SMARTAPI');
assert.equal(differentContract.quote.Depth, undefined);
console.log('Commodity depth freshness passed');
