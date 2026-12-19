import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import Table from 'cli-table3';
import { ExchangeConnector } from './connectors/exchange';
import { createStrategy, STRATEGY_CATALOG } from './strategies';
import { BacktestEngine } from './engine/backtester';
import { PaperTrader } from './engine/paperTrader';
import { extractSetupFeatures, SetupFeatureVector } from './engine/setupDatasetLogger';
import { startServer } from './server';
import { StrategyId } from './types';
import { parseTradingViewInput } from './utils/tradingviewParser';
import { DexRiskScorer } from './dex';
import { EconomicNewsEngine } from './news';
import { runPythonQuantBridge } from './engine/pythonQuantBridge';

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'backtest';
  const rawInput = args[1] || 'BTC/USDT';
  const parsed = parseTradingViewInput(rawInput);
  const symbol = parsed.symbol;
  const timeframe = args[2] || parsed.timeframe || '1h';
  const strategyArg = (args[3] || 'adaptive') as StrategyId;

  if (command === 'web' || command === 'ui' || command === 'server') {
    startServer();
    return;
  }

  const exchange = new ExchangeConnector('binance');

  console.log(`\n======================================================`);
  console.log(`🚀 Quantitative Trading Worker [High-Profit Engine]`);
  console.log(`Exchange: ${exchange.getExchangeName()} | Pair: ${symbol} | Timeframe: ${timeframe}`);
  console.log(`======================================================\n`);

  if (command === 'news') {
    console.log(`🌐 Fetching & analyzing live world economic news...\n`);
    const news = new EconomicNewsEngine();
    const snap = await news.getMacroSnapshot(true);
    console.log(`Macro Regime: ${snap.overallRegime} — ${snap.regimeSummary}\n`);
    console.log(`  Gold (XAU/USD):       ${snap.buckets.gold.bias} (${snap.buckets.gold.score >= 0 ? '+' : ''}${snap.buckets.gold.score}, conf ${snap.buckets.gold.confidence}%)`);
    console.log(`  Crypto (BTC/ETH/SOL): ${snap.buckets.crypto.bias} (${snap.buckets.crypto.score >= 0 ? '+' : ''}${snap.buckets.crypto.score}, conf ${snap.buckets.crypto.confidence}%)`);
    console.log(`  India (NIFTY/SENSEX): ${snap.buckets.india.bias} (${snap.buckets.india.score >= 0 ? '+' : ''}${snap.buckets.india.score}, conf ${snap.buckets.india.confidence}%)\n`);
    snap.headlines.slice(0, 8).forEach(h => {
      console.log(`• [${h.catalyst}] ${h.title} (G:${h.goldScore} C:${h.cryptoScore} I:${h.indiaScore})`);
    });
    return;
  }

  if (command === 'dex') {
    const mint = args[1];
    if (!mint) {
      console.error('Usage: npm run analyze / ts-node src/cli.ts dex <SOLANA_MINT>');
      process.exit(1);
    }
    console.log(`🛡️ Scanning Solana Mint & DEX Pools: ${mint}...\n`);
    const scorer = new DexRiskScorer();
    const report = await scorer.analyzeToken(mint);
    console.log(`Token: ${report.symbol} (${report.name})`);
    console.log(`Safety Score: ${report.score}/100 | Verdict: ${report.verdict} | Trade Guard: ${report.tradeAllowed ? 'ALLOW' : 'BLOCK'}`);
    if (report.guardReason) console.log(`Guard Reason: ${report.guardReason}`);
    console.log(`Liquidity: ${report.market.liquidityTotalUsd ? `$${report.market.liquidityTotalUsd.toLocaleString()}` : 'N/A'} | MCap: ${report.market.marketCapUsd ? `$${report.market.marketCapUsd.toLocaleString()}` : 'N/A'} | FDV: ${report.market.fdvUsd ? `$${report.market.fdvUsd.toLocaleString()}` : 'N/A'}`);
    console.log(`Est. Top Holder Sell Impact: -${report.sellImpactEstimate.topHolderDropPct}%`);
    report.checks.forEach(c => console.log(`  [${c.status}] ${c.name}: ${c.detail}`));
    return;
  }

  if (command === 'analyze') {
    const actionArg = (args[3] || 'ANALYZE').toUpperCase() as 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE';
    const trader = new PaperTrader('binance');
    const state = await trader.executeTradingViewSignal({
      symbol,
      action: ['BUY', 'SELL', 'CLOSE', 'ANALYZE'].includes(actionArg) ? actionArg : 'ANALYZE',
      timeframe,
      source: 'TradingView CLI'
    });
    console.log(`✅ Analyzed ${symbol} (${timeframe}) | Last Price: $${state.lastPrice.toFixed(2)}`);
    console.log(`📊 Signal: ${state.lastSignal?.type} — ${state.lastSignal?.reason}`);
    console.log(`💼 Paper Equity: $${state.equity.toFixed(2)} | Cash: $${state.cashBalance.toFixed(2)}`);
    if (state.position) {
      console.log(`📌 Open Position: LONG ${state.position.amount.toFixed(4)} ${state.position.symbol} @ $${state.position.entryPrice.toFixed(2)}`);
    }
    return;
  }

  if (command === 'market') {
    console.log(`Fetching latest market ticker...`);
    const ticker = await exchange.fetchTicker(symbol);
    console.log(`Last Price: $${ticker.last?.toLocaleString()}`);
    console.log(`24h High:   $${ticker.high?.toLocaleString()}`);
    console.log(`24h Low:    $${ticker.low?.toLocaleString()}`);
    console.log(`24h Volume: ${ticker.baseVolume?.toLocaleString()} ${symbol.split('/')[0]}`);
    return;
  }

  if (command === 'superbrain') {
    console.log(`🧠 Running 5-Repo SuperBrain Ensemble (OpenBB + Qlib + TradingAgents + AI-Hedge-Fund + Freqtrade)...\n`);
    const candles = await exchange.fetchCandles(symbol, timeframe, 220).catch(() => []);
    const res = await runPythonQuantBridge('superbrain_eval', { symbol, timeframe, candles, offline: false, disableLlm: true }, 45000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'hyperliquid') {
    const limit = Number(args[1] || 15);
    const res = await runPythonQuantBridge('hyperliquid_markets', { limit }, 20000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'edgar') {
    const ticker = (args[1] || 'AAPL').toUpperCase();
    const limit = Number(args[2] || 8);
    const res = await runPythonQuantBridge('edgar_filings', { ticker, limit }, 25000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'backtest-py') {
    const candles = await exchange.fetchCandles(symbol, timeframe, 300).catch(() => []);
    const res = await runPythonQuantBridge('backtest_py', { symbol, candles }, 30000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'alphalens') {
    const candles = await exchange.fetchCandles(symbol, timeframe, 300).catch(() => []);
    const res = await runPythonQuantBridge('alphalens_ic', { symbol, candles }, 30000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'repos') {
    const res = await runPythonQuantBridge('repo_status', {}, 15000);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'paper') {
    console.log(`🤖 Starting Live Paper Trading Worker (${strategyArg})...`);
    const trader = new PaperTrader('binance');
    await trader.start({ symbol, timeframe, strategyId: strategyArg, pollIntervalMs: 15000 });
    setInterval(() => {
      const state = trader.getState();
      const latestLog = state.logs[0];
      console.log(
        `[${new Date().toLocaleTimeString()}] Equity: $${state.equity.toFixed(2)} | Price: $${state.lastPrice.toFixed(2)} | ${latestLog?.message || ''}`
      );
    }, 15000);
    return;
  }

  if (command === 'train-meta') {
    const trainStratId = (args[3] || 'ema_vwap_liquidity') as StrategyId;
    const limit = Number(args[4] || 1000);
    console.log(`🧠 Building Triple-Barrier dataset & training LightGBM + Conformal + HMM Meta-Model (${symbol} ${timeframe}, ${trainStratId})...`);
    const candles = await exchange.fetchCandles(symbol, timeframe, limit);
    if (candles.length < 150) {
      throw new Error(`Insufficient candles (${candles.length}) for train-meta.`);
    }

    const strat = createStrategy(trainStratId);
    const events: SetupFeatureVector[] = [];
    for (let i = 60; i < candles.length - 16; i++) {
      const slice = candles.slice(Math.max(0, i - 220), i + 1);
      const sig = strat.analyze(slice);
      if (sig.type === 'BUY' || sig.type === 'SELL') {
        const vec = extractSetupFeatures({
          symbol,
          timeframe,
          strategyId: trainStratId,
          candles: slice,
          signal: sig,
          executed: false
        });
        if (vec) events.push(vec);
      }
    }

    const dataDir = path.join(process.cwd(), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const candlesPath = path.join(dataDir, 'train_meta_candles.json');
    const eventsPath = path.join(dataDir, 'train_meta_events.jsonl');
    fs.writeFileSync(candlesPath, JSON.stringify(candles), 'utf8');
    fs.writeFileSync(eventsPath, events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');

    console.log(`Logged ${events.length} point-in-time candidate setup events. Running quant-ml/train_meta_model.py...`);
    const pyScript = path.join(process.cwd(), 'quant-ml', 'train_meta_model.py');
    const pyRes = spawnSync('python', [
      pyScript,
      '--candles', candlesPath,
      '--events', eventsPath,
      '--symbol', symbol,
      '--timeframe', timeframe
    ], { encoding: 'utf8' });

    if (pyRes.status !== 0) {
      throw new Error(`Python trainer failed: ${pyRes.stderr || pyRes.stdout}`);
    }

    const summary = JSON.parse((pyRes.stdout || '').trim().split('\n').pop() || '{}');
    const cmpTable = new Table({
      head: ['OOS Evaluation', 'Trade Count', 'Win Rate %', 'Profit Factor', 'Max DD %', 'Expectancy (R)'],
      colWidths: [24, 14, 13, 15, 12, 16]
    });
    cmpTable.push(
      [
        'Baseline (Unfiltered)',
        String(summary.baseline?.trades ?? 0),
        `${summary.baseline?.winRate ?? 0}%`,
        String(summary.baseline?.profitFactor ?? 0),
        `${summary.baseline?.maxDrawdownPct ?? 0}%`,
        `${summary.baseline?.expectancyR ?? 0}R`
      ],
      [
        'Meta-Labeled + Conformal',
        String(summary.metaFiltered?.trades ?? 0),
        `${summary.metaFiltered?.winRate ?? 0}%`,
        String(summary.metaFiltered?.profitFactor ?? 0),
        `${summary.metaFiltered?.maxDrawdownPct ?? 0}%`,
        `${summary.metaFiltered?.expectancyR ?? 0}R`
      ]
    );
    console.log('\n' + cmpTable.toString());
    console.log(`\nOOS Precision: ${summary.oosPrecision} | Recall: ${summary.oosRecall} | Model: ${summary.modelPath}`);
    console.log('Top SHAP Drivers:', (summary.shapTop10 || []).slice(0, 5).map((d: any) => `${d.feature}(${d.importance})`).join(', '));
    return;
  }

  if (command === 'backtest' || command === 'test') {
    console.log(`📥 Downloading historical ${timeframe} candles from Binance...`);
    const candles = await exchange.fetchCandles(symbol, timeframe, 500);
    console.log(`Loaded ${candles.length} historical candles.\n`);

    const strategies = STRATEGY_CATALOG.map(meta => createStrategy(meta.id));

    const resultsTable = new Table({
      head: ['Strategy Engine', 'Final $', 'Return %', 'Trades', 'Win %', 'PF', 'Sharpe', 'Sortino', 'Max DD', 'Fees $'],
      colWidths: [40, 11, 10, 8, 8, 7, 8, 9, 9, 9]
    });

    for (const strat of strategies) {
      const engine = new BacktestEngine(strat, 10000, 2.0, true);
      const res = engine.run(candles, symbol);

      resultsTable.push([
        res.strategyName,
        `$${res.finalBalance.toFixed(0)}`,
        `${res.totalPnlPercent >= 0 ? '+' : ''}${res.totalPnlPercent.toFixed(1)}%`,
        res.totalTrades.toString(),
        `${res.winRate.toFixed(1)}%`,
        res.profitFactor.toString(),
        res.sharpeRatio.toString(),
        res.sortinoRatio.toString(),
        `${res.maxDrawdownPercent.toFixed(1)}%`,
        `$${res.totalFeesPaid.toFixed(0)}`
      ]);
    }

    console.log(resultsTable.toString());

    console.log(`\n📊 Real-Time Market Analysis (Price: $${candles[candles.length - 1].close.toLocaleString()}):`);
    for (const strat of strategies) {
      const signal = strat.analyze(candles);
      console.log(`- [${strat.name}]: ${signal.type} | Reason: ${signal.reason}`);
    }
  }
}

main().catch(err => {
  console.error('Error running trading-worker:', err.message);
  process.exit(1);
});
