import { test, expect } from '@playwright/test';

async function openDashboard(page) {
  const pageErrors = [];
  const assetErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    const url = response.url();
    if (url.startsWith('http://127.0.0.1:5500/') && !url.includes('/api/') && response.status() >= 400) {
      assetErrors.push(`${response.status()} ${url}`);
    }
  });
  await page.goto('');
  await expect(page.locator('#sec-nav-bar')).toBeVisible();
  await expect(page.locator('.market-detail-link')).toHaveCount(0);
  expect(assetErrors).toEqual([]);
  return pageErrors;
}

test('dashboard loads and exposes primary tools without page errors', async ({ page }) => {
  const pageErrors = await openDashboard(page);
  await expect(page.locator('#sec-decision')).toBeVisible();
  await expect(page.locator('button[data-primary-nav="market"]')).toBeVisible();
  await expect(page.locator('#rail-tools-toggle')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('Home places Participation after structure metrics and Market Pulse has no duplicate rows', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await openDashboard(page);
  await page.evaluate(() => {
    window.parseAndRender(JSON.stringify({
      symbol:'NIFTY', expiry:'31-DEC-2099', spot:24800, atm:24800,
      maxPain:24800, ceWall:24900, peWall:24700,
      chain:[{
        strike:24800, ceBid:9, ceAsk:11, peBid:19, peAsk:21,
        ceLTP:10, peLTP:20, ceOI:1000, peOI:1200, ceVolChg:5, peVolChg:4,
      }],
      totalPCR:1.2,
      greeks:[{ strike:24800, cTheta:-1, pTheta:-1, netGEX:0 }],
      decision:{
        shortHorizon:{
          oscillatingRange:{
            status:'No established range',
            lower:25921.8,
            upper:25921.8,
            rangePoints:0,
            center:25921.8,
            reversalCount:0,
            durationMinutes:131,
          },
        },
      },
      lastUpdated:new Date().toISOString(),
    }));
    window.AppState.feedState = {
      status:'LIVE', quality:'FULL', pipelineDelayed:false,
      lastMessageAt:Date.now(),
    };
  });
  const glanceLabels = await page.locator('#decision-strategy-dock .glance-chip > span').allTextContents();
  expect(glanceLabels.indexOf('Participation')).toBeGreaterThan(glanceLabels.indexOf('PCR'));

  await expect(page.locator('.short-horizon-details')).not.toHaveAttribute('open', '');
  await expect(page.locator('.short-horizon-summary-bar')).toBeVisible();
  const dockOrder = await page.evaluate(() => {
    const sh = document.getElementById('decision-short-horizon-dock')?.getBoundingClientRect();
    const mini = document.getElementById('decision-overview-dock')?.getBoundingClientRect();
    const levels = document.getElementById('decision-strategy-dock')?.getBoundingClientRect();
    const confirm = document.getElementById('decision-confirmation-dock')?.getBoundingClientRect();
    return { sh, mini, levels, confirm };
  });
  expect(Math.abs(dockOrder.mini.top - dockOrder.levels.top)).toBeLessThanOrEqual(4);
  expect(Math.abs(dockOrder.levels.top - dockOrder.confirm.top)).toBeLessThanOrEqual(4);
  expect(dockOrder.mini.bottom).toBeLessThanOrEqual(dockOrder.sh.top + 2);
  expect(dockOrder.levels.bottom).toBeLessThanOrEqual(dockOrder.sh.top + 2);
  expect(dockOrder.confirm.bottom).toBeLessThanOrEqual(dockOrder.sh.top + 2);
  await expect(page.locator('#decision-strategy-dock .decision-flow-level-grid')).toHaveCount(0);
  await expect(page.locator('#verdict-mini-chart .verdict-mini-chart-levels')).toHaveCount(0);
  await expect(page.locator('#verdict-mini-chart canvas#verdict-mini-chart-canvas')).toBeVisible();
  const renderedLvls = await page.evaluate(() => (app.chain?._miniChartRenderer?._lastOiLevels || []).map(l => ({
    key: l.key, label: l.label, bx: l.bx, by: l.by, bw: l.bw, bh: l.bh,
  })));
  expect(renderedLvls.map(l => l.key).sort()).toEqual(['ceWall', 'maxPain', 'peWall']);
  const cvBox = await page.locator('#verdict-mini-chart-canvas').boundingBox();
  for (const [key, popId] of [['maxPain', '#max-pain-breakdown'], ['ceWall', '#ce-wall-breakdown'], ['peWall', '#pe-wall-breakdown']]) {
    const lvl = renderedLvls.find(l => l.key === key);
    await page.mouse.move(cvBox.x + lvl.bx + lvl.bw / 2, cvBox.y + lvl.by + lvl.bh / 2);
    await expect(page.locator(popId)).toBeVisible();
  }
  await page.locator('.short-horizon-summary-bar').click();
  await expect(page.locator('.short-horizon-details')).toHaveAttribute('open', '');

  const oscLayout = await page.evaluate(() => {
    const kicker = document.querySelector('.short-horizon-osc-column .short-horizon-osc-kicker');
    const status = document.querySelector('.short-horizon-osc-column .short-horizon-osc-status');
    const info = document.querySelector('.short-horizon-osc-column .short-horizon-osc-head .advanced-analytics-info');
    const metrics = [...document.querySelectorAll('.short-horizon-osc-column .short-horizon-osc-stats > .short-horizon-metric')];
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) };
    };
    return {
      kicker: box(kicker),
      status: box(status),
      info: box(info),
      metrics: metrics.map((el) => {
        const val = el.querySelector('strong');
        return {
          ...box(el),
          truncated: val ? val.scrollWidth > val.clientWidth : false,
        };
      }),
    };
  });
  // Single-line header: kicker, status, and info icon share one horizontal row.
  expect(Math.abs(oscLayout.kicker.top - oscLayout.status.top)).toBeLessThanOrEqual(6);
  expect(Math.abs(oscLayout.status.top - oscLayout.info.top)).toBeLessThanOrEqual(6);
  expect(oscLayout.kicker.left).toBeLessThan(oscLayout.status.left);
  expect(oscLayout.status.left).toBeLessThan(oscLayout.info.left);
  // Three-column grid below header without truncating numeric values.
  expect(oscLayout.metrics).toHaveLength(3);
  expect(oscLayout.metrics[0].top).toBeGreaterThanOrEqual(oscLayout.status.bottom - 2);
  expect(Math.abs(oscLayout.metrics[0].top - oscLayout.metrics[1].top)).toBeLessThanOrEqual(4);
  expect(Math.abs(oscLayout.metrics[1].top - oscLayout.metrics[2].top)).toBeLessThanOrEqual(4);
  expect(oscLayout.metrics[0].left).toBeLessThan(oscLayout.metrics[1].left);
  expect(oscLayout.metrics[1].left).toBeLessThan(oscLayout.metrics[2].left);
  expect(oscLayout.metrics.every((m) => !m.truncated)).toBe(true);

  const shLayout = await page.evaluate(() => {
    const primary = document.querySelector('.short-horizon-primary-column')?.getBoundingClientRect();
    const osc = document.querySelector('.short-horizon-osc-column')?.getBoundingClientRect();
    const ctx = document.querySelector('.short-horizon-context-column')?.getBoundingClientRect();
    return { primary, osc, ctx };
  });
  expect(Math.abs(shLayout.primary.top - shLayout.osc.top)).toBeLessThanOrEqual(4);
  expect(shLayout.primary.right).toBeLessThanOrEqual(shLayout.osc.left + 2);
  expect(shLayout.ctx.top).toBeGreaterThanOrEqual(Math.max(shLayout.primary.bottom, shLayout.osc.bottom) - 2);
  expect(Math.abs(shLayout.ctx.left - shLayout.primary.left)).toBeLessThanOrEqual(2);
  expect(Math.abs(shLayout.ctx.right - shLayout.osc.right)).toBeLessThanOrEqual(2);

  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('.market-segment-nav [data-market-key="pulse"]').click();

  await expect(page.locator('#market-pulse')).toHaveCount(0);
  await expect(page.locator('#sec-greeks-moneyness')).toBeVisible();
  await expect(page.locator('#greeks-dashboard-modal')).not.toHaveClass(/open/);
});

test('late commodity quotes cannot replace the selected equity chain price', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol:'NIFTY', expiry:'31-DEC-2099', spot:24800, atm:24800,
      chain:[{ strike:24800, ceLTP:10, peLTP:20 }],
      greeks:[], lastUpdated:new Date().toISOString(),
    }));
    window.commodityPrices.symbol = 'CRUDEOIL';
    window.commodityPrices.futureExpiry = '';
    window.commodityPrices.applyLiveQuote({
      symbol:'CRUDEOIL',
      quote:{ LTP:6200, Expiry:'30-Jun-2026', Volume:100, OI:100 },
    });
  });
  await page.locator('button[data-primary-nav="market"]').click();

  await expect(page.locator('#topbar-spot')).toContainText('24,800');
  expect(await page.evaluate(() => ({
    symbol:window._data.symbol,
    spot:window._data.spot,
  }))).toEqual({symbol:'NIFTY', spot:24800});
});

