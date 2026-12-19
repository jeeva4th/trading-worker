'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createStrategy, STRATEGY_CATALOG } = require('../dist/strategies');
const { BacktestEngine } = require('../dist/engine/backtester');
const { runStrategyArena } = require('../dist/engine/strategyArena');

const NEW_IDS = [
  'turtle_donchian',
  'dual_momentum',
  'connors_rsi2',
  'keltner_squeeze',
  'dual_thrust'
];

function makeMultiRegimeCandles(count = 280) {
  const candles = [];
  let price = 100;
  const start = Date.UTC(2026, 0, 1, 13, 0, 0);
  for (let i = 0; i < count; i++) {
    let delta = 0.05;
    if (i >= 80 && i < 120) delta = 0.02 * Math.sin(i); // compression squeeze
    else if (i >= 120 && i < 170) delta = 0.65; // strong breakout trend
    else if (i >= 170 && i < 180) delta = -0.55; // sharp pullback for RSI-2
    else if (i >= 180 && i < 230) delta = 0.45; // resumption
    else if (i >= 230) delta = -0.5; // downtrend

    const open = price;
    const close = Math.max(20, price + delta);
    const high = Math.max(open, close) + (i >= 80 && i < 120 ? 0.15 : 0.8);
    const low = Math.min(open, close) - (i >= 80 && i < 120 ? 0.15 : 0.8);
    const volume = i >= 120 && i < 170 ? 2800 : 1100;

    candles.push({
      timestamp: start + i * 3600000,
      open,
      high,
      low,
      close,
      volume
    });
    price = close;
  }
  return candles;
}

test('Top 5 historically proven strategies are registered and produce valid R:R signals', () => {
  const candles = makeMultiRegimeCandles(280);

  for (const id of NEW_IDS) {
    assert.ok(STRATEGY_CATALOG.some(s => s.id === id), `${id} should exist in STRATEGY_CATALOG`);
    const strat = createStrategy(id);
    assert.ok(strat && typeof strat.analyze === 'function');

    const engine = new BacktestEngine(strat, 10000, 0.5, true);
    const res = engine.run(candles, 'BTC/USDT');
    assert.equal(typeof res.profitFactor, 'number');
    assert.equal(typeof res.maxDrawdownPercent, 'number');

    for (let i = 70; i < candles.length; i++) {
      const sig = strat.analyze(candles.slice(0, i + 1));
      if (sig.type === 'BUY' || sig.type === 'SELL') {
        assert.ok(typeof sig.stopLoss === 'number' && Number.isFinite(sig.stopLoss));
        assert.ok(typeof sig.takeProfit === 'number' && Number.isFinite(sig.takeProfit));
        const risk = Math.abs(sig.price - sig.stopLoss);
        const reward = Math.abs(sig.takeProfit - sig.price);
        assert.ok(risk > 0);
        assert.ok(reward / risk >= 1.99, `${id} R:R should be >= 2.0, got ${(reward / risk).toFixed(2)}`);
      }
    }
  }
});

test('StrategyArena ranks all catalog strategies including the 5 historical quant engines', () => {
  const candles = makeMultiRegimeCandles(260);
  const report = runStrategyArena(candles, 'BTC/USDT', '1h');
  assert.equal(report.rankings.length, STRATEGY_CATALOG.length);
  for (const id of NEW_IDS) {
    assert.ok(report.rankings.some(r => r.strategyId === id), `Arena missing ${id}`);
  }
});
