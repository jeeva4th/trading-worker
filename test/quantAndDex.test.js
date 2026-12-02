'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { ExecutionCostModel } = require('../dist/engine/costModel');
const { BacktestEngine } = require('../dist/engine/backtester');
const { runStrategyArena } = require('../dist/engine/strategyArena');
const { ConfluenceEntryEngine } = require('../dist/engine/confluenceEngine');
const { MultiAgentTradingCouncil } = require('../dist/agents/tradingCouncil');
const { RiskManager } = require('../dist/engine/riskManager');
const { ExecutionEngine } = require('../dist/engine/executionEngine');
const { createStrategy, STRATEGY_CATALOG } = require('../dist/strategies');
const {
  normalizeDexScreenerPair,
  normalizeGeckoPool,
  mergeDexPools,
  selectPrimaryPool,
  separateMcapAndFdv
} = require('../dist/dex/poolAggregator');
const {
  isValidSolanaAddress,
  SolanaOnChainScanner
} = require('../dist/dex/solanaScanner');
const { TechnicalIndicators } = require('../dist/indicators');
const {
  resolveIndianSymbolAlias,
  isIndianMarketSymbol,
  getIndianMeta
} = require('../dist/connectors/indianMarket');
const { parseTradingViewInput } = require('../dist/utils/tradingviewParser');
const {
  parseRssItems,
  classifyHeadlineImpact,
  getAssetBucket
} = require('../dist/news');

function makeSyntheticCandles(count = 240) {
  const candles = [];
  let price = 100;
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 8) * 2.5 + (i > 120 ? 0.15 : 0.05);
    const open = price;
    const close = Math.max(20, price + wave);
    const high = Math.max(open, close) + 1.1;
    const low = Math.min(open, close) - 1.2;
    candles.push({
      timestamp: start + i * 3600000,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 15 === 0 ? 1800 : 100)
    });
    price = close;
  }
  return candles;
}

test('ExecutionCostModel applies adverse slippage, fees, and AMM sell impact', () => {
  const model = new ExecutionCostModel({ feeBps: 10, slippageBps: 5, volatilitySlippageMultiplier: 0 });
  const buy = model.applyFill('BUY', 100, 10);
  const sell = model.applyFill('SELL', 100, 10);

  assert.ok(buy.effectivePrice > 100);
  assert.ok(sell.effectivePrice < 100);
  assert.ok(buy.feeAmount > 0);
  assert.ok(buy.slippageCost > 0);

  const impact = ExecutionCostModel.constantProductSellImpact(500, 500);
  assert.equal(Number(impact.toFixed(2)), 0.75);
  assert.equal(ExecutionCostModel.constantProductSellImpact(0, 500), 0);
});

test('BacktestEngine and Walk-Forward compute Sharpe, Sortino, Expectancy, and Fees', () => {
  const candles = makeSyntheticCandles(260);
  const strat = createStrategy('ensemble');
  const engine = new BacktestEngine(strat, 10000, 2.0, true, { feeBps: 10, slippageBps: 5 });

  const res = engine.run(candles, 'BTC/USDT');
  assert.equal(res.symbol, 'BTC/USDT');
  assert.equal(res.initialBalance, 10000);
  assert.equal(typeof res.sharpeRatio, 'number');
  assert.equal(typeof res.sortinoRatio, 'number');
  assert.equal(typeof res.expectancy, 'number');
  assert.ok(res.equityCurve.length > 0);
  assert.ok(res.totalFeesPaid >= 0);

  const wf = engine.runWalkForward(candles, 'BTC/USDT', 4);
  assert.equal(wf.folds.length, 4);
  assert.equal(typeof wf.avgSharpeRatio, 'number');
  assert.equal(typeof wf.passedQuantHurdle, 'boolean');
});