test('Commodities workspace shows a live compact price chart', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('priceChartSettings.v2', JSON.stringify({
      range:'1m', windowKey:'1D', type:'candle',
    }));
  });
  await page.routeWebSocket('**/ws', () => {});
  const historyRequests = [];
  await page.route('**/api/history**', route => {
    historyRequests.push(route.request().url());
    const now = Date.now();
    return route.fulfill({
      status:200,
      contentType:'application/json',
      body:JSON.stringify([
        {t:now-60000, o:294, h:296, l:293, c:295, v:10},
        {t:now-30000, o:295, h:165739.6, l:294, c:295, v:12},
        {t:now, o:295, h:297, l:294, c:296, v:15},
      ]),
    });
  });
  await page.route('**/api/commodities/quote**', route => route.fulfill({
    status:200,
    contentType:'application/json',
    body:JSON.stringify({
      provider:'TEST',
      symbol:'NATURALGAS',
      quote:{
        Contract:'NATURALGAS FUT', Expiry:'31-Dec-2099',
        LTP:295, Open:294, High:297, Low:293,
        Change:1, PctChange:0.34, Volume:100, OI:100, LotSize:1250,
      },
    }),
  }));
  let optionChainCeChange = 10;
  let optionChainPeChange = -20;
  await page.route('**/api/commodities/option-chain**', route => route.fulfill({
    status:200,
    contentType:'application/json',
    body:JSON.stringify({
      provider:'TEST',
      symbol:'NATURALGAS',
      expiry:'31DEC2099',
      expiries:['31DEC2099'],
      chain:{
        rows:[
          {strike:295, type:'CE', oi:110, ltp:5, volume:20, oi_change:optionChainCeChange, capital_flow:optionChainCeChange * 5},
          {strike:295, type:'PE', oi:180, ltp:8, volume:40, oi_change:optionChainPeChange, capital_flow:optionChainPeChange == null ? null : optionChainPeChange * 8},
        ],
        spot:295, atm_strike:295, strike_step:5,
        flow_baseline:'previous_close', flow_baseline_status:'ready',
      },
      analysis:{verdict:'WAIT', confidence:0, evidence_coverage:0},
    }),
  }));
  await page.route('**/api/commodities/news**', route => route.fulfill({
    status:200,
    contentType:'application/json',
    body:JSON.stringify({items:[]}),
  }));
  await openDashboard(page);
  await page.evaluate(() => {
    window.parseAndRender(JSON.stringify({
      symbol:'NIFTY', expiry:'31-DEC-2099', spot:24800, atm:24800,
      chain:[], greeks:[], lastUpdated:new Date().toISOString(),
    }));
    window.commodityActiveSymbol = 'NATURALGAS';
    window.setDashboardInstrumentMode('commodity');
  });
  await expect(page.locator('#commodity-option-chain')).toBeHidden();
  await expect(page.locator('#commodity-market-overview-host .market-overview')).toBeHidden();
  const homeNews = page.locator('#dashboard .commodity-news');
  await expect(homeNews).toBeVisible();
  const [instrumentRowBox, newsBox, techBox] = await Promise.all([
    page.locator('#dashboard .market-header-instrument-row').boundingBox(),
    homeNews.boundingBox(),
    page.locator('#home-technical-analysis').boundingBox(),
  ]);
  expect(newsBox.y).toBeGreaterThanOrEqual(instrumentRowBox.y + instrumentRowBox.height - 1);
  if (techBox && techBox.height > 0) {
    expect(techBox.y).toBeGreaterThanOrEqual(newsBox.y + newsBox.height - 1);
  }
  await page.locator('button[data-primary-nav="market"]').click();
  await expect(homeNews).toBeHidden();
  await expect(page.locator('#commodity-market-overview-host .market-overview')).toBeVisible();
  await expect(page.locator('#commodity-option-chain')).toBeVisible();
  await expect(page.locator('#commodity-capital-flow')).toHaveCount(0);
  await expect(page.locator('#commodity-option-chain .capital-flow-snap')).toHaveCount(1);
  await expect(page.locator('#commodity-option-chain')).toBeInViewport();
  const commodityCapitalFlow = page.locator('#commodity-option-chain .capital-flow-snap');
  await expect(commodityCapitalFlow.locator('.oi-snap-title'))
    .toHaveAttribute('title', 'Day-session ΔOI × LTP · visible strike range');
  await commodityCapitalFlow.locator('summary').click();
  await expect(commodityCapitalFlow).toContainText('−₹210');
  await expect(commodityCapitalFlow).toContainText('Premium turnover');
  await page.locator('#commodity-market-overview-host button[data-market-key="pulse"]').click();
  await expect(page.locator('#commodity-market-pulse-shared #market-pulse')).toBeVisible();
  await expect(page.locator('#commodity-market-pulse-shared #market-pulse')).toContainText('Advancing');
  await expect(page.locator('#commodity-market-pulse-shared #market-pulse')).toContainText('PCR 1.64');
  await expect(page.locator('#commodity-market-pulse-shared #sec-greeks-moneyness')).toBeVisible();
  await page.locator('#commodity-market-overview-host button[data-market-key="snapshot"]').click();
  await expect(page.locator('#commodity-option-chain')).toBeVisible();

  const preview = page.locator('#verdict-mini-chart');
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute('role', 'button');
  await expect.poll(() => page.evaluate(() =>
    window.commodityPrices.futureExpiry.toUpperCase()
  )).toBe('31-DEC-2099');
  expect(await preview.evaluate(element => getComputedStyle(element).cursor)).toBe('pointer');
  await page.evaluate(() => {
    const view = window.commodityPrices;
    const renderer = window.priceChart.chartRenderer;
    const drawGrid = renderer._drawGrid;
    renderer._drawGrid = function(...args) {
      window.__priceAxisBounds = {min:args[5], max:args[6]};
      return drawGrid.apply(this, args);
    };
    const drawLastPriceMarker = renderer.drawLastPriceMarker;
    renderer.drawLastPriceMarker = function(...args) {
      window.__priceAxisLivePrice = args[1];
      const drawn = drawLastPriceMarker.apply(this, args);
      window.__priceAxisLivePriceDrawn = drawn;
      return drawn;
    };
    const realNow = Date.now;
    let time = Math.floor(realNow() / 60000) * 60000;
    Date.now = () => time;
    view.applyLiveQuote({
      symbol:'NATURALGAS',
      provider:'TEST',
      quote:{LTP:295, Expiry:'31-Dec-2099'},
    });
    time += 60000;
    view.applyLiveQuote({
      symbol:'NATURALGAS',
      provider:'TEST',
      quote:{LTP:296, Expiry:'31-Dec-2099'},
    });
    Date.now = realNow;
  });
  await expect(preview.locator('canvas#verdict-mini-chart-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => app.chain?._miniChartRenderer?._lastRenderCtx?.PW || 0)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => {
    const chain = app.chain;
    if (!String(chain._miniChartHydratedSymbol || '').includes('NATURALGAS|MCX_FUT|31-DEC-2099')) {
      return null;
    }
    const points = chain._miniChartHistory || [];
    return points.length ? Math.max(...points.map(point => point.h)) : null;
  })).toBeLessThan(1000);
  await expect.poll(() => page.evaluate(() => {
    const chain = app.chain;
    return (chain._miniChartHistory || []).filter(point => Number(point.v) > 0).length;
  })).toBeGreaterThanOrEqual(2);
  await expect(preview.locator('svg')).toHaveCount(0);
  await preview.click();
  await expect(page.locator('#price-chart-modal')).toHaveClass(/open/);
  await expect(page.locator('#price-chart-context-grid .focus-context-primary em')).toHaveText('MCX FUT');
  const commodityFlowMarkup = await page.evaluate(() => {
    const data = window.commodityPrices._toSharedDashboardData();
    return window.buildOiFlowSummaryHtml(
      data.chain, data.atm, {}, data.oiVelocity, data,
    );
  });
  expect(commodityFlowMarkup).toContain('Day-session ΔOI × LTP · visible range');
  expect(commodityFlowMarkup).toContain('-₹210');
  expect(await page.evaluate(() => {
    const data = window.commodityPrices._toSharedDashboardData();
    return {
      ceChgOI:data.chain[0].ceChgOI,
      ceCapitalFlow:data.chain[0].ceCapitalFlow,
      peChgOI:data.chain[0].peChgOI,
      peCapitalFlow:data.chain[0].peCapitalFlow,
      oiChgPCR:data.oiChgPCR,
    };
  })).toEqual({
    ceChgOI:10, ceCapitalFlow:50, peChgOI:-20, peCapitalFlow:-160,
    oiChgPCR:-2,
  });
  const commodityChainRow = page.locator(
    '#commodity-chain-shared .oc-ledger-row[data-strike="295"]'
  );
  await expect(commodityChainRow).toHaveCount(1);
  await expect(page.locator('#commodity-option-chain'))
    .toContainText('Option Snapshot');
  await expect(page.locator('#commodity-option-chain'))
    .toContainText('OI Flow');
  await expect(commodityCapitalFlow).toContainText('Capital Flow');
  await expect(commodityCapitalFlow).toContainText('−₹210');
  await expect(commodityCapitalFlow).toContainText('Premium turnover');
  const commodityChainCells = await commodityChainRow.locator('td').allTextContents();
  expect(commodityChainCells[8]).toContain('-20');
  expect(commodityChainCells[8]).toContain('+10');
  expect(commodityChainCells[9]).toContain('-₹160');
  expect(commodityChainCells[9]).toContain('+₹50');
  const chartOiChangePcr = page.locator('#price-chart-context-grid [data-fc="positioning"]')
    .locator('.focus-context-row').nth(1).locator('b');
  await expect(chartOiChangePcr).toHaveText('-2');
  optionChainCeChange = 0;
  await expect.poll(() => page.evaluate(() => window.commodityPrices.chainLoading)).toBe(false);
  await page.evaluate(async () => window.commodityPrices._refreshOptionChain('NATURALGAS'));
  await expect(chartOiChangePcr).toHaveText('—');
  optionChainCeChange = 10;
  optionChainPeChange = null;
  await expect.poll(() => page.evaluate(() => window.commodityPrices.chainLoading)).toBe(false);
  await page.evaluate(async () => window.commodityPrices._refreshOptionChain('NATURALGAS'));
  await expect(chartOiChangePcr).toHaveText('—');
  optionChainPeChange = -10;
  await expect.poll(() => page.evaluate(() => window.commodityPrices.chainLoading)).toBe(false);
  await page.evaluate(async () => window.commodityPrices._refreshOptionChain('NATURALGAS'));
  await expect(chartOiChangePcr).toHaveText('-1');
  await page.evaluate(() => app.modal.openOptionChainModal());
  const chainOiChangePcr = page.locator('#option-chain-context-grid [data-fc="positioning"]')
    .locator('.focus-context-row').nth(1).locator('b');
  await expect(chainOiChangePcr).toHaveText('-1');
  optionChainPeChange = -20;
  await expect.poll(() => page.evaluate(() => window.commodityPrices.chainLoading)).toBe(false);
  await page.evaluate(async () => window.commodityPrices._refreshOptionChain('NATURALGAS'));
  await expect(chainOiChangePcr).toHaveText('-2');
  await page.evaluate(() => app.modal.closeOptionChainModal());
  await preview.click();
  await expect(page.locator('#price-chart-modal')).toHaveClass(/open/);
  await page.locator('.pc-type-btn[data-type="candle"]').click();
  await expect.poll(() => page.evaluate(() => window.priceChart._getContext())).toMatchObject({
    symbol:'NATURALGAS', instrument:'MCX_FUT', expiry:'31-DEC-2099',
  });
  await expect.poll(() => historyRequests.some(url =>
    /symbol=NATURALGAS/i.test(url) && /instrument=MCX_FUT/.test(url)
    && /expiry=31-DEC-2099/i.test(url)
  )).toBe(true);
  await expect(page.locator('#price-chart-canvas')).toBeVisible();
  await expect(page.locator('#pc-ohlc-sym')).toHaveText('NATURALGAS');
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePrice)).toBe(296);
  await page.evaluate(() => {
    window.__priceChartContextPriceNode =
      document.querySelector('#price-chart-context-grid .focus-context-price');
  });
  await page.evaluate(() => window.commodityPrices.applyLiveQuote({
    symbol:'NATURALGAS',
    provider:'TEST',
    quote:{LTP:297, Expiry:'31-Dec-2099'},
  }));
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePrice)).toBe(297);
  await expect(page.locator('#price-chart-context-grid .focus-context-price'))
    .toHaveText('₹297');
  expect(await page.evaluate(() =>
    window.__priceChartContextPriceNode
      === document.querySelector('#price-chart-context-grid .focus-context-price')
  )).toBe(true);
  await page.evaluate(() => window.priceChart.addTick(
    298,
    Date.now() - 1,
    null,
    window.priceChart._getContext(),
  ));
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePrice)).toBe(297);
  await page.evaluate(() => window.commodityPrices.applyLiveQuote({
    symbol:'NATURALGAS',
    provider:'TEST',
    quote:{LTP:299, Expiry:'31-Dec-2099'},
  }));
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePrice)).toBe(299);
  await expect(page.locator('#price-chart-context-grid .focus-context-price'))
    .toHaveText('₹299');
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePriceDrawn)).toBe(true);
  await expect(page.locator('#pc-history-warning'))
    .toContainText('Ignored 1 MCX candle');
  await page.evaluate(() => window.commodityPrices.applyLiveQuote({
    symbol:'NATURALGAS',
    provider:'TEST',
    quote:{LTP:1160.4, Expiry:'31-Dec-2099'},
  }));
  await expect(page.locator('#pc-history-warning'))
    .toContainText('Ignored 1 MCX candle outside 0.1×–10× of the live price');
  await expect.poll(() => page.evaluate(() => window.commodityPrices.latestQuote.LTP)).toBe(299);
  await expect.poll(() => page.evaluate(() => window.__priceAxisLivePriceDrawn)).toBe(true);
  const stableAxisBounds = await page.evaluate(() => window.__priceAxisBounds);
  expect(stableAxisBounds.max).toBeLessThan(400);
  await expect(page.locator('#pc-vwap-footnote'))
    .toContainText('VWAP (OHLCV est.)');
  await expect(page.locator('#pc-vwap-footnote'))
    .toContainText(/VWAP \(OHLCV est\.\)\s+29[0-9]/);
  await expect.poll(() => page.evaluate(() => {
    const context = window.priceChart._getContext();
    return window.priceChart.chartData.getHistoryBars(
      window.priceChart.settings.range,
      context.symbol,
      context.instrument,
      context.expiry,
    )?.length || 0;
  })).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__priceAxisBounds)).toEqual({
    min:expect.any(Number),
    max:expect.any(Number),
  });
  const axisBounds = await page.evaluate(() => window.__priceAxisBounds);
  expect(axisBounds.min).toBeGreaterThan(290);
  expect(axisBounds.min).toBeLessThan(295);
  expect(axisBounds.max).toBeGreaterThan(295);
  expect(axisBounds.max).toBeLessThan(300);
  expect(await page.evaluate(() => {
    const chart = window.priceChart;
    return chart._normalizeCommodityHistoryBars([{
      t:Date.now(), o:29400, h:29600, l:29300, c:29500,
    }], chart._getContext(), 295)[0];
  })).toMatchObject({o:294, h:296, l:293, c:295});
  const chartCanvas = page.locator('#price-chart-canvas');
  await chartCanvas.hover({position:{x:20, y:20}});
  await page.evaluate(() => {
    const renderer = window.priceChart.chartRenderer;
    const render = renderer.render;
    window.__chartRenderCalls = 0;
    renderer.render = function(...args) {
      window.__chartRenderCalls += 1;
      return render.apply(this, args);
    };
  });
  const canvasBox = await chartCanvas.boundingBox();
  await page.mouse.move(canvasBox.x + 45, canvasBox.y + 35);
  await page.mouse.move(canvasBox.x + 90, canvasBox.y + 60);
  expect(await page.evaluate(() => window.__chartRenderCalls)).toBe(0);
  await page.evaluate(() => {
    const canvas = document.getElementById('price-chart-canvas');
    Object.defineProperty(canvas.parentElement, 'clientHeight', {
      configurable:true,
      value:240,
    });
    window.priceChart.render();
  });
  await expect(chartCanvas).toHaveJSProperty('height', 320);
  await expect(page.locator('#pc-order-panel')).toBeHidden();
});

test('Trade panel places a compact Order action in its header', async ({ page }) => {
  await openDashboard(page);
  await page.locator('button[data-primary-nav="trade"]').evaluate(button => button.click());

  const panel = page.locator('#pt-portfolio-panel');
  await expect(panel).toHaveClass(/open/);
  await expect(panel.locator('#pt-portfolio-mode-badge')).toHaveCount(0);

  const actions = panel.locator('#trade-context-actions');
  expect(await actions.evaluate(el => el.parentElement.classList.contains('pt-portfolio-header'))).toBe(true);

  const orderButton = actions.locator('#pt-order-toggle-btn');
  const buttonLayout = await orderButton.evaluate(el => ({
    flexDirection: getComputedStyle(el).flexDirection,
    height: el.getBoundingClientRect().height,
  }));
  expect(buttonLayout.flexDirection).toBe('row');
  expect(buttonLayout.height).toBeLessThan(50);

  await orderButton.click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);
  await expect(page.locator('#pt-mode-label')).toHaveText('PAPER TRADING');
  await expect(page.locator('#pt-mode-toggle')).toHaveText('Switch to Live');
});

