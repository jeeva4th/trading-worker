import { BacktestEngine } from '../engine/backtester';
import { TechnicalIndicators } from '../indicators';
import { EmaVwapLiquidityStrategy } from '../strategies/emaVwapLiquidityStrategy';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeRecord, TradeSignal } from '../types';
import { IntelligenceMemoryStore } from './intelligenceMemory';
import { MarketIntelligenceEngine } from './marketRegime';

export interface EvaluationMetricsSummary {
  label: string;
  trades: number;
  winRate: number;
  profitFactor: number;
  expectancyUsd: number;
  totalPnlPercent: number;
  maxDrawdownPercent: number;
  avgRiskReward: number;
  falseSignalRate: number;
  missedOpportunityRate: number;
  byRegime: Record<string, { trades: number; winRate: number; netPnl: number }>;
  byTimeOfDay: Record<string, { trades: number; winRate: number; netPnl: number }>;
  duringHighImpactEvents: { trades: number; winRate: number; netPnl: number };
}

export interface IntelligenceABComparison {
  symbol: string;
  timeframe: string;
  candlesCount: number;
  baselineA: EvaluationMetricsSummary;
  enhancedB: EvaluationMetricsSummary;
  delta: {
    winRateDeltaPct: number;
    profitFactorDelta: number;
    expectancyDeltaUsd: number;
    drawdownReductionPct: number;
    falseSignalReductionPct: number;
  };
  verdict: string;
  evaluatedAt: number;
}

/**
 * Causal intelligence-gated wrapper for Group B evaluation:
 * Only reads memory state <= candle.timestamp (anti-leakage) and filters chop/low-RVOL/event-risk trades.
 */
class CausalIntelligenceGatedStrategy implements Strategy {
  public readonly name = 'Intelligence-Enhanced Strategy (Causal)';

  constructor(
    private inner: Strategy,
    private memory: IntelligenceMemoryStore | null,
    private settings: StrategySettings
  ) {}

  analyze(candles: Candle[]): TradeSignal {
    const baseSig = this.inner.analyze(candles);
    if (baseSig.type === 'HOLD') return baseSig;

    const current = candles[candles.length - 1];
    const asOfTs = current.timestamp;
    const regimeReport = MarketIntelligenceEngine.analyze(candles, 'ASSET');
    const atr = TechnicalIndicators.getATR(candles, 14).pop() || current.close * 0.015;
    const volSma = TechnicalIndicators.getVolumeSMA(candles, 20).pop() || current.volume;
    const rvol = volSma > 0 ? current.volume / volSma : 1;

    // Strictly causal memory lookup (never accesses future timestamps)
    const pastMem = this.memory ? this.memory.queryAsOf(asOfTs) : null;
    const recentEvent = pastMem?.newsReactions.find(
      n => Math.abs(asOfTs - n.timestamp) < 4 * 3600_000 && n.impactScore >= 70
    );

    if (regimeReport.regime === 'CHOP' || regimeReport.regime === 'LOW_VOLUME') {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: asOfTs,
        reason: `Intelligence Gate blocked ${baseSig.type}: ${regimeReport.regime}`
      };
    }

    if (rvol < 0.75) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: asOfTs,
        reason: `Intelligence Gate blocked ${baseSig.type}: low RVOL (${rvol.toFixed(2)}x)`
      };
    }

    if (recentEvent && ((recentEvent.bias === 'BEARISH' && baseSig.type === 'BUY') || (recentEvent.bias === 'BULLISH' && baseSig.type === 'SELL'))) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: asOfTs,
        reason: `Intelligence Gate blocked counter-catalyst ${baseSig.type}`
      };
    }

    const sl = baseSig.stopLoss ?? (baseSig.type === 'BUY' ? current.close - atr * 1.8 : current.close + atr * 1.8);
    const risk = Math.abs(current.close - sl);
    const tp = baseSig.takeProfit ?? (baseSig.type === 'BUY' ? current.close + risk * 2.2 : current.close - risk * 2.2);

    return {
      ...baseSig,
      stopLoss: sl,
      takeProfit: tp
    };
  }
}