test('PoolAggregator merges DexScreener + GeckoTerminal, filters dust pools, and separates MCap vs FDV', () => {
  const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const dexPool = normalizeDexScreenerPair({
    pairAddress: 'PoolA',
    dexId: 'raydium',
    baseToken: { address: mint, symbol: 'JUP', name: 'Jupiter' },
    quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' },
    priceUsd: '1.25',
    liquidity: { usd: 500000, base: 200000, quote: 1500 },
    volume: { h24: 250000, m5: 4000 },
    txns: { h24: { buys: 500, sells: 300 }, m5: { buys: 20, sells: 10 } }
  }, mint);

  const geckoPool = normalizeGeckoPool({
    attributes: {
      address: 'PoolA',
      name: 'JUP / SOL',
      base_token_price_usd: '1.25',
      reserve_in_usd: '500000',
      volume_usd: { h24: '250000' },
      fdv_usd: '1250000000',
      market_cap_usd: '900000000'
    },
    relationships: {
      base_token: { data: { id: `solana_${mint}` } },
      quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
      dex: { data: { id: 'raydium' } }
    }
  }, mint);

  const dustPool = normalizeDexScreenerPair({
    pairAddress: 'DustPool',
    dexId: 'meteora',
    baseToken: { address: mint, symbol: 'JUP', name: 'Jupiter' },
    quoteToken: { address: 'USDC', symbol: 'USDC' },
    priceUsd: '9.99',
    liquidity: { usd: 200 },
    volume: { h24: 10 },
    txns: { h24: { buys: 1, sells: 0 } }
  }, mint);

  const merged = mergeDexPools([dexPool, dustPool], [geckoPool]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, 'dexscreener+geckoterminal');
  assert.equal(merged[0].fdvUsd, 1250000000);

  const primary = selectPrimaryPool(merged, 1000);
  assert.equal(primary.poolAddress, 'PoolA');

  // Fixed supply -> MCap equals FDV; non-fixed without reported -> MCap is null
  const fixedCaps = separateMcapAndFdv(2, 1000, true, null);
  assert.equal(fixedCaps.marketCapUsd, 2000);
  assert.equal(fixedCaps.fdvUsd, 2000);

  const unfixedCaps = separateMcapAndFdv(2, 1000, false, null);
  assert.equal(unfixedCaps.marketCapUsd, null);
  assert.equal(unfixedCaps.fdvUsd, 2000);
});

test('SolanaOnChainScanner validates base58 mints and parses SPL & Token-2022 mint accounts', () => {
  assert.equal(isValidSolanaAddress('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'), true);
  assert.equal(isValidSolanaAddress('BTC/USDT'), false);

  const parsed = SolanaOnChainScanner.parseMintAccountInfo('TestMint', {
    owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
    data: {
      parsed: {
        type: 'mint',
        info: {
          decimals: 6,
          supply: '1000000000000',
          mintAuthority: null,
          freezeAuthority: 'FreezeAuth111',
          extensions: [
            { extension: 'transferFeeConfig', state: { newerTransferFee: { transferFeeBasisPoints: 250 } } }
          ]
        }
      }
    }
  });

  assert.equal(parsed.program, 'Token-2022');
  assert.equal(parsed.supply, 1000000);
  assert.equal(parsed.mintAuthority, null);
  assert.equal(parsed.freezeAuthority, 'FreezeAuth111');
  assert.equal(parsed.transferFeeBps, 250);
});

test('TechnicalIndicators computes Supertrend and strategies honor tpPercent/slPercent overrides', () => {
  const candles = makeSyntheticCandles(120);
  const st = TechnicalIndicators.getSupertrend(candles, 10, 3);
  assert.ok(st.length > 50);
  assert.ok(st.every(p => p.trend === 'UP' || p.trend === 'DOWN'));

  const strat = createStrategy('ema_vwap_liquidity', { tpPercent: 4.0, slPercent: 1.5 });
  const sig = strat.analyze(candles);
  if (sig.diagnostics) {
    const expectedTp = sig.diagnostics.suggestedEntry * 1.04;
    const expectedSl = sig.diagnostics.suggestedEntry * 0.985;
    assert.ok(Math.abs(sig.diagnostics.suggestedTakeProfit - expectedTp) < 0.05);
    assert.ok(Math.abs(sig.diagnostics.suggestedStopLoss - expectedSl) < 0.05);
  }
});

