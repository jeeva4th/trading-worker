import Table from 'cli-table3';
import { ExchangeConnector } from './connectors/exchange';
import { createStrategy, STRATEGY_CATALOG } from './strategies';
import { BacktestEngine } from './engine/backtester';
import { PaperTrader } from './engine/paperTrader';
import { startServer } from './server';
import { StrategyId } from './types';
import { parseTradingViewInput } from './utils/tradingviewParser';
import { DexRiskScorer } from './dex';
import { EconomicNewsEngine } from './news';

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
