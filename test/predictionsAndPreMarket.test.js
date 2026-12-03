const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { classifyHeadlineImpact, detectNewsScope, EconomicNewsEngine } = require('../dist/news/economicNewsEngine');
const { AssetPredictor } = require('../dist/intelligence/assetPredictor');
const {
  DEFAULT_MARKET_SESSIONS,
  evaluateSessionWindow,
  formatPreMarketTelegramHtml,
  MarketOpenNotifier
} = require('../dist/notifications/marketOpenNotifier');
const { TelegramNotifier } = require('../dist/notifications/telegram');

function makeSyntheticCandles(count = 100, startPrice = 2600, drift = 1.5) {
  const candles = [];
  const baseTs = Date.now() - count * 3600_000;
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + drift + Math.sin(i / 4) * 2;
    const high = Math.max(open, close) + 3;
    const low = Math.min(open, close) - 2.5;
    candles.push({
      timestamp: baseTs + i * 3600_000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 5) * 250
    });
    price = close;
  }
  return candles;
}

test('detectNewsScope & classifyHeadlineImpact separate International and Local news', () => {
  assert.equal(detectNewsScope('Federal Reserve signals rate cut as US CPI cools', 'Reuters'), 'INTERNATIONAL');
  assert.equal(detectNewsScope('RBI boosts India GDP outlook as Nifty 50 rallies', 'Economic Times'), 'LOCAL');

  const intl = classifyHeadlineImpact('Federal Reserve signals rate cut as US CPI cools', 'Reuters');
  assert.equal(intl.scope, 'INTERNATIONAL');
  assert.ok(intl.goldScore > 0);
  assert.ok(intl.cryptoScore > 0);

  const local = classifyHeadlineImpact('RBI rate cut boosts Nifty 50 and Sensex inflow', 'Economic Times');
  assert.equal(local.scope, 'LOCAL');
  assert.ok(local.indiaScore > 0);
});

test('AssetPredictor produces FULL_MULTI_AGENT and NEWS_ONLY predictions with intl & local scores', async () => {
  const newsEngine = new EconomicNewsEngine();
  // Stub getMacroSnapshot to avoid network calls in offline sandbox
  const now = Date.now();
  const mockSnapshot = {
    updatedAt: now,
    overallRegime: 'DOVISH_LIQUIDITY',
    regimeSummary: 'Dovish global & local tailwinds',
    buckets: {
      gold: { bucket: 'gold', label: 'Gold', score: 40, bias: 'BULLISH', confidence: 75, topDrivers: ['Fed rate cut'] },
      crypto: { bucket: 'crypto', label: 'Crypto', score: 45, bias: 'BULLISH', confidence: 80, topDrivers: ['Fed rate cut'] },
      india: { bucket: 'india', label: 'India', score: 38, bias: 'BULLISH', confidence: 74, topDrivers: ['RBI growth'] }
    },
    scopeBreakdown: {
      international: { scope: 'INTERNATIONAL', label: 'International', count: 1, score: 42, bias: 'BULLISH', topDrivers: ['Fed cuts rates'] },
      local: { scope: 'LOCAL', label: 'Local', count: 1, score: 38, bias: 'BULLISH', topDrivers: ['RBI boosts Nifty 50'] }
    },
    headlines: [
      classifyHeadlineImpact('Fed cuts rates as CPI cools, boosting gold and bitcoin', 'Reuters', now, '', 'INTERNATIONAL'),
      classifyHeadlineImpact('RBI policy supports Nifty 50 and Sensex rally', 'Economic Times', now, '', 'LOCAL')
    ],
    feedStatus: []
  };
  newsEngine.getMacroSnapshot = async () => mockSnapshot;

  const mockExchange = {
    fetchCandles: async (symbol) => {
      if (symbol === 'XAU/USD') return makeSyntheticCandles(100, 2600, 1.8);
      throw new Error('Market closed / offline');
    }
  };

  const predictor = new AssetPredictor(mockExchange, newsEngine);

  const goldPred = await predictor.predictAsset('XAU/USD', '1h', { newsSnapshot: mockSnapshot });
  assert.equal(goldPred.mode, 'FULL_MULTI_AGENT');
  assert.equal(goldPred.internationalNews.bias, 'BULLISH');
  assert.ok(goldPred.confidence >= 15 && goldPred.confidence <= 96);
  assert.ok(goldPred.currentPrice !== null);

  const niftyPred = await predictor.predictAsset('NIFTY50', '1h', { newsSnapshot: mockSnapshot });
  assert.equal(niftyPred.mode, 'NEWS_ONLY');
  assert.equal(niftyPred.market, 'INDIA');
  assert.equal(niftyPred.localNews.bias, 'BULLISH');
  assert.equal(niftyPred.direction, 'BULLISH');

  const batch = await predictor.predictBatch(['XAU/USD', 'NIFTY50'], '1h');
  assert.equal(batch.predictions.length, 2);
  assert.equal(batch.internationalSummary.bias, 'BULLISH');
  assert.equal(batch.localSummary.bias, 'BULLISH');
});

