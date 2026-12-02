const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const {
  formatTradeOpenedHtml,
  formatTradeClosedHtml,
  formatDailyTradingReportHtml,
  formatSystemAlertHtml,
  fmtDuration
} = require('../dist/notifications/telegramTemplates');
const { TelegramNotifier } = require('../dist/notifications/telegram');

test('formatDuration calculates accurate human-readable durations', () => {
  assert.equal(fmtDuration(0, 45_000), '45s');
  assert.equal(fmtDuration(0, 3_665_000), '1h 1m 5s');
  assert.equal(fmtDuration(0, 90_000_000), '1d 1h');
});

test('formatTradeOpenedHtml renders institutional LONG and SHORT opened reports without inventing values', () => {
  const longHtml = formatTradeOpenedHtml({
    position: {
      id: 'pos_1',
      orderId: 'ord_1',
      symbol: 'SOL/USDT',
      side: 'LONG',
      entryPrice: 72.68,
      amount: 10,
      entryTime: Date.UTC(2026, 11, 2, 5, 0, 0),
      stopLoss: 71.50,
      takeProfit: 75.50
    },
    exchange: 'Binance',
    timeframe: '15m',
    strategyName: '15-Agent Quant Council',
    expectedRiskUsd: 50,
    tp1Price: 74.20,
    equity: 10000,
    availableBalance: 9273.20,
    marginUsed: 726.80,
    reason: 'SSL Sweep + VWAP Reclaim'
  });

  assert.ok(longHtml.includes('BUY ENTRY — LONG POSITION OPENED'));
  assert.ok(longHtml.includes('🟢🟩📈 BUY ENTRY / LONG'));
  assert.ok(longHtml.includes('$72.68'));
  assert.ok(longHtml.includes('ord_1'));
  assert.ok(longHtml.includes('IST'));

  const shortHtml = formatTradeOpenedHtml({
    position: {
      id: 'pos_2',
      orderId: 'ord_2',
      symbol: 'XAU/USD',
      side: 'SHORT',
      entryPrice: 3600,
      amount: 0.2,
      entryTime: Date.UTC(2026, 11, 2, 6, 0, 0),
      stopLoss: 3620,
      takeProfit: 3550
    },
    exchange: 'Binance Futures',
    timeframe: '15m',
    strategyName: '15-Agent Quant Council',
    expectedRiskUsd: 40,
    equity: 10000,
    availableBalance: 9280,
    marginUsed: 720
  });
  assert.ok(shortHtml.includes('SELL ENTRY — SHORT POSITION OPENED'));
  assert.ok(shortHtml.includes('🔴🟥📉 SELL ENTRY / SHORT'));
});

