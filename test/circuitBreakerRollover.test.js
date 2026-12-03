'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PaperTrader } = require('../dist/engine/paperTrader');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tw-cb-test-'));
}

function getYesterdayUtcKey() {
  const d = new Date(Date.now() - 86400_000);
  return d.toISOString().slice(0, 10);
}

function getTodayUtcKey() {
  return new Date().toISOString().slice(0, 10);
}

test('PaperTrader auto-clears yesterday daily circuitBreakerTriggered on new UTC day', () => {
  const dir = makeTempDir();
  try {
    const yesterday = getYesterdayUtcKey();
    const today = getTodayUtcKey();
    const saved = {
      running: true,
      paused: false,
      symbol: 'XAU/USD',
      timeframe: '5m',
      strategyId: 'multi_agent_council',
      initialBalance: 10000,
      cashBalance: 9486.72,
      lastPrice: 3660,
      equity: 9486.72,
      circuitBreakerTriggered: true,
      positions: [],
      trades: [],
      orders: [],
      rejectedSetups: [],
      logs: [],
      priceBySymbol: {},
      riskState: {
        dayKey: yesterday,
        dailyStartEquity: 9700,
        dailyPnl: -213.28,
        dailyPnlPercent: -2.2,
        dailyTradesCount: 15,
        consecutiveLosses: 3,
        lastLossAt: Date.now() - 3600_000,
        cooldownUntil: null,
        dailyProfitTargetHit: false,
        dailyLossLimitHit: true,
        emergencyShutdown: false,
        killSwitchReason: null,
        portfolioHeatPercent: 0
      }
    };
    fs.writeFileSync(path.join(dir, 'paper_state.json'), JSON.stringify(saved, null, 2));

    const trader = new PaperTrader('binance', dir);
    const state = trader.getState();

    assert.equal(state.riskState.dayKey, today);
    assert.equal(state.riskState.dailyLossLimitHit, false);
    assert.equal(state.riskState.emergencyShutdown, false);
    assert.equal(state.circuitBreakerTriggered, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PaperTrader preserves manual emergencyShutdown across UTC day rollover', () => {
  const dir = makeTempDir();
  try {
    const yesterday = getYesterdayUtcKey();
    const saved = {
      running: false,
      paused: true,
      symbol: 'XAU/USD',
      timeframe: '5m',
      strategyId: 'multi_agent_council',
      initialBalance: 10000,
      cashBalance: 9500,
      lastPrice: 3660,
      equity: 9500,
      circuitBreakerTriggered: true,
      positions: [],
      trades: [],
      orders: [],
      rejectedSetups: [],
      logs: [],
      priceBySymbol: {},
      riskState: {
        dayKey: yesterday,
        dailyStartEquity: 9700,
        dailyPnl: -200,
        dailyPnlPercent: -2.06,
        dailyTradesCount: 5,
        consecutiveLosses: 2,
        lastLossAt: Date.now() - 3600_000,
        cooldownUntil: null,
        dailyProfitTargetHit: false,
        dailyLossLimitHit: true,
        emergencyShutdown: true,
        killSwitchReason: 'Manual kill switch',
        portfolioHeatPercent: 0
      }
    };
    fs.writeFileSync(path.join(dir, 'paper_state.json'), JSON.stringify(saved, null, 2));

    const trader = new PaperTrader('binance', dir);
    const state = trader.getState();

    assert.equal(state.riskState.emergencyShutdown, true);
    assert.equal(state.circuitBreakerTriggered, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