test('selected option-chain range survives a page refresh', async ({ page }) => {
  await openDashboard(page);
  await page.evaluate(() => window.switchChainRange(10, null));
  expect(await page.evaluate(() => window._chainRange)).toBe(10);

  await page.reload();
  await expect(page.locator('#sec-nav-bar')).toBeVisible();
  expect(await page.evaluate(() => window._chainRange)).toBe(10);
  await expect(page.locator('#range-tabs-chain .active-range')).toHaveText('±10');
});

test('native OI Flow chart opens and switches measure', async ({ page }) => {
  await openDashboard(page);
  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('.market-segment-nav [data-market-key="snapshot"]').click();
  await page.getByRole('button', { name:'Open the OI change summary' }).click();
  const modal = page.locator('#oi-flow-modal');
  await expect(modal).toHaveClass(/open/);
  await page.getByRole('button', { name:'Combined', exact:true }).click();
  await expect(page.locator('#oi-flow-native-content')).toContainText('Combined OI + ΔOI');
  await expect(page.locator('#oi-flow-native-content .oi-combined-change').first()).toBeVisible();
  await page.getByRole('button', { name:'OI Bar Chart', exact:true }).click();
  await expect(page.locator('#oi-native-bar-canvas')).toBeVisible();
  await page.getByRole('button', { name:'Butterfly', exact:true }).click();
  await page.getByRole('button', { name:'OI Chg', exact:true }).click();
  await expect(page.locator('#oi-native-velocity-tabs')).toBeVisible();
  await page.locator('#oi-native-velocity-tabs').getByRole('button', { name:'5m', exact:true }).click();
  await expect(page.locator('#oi-flow-native-content')).toContainText('OI Change Velocity (5m)');
  await page.getByRole('button', { name:'Combined', exact:true }).click();
  await expect(page.locator('#oi-flow-native-content')).toContainText('Combined OI + ΔOI');
  await expect(page.locator('#oi-flow-native-content .oi-combined-change').first()).toBeVisible();
  await expect(page.locator('#oi-flow-native-content .oi-increase-segment').first()).toBeVisible();
  await expect(page.locator('#oi-flow-native-content .oi-decrease-segment').first()).toBeVisible();
  await page.getByRole('button', { name:'Close OI Flow chart' }).click();
  await expect(modal).not.toHaveClass(/open/);
});

test('Price Chart opens as a native dashboard modal', async ({ page }) => {
  await openDashboard(page);
  await page.getByRole('button', { name:'Open Price Chart' }).click();
  const modal=page.locator('#price-chart-modal');
  await expect(modal).toHaveClass(/open/);
  await expect(page.locator('#price-chart-canvas')).toBeVisible();
  const oneDay=page.locator('#pc-win-bar').getByRole('button',{name:'1D',exact:true});
  await expect(oneDay).toHaveClass(/pc-active/);
  expect(await page.locator('#pc-range-select').evaluate(select=>select.value)).toBe('1m');
  await oneDay.click();
  await expect(oneDay).toHaveClass(/pc-active/);
  await page.locator('#pc-range-select').selectOption('5m');
  await expect(oneDay).toHaveClass(/pc-active/);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('priceChartSettings.v2')).windowKey)).toBe('1D');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('priceChartSettings.v2')).range)).toBe('5m');
  const windowState=await page.evaluate(()=>({
    range:window.priceChart._windowHistoryRange,
    span:window.priceChart._zoomEnd-window.priceChart._zoomStart,
  }));
  expect(windowState.range).toBe('5m');
  expect(windowState.span).toBeGreaterThan(0);
  expect(windowState.span).toBeLessThanOrEqual(6.25*60*60*1000);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('priceChartSettings.v2')).windowKey)).toBe('1D');
  await page.keyboard.press('Escape');
  await expect(modal).not.toHaveClass(/open/);
});

test('Escape closes dashboard flyouts one at a time', async ({ page }) => {
  await openDashboard(page);
  const toolsMenu = page.locator('#rail-tools-menu');
  if(!(await toolsMenu.evaluate(el => el.open))) await page.locator('#rail-tools-toggle').click();
  await page.locator('#algo-toggle-btn').click();
  await expect(page.locator('#algo-panel')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#algo-panel')).not.toHaveClass(/open/);

  // The Order launcher is relocated into the Trade destination's
  // portfolio header by organizeDesktopDestinationOwnership(), so it is
  // only reachable after entering Trade (which opens the portfolio panel).
  await page.locator('button[data-primary-nav="trade"]').click();
  await page.locator('#pt-order-toggle-btn').click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pt-order-panel')).not.toHaveClass(/open/);
  await expect(page.locator('#pt-order-toggle-btn')).not.toHaveClass(/active/);
});

test('Escape returns to Home after jumping to Strategy Payoff & Simulator', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await openDashboard(page);
  await page.evaluate(() => {
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 24800,
      atm: 24800,
      lotSize: 75,
      chain: [
        { strike: 24700, ceOI: 100000, peOI: 180000, ceLTP: 195, peLTP: 78 },
        { strike: 24800, ceOI: 150000, peOI: 150000, ceLTP: 132, peLTP: 118 },
        { strike: 24900, ceOI: 210000, peOI: 90000, ceLTP: 82, peLTP: 172 },
      ],
      greeks: [
        { strike: 24700, netGEX: 0.2, cTheta: -10, pTheta: -9 },
        { strike: 24800, netGEX: 0.4, cTheta: -12, pTheta: -11 },
        { strike: 24900, netGEX: 0.3, cTheta: -9, pTheta: -10 },
      ],
      strategies: [
        {
          name: 'Bull Call Spread',
          grade: 'A',
          rationale: 'Defined-risk bullish spread.',
          legs: [
            { action: 'BUY', strike: 24800, type: 'CE', ltp: 132 },
            { action: 'SELL', strike: 24900, type: 'CE', ltp: 82 },
          ],
        },
      ],
      decision: {
        bias: 'BULLISH',
        strength: 'MODERATE',
        suggestedStrategy: 'Bull Call Spread',
        autoStrategy: {
          name: 'Bull Call Spread',
          legs: [
            { action: 'BUY', strike: 24800, type: 'CE', ltp: 132 },
            { action: 'SELL', strike: 24900, type: 'CE', ltp: 82 },
          ],
        },
      },
      lastUpdated: new Date().toISOString(),
    }));
  });

  const strategyDock = page.locator('#decision-strategy-dock');
  await expect(strategyDock.locator('.dd-strategy-summary')).toHaveCount(0);
  await expect(strategyDock.locator('.dd-strategy-jump')).toHaveCount(0);
  await expect(strategyDock.locator('.glance-chip').first()).toBeVisible();
  await page.evaluate(() => window.secJump('strategy-simulator-card'));

  await expect(page.locator('body')).toHaveAttribute('data-dashboard-destination', 'analytics');
  const simCard = page.locator('#strategy-simulator-card');
  await expect(simCard).toBeVisible();
  await expect(simCard).toHaveAttribute('open', '');
  await expect(page.locator('#strat-legs-row')).not.toContainText('Decision Engine pick');
  await expect(page.locator('#workspace-validation #strategy-simulator-card')).toHaveCount(0);

  // Open the full Strategy Payoff modal; first Escape closes only the modal.
  await page.locator('#sec-strats .strat-focus-header').click();
  await expect(page.locator('#strat-payoff-modal')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#strat-payoff-modal')).not.toHaveClass(/open/);
  await expect(simCard).toHaveAttribute('open', '');

  // Second Escape returns to Home and collapses Strategy Payoff & Simulator in Analytics.
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-dashboard-destination', 'home');
  await expect(simCard).toBeHidden();
  await expect(strategyDock.locator('.glance-chip').first()).toBeVisible();

  // Analytics tab (Validation) does not contain Strategy Payoff & Simulator.
  await page.locator('button[data-primary-nav="analytics"]').click();
  await page.locator('.analytics-research-nav [data-segment-key="validation"]').click();
  await expect(simCard).toBeHidden();
});

test('Scenario P&L assumptions live in header hover info instead of card body', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await openDashboard(page);
  await page.evaluate(() => {
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 25950,
      atm: 25950,
      callPremium: 10.5,
      putPremium: 9.4,
      chain: [{ strike: 25950, ceOI: 100000, peOI: 100000, ceLTP: 10.5, peLTP: 9.4 }],
      greeks: [{ strike: 25950, netGEX: 0.2, cTheta: -5, pTheta: -5 }],
      lastUpdated: new Date().toISOString(),
    }));
  });

  await page.locator('button[data-primary-nav="analytics"]').click();
  await page.locator('.analytics-research-nav [data-segment-key="validation"]').click();
  const volatilityCard = page.locator('#volatility-card');
  const scenarioCard = page.locator('#scenario-analysis-card');
  await expect(volatilityCard).toHaveAttribute('open', '');
  await expect(scenarioCard).toHaveAttribute('open', '');
  await expect(scenarioCard.locator('summary .card-head')).toContainText('Scenario P&L');
  await expect(scenarioCard.locator('.scenario-pnl-card')).toBeVisible();
  await expect(scenarioCard.locator('.scenario-assumptions')).toHaveCount(0);
  await expect(scenarioCard.locator('.scenario-info-tip')).toHaveCount(1);

  const infoTip = scenarioCard.locator('summary .scenario-info-tip');
  await expect(infoTip).toHaveAttribute('data-tip', /Assumptions: ATM 25,950/);
  await expect(infoTip).toHaveAttribute('data-tip', /entry premium ₹19\.90 per option unit/);
  await expect(infoTip).toHaveAttribute('aria-label', /excludes lot multiplier, brokerage, taxes, fees and slippage/);
  await expect(infoTip).not.toHaveAttribute('title', /.+/);
  await expect(scenarioCard.locator('summary .card-head')).not.toHaveAttribute('title', /.+/);
});

test('Backtest modal uses the shared accessible modal contract', async ({ page }) => {
  await openDashboard(page);
  await page.locator('#rail-tools-toggle').click();
  const trigger = page.locator('#backtest-toggle-btn');
  await trigger.click();

  const modal = page.locator('#backtest-modal');
  await expect(modal).toHaveClass(/open/);
  await expect(modal).toHaveAttribute('role', 'dialog');
  await expect(modal).toHaveAttribute('aria-modal', 'true');
  await expect(page.getByRole('button', { name: 'Close backtest' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(modal).not.toHaveClass(/open/);
  await expect(trigger).toBeFocused();
});

test('Option Chain strike opens dashboard-native Strike Detail', async ({ page }) => {
  // Block live WS ticks: a tick landing between parseAndRender() and
  // openOptionChainAtStrike() would replace _data and make the fixture
  // strike unresolvable — a race that only shows against a live backend.
  await page.routeWebSocket('**/ws', () => {});
  await openDashboard(page);
  const strike = 24_600;
  const chainRow = {
    strike,
    footprintScore: 72,
    footprintFactors: { capitalActivity: 90, oiChangeActivity: 80, turnoverActivity: 70 },
    ceOI: 1_200_000, ceChgOI: 80_000, ceVol: 2_400_000, ceLTP: 120,
    ceSignal: 'Short build', ceCapitalFlow: 9_600_000,
    peOI: 1_000_000, peChgOI: 60_000, peVol: 1_800_000, peLTP: 105,
    peSignal: 'Long build', peCapitalFlow: 6_300_000,
  };
  await page.evaluate(({ row }) => {
    const fixture = {
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: row.strike,
      atm: row.strike, chain: [row], greeks: [], oiVelocity: [],
      lastUpdated: new Date().toISOString(),
    };
    window.parseAndRender(JSON.stringify(fixture));
  }, { row: chainRow });

  await page.evaluate((selectedStrike) => window.openOptionChainAtStrike(selectedStrike), strike);
  await expect(page.locator('#single-strike-detail-modal')).toHaveClass(/open/);
  await expect(page.locator('#strike-detail-report-content .sdr-hero')).toBeVisible();
});

test('Institutional Activity Crux opens the full multi-strike report', async ({ page }) => {
  await openDashboard(page);
  await page.locator('button[data-primary-nav="analytics"]').click();
  await page.locator('.analytics-research-nav [data-segment-key="institutional"]').click();
  await page.getByRole('button', { name:'Open full multi-strike Institutional Activity report' }).click();
  const modal = page.locator('#strike-detail-report-modal');
  await expect(modal).toHaveClass(/open/);
  await expect(modal).toContainText('Total OI (Near ATM)');
  await expect(modal).toContainText('Smart Money');
  await expect(modal).toContainText('Market Structure');
  await expect(modal.locator('.sdt-row').first()).toBeVisible();
  await expect(page.locator('#single-strike-detail-modal')).not.toHaveClass(/open/);
});

test('Option Snapshot header opens and closes the native chain table', async ({ page }) => {
  await openDashboard(page);
  // Option Chain opens from the centered Option Snapshot action.
  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('.market-segment-nav [data-market-key="snapshot"]').click();
  const openLink = page.locator('#chain-summary-card .oi-snap-center-actions button[aria-label="Open the full Option Chain"]');
  const table = page.locator('#option-chain-table');
  const modal = page.locator('#option-chain-modal');
  await expect(table).toBeHidden();
  await openLink.click();
  await expect(modal).toHaveClass(/open/);
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /CE LTP/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /PE LTP/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /Signal/ })).toBeVisible();
  await page.locator('#option-chain-modal [data-chain-view="greeks"]').click();
  await expect(table.getByRole('columnheader', { name: /Delta/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /Vega/ })).toBeVisible();
  await page.locator('#option-chain-modal [data-chain-view="depth"]').click();
  await expect(table.getByRole('columnheader', { name: /Signal/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /Depth/ })).toBeVisible();
  expect(await table.evaluate((el) => {
    const ths = Array.from(el.querySelectorAll('thead th'))
      .filter((th) => getComputedStyle(th).display !== 'none');
    const firstRowTds = Array.from(el.querySelectorAll('tbody tr:first-child td'))
      .filter((td) => getComputedStyle(td).display !== 'none');
    return {
      headers: ths.length,
      cells: firstRowTds.length,
      first: ths[0]?.textContent?.trim(),
      last: ths[ths.length - 1]?.textContent?.trim(),
    };
  })).toMatchObject({ headers: 7, cells: 7 });
  await page.locator('#option-chain-modal [data-chain-view="positioning"]').click();
  await table.locator('.oc-ledger-row td.ltp.ce button').first().click();
  await expect(page.locator('#pt-quick-popover')).toBeVisible();
  await page.locator('#pt-quick-popover .pt-qp-close').click();
  // Modal Escape handling is a keydown listener on the modal element, so
  // focus must be inside the workspace — the quick-order popover lives
  // outside the modal DOM and leaves focus on <body> after closing.
  await page.locator('#option-chain-modal .oc-modal-panel').focus();
  await page.keyboard.press('Escape');
  await expect(modal).not.toHaveClass(/open/);
  await expect(table).toBeHidden();
});

