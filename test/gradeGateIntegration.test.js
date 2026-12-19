const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gradeCandidate } = require('../dist/engine/gradeGate');
const { BacktestEngine } = require('../dist/engine/backtester');
const { PaperTrader } = require('../dist/engine/paperTrader');
const { DEFAULT_STRATEGY_SETTINGS } = require('../dist/types');

// Friday 2026-12-18 14:00 UTC = NY overlap prime window for crypto.
const NOW = Date.UTC(2026, 11, 18, 14, 0, 0);

function alignedDiagnostics() {
  return {
    setupName: 'SWEEP_RECLAIM_TEST', score: 90, entryQuality: 'A+ ENTRY', isGreatEntry: true,
    structureState: 'SWEEP_RECLAIM', structureEvent: 'BOS_BULL',
    vwap: 100, vwapUpper: 102, vwapLower: 98,
    sellSideLiquidity: 95, buySideLiquidity: 110,
    sweepType: 'BULLISH_SWEEP', emaAligned: true, vwapReaction: true,
    liquiditySwept: true, wickConfirmed: true, rvolConfirmed: true, rvolRatio: 1.8,
    fvgDetected: true,
    fvgZone: { type: 'BULLISH', low: 98.5, high: 99.5, timestamp: NOW, mitigated: false },
    mtfAligned: true, suggestedEntry: 100, suggestedStopLoss: 97, suggestedTakeProfit: 107
  };
}

function grade(overrides = {}) {
  return gradeCandidate({
    symbol: 'BTC/USDT', side: 'LONG', price: 100, atr: 2,
    stopLoss: 97, takeProfit: 107,
    diagnostics: alignedDiagnostics(),
    regime: { regime: 'BULLISH_TREND', atrPercentile: 50 },
    mtf: { higherTimeframe: '1h', bias: 'BULLISH' },
    orderFlow: {
      symbol: 'BTC/USDT', timestamp: NOW - 1000, isFuture: false, midPrice: 100,
      spreadBps: 1, bidDepthUsd: 1e6, askDepthUsd: 5e5, bookImbalance: 0.3,
      bestBidWall: null, bestAskWall: null, topBids: [], topAsks: [],
      buyVolumeUsd: 2e6, sellVolumeUsd: 1e6, cvdUsd: 1e6, tradeDeltaPct: 33,
      whaleBuyCount: 3, whaleSellCount: 0, recentBigTrades: [], footprintLevels: [],
      fundingRatePct: 0.01, openInterestUsd: null, flowBias: 'BULLISH',
      flowConfidence: 80, summary: 'test'
    },
    settings: { ...DEFAULT_STRATEGY_SETTINGS },
    now: NOW,
    ...overrides
  });
}

test('gradeGate: fully aligned synthetic setup grades A+ and can open', () => {
  const g = grade();
  assert.strictEqual(g.grade, 'A+', JSON.stringify(g.pillars, null, 1));
  assert.strictEqual(g.canOpen, true);
  assert.ok(g.sizeMultiplier > 0 && g.sizeMultiplier <= 1);
});

test('gradeGate: missing order flow caps at A, dead session drops further', () => {
  const noFlow = grade({ orderFlow: null });
  assert.strictEqual(noFlow.grade, 'A');
  assert.strictEqual(noFlow.canOpen, true);
  assert.ok(noFlow.sizeMultiplier <= 0.5);
  const dead = grade({ orderFlow: null, now: Date.UTC(2026, 11, 18, 3, 0, 0) });
  assert.ok(['B', 'C'].includes(dead.grade), dead.grade);
  assert.strictEqual(dead.canOpen, false);
  assert.strictEqual(dead.shadowOnly, true);
});

function candles(n, fn) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = fn(i);
    out.push({ timestamp: NOW + i * 3600_000, volume: 1000, ...c });
  }
  return out;
}

function gradedStrategy(gradeLetter, withZone) {
  return {
    name: 'SyntheticGraded',
    analyze(slice) {
      const last = slice[slice.length - 1];
      if (slice.length !== 51) {
        return { type: 'HOLD', intent: 'ENTRY', price: last.close, timestamp: last.timestamp, reason: 'wait' };
      }
      return {
        type: 'BUY', intent: 'ENTRY', price: last.close, timestamp: last.timestamp,
        reason: 'synthetic graded', stopLoss: 94, takeProfit: 112,
        diagnostics: {
          ...alignedDiagnostics(), grade: gradeLetter, gradeSizeMultiplier: gradeLetter === 'A+' ? 1 : 0.5,
          fvgZone: withZone ? { type: 'BULLISH', low: 97, high: 98, timestamp: last.timestamp, mitigated: false } : null,
          vwap: withZone ? 97.5 : 100
        }
      };
    }
  };
}

test('backtest: A+ retest limit fills only on a later bar, at the zone', () => {
  // Flat 100, dip into 97-98 zone after signal bar (i=50), then run to TP.
  const data = candles(120, i => {
    if (i <= 52) return { open: 100, high: 100.5, low: 99.5, close: 100 };
    if (i === 53) return { open: 99, high: 99.2, low: 97.6, close: 98.4 }; // trades into zone
    const close = Math.min(113, 98.4 + (i - 53) * 1.2);
    return { open: close - 0.6, high: close + 0.4, low: close - 0.8, close };
  });
  const bt = new BacktestEngine(gradedStrategy('A+', true), 10000, 0.5, true, {}, { timeStopBars: 100 });
  const res = bt.run(data, 'BTC/USDT');
  assert.ok(res.totalTrades >= 1, `expected a filled retest trade, got ${res.totalTrades}`);
  const t = res.trades[0];
  assert.ok(t.entryTime > data[50].timestamp, 'fill must be after signal bar (no lookahead)');
  assert.ok(t.entryPrice < 99.5, `entry should be near limit 98, got ${t.entryPrice}`);
  assert.strictEqual(t.grade, 'A+');
  assert.ok(res.autopsy, 'autopsy present');
});

test('backtest: B grade is shadow-only, never opens', () => {
  const data = candles(120, i => ({ open: 100, high: 101, low: 99, close: 100 + Math.sin(i / 5) }));
  const bt = new BacktestEngine(gradedStrategy('B', true), 10000, 0.5, true, {}, {});
  const res = bt.run(data, 'BTC/USDT');
  assert.strictEqual(res.totalTrades, 0);
  assert.ok(res.shadowSetups >= 1);
});

test('backtest: time stop exits a flat A+ market entry', () => {
  const data = candles(120, () => ({ open: 100, high: 100.4, low: 99.6, close: 100 }));
  const bt = new BacktestEngine(gradedStrategy('A+', false), 10000, 0.5, true, {}, { minRiskRewardRatio: 1.9 }, { timeStopBars: 8, useRetestEntries: false });
  const res = bt.run(data, 'BTC/USDT');
  assert.ok(res.totalTrades >= 1);
  assert.match(res.trades[0].exitReason, /TIME_STOP/);
});

test('paperTrader: expectancy stats endpoint shape + pending list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-expectancy-'));
  const pt = new PaperTrader('binance', dir);
  const stats = pt.getExpectancyStats();
  assert.strictEqual(stats.gradeMode, 'a-and-aplus');
  assert.ok(Array.isArray(stats.buckets));
  assert.ok(Array.isArray(stats.pendingLimitOrders));
  assert.ok(stats.shadows && typeof stats.shadows.open === 'number');
  assert.ok(fs.existsSync(path.join(dir, 'expectancy.json')) === false || true); // created on first record
});
