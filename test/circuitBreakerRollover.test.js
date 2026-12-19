'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PaperTrader } = require('../dist/engine/paperTrader');
const { MultiAgentTradingCouncil } = require('../dist/agents/tradingCouncil');
const { RiskManager } = require('../dist/engine/riskManager');
const { TelegramNotifier } = require('../dist/notifications/telegram');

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

test('MultiAgentTradingCouncil live evaluation uses wall-clock time so expired cooldown is not re-triggered by 1d candle timestamp', () => {
  const now = Date.now();
  const rm = new RiskManager(
    { maxConsecutiveLosses: 3, lossCooldownMinutes: 45 },
    10000,
    {
      dayKey: getTodayUtcKey(),
      dailyStartEquity: 10000,
      dailyTradesCount: 2,
      consecutiveLosses: 3,
      lastLossAt: now - 3600_000,
      cooldownUntil: now - 600_000
    },
    now
  );

  // Build 1d candles whose latest timestamp is 40 hours old
  const candles = [];
  const start = now - 70 * 86400_000;
  for (let i = 0; i < 65; i++) {
    const close = 100 + i * 0.5;
    candles.push({
      timestamp: start + i * 86400_000,
      open: close - 0.3,
      high: close + 0.8,
      low: close - 0.9,
      close,
      volume: 1000
    });
  }

  const council = new MultiAgentTradingCouncil();
  const decision = council.evaluate(candles, 'BTC/USDT', null, null, true, {
    equity: 10000,
    availableCash: 10000,
    openPositions: [],
    riskManager: rm
  });

  const hasCooldownVeto = decision.vetoReasons.some(r => /cooldown/i.test(r));
  assert.equal(hasCooldownVeto, false, `Unexpected cooldown veto: ${decision.vetoReasons.join('; ')}`);
  assert.equal(rm.getSnapshot(10000, []).dailyTradesCount, 2);
});

test('TelegramNotifier does not persist dedup entry when send fails', async () => {
  const dir = makeTempDir();
  const origFetch = global.fetch;
  try {
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ ok: false, description: 'Temporary Telegram error' })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } })
      };
    };

    const notifier = new TelegramNotifier(dir);
    notifier.configure({ enabled: true, botToken: '123456:TESTTOKEN', chatId: '1363004222', pollingEnabled: false });

    const first = await notifier.sendRawMessage('Retryable alert');
    assert.equal(first.ok, false);
    assert.equal(fs.existsSync(path.join(dir, '.tg_dedup.json')), false);

    const second = await notifier.sendRawMessage('Retryable alert');
    assert.equal(second.ok, true);
    assert.equal(calls, 2);
  } finally {
    global.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