test('Currency Market snapshot shows live chain and marks session capital flow unavailable', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await page.route('**/api/currency/quote?**', route => route.fulfill({
    json: { provider: 'TEST', symbol: 'USDINR', quote: {
      LTP: 83.421, Change: 0.036, PctChange: 0.04, LotSize: 1000,
    } },
  }));
  await page.route('**/api/currency/option-chain?**', route => route.fulfill({
    json: { provider: 'TEST', symbol: 'USDINR', chain: {
      spot: 83.421, expiry: '31-Dec-2099', expiries: ['31-Dec-2099'],
      rows: [83.25, 83.5, 83.75].map(strike => ({
        strike,
        call: { ltp: 0.35, change: 0.01, oi: 1000, volume: 120 },
        put: { ltp: 0.4, change: -0.01, oi: 900, volume: 100 },
      })),
    } },
  }));
  await openDashboard(page);
  await page.evaluate(() => window.parseAndRender(JSON.stringify({
    symbol:'NIFTY', expiry:'31-DEC-2099', spot:24800, atm:24800,
    chain:[{strike:24800, ceLTP:10, peLTP:20}],
    greeks:[], lastUpdated:new Date().toISOString(),
  })));
  await page.evaluate(() => { window.AppState.wsState = window._data; });
  await page.evaluate(() => window.setDashboardInstrumentMode('currency'));
  await expect(page.locator('#topbar-spot')).toContainText('83.42');
  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('.market-segment-nav [data-market-key="snapshot"]').click();
  await expect(page.locator('#chain-summary-card')).toContainText('Option Snapshot');
  const capitalFlow = page.locator('#chain-summary-card .capital-flow-snap');
  await expect(capitalFlow).toContainText('Capital Flow');
  await expect(capitalFlow).toContainText('Unavailable');
  await expect(capitalFlow.locator('.oi-snap-head-net'))
    .toHaveAttribute('title', /OI change since previous option-chain refresh × LTP/);

  // Equity ticks continue arriving on the shared transport while CDS data
  // is polled separately. They must not repaint currency chain or flow cards.
  await page.evaluate(() => {
    window.AppState.wsState = {
      symbol:'NIFTY', expiry:'31-DEC-2099', spot:24800, atm:24800,
      chain:[{strike:24800, ceOI:999999, peOI:888888, ceLTP:123, peLTP:456}],
      greeks:[], oiVelocity:[],
    };
    app.data.lastRenderedSymbol = 'NIFTY';
    app.data.scheduleRender();
  });
  await expect(page.locator('#topbar-spot')).toContainText('83.42');
  await expect(capitalFlow.locator('.oi-snap-head-net'))
    .toHaveAttribute('title', /OI change since previous option-chain refresh × LTP/);

  await page.locator('#chain-summary-card .oi-snap-center-actions button[aria-label="Open the full Option Chain"]').click();
  const ledger = page.locator('#option-chain-table');
  await expect(ledger).toBeVisible();
  await expect(ledger.getByRole('columnheader', { name: /Capital Flow.*since update/ })).toBeVisible();
  await expect(ledger.locator('.oc-ledger-row').first().locator('td').nth(9)).toContainText('—');
  await expect(ledger.locator('[data-strike="83.5"]')).toBeVisible();
  await expect(ledger.locator('[data-strike="24800"]')).toHaveCount(0);
});

test('Simulator GEX switches between live baseline and scenario-adjusted modes', async ({ page }) => {
  await openDashboard(page);
  const scope = page.locator('#sim-gex-scope');
  await expect(scope).toHaveText('(Live Baseline)');
  await page.locator('#sim-iv-slider').evaluate((slider) => {
    slider.value = String(Number(slider.value) + Number(slider.step || 1));
    slider.dispatchEvent(new Event('input', { bubbles:true }));
  });
  await expect(scope).toHaveText('(Scenario-Adjusted)');
  // The simulator disclosure starts collapsed in the production layout;
  // exercise the same public action used by its Reset to Live button.
  await page.evaluate(() => window.resetScenario());
  await expect(scope).toHaveText('(Live Baseline)');
  await expect(page.locator('#sim-gex-title')).toHaveText('Live Net GEX Profile ($B)');
});

test('compact dashboard keeps primary navigation within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openDashboard(page);
  await expect(page.locator('#sec-nav-bar')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
});

test('narrow dashboard starts rail disclosures collapsed', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 700 });
  await openDashboard(page);
  await expect(page.locator('#rail-tools-menu')).not.toHaveAttribute('open', '');
  const navHeight = await page.locator('#sec-nav-bar').evaluate(el => el.getBoundingClientRect().height);
  expect(navHeight).toBeLessThan(150);
});

test('clicking a commodity world benchmark pill opens its live USD Price Chart', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await page.route('**/api/commodities/quote**', route => route.fulfill({
    json: { provider: 'TEST', symbol: 'CRUDEOIL', quote: { LTP: 7200, Change: 50, PctChange: 0.7, Expiry: '19-DEC-2099', Expiries: ['19-DEC-2099'], LotSize: 100 } },
  }));
  await page.route('**/api/commodities/option-chain**', route => route.fulfill({
    json: { provider: 'TEST', symbol: 'CRUDEOIL', expiry: '19DEC2099', expiries: ['19DEC2099'], chain: { rows: [], spot: 7200 }, analysis: {} },
  }));
  await page.route('**/api/commodities/benchmarks**', route => route.fulfill({
    json: {
      benchmarks: {
        WTI: { price: 87.65, change: 1.33, change_pct: 1.54, feed: 'TradingView Chart', source: 'TVC:USOIL', as_of: new Date().toISOString() },
        BRENT: { price: 95.85, change: 1.08, change_pct: 1.14, feed: 'TradingView Chart', source: 'TVC:UKOIL', as_of: new Date().toISOString() },
        NATGAS: { price: 3.175, change: -0.015, change_pct: -0.47, feed: 'TradingView Chart', source: 'OANDA:NATGASUSD', as_of: new Date().toISOString() },
        GOLD: { price: 3756.63, change: 92.68, change_pct: 2.53, feed: 'TradingView Chart', source: 'TVC:GOLD', as_of: new Date().toISOString() },
        SILVER: { price: 46.44, change: 1.88, change_pct: 4.22, feed: 'TradingView Chart', source: 'TVC:SILVER', as_of: new Date().toISOString() },
      },
    },
  }));
  await page.route('**/api/history?**', route => {
    const now = Date.now();
    return route.fulfill({
      json: [
        { t: now - 300000, o: 87.4, h: 87.7, l: 87.3, c: 87.5, v: 100 },
        { t: now - 60000, o: 87.5, h: 87.8, l: 87.4, c: 87.65, v: 120 },
      ],
    });
  });

  await openDashboard(page);
  await page.evaluate(() => window.setDashboardInstrumentMode('commodity'));
  const wtiPill = page.locator('#commodity-benchmark-ticker [data-benchmark="WTI"]');
  await expect(wtiPill).toContainText('$87.65');
  await expect(page.locator('#commodity-benchmark-ticker [data-benchmark="NATGAS"]')).toContainText('$3.175');
  await expect(page.locator('#commodity-benchmark-ticker [data-benchmark="GOLD"]')).toContainText('$3,756.63');
  await expect(page.locator('#commodity-benchmark-ticker [data-benchmark="SILVER"]')).toContainText('$46.44');
  const tickerLayout = await page.evaluate(() => {
    const lot = document.querySelector('.commodity-topbar-lot');
    const pills = Array.from(document.querySelectorAll('#commodity-benchmark-ticker [data-benchmark]'));
    if (!lot || !pills.length) return { overlaps: true, rows: 99 };
    const lr = lot.getBoundingClientRect();
    const overlaps = pills.some((pill) => {
      const pr = pill.getBoundingClientRect();
      return lr.left < pr.right && lr.right > pr.left && lr.top < pr.bottom && lr.bottom > pr.top;
    });
    const rows = new Set(pills.map((pill) => Math.round(pill.getBoundingClientRect().top))).size;
    return { overlaps, rows };
  });
  expect(tickerLayout.overlaps).toBe(false);
  expect(tickerLayout.rows).toBeLessThanOrEqual(2);

  await wtiPill.click();
  const modal = page.locator('#price-chart-modal');
  await expect(modal).toHaveClass(/open/);
  await expect(modal.locator('.oc-modal-title')).toContainText('WTI Crude Oil (USD)');
  await expect(modal.locator('#price-chart-context-grid')).toContainText('$87.65');

  await modal.locator('.benchmark-switch-btn', { hasText: 'Gold' }).click();
  await expect(modal.locator('.oc-modal-title')).toContainText('Gold (USD)');
  await expect(modal.locator('#price-chart-context-grid')).toContainText('$3,756.63');

  await modal.locator('.benchmark-switch-btn', { hasText: 'Silver' }).click();
  await expect(modal.locator('.oc-modal-title')).toContainText('Silver (USD)');
  await expect(modal.locator('#price-chart-context-grid')).toContainText('$46.44');

  await modal.locator('.benchmark-switch-btn', { hasText: 'Natural Gas' }).click();
  await expect(modal.locator('.oc-modal-title')).toContainText('Natural Gas (USD)');
  await expect(modal.locator('#price-chart-context-grid')).toContainText('$3.175');

  const rangeSelect = modal.locator('#pc-range-select');
  for (const tf of ['3m', '30m', '2h', '4h']) {
    await expect(rangeSelect.locator(`option[value="${tf}"]`)).toHaveCount(1);
    await rangeSelect.selectOption(tf);
    await expect(rangeSelect).toHaveValue(tf);
  }

  const drawRail = modal.locator('#pc-draw-rail');
  await expect(drawRail).toBeVisible();
  await drawRail.locator('[data-tool="crosshair"]').click();
  const canvas = modal.locator('#price-chart-canvas');
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  await page.evaluate(() => {
    const ctx = document.getElementById('price-chart-canvas').getContext('2d');
    const orig = ctx.fillText.bind(ctx);
    window.__chartHoverTexts = [];
    ctx.fillText = function(text, ...rest) {
      window.__chartHoverTexts.push(String(text));
      return orig(text, ...rest);
    };
  });
  await page.mouse.move(box.x + Math.round(box.width * 0.45), box.y + Math.round(box.height * 0.4));
  await expect.poll(() => page.evaluate(() => window.__chartHoverTexts.length)).toBeGreaterThan(0);
  const hoverTexts = await page.evaluate(() => window.__chartHoverTexts);
  expect(hoverTexts.some((txt) => /Invalid Date/i.test(txt))).toBe(false);
  const rightGapPx = await page.evaluate(() => {
    const chart = window.priceChart;
    const rc = chart?._lastRenderCtx;
    const series = chart?._lastRenderedSeries;
    if (!rc || !series?.length || typeof rc.xScale !== 'function') return -1;
    const lastX = rc.xScale(series[series.length - 1].t);
    return (rc.PAD.l + rc.PW) - lastX;
  });
  expect(rightGapPx).toBeGreaterThan(8);

  await drawRail.locator('[data-tool="hline"]').click();
  await canvas.click({ position: { x: Math.round(box.width * 0.5), y: Math.round(box.height * 0.45) } });
  const drawingCountAfterAdd = await page.evaluate(() => (
    typeof window.priceChart?._getDrawings === 'function' ? window.priceChart._getDrawings().length : 0
  ));
  expect(drawingCountAfterAdd).toBe(1);
  const firstDrawingType = await page.evaluate(() => (
    window.priceChart?._getDrawings?.()[0]?.type || null
  ));
  expect(firstDrawingType).toBe('hline');
  await drawRail.locator('#pc-draw-clear').click();
  const drawingCountAfterClear = await page.evaluate(() => (
    typeof window.priceChart?._getDrawings === 'function' ? window.priceChart._getDrawings().length : -1
  ));
  expect(drawingCountAfterClear).toBe(0);

  await modal.locator('.pc-type-btn[data-type="candle"]').click();
  await rangeSelect.selectOption('1m');
  await expect(rangeSelect).toHaveValue('1m');
  await expect.poll(() => page.evaluate(() => window.priceChart?._lastRenderedSeries?.length || 0)).toBeGreaterThan(0);
  await expect(modal.locator('#pc-candle-timer')).toHaveText(/⏳\s+\d{2}:\d{2}/);
  await expect(modal.locator('#pc-ohlc-v')).toHaveText(/1[02]0/);
  await expect(modal.locator('#pc-ohlc-vwap')).toHaveText(/^\d+(?:\.\d+)?$/);
  await expect(modal.locator('#pc-vwap-footnote')).toContainText('VWAP (OHLCV est.)');
  await modal.locator('#pc-vwap-quick').click();
  await expect(modal.locator('#pc-ohlc-vwap')).toHaveText('—');
  await modal.locator('#pc-vwap-quick').click();
  await expect(modal.locator('#pc-ohlc-vwap')).toHaveText(/^\d+(?:\.\d+)?$/);
  const initialCount = await page.evaluate(() => window.priceChart._lastRenderedSeries.length);
  await page.evaluate(() => {
    const chart = window.priceChart;
    const series = chart._lastRenderedSeries;
    const lastT = series[series.length - 1].t;
    const ctx = chart._getContext();
    window.__testNextCandleBaseT = lastT;
    chart.addTick(6.25, lastT + 60000, null, ctx);
  });
  await expect.poll(() => page.evaluate(() => window.priceChart._lastRenderedSeries.length)).toBe(initialCount + 1);
  const highBounds = await page.evaluate(() => ({
    y0: window.priceChart._lastRenderCtx.y0,
    y1: window.priceChart._lastRenderCtx.y1,
  }));
  expect(highBounds.y1).toBeGreaterThan(6.25);

  await page.evaluate(() => {
    const chart = window.priceChart;
    const ctx = chart._getContext();
    chart.addTick(1.25, window.__testNextCandleBaseT + 120000, null, ctx);
  });
  await expect.poll(() => page.evaluate(() => window.priceChart._lastRenderedSeries.length)).toBe(initialCount + 2);
  const lowBounds = await page.evaluate(() => ({
    y0: window.priceChart._lastRenderCtx.y0,
    y1: window.priceChart._lastRenderCtx.y1,
  }));
  expect(lowBounds.y0).toBeLessThan(1.25);
  expect(lowBounds.y1).toBeGreaterThan(6.25);

  await page.keyboard.press('Escape');
  await expect(modal).not.toHaveClass(/open/);
});