test('MarketOpenNotifier detects pre-market window before India 09:15 IST open and deduplicates', async () => {
  const indiaSession = DEFAULT_MARKET_SESSIONS.find(s => s.id === 'INDIA_NSE_BSE');
  assert.ok(indiaSession);

  // Wednesday 2026-12-02 08:58:00 IST (+05:30) = 17 minutes before 09:15 IST open
  const preOpenDate = new Date('2026-12-02T08:58:00+05:30');
  const sentKeys = new Set();
  const win = evaluateSessionWindow(indiaSession, preOpenDate, 20, sentKeys);
  assert.equal(win.isTradingDay, true);
  assert.equal(win.minutesUntilOpen, 17);
  assert.equal(win.inPreMarketWindow, true);
  assert.equal(win.alreadyNotifiedToday, false);

  // Weekend Saturday 2026-12-05 08:58:00 IST should NOT be in pre-market window
  const weekendDate = new Date('2026-12-05T08:58:00+05:30');
  const winWeekend = evaluateSessionWindow(indiaSession, weekendDate, 20, sentKeys);
  assert.equal(winWeekend.isTradingDay, false);
  assert.equal(winWeekend.inPreMarketWindow, false);

  // Full MarketOpenNotifier checkAndNotify + deduplication test
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-premarket-'));
  try {
    const mockReport = {
      generatedAt: Date.now(),
      timeframe: '1h',
      macroRegime: 'RISK_ON',
      regimeSummary: 'Risk-on macro',
      internationalSummary: { scope: 'INTERNATIONAL', score: 35, bias: 'BULLISH', headlineCount: 2, topDrivers: ['US CPI cools'] },
      localSummary: { scope: 'LOCAL', score: 40, bias: 'BULLISH', headlineCount: 2, topDrivers: ['RBI dovish'] },
      predictions: [
        {
          symbol: 'NIFTY50',
          bucket: 'india',
          market: 'INDIA',
          timeframe: '1h',
          mode: 'NEWS_ONLY',
          direction: 'BULLISH',
          action: 'BUY',
          confidence: 74,
          currentPrice: 24500,
          kalmanFairPrice: 24520,
          targetPrice: 24750,
          stopLoss: 24380,
          expectedMovePct: 1.02,
          internationalNews: { scope: 'INTERNATIONAL', score: 35, bias: 'BULLISH', headlineCount: 2, topDrivers: [] },
          localNews: { scope: 'LOCAL', score: 40, bias: 'BULLISH', headlineCount: 2, topDrivers: [] },
          combinedNewsScore: 38,
          agentConsensus: { score: 74, verdict: 'OK', regime: 'RISK_ON', supportingAgents: [], opposingAgents: [], vetoReasons: [], topReasons: [] },
          summary: 'NIFTY50 BULLISH'
        }
      ],
      topBullish: ['NIFTY50'],
      topBearish: []
    };

    const mockPredictor = { predictBatch: async () => mockReport };
    const telegram = new TelegramNotifier(tmpDir);
    const sentMessages = [];
    telegram.sendHtmlNotification = async (html) => {
      sentMessages.push(html);
      return { sent: true, reason: 'mocked', preview: html };
    };

    const notifier = new MarketOpenNotifier(mockPredictor, telegram, tmpDir);
    const first = await notifier.checkAndNotify(preOpenDate);
    assert.equal(first.length, 1);
    assert.equal(first[0].sessionId, 'INDIA_NSE_BSE');
    assert.equal(first[0].telegramSent, true);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0], /PRE-MARKET AGENT PREDICTION/);
    assert.match(sentMessages[0], /NIFTY50/);

    // Second check on the same day should deduplicate and send 0 alerts
    const second = await notifier.checkAndNotify(new Date('2026-12-02T09:05:00+05:30'));
    assert.equal(second.length, 0);
    assert.equal(sentMessages.length, 1);

    // Format check
    const html = formatPreMarketTelegramHtml(indiaSession.label, 15, mockReport);
    assert.match(html, /International News/);
    assert.match(html, /Local \/ Regional News/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
