const test = require('node:test');
const assert = require('node:assert/strict');

const {
  INDIAN_INDEX_CATALOG,
  isIndianMarketSymbol,
  resolveIndianSymbolAlias,
  getIndianMeta
} = require('../dist/connectors/indianMarket');

const {
  buildFootprintBars,
  buildSessionVolumeProfile,
  buildPriorSessionLevels,
  buildVolumeZSeries,
  buildVolatilitySeries,
  buildLiquidationHeatmap,
  buildSurfaces3D,
  getAutoTickSize
} = require('../dist/connectors/orderFlowAnalytics');

const { OrderFlowConnector } = require('../dist/connectors/orderFlowConnector');
const { OrderFlowMcpBridge } = require('../dist/connectors/orderFlowMcpBridge');
const { buildQuantIntelligence } = require('../dist/intelligence/quantIntelligence');
const { resolveAccuratePrevClose } = require('../dist/india/dataService');
const { createStrategy, STRATEGY_CATALOG } = require('../dist/strategies');
const { BacktestEngine } = require('../dist/engine/backtester');

function makeSyntheticCandles(basePrice = 24250, count = 60) {
  const out = [];
  const start = Date.now() - count * 900_000;
  let price = basePrice;
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i * 0.28) * (basePrice * 0.0022) + (i % 5 === 0 ? basePrice * 0.001 : -basePrice * 0.0004);
    const open = price;
    const close = Number((open + drift).toFixed(2));
    const high = Number((Math.max(open, close) + basePrice * 0.0014).toFixed(2));
    const low = Number((Math.min(open, close) - basePrice * 0.0013).toFixed(2));
    const volume = Math.round(12000 + (i % 7 === 0 ? 28000 : i * 180));
    out.push({ timestamp: start + i * 900_000, open, high, low, close, volume });
    price = close;
  }
  return out;
}

test('Unified Indian Index catalog recognizes broad, sectoral, thematic, and BSE indices', () => {
  assert.ok(INDIAN_INDEX_CATALOG.length >= 40, 'Expected full Indian index catalog');
  for (const sym of ['NIFTY50', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'INDIAVIX', 'NIFTYIT', 'NIFTYAUTO', 'NIFTYPHARMA', 'NIFTYDEFENCE', 'BANKEX', 'BSE500']) {
    assert.equal(isIndianMarketSymbol(sym), true, `${sym} should be recognized as Indian symbol`);
    const resolved = resolveIndianSymbolAlias(sym);
    assert.ok(resolved, `${sym} should resolve via alias`);
    const meta = getIndianMeta(sym);
    assert.ok(meta.yahooTicker && meta.tvSymbol, `${sym} should have yahooTicker and tvSymbol`);
  }
  assert.equal(resolveIndianSymbolAlias('CNXIT'), 'NIFTYIT');
  assert.equal(resolveIndianSymbolAlias('NIFTY 50'), 'NIFTY50');
  assert.equal(isIndianMarketSymbol('BTC/USDT'), false);
});

test('OrderFlowAnalytics builds Footprint, Profile, Prior Levels, Vol Z, RV, Liquidation Heatmap, and 3D Surfaces', () => {
  const candles = makeSyntheticCandles(24500, 64);
  const tick = getAutoTickSize(24500);
  assert.ok(tick > 0);

  const bars = buildFootprintBars(candles, '15m', tick);
  assert.equal(bars.length, 48);
  assert.ok(bars[0].levels.length >= 1);
  assert.ok(bars[bars.length - 1].vwap > 0);

  const prof = buildSessionVolumeProfile(bars, tick);
  assert.ok(prof.poc > 0);
  assert.ok(prof.vah >= prof.poc);
  assert.ok(prof.val <= prof.poc);
  assert.ok(prof.bins.length > 0);

  const prior = buildPriorSessionLevels(candles, tick);
  assert.ok(prior.pPOC !== null && prior.pVWAP !== null);

  const volZ = buildVolumeZSeries(candles);
  assert.equal(volZ.length, 60);
  assert.ok(volZ.some(v => Number.isFinite(v.z)));

  const rv = buildVolatilitySeries(candles, '15m', true);
  assert.equal(rv.series.length, 60);
  assert.ok(['COMPRESSED', 'NORMAL', 'ELEVATED', 'EXTREME'].includes(rv.regime));
  assert.ok(rv.atr14 > 0);

  const oiSeries = candles.slice(-48).map((_, idx) => 100_000 + idx * 1200);
  const liqMap = buildLiquidationHeatmap(candles, oiSeries, true);
  assert.equal(liqMap.times.length, 48);
  assert.equal(liqMap.intensityGrid.length, 48 * liqMap.bins);
  assert.equal(liqMap.waitingProfile.length, liqMap.bins);

  const surfaces = buildSurfaces3D(
    bars,
    liqMap,
    [{ price: 24490, usd: 500000 }],
    [{ price: 24510, usd: 450000 }],
    candles.slice(-48).map((c, idx) => ({ time: c.timestamp, openInterestUsd: (100_000 + idx * 500) * c.close, fundingRatePct: null, price: c.close })),
    true
  );
  assert.equal(surfaces.liquidity.kind, 'liquidity');
  assert.equal(surfaces.liquidation.kind, 'liquidation');
  assert.equal(surfaces.flow.kind, 'flow');
  assert.equal(surfaces.funding_oi.kind, 'funding_oi');
  assert.equal(surfaces.liquidity.values.length, surfaces.liquidity.rows * surfaces.liquidity.cols);
});

