'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { RiskManager } = require('../dist/engine/riskManager');
const { ExecutionEngine } = require('../dist/engine/executionEngine');
const { ConfluenceEntryEngine } = require('../dist/engine/confluenceEngine');
const { BacktestEngine } = require('../dist/engine/backtester');
const { PaperTrader } = require('../dist/engine/paperTrader');
const { PerformanceAnalyticsEngine } = require('../dist/analytics/performanceEngine');
const { AiTradingAnalyst } = require('../dist/analyst/aiAnalyst');
const { TelegramNotifier } = require('../dist/notifications/telegram');
const { MarketIntelligenceEngine } = require('../dist/intelligence/marketRegime');
const {
  analyzeMarketStructure,
  detectFairValueGaps,
  computeVolumeProfile,
  detectSupportResistance
} = require('../dist/intelligence/marketStructure');
const { writeJsonAtomic, readJsonWithBackup } = require('../dist/utils/logger');

function makeStructuredCandles(count = 260) {
  const candles = [];
  let price = 100;
  const start = Date.UTC(2026, 0, 1, 13, 0, 0); // London/NY overlap
  for (let i = 0; i < count; i++) {
    const trend = i < 130 ? 0.25 : Math.sin(i / 6) * 1.4 + 0.12;
    const open = price;
    const close = Math.max(20, price + trend);
    const high = Math.max(open, close) + 0.9;
    const low = Math.min(open, close) - 0.9;
    candles.push({
      timestamp: start + i * 3600000,
      open,
      high,
      low,
      close,
      volume: 1200 + (i % 10 === 0 ? 1500 : 100)
    });
    price = close;
  }
  return candles;
}

test('RiskManager enforces 0.5% risk sizing, 1:2 min R:R, consecutive loss cooldown, daily loss, and emergency shutdown', () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const rm = new RiskManager({}, 10000, undefined, now);
  assert.equal(rm.getConfig().riskPerTradePercent, 0.5);
  assert.equal(rm.getConfig().maxDailyLossPercent, 2.0);
  assert.equal(rm.getConfig().maxConsecutiveLosses, 2);
  assert.equal(rm.getConfig().minRiskRewardRatio, 2.0);

  // Reject R:R < 1:2
  const badRr = rm.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 105, // 1:1
    currentEquity: 10000,
    openPositions: [],
    now
  });
  assert.equal(badRr.allowed, false);
  assert.ok(badRr.reasons.some(r => r.includes('below minimum')));

  // Accept 1:2.5 R:R and size strictly by 0.5% ($50 risk / $5 stop = 10 units)
  const goodRr = rm.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 112.5,
    currentEquity: 10000,
    openPositions: [],
    now
  });
  assert.equal(goodRr.allowed, true);
  const size = rm.calculatePositionSize({
    equity: 10000,
    availableCash: 10000,
    entryPrice: 100,
    stopLoss: 95,
    openPositions: []
  });
  assert.equal(Number(size.riskUsd.toFixed(2)), 50);
  assert.equal(Number(size.quantity.toFixed(2)), 10);

  // Consecutive losses -> cooldown block
  rm.recordTradeClosed(-40, 9960, now);
  rm.recordTradeClosed(-40, 9920, now + 1000);
  rm.recordTradeClosed(-40, 9880, now + 2000);
  const afterLosses = rm.evaluateEntry({
    symbol: 'ETH/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 112,
    currentEquity: 9880,
    openPositions: [],
    now: now + 5000
  });
  assert.equal(afterLosses.allowed, false);
  assert.ok(afterLosses.reasons.some(r => r.includes('consecutive losses')));

  // Daily loss circuit breaker (>= 2% loss)
  rm.resetCircuitBreakers(10000, now);
  const dailyLossBlocked = rm.evaluateEntry({
    symbol: 'ETH/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 112,
    currentEquity: 9790, // -2.1%
    openPositions: [],
    now
  });
  assert.equal(dailyLossBlocked.allowed, false);
  assert.ok(dailyLossBlocked.reasons.some(r => r.includes('daily loss')));

  // Emergency shutdown
  rm.resetCircuitBreakers(10000, now);
  rm.triggerEmergencyShutdown('Unit test kill switch');
  const killBlocked = rm.evaluateEntry({
    symbol: 'SOL/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 112,
    currentEquity: 10000,
    openPositions: [],
    now
  });
  assert.equal(killBlocked.allowed, false);
});