test('Active Signals is always expanded with Observed right-aligned in header', async ({ page }) => {
  await openDashboard(page);
  await page.evaluate(() => {
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24800, atm: 24800,
      chain: [{ strike: 24800, ceLTP: 100, peLTP: 120 }],
      greeks: [], lastUpdated: new Date().toISOString(),
      signals: [
        { id: 's1', text: 'PE writing at 24800', severity: 'ok' },
        { id: 's2', text: 'Call unwinding near ATM', severity: 'info' },
      ],
      decision: {
        bias: 'BULLISH', confidence: 72,
        activeSignals: [
          { id: 's1', text: 'PE writing at 24800', severity: 'ok' },
          { id: 's2', text: 'Call unwinding near ATM', severity: 'info' },
        ],
        signalFreshness: 'LIVE',
        signalObservedAt: new Date('2026-12-06T23:16:49+05:30').toISOString(),
      },
    }));
  });
  const card = page.locator('#decision-detail-card');
  await expect(card).toBeVisible();
  expect(await card.evaluate((el) => el.tagName)).toBe('SECTION');
  await expect(card).not.toContainText('agreement across classified strike observations');
  await expect(card.locator('.dd-col-title')).toContainText('Active Signals · 2 observations · LIVE');
  await expect(card.locator('.dd-col-title')).toContainText('Observed');
  await expect(card.locator('.dd-sig-list')).toBeVisible();
  const headerPos = await card.locator('.dd-col-title > span').evaluateAll((spans) => ({
    leftBox: spans[0].getBoundingClientRect(),
    rightBox: spans[1].getBoundingClientRect(),
  }));
  expect(headerPos.rightBox.left).toBeGreaterThanOrEqual(headerPos.leftBox.right - 2);
  expect(Math.abs(headerPos.rightBox.top - headerPos.leftBox.top)).toBeLessThan(8);
});

test('page refresh preserves active workspace, ledger view, open modal, and equity selection', async ({ page }) => {
  await page.routeWebSocket('**/ws*', (ws) => {
    const requestedSym = new URL(ws.url()).searchParams.get('symbol') || 'NIFTY';
    ws.send(JSON.stringify({
      type: 'full', version: 'v1',
      payload: {
        symbol: requestedSym, expiry: '31-DEC-2099', futuresExpiry: 'NEXT',
        spot: 52100, atm: 52100,
        chain: [{ strike: 52100, atm: true, ceLTP: 210, peLTP: 195 }],
        greeks: [{ strike: 52100, cDelta: 0.52, pDelta: -0.48, netGEX: 12 }],
        lastUpdated: new Date().toISOString(),
      },
    }));
  });
  await openDashboard(page);
  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('.market-segment-nav [data-market-key="pulse"]').click();
  await page.evaluate(() => {
    window.switchActiveIndex('BANKNIFTY');
    window.setFuturesExpiry('NEXT');
    window.openOptionChainModal();
    window.setOptionChainLedgerView('depth');
  });
  await expect(page.locator('#option-chain-modal')).toHaveClass(/open/);
  await expect(page.locator('#option-chain-modal .option-chain-view-toggle[data-chain-view="depth"]')).toHaveClass(/active/);

  await page.reload();
  await expect(page.locator('#option-chain-modal')).toHaveClass(/open/);
  await expect(page.locator('#option-chain-modal .option-chain-view-toggle[data-chain-view="depth"]')).toHaveClass(/active/);
  const state = await page.evaluate(() => ({
    dest: document.body.dataset.dashboardDestination,
    seg: (window.app || app)?.ui?.marketSegment,
    view: (window.app || app)?.chain?.chainLedgerView,
    wsUrl: window._wsUrl,
  }));
  expect(state.dest).toBe('market');
  expect(state.seg).toBe('pulse');
  expect(state.view).toBe('depth');
  expect(state.wsUrl).toContain('symbol=BANKNIFTY');
  expect(state.wsUrl).toContain('futuresExpiry=NEXT');
});

