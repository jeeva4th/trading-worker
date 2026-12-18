const test = require('node:test');
const assert = require('node:assert/strict');

const { validateEntryLevels } = require('../dist/engine/entryValidation');
const { ConfluenceEntryEngine } = require('../dist/engine/confluenceEngine');
const { RiskManager } = require('../dist/engine/riskManager');
const { BacktestEngine } = require('../dist/engine/backtester');
const { TechnicalIndicators } = require('../dist/indicators');
const { MarketIntelligenceEngine } = require('../dist/intelligence/marketRegime');
const { createStrategy } = require('../dist/strategies');

function candles(n, fn) {
  const out = [];
  const base = Date.UTC(2026, 0, 5, 10, 0, 0); // Monday
  for (let i = 0; i < n; i++) {
    const c = fn(i);
    out.push({
      timestamp: base + i * 3600_000,
      open: c.open, high: c.high, low: c.low, close: c.close,
      volume: c.volume ?? 1000
    });
  }
  return out;
}

const uptrend = (n = 260) => candles(n, i => {
  const close = 100 + i * 0.08 + Math.sin(i / 6) * 0.4;
  return { open: close - 0.05, high: close + 0.25, low: close - 0.25, close, volume: 1000 + (i % 7) * 120 };
});

test('validateEntryLevels: percent-style levels cannot bypass min R:R or fee trap', () => {
  // tpPercent 0.5 / slPercent 1.0 at price 100 => 0.5R target
  const bad = validateEntryLevels({
    side: 'BUY', entryPrice: 100, stopLoss: 99, takeProfit: 100.5,
    minRiskRewardRatio: 2.0, roundTripCostFrac: 0.0013
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.reasons.some(r => r.includes('below minimum')));

  const feeTrap = validateEntryLevels({
    side: 'SELL', entryPrice: 100, stopLoss: 100.2, takeProfit: 99.6,
    minRiskRewardRatio: 2.0, roundTripCostFrac: 0.0013 // 13bps cost vs 20bps stop = 65% of 1R
  });
  assert.equal(feeTrap.valid, false);
  assert.ok(feeTrap.reasons.some(r => r.includes('Fee/slippage trap')));

  const good = validateEntryLevels({
    side: 'BUY', entryPrice: 100, stopLoss: 98, takeProfit: 104.4,
    minRiskRewardRatio: 2.0, roundTripCostFrac: 0.0013
  });
  assert.equal(good.valid, true);

  const noLevels = validateEntryLevels({ side: 'BUY', entryPrice: 100 });
  assert.equal(noLevels.valid, false);
});

test('confluence: tpPercent/slPercent that break R:R are rejected, not traded', () => {
  const res = ConfluenceEntryEngine.evaluate(uptrend(), 'BTC/USDT', {
    tpPercent: 0.5, slPercent: 1.0
  });
  assert.equal(res.passed, false);
  assert.equal(res.signal.type, 'HOLD');
});

test('confluence: flat market pinned at VWAP/POC earns no both-sides free points', () => {
  const flat = candles(260, () => ({ open: 100, high: 100.1, low: 99.9, close: 100, volume: 2000 }));
  const res = ConfluenceEntryEngine.evaluate(flat, 'BTC/USDT');
  assert.equal(res.passed, false);
  assert.ok(res.confidenceScore <= 40, `confidenceScore ${res.confidenceScore}`);
});

test('strategies and confluence survive empty candle input', () => {
  for (const id of ['multi_agent_council', 'alpha_quant', 'ema_vwap_liquidity', 'ensemble', 'adaptive', 'trend', 'reversion']) {
    const sig = createStrategy(id).analyze([]);
    assert.equal(sig.type, 'HOLD', id);
  }
  const res = ConfluenceEntryEngine.evaluate([], 'BTC/USDT');
  assert.equal(res.passed, false);
});

test('every ENTRY signal carries SL/TP on the correct side; EXIT never masquerades', () => {
  const series = [
    uptrend(),
    candles(260, i => { // downtrend
      const close = 140 - i * 0.08 + Math.sin(i / 6) * 0.4;
      return { open: close + 0.05, high: close + 0.25, low: close - 0.25, close, volume: 1200 };
    }),
    candles(260, i => { // range
      const close = 100 + Math.sin(i / 4) * 2;
      return { open: close, high: close + 0.3, low: close - 0.3, close, volume: 900 };
    })
  ];
  for (const id of ['alpha_quant', 'ema_vwap_liquidity', 'ensemble', 'adaptive', 'trend', 'reversion']) {
    for (const s of series) {
      // walk the series so triggers actually fire somewhere
      for (let end = 220; end <= s.length; end += 5) {
        const sig = createStrategy(id).analyze(s.slice(0, end));
        if (sig.type !== 'HOLD' && sig.intent !== 'EXIT') {
          assert.ok(sig.stopLoss !== undefined && sig.takeProfit !== undefined,
            `${id} ${sig.type} ENTRY without SL/TP: ${sig.reason}`);
          if (sig.type === 'BUY') assert.ok(sig.stopLoss < sig.price && sig.takeProfit > sig.price, id);
          if (sig.type === 'SELL') assert.ok(sig.stopLoss > sig.price && sig.takeProfit < sig.price, id);
          const rr = Math.abs(sig.takeProfit - sig.price) / Math.abs(sig.price - sig.stopLoss);
          assert.ok(rr >= 1.99, `${id} ENTRY R:R ${rr.toFixed(2)} < 2: ${sig.reason}`);
        }
      }
    }
  }
});

test('RiskManager: NaN config cannot disable limits; invalid entry rejected', () => {
  const rm = new RiskManager({
    riskPerTradePercent: NaN, maxDailyTrades: 1000, maxOpenPositions: 99,
    minRiskRewardRatio: 0.5, maxDailyLossPercent: Infinity
  }, 10000);
  const cfg = rm.getConfig();
  assert.ok(Number.isFinite(cfg.riskPerTradePercent));
  assert.ok(cfg.maxDailyTrades <= 50);
  assert.ok(cfg.maxOpenPositions <= 5);
  assert.ok(cfg.minRiskRewardRatio >= 1.5);
  assert.ok(Number.isFinite(cfg.maxDailyLossPercent));

  const bad = rm.evaluateEntry({
    symbol: 'BTC/USDT', side: 'LONG', entryPrice: NaN,
    stopLoss: 95, takeProfit: 112, currentEquity: 10000, openPositions: []
  });
  assert.equal(bad.allowed, false);
});

test('volume SMA is a true SMA and RVOL baseline excludes the current bar', () => {
  const cs = candles(25, i => ({ open: 100, high: 101, low: 99, close: 100, volume: i === 24 ? 10000 : 100 }));
  const sma = TechnicalIndicators.getVolumeSMA(cs, 20);
  // last window = 19 bars of 100 + the 10000 spike
  assert.ok(Math.abs(sma[sma.length - 1] - (1900 + 10000) / 20) < 1e-9);
  assert.equal(TechnicalIndicators.getPriorVolumeAverage(cs, 20), 100);
});

test('low-volatility CAPITAL_PRESERVATION regime is not tradeable', () => {
  const flat = candles(260, i => {
    const close = 100 + Math.sin(i / 9) * 0.05;
    return { open: close, high: close + 0.02, low: close - 0.02, close, volume: 1000 };
  });
  const regime = MarketIntelligenceEngine.analyze(flat, 'BTC/USDT');
  if (regime.recommendedStrategy === 'CAPITAL_PRESERVATION') {
    assert.equal(regime.tradeable, false);
  }
});

test('backtester: EXIT-only and level-less signals never open positions (both sides)', () => {
  const exitOnly = {
    name: 'exit-only',
    analyze: cs => ({ type: 'SELL', intent: 'EXIT', price: cs[cs.length - 1].close, timestamp: cs[cs.length - 1].timestamp, reason: 'exit' })
  };
  const levellessBuy = {
    name: 'levelless-buy',
    analyze: cs => ({ type: 'BUY', price: cs[cs.length - 1].close, timestamp: cs[cs.length - 1].timestamp, reason: 'no levels' })
  };
  for (const strat of [exitOnly, levellessBuy]) {
    const res = new BacktestEngine(strat, 10000).run(uptrend(300), 'BTC/USDT');
    assert.equal(res.totalTrades, 0, strat.name);
  }
});

test('RiskManager: day-roll is monotonic and weekly breaker survives restart', () => {
  const today = Date.UTC(2026, 5, 2, 12, 0, 0);
  const yesterday = today - 24 * 3600_000;
  const rm = new RiskManager({}, 10000, undefined, today);
  rm.recordTradeOpened(10000, today);
  rm.recordTradeClosed(-500, 9500, today); // -5% daily -> breaker
  const blocked = rm.evaluateEntry({
    symbol: 'BTC/USDT', side: 'LONG', entryPrice: 100, stopLoss: 95,
    takeProfit: 112, currentEquity: 9500, openPositions: [], now: yesterday
  });
  assert.equal(blocked.allowed, false, 'past timestamp must not reset daily breaker');
  assert.equal(rm.getSnapshot(9500, [], today).dailyTradesCount, 1);

  const snap = rm.getSnapshot(9400, [], today);
  const restored = new RiskManager({}, 9400, snap, today);
  assert.equal(restored.getSnapshot(9400, [], today).weeklyLossLimitHit, snap.weeklyLossLimitHit);
});

test('RiskManager: cooldown 0 does not permanently block; conviction cannot exceed profile risk', () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const rm = new RiskManager({ lossCooldownMinutes: 0, maxConsecutiveLosses: 2 }, 10000, undefined, now);
  rm.recordTradeClosed(-10, 9990, now);
  rm.recordTradeClosed(-10, 9980, now + 1000);
  const res = rm.evaluateEntry({
    symbol: 'BTC/USDT', side: 'LONG', entryPrice: 100, stopLoss: 95,
    takeProfit: 112, currentEquity: 9980, openPositions: [], now: now + 2000
  });
  assert.equal(res.allowed, true);
  const size = rm.calculatePositionSize({
    equity: 10000, availableCash: 10000, entryPrice: 100, stopLoss: 95,
    openPositions: [], convictionMultiplier: 1.35
  });
  assert.ok(size.riskUsd <= 50.01, `riskUsd ${size.riskUsd} exceeds 0.5% profile risk`);
});
