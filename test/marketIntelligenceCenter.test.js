'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { MarketCorrelationEngine } = require('../dist/intelligence/correlationEngine');
const { IntelligenceMemoryStore } = require('../dist/intelligence/intelligenceMemory');
const { NineAgentIntelligenceCouncil } = require('../dist/agents/intelligenceCouncil9');
const { TradeDiscoveryEngine } = require('../dist/intelligence/tradeDiscoveryEngine');
const { evaluateIntelligenceImpactAB } = require('../dist/intelligence/intelligenceBacktester');
const { buildSharedMarketContext } = require('../dist/intelligence/marketContext');
const { DEFAULT_STRATEGY_SETTINGS } = require('../dist/types');

function makeCandles(count = 240) {
  const out = [];
  let price = 100;
  const start = Date.UTC(2026, 2, 1, 10, 0, 0);
  for (let i = 0; i < count; i++) {
    const delta = i < 120 ? 0.25 : Math.sin(i / 4) * 1.1 + 0.1;
    const open = price;
    const close = Math.max(20, price + delta);
    const high = Math.max(open, close) + 0.65;
    const low = Math.min(open, close) - 0.65;
    out.push({
      timestamp: start + i * 3600_000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 8 === 0 ? 1800 : 200)
    });
    price = close;
  }
  return out;
}

