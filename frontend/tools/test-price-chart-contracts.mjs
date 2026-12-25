import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const chart = fs.readFileSync(new URL('../PriceChart/price-chart-engine.js', import.meta.url), 'utf8');
const history = fs.readFileSync(new URL('../PriceChart/history-loader.js', import.meta.url), 'utf8');
const dashboard = fs.readFileSync(new URL('../Dashboard/chain/chain-template.js', import.meta.url), 'utf8');
const dashboardHtml = fs.readFileSync(new URL('../Dashboard/DashboardPro.html', import.meta.url), 'utf8');
const modal = fs.readFileSync(new URL('../Dashboard/modal-manager.js', import.meta.url), 'utf8');
const dataService = fs.readFileSync(new URL('../shared/services/data-service.js', import.meta.url), 'utf8');
const build = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
const generator = fs.readFileSync(new URL('../gen_html.mjs', import.meta.url), 'utf8');
const orderCss = fs.readFileSync(new URL('../PriceChart/pc-order-panel.css', import.meta.url), 'utf8');

assert.match(dashboard, /onclick="openPriceChartModal\(\)"/,
  'dashboard mini chart must open the native Price Chart modal');
assert.match(dashboardHtml, /id="price-chart-modal"[\s\S]*id="price-chart-modal-host"/,
  'DashboardPro must own the Price Chart modal and mount host');
assert.match(dashboardHtml, /<div class="oc-modal-id">[\s\S]*<span class="oc-modal-title">📈 Price Chart<\/span>\s*<\/div>\s*<div id="price-chart-toolbar-host"[\s\S]*<div id="price-chart-order-host"/,
  'Live Price toolbar and Buy/Sell links must live in the modal header beside the Price Chart title');
assert.match(modal, /openPriceChartModal\(\)[\s\S]*priceChart\.ensureMounted\(\)[\s\S]*hydrateRange/,
  'opening the modal must mount and hydrate the native chart');
assert.match(dataService, /window\.priceChart\.addTick/,
  'the dashboard feed must keep the native chart buffer current');
assert.match(chart, /this\._zoomStart[\s\S]*this\._zoomEnd/,
  'zoom/pan state must be stored independently of live ticks');
