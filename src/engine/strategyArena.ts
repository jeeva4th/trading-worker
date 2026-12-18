import { TechnicalIndicators } from '../indicators';
import { createStrategy, STRATEGY_CATALOG } from '../strategies';
import { Candle, StrategyId, StrategySettings, DEFAULT_STRATEGY_SETTINGS } from '../types';
import { BacktestEngine } from './backtester';

export interface ArenaRankingEntry {
  rank: number;
  strategyId: StrategyId;
  strategyName: string;
  arenaScore: number;
  sharpeRatio: number;
  sortinoRatio: number;
  profitFactor: number;
  totalPnlPercent: number;
  winRate: number;
  maxDrawdownPercent: number;
  totalTrades: number;
  expectancy: number;
  totalFeesPaid: number;
}

export interface ArenaReport {
  symbol: string;
  timeframe: string;
  regime: string;
  candlesUsed: number;
  rankings: ArenaRankingEntry[];
  recommendedStrategyId: StrategyId;
  recommendedStrategyName: string;
  evaluatedAt: number;
}

function classifyArenaRegime(candles: Candle[], macroEmaPeriod: number): string {
  if (candles.length < macroEmaPeriod + 5) return 'INSUFFICIENT DATA';
  const adxList = TechnicalIndicators.getADX(candles, 14);
  const ema200 = TechnicalIndicators.getEMA(candles, macroEmaPeriod);
  const latestAdx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 0;
  const latestEma = ema200.length > 0 ? ema200[ema200.length - 1] : null;
  const close = candles[candles.length - 1].close;

  if (latestAdx > 22) {
    if (latestEma !== null && close > latestEma) return 'BULLISH TREND';
    if (latestEma !== null && close < latestEma) return 'BEARISH TREND';
    return 'TRENDING';
  }
  if (latestAdx < 18) return 'RANGING';
  return 'CHOP';
}

/**
 * Evaluate all 6 built-in strategies via backtest on the provided candles,
 * rank them by a composite arenaScore, and recommend the best.
 * Pure function — no network calls; pass candles in.
 */
export function runStrategyArena(
  candles: Candle[],
  symbol: string,
  timeframe: string,
  settings: StrategySettings = { ...DEFAULT_STRATEGY_SETTINGS }
): ArenaReport {
  const regime = classifyArenaRegime(candles, settings.macroEmaPeriod);
  const entries: ArenaRankingEntry[] = [];

  for (const meta of STRATEGY_CATALOG) {
    const strategy = createStrategy(meta.id, settings);
    const engine = new BacktestEngine(
      strategy,
      settings.initialBalance,
      settings.riskPerTradePercent,
      settings.useTrailingStop,
      { feeBps: settings.feeBps, slippageBps: settings.slippageBps, spreadBps: settings.spreadBps },
      settings
    );

    const result = engine.run(candles, symbol);

    const cappedPf = Math.min(result.profitFactor, 10);
    const arenaScore = Number((
      (result.sharpeRatio ?? 0) * 25 +
      Math.min(cappedPf, 5) * 10 +
      (result.totalPnlPercent ?? 0) * 1.5 +
      (result.winRate ?? 0) * 0.4 -
      Math.abs(result.maxDrawdownPercent ?? 0) * 1.2
    ).toFixed(2));

    entries.push({
      rank: 0,
      strategyId: meta.id,
      strategyName: meta.name,
      arenaScore,
      totalPnlPercent: Number((result.totalPnlPercent ?? 0).toFixed(2)),
      winRate: Number((result.winRate ?? 0).toFixed(2)),
      profitFactor: Number((result.profitFactor ?? 0).toFixed(2)),
      sharpeRatio: Number((result.sharpeRatio ?? 0).toFixed(2)),
      sortinoRatio: Number((result.sortinoRatio ?? 0).toFixed(2)),
      maxDrawdownPercent: Number((result.maxDrawdownPercent ?? 0).toFixed(2)),
      totalTrades: result.trades?.length ?? 0,
      expectancy: Number((result.expectancy ?? 0).toFixed(4)),
      totalFeesPaid: Number((result.totalFeesPaid ?? 0).toFixed(2))
    });
  }

  entries.sort((a, b) => b.arenaScore - a.arenaScore);
  entries.forEach((e, i) => { e.rank = i + 1; });

  const winner = entries[0];

  return {
    symbol,
    timeframe,
    regime,
    candlesUsed: candles.length,
    rankings: entries,
    recommendedStrategyId: winner.strategyId,
    recommendedStrategyName: winner.strategyName,
    evaluatedAt: Date.now()
  };
}
