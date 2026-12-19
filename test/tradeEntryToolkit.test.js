const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentSkillRegistry } = require('../dist/agents/skillRegistry');
const { TradeEntryToolkit } = require('../dist/engine/tradeEntryToolkit');

function generateTrendCandles(count = 80, startPrice = 2400) {
  const candles = [];
  let price = startPrice;
  const startTs = Date.now() - count * 15 * 60 * 1000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + (i % 4 === 0 ? -3 : 2.2);
    const high = Math.max(open, close) + 4;
    const low = Math.min(open, close) - 4;
    candles.push({
      timestamp: startTs + i * 15 * 60 * 1000,
      open,
      high,
      low,
      close,
      volume: 1500 + (i % 5) * 200
    });
    price = close;
  }
  return candles;
}

test('AgentSkillRegistry discovers installed TRADE_ENTRY skills and binds them to agents', () => {
  AgentSkillRegistry.loadSkills(undefined, true);
  const entrySkills = AgentSkillRegistry.getTradeEntrySkills();
  const names = new Set(entrySkills.map(s => s.name));

  for (const expected of [
    'pre-trade-discipline-gate',
    'position-sizer',
    'position-sizing',
    'stop-loss-strategies',
    'trailing-stops',
    'risk-reward-ratio',
    'drawdown-circuit-breaker',
    'exposure-coach',
    'vcp-screener',
    'fibonacci-trading'
  ]) {
    assert.ok(names.has(expected), `Expected TRADE_ENTRY skill "${expected}" to be loaded`);
  }

  const riskSkills = AgentSkillRegistry.getSkillNamesForAgent('Risk Management Specialist');
  assert.ok(riskSkills.includes('pre-trade-discipline-gate'));
  assert.ok(riskSkills.includes('position-sizer'));
  assert.ok(riskSkills.includes('drawdown-circuit-breaker'));

  const exitSkills = AgentSkillRegistry.getSkillNamesForAgent('Trade Exit Specialist');
  assert.ok(exitSkills.includes('trailing-stops'));
  assert.ok(exitSkills.includes('stop-loss-strategies'));
});

test('TradeEntryToolkit approves well-formed trade entry with multi-method sizing and staged levels', () => {
  const candles = generateTrendCandles(80, 2400);
  const plan = TradeEntryToolkit.evaluate({
    symbol: 'XAU/USD',
    side: 'BUY',
    candles,
    accountEquity: 10000,
    riskPercent: 0.5,
    consensusScore: 78,
    dailyPnlPercent: 0.2,
    consecutiveLosses: 0,
    openPositions: []
  });

  assert.ok(['APPROVED', 'REDUCED_SIZE'].includes(plan.verdict));
  assert.ok(plan.sizing.recommendedUnits > 0);
  assert.ok(plan.levels.recommendedStopLoss < plan.levels.entryPrice);
  assert.ok(plan.levels.tp1 > plan.levels.entryPrice);
  assert.ok(plan.levels.tp2 > plan.levels.tp1);
  assert.ok(plan.levels.tp3 > plan.levels.tp2);
  assert.ok(plan.riskReward.netRiskReward >= 1.9);
  assert.ok(plan.toolsApplied.includes('pre-trade-discipline-gate'));
  assert.ok(plan.toolsApplied.includes('position-sizer'));
});

test('TradeEntryToolkit blocks trade when daily loss circuit breaker or revenge guard trips', () => {
  const candles = generateTrendCandles(80, 2400);
  const plan = TradeEntryToolkit.evaluate({
    symbol: 'XAU/USD',
    side: 'BUY',
    candles,
    accountEquity: 10000,
    dailyPnlPercent: -2.5,
    maxDailyLossPercent: 2.0,
    consecutiveLosses: 3,
    maxConsecutiveLosses: 3
  });

  assert.equal(plan.verdict, 'BLOCKED');
  assert.equal(plan.exposurePosture, 'CASH_PRIORITY');
  assert.equal(plan.sizing.recommendedUnits, 0);
  assert.ok(plan.blockReasons.length >= 2);
});

test('TradeEntryToolkit blocks trade when net R:R is below minimum threshold', () => {
  const candles = generateTrendCandles(80, 2400);
  const spot = candles[candles.length - 1].close;
  const plan = TradeEntryToolkit.evaluate({
    symbol: 'BTC/USDT',
    side: 'BUY',
    candles,
    accountEquity: 10000,
    customEntryPrice: spot,
    customStopLoss: spot - 50,
    customTakeProfit: spot + 40, // 0.8 R:R -> must block
    minRiskReward: 2.0
  });

  assert.equal(plan.verdict, 'BLOCKED');
  assert.equal(plan.riskReward.meetsMinRR, false);
  assert.ok(plan.blockReasons.some(r => r.includes('R:R')));
});