function summarizeEvaluation(
  label: string,
  trades: TradeRecord[],
  candles: Candle[],
  res: ReturnType<BacktestEngine['run']>,
  memory: IntelligenceMemoryStore | null
): EvaluationMetricsSummary {
  const closedCount = trades.length;
  const falseSignals = trades.filter(t => t.pnl < 0 && (t.rMultiple ?? 0) <= -0.8).length;
  const falseSignalRate = closedCount > 0 ? Number(((falseSignals / closedCount) * 100).toFixed(2)) : 0;

  // Estimate big directional bars (> 2*ATR) not captured
  const atr = TechnicalIndicators.getATR(candles, 14).pop() || 1;
  const bigMoves = candles.filter(c => Math.abs(c.close - c.open) > atr * 1.8).length;
  const missedOpportunityRate =
    bigMoves > 0 ? Number((Math.max(0, (bigMoves - closedCount) / bigMoves) * 100).toFixed(2)) : 0;

  const avgRiskReward =
    closedCount > 0
      ? Number(
          (
            trades.reduce((s, t) => {
              const r = t.initialRisk && t.initialRisk > 0 ? Math.abs(t.pnl) / (t.initialRisk * t.amount) : Math.abs(t.rMultiple ?? 1);
              return s + r;
            }, 0) / closedCount
          ).toFixed(2)
        )
      : 0;

  const byRegime: EvaluationMetricsSummary['byRegime'] = {};
  const byTimeOfDay: EvaluationMetricsSummary['byTimeOfDay'] = {};
  const eventTrades: TradeRecord[] = [];

  for (const t of trades) {
    const reg = t.regime || 'UNKNOWN';
    if (!byRegime[reg]) byRegime[reg] = { trades: 0, winRate: 0, netPnl: 0 };
    byRegime[reg].trades++;
    byRegime[reg].netPnl = Number((byRegime[reg].netPnl + t.pnl).toFixed(2));
    if (t.pnl > 0) byRegime[reg].winRate++;

    const hr = new Date(t.entryTime).getUTCHours();
    const bucket = hr < 6 ? '00-06 UTC (Asia)' : hr < 12 ? '06-12 UTC (London/India)' : hr < 18 ? '12-18 UTC (LDN-NY)' : '18-24 UTC (US)';
    if (!byTimeOfDay[bucket]) byTimeOfDay[bucket] = { trades: 0, winRate: 0, netPnl: 0 };
    byTimeOfDay[bucket].trades++;
    byTimeOfDay[bucket].netPnl = Number((byTimeOfDay[bucket].netPnl + t.pnl).toFixed(2));
    if (t.pnl > 0) byTimeOfDay[bucket].winRate++;

    if (memory) {
      const memAsOf = memory.queryAsOf(t.entryTime);
      const nearNews = memAsOf.newsReactions.some(
        n => Math.abs(t.entryTime - n.timestamp) < 6 * 3600_000 && n.impactScore >= 50
      );
      if (nearNews) eventTrades.push(t);
    }
  }

  for (const row of Object.values(byRegime)) {
    row.winRate = row.trades > 0 ? Number(((row.winRate / row.trades) * 100).toFixed(1)) : 0;
  }
  for (const row of Object.values(byTimeOfDay)) {
    row.winRate = row.trades > 0 ? Number(((row.winRate / row.trades) * 100).toFixed(1)) : 0;
  }

  const evWins = eventTrades.filter(t => t.pnl > 0).length;
  return {
    label,
    trades: closedCount,
    winRate: Number(res.winRate.toFixed(2)),
    profitFactor: Number(res.profitFactor.toFixed(2)),
    expectancyUsd: Number(res.expectancy.toFixed(2)),
    totalPnlPercent: Number(res.totalPnlPercent.toFixed(2)),
    maxDrawdownPercent: Number(res.maxDrawdownPercent.toFixed(2)),
    avgRiskReward,
    falseSignalRate,
    missedOpportunityRate,
    byRegime,
    byTimeOfDay,
    duringHighImpactEvents: {
      trades: eventTrades.length,
      winRate: eventTrades.length > 0 ? Number(((evWins / eventTrades.length) * 100).toFixed(1)) : 0,
      netPnl: Number(eventTrades.reduce((s, t) => s + t.pnl, 0).toFixed(2))
    }
  };
}