test('Indian market symbol resolver maps NIFTY50, BANKNIFTY, SENSEX, FINNIFTY, and NSE/BSE equities', () => {
  assert.equal(resolveIndianSymbolAlias('NSE:NIFTY'), 'NIFTY50');
  assert.equal(resolveIndianSymbolAlias('^NSEBANK'), 'BANKNIFTY');
  assert.equal(resolveIndianSymbolAlias('BSE:SENSEX'), 'SENSEX');
  assert.equal(resolveIndianSymbolAlias('NSE:RELIANCE'), 'RELIANCE.NS');
  assert.equal(isIndianMarketSymbol('NIFTY50'), true);
  assert.equal(isIndianMarketSymbol('BTC/USDT'), false);
  assert.equal(getIndianMeta('NIFTY50').yahooTicker, '^NSEI');
  assert.equal(getIndianMeta('SENSEX').tvSymbol, 'BSE:SENSEX');

  const parsed = parseTradingViewInput('https://www.tradingview.com/chart/?symbol=NSE:BANKNIFTY&interval=15');
  assert.equal(parsed.symbol, 'BANKNIFTY');
  assert.equal(parsed.exchange, 'nse');
  assert.equal(parsed.timeframe, '15m');
});

test('AlphaQuantStrategy and BacktestEngine support bidirectional LONG/SHORT execution', () => {
  const candles = makeSyntheticCandles(240);
  const alpha = createStrategy('alpha_quant');
  const sig = alpha.analyze(candles);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(sig.type));
  assert.ok(sig.diagnostics && typeof sig.diagnostics.score === 'number');

  const engine = new BacktestEngine(alpha, 10000, 2.0, true);
  const res = engine.run(candles, 'XAU/USD');
  assert.equal(res.symbol, 'XAU/USD');
  assert.ok(res.equityCurve.length > 0);
});

test('EconomicNewsEngine parses RSS items and scores cross-asset macro impacts accurately', () => {
  const sampleXml = `<rss><channel>
    <item><title><![CDATA[Federal Reserve cuts rates as cooling inflation boosts Gold and Bitcoin]]></title><link>https://example.com/1</link><pubDate>Fri, 27 Nov 2026 07:00:00 +0000</pubDate><source>Reuters</source></item>
  </channel></rss>`;
  const items = parseRssItems(sampleXml, 'Fallback');
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'Reuters');

  const dovish = classifyHeadlineImpact('Federal Reserve rate cut as cooling inflation weakens dollar', 'Test');
  assert.ok(dovish.goldScore > 30);
  assert.ok(dovish.cryptoScore > 30);
  assert.ok(dovish.indiaScore > 20);

  const warShock = classifyHeadlineImpact('Geopolitical war escalation triggers stock market sell-off', 'Test');
  assert.ok(warShock.goldScore > 20);
  assert.ok(warShock.cryptoScore < 0);

  const rbiBull = classifyHeadlineImpact('RBI signals growth support as Nifty 50 and Sensex rally to record high', 'Test');
  assert.ok(rbiBull.indiaScore > 40);

  assert.equal(getAssetBucket('XAU/USD'), 'gold');
  assert.equal(getAssetBucket('NIFTY50'), 'india');
  assert.equal(getAssetBucket('BTC/USDT'), 'crypto');

  // Word-boundary & generic clickbait guards prevent false-positive macro signals
  const falsePositive = classifyHeadlineImpact('Software warning update supports banking startup rebound', 'Test');
  assert.equal(falsePositive.goldScore, 0);
  assert.equal(falsePositive.cryptoScore, 0);

  const clickbait = classifyHeadlineImpact('LIVE - Crypto News Today: Why Is Bitcoin Moving', 'Test');
  assert.equal(clickbait.cryptoScore, 0);
});