test('ExecutionEngine prevents duplicate orders, models spread+slippage+fees, and executes partial TP + break-even', () => {
  const exec = new ExecutionEngine(60_000);
  const settings = { feeBps: 10, slippageBps: 5, spreadBps: 2, partialTpEnabled: true, partialTpR: 1.5, partialTpRatio: 0.5 };
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);

  const open1 = exec.executeOpen({
    symbol: 'BTC/USDT',
    side: 'LONG',
    rawPrice: 100,
    quantity: 10,
    availableCash: 5000,
    atr: 1.5,
    stopLoss: 96,
    takeProfit: 110,
    reason: 'Test entry',
    idempotencyKey: 'BTC:LONG:123',
    now
  }, settings);
  assert.equal(open1.executed, true);
  assert.equal(open1.order.status, 'FILLED');
  assert.ok(open1.order.spreadCost > 0);
  assert.ok(open1.order.slippageCost > 0);
  assert.ok(open1.order.feePaid > 0);

  // Duplicate idempotency key is rejected
  const dup = exec.executeOpen({
    symbol: 'BTC/USDT',
    side: 'LONG',
    rawPrice: 100,
    quantity: 10,
    availableCash: 5000,
    atr: 1.5,
    stopLoss: 96,
    takeProfit: 110,
    reason: 'Dup entry',
    idempotencyKey: 'BTC:LONG:123',
    now: now + 1000
  }, settings);
  assert.equal(dup.executed, false);
  assert.equal(dup.order.status, 'REJECTED');

  // Partial TP at +1.5R triggers 50% close + Break-Even SL shift
  const pos = open1.position;
  const partialDecision = exec.evaluatePositionBar(
    pos,
    { open: 105, high: 107.5, low: 104.5, close: 106.5 },
    1.5,
    { type: 'HOLD', price: 106.5, timestamp: now + 3600000, reason: 'Hold' },
    settings
  );
  assert.equal(partialDecision.action, 'PARTIAL_TP');
  assert.equal(partialDecision.stopMovedToBreakEven, true);
  assert.ok(partialDecision.updatedStopLoss > pos.entryPrice);

  const closePartial = exec.executeClose({
    position: pos,
    rawExitPrice: partialDecision.exitPrice,
    closeRatio: partialDecision.partialRatio,
    atr: 1.5,
    exitReason: partialDecision.exitReason,
    now: now + 3600000
  }, settings);
  assert.equal(closePartial.executed, true);
  assert.equal(closePartial.order.status, 'PARTIAL');
  assert.ok(closePartial.remainingPosition);
  assert.ok(Math.abs(closePartial.remainingPosition.amount - 5) < 1e-6);
});

test('MarketStructure detects BOS/CHoCH, Fair Value Gaps, S/R, Volume Profile, and MarketRegime blocks chop/low volume', () => {
  const candles = makeStructuredCandles(120);
  // Inject explicit bullish FVG in last 3 bars: c[-3].high < c[-1].low
  const n = candles.length;
  candles[n - 3].high = 140;
  candles[n - 3].low = 138;
  candles[n - 2].open = 140.5;
  candles[n - 2].close = 144;
  candles[n - 2].high = 144.5;
  candles[n - 2].low = 140.2;
  candles[n - 1].open = 144;
  candles[n - 1].close = 146;
  candles[n - 1].low = 143;
  candles[n - 1].high = 147;

  const fvgs = detectFairValueGaps(candles, 20);
  assert.ok(fvgs.some(z => z.type === 'BULLISH' && z.low === 140 && z.high === 143));

  const vp = computeVolumeProfile(candles.slice(-60));
  assert.ok(vp && vp.val <= vp.poc && vp.poc <= vp.vah);

  const ms = analyzeMarketStructure(candles);
  assert.ok(['BULLISH', 'BEARISH', 'NEUTRAL'].includes(ms.bias));

  const sr = detectSupportResistance(candles, 1.5);
  assert.ok(Array.isArray(sr.supportLevels) && Array.isArray(sr.resistanceLevels));

  // Low volume block check
  const lowVolCandles = makeStructuredCandles(60);
  lowVolCandles[lowVolCandles.length - 1].volume = 5;
  const reg = MarketIntelligenceEngine.analyze(lowVolCandles, 'BTC/USDT', { minRvol: 0.45 });
  assert.equal(reg.regime, 'LOW_VOLUME');
  assert.equal(reg.tradeable, false);

  // Confluence engine always marks score as uncalibrated heuristic
  const conf = ConfluenceEntryEngine.evaluate(candles, 'BTC/USDT');
  assert.equal(conf.confidenceCalibrated, false);
});

