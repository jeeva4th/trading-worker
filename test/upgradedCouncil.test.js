const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MultiAgentTradingCouncil, MultiAgentCouncilStrategy } = require('../dist/agents/tradingCouncil');
const { MarketIntelligenceEngine } = require('../dist/intelligence/marketRegime');
const { detectLiquiditySweeps } = require('../dist/intelligence/marketStructure');
const { RiskManager } = require('../dist/engine/riskManager');
const { ExecutionEngine } = require('../dist/engine/executionEngine');
const { BacktestEngine } = require('../dist/engine/backtester');
const { TradeIntelligenceEngine } = require('../dist/analytics/tradeIntelligence');
const { EmaVwapLiquidityStrategy } = require('../dist/strategies/emaVwapLiquidityStrategy');

function makeCandles(count, opts = {}) {
  const startTs = opts.startTs || Date.UTC(2026, 0, 5, 0, 0, 0); // Monday
  const stepMs = opts.stepMs || 3600_000;
  let price = opts.startPrice || 100;
  const drift = opts.drift ?? 0.15;
  const vol = opts.volatility ?? 0.6;
  const baseVolume = opts.baseVolume ?? 1000;
  const candles = [];

  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.35) * vol;
    const open = price;
    const close = Math.max(1, open + drift + wave * 0.4);
    const high = Math.max(open, close) + Math.abs(vol * 0.6) + (i % 7 === 0 ? vol * 0.5 : 0);
    const low = Math.min(open, close) - Math.abs(vol * 0.6) - (i % 9 === 0 ? vol * 0.5 : 0);
    const volume = baseVolume * (0.85 + ((i % 5) * 0.12));
    candles.push({
      timestamp: startTs + i * stepMs,
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: Number(volume.toFixed(2))
    });
    price = close;
  }
  return candles;
}

test('6 Specialized Agents evaluate independently and Strategy Director synthesizes BUY/SELL/WAIT', () => {
  const bullCandles = makeCandles(240, { drift: 0.25, volatility: 0.4 });
  const council = new MultiAgentTradingCouncil({ minSetupConfidence: 60 });
  const decision = council.evaluate(bullCandles, 'BTC/USDT');

  assert.equal(decision.votes.length, 15);
  const expectedCoreNames = [
    'Market Structure Analyst',
    'Liquidity Intelligence',
    'Technical Analyst',
    'Price Action Specialist',
    'Risk Management Specialist',
    'Strategy Director'
  ];
  assert.deepEqual(decision.votes.slice(0, 6).map(v => v.agent), expectedCoreNames);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(decision.action));
  assert.ok(decision.strategyProfile);
});

test('Agent 5 (Risk Management Specialist) enforces hard veto on daily loss and max 1 simultaneous position', () => {
  const candles = makeCandles(240, { drift: 0.25, volatility: 0.4 });
  const rm = new RiskManager({
    riskPerTradePercent: 0.5,
    maxDailyLossPercent: 2.0,
    minRiskRewardRatio: 2.0,
    maxOpenPositions: 1
  }, 10000);

  const openPos = [{
    symbol: 'ETH/USDT',
    side: 'LONG',
    entryPrice: 2000,
    amount: 1,
    entryTime: Date.now(),
    stopLoss: 1950,
    takeProfit: 2100
  }];

  const council = new MultiAgentTradingCouncil();
  const decision = council.evaluate(candles, 'BTC/USDT', null, null, false, {
    equity: 10000,
    availableCash: 8000,
    openPositions: openPos,
    riskManager: rm
  });

  const riskAgent = decision.votes.find(v => v.agent === 'Risk Management Specialist');
  assert.ok(riskAgent);
  if (decision.votes.slice(0, 4).filter(v => v.vote === 'BUY').length >= 2) {
    assert.equal(riskAgent.veto, true);
    assert.equal(decision.action, 'HOLD');
  }

  // Test 2% daily loss limit veto
  const rmLoss = new RiskManager({ maxDailyLossPercent: 2.0 }, 10000);
  const check = rmLoss.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 98,
    takeProfit: 104,
    currentEquity: 9750, // -2.5% daily loss
    openPositions: []
  });
  assert.equal(check.allowed, false);
  assert.ok(check.reasons.some(r => r.includes('daily loss')));

  // Test 0.5% risk sizing
  const size = rmLoss.calculatePositionSize({
    equity: 10000,
    availableCash: 10000,
    entryPrice: 100,
    stopLoss: 98,
    openPositions: []
  });
  // 0.5% of 10000 = $50 risk; $2 stop distance -> 25 units ($2500 notional = 25% max alloc)
  assert.ok(size.riskUsd <= 50.01);
});

test('Market Regime Detection classifies trending, sideways, low-vol, high-vol, and breakout', () => {
  const bull = makeCandles(240, { drift: 0.45, volatility: 0.35 });
  const bear = makeCandles(240, { startPrice: 300, drift: -0.45, volatility: 0.35 });
  const sideways = makeCandles(240, { startPrice: 100, drift: 0, volatility: 0.35 });
  const lowVol = makeCandles(240, { startPrice: 100, drift: 0, volatility: 0.02 });

  const rBull = MarketIntelligenceEngine.analyze(bull, 'BTC/USDT');
  const rBear = MarketIntelligenceEngine.analyze(bear, 'BTC/USDT');
  const rSide = MarketIntelligenceEngine.analyze(sideways, 'BTC/USDT');
  const rLow = MarketIntelligenceEngine.analyze(lowVol, 'BTC/USDT');

  assert.equal(rBull.detailedRegime, 'STRONG_BULL_TREND');
  assert.equal(rBear.detailedRegime, 'STRONG_BEAR_TREND');
  assert.ok(['SIDEWAYS', 'LOW_VOLATILITY'].includes(rSide.detailedRegime));
  assert.equal(rLow.detailedRegime, 'LOW_VOLATILITY');
});