test('OrderFlowConnector builds INR OrderFlowSnapshot with DOM, Footprint, and Big Trades for Indian indices', () => {
  const connector = new OrderFlowConnector(6000);
  const candles = makeSyntheticCandles(52100, 35);
  const snap = connector.buildFromCandles('BANKNIFTY', candles);
  assert.ok(snap);
  assert.equal(snap.symbol, 'BANKNIFTY');
  assert.equal(snap.currency, 'INR');
  assert.ok(snap.topBids.length > 0);
  assert.ok(snap.topAsks.length > 0);
  assert.ok(snap.footprintLevels.length > 0);
  assert.ok(snap.liquidationClusters.length === 3);
});

test('resolveAccuratePrevClose ignores 5d/2y chartPreviousClose and selects exact prior trading day close', () => {
  // Case A: Yahoo 2y/5d before today's daily bar is finalized (Dec 8 & Dec 9 in candles, regularMarketTime is Dec 10)
  const candlesBeforeCloseBar = [
    { timestamp: Date.parse('2026-12-08T03:45:00Z'), open: 25900, high: 25950, low: 25880, close: 25935.35, volume: 100 },
    { timestamp: Date.parse('2026-12-09T03:45:00Z'), open: 25940, high: 25990, low: 25910, close: 25963.35, volume: 100 }
  ];
  const metaDec10 = {
    exchangeTimezoneName: 'Asia/Kolkata',
    regularMarketTime: Math.floor(Date.parse('2026-12-10T10:00:00Z') / 1000),
    regularMarketPrice: 25719.45,
    chartPreviousClose: 25698.9 // Stale 5d start close (+0.08% bug)
  };
  const prevA = resolveAccuratePrevClose(candlesBeforeCloseBar, metaDec10);
  assert.equal(prevA, 25963.35);
  const pctA = Number((((25719.45 - prevA) / prevA) * 100).toFixed(2));
  assert.equal(pctA, -0.94);

  // Case B: Today's daily bar IS already finalized in dailyCandles
  const candlesWithToday = [
    ...candlesBeforeCloseBar,
    { timestamp: Date.parse('2026-12-10T03:45:00Z'), open: 25891.15, high: 26008.25, low: 25704.4, close: 25719.45, volume: 100 }
  ];
  const prevB = resolveAccuratePrevClose(candlesWithToday, metaDec10);
  assert.equal(prevB, 25963.35);
});


test('buildFootprintBars maps liveTrades to exact candles without double-counting and tags HVN/LVN nodes', () => {
  const candles = makeSyntheticCandles(65000, 48);
  const tick = getAutoTickSize(65000);
  const targetBar = candles[candles.length - 2];
  const prevBar = candles[candles.length - 5];
  const liveTrades = [
    { price: targetBar.close, qty: targetBar.volume * 0.6, side: 'BUY', time: targetBar.timestamp + 60_000 },
    { price: prevBar.low, qty: prevBar.volume * 0.4, side: 'SELL', time: prevBar.timestamp + 60_000 }
  ];

  const bars = buildFootprintBars(candles, '15m', tick, liveTrades);
  const fpTarget = bars[bars.length - 2];
  const fpPrev = bars[bars.length - 5];
  assert.ok(Math.abs(fpTarget.volume - targetBar.volume) < 2, 'Should not double-count live trade volume');
  assert.ok(Math.abs(fpPrev.volume - prevBar.volume) < 2, 'Should map earlier liveTrades to exact prior bar');

  const prof = buildSessionVolumeProfile(bars, tick);
  assert.ok(Array.isArray(prof.hvnPrices));
  assert.ok(Array.isArray(prof.lvnPrices));
  assert.ok(prof.bins.some(b => b.nodeType === 'POC'));
});