test('StrategyArena ranks all 6 strategies and returns valid recommendation', () => {
  const candles = makeSyntheticCandles(240);
  const report = runStrategyArena(candles, 'BTC/USDT', '1h');
  assert.equal(report.rankings.length, STRATEGY_CATALOG.length);
  for (let i = 1; i < report.rankings.length; i++) {
    assert.ok(report.rankings[i - 1].arenaScore >= report.rankings[i].arenaScore);
  }
  assert.ok(STRATEGY_CATALOG.some(s => s.id === report.recommendedStrategyId));
});

test('QuantOrb-style Verdict Engine, Correlation/Cost Guards, and Net-Profit Reversal Exit', () => {
  const candles = makeSyntheticCandles(240);
  const conf = ConfluenceEntryEngine.evaluate(candles, 'BTC/USDT');
  assert.ok(['CLEAN', 'OK', 'RISKY', 'DANGER'].includes(conf.verdict));
  assert.ok(conf.pillarScores && typeof conf.pillarScores.trendMacro === 'number');
  assert.ok(Array.isArray(conf.redFlags) && Array.isArray(conf.caps));

  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const rm = new RiskManager({}, 10000, undefined, now);

  // Cost-to-Risk Trap Guard rejects ultra-tight stop where fees > 25% of stop
  const feeTrap = rm.evaluateEntry({
    symbol: 'BTC/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 99.6, // 0.4% stop vs 0.32% round-trip cost = 80%
    takeProfit: 102,
    currentEquity: 10000,
    openPositions: [],
    feeBps: 10,
    slippageBps: 5,
    spreadBps: 2,
    now
  });
  assert.equal(feeTrap.allowed, false);
  assert.ok(feeTrap.reasons.some(r => r.includes('Fee/slippage trap')));

  // Correlation Guard rejects 3rd same-direction crypto major
  const corrBlock = rm.evaluateEntry({
    symbol: 'SOL/USDT',
    side: 'LONG',
    entryPrice: 100,
    stopLoss: 95,
    takeProfit: 112,
    currentEquity: 10000,
    openPositions: [
      { symbol: 'BTC/USDT', side: 'LONG', entryPrice: 60000, amount: 0.01, entryTime: now, stopLoss: 57000 },
      { symbol: 'ETH/USDT', side: 'LONG', entryPrice: 2000, amount: 0.5, entryTime: now, stopLoss: 1900 }
    ],
    now
  });
  assert.equal(corrBlock.allowed, false);
  assert.ok(corrBlock.reasons.some(r => r.includes('Correlation Guard')));

  // Profit Lock Reversal must NOT close at a net loss when move barely covers fees
  const exec = new ExecutionEngine(60_000);
  const decision = exec.evaluatePositionBar(
    { symbol: 'BNB/USDT', side: 'SHORT', entryPrice: 100, amount: 1, entryTime: now, stopLoss: 102, initialRisk: 2 },
    { open: 99.9, high: 100, low: 99.7, close: 99.8 }, // +0.20 gross vs 0.32 round-trip cost -> net negative!
    0.5,
    { type: 'BUY', price: 99.8, timestamp: now + 60000, reason: 'Reversal' },
    { feeBps: 10, slippageBps: 5, spreadBps: 2 }
  );
  assert.equal(decision.action, 'NONE');
});

test('MultiAgentTradingCouncil coordinates 5 agents and 6 models with conviction sizing', () => {
  const candles = makeSyntheticCandles(240);
  const council = new MultiAgentTradingCouncil();
  const res = council.evaluate(candles, 'BTC/USDT');
  assert.equal(res.votes.length, 15);
  assert.equal(res.modelBreakdown.length, 15);
  assert.ok(['CLEAN', 'OK', 'RISKY', 'DANGER'].includes(res.verdict));
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(res.action));
  assert.ok(typeof res.kalmanZScore === 'number');
  assert.ok(res.signal.diagnostics && Array.isArray(res.signal.diagnostics.councilVotes));

  const strat = createStrategy('multi_agent_council');
  const engine = new BacktestEngine(strat, 10000, 0.5, true);
  const bt = engine.run(candles, 'BTC/USDT');
  assert.equal(bt.symbol, 'BTC/USDT');
  assert.ok(bt.equityCurve.length > 0);
});