test('commodity strategy and active signals remain visible across quote and chain polls', async ({ page }) => {
  await page.routeWebSocket('**/ws*', (ws) => {
    ws.send(JSON.stringify({
      type: 'full',
      version: 'v1',
      payload: {
        symbol: 'NIFTY', expiry: '31-DEC-2099', futuresExpiry: 'NEAR',
        spot: 24800, atm: 24800,
        chain: [{ strike: 24800, atm: true, ceLTP: 120, peLTP: 115 }],
        greeks: [{ strike: 24800, cDelta: 0.5, pDelta: -0.5, netGEX: 5 }],
        lastUpdated: new Date().toISOString(),
      },
    }));
  });
  await page.route('**/api/commodities/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/commodities/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL', 'NATURALGAS', 'GOLD'] } });
    }
    if (url.includes('/api/commodities/futures-expiries')) {
      return route.fulfill({ json: { contracts: [{ which: 'NEAR', expiry: '20-Jul-2026' }] } });
    }
    if (url.includes('/api/commodities/quote')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          quote: {
            Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
            LTP: 6012, Change: 45, PctChange: 0.75, LotSize: 100,
            Expiry: '20-Jul-2026', Open: 5980, High: 6030, Low: 5960,
            Volume: 12000, OI: 8400, FiveMinute: { available: false },
          },
        },
      });
    }
    if (url.includes('/api/commodities/option-chain')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: 'CRUDEOIL',
          expiry: '20JUL2026',
          expiries: ['20JUL2026'],
          chain: {
            symbol: 'CRUDEOIL',
            expiry: '20JUL2026',
            spot: 6012,
            atm_strike: 6000,
            strike_step: 50,
            lot_size: 100,
            rows: [
              { strike: 5950, type: 'CE', oi: 200, oi_change: -20, ltp: 95, net_change: 8, volume: 40 },
              { strike: 5950, type: 'PE', oi: 900, oi_change: 150, ltp: 32, net_change: -6, volume: 120 },
              { strike: 6000, type: 'CE', oi: 800, oi_change: 50, ltp: 62, net_change: -4, volume: 200 },
              { strike: 6000, type: 'PE', oi: 1100, oi_change: 220, ltp: 60, net_change: -7.5, volume: 250 },
            ],
            strategies: [
              {
                name: 'Bull Call Spread',
                grade: 'A',
                rationale: 'Defined-risk bullish spread.',
                legs: [
                  { action: 'BUY', strike: 6000, type: 'CE', lots: 1, ltp: 62 },
                  { action: 'SELL', strike: 6050, type: 'CE', lots: 1, ltp: 38 },
                ],
                netCredit: -24,
              },
            ],
            suggested_strategy: 'Bull Call Spread',
            auto_strategy: {
              name: 'Bull Call Spread',
              legs: [
                { action: 'BUY', strike: 6000, type: 'CE', lots: 1, ltp: 62 },
                { action: 'SELL', strike: 6050, type: 'CE', lots: 1, ltp: 38 },
              ],
              netPremium: -24,
            },
            active_signals: [
              { id: 'regime:long build-up', text: 'Futures regime: Long Build-up', severity: 'ok' },
              { id: 'strike:6000:pe:writing buildup', text: 'Strike 6000 PE writing (Writing BuildUp)', severity: 'ok' },
            ],
          },
          analysis: {
            verdict: 'BULLISH',
            bias_strength: 'MODERATE',
            confidence: 74,
            put_call_oi_ratio: 1.4,
            active_signals: [
              { id: 'regime:long build-up', text: 'Futures regime: Long Build-up', severity: 'ok' },
              { id: 'strike:6000:pe:writing buildup', text: 'Strike 6000 PE writing (Writing BuildUp)', severity: 'ok' },
            ],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('commodity');
  });

  const detailCard = page.locator('#decision-detail-card');
  const strategyDock = page.locator('#decision-strategy-dock');
  const activeSignals = detailCard.locator('.dd-sig-list');
  await expect(strategyDock.locator('.dd-strategy-summary')).toHaveCount(0);
  await expect(strategyDock.locator('.glance-chip').first()).toBeVisible();
  await expect(activeSignals).toBeVisible();
  await expect(activeSignals).toContainText('Futures regime: Long Build-up');

  // Drive live quote ticks and explicit quote/chain refresh cycles rather than
  // sleeping on fixed timers to verify persistence across updates.
  await page.evaluate(async () => {
    window.commodityPrices.applyLiveQuote({
      symbol: 'CRUDEOIL',
      quote: {
        Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
        LTP: 6018, Change: 51, PctChange: 0.85, LotSize: 100, Expiry: '20-Jul-2026',
      },
    });
    await window.commodityPrices._refreshQuote('CRUDEOIL');
    await window.commodityPrices._refreshOptionChain('CRUDEOIL');
  });
  await expect(page.locator('#commodity-price-ltp')).toContainText('6,018');
  await expect(strategyDock.locator('.dd-strategy-summary')).toHaveCount(0);
  await expect(strategyDock.locator('.glance-chip').first()).toBeVisible();
  await expect(activeSignals).toBeVisible();

  await page.evaluate(() => window.secJump('strategy-simulator-card'));
  const simCard = page.locator('#strategy-simulator-card');
  const secStrats = page.locator('#sec-strats');
  await expect(page.locator('body')).toHaveAttribute('data-dashboard-destination', 'analytics');
  await expect(simCard).toBeVisible();
  await expect(simCard).toHaveAttribute('open', '');
  await expect(secStrats).toBeVisible();
  await expect(page.locator('#dashboard .commodity-news')).toBeHidden();
  await page.evaluate(async () => {
    window.commodityPrices.applyLiveQuote({
      symbol: 'CRUDEOIL',
      quote: {
        Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
        LTP: 6021, Change: 54, PctChange: 0.9, LotSize: 100, Expiry: '20-Jul-2026',
      },
    });
    await window.commodityPrices._refreshOptionChain('CRUDEOIL');
  });
  await expect(simCard).toHaveAttribute('open', '');
  await expect(secStrats).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-dashboard-destination', 'home');
  await expect(simCard).toBeHidden();
  await expect(secStrats).toBeHidden();
  await expect(activeSignals).toBeVisible();
  await expect(strategyDock.locator('.dd-strategy-summary')).toHaveCount(0);
  await expect(page.locator('#dashboard .commodity-news')).toBeVisible();
  await page.evaluate(() => window.setDashboardInstrumentMode('equity'));
  await expect(page.locator('#dashboard .commodity-news')).toBeVisible();
  await expect(page.locator('#commodity-inventory-outlook')).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test('commodity option chain chart opens option contract instead of futures across live quotes', async ({ page }) => {
  const historyRequests = [];
  await page.routeWebSocket('**/ws*', () => {});
  await page.route('**/api/history**', async (route) => {
    historyRequests.push(route.request().url());
    return route.fulfill({ json: [] });
  });
  await page.route('**/api/commodities/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/commodities/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL'] } });
    }
    if (url.includes('/api/commodities/futures-expiries')) {
      return route.fulfill({ json: { contracts: [{ which: 'NEAR', expiry: '20-Jul-2026' }] } });
    }
    if (url.includes('/api/commodities/quote')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          quote: {
            Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
            LTP: 6012, Change: 45, PctChange: 0.75, LotSize: 100,
            Expiry: '20-Jul-2026', Open: 5980, High: 6030, Low: 5960,
            Volume: 12000, OI: 8400, FiveMinute: { available: false },
          },
        },
      });
    }
    if (url.includes('/api/commodities/option-chain')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: 'CRUDEOIL',
          expiry: '20JUL2026',
          expiries: ['20JUL2026'],
          chain: {
            symbol: 'CRUDEOIL',
            expiry: '20JUL2026',
            spot: 6012,
            atm_strike: 6000,
            strike_step: 50,
            lot_size: 100,
            rows: [
              { strike: 6000, type: 'CE', oi: 800, oi_change: 50, ltp: 62, net_change: 4, pct_change: 6.9, volume: 200 },
              { strike: 6000, type: 'PE', oi: 1100, oi_change: 220, ltp: 58, net_change: -3, pct_change: -4.9, volume: 250 },
            ],
          },
          analysis: { verdict: 'BULLISH', bias_strength: 'MODERATE', confidence: 74, put_call_oi_ratio: 1.38 },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('commodity');
  });
  await page.locator('button[data-primary-nav="market"]').click();
  await page.locator('#chain-summary-card button', { hasText: 'Option Chain' }).click();
  const chainModal = page.locator('#option-chain-modal');
  await expect(chainModal).toHaveClass(/open/);
  const ceQuickBtn = chainModal.locator('td.ltp.ce button.pt-ltp-click').first();
  await expect(ceQuickBtn).toBeVisible();
  await ceQuickBtn.click();
  const quickPopover = page.locator('#pt-quick-popover');
  await expect(quickPopover).toBeVisible();
  await expect(quickPopover).toContainText('CRUDEOIL 6,000.00 CE');
  await expect(quickPopover).toContainText('Lot size: 100 units');
  await quickPopover.locator('.pt-qp-close').click();
  await expect(quickPopover).toBeHidden();

  const ceChartBtn = chainModal.locator('td.ltp.ce .oc-ltp-chart-btn').first();
  await expect(ceChartBtn).toBeVisible();
  await ceChartBtn.click();

  const chartModal = page.locator('#price-chart-modal');
  await expect(chartModal).toHaveClass(/open/);
  await expect(chartModal.locator('.oc-modal-title')).toContainText('CRUDEOIL 6,000 CE · 20JUL2026');
  await expect(chartModal.locator('#price-chart-context-grid')).toContainText('Option Contract');

  // Fire live futures quote ticks and invoke a REST quote cycle deterministically:
  // the chart must remain scoped to CRUDEOIL 6000 CE (OPT), never MCX_FUT.
  await page.evaluate(async () => {
    window.commodityPrices.applyLiveQuote({
      symbol: 'CRUDEOIL',
      quote: {
        Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
        LTP: 6025, Change: 58, PctChange: 0.97, LotSize: 100, Expiry: '20-Jul-2026',
      },
    });
    await window.commodityPrices._refreshQuote('CRUDEOIL');
  });
  await expect.poll(async () => page.evaluate(() => window.priceChart._getContext())).toMatchObject({
    instrument: 'OPT',
    strike: 6000,
    optType: 'CE',
  });
  const ctxAfterQuote = await page.evaluate(() => window.priceChart._getContext());
  expect(ctxAfterQuote.instrument).toBe('OPT');
  expect(ctxAfterQuote.strike).toBe(6000);
  expect(ctxAfterQuote.optType).toBe('CE');
  await expect(chartModal.locator('#price-chart-context-grid')).toContainText('Option Contract');
  expect(historyRequests.some((u) => u.includes('instrument=OPT') && u.includes('strike=6000') && u.includes('optType=CE'))).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('commodity supports Price Chart quick order, Order Entry, and Decision Strategy execution like equity', async ({ page }) => {
  const sentOrders = [];
  await page.routeWebSocket('**/ws*', (ws) => {
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'place_order') sentOrders.push(msg.payload);
      } catch (_) {}
    });
  });
  await page.route('**/api/history**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/commodities/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/commodities/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL'] } });
    }
    if (url.includes('/api/commodities/futures-expiries')) {
      return route.fulfill({ json: { contracts: [{ which: 'NEAR', expiry: '20-Jul-2026' }] } });
    }
    if (url.includes('/api/commodities/quote')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          quote: {
            Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
            LTP: 6012, Change: 45, PctChange: 0.75, LotSize: 100,
            Expiry: '20-Jul-2026', Open: 5980, High: 6030, Low: 5960,
            Volume: 12000, OI: 8400, FiveMinute: { available: false },
          },
        },
      });
    }
    if (url.includes('/api/commodities/option-chain')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: 'CRUDEOIL',
          expiry: '20JUL2026',
          expiries: ['20JUL2026'],
          chain: {
            symbol: 'CRUDEOIL',
            expiry: '20JUL2026',
            spot: 6012,
            atm_strike: 6000,
            strike_step: 50,
            lot_size: 100,
            rows: [
              { strike: 5950, type: 'CE', oi: 500, ltp: 95, net_change: 6, pct_change: 6.7, volume: 120 },
              { strike: 5950, type: 'PE', oi: 900, ltp: 34, net_change: -4, pct_change: -10.5, volume: 180 },
              { strike: 6000, type: 'CE', oi: 800, ltp: 62, net_change: 4, pct_change: 6.9, volume: 200 },
              { strike: 6000, type: 'PE', oi: 1100, ltp: 58, net_change: -3, pct_change: -4.9, volume: 250 },
              { strike: 6050, type: 'CE', oi: 1200, ltp: 36, net_change: -2, pct_change: -5.3, volume: 190 },
              { strike: 6050, type: 'PE', oi: 450, ltp: 90, net_change: -5, pct_change: -5.2, volume: 90 },
            ],
            strategies: [
              {
                name: 'Bull Call Spread',
                grade: 'A',
                rationale: 'Buy 6000 CE / Sell 6050 CE.',
                legs: [
                  { action: 'BUY', strike: 6000, type: 'CE', lots: 1, ltp: 62, expiry: '20JUL2026' },
                  { action: 'SELL', strike: 6050, type: 'CE', lots: 1, ltp: 36, expiry: '20JUL2026' },
                ],
                netCredit: -26,
              },
            ],
            suggested_strategy: 'Bull Call Spread',
            auto_strategy: {
              name: 'Bull Call Spread',
              expiry: '20JUL2026',
              legs: [
                { action: 'BUY', strike: 6000, type: 'CE', lots: 1, ltp: 62, expiry: '20JUL2026' },
                { action: 'SELL', strike: 6050, type: 'CE', lots: 1, ltp: 36, expiry: '20JUL2026' },
              ],
            },
          },
          analysis: {
            verdict: 'BULLISH',
            bias_strength: 'MODERATE',
            confidence: 74,
            put_call_oi_ratio: 1.38,
            call_oi_wall: 6050,
            put_oi_wall: 6000,
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('commodity');
  });
  await expect.poll(() => page.evaluate(() => window.commodityPrices?.latestChainPayload?.symbol)).toBe('CRUDEOIL');

  // 1. Price Chart modal shows plain Buy / Sell links for commodities and opens Order Entry for CRUDEOIL 6000 CE
  await page.locator('#verdict-mini-chart').click();
  const chartModal = page.locator('#price-chart-modal');
  await expect(chartModal).toHaveClass(/open/);
  const pcOrderPanel = page.locator('#pc-order-panel');
  await expect(pcOrderPanel).toBeVisible();
  await expect(pcOrderPanel.locator('#pc-order-buy')).toHaveText('Buy');
  await expect(pcOrderPanel.locator('#pc-order-sell')).toHaveText('Sell');
  await pcOrderPanel.locator('#pc-order-buy').click();
  const orderPanelFromChart = page.locator('#pt-order-panel');
  await expect(orderPanelFromChart).toHaveClass(/open/);
  await expect(page.locator('#pt-symbol')).toHaveValue('CRUDEOIL');
  await expect(page.locator('#pt-strike')).toHaveValue('6000');
  await page.locator('#pt-submit-btn').click();
  await expect.poll(() => sentOrders.length).toBe(1);
  expect(sentOrders[0]).toMatchObject({
    symbol: 'CRUDEOIL',
    instrument_type: 'CE',
    expiry: '20JUL2026',
    strike: 6000,
    side: 'BUY',
    qty_lots: 1,
  });
  await page.locator('#pt-order-panel .pt-close').click();
  await page.locator('#price-chart-modal .oc-modal-back').click();
  await expect(chartModal).not.toHaveClass(/open/);

  // 2. Order Entry opens in Commodities mode with CRUDEOIL selected and EQ disabled
  await page.locator('button[data-primary-nav="trade"]').evaluate((button) => button.click());
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await page.locator('#trade-context-actions #pt-order-toggle-btn').click();
  const orderPanel = page.locator('#pt-order-panel');
  await expect(orderPanel).toHaveClass(/open/);
  await expect(page.locator('#pt-symbol')).toHaveValue('CRUDEOIL');
  await expect(page.locator('#pt-asset-toggle [data-value="EQ"]')).toBeDisabled();
  await page.locator('#pt-order-panel .pt-close').click();
  await page.locator('#pt-portfolio-panel .oc-modal-back').click();
  // 3. Risk-plan completion lives in Trade, and Analytics Simulator keeps Engine Pick execution
  await page.locator('button[data-primary-nav="trade"]').evaluate((button) => button.click());
  await page.locator('.decision-risk-plan-example-btn').click();
  await expect(page.locator('.verdict-tradeability')).toContainText('PAPER READY');
  await page.locator('button[data-primary-nav="analytics"]').evaluate((button) => button.click());
  await page.locator('.analytics-research-nav [data-segment-key="advanced"]').evaluate((button) => button.click());
  const simCard = page.locator('#strategy-simulator-card');
  await expect(simCard).toBeVisible();
  await expect(simCard).toHaveAttribute('open', '');
  const execPickBtn = page.locator('#strat-legs-row button', { hasText: 'Execute Engine Pick' });
  await expect(execPickBtn).toBeEnabled();
  await execPickBtn.click();
  await expect.poll(() => sentOrders.length).toBe(3);
  expect(sentOrders.slice(1).map((o) => [o.symbol, o.strike, o.side])).toEqual([
    ['CRUDEOIL', 6000, 'BUY'],
    ['CRUDEOIL', 6050, 'SELL'],
  ]);
  expect(pageErrors).toEqual([]);
});

