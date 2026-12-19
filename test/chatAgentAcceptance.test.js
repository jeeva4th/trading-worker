const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { QuantChatAgent } = require('../dist/analyst/chatAgent');
const { AiConfigStore } = require('../dist/analyst/aiConfig');
const { PaperTrader } = require('../dist/engine/paperTrader');
const { EconomicNewsEngine } = require('../dist/news');

function makeCandles(count = 120, trend = 1, stale = false) {
  const candles = [];
  let price = 100;
  const stepMs = 3600 * 1000;
  const endTs = stale ? Date.now() - 10 * 3600 * 1000 : Date.now() - 60 * 1000;
  const start = endTs - count * stepMs;
  for (let i = 0; i < count; i++) {
    const delta = trend * 0.25 + Math.sin(i * 0.3) * 0.2;
    const open = price;
    const close = price + delta;
    candles.push({
      timestamp: start + i * stepMs,
      open,
      high: Math.max(open, close) + 0.3,
      low: Math.min(open, close) - 0.3,
      close,
      volume: 1000 + (i % 5) * 120
    });
    price = close;
  }
  return candles;
}

function createHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-chat-accept-'));
  const now = Date.now();
  const d = new Date(now);
  const utcDayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const todayTs = offsetMs => Math.max(utcDayStart + 500, now - offsetMs);
  const state = {
    symbol: 'XAU/USD',
    timeframe: '15m',
    strategyId: 'multi_agent_council',
    initialBalance: 100000,
    cashBalance: 98000,
    equity: 99100,
    lastPrice: 2650,
    positions: [],
    orders: [
      { id: 'ord-1', idempotencyKey: 'k1', symbol: 'BTC/USDT', side: 'LONG', action: 'OPEN', status: 'PENDING', requestedPrice: 45000, requestedQty: 0.02, filledQty: 0, feePaid: 0, slippageCost: 0, spreadCost: 0, createdAt: todayTs(60000), updatedAt: todayTs(60000), reason: 'Limit entry' }
    ],
    trades: [
      { id: 't1', symbol: 'ETH/USDT', type: 'SHORT', entryPrice: 1430, exitPrice: 1438, amount: 8, pnl: -64, pnlPercent: -0.55, stopLoss: 1437, takeProfit: 1410, entryTime: todayTs(3600000), exitTime: todayTs(1800000), exitReason: 'Stop Loss Hit (1437.00)', strategyId: 'multi_agent_council', timeframe: '15m' },
      { id: 't2', symbol: 'SOL/USDT', type: 'SHORT', entryPrice: 61.0, exitPrice: 61.36, amount: 180, pnl: -64.8, pnlPercent: -0.59, stopLoss: 61.35, takeProfit: 60.0, entryTime: todayTs(7200000), exitTime: todayTs(5400000), exitReason: 'Stop Loss Hit (61.35)', strategyId: 'multi_agent_council', timeframe: '15m' },
      { id: 't3', symbol: 'XRP/USDT', type: 'SHORT', entryPrice: 0.768, exitPrice: 0.772, amount: 14000, pnl: -56, pnlPercent: -0.52, stopLoss: 0.772, takeProfit: 0.755, entryTime: todayTs(10800000), exitTime: todayTs(9000000), exitReason: 'Stop Loss Hit (0.772)', strategyId: 'multi_agent_council', timeframe: '15m' }
    ],
    rejectedSetups: [
      { timestamp: todayTs(300000), symbol: 'NIFTY50', timeframe: '15m', strategyId: 'multi_agent_council', side: 'HOLD', price: 24500, score: 42, reasons: ['MARKET_CLOSED outside NSE 09:15-15:30 IST'], regime: 'RANGE', riskCheckPassed: true }
    ],
    watchlist: ['XAU/USD', 'BTC/USDT', 'ETH/USDT'],
    settings: {
      fastEmaPeriod: 9, slowEmaPeriod: 20, macroEmaPeriod: 200, liquidityLookback: 20, minWickRatio: 0.35,
      riskPerTradePercent: 0.5, riskRewardRatio: 2.5, useTrailingStop: true, trailingStopAtrMult: 2.0,
      rsiPeriod: 14, adxPeriod: 14, bbPeriod: 20, bbStdDev: 2, supertrendPeriod: 10, supertrendMultiplier: 3,
      initialBalance: 100000, feeBps: 4, slippageBps: 2
    },
    riskState: {
      dayKey: new Date().toISOString().slice(0, 10),
      dailyStartEquity: 99300, dailyPnl: -184.8, dailyPnlPercent: -0.19,
      dailyTradesCount: 3, consecutiveLosses: 3, lastLossAt: now - 1800000,
      cooldownUntil: null, dailyProfitTargetHit: false, dailyLossLimitHit: false,
      emergencyShutdown: false, killSwitchReason: null, portfolioHeatPercent: 0
    }
  };
  fs.writeFileSync(path.join(tmpDir, 'paper_state.json'), JSON.stringify(state));

  const { ExchangeConnector } = require('../dist/connectors/exchange');
  const exchange = new ExchangeConnector('binance');
  exchange.fetchCandles = async (_sym, tf) => makeCandles(120, tf === '15m' ? 1 : -1, false);
  const paperTrader = new PaperTrader('binance', tmpDir);
  paperTrader.exchange = exchange;
  const newsEngine = new EconomicNewsEngine();
  newsEngine.getMacroSnapshot = async () => ({ overallRegime: 'NEUTRAL', headlines: [], summary: 'Mock' });
  const aiConfig = new AiConfigStore(tmpDir);
  const agent = new QuantChatAgent(exchange, paperTrader, newsEngine, aiConfig);
  return { agent, paperTrader, tmpDir };
}