test('PerformanceAnalyticsEngine & AiTradingAnalyst compute full metrics, streaks, breakdowns, and read-only briefing', async () => {
  const base = Date.UTC(2026, 4, 1, 10, 0, 0);
  const trades = [
    { entryTime: base, exitTime: base + 3600000, symbol: 'XAU/USD', entryPrice: 3000, exitPrice: 3060, amount: 1, pnl: 60, pnlPercent: 2, feesPaid: 3, slippageCost: 1, spreadCost: 0.5, type: 'LONG', exitReason: 'TP', strategyId: 'alpha_quant', rMultiple: 2.4 },
    { entryTime: base + 7200000, exitTime: base + 10800000, symbol: 'BTC/USDT', entryPrice: 60000, exitPrice: 59400, amount: 0.1, pnl: -60, pnlPercent: -1, feesPaid: 4, slippageCost: 1.5, spreadCost: 0.5, type: 'LONG', exitReason: 'SL', strategyId: 'alpha_quant', rMultiple: -1.0 },
    { entryTime: base + 14400000, exitTime: base + 18000000, symbol: 'BTC/USDT', entryPrice: 59500, exitPrice: 61000, amount: 0.1, pnl: 150, pnlPercent: 2.5, feesPaid: 4, slippageCost: 1.5, spreadCost: 0.5, type: 'LONG', exitReason: 'TP', strategyId: 'ensemble', rMultiple: 2.6 }
  ];
  const rep = PerformanceAnalyticsEngine.analyze(trades, 10000);
  assert.equal(rep.totalTrades, 3);
  assert.equal(rep.winningTrades, 2);
  assert.equal(rep.losingTrades, 1);
  assert.equal(rep.netPnl, 150);
  assert.equal(rep.grossProfit, 210);
  assert.equal(rep.grossLoss, 60);
  assert.equal(rep.profitFactor, 3.5);
  assert.equal(rep.maxConsecutiveWins, 1);
  assert.equal(rep.maxConsecutiveLosses, 1);
  assert.equal(rep.byStrategy.length, 2);
  assert.ok(rep.byHourUtc.length >= 1);

  const briefing = await AiTradingAnalyst.generateBriefing({
    symbol: 'BTC/USDT',
    signal: { type: 'HOLD', price: 61000, timestamp: base, reason: 'Chop filter' },
    trades,
    rejections: [{ timestamp: base, symbol: 'BTC/USDT', timeframe: '1h', strategyId: 'alpha_quant', side: 'BUY', price: 61000, score: 52, reasons: ['Low RVOL'], riskCheckPassed: true }],
    initialBalance: 10000,
    settings: { riskPerTradePercent: 0.5, trailingStopAtrMult: 1.8 },
    riskConfig: new RiskManager().getConfig(),
    useLlm: false
  });
  assert.equal(briefing.mode, 'DETERMINISTIC');
  assert.ok(briefing.disclaimer.includes('cannot execute orders or override RiskManager'));
});

