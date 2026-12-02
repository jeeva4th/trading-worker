const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { parseUserIntent, ConversationMemoryManager, extractNaturalTimeframe } = require('../dist/analyst/nluMemory');
const { QuantChatAgent } = require('../dist/analyst/chatAgent');
const { PaperTrader } = require('../dist/engine/paperTrader');
const { AiConfigStore } = require('../dist/analyst/aiConfig');
const { EconomicNewsEngine } = require('../dist/news');

function makeCandles(count, startPrice = 100, drift = 0.1) {
  const out = [];
  let p = startPrice;
  const st = Date.now() - count * 900_000;
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = Math.max(1, o + drift + Math.sin(i * 0.4) * 0.4);
    const h = Math.max(o, c) + 0.3;
    const l = Math.min(o, c) - 0.3;
    out.push({ timestamp: st + i * 900_000, open: o, high: h, low: l, close: c, volume: 1200 });
    p = c;
  }
  return out;
}

test('NLU parses natural timeframes, fuzzy typos, F&O queries, and maintains conversation memory', () => {
  assert.equal(extractNaturalTimeframe('what about 15 minutes?', '1h'), '15m');
  assert.equal(extractNaturalTimeframe('show daily chart', '15m'), '1d');

  const mgr = new ConversationMemoryManager();
  const mem = mgr.getOrCreate('s1', 'XAU/USD', '1h');

  const p1 = parseUserIntent('Analyze NIFTY 50', 'XAU/USD', '1h', [], mem);
  assert.equal(p1.primaryAsset.symbol, 'NIFTY50');
  assert.equal(p1.askedFullAnalysis, true);

  mgr.update('s1', { activeSymbol: p1.primaryAsset.symbol, activeTimeframe: p1.timeframe });

  const p2 = parseUserIntent('What about liquidity?', 'XAU/USD', '1h', [], mgr.getOrCreate('s1'));
  assert.equal(p2.primaryAsset.symbol, 'NIFTY50');
  assert.equal(p2.askedLiquidity, true);

  const p3 = parseUserIntent('What about 15 minutes?', 'XAU/USD', '1h', [], mgr.getOrCreate('s1'));
  assert.equal(p3.primaryAsset.symbol, 'NIFTY50');
  assert.equal(p3.timeframe, '15m');

  const pFno = parseUserIntent('Show NIFTY options chain OI and PCR', 'XAU/USD', '15m');
  assert.equal(pFno.askedFno, true);
});

test('QuantChatAgent answers 6-agent status, why losing money, F&O honesty, and streams chunks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-chat-'));
  const mockExchange = {
    getExchangeName: () => 'mock',
    fetchCandles: async () => makeCandles(240, 2500, 0.2)
  };
  const pt = new PaperTrader('binance', dir);
  const aiCfg = new AiConfigStore(dir);
  const news = new EconomicNewsEngine();
  const agent = new QuantChatAgent(mockExchange, pt, news, aiCfg);

  const chunks = [];
  const res1 = await agent.askStream({
    message: 'What are all six agents doing on gold?',
    symbol: 'XAU/USD',
    timeframe: '15m',
    sessionId: 'test-sess'
  }, (ev) => {
    if (ev.type === 'chunk') chunks.push(ev.text);
  });

  assert.equal(res1.symbol, 'XAU/USD');
  assert.equal(res1.quickMetrics.councilVotes.length, 15);
  assert.ok(res1.reply.includes('6-Agent Council Status'));
  assert.ok(chunks.length > 0);

  const resFno = await agent.ask({
    message: 'Check NIFTY options chain open interest and PCR',
    symbol: 'NIFTY50',
    timeframe: '15m'
  });
  assert.ok(resFno.reply.includes('not connected'));

  const resPerf = await agent.ask({
    message: 'Why are we losing money and which strategy has the highest expectancy?'
  });
  assert.ok(resPerf.reply.includes('Trading System Performance & Learning Intelligence'));
});