test('commodity Order Entry syncs filter tab, MCX expiries, and lot size when switching from NIFTY to NATURALGAS', async ({ page }) => {
  await page.routeWebSocket('**/ws*', () => {});
  await page.route('**/api/history**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/lot-sizes**', (route) => route.fulfill({
    json: { NIFTY: 65, CRUDEOIL: 100, NATURALGAS: 1250 },
  }));
  await page.route('**/api/commodities/**', async (route) => {
    const url = new URL(route.request().url());
    const sym = (url.searchParams.get('symbol') || 'CRUDEOIL').toUpperCase();
    if (url.pathname.endsWith('/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL', 'NATURALGAS'] } });
    }
    if (url.pathname.endsWith('/futures-expiries')) {
      const expiry = sym === 'NATURALGAS' ? '28-Dec-2026' : '20-Jul-2026';
      return route.fulfill({ json: { contracts: [{ which: 'NEAR', expiry }] } });
    }
    if (url.pathname.endsWith('/quote')) {
      const isNg = sym === 'NATURALGAS';
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          quote: {
            Underlying: sym,
            Contract: isNg ? 'NATURALGAS28DEC26FUT' : 'CRUDEOIL20JUL26FUT',
            LTP: isNg ? 295.4 : 6012,
            Change: isNg ? 4.2 : 45,
            PctChange: isNg ? 1.44 : 0.75,
            LotSize: isNg ? 1250 : 100,
            Expiry: isNg ? '28-Dec-2026' : '20-Jul-2026',
            Open: isNg ? 291 : 5980,
            High: isNg ? 297 : 6030,
            Low: isNg ? 290 : 5960,
            Volume: 12000,
            OI: 8400,
            FiveMinute: { available: false },
          },
        },
      });
    }
    if (url.pathname.endsWith('/option-chain')) {
      const isNg = sym === 'NATURALGAS';
      const expiry = isNg ? '22DEC2026' : '20JUL2026';
      const atm = isNg ? 295 : 6000;
      const step = isNg ? 5 : 50;
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: sym,
          expiry,
          expiries: [expiry],
          chain: {
            symbol: sym,
            expiry,
            spot: isNg ? 295.4 : 6012,
            atm_strike: atm,
            strike_step: step,
            lot_size: isNg ? 1250 : 100,
            rows: [
              { strike: atm, type: 'CE', oi: 800, ltp: isNg ? 14.5 : 62, net_change: 2, pct_change: 4.1, volume: 200 },
              { strike: atm, type: 'PE', oi: 900, ltp: isNg ? 13.8 : 58, net_change: -1.5, pct_change: -3.2, volume: 220 },
            ],
          },
          analysis: { verdict: 'BULLISH', bias_strength: 'MODERATE', confidence: 70 },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 24800,
      atm: 24800,
      expiries: ['31-DEC-2099'],
      chain: [{ strike: 24800, ceLTP: 120, peLTP: 110 }],
      greeks: [],
      lastUpdated: new Date().toISOString(),
    }));
  });

  await page.locator('button[data-primary-nav="trade"]').evaluate((button) => button.click());
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await page.locator('#trade-context-actions #pt-order-toggle-btn').click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);

  // Starts on Equity / NIFTY with NIFTY lot size (65)
  await expect(page.locator('#pt-symbol-filters [data-symbol-filter="equity"]')).toHaveClass(/active/);
  await expect(page.locator('#pt-symbol')).toHaveValue('NIFTY');
  await expect(page.locator('#pt-qty')).toHaveValue('65');
  await expect(page.locator('#pt-lotsize-hint')).toContainText('Lot size: 65 units · 1 lot');

  // Switch to Commodities and select NATURALGAS -> must sync to 1250 units and MCX expiry
  await page.locator('#pt-symbol-filters [data-symbol-filter="commodities"]').click();
  await expect(page.locator('#pt-symbol-filters [data-symbol-filter="commodities"]')).toHaveClass(/active/);
  await page.locator('#pt-symbol').selectOption('NATURALGAS');
  await expect(page.locator('#pt-symbol')).toHaveValue('NATURALGAS');
  await expect(page.locator('#pt-qty')).toHaveValue('1250');
  await expect(page.locator('#pt-lotsize-hint')).toContainText('Lot size: 1250 units · 1 lot');
  await expect(page.locator('#pt-expiry')).toHaveValue('22DEC2026');
  await expect(page.locator('#pt-expiry')).not.toContainText('switch to NIFTY first');

  // Switch back to Equity -> returns to NIFTY and 65 units
  await page.locator('#pt-symbol-filters [data-symbol-filter="equity"]').click();
  await expect(page.locator('#pt-symbol-filters [data-symbol-filter="equity"]')).toHaveClass(/active/);
  await expect(page.locator('#pt-symbol')).toHaveValue('NIFTY');
  await expect(page.locator('#pt-qty')).toHaveValue('65');
  await expect(page.locator('#pt-lotsize-hint')).toContainText('Lot size: 65 units · 1 lot');
  expect(pageErrors).toEqual([]);
});

test('returning from Trade restores the exact Home view via back button, Escape, and Home nav', async ({ page }) => {
  await page.routeWebSocket('**/ws*', () => {});
  await page.route('**/api/history**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/lot-sizes**', (route) => route.fulfill({ json: { NIFTY: 65 } }));
  await page.route('**/api/broker/**', (route) => route.fulfill({ json: {} }));
  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 24800,
      atm: 24800,
      expiries: ['31-DEC-2099'],
      chain: [{ strike: 24800, ceLTP: 120, peLTP: 110 }],
      greeks: [],
      lastUpdated: new Date().toISOString(),
    }));
  });

  const assertHomeRestored = async () => {
    await expect(page.locator('body')).toHaveAttribute('data-dashboard-destination', 'home');
    await expect(page.locator('body')).not.toHaveClass(/focus-workspace-open/);
    await expect(page.locator('button[data-primary-nav="home"]')).toHaveClass(/primary-active/);
    await expect(page.locator('button[data-primary-nav="trade"]')).not.toHaveClass(/primary-active/);
    await expect(page.locator('#pt-portfolio-panel')).not.toHaveClass(/open/);
    await expect(page.locator('#pt-order-panel')).not.toHaveClass(/open/);
    await expect(page.locator('#sec-topbar')).toBeVisible();
    await expect(page.locator('#sec-decision')).toBeVisible();
    await expect(page.locator('#decision-detail-dock')).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  };

  await assertHomeRestored();

  // 1. Trade + Order open -> click Back button (←) restores Home cleanly
  await page.locator('button[data-primary-nav="trade"]').click();
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await page.locator('#trade-context-actions #pt-order-toggle-btn').click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);
  await page.locator('#pt-portfolio-panel .oc-modal-back').click();
  await assertHomeRestored();

  // 2. Trade -> Escape returns to Home cleanly
  await page.locator('button[data-primary-nav="trade"]').click();
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await assertHomeRestored();

  // 3. Trade -> direct Home primary nav closes Trade and keeps Home identical
  await page.locator('button[data-primary-nav="trade"]').click();
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await page.locator('button[data-primary-nav="home"]').evaluate((button) => button.click());
  await assertHomeRestored();

  expect(pageErrors).toEqual([]);
});

test('orders can be placed from both Positions and Orders segments in the Trade tab', async ({ page }) => {
  const sentOrders = [];
  await page.routeWebSocket('**/ws*', (ws) => {
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'place_order') sentOrders.push(msg.payload);
      } catch (_) {}
    });
  });
  await page.route('**/api/history**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/lot-sizes**', (route) => route.fulfill({
    json: { NIFTY: 65, CRUDEOIL: 100, NATURALGAS: 1250 },
  }));
  await page.route('**/api/commodities/**', async (route) => {
    const url = new URL(route.request().url());
    const sym = (url.searchParams.get('symbol') || 'CRUDEOIL').toUpperCase();
    if (url.pathname.endsWith('/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL', 'NATURALGAS'] } });
    }
    if (url.pathname.endsWith('/futures-expiries')) {
      return route.fulfill({ json: { contracts: [{ which: 'NEAR', expiry: '23-Dec-2026' }] } });
    }
    if (url.pathname.endsWith('/quote')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          quote: {
            Underlying: sym,
            LTP: sym === 'NATURALGAS' ? 372 : 6012,
            LotSize: sym === 'NATURALGAS' ? 1250 : 100,
            Expiry: '23-Dec-2026',
          },
        },
      });
    }
    if (url.pathname.endsWith('/option-chain')) {
      const isNg = sym === 'NATURALGAS';
      const expiry = isNg ? '23DEC2026' : '20JUL2026';
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: sym,
          expiry,
          expiries: [expiry],
          chain: {
            symbol: sym,
            expiry,
            spot: isNg ? 372 : 6012,
            atm_strike: isNg ? 370 : 6000,
            strike_step: isNg ? 5 : 50,
            lot_size: isNg ? 1250 : 100,
            rows: [
              { strike: isNg ? 370 : 6000, type: 'CE', oi: 800, ltp: isNg ? 24.1 : 62 },
              { strike: isNg ? 370 : 6000, type: 'PE', oi: 900, ltp: isNg ? 22.4 : 58 },
            ],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/broker/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/broker/positions')) {
      return route.fulfill({
        json: {
          positions: [
            {
              symbol: 'NATURALGAS23DEC26370CE',
              exchange: 'MCX',
              product: 'INTRADAY',
              qty: 1250,
              avg_buy_price: 22.3,
              avg_sell_price: 0,
              ltp: 24.1,
              pnl: 2250,
              closed: false,
              instrument_type: 'OPTFUT',
              underlying: 'NATURALGAS',
              strike: 370,
              option_type: 'CE',
              expiry: '23DEC2026',
              lot_size: 1250,
            },
          ],
          realised_total: 0,
        },
      });
    }
    if (url.includes('/api/broker/orders')) {
      return route.fulfill({
        json: {
          orders: [
            {
              order_id: '261210001518975',
              symbol: 'CRUDEOIL20JUL266000CE',
              exchange: 'MCX',
              product: 'INTRADAY',
              side: 'SELL',
              qty: 100,
              limit_price: 62,
              price: 62,
              order_type: 'LIMIT',
              status: 'complete',
              time: '10-Dec-2026 22:01:48',
            },
          ],
          can_manage: true,
        },
      });
    }
    return route.fulfill({ json: { trades: [], funds: { availablecash: 100000 } } });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 24800,
      atm: 24800,
      expiries: ['31-DEC-2099'],
      chain: [{ strike: 24800, ceLTP: 120, peLTP: 110 }],
      greeks: [],
      lastUpdated: new Date().toISOString(),
    }));
  });

  await page.locator('button[data-primary-nav="trade"]').click();
  await expect(page.locator('#pt-portfolio-panel')).toHaveClass(/open/);
  await expect(page.locator('#pt-live-positions-order-btn')).toBeVisible();
  await expect(page.locator('#pt-live-orders-order-btn')).toBeVisible();

  // 1. Place order directly from Live Positions segment row
  await page.locator('#pt-live-positions-table [data-live-pos-order-index="0"]').click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);
  await expect(page.locator('#pt-symbol')).toHaveValue('NATURALGAS');
  await expect(page.locator('#pt-instype')).toHaveValue('CE');
  await expect(page.locator('#pt-strike')).toHaveValue('370');
  await expect(page.locator('#pt-qty')).toHaveValue('1250');
  await page.locator('#pt-submit-btn').click();
  await expect.poll(() => sentOrders.length).toBe(1);
  expect(sentOrders[0]).toMatchObject({
    symbol: 'NATURALGAS',
    instrument_type: 'CE',
    strike: 370,
    side: 'BUY',
    qty_lots: 1,
  });

  // 2. Place order directly from Live Orders segment row (completed row)
  await page.locator('#pt-live-orders-table [data-live-order-place-index="0"]').click();
  await expect(page.locator('#pt-order-panel')).toHaveClass(/open/);
  await expect(page.locator('#pt-symbol')).toHaveValue('CRUDEOIL');
  await expect(page.locator('#pt-instype')).toHaveValue('CE');
  await expect(page.locator('#pt-strike')).toHaveValue('6000');
  await expect(page.locator('#pt-side')).toHaveValue('SELL');
  await expect(page.locator('#pt-qty')).toHaveValue('100');
  await expect(page.locator('#pt-ordtype')).toHaveValue('LIMIT');
  await expect(page.locator('#pt-limitprice')).toHaveValue('62');
  await page.locator('#pt-submit-btn').click();
  await expect.poll(() => sentOrders.length).toBe(2);
  expect(sentOrders[1]).toMatchObject({
    symbol: 'CRUDEOIL',
    instrument_type: 'CE',
    strike: 6000,
    side: 'SELL',
    qty_lots: 1,
    order_type: 'LIMIT',
    limit_price: 62,
  });

  expect(pageErrors).toEqual([]);
});

test('Home tab keeps Active Signals docked cleanly across symbol switches and compact viewports', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY',
      expiry: '31-DEC-2099',
      spot: 24800,
      atm: 24800,
      expiries: ['31-DEC-2099'],
      allIndices: [
        { BackendSymbol: 'NIFTY', Symbol: 'NIFTY', 'Last Price': 24800, '% Change': 0.5 },
        { BackendSymbol: 'BANKNIFTY', Symbol: 'BANKNIFTY', 'Last Price': 52000, '% Change': 0.8 },
        { BackendSymbol: 'SENSEX', Symbol: 'SENSEX', 'Last Price': 80000, '% Change': 0.4 },
      ],
      chain: [{ strike: 24800, ceLTP: 120, peLTP: 110, ceOI: 1000, peOI: 1200 }],
      greeks: [{ strike: 24800, cTheta: -1, pTheta: -1, netGEX: 0.5 }],
      decision: {
        bias: 'BULLISH',
        confidence: 70,
        action: 'BUY CALL',
        tradeability: 'CONDITIONAL',
        activeSignals: [
          { id: 'sig-nifty-1', text: 'NIFTY PE writing at 24800', severity: 'ok', observedAt: new Date().toISOString() },
        ],
      },
      lastUpdated: new Date().toISOString(),
    }));
  });

  await expect(page.locator('#decision-detail-card')).toHaveCount(1);
  await expect(page.locator('#decision-detail-dock')).toContainText('NIFTY PE writing at 24800');

  // Switch symbol via patchTopBarAndDecision -> fresh signal replaces old signal with zero duplicate cards
  await page.evaluate(() => {
    window.setNseIndexPin('BANKNIFTY');
    window.patchTopBarAndDecision({
      symbol: 'BANKNIFTY',
      expiry: '31-DEC-2099',
      spot: 52000,
      atm: 52000,
      expiries: ['31-DEC-2099'],
      allIndices: [
        { BackendSymbol: 'NIFTY', Symbol: 'NIFTY', 'Last Price': 24800, '% Change': 0.5 },
        { BackendSymbol: 'BANKNIFTY', Symbol: 'BANKNIFTY', 'Last Price': 52125, '% Change': 1.05 },
        { BackendSymbol: 'SENSEX', Symbol: 'SENSEX', 'Last Price': 80000, '% Change': 0.4 },
      ],
      chain: [{ strike: 52000, ceLTP: 220, peLTP: 210, ceOI: 1500, peOI: 1800 }],
      greeks: [{ strike: 52000, cTheta: -1, pTheta: -1, netGEX: 0.7 }],
      decision: {
        bias: 'BULLISH',
        confidence: 74,
        action: 'BUY CALL',
        tradeability: 'CONDITIONAL',
        activeSignals: [
          { id: 'sig-bn-1', text: 'BANKNIFTY PE writing at 52000', severity: 'ok', observedAt: new Date().toISOString() },
        ],
      },
      lastUpdated: new Date().toISOString(),
    });
  });

  await expect(page.locator('#decision-detail-card')).toHaveCount(1);
  await expect(page.locator('#decision-detail-dock')).toContainText('BANKNIFTY PE writing at 52000');
  await expect(page.locator('#decision-detail-dock')).not.toContainText('NIFTY PE writing at 24800');
  await expect(page.locator('#index-ticker-bar [data-index-symbol="BANKNIFTY"] .idx-pill-val')).toHaveText('52,125.00');

  const topbarOverflow = await page.evaluate(() => {
    const tb = document.getElementById('sec-topbar');
    const tbRect = tb?.getBoundingClientRect();
    const vixRect = document.getElementById('topbar-vix')?.getBoundingClientRect();
    const ticker = document.getElementById('index-ticker-bar');
    return {
      vixFits: Boolean(tbRect && vixRect && vixRect.right <= tbRect.right + 1),
      tickerScrollOverflow: ticker ? ticker.scrollWidth - ticker.clientWidth : 0,
    };
  });
  expect(topbarOverflow.vixFits).toBe(true);
  expect(topbarOverflow.tickerScrollOverflow).toBeLessThanOrEqual(2);

  // Compact viewport: Active Signals list remains visible (non-zero height) and evidence popup does not clip left
  await page.setViewportSize({ width: 390, height: 844 });
  const sigBox = await page.locator('#decision-detail-dock .dd-sig-list').boundingBox();
  expect(sigBox && sigBox.height).toBeGreaterThan(10);
  await page.locator('#decision-engine-card .verdict-tradeability').click();
  const evBox = await page.locator('#decision-engine-evidence').boundingBox();
  expect(evBox && evBox.x).toBeGreaterThanOrEqual(0);
  expect(pageErrors).toEqual([]);
});