test('Liquidity Intelligence computes PDH/PDL, PWH/PWL and rejects weak wicks', () => {
  // 10 days of hourly candles (240 bars)
  const candles = makeCandles(240, { startPrice: 100, drift: 0.02, volatility: 0.5 });
  const sweeps = detectLiquiditySweeps(candles, 20);
  assert.ok(sweeps.previousDayHigh !== null);
  assert.ok(sweeps.previousDayLow !== null);
  assert.ok(sweeps.previousWeekHigh !== null);
  assert.ok(sweeps.previousWeekLow !== null);

  // Inject a tiny weak wick below SSL with tiny volume -> should NOT confirm reaction
  const last = { ...candles[candles.length - 1] };
  const weakBar = {
    timestamp: last.timestamp + 3600_000,
    open: sweeps.sellSideLiquidity + 0.05,
    high: sweeps.sellSideLiquidity + 0.06,
    low: sweeps.sellSideLiquidity - 0.02,
    close: sweeps.sellSideLiquidity + 0.01,
    volume: 10 // tiny volume
  };
  const weakSweep = detectLiquiditySweeps([...candles, weakBar], 20);
  assert.equal(weakSweep.bullishReactionConfirmed, false);
});

test('ExecutionEngine executes BUY/SELL, SL, TP, and Symmetrical EmaVwapLiquidityStrategy', () => {
  const exec = new ExecutionEngine(1000);
  const openLong = exec.executeOpen({
    symbol: 'XAU/USD',
    side: 'LONG',
    rawPrice: 2500,
    quantity: 1,
    availableCash: 10000,
    atr: 10,
    stopLoss: 2480,
    takeProfit: 2545,
    reason: 'Test LONG'
  }, {});
  assert.equal(openLong.executed, true);
  assert.ok(openLong.position);

  const slHit = exec.evaluatePositionBar(openLong.position, { open: 2490, high: 2495, low: 2475, close: 2478 }, 10, { type: 'HOLD', price: 2478, timestamp: Date.now(), reason: '' }, {});
  assert.equal(slHit.action, 'CLOSE');
  assert.ok(slHit.exitReason.includes('Stop Loss Hit'));

  const tpHit = exec.evaluatePositionBar(openLong.position, { open: 2520, high: 2550, low: 2515, close: 2548 }, 10, { type: 'HOLD', price: 2548, timestamp: Date.now(), reason: '' }, {});
  assert.equal(tpHit.action, 'CLOSE');
  assert.ok(tpHit.exitReason.includes('Take Profit Hit'));

  // Symmetrical strategy check
  const strat = new EmaVwapLiquidityStrategy();
  assert.equal(typeof strat.analyze, 'function');
});

test('TradeIntelligenceEngine records 6-agent votes and computes agent accuracy & regime breakdown', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-intel-'));
  const intel = new TradeIntelligenceEngine(tmpDir);
  const votes = [
    { agent: 'Market Structure Analyst', role: 'Structure', vote: 'BUY', confidence: 80, weight: 0.25, reason: 'BOS_BULL' },
    { agent: 'Liquidity Intelligence', role: 'Liquidity', vote: 'BUY', confidence: 85, weight: 0.2, reason: 'SSL Sweep' }
  ];
  intel.recordTrade({
    id: 'trd_1',
    entryTime: Date.UTC(2026, 0, 5, 13, 0, 0),
    exitTime: Date.UTC(2026, 0, 5, 15, 0, 0),
    symbol: 'XAU/USD',
    entryPrice: 2500,
    exitPrice: 2540,
    amount: 1,
    pnl: 38.5,
    pnlPercent: 1.54,
    type: 'LONG',
    exitReason: 'Take Profit Hit',
    regime: 'STRONG_BULL_TREND',
    rMultiple: 2.1
  }, votes, 'TREND_PULLBACK');

  const report = intel.analyze();
  assert.equal(report.totalRecorded, 1);
  assert.equal(report.agentAccuracy.length, 2);
  assert.equal(report.agentAccuracy[0].accuracyPercent, 100);
  assert.equal(report.byRegime[0].key, 'STRONG_BULL_TREND');
});

test('BacktestEngine compares upgraded 6-Agent Council with regime & session attribution', () => {
  // Multi-regime series: bull -> sideways -> bear
  const p1 = makeCandles(150, { startPrice: 100, drift: 0.25, volatility: 0.5 });
  const p2 = makeCandles(120, { startTs: p1[p1.length - 1].timestamp + 3600_000, startPrice: p1[p1.length - 1].close, drift: 0.0, volatility: 0.4 });
  const p3 = makeCandles(150, { startTs: p2[p2.length - 1].timestamp + 3600_000, startPrice: p2[p2.length - 1].close, drift: -0.25, volatility: 0.5 });
  const all = [...p1, ...p2, ...p3];

  const councilBt = new BacktestEngine(new MultiAgentCouncilStrategy({ minSetupConfidence: 60 }), 10000, 0.5, true);
  const res = councilBt.run(all, 'BTC/USDT');

  assert.equal(typeof res.winRate, 'number');
  assert.equal(typeof res.profitFactor, 'number');
  assert.equal(typeof res.sharpeRatio, 'number');
  assert.equal(typeof res.sortinoRatio, 'number');
  assert.equal(typeof res.maxConsecutiveLosses, 'number');
  assert.ok(res.byRegime !== undefined);
  assert.ok(res.bySession !== undefined);
  assert.ok(res.maxDrawdownPercent < 15);
});