test('OrderFlowFootprintStrategy is registered in STRATEGY_CATALOG and runs clean backtest', () => {
  const meta = STRATEGY_CATALOG.find(s => s.id === 'orderflow_footprint');
  assert.ok(meta, 'orderflow_footprint should be registered in STRATEGY_CATALOG');

  const candles = makeSyntheticCandles(64000, 120);
  const strategy = createStrategy('orderflow_footprint');
  const sig = strategy.analyze(candles);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(sig.type));
  assert.ok(sig.diagnostics && sig.diagnostics.volumeProfile, 'Should attach volumeProfile diagnostics');

  const engine = new BacktestEngine(strategy, 10000, 0.5, true, { feeBps: 4, slippageBps: 2 });
  const bt = engine.run(candles, 'BTC/USDT');
  assert.equal(bt.initialBalance, 10000);
  assert.ok(Number.isFinite(bt.finalBalance));
});

test('Brain QuantIntelligence integrates live MCP/L2 OrderFlowSnapshot into signals, events, and probabilities', () => {
  const candles = makeSyntheticCandles(46800, 60);
  const connector = new OrderFlowConnector(6000);
  const baseSnap = connector.buildFromCandles('BTC/USDT', candles);
  assert.ok(baseSnap);

  const liveMcpSnap = {
    ...baseSnap,
    source: 'MCP_MULTI_VENUE',
    bookImbalance: 0.44,
    depthSkew10bp: 0.35,
    tradeDeltaPct: 38.5,
    cvdUsd: 2_450_000,
    spotCvdUsd: 1_900_000,
    perpCvdUsd: -550_000,
    cvdDivergence: 'BULLISH_DIVERGENCE',
    absorptionBias: 'BULLISH',
    icebergBias: 'BULLISH',
    liveVenuesCount: 9,
    flowBias: 'BULLISH',
    flowConfidence: 84,
    microstructureSignal: 'Bid Absorption (Trapped Sellers)',
    summary: 'L2 Imb +44% · Tape CVD +39% · MCP 9/10v'
  };

  const baseQuant = buildQuantIntelligence({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    council: null,
    riskSnapshot: { emergencyShutdown: false, dailyLossLimitHit: false, portfolioHeatPercent: 0.5, dailyPnlPercent: 0.2, consecutiveLosses: 0 },
    maxPortfolioHeatPct: 2.0,
    maxDailyLossPct: 2.0,
    kalmanZScore: 0.4,
    kalmanFairPrice: candles[candles.length - 1].close,
    orderFlow: null
  });

  const liveQuant = buildQuantIntelligence({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    council: null,
    riskSnapshot: { emergencyShutdown: false, dailyLossLimitHit: false, portfolioHeatPercent: 0.5, dailyPnlPercent: 0.2, consecutiveLosses: 0 },
    maxPortfolioHeatPct: 2.0,
    maxDailyLossPct: 2.0,
    kalmanZScore: 0.4,
    kalmanFairPrice: candles[candles.length - 1].close,
    orderFlow: liveMcpSnap
  });

  assert.equal(liveQuant.signals.orderFlow.source, 'MCP_MULTI_VENUE');
  assert.equal(liveQuant.signals.orderFlow.liveVenuesCount, 9);
  assert.equal(liveQuant.signals.orderFlow.flowBias, 'BULLISH');
  assert.equal(liveQuant.signals.orderFlow.absorptionBias, 'BULLISH');
  assert.equal(liveQuant.signals.orderFlow.icebergBias, 'BULLISH');
  assert.ok(liveQuant.scoreSystem.bullishProbability >= baseQuant.scoreSystem.bullishProbability);
  assert.ok(liveQuant.events.some(e => e.type === 'ORDER_FLOW_IMBALANCE'));
  assert.ok(liveQuant.events.some(e => e.type === 'ABSORPTION_EVENT'));
  assert.ok(liveQuant.events.some(e => e.type === 'CVD_DIVERGENCE'));

  const bridge = new OrderFlowMcpBridge();
  const st = bridge.getStatus();
  assert.equal(typeof st.url, 'string');
  assert.equal(st.connected, false);
});