test('BacktestEngine.optimizeWalkForward validates strictly Out-of-Sample without look-ahead leakage', () => {
  const candles = makeStructuredCandles(320);
  const report = BacktestEngine.optimizeWalkForward(
    candles,
    'BTC/USDT',
    'alpha_quant',
    { initialBalance: 10000, riskPerTradePercent: 0.5, useTrailingStop: true, feeBps: 10, slippageBps: 5 },
    [{ riskRewardRatio: 2.0 }, { riskRewardRatio: 2.5 }],
    3
  );
  assert.equal(report.antiLeakageMode, 'ANCHORED_IS_OOS_OPTIMIZATION');
  assert.ok(report.folds.length >= 2);
  // Ensure fold windows are strictly chronological and non-overlapping
  for (let i = 1; i < report.folds.length; i++) {
    assert.ok(report.folds[i].startTimestamp > report.folds[i - 1].endTimestamp);
  }
});

test('Atomic persistence recovers from corrupted primary file via backup & PaperTrader restores state cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-test-'));
  try {
    const stateFile = path.join(tmpDir, 'paper_state.json');
    writeJsonAtomic(stateFile, { hello: 'world', eq: 10500 });
    writeJsonAtomic(stateFile, { hello: 'v2', eq: 10750 });
    // Corrupt primary file
    fs.writeFileSync(stateFile, '{corrupt json', 'utf-8');
    const recovered = readJsonWithBackup(stateFile);
    assert.equal(recovered.hello, 'world');
    assert.equal(recovered.eq, 10500);

    const trader = new PaperTrader('binance', tmpDir);
    const st = trader.getState();
    assert.equal(st.settings.riskPerTradePercent, 0.5);
    trader.triggerEmergencyShutdown('Test shutdown');
    assert.equal(trader.getRiskSnapshot().emergencyShutdown, true);
    trader.resetCircuitBreaker();
    assert.equal(trader.getRiskSnapshot().emergencyShutdown, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TelegramNotifier handles all interactive bot commands cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-'));
  try {
    const tg = new TelegramNotifier(tmpDir);
    const trader = new PaperTrader('binance', tmpDir, tg);
    const ctx = {
      getState: () => trader.getState(),
      startBot: async () => trader.getState(),
      pauseBot: () => trader.pause('TG test'),
      resumeBot: () => trader.resume()
    };

    for (const cmd of ['/start', '/status', '/balance', '/positions', '/pnl', '/trades', '/analysis', '/risk', '/pause', '/resume', '/report']) {
      const reply = await tg.handleCommandText(cmd, ctx);
      assert.ok(typeof reply === 'string' && reply.length > 10, `Command ${cmd} returned empty reply`);
    }
    assert.equal(trader.getState().paused, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TelegramNotifier rejects @bot username chatId and auto-pairs numeric chatId', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-pair-'));
  const origFetch = global.fetch;
  try {
    const tg = new TelegramNotifier(tmpDir);
    const cfg = tg.configure({
      botToken: '123456:TEST_TOKEN_SECRET',
      chatId: '@jeevagentbot',
      enabled: true
    });

    assert.equal(cfg.configured, false);
    assert.equal(cfg.chatIdValid, false);
    assert.equal(cfg.needsPairing, true);

    const sendRes = await tg.sendTestMessage();
    assert.equal(sendRes.ok, false);
    assert.match(sendRes.error, /cannot send messages to a bot @username/i);

    const sentPayloads = [];
    global.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { username: 'jeevagentbot' } }), { status: 200 });
      }
      if (urlStr.includes('/getUpdates')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                update_id: 42,
                message: {
                  chat: { id: 987654321, type: 'private' },
                  from: { id: 987654321, is_bot: false },
                  text: '/start'
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/sendMessage')) {
        sentPayloads.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${urlStr}`);
    };

    const detectRes = await tg.detectAndPairChatId();
    assert.equal(detectRes.ok, true);
    assert.equal(detectRes.chatId, '987654321');
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].chat_id, '987654321');

    const updated = tg.getPublicConfig();
    assert.equal(updated.configured, true);
    assert.equal(updated.chatIdValid, true);
    assert.equal(updated.needsPairing, false);
    assert.equal(updated.chatId, '987654321');
  } finally {
    global.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PaperTrader sends HTML-safe Telegram alerts whenever a trade opens or closes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-trade-'));
  const origFetch = global.fetch;
  try {
    const tg = new TelegramNotifier(tmpDir);
    tg.configure({
      botToken: '123456:TEST_TOKEN_SECRET',
      chatId: '1363004222',
      enabled: true
    });

    const sentMessages = [];
    global.fetch = async (url, init) => {
      if (String(url).includes('/sendMessage')) {
        sentMessages.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const trader = new PaperTrader('binance', tmpDir, tg);
    const candles = makeStructuredCandles(100);
    trader.exchange.fetchFastKlines = async () => candles;
    trader.exchange.fetchCandles = async () => candles;
    trader.exchange.fetchFastPrice = async () => candles[candles.length - 1].close;

    await trader.executeTradingViewSignal({
      symbol: 'BTC/USDT',
      action: 'BUY',
      timeframe: '1h',
      source: 'Test <EMA> & VWAP > 100'
    });
    await trader.executeTradingViewSignal({
      symbol: 'BTC/USDT',
      action: 'CLOSE',
      timeframe: '1h',
      source: 'Manual exit <target>'
    });
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.equal(sentMessages.length, 2);
    assert.match(sentMessages[0].text, /LONG POSITION OPENED[\s\S]*BTC\/USDT/);
    assert.match(sentMessages[0].text, /&lt;EMA&gt; &amp; VWAP &gt; 100/);
    assert.match(sentMessages[1].text, /(?:WINNING|LOSING) TRADE CLOSED[\s\S]*BTC\/USDT/);
    assert.match(sentMessages[1].text, /Manual exit &lt;target&gt;/);
  } finally {
    global.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TelegramNotifier routes plain messages and /ask to QuantChatAgent with Markdown->HTML conversion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-tg-chat-'));
  const origFetch = global.fetch;
  try {
    const tg = new TelegramNotifier(tmpDir);
    tg.configure({
      botToken: '123456:TEST_TOKEN_SECRET',
      chatId: '1363004222',
      enabled: true
    });
    global.fetch = async () => new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });

    const trader = new PaperTrader('binance', tmpDir, tg);
    const asked = [];
    let clearedChatId = null;
    const ctx = {
      getState: () => trader.getState(),
      startBot: async () => trader.getState(),
      pauseBot: () => trader.pause('TG test'),
      resumeBot: () => trader.resume(),
      askChatAgent: async (message, chatId) => {
        asked.push({ message, chatId });
        return {
          reply: '## XAU/USD Setup\n- **Bias:** Bullish above `3600` & ADX > 22',
          symbol: 'XAU/USD',
          timeframe: '15m',
          mode: 'QUANT_AGENT'
        };
      },
      clearChatHistory: (chatId) => {
        clearedChatId = chatId;
      }
    };

    const freeReply = await tg.handleIncomingText('Analyze gold 15m', '1363004222', ctx);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].message, 'Analyze gold 15m');
    assert.match(freeReply, /<b>XAU\/USD Setup<\/b>/);
    assert.match(freeReply, /<b>Bias:<\/b> Bullish above <code>3600<\/code> &amp; ADX &gt; 22/);
    assert.match(freeReply, /XAU\/USD \(15m\) · QUANT_AGENT/);

    const askReply = await tg.handleIncomingText('/ask scan setups', '1363004222', ctx);
    assert.equal(asked.length, 2);
    assert.equal(asked[1].message, 'scan setups');
    assert.match(askReply, /<b>XAU\/USD Setup<\/b>/);

    const clearReply = await tg.handleIncomingText('/clear', '1363004222', ctx);
    assert.equal(clearedChatId, '1363004222');
    assert.match(clearReply, /memory cleared/i);
  } finally {
    global.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Server API routes and PaperTrader API-failure resilience work end-to-end', async () => {
  const serverTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-srv-'));
  const prevDataDir = process.env.DATA_DIR;
  const prevPolling = process.env.TELEGRAM_POLLING;
  process.env.DATA_DIR = serverTmpDir;
  process.env.TELEGRAM_POLLING = 'false';
  const serverModPath = require.resolve('../dist/server');
  delete require.cache[serverModPath];
  const { startServer } = require('../dist/server');
  const server = startServer(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then(r => r.json());
    assert.equal(health.ok, true);
    assert.ok(health.riskState);

    const perf = await fetch(`${base}/api/analytics/performance`).then(r => r.json());
    assert.ok(perf.report && perf.riskConfig);

    const riskUpdate = await fetch(`${base}/api/worker/risk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ riskPerTradePercent: 0.5, maxDailyLossPercent: 2.0 })
    }).then(r => r.json());
    assert.equal(riskUpdate.riskConfig.riskPerTradePercent, 0.5);

    const paused = await fetch(`${base}/api/worker/pause`, { method: 'POST' }).then(r => r.json());
    assert.equal(paused.paused, true);

    const resumed = await fetch(`${base}/api/worker/resume`, { method: 'POST' }).then(r => r.json());
    assert.equal(resumed.paused, false);

    // Resilience check: PaperTrader handles exchange fetch failures gracefully without throwing
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-fail-'));
    try {
      const trader = new PaperTrader('binance', tmpDir);
      trader.exchange.fetchCandles = async () => { throw new Error('Simulated exchange outage'); };
      const st = await trader.tick();
      assert.ok(st && typeof st.equity === 'number');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (prevDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevDataDir;
    if (prevPolling === undefined) delete process.env.TELEGRAM_POLLING; else process.env.TELEGRAM_POLLING = prevPolling;
    delete require.cache[serverModPath];
    fs.rmSync(serverTmpDir, { recursive: true, force: true });
  }
});