assert.match(chart, /addTick\(price, t, vwap, sourceContext = null\)\{[\s\S]*?this\.chartData\.addTick\(price, t, vwap\);[\s\S]*?if\(this\.chartData\.getLastTick\(\) !== previousTick\) this\._scheduleRender\(\);/,
  'a changed live tick must schedule a repaint without redrawing for unchanged heartbeats');
assert.match(history, /catch \(e\)[\s\S]*Logger\.warn\('historyLoader'/,
  'history failures must be contained without breaking live quote handling');
assert.match(build, /Dashboard\/DashboardPro\.html[\s\S]*PriceChart\/price-chart-engine\.js/,
  'Dashboard production bundle must include the native chart engine');
assert.doesNotMatch(build, /html: "PriceChart\/price-chart\.html"/,
  'build must not emit a second PriceChart HTML page');
assert.doesNotMatch(generator, /src: "PriceChart\/price-chart\.html"/,
  'HTML generation must keep DashboardPro as the only page');
assert.match(chart, /id="pc-order-buy"[\s\S]*>Buy<\/button>[\s\S]*id="pc-order-sell"[\s\S]*>Sell<\/button>/,
  'Price Chart header must expose plain Buy and Sell links');
assert.match(chart, /_buildOrderSpec\(side\)[\s\S]*ptOpenOrderFormForSpec\(spec\)/,
  'Price Chart Buy and Sell links must open Order Entry prefilled for the active contract');
assert.match(chart, /host\.querySelector\('#pc-toolbar-main'\)[\s\S]*toolbarHost\.replaceChildren\(toolbarPanel\)/,
  'Live Price toolbar must relocate into the modal header host');
assert.match(chart, /id="pc-settings-toggle"[\s\S]*<\/div>\s*<div hidden>\$\{this\._orderPanelHtml\(\)\}<\/div>/,
  'order controls must be staged outside visible chart controls before header relocation');
assert.doesNotMatch(chart, /pc-order-side|pc-order-opt|pc-order-strike|pc-order-qty|pc-order-type|pc-order-price|pc-order-depth-btn|pc-order-sltgt/,
  'complex inline order inputs must stay removed from the Price Chart header');
assert.match(orderCss, /\.pc-order-link\.pc-buy[\s\S]*\.pc-order-link\.pc-sell/,
  'Price Chart order links must keep Buy/Sell link styling');

const rendererSrc = fs.readFileSync(
  new URL('../PriceChart/chart-renderer.js', import.meta.url),
  'utf8',
);
assert.match(chart, /id="pc-draw-rail"/,
  'price chart engine must render the drawing tool rail');
for (const tool of ['trend', 'hline', 'fib']) {
  assert.match(chart, new RegExp(`data-tool="${tool}"`),
    `price chart drawing rail must include ${tool} tool`);
}
assert.match(chart, /id="pc-draw-undo"/,
  'price chart drawing rail must include undo control');
assert.match(chart, /id="pc-draw-clear"/,
  'price chart drawing rail must include clear control');
assert.match(chart, /this\.chartRenderer\.drawAnnotations\(/,
  'price chart engine must pass annotations and hover state to chartRenderer.drawAnnotations');
assert.match(rendererSrc, /drawAnnotations\(/,
  'chart renderer must implement drawAnnotations overlay rendering');
assert.match(chart, /'3m':\s*\{\s*bucketMs:\s*3 \* 60 \* 1000/,
  'PRICE_CHART_RANGES must define 3m candle interval');
assert.match(chart, /'30m':\s*\{\s*bucketMs:\s*30 \* 60 \* 1000/,
  'PRICE_CHART_RANGES must define 30m candle interval');
assert.match(chart, /'2h':\s*\{\s*bucketMs:\s*2 \* 60 \* 60 \* 1000/,
  'PRICE_CHART_RANGES must define 2h candle interval');
assert.match(chart, /'4h':\s*\{\s*bucketMs:\s*4 \* 60 \* 60 \* 1000/,
  'PRICE_CHART_RANGES must define 4h candle interval');
assert.match(chart, /\['1m','3m','5m','15m','30m','1h','2h','4h','1d','all'\]/,
  'pc-range-select must expose 3m, 30m, 2h, and 4h timeframe options');
assert.match(rendererSrc, /'3m':\s*30 \* 60 \* 1000[\s\S]*'30m':\s*2 \* 60 \* 60 \* 1000[\s\S]*'2h':\s*12 \* 60 \* 60 \* 1000[\s\S]*'4h':\s*24 \* 60 \* 60 \* 1000/,
  'chart renderer axis label steps must support 3m, 30m, 2h, and 4h intervals');
assert.match(rendererSrc, /return\s*\{[\s\S]*vWindowStart[\s\S]*vSpan/,
  'chart renderer render() must return vWindowStart and vSpan so hover time labels never format NaN');
assert.match(rendererSrc, /vRightPad[\s\S]*ctx\.clip\(\)/,
  'chart renderer must reserve right-edge breathing room and clip bars inside the plot area');
assert.match(chart, /this\._followLiveEdge[\s\S]*this\._ensureRolloverTimer/,
  'price chart must keep the live right edge following newly completed candles and refresh on rollover');
assert.doesNotMatch(rendererSrc, /robustPriceExtent/,
  'main interactive chart must auto-fit true extreme highs and lows rather than trimming top/bottom percentiles');
assert.match(chart, /id="pc-candle-timer"[\s\S]*_formatCandleCountdown/,
  'price chart must display a live candle countdown timer');
assert.match(chart, /id="pc-vol-toggle"[\s\S]*id="pc-ohlc-v"/,
  'price chart must expose volume readout and settings toggle');
assert.match(rendererSrc, /_drawVolume\(/,
  'chart renderer must plot bottom volume histogram bars');
assert.match(chart, /id="pc-vwap-quick"[\s\S]*id="pc-ohlc-vwap"[\s\S]*_applySessionVwap\(/,
  'price chart must expose VWAP quick toggle, header readout, and session VWAP estimation across instruments');
assert.match(chart, /type:\s*'candle'[\s\S]*this\._yZoomFactor[\s\S]*this\._yDrag/,
  'price chart must default to candlesticks and support right-axis vertical drag scaling');
assert.match(rendererSrc, /axisBorder[\s\S]*_drawTimeLabels\([^\n]*showGrid[\s\S]*drawLastPriceMarker\([^)]*directionColor/,
  'chart renderer must draw TradingView axis borders, vertical time gridlines, and directional live-price pills');

{
  const rendererCtx = vm.createContext({
    window: { matchMedia: () => ({ matches: true }) },
    document: {},
    sizeCanvasIfChanged: () => ({}),
  });
  vm.runInContext(`${rendererSrc}\nthis.ChartRenderer = ChartRenderer;`, rendererCtx);
  const renderer = new rendererCtx.ChartRenderer();
  const hour = 3600 * 1000;
  const t0 = Date.UTC(2026, 11, 3, 9, 45); // 15:15 IST
  const t1 = Date.UTC(2026, 11, 4, 3, 45); // 09:15 IST next day
  const t2 = t1 + hour;                    // 10:15 IST
  const tmap = renderer.buildSeriesTimeMap(
    [{ t: t0 }, { t: t1 }, { t: t2 }],
    t0 - 18 * hour,
    t2 + 6 * hour,
    hour,
  );
  assert.equal(tmap.toVirtual(t1) - tmap.toVirtual(t0), hour,
    'overnight gap between 1h sessions must preserve one candle slot');
  assert.equal(tmap.toVirtual(t2) - tmap.toVirtual(t1), hour,
    'consecutive 1h bars must preserve one candle slot');
  assert.equal(tmap.toVirtual(t0) - tmap.toVirtual(t0 - 18 * hour), 0,
    'leading empty window edge before first bar must collapse to zero');
}
assert.match(rendererSrc, /maxCandleW\s*=\s*Math\.max\(26,\s*Math\.min\(96,\s*PW \* 0\.12\)\)/,
  'chart renderer must scale wide-slot candles such as 1h proportionally instead of capping at 26px');
assert.match(rendererSrc, /isOffscreen:[\s\S]*rawY < PAD\.t[\s\S]*rawY > PAD\.t \+ (?:effPH|PH)/,
  'OI levels outside the visible price frame must be retained and classified as offscreen');
assert.match(rendererSrc, /item\.isOffscreen \? \(item\.rawY < PAD\.t \? ' ↑' : ' ↓'\)/,
  'offscreen OI levels must be labeled at the top or bottom edge according to their price');

const orderEntrySrc = fs.readFileSync(
  new URL('../Dashboard/order-entry.js', import.meta.url),
  'utf8',
);
const chartDataSrc = fs.readFileSync(
  new URL('../PriceChart/chart-data.js', import.meta.url),
  'utf8',
);
assert.match(orderEntrySrc, /openOptionChartModal\(/,
  'quick-order popover must provide an option chart action on option LTP click');
assert.match(modal, /openOptionChartModal\([\s\S]*instrument:\s*'OPT'[\s\S]*hydrateRange/,
  'modal manager must open Price Chart for individual option contracts');
assert.match(dataService, /activeChartCtx\.instrument === 'OPT'/,
  'data service must feed live option LTP ticks to an open option chart');
assert.match(chart, /addTick\([\s\S]*\['OPT', 'MCX_FUT', 'CDS_FUT', 'BENCHMARK'\]/,
  'price chart addTick must accept OPT ticks instead of coercing them to EQ');
const commoditySrc = fs.readFileSync(
  new URL('../Dashboard/commodity-prices.js', import.meta.url),
  'utf8',
);
assert.match(commoditySrc, /const viewingOption = activeChartCtx\?\.instrument === 'OPT'/,
  'commodity quote sync must not overwrite an open Option chart with MCX_FUT');
{
  const dataCtx = vm.createContext({});
  vm.runInContext(`${chartDataSrc}\nthis.ChartData = ChartData;`, dataCtx);
  const cd = new dataCtx.ChartData();
  cd.setHistoryBars('5m', [{ t: 1, o: 10, h: 12, l: 9, c: 11 }], 'NIFTY', 'OPT', '10-DEC-2026', 25800, 'CE');
  cd.setHistoryBars('5m', [{ t: 1, o: 20, h: 22, l: 19, c: 21 }], 'NIFTY', 'OPT', '10-DEC-2026', 25800, 'PE');
  assert.equal(cd.getHistoryBars('5m', 'NIFTY', 'OPT', '10-DEC-2026', 25800, 'CE')[0].c, 11);
  assert.equal(cd.getHistoryBars('5m', 'NIFTY', 'OPT', '10-DEC-2026', 25800, 'PE')[0].c, 21);

  const step15m = 15 * 60 * 1000;
  const bar1230 = 1796626800000;
  const bar1245 = 1796627700000;
  const unaligned1249 = bar1245 + 281000;
  const merged = cd.mergeLiveBars(
    [
      { t: bar1230, o: 100, h: 103, l: 99, c: 102, v: 10 },
      { t: bar1245, o: 102, h: 104, l: 101, c: 103, v: 20 },
      { t: unaligned1249, o: 103, h: 106, l: 103, c: 105, v: 5 },
    ],
    [{ t: unaligned1249 + 5000, p: 107 }],
    step15m,
    bar1230,
    bar1245 + step15m,
  );
  assert.deepEqual(Array.from(merged.map((b) => b.t)), [bar1230, bar1245]);
  assert.equal(merged[1].h, 107);
  assert.equal(merged[1].c, 107);
}

assert.match(chart, /id="pc-oi-quick"[\s\S]*id="pc-oi-toggle"/,
  'price chart engine must expose OI level toggle controls');
assert.match(chart, /id="pc-zoom-out"[\s\S]*id="pc-zoom-in"[\s\S]*id="pc-reset-zoom"/,
  'price chart engine must expose explicit Zoom Out, Zoom In, and Reset buttons');
assert.match(chart, /includeLevels[\s\S]*chartRenderer\.render\(/,
  'price chart engine must pass OI overlays to the renderer');
assert.match(rendererSrc, /visiblePrices = \[\.\.\.priceValues, \.\.\.highValues\]/,
  'price scale must be based on candle prices and live quote rather than OI overlays');
assert.doesNotMatch(rendererSrc, /options\.includeLevels\.forEach/,
  'OI overlays must not expand the chart price frame');
assert.match(chart, /setOiLevels\(/,
  'price chart engine must expose setOiLevels API');
assert.match(rendererSrc, /drawOiLevels\(/,
  'chart renderer must implement drawOiLevels overlay rendering');
assert.match(modal, /_extractPriceChartOiLevels\([\s\S]*setOiLevels\(/,
  'modal manager must pass CE Wall, PE Wall, Max Pain, and Gamma Flip into PriceChart');
{
  const drawnTexts = [];
  const noop = () => {};
  const mockCtx = {
    save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop,
    moveTo: noop, lineTo: noop, stroke: noop, setLineDash: noop, fillRect: noop, strokeRect: noop,
    measureText: (txt) => ({ width: String(txt).length * 6 }),
    fillText: (txt, x, y) => { drawnTexts.push({ txt: String(txt), x, y }); },
  };
  const rendererCtx = vm.createContext({
    window: { matchMedia: () => ({ matches: true }) },
    document: {},
    sizeCanvasIfChanged: () => mockCtx,
  });
  vm.runInContext(`${rendererSrc}\nthis.ChartRenderer = ChartRenderer;`, rendererCtx);
  const renderer = new rendererCtx.ChartRenderer();
  const y0 = 24200, y1 = 24800, PAD = { l: 12, r: 62, t: 12, b: 22 }, PW = 700, PH = 400;
  const renderResult = {
    ctx: mockCtx, PAD, PW, PH, y0, y1,
    yScale: (v) => PAD.t + PH - ((v - y0) / (y1 - y0)) * PH,
  };
  const drawnCount = renderer.drawOiLevels(renderResult, {
    ceWall: 24700,
    peWall: 24300,
    maxPain: 24500,
    gammaFlip: 25100, // above the visible range, should be indicated at the top
  });
  assert.equal(drawnCount, 4, 'offscreen OI levels should remain visible as edge indicators');
  assert.ok(drawnTexts.some((t) => t.txt === 'CE Wall'));
  assert.ok(drawnTexts.some((t) => t.txt === 'PE Wall'));
  assert.ok(drawnTexts.some((t) => t.txt === 'Max Pain'));
  assert.ok(drawnTexts.some((t) => t.txt === 'γ Flip ↑'));
  assert.equal(renderer._lastOiLevels.find((level) => level.key === 'gammaFlip')?.y, PAD.t,
    'a level above the visible range should be pinned to the chart top');
  const ceLevel = renderer._lastOiLevels.find((level) => level.key === 'ceWall');
  assert.equal(renderer.findOiLevelAtPoint(ceLevel.bx + 5, ceLevel.by + 5)?.key, 'ceWall');
}

assert.match(chart, /setMarketMeta\([\s\S]*_renderMarketMeta\([\s\S]*id="pc-market-meta"/,
  'main price chart must render Vol/OI, Day O/H/L, and market indication meta strip');
assert.match(modal, /_focusContextCardsHtml\(d,\s*options\s*=\s*\{\}\)[\s\S]*omitChartLevels/,
  'main price chart must omit Key walls and Max pain from top context when drawn on chart');
assert.match(modal, /setMarketMeta\?\.\(d\)/,
  'modal manager must pass live dashboard metadata to Main Chart');
assert.match(chart, /_syncMiniChartPreview\(\)/,
  'changing Main Chart controls or settings must refresh the unzoomed Mini Chart preview');

const chainRendererSrc = fs.readFileSync(
  new URL('../Dashboard/chain/chain-dashboard-renderer.js', import.meta.url),
  'utf8',
);
assert.match(chainRendererSrc, /if \(window\.dashboardInstrumentMode === 'commodity' \|\| window\.dashboardInstrumentMode === 'stock'\) \{\s*return;\s*\}/,
  'equity websocket patchTopBarAndDecision must not pass equity snapshots to syncHomeTechnicalAnalysis while in commodity mode');
assert.match(chart, /if\(snapshot \|\| !homeTechnicalContext \|\| homeTechnicalContext\.instrument !== instrument\)/,
  'syncHomeTechnicalAnalysis must refresh context when switching instrument modes without a snapshot');
assert.match(chart, /const requestKey = ctx\.instrument \+ ':' \+ ctx\.symbol;[\s\S]*mount\.dataset\.analysisKey === requestKey/,
  'disconnected or failed timeframe requests must only clear analysisKey when it still matches that request');

console.log('Price chart contracts passed');
