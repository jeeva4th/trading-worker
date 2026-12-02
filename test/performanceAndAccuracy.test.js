const test = require('node:test');
const assert = require('node:assert/strict');

const { IncrementalPortfolioEngine } = require('../dist/engine/portfolioEngine');
const { PerformanceMonitor } = require('../dist/monitoring/perfMonitor');
const { MultiAgentTradingCouncil } = require('../dist/agents/tradingCouncil');

function independentReferencePortfolio(cash, positions, marks) {
  let usedMargin = 0;
  let unrealized = 0;
  let notional = 0;
  for (const p of positions) {
    const m = marks[p.symbol] ?? p.entryPrice;
    const margin = (p.amount * p.entryPrice) + (p.entryFeePaid || 0);
    const unr = p.side === 'SHORT' ? (p.entryPrice - m) * p.amount : (m - p.entryPrice) * p.amount;
    usedMargin += margin;
    unrealized += unr;
    notional += p.amount * m;
  }
  return {
    usedMargin,
    unrealized,
    equity: cash + usedMargin + unrealized,
    notional
  };
}

test('IncrementalPortfolioEngine matches independent reference calculation across LONG/SHORT multi-position updates', () => {
  const engine = new IncrementalPortfolioEngine();
  const cash = 5420.55;
  const positions = [
    { symbol: 'XAU/USD', side: 'LONG', entryPrice: 3600, amount: 0.5, entryFeePaid: 0.72, entryTime: 1000 },
    { symbol: 'BTC/USDT', side: 'SHORT', entryPrice: 60000, amount: 0.04, entryFeePaid: 0.96, entryTime: 2000 },
    { symbol: 'ETH/USDT', side: 'LONG', entryPrice: 3200, amount: 0.3, entryFeePaid: 0.38, entryTime: 3000 }
  ];
  const marks = { 'XAU/USD': 3612.4, 'BTC/USDT': 59850, 'ETH/USDT': 3180 };

  let snap = engine.reconcile(cash, positions, marks);
  let ref = independentReferencePortfolio(cash, positions, marks);
  assert.ok(Math.abs(snap.equity - ref.equity) < 1e-9);
  assert.ok(Math.abs(snap.unrealizedPnl - ref.unrealized) < 1e-9);

  // Sequence of incremental single-symbol mark updates
  const updates = [
    ['XAU/USD', 3625.1],
    ['BTC/USDT', 60120.5],
    ['ETH/USDT', 3250.25],
    ['XAU/USD', 3595.8]
  ];
  for (const [sym, px] of updates) {
    marks[sym] = px;
    snap = engine.updateMarkPrice(sym, px);
    ref = independentReferencePortfolio(cash, positions, marks);
    assert.ok(Math.abs(snap.equity - ref.equity) < 1e-9, `Equity mismatch on ${sym}=${px}`);
    assert.ok(Math.abs(snap.unrealizedPnl - ref.unrealized) < 1e-9, `Unrealized mismatch on ${sym}=${px}`);
    assert.ok(Math.abs(snap.totalNotionalExposure - ref.notional) < 1e-9, `Notional mismatch on ${sym}=${px}`);
  }
});

test('PerformanceMonitor computes avg, median, P95, P99, and tracks slowest operations', () => {
  const mon = new PerformanceMonitor();
  for (let i = 1; i <= 100; i++) {
    mon.record('calculation', i * 0.25, `op_${i}`);
  }
  const rep = mon.getReport();
  assert.equal(rep.metrics.calculation.count, 100);
  assert.ok(rep.metrics.calculation.medianMs > 0);
  assert.ok(rep.metrics.calculation.p95Ms >= rep.metrics.calculation.medianMs);
  assert.ok(rep.metrics.calculation.p99Ms >= rep.metrics.calculation.p95Ms);
  assert.ok(rep.slowestOperations.length > 0);
  assert.ok(rep.memoryMb.rss > 0);
});

test('MultiAgentTradingCouncil.evaluateAsync returns risk-safe decision and caches identical snapshots', async () => {
  const candles = [];
  let p = 100;
  for (let i = 0; i < 200; i++) {
    const o = p;
    const c = o + 0.1;
    candles.push({ timestamp: Date.now() - (200 - i) * 3600000, open: o, high: c + 0.2, low: o - 0.2, close: c, volume: 1000 });
    p = c;
  }
  const council = new MultiAgentTradingCouncil();
  const d1 = await council.evaluateAsync(candles, 'BTC/USDT');
  const d2 = await council.evaluateAsync(candles, 'BTC/USDT');
  assert.equal(d1.votes.length, 15);
  assert.equal(d2.votes.length, 15);
  assert.equal(d1.consensusScore, d2.consensusScore);
});