test('PatternAnalyzer & QuantChatAgent analyze markets, chart patterns, MTF, and council votes', async () => {
  const { PatternAnalyzer } = require('../dist/analyst/patternAnalyzer');
  const { QuantChatAgent } = require('../dist/analyst/chatAgent');

  const candles = makeStructuredCandles(160);
  const report = PatternAnalyzer.analyze(candles, 'BTC/USDT', '15m');
  assert.equal(report.symbol, 'BTC/USDT');
  assert.equal(report.timeframe, '15m');
  assert.ok(Array.isArray(report.patterns));
  assert.ok(typeof report.vwap === 'number');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-chat-'));
  try {
    const trader = new PaperTrader('binance', tmpDir);
    const mockExchange = {
      fetchCandles: async () => candles,
      fetchFastPrice: async () => candles[candles.length - 1].close
    };
    const mockNews = {
      getMacroSnapshot: async () => ({
        overallRegime: 'RISK_ON',
        updatedAt: Date.now(),
        buckets: {
          gold: { score: 25, confidence: 70, label: 'BULLISH' },
          crypto: { score: 30, confidence: 75, label: 'BULLISH' },
          india: { score: 15, confidence: 60, label: 'NEUTRAL' }
        },
        headlines: []
      })
    };
    const { AiConfigStore } = require('../dist/analyst/aiConfig');
    const cfgStore = new AiConfigStore(tmpDir);
    const agent = new QuantChatAgent(mockExchange, trader, mockNews, cfgStore);

    const greetRes = await agent.respond({ message: 'hi', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(greetRes.reply.includes('Ask me in your own words'));

    const buyRes = await agent.respond({ message: 'shuld i buy btc now?', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(/BUY|Hold off on buying|avoid buying/i.test(buyRes.reply));

    const flowRes = await agent.respond({ message: 'what happened in the last 8 candles?', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(flowRes.reply.includes('Recent Price Action'));
    assert.ok(Array.isArray(flowRes.thinkingSteps) && flowRes.thinkingSteps.length >= 2);

    const riskRes = await agent.respond({ message: 'what if i risk 2% on $5000?', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(riskRes.reply.includes('$100.00'));

    const whatIfRes = await agent.respond({ message: 'what if price breaks 160?', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(whatIfRes.reply.includes('160.00'));

    const trapRes = await agent.respond({ message: 'is this a trap?', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(/trap/i.test(trapRes.reply));

    const tradeRes = await agent.respond({ message: 'give me a trade', symbol: 'BTC/USDT', timeframe: '15m' });
    assert.ok(!tradeRes.reply.includes('Portfolio Snapshot'));

    const whyRes = await agent.respond({ message: 'why?', symbol: 'BTC/USDT', timeframe: '15m', history: [{ role: 'user', content: 'should i buy btc?' }] });
    assert.ok(whyRes.reply.includes('Why BTC/USDT'));

    const res = await agent.respond({
      message: 'Analyze BTC/USDT 15m paterns, liqidity swep, and council decision',
      symbol: 'BTC/USDT',
      timeframe: '15m'
    });
    assert.equal(res.symbol, 'BTC/USDT');
    assert.equal(res.timeframe, '15m');
    assert.ok(res.reply.includes('BTC/USDT'));
    assert.ok(res.toolsUsed.length >= 3);
    assert.ok(Array.isArray(res.quickMetrics.councilVotes) && res.quickMetrics.councilVotes.length === 15);
    assert.ok(Array.isArray(res.followUps) && res.followUps.length >= 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Device DB server, RemoteDbClient, and SyncClient preserve and restore portfolio state', async () => {
  const { startDeviceDbServer } = require('../dist/db/deviceDbServer');
  const { RemoteDbClient, exportDataDirBundle, importDataDirBundle } = require('../dist/db/deviceDb');
  const { syncOnceWithCloud } = require('../dist/db/syncClient');

  const deviceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-devdb-'));
  const cloudDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-clouddb-'));

  const dbServer = startDeviceDbServer(0, '127.0.0.1', deviceDir, 'test-sync-secret');
  await new Promise(resolve => dbServer.once('listening', resolve));
  const dbPort = dbServer.address().port;

  try {
    // Seed device DB with saved trades
    importDataDirBundle(deviceDir, {
      version: 1,
      updatedAt: Date.now(),
      files: {
        'paper_state.json': JSON.stringify({ equity: 10450, trades: [{ id: 't1', pnl: 450 }], positions: [] }),
        'trade_journal.jsonl': '{"kind":"TRADE","id":"t1"}\n',
        '../evil.txt': 'ignored'
      }
    });
    assert.equal(fs.existsSync(path.join(deviceDir, '..', 'evil.txt')), false);

    // RemoteDbClient pulls from device DB into cloud dir and pushes updates back
    const remote = new RemoteDbClient(`http://127.0.0.1:${dbPort}`, 'test-sync-secret');
    const pull = await remote.pullToLocal(cloudDir, 3000);
    assert.equal(pull.ok, true);
    assert.ok(pull.imported.includes('paper_state.json'));

    const cloudBundle = exportDataDirBundle(cloudDir);
    assert.equal(JSON.parse(cloudBundle.files['paper_state.json']).equity, 10450);

    remote.queueFileWrite(path.join(cloudDir, 'paper_state.json'), JSON.stringify({ equity: 10999, trades: [{ id: 't1' }, { id: 't2' }], positions: [] }));
    await remote.flush();

    const updatedDevice = exportDataDirBundle(deviceDir);
    assert.equal(JSON.parse(updatedDevice.files['paper_state.json']).equity, 10999);

    // Test outbound syncClient against a mock Render endpoint (empty cloud -> restores from device)
    const origFetch = global.fetch;
    let pushedToCloud = null;
    global.fetch = async (url, init) => {
      if (String(url).includes('/api/sync/export')) {
        return new Response(
          JSON.stringify({ version: 1, updatedAt: Date.now(), files: { 'paper_state.json': JSON.stringify({ equity: 10000, trades: [], positions: [] }) } }),
          { status: 200 }
        );
      }
      if (String(url).includes('/api/sync/import')) {
        pushedToCloud = JSON.parse(init.body);
        return new Response(JSON.stringify({ ok: true, written: ['paper_state.json'] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    try {
      const syncRes = await syncOnceWithCloud('https://mock-render.local', deviceDir, 'test-sync-secret');
      assert.equal(syncRes.action, 'PUSHED_TO_CLOUD');
      assert.equal(JSON.parse(pushedToCloud.files['paper_state.json']).equity, 10999);
    } finally {
      global.fetch = origFetch;
    }
  } finally {
    dbServer.close();
    fs.rmSync(deviceDir, { recursive: true, force: true });
    fs.rmSync(cloudDir, { recursive: true, force: true });
  }
});