test('Price Chart supports 3m, 30m, and 2h intervals and fetches their history', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  const historyRanges = [];
  await page.route('**/api/history?**', (route) => {
    const url = new URL(route.request().url());
    const range = url.searchParams.get('range') || '1m';
    historyRanges.push(range);
    const now = Date.now();
    const stepMs = range === '3m' ? 180000 : range === '30m' ? 1800000 : 7200000;
    return route.fulfill({
      json: [
        { t: now - 2 * stepMs, o: 24780, h: 24805, l: 24775, c: 24795, v: 100 },
        { t: now - stepMs, o: 24795, h: 24815, l: 24790, c: 24810, v: 120 },
        { t: now, o: 24810, h: 24825, l: 24800, c: 24820, v: 90 },
      ],
    });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24815, atm: 24800,
      maxPain: 24800, ceWall: 24900, peWall: 24700,
      chain: [{ strike: 24800, ceLTP: 110, peLTP: 95, ceOI: 10000, peOI: 12000 }],
      greeks: [{ strike: 24800, cTheta: -10, pTheta: -10, netGEX: 1000 }],
      lastUpdated: new Date().toISOString(),
    }));
  });

  await page.evaluate(() => window.openPriceChartModal());
  const modal = page.locator('#price-chart-modal');
  await expect(modal).toHaveClass(/open/);

  const rangeSelect = modal.locator('#pc-range-select');
  const optionValues = await rangeSelect.locator('option').evaluateAll((opts) => opts.map((o) => o.value));
  expect(optionValues).toEqual(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', 'all']);

  for (const tf of ['3m', '30m', '2h']) {
    await rangeSelect.selectOption(tf);
    await expect(rangeSelect).toHaveValue(tf);
    await expect.poll(() => historyRanges.includes(tf)).toBe(true);
  }
  expect(pageErrors).toEqual([]);
});

test('Home mini-chart and Price Chart keep top info and canvas DOM stable on partial ticks', async ({ page }) => {
  await page.routeWebSocket('**/ws', () => {});
  await page.route('**/api/history?**', (route) => {
    const now = Date.now();
    return route.fulfill({
      json: [
        { t: now - 120000, o: 24780, h: 24805, l: 24775, c: 24795, v: 100 },
        { t: now - 60000, o: 24795, h: 24825, l: 24790, c: 24815, v: 120 },
      ],
    });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24815, atm: 24800,
      dayOpen: 24760, dayHigh: 24840, dayLow: 24740,
      maxPain: 24800, ceWall: 24900, peWall: 24700, syntheticBasis: 14.2,
      chain: [{ strike: 24800, ceLTP: 110, peLTP: 95, ceOI: 10000, peOI: 12000, ceVol: 500, peVol: 600 }],
      greeks: [{ strike: 24800, cTheta: -10, pTheta: -10, netGEX: 1000 }],
      lastUpdated: new Date().toISOString(),
    }));
  });

  const homeStability = await page.evaluate(() => {
    const canvasBefore = document.getElementById('verdict-mini-chart-canvas');
    const stageBefore = document.querySelector('#verdict-mini-chart .verdict-mini-chart-stage')?.getBoundingClientRect();
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24820, atm: 24800,
      chain: [], greeks: [], lastUpdated: new Date().toISOString(),
    }));
    const canvasAfter = document.getElementById('verdict-mini-chart-canvas');
    const stageAfter = document.querySelector('#verdict-mini-chart .verdict-mini-chart-stage')?.getBoundingClientRect();
    const metaText = document.querySelector('#verdict-mini-chart .verdict-mini-chart-meta')?.textContent || '';
    return {
      canvasPreserved: canvasBefore === canvasAfter,
      heightDelta: Math.abs((stageBefore?.height || 0) - (stageAfter?.height || 0)),
      metaText,
    };
  });
  expect(homeStability.canvasPreserved).toBe(true);
  expect(homeStability.heightDelta).toBeLessThanOrEqual(1);
  expect(homeStability.metaText).toContain('24,840');
  expect(homeStability.metaText).toContain('Syn +14.2');

  await page.evaluate(() => window.openPriceChartModal());
  const modal = page.locator('#price-chart-modal');
  await expect(modal).toHaveClass(/open/);
  await expect(modal.locator('#pc-market-meta')).toBeVisible();

  const modalStability = await page.evaluate(() => {
    const primaryBefore = document.querySelector('#price-chart-context-grid [data-fc="primary"]');
    const canvasBefore = document.getElementById('price-chart-canvas');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24825, atm: 24800,
      chain: [], greeks: [], lastUpdated: new Date().toISOString(),
    }));
    const primaryAfter = document.querySelector('#price-chart-context-grid [data-fc="primary"]');
    const canvasAfter = document.getElementById('price-chart-canvas');
    const metaEl = document.getElementById('pc-market-meta');
    return {
      primaryCardPreserved: primaryBefore === primaryAfter,
      canvasPreserved: canvasBefore === canvasAfter,
      metaHidden: Boolean(metaEl?.hidden),
      metaText: metaEl?.textContent || '',
    };
  });
  expect(modalStability.primaryCardPreserved).toBe(true);
  expect(modalStability.canvasPreserved).toBe(true);
  expect(modalStability.metaHidden).toBe(false);
  expect(modalStability.metaText).toContain('24,840');
  expect(pageErrors).toEqual([]);
});

test('Commodity Home tab mounts news at the bottom with inventory outlook and hides it on other tabs', async ({ page }) => {
  await page.routeWebSocket('**/ws*', () => {});
  await page.route('**/api/commodities/**', (route) => {
    const url = route.request().url();
    if (url.includes('/api/commodities/symbols')) {
      return route.fulfill({ json: { symbols: ['CRUDEOIL'] } });
    }
    if (url.includes('/api/commodities/quote')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: 'CRUDEOIL',
          quote: {
            Underlying: 'CRUDEOIL', Contract: 'CRUDEOIL20JUL26FUT',
            LTP: 6012, Change: 45, PctChange: 0.75, LotSize: 100,
            Expiry: '20-Jul-2026', Open: 5980, High: 6030, Low: 5960,
            Volume: 12000, OI: 8400,
          },
        },
      });
    }
    if (url.includes('/api/commodities/option-chain')) {
      return route.fulfill({
        json: {
          provider: 'SMARTAPI',
          symbol: 'CRUDEOIL',
          expiry: '20JUL2026',
          expiries: ['20JUL2026'],
          chain: {
            symbol: 'CRUDEOIL',
            expiry: '20JUL2026',
            spot: 6012,
            atm_strike: 6000,
            strike_step: 50,
            lot_size: 100,
            rows: [
              { strike: 6000, type: 'CE', oi: 800, oi_change: 50, ltp: 62, net_change: -4, volume: 200 },
              { strike: 6000, type: 'PE', oi: 1100, oi_change: 220, ltp: 60, net_change: -7.5, volume: 250 },
            ],
          },
          analysis: {
            verdict: 'BULLISH',
            confidence: 70,
            evidence_coverage: 80,
            put_call_oi_ratio: 1.38,
            active_signals: [{ id: 'regime:long', text: 'Long Build-up', severity: 'ok' }],
          },
        },
      });
    }
    if (url.includes('/api/commodities/news')) {
      const requestedSymbol = new URL(url).searchParams.get('symbol') || 'CRUDEOIL';
      return route.fulfill({
        json: {
          symbol: requestedSymbol,
          source: 'GDELT',
          items: [
            { title: `${requestedSymbol} rallies on tightening supply outlook`, url: 'https://example.com/1', source: 'Reuters', published_at: new Date().toISOString() },
            { title: 'Refinery runs tick higher ahead of peak demand', url: 'https://example.com/2', source: 'Bloomberg', published_at: new Date().toISOString() },
            { title: 'OPEC output discipline steady in latest survey', url: 'https://example.com/3', source: 'WSJ', published_at: new Date().toISOString() },
          ],
        },
      });
    }
    if (url.includes('/api/commodities/inventory')) {
      return route.fulfill({
        json: {
          symbol: 'CRUDEOIL',
          report_date: '2026-12-11',
          release_date: '2026-12-16',
          actual: -3200,
          expected: -1500,
          previous: -900,
          surprise: -1700,
          week_over_week_change: -3200,
          outlook: 'Bullish',
          unit: 'thousand barrels',
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const pageErrors = await openDashboard(page);
  await page.evaluate(() => window.setDashboardInstrumentMode('commodity'));

  const newsCard = page.locator('#dashboard > .market-header-grid > .commodity-news');
  await expect(newsCard).toBeVisible();
  await expect(newsCard).toContainText('CRUDEOIL rallies on tightening supply outlook');
  await expect(newsCard.locator('#commodity-inventory-outlook')).toBeVisible();
  await expect(newsCard.locator('#commodity-inventory-summary')).toContainText('Positive');
  await expect(newsCard.locator('#commodity-inventory-summary')).toHaveAttribute('data-tone', 'bullish');

  const toggle = newsCard.locator('#commodity-news-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toContainText('Show all 3 stories');
  await toggle.click();
  await expect(toggle).toContainText('Show less');

  const [headerBox, shortHorizonBox, newsBox, techBox] = await Promise.all([
    page.locator('#dashboard > .market-header-grid').boundingBox(),
    page.locator('#decision-short-horizon-dock').boundingBox(),
    newsCard.boundingBox(),
    page.locator('#home-technical-analysis').boundingBox(),
  ]);
  expect(newsBox.y).toBeGreaterThanOrEqual(shortHorizonBox.y + shortHorizonBox.height - 1);
  expect(newsBox.width).toBeGreaterThanOrEqual(headerBox.width - 2);
  if (techBox && techBox.height > 0) {
    expect(techBox.y).toBeGreaterThanOrEqual(newsBox.y + newsBox.height - 1);
  }

  for (const dest of ['market', 'analytics', 'trade']) {
    await page.locator(`button[data-primary-nav="${dest}"]`).click();
    await expect(newsCard).toBeHidden();
  }
  await page.locator('button[data-primary-nav="home"]').click();
  await expect(newsCard).toBeVisible();

  await page.evaluate(() => {
    window.setDashboardInstrumentMode('equity');
    window.parseAndRender(JSON.stringify({
      symbol: 'NIFTY', expiry: '31-DEC-2099', spot: 24800, atm: 24800,
      chain: [{
        strike: 24800, ceBid: 9, ceAsk: 11, peBid: 19, peAsk: 21,
        ceLTP: 10, peLTP: 20, ceOI: 1000, peOI: 1200, ceVolChg: 5, peVolChg: 4,
      }],
      greeks: [], lastUpdated: new Date().toISOString(),
    }));
  });
  await expect(page.locator('#dashboard > .market-header-grid > .commodity-news')).toBeVisible();
  await expect(page.locator('#dashboard > .market-header-grid > .commodity-news')).toContainText('NIFTY rallies on tightening supply outlook');
  await expect(page.locator('#commodity-inventory-outlook')).toBeHidden();
  await page.evaluate(() => window.setDashboardInstrumentMode('commodity'));
  await expect(page.locator('#dashboard > .market-header-grid > .commodity-news')).toBeVisible();
  await expect(page.locator('#dashboard > .market-header-grid > .commodity-news')).toContainText('CRUDEOIL rallies on tightening supply outlook');
  expect(pageErrors).toEqual([]);
});