function makeMockIntelSnapshot(dataScore = 82) {
  return {
    generatedAt: Date.now(),
    global: {
      updatedAt: Date.now(),
      items: [
        { symbol: 'BZ=F', name: 'Brent Crude', region: 'COMMODITIES', price: 85, changePercent: 1.8, dayHigh: 86, dayLow: 83, correlationWithNifty: -0.35, correlationWithSensex: -0.32, attribution: { source: 'YAHOO_FINANCE', freshness: 'DELAYED', fetchedAt: Date.now(), confidence: 88, isStale: false } },
        { symbol: 'INR=X', name: 'USD/INR', region: 'CURRENCIES', price: 84.1, changePercent: 0.25, dayHigh: 84.2, dayLow: 83.9, correlationWithNifty: -0.45, correlationWithSensex: -0.41, attribution: { source: 'YAHOO_FINANCE', freshness: 'DELAYED', fetchedAt: Date.now(), confidence: 88, isStale: false } },
        { symbol: '^GSPC', name: 'S&P 500', region: 'US', price: 5900, changePercent: 0.6, dayHigh: 5910, dayLow: 5870, correlationWithNifty: 0.55, correlationWithSensex: 0.52, attribution: { source: 'YAHOO_FINANCE', freshness: 'DELAYED', fetchedAt: Date.now(), confidence: 88, isStale: false } },
        { symbol: '^N225', name: 'Nikkei 225', region: 'ASIA', price: 39000, changePercent: -0.65, dayHigh: 39200, dayLow: 38900, correlationWithNifty: 0.48, correlationWithSensex: 0.45, attribution: { source: 'YAHOO_FINANCE', freshness: 'DELAYED', fetchedAt: Date.now(), confidence: 88, isStale: false } }
      ],
      overnightRiskLevel: 'MODERATE',
      globalSentimentScore: -28,
      summary: 'Cautious global backdrop: Crude & USD/INR firm.',
      attribution: { source: 'YAHOO_FINANCE', freshness: 'DELAYED', fetchedAt: Date.now(), confidence: 88, isStale: false }
    },
    indiaOverview: {
      updatedAt: Date.now(),
      coreIndices: [
        { id: 'NIFTY50', name: 'NIFTY 50', exchange: 'NSE', category: 'BROAD', tvSymbol: 'NSE:NIFTY', value: 24500, change: 110, changePercent: 0.45, open: 24400, previousClose: 24390, dayHigh: 24540, dayLow: 24380, week52High: 26277, week52Low: 21281, volume: 1000, attribution: { source: 'NSE_OFFICIAL', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 90, isStale: false } },
        { id: 'BANKNIFTY', name: 'BANK NIFTY', exchange: 'NSE', category: 'SECTORAL', tvSymbol: 'NSE:BANKNIFTY', value: 52400, change: 260, changePercent: 0.5, open: 52200, previousClose: 52140, dayHigh: 52500, dayLow: 52100, week52High: 54467, week52Low: 45000, volume: 800, attribution: { source: 'NSE_OFFICIAL', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 90, isStale: false } },
        { id: 'INDIAVIX', name: 'INDIA VIX', exchange: 'NSE', category: 'VOLATILITY', tvSymbol: 'NSE:INDIAVIX', value: 14.5, change: 0.7, changePercent: 5.0, open: 13.8, previousClose: 13.8, dayHigh: 14.7, dayLow: 13.7, week52High: 24, week52Low: 10, volume: null, attribution: { source: 'NSE_OFFICIAL', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 90, isStale: false } }
      ],
      breadthSummary: { universe: 'NIFTY 50', advances: 32, declines: 18, unchanged: 0, adRatio: 1.78, new52WeekHighs: 2, new52WeekLows: 0, gapUps: 4, gapDowns: 1 },
      marketTrend: 'BULLISH',
      volatilityCondition: { indiaVix: 14.5, regime: 'NORMAL_VOLATILITY', description: 'Normal' },
      brokerProviders: [],
      activeFeeds: [],
      attribution: { source: 'NSE_OFFICIAL', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 90, isStale: false }
    },
    breadth: {
      updatedAt: Date.now(),
      totalTracked: 50,
      advances: 32,
      declines: 18,
      unchanged: 0,
      advanceDeclineRatio: 1.78,
      advancePct: 64,
      pctAboveEma20: 68,
      pctAboveEma50: 62,
      pctAboveEma200: 70,
      new52WeekHighs: 2,
      new52WeekLows: 0,
      gapUpCount: 4,
      gapDownCount: 1,
      bullishSectors: 7,
      bearishSectors: 2,
      neutralSectors: 1,
      niftyChangePct: 0.45,
      divergenceDetected: false,
      divergenceType: 'NONE',
      divergenceExplanation: 'Aligned',
      attribution: { source: 'COMPUTED', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 90, isStale: false }
    },
    sectors: {
      updatedAt: Date.now(),
      sectors: [{ indexId: 'BANKNIFTY', sectorName: 'Banking', dayChangePct: 0.55, relativeStrengthVsNifty: 0.1, momentumScore: 22, trend: 'LEADING' }],
      strongestToday: { indexId: 'BANKNIFTY', sectorName: 'Banking', dayChangePct: 0.55, relativeStrengthVsNifty: 0.1, momentumScore: 22, trend: 'LEADING' },
      weakestToday: { indexId: 'NIFTYIT', sectorName: 'IT', dayChangePct: -0.4, relativeStrengthVsNifty: -0.85, momentumScore: -12, trend: 'LAGGING' },
      rotationFlows: [{ from: 'IT', to: 'Banking', strength: 0.95, rationale: 'Capital rotating from IT into Banking.' }],
      attribution: { source: 'COMPUTED', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 88, isStale: false }
    },
    institutional: {
      updatedAt: Date.now(),
      fiiDiiCash: { available: true, date: '2026-12-10', fiiBuyCr: 8200, fiiSellCr: 9100, fiiNetCr: -900, diiBuyCr: 9500, diiSellCr: 8100, diiNetCr: 1400, attribution: { source: 'NSE_OFFICIAL', freshness: 'EOD', fetchedAt: Date.now(), confidence: 95, isStale: false } },
      derivativesPositioning: { available: false, note: 'EOD', indexFuturesNetOi: null, stockFuturesNetOi: null, optionsNetOi: null, attribution: { source: 'UNAVAILABLE', freshness: 'UNAVAILABLE', fetchedAt: Date.now(), confidence: 0, isStale: false } },
      largeDeals: [],
      deliveryMetrics: [],
      insiderPromoterActivity: { available: false, items: [], attribution: { source: 'UNAVAILABLE', freshness: 'UNAVAILABLE', fetchedAt: Date.now(), confidence: 0, isStale: false } },
      missingDataNotes: []
    },
    derivatives: {
      nifty: { symbol: 'NIFTY', spotPrice: 24500, available: true, expiryDates: [], selectedExpiry: null, pcrOi: 1.15, pcrVolume: 1.05, maxPainStrike: 24450, atmStrike: 24500, atmIv: 13.8, ivPercentile: 42, totalCallOi: 1000000, totalPutOi: 1150000, supportZones: [], resistanceZones: [], unusualActivity: [], positioningFlows: { callWritingStrikes: 2, putWritingStrikes: 5, shortCoveringStrikes: 2, longUnwindingStrikes: 1, longBuildupStrikes: 1, shortBuildupStrikes: 0, dominantFlow: 'PUT_WRITING_SUPPORT', expiryContext: 'Normal', oiContextNote: 'OI + Vol + Price' }, futures: { price: null, premiumDiscount: null, premiumDiscountPct: null, oi: null, oiChange: null, buildupState: 'UNAVAILABLE' }, strikes: [], disclaimer: '', attribution: { source: 'NSE_OFFICIAL', freshness: 'REALTIME', fetchedAt: Date.now(), confidence: 95, isStale: false } },
      bankNifty: null,
      sensex: null
    },
    newsMacro: null,
    newsIntel: {
      symbol: 'NIFTY50',
      overallRegime: 'RISK_ON',
      netBias: 'BULLISH',
      impactScore: 45,
      pricedInLikelihood: 'LOW',
      confirmedByPriceAction: true,
      topStories: [],
      duplicateCountFiltered: 0,
      summary: 'News BULLISH (Impact 45/100)'
    },
    correlations: null,
    regime: {
      primaryRegime: 'WEAK_BULLISH',
      activeTags: ['WEAK_BULLISH'],
      confidence: 74,
      recommendedStrategies: ['dual_momentum', 'ema_vwap_liquidity'],
      avoidStrategies: [],
      evidence: ['Breadth 64% advancing']
    },
    sentiment: { label: 'BULLISH', score: 35, drivers: ['Breadth positive'] },
    dataQuality: { overallScore: dataScore, feeds: [], staleFeeds: [], missingFeeds: [], warnings: dataScore < 40 ? ['Low feed coverage'] : [] },
    memorySummary: { totalRegimesLogged: 1, totalNewsLogged: 0, totalSetupsLogged: 0, closedSetupsCount: 0, setupWinRate: null, falseBreakoutsLogged: 0, ivObservationsCount: 0, recentTimeline: [] }
  };
}

