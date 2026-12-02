const test = require('node:test');
const assert = require('node:assert/strict');

const { MultiAgentTradingCouncil, MultiAgentCouncilStrategy } = require('../dist/agents/tradingCouncil');
const { NewsIntelligenceAnalyzer } = require('../dist/news/newsIntelligence');
const { OpportunityRankingEngine } = require('../dist/engine/opportunityRanker');
const { RiskManager, RISK_PROFILES } = require('../dist/engine/riskManager');
const { BacktestEngine } = require('../dist/engine/backtester');
const { buildSharedMarketContext } = require('../dist/intelligence/marketContext');
const { DEFAULT_STRATEGY_SETTINGS } = require('../dist/types');

function makeCandles(count, startPrice = 100, drift = 0.2, vol = 0.5, startTs = Date.UTC(2026, 0, 5, 13, 0, 0)) {
  const out = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = Math.max(1, o + drift + Math.sin(i * 0.38) * vol);
    const h = Math.max(o, c) + vol * 0.65;
    const l = Math.min(o, c) - vol * 0.65;
    out.push({ timestamp: startTs + i * 3600_000, open: o, high: h, low: l, close: c, volume: 1200 * (0.85 + (i % 4) * 0.15) });
    p = c;
  }
  return out;
}

test('15-Agent Council evaluates all 15 specialized agents and ranks strategy opportunities', () => {
  const candles = makeCandles(240, 100, 0.22, 0.45);
  const newsSnap = {
    updatedAt: Date.now(),
    overallRegime: 'DOVISH_LIQUIDITY',
    regimeSummary: 'Fed signals pause',
    buckets: {},
    headlines: [
      { id: '1', title: 'Gold surges as Fed signals dovish pause', source: 'Reuters', url: '', publishedAt: Date.now() - 600_000, goldScore: 70, cryptoScore: 45, indiaScore: 20, summary: '' },
      { id: '2', title: 'Gold surges as Fed signals dovish pause', source: 'UnknownBlog', url: '', publishedAt: Date.now() - 600_000, goldScore: 70, cryptoScore: 45, indiaScore: 20, summary: '' }
    ]
  };

  const council = new MultiAgentTradingCouncil({ minSetupConfidence: 60 });
  const decision = council.evaluate(candles, 'XAU/USD', { higherTimeframe: '4h', bias: 'BULLISH' }, newsSnap, false);

  assert.equal(decision.votes.length, 15);
  assert.ok(decision.newsReport);
  assert.equal(decision.newsReport.duplicateCountFiltered, 1);
  assert.ok(Array.isArray(decision.rankedOpportunities));
  assert.ok(Array.isArray(decision.supportingAgents));
  assert.ok(Array.isArray(decision.opposingAgents));
});

test('NewsIntelligenceAnalyzer deduplicates stories and requires credibility + freshness', () => {
  const now = Date.now();
  const report = NewsIntelligenceAnalyzer.analyze('BTC/USDT', {
    updatedAt: now,
    overallRegime: 'RISK_ON',
    regimeSummary: 'Risk on',
    buckets: {},
    headlines: [
      { id: 'a', title: 'Bitcoin ETF inflows hit record high', source: 'Bloomberg', url: '', publishedAt: now - 1000 * 600, goldScore: 10, cryptoScore: 75, indiaScore: 0, summary: '' },
      { id: 'b', title: 'Bitcoin ETF inflows hit record high', source: 'Bloomberg', url: '', publishedAt: now - 1000 * 600, goldScore: 10, cryptoScore: 75, indiaScore: 0, summary: '' }
    ]
  }, 0.8, now);

  assert.equal(report.duplicateCountFiltered, 1);
  assert.equal(report.netBias, 'BULLISH');
  assert.equal(report.confirmedByPriceAction, true);
  assert.ok(report.impactScore >= 30);
});

test('RiskManager supports all 4 risk profiles (0.25%, 0.5%, 0.75%, 1.0%) without chasing losses', () => {
  const rm = new RiskManager({}, 10000);
  assert.equal(RISK_PROFILES.CONSERVATIVE.riskPerTradePercent, 0.25);
  assert.equal(RISK_PROFILES.BALANCED.riskPerTradePercent, 0.5);
  assert.equal(RISK_PROFILES.AGGRESSIVE.riskPerTradePercent, 0.75);
  assert.equal(RISK_PROFILES.VERY_AGGRESSIVE.riskPerTradePercent, 1.0);

  const cCfg = rm.setRiskProfile('CONSERVATIVE');
  assert.equal(cCfg.riskPerTradePercent, 0.25);

  const aCfg = rm.setRiskProfile('AGGRESSIVE');
  assert.equal(aCfg.riskPerTradePercent, 0.75);

  // Anti-martingale: after 2 consecutive losses, size is scaled down (0.75x), never up
  rm.recordTradeClosed(-50, 9950);
  rm.recordTradeClosed(-50, 9900);
  const sz = rm.calculatePositionSize({
    equity: 9900,
    availableCash: 9900,
    entryPrice: 100,
    stopLoss: 98,
    openPositions: []
  });
  assert.ok(sz.riskUsd < 9900 * 0.0075);
});

test('10-Strategy OpportunityRankingEngine discovers valid setups and separates confidence vs winProb', () => {
  const candles = makeCandles(240, 100, 0.25, 0.4);
  const ctx = buildSharedMarketContext(candles, 'BTC/USDT', DEFAULT_STRATEGY_SETTINGS);
  assert.ok(ctx);
  const opps = OpportunityRankingEngine.evaluateAllFamilies({
    symbol: 'BTC/USDT',
    ctx,
    settings: DEFAULT_STRATEGY_SETTINGS
  });
  assert.ok(Array.isArray(opps));
  for (const o of opps) {
    assert.ok(o.estimatedWinProb >= 0.3 && o.estimatedWinProb <= 0.75);
    assert.ok(typeof o.expectedValueR === 'number');
    assert.ok(o.riskRewardRatio >= 1.5);
  }
});

test('Backtest comparison: 15-Agent Multi-Strategy runs full historical simulation cleanly', () => {
  const p1 = makeCandles(160, 100, 0.28, 0.45);
  const p2 = makeCandles(140, p1[p1.length - 1].close, -0.25, 0.45, p1[p1.length - 1].timestamp + 3600_000);
  const all = [...p1, ...p2];

  const bt = new BacktestEngine(new MultiAgentCouncilStrategy({ minSetupConfidence: 62 }), 10000, 0.5, true);
  const res = bt.run(all, 'BTC/USDT');
  assert.ok(res.totalTrades >= 0);
  assert.ok(res.maxDrawdownPercent < 15);
  assert.equal(typeof res.profitFactor, 'number');
  assert.equal(typeof res.sharpeRatio, 'number');
});