test('Chat Agent passes all 12 acceptance criteria questions with grounded dashboard evidence', async () => {
  const { agent, paperTrader } = createHarness();

  // 1. Open positions when empty (CRITICAL ACCEPTANCE TEST)
  const q1 = await agent.ask({ message: 'What positions are currently open?' });
  assert.match(q1.reply, /You currently have no open positions\./i);
  assert.doesNotMatch(q1.reply, /Market Intelligence Report/i);

  // 2. Pending orders
  const q2 = await agent.ask({ message: 'Are there any pending orders?' });
  assert.match(q2.reply, /PENDING ORDERS/i);
  assert.match(q2.reply, /BTC\/USDT/);

  // 3. How much money am I currently risking?
  const q3 = await agent.ask({ message: 'How much money am I currently risking?' });
  assert.match(q3.reply, /PORTFOLIO EXPOSURE & RISK/i);
  assert.match(q3.reply, /Current Dollar Risk to Stop Loss/i);

  // 4. Why is my NIFTY agent waiting?
  const q4 = await agent.ask({ message: 'Why is my NIFTY agent waiting?' });
  assert.match(q4.reply, /NIFTY50/);
  assert.match(q4.reply, /Market Session/i);

  // 5. Why did my last SELL signal trigger?
  const q5 = await agent.ask({ message: 'Why did my last SELL signal trigger?' });
  assert.match(q5.reply, /SELL\/SHORT/i);
  assert.match(q5.reply, /ETH\/USDT/);

  // 6. What happened in today's trading session?
  const q6 = await agent.ask({ message: "What happened in today's trading session?" });
  assert.match(q6.reply, /DAILY TRADING SESSION REPORT/i);
  assert.match(q6.reply, /Trades Executed Today:\*\* 3/);

  // 7. Which agent performed best?
  const q7 = await agent.ask({ message: 'Which agent performed best?' });
  assert.match(q7.reply, /6-Agent Council Status/i);

  // 8. Are my market data feeds live?
  const q8 = await agent.ask({ message: 'Are my market data feeds live?' });
  assert.match(q8.reply, /MARKET DATA FEED HEALTH/i);
  assert.match(q8.reply, /LIVE/);

  // 9. Are my 15-minute and 1-hour trends aligned?
  const q9 = await agent.ask({ message: 'Are my 15-minute and 1-hour trends aligned?' });
  assert.match(q9.reply, /MULTI-TIMEFRAME ALIGNMENT/i);
  assert.match(q9.reply, /CONFLICTING|ALIGNED/i);

  // 10. Why did my strategy lose its last three trades?
  const q10 = await agent.ask({ message: 'Why did my strategy lose its last three trades?' });
  assert.match(q10.reply, /RECENT LOSING TRADES INVESTIGATION/i);
  assert.match(q10.reply, /Root Cause Pattern/i);

  // 11. What is my current portfolio exposure?
  const q11 = await agent.ask({ message: 'What is my current portfolio exposure?' });
  assert.match(q11.reply, /PORTFOLIO EXPOSURE & RISK/i);

  // 12. What are the strongest market opportunities right now?
  const q12 = await agent.ask({ message: 'What are the strongest market opportunities right now?' });
  assert.match(q12.reply, /Top Market Opportunities/i);

  // Context carry-over check
  await agent.ask({ message: 'Analyze NIFTY 50', sessionId: 'ctx-1' });
  const followUp = await agent.ask({ message: 'What about liquidity?', sessionId: 'ctx-1' });
  assert.equal(followUp.symbol, 'NIFTY50');

  // Open position formatting check when a position IS open
  paperTrader.state.positions.push({
    symbol: 'XAU/USD', side: 'LONG', entryPrice: 2640, amount: 1.5, entryTime: Date.now(),
    stopLoss: 2620, takeProfit: 2690, timeframe: '15m'
  });
  const q1Open = await agent.ask({ message: 'What positions are currently open?' });
  assert.match(q1Open.reply, /XAU\/USD/);
  assert.match(q1Open.reply, /Direction: BUY/);
  assert.match(q1Open.reply, /Stop loss:/);
});