test('MarketCorrelationEngine detects breakdowns and builds 5-tier Relationship Graph', () => {
  const intel = makeMockIntelSnapshot();
  const corr = MarketCorrelationEngine.analyze({
    global: intel.global,
    overview: intel.indiaOverview,
    sectors: intel.sectors,
    breadth: intel.breadth,
    institutional: intel.institutional
  });
  assert.ok(corr.relationships.length >= 5);
  assert.ok(corr.breakdowns.some(b => b.includes('Divergence') || b.includes('Breakdown')));
  assert.equal(corr.graph.nodes.length, 6);
  assert.equal(corr.graph.edges.length, 5);
  const tiers = new Set(corr.graph.nodes.map(n => n.tier));
  assert.ok(tiers.has('GLOBAL_MARKETS') && tiers.has('INDIAN_MARKETS') && tiers.has('SECTORS') && tiers.has('STOCKS') && tiers.has('PRICE_ACTION'));
});

test('IntelligenceMemoryStore enforces strict anti-leakage asOf queries and non-fabricated IV percentile', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-intel-mem-'));
  const mem = new IntelligenceMemoryStore(tmp);
  const t1 = 1_700_000_000_000;
  const t2 = t1 + 3_600_000;

  mem.recordRegime('SIDEWAYS', 65, 14.0, t1);
  mem.recordRegime('STRONG_BULLISH', 82, 13.2, t2);
  assert.equal(mem.queryAsOf(t1).regimeHistory.length, 1);
  assert.equal(mem.queryAsOf(t2).regimeHistory.length, 2);

  // Fewer than 5 IV observations -> null (never fabricated)
  mem.recordIvObservation('NIFTY', 14.0, t1);
  assert.equal(mem.computeIvPercentileAsOf('NIFTY', 14.0, t1), null);
});

test('NineAgentIntelligenceCouncil produces all 9 agents and TradeDiscoveryEngine refuses bad data quality', () => {
  const candles = makeCandles(240);
  const goodIntel = makeMockIntelSnapshot(82);
  goodIntel.correlations = MarketCorrelationEngine.analyze({
    global: goodIntel.global,
    overview: goodIntel.indiaOverview,
    sectors: goodIntel.sectors,
    breadth: goodIntel.breadth,
    institutional: goodIntel.institutional
  });

  const ctx = buildSharedMarketContext(candles, 'NIFTY50', DEFAULT_STRATEGY_SETTINGS);
  const council = NineAgentIntelligenceCouncil.evaluate({ symbol: 'NIFTY50', intel: goodIntel, marketCtx: ctx });
  assert.equal(council.agents.length, 9);
  assert.ok(council.disagreements.length >= 1);

  const poorIntel = makeMockIntelSnapshot(20);
  poorIntel.correlations = goodIntel.correlations;
  const opp = TradeDiscoveryEngine.evaluateInstrument({
    symbol: 'NIFTY50',
    timeframe: '1h',
    candles,
    intel: poorIntel
  });
  assert.equal(opp.direction, 'NO_TRADE');
  assert.equal(opp.category, 'No Trade');
  assert.equal(opp.scoreIsProbability, false);
  assert.ok(Object.keys(opp.factorBreakdown).length === 9);
});

test('IntelligenceABComparison evaluates Baseline A vs Causal Enhanced B with full cost and breakdown metrics', () => {
  const candles = makeCandles(320);
  const report = evaluateIntelligenceImpactAB({
    candles,
    symbol: 'BTC/USDT',
    timeframe: '1h'
  });
  assert.equal(report.symbol, 'BTC/USDT');
  assert.ok(typeof report.baselineA.profitFactor === 'number');
  assert.ok(typeof report.enhancedB.profitFactor === 'number');
  assert.ok(typeof report.delta.falseSignalReductionPct === 'number');
  assert.ok(report.baselineA.byTimeOfDay && report.enhancedB.byTimeOfDay);
});
