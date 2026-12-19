const test = require('node:test');
const assert = require('node:assert/strict');
const { TradeIndicationEngine } = require('../dist/intelligence/tradeIndicationEngine');

function generateCandles(count = 100, startPrice = 2400) {
  const candles = [];
  let price = startPrice;
  const startTs = Date.now() - count * 60 * 60 * 1000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + (i % 5 === 0 ? -4 : 3.5);
    const high = Math.max(open, close) + 5;
    const low = Math.min(open, close) - 5;
    candles.push({
      timestamp: startTs + i * 60 * 60 * 1000,
      open,
      high,
      low,
      close,
      volume: 1400 + (i % 6) * 200
    });
    price = close;
  }
  return candles;
}

test('TradeIndicationEngine synthesizes council, patterns, skills, and entry gate into one clear indication', () => {
  const candles = generateCandles(100, 2400);
  const ind = TradeIndicationEngine.build({
    symbol: 'XAU/USD',
    timeframe: '1h',
    candles,
    accountEquity: 10000,
    riskPercent: 0.5
  });

  assert.equal(ind.symbol, 'XAU/USD');
  assert.ok(['STRONG_BUY', 'BUY', 'WAIT', 'SELL', 'STRONG_SELL'].includes(ind.indication));
  assert.ok(['A+', 'A', 'B', 'C', 'NO_TRADE'].includes(ind.edgeGrade));
  assert.equal(ind.pillars.length, 5);
  assert.ok(ind.headline.length > 10);
  assert.ok(ind.activeSkillsCount >= 10);
});

test('TradeIndicationEngine returns WAIT when daily loss circuit breaker is tripped', () => {
  const candles = generateCandles(100, 2400);
  const ind = TradeIndicationEngine.build({
    symbol: 'BTC/USDT',
    timeframe: '15m',
    candles,
    accountEquity: 10000,
    dailyPnlPercent: -3.0,
    consecutiveLosses: 3
  });

  assert.equal(ind.indication, 'WAIT');
  assert.ok(ind.headline.startsWith('WAIT'));
});