test('formatTradeClosedHtml distinguishes winning, losing, and partial exits accurately', () => {
  const winHtml = formatTradeClosedHtml({
    trade: {
      id: 'trd_win',
      entryTime: 1_700_000_000_000,
      exitTime: 1_700_003_600_000,
      symbol: 'SOL/USDT',
      entryPrice: 72.68,
      exitPrice: 75.00,
      amount: 10,
      grossPnl: 23.20,
      feesPaid: 0.60,
      pnl: 22.60,
      pnlPercent: 3.11,
      type: 'LONG',
      exitReason: 'Take Profit Hit',
      stopLoss: 71.50,
      takeProfit: 75.00,
      rMultiple: 1.91,
      mfePercent: 3.4,
      maePercent: -0.3
    },
    strategyName: '15-Agent Quant Council',
    equityAfter: 10022.60
  });
  assert.ok(winHtml.includes('🏆🏅🟢🟩📈 <b>WINNING TRADE CLOSED</b>'));
  assert.ok(winHtml.includes('1h'));
  assert.ok(winHtml.includes('+$22.60'));
  assert.ok(winHtml.includes('+1.91R'));

  const lossHtml = formatTradeClosedHtml({
    trade: {
      id: 'trd_loss',
      entryTime: 1_700_000_000_000,
      exitTime: 1_700_001_200_000,
      symbol: 'SOL/USDT',
      entryPrice: 72.68,
      exitPrice: 72.34,
      amount: 10,
      grossPnl: -3.40,
      feesPaid: 0.58,
      slippageCost: 0.12,
      pnl: -4.10,
      pnlPercent: -0.56,
      type: 'LONG',
      exitReason: 'Stop Loss Hit',
      stopLoss: 72.34,
      initialRisk: 0.34,
      rMultiple: -1.21,
      regime: 'SIDEWAYS'
    },
    strategyName: '15-Agent Quant Council',
    equityAfter: 9995.90,
    classification: 'NORMAL_STATISTICAL_VARIANCE'
  });
  assert.ok(lossHtml.includes('🩸💔🔴🟥📉 <b>LOSING TRADE CLOSED</b>'));
  assert.ok(lossHtml.includes('-$4.10'));
  assert.ok(lossHtml.includes('NORMAL_STATISTICAL_VARIANCE'));

  const partialHtml = formatTradeClosedHtml({
    trade: {
      id: 'trd_part',
      entryTime: 1_700_000_000_000,
      exitTime: 1_700_001_800_000,
      symbol: 'BTC/USDT',
      entryPrice: 60000,
      exitPrice: 60800,
      amount: 0.02,
      pnl: 15.5,
      pnlPercent: 1.29,
      type: 'LONG',
      exitReason: 'Partial TP (40% @ +1.6R)',
      partialExit: true,
      rMultiple: 1.6
    },
    strategyName: '15-Agent Quant Council',
    equityAfter: 10015.50
  });
  assert.ok(partialHtml.includes('PARTIAL PROFIT BOOKED'));
});

test('formatDailyTradingReportHtml & formatSystemAlertHtml render complete reports, and sendFormattedHtml deduplicates', async () => {
  const dailyHtml = formatDailyTradingReportHtml({
    dateLabel: '2026-12-02',
    startingEquity: 10000,
    closingEquity: 10250,
    report: {
      totalTrades: 5,
      winningTrades: 4,
      losingTrades: 1,
      winRate: 80,
      profitFactor: 4.5,
      netPnl: 250,
      netPnlPercent: 2.5,
      grossProfit: 310,
      grossLoss: 60,
      maxDrawdownUsd: 40,
      maxDrawdownPercent: 0.4,
      avgWinningTrade: 77.5,
      avgLosingTrade: 60,
      expectancy: 50,
      sharpeRatio: 2.4,
      sortinoRatio: 3.1,
      calmarRatio: 6.2,
      realizedRiskReward: 1.29,
      avgRMultiple: 1.5,
      maxConsecutiveWins: 4,
      maxConsecutiveLosses: 1,
      currentStreak: { type: 'WIN', count: 3 },
      totalFeesPaid: 8.5,
      totalSlippageCost: 2.1,
      totalSpreadCost: 1.0,
      byStrategy: [{ strategyId: 'multi_agent_council', trades: 5, wins: 4, losses: 1, winRate: 80, netPnl: 250, profitFactor: 4.5, avgRMultiple: 1.5 }],
      byAsset: {},
      byHourUtc: []
    }
  });
  assert.ok(dailyHtml.includes('DAILY TRADING REPORT'));
  assert.ok(dailyHtml.includes('+$250.00'));

  const alertHtml = formatSystemAlertHtml('🚨 RISK LIMIT REACHED', ['Daily loss limit 2% hit']);
  assert.ok(alertHtml.includes('🚨 RISK LIMIT REACHED'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-'));
  const notifier = new TelegramNotifier(tmpDir);
  notifier.configure({ enabled: true, botToken: 'fake-token', chatId: '123456' });

  const originalFetch = global.fetch;
  let sendCount = 0;
  global.fetch = async () => {
    sendCount += 1;
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const r1 = await notifier.sendFormattedHtml(alertHtml, 'KEY_1', 60_000);
    const r2 = await notifier.sendFormattedHtml(alertHtml, 'KEY_1', 60_000);
    assert.equal(r1.ok, true);
    assert.equal(r2.skipped, true);
    assert.equal(sendCount, 1);
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