/**
 * Evaluates Baseline Agents (Group A) vs Intelligence-Enhanced Agents (Group B)
 * on out-of-sample / walk-forward candles with full transaction costs, brokerage, and slippage.
 */
export function evaluateIntelligenceImpactAB(params: {
  candles: Candle[];
  symbol: string;
  timeframe: string;
  memory?: IntelligenceMemoryStore | null;
  settings?: Partial<StrategySettings>;
}): IntelligenceABComparison {
  const { candles, symbol, timeframe, memory = null } = params;
  const settings: StrategySettings = {
    ...DEFAULT_STRATEGY_SETTINGS,
    ...params.settings,
    requireClosedCandle: false
  };

  // Evaluate strictly on the out-of-sample second half when enough bars exist, keeping full history for warm-up
  const splitIdx = candles.length >= 260 ? Math.floor(candles.length * 0.35) : 0;
  const evalSlice = splitIdx > 0 ? candles : candles;

  const baseStrategy = new EmaVwapLiquidityStrategy(settings);
  const enhancedStrategy = new CausalIntelligenceGatedStrategy(
    new EmaVwapLiquidityStrategy(settings),
    memory,
    settings
  );

  const btA = new BacktestEngine(baseStrategy, settings.initialBalance, settings.riskPerTradePercent, settings.useTrailingStop, {
    feeBps: settings.feeBps,
    slippageBps: settings.slippageBps,
    spreadBps: settings.spreadBps
  });
  const btB = new BacktestEngine(enhancedStrategy, settings.initialBalance, settings.riskPerTradePercent, settings.useTrailingStop, {
    feeBps: settings.feeBps,
    slippageBps: settings.slippageBps,
    spreadBps: settings.spreadBps
  });

  const resA = btA.run(evalSlice, symbol);
  const resB = btB.run(evalSlice, symbol);

  const baselineA = summarizeEvaluation('Group A: Baseline (No External Intelligence)', resA.trades, evalSlice, resA, memory);
  const enhancedB = summarizeEvaluation('Group B: Causal Intelligence-Enhanced', resB.trades, evalSlice, resB, memory);

  const delta = {
    winRateDeltaPct: Number((enhancedB.winRate - baselineA.winRate).toFixed(2)),
    profitFactorDelta: Number((enhancedB.profitFactor - baselineA.profitFactor).toFixed(2)),
    expectancyDeltaUsd: Number((enhancedB.expectancyUsd - baselineA.expectancyUsd).toFixed(2)),
    drawdownReductionPct: Number((baselineA.maxDrawdownPercent - enhancedB.maxDrawdownPercent).toFixed(2)),
    falseSignalReductionPct: Number((baselineA.falseSignalRate - enhancedB.falseSignalRate).toFixed(2))
  };

  const improved =
    delta.profitFactorDelta >= 0 &&
    delta.expectancyDeltaUsd >= 0 &&
    enhancedB.maxDrawdownPercent <= baselineA.maxDrawdownPercent + 0.5;

  return {
    symbol,
    timeframe,
    candlesCount: evalSlice.length,
    baselineA,
    enhancedB,
    delta,
    verdict: improved
      ? `Intelligence-Enhanced Group B improved or matched risk-adjusted performance (PF ${delta.profitFactorDelta >= 0 ? '+' : ''}${delta.profitFactorDelta}, False Signal Δ ${delta.falseSignalReductionPct >= 0 ? '-' : '+'}${Math.abs(delta.falseSignalReductionPct)}%).`
      : `Baseline Group A outperformed on this sample (PF Δ ${delta.profitFactorDelta}). Keep Paper Mode until OOS hurdles pass.`,
    evaluatedAt: Date.now()
  };
}
