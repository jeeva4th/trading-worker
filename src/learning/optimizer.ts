import { MultiAgentCouncilStrategy } from '../agents/tradingCouncil';
import { BacktestEngine } from '../engine/backtester';
import { BacktestResult, Candle, DEFAULT_STRATEGY_SETTINGS, StrategySettings } from '../types';
import { AgentMemoryStore, LearningExperimentRecord, ModelVersionRecord } from './agentMemory';

export interface ChallengerEvaluationResult {
  experiment: LearningExperimentRecord;
  championResult: BacktestResult;
  challengerResult: BacktestResult | null;
  recommendedForApproval: boolean;
  reason: string;
}

function computeExpectancyR(res: BacktestResult): number {
  const trades = res.trades || [];
  if (trades.length === 0) return 0;
  let sumR = 0;
  for (const t of trades) {
    if (typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple)) {
      sumR += t.rMultiple;
    } else {
      const initRisk = t.initialRisk && t.initialRisk > 0 ? t.initialRisk : Math.abs(t.entryPrice - (t.stopLoss ?? t.entryPrice * 0.99));
      sumR += initRisk > 0 && t.amount > 0 ? t.pnl / (initRisk * t.amount) : (t.pnl >= 0 ? 1 : -1);
    }
  }
  return sumR / trades.length;
}

export interface PromotionGateResult {
  passed: boolean;
  totalTrades: number;
  profitFactor: number;
  expectancyR: number;
  maxDrawdownPercent: number;
  failures: string[];
}

export function evaluateStrictPromotionGate(res: BacktestResult, minTrades = 100): PromotionGateResult {
  const expectancyR = Number(computeExpectancyR(res).toFixed(3));
  const failures: string[] = [];
  if (res.totalTrades < minTrades) failures.push(`trades ${res.totalTrades} < ${minTrades}`);
  if (res.profitFactor < 1.5) failures.push(`PF ${res.profitFactor.toFixed(2)} < 1.50`);
  if (expectancyR <= 0.25) failures.push(`Expectancy ${expectancyR.toFixed(2)}R <= 0.25R`);
  if (res.maxDrawdownPercent >= 10.0) failures.push(`MaxDD ${res.maxDrawdownPercent.toFixed(2)}% >= 10.0%`);
  return {
    passed: failures.length === 0,
    totalTrades: res.totalTrades,
    profitFactor: res.profitFactor,
    expectancyR,
    maxDrawdownPercent: res.maxDrawdownPercent,
    failures
  };
}

function scoreBacktestRiskAdjusted(res: BacktestResult): number {
  if (res.totalTrades < 3) return -999;
  const pf = Math.min(4, res.profitFactor);
  const sharpe = Math.max(-3, Math.min(5, res.sharpeRatio));
  const ddPenalty = res.maxDrawdownPercent * 1.4;
  const expBonus = Math.max(-50, Math.min(80, res.expectancy));
  return Number((pf * 18 + sharpe * 12 + expBonus * 0.5 - ddPenalty).toFixed(2));
}

function toMetricsSummary(res: BacktestResult): ModelVersionRecord['metrics'] {
  return {
    netPnl: res.totalPnl,
    profitFactor: res.profitFactor,
    maxDrawdownPercent: res.maxDrawdownPercent,
    expectancy: res.expectancy,
    sharpeRatio: res.sharpeRatio,
    sortinoRatio: res.sortinoRatio,
    winRate: res.winRate,
    totalTrades: res.totalTrades
  };
}

/**
 * Walk-Forward Hyperparameter Optimizer & Champion-vs-Challenger Evaluator.
 * Strictly separates In-Sample candidate search from unseen Out-of-Sample validation,
 * never increases risk limits, and requires manual approval before production deployment.
 */
export class ChampionChallengerOptimizer {
  static runExperiment(
    memory: AgentMemoryStore,
    candles: Candle[],
    symbol: string,
    baseSettings: StrategySettings,
    trigger: LearningExperimentRecord['trigger'] = 'MANUAL',
    minOosTrades = 100
  ): ChallengerEvaluationResult {
    const champion = memory.getChampion();
    const championSettings: StrategySettings = { ...DEFAULT_STRATEGY_SETTINGS, ...baseSettings, ...(champion.settings || {}) };

    if (candles.length < 180) {
      const emptyBt = new BacktestEngine(new MultiAgentCouncilStrategy(championSettings), championSettings.initialBalance, championSettings.riskPerTradePercent, championSettings.useTrailingStop, {}, championSettings).run(candles, symbol);
      const exp: LearningExperimentRecord = {
        experimentId: `exp_${Date.now()}`,
        timestamp: Date.now(),
        trigger,
        symbol,
        championVersionId: champion.versionId,
        promoted: false,
        approvedBy: 'REJECTED',
        summary: `Insufficient candles (${candles.length} < 180) for In-Sample / Out-of-Sample split`,
        hypotheses: []
      };
      memory.addExperiment(exp);
      return {
        experiment: exp,
        championResult: emptyBt,
        challengerResult: null,
        recommendedForApproval: false,
        reason: exp.summary
      };
    }

    // Strict temporal split: 60% In-Sample search, 40% unseen Out-of-Sample validation
    const splitIdx = Math.floor(candles.length * 0.6);
    const inSample = candles.slice(0, splitIdx);
    const outOfSample = candles.slice(splitIdx);

    // Safe hyperparameter search space (never increases riskPerTradePercent, maxDailyLossPercent, or maxOpenPositions)
    const candidateGrid: Array<{ label: string; patch: Partial<StrategySettings> }> = [
      {
        label: 'Conservative High-Conviction',
        patch: { minSetupConfidence: 70, minRiskRewardRatio: 2.2, breakEvenR: 1.3, partialTpR: 1.8, trailingStopAtrMult: 2.1 }
      },
      {
        label: 'Balanced Liquidity Reversal',
        patch: { minSetupConfidence: 65, minRiskRewardRatio: 2.0, breakEvenR: 1.2, partialTpR: 1.6, minWickRatio: 0.38 }
      },
      {
        label: 'Trend Runner (Wider Trail)',
        patch: { minSetupConfidence: 62, minRiskRewardRatio: 2.5, breakEvenR: 1.35, partialTpR: 1.9, trailingStopAtrMult: 2.3 }
      },
      {
        label: 'Strict Anti-Chop',
        patch: { minSetupConfidence: 72, minRiskRewardRatio: 2.2, liquidityLookback: 24, breakEvenR: 1.25, partialTpR: 1.7 }
      }
    ];

    let bestCandidate = candidateGrid[0];
    let bestInSampleScore = -Infinity;

    for (const cand of candidateGrid) {
      const merged: StrategySettings = {
        ...championSettings,
        ...cand.patch,
        // Hard safety locks: never increase risk
        riskPerTradePercent: Math.min(championSettings.riskPerTradePercent, baseSettings.riskPerTradePercent),
        maxDailyLossPercent: Math.min(championSettings.maxDailyLossPercent ?? 2, baseSettings.maxDailyLossPercent ?? 2),
        maxOpenPositions: Math.min(championSettings.maxOpenPositions ?? 1, baseSettings.maxOpenPositions ?? 1)
      };
      const bt = new BacktestEngine(
        new MultiAgentCouncilStrategy(merged),
        merged.initialBalance,
        merged.riskPerTradePercent,
        merged.useTrailingStop,
        {},
        merged
      ).run(inSample, symbol);
      const sc = scoreBacktestRiskAdjusted(bt);
      if (sc > bestInSampleScore) {
        bestInSampleScore = sc;
        bestCandidate = cand;
      }
    }

    // Evaluate Champion vs Best Challenger on IDENTICAL UNSEEN Out-of-Sample data
    const champOos = new BacktestEngine(
      new MultiAgentCouncilStrategy(championSettings),
      championSettings.initialBalance,
      championSettings.riskPerTradePercent,
      championSettings.useTrailingStop,
      {},
      championSettings
    ).run(outOfSample, symbol);

    const challengerSettings: StrategySettings = {
      ...championSettings,
      ...bestCandidate.patch,
      riskPerTradePercent: Math.min(championSettings.riskPerTradePercent, baseSettings.riskPerTradePercent),
      maxDailyLossPercent: Math.min(championSettings.maxDailyLossPercent ?? 2, baseSettings.maxDailyLossPercent ?? 2),
      maxOpenPositions: Math.min(championSettings.maxOpenPositions ?? 1, baseSettings.maxOpenPositions ?? 1)
    };

    const chalOos = new BacktestEngine(
      new MultiAgentCouncilStrategy(challengerSettings),
      challengerSettings.initialBalance,
      challengerSettings.riskPerTradePercent,
      challengerSettings.useTrailingStop,
      {},
      challengerSettings
    ).run(outOfSample, symbol);

    const champScore = scoreBacktestRiskAdjusted(champOos);
    const chalScore = scoreBacktestRiskAdjusted(chalOos);

    const gate = evaluateStrictPromotionGate(chalOos, minOosTrades);
    const meaningfulImprovement =
      gate.passed &&
      chalScore > champScore &&
      chalOos.expectancy >= champOos.expectancy;

    const challengerVersionId = `v1.${memory.getState().modelVersions.length}.0-${bestCandidate.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const challengerVer: ModelVersionRecord = {
      versionId: challengerVersionId,
      createdAt: Date.now(),
      label: bestCandidate.label,
      status: 'CHALLENGER',
      settings: bestCandidate.patch,
      metrics: toMetricsSummary(chalOos),
      notes: `OOS (${outOfSample.length} bars): PF ${chalOos.profitFactor}, Exp ${gate.expectancyR}R ($${chalOos.expectancy}), MaxDD ${chalOos.maxDrawdownPercent}%, Sharpe ${chalOos.sharpeRatio}`
    };
    memory.addModelVersion(challengerVer);

    const reason = !gate.passed
      ? `Strict OOS Promotion Gate FAILED (${gate.failures.join(', ')}) — auto-deploy blocked`
      : meaningfulImprovement
        ? `Challenger '${bestCandidate.label}' passed Strict OOS Gate (Trades ${chalOos.totalTrades}, PF ${chalOos.profitFactor}, Exp ${gate.expectancyR}R, MaxDD ${chalOos.maxDrawdownPercent}%) — ready for manual approval`
        : `Champion retained (OOS Score ${champScore} vs Challenger ${chalScore})`;

    const exp: LearningExperimentRecord = {
      experimentId: `exp_${Date.now()}`,
      timestamp: Date.now(),
      trigger,
      symbol,
      championVersionId: champion.versionId,
      challengerVersionId,
      championMetrics: toMetricsSummary(champOos),
      challengerMetrics: toMetricsSummary(chalOos),
      promoted: false,
      approvedBy: meaningfulImprovement ? 'PENDING_APPROVAL' : 'REJECTED',
      summary: reason,
      hypotheses: [bestCandidate.label]
    };
    memory.addExperiment(exp);

    return {
      experiment: exp,
      championResult: champOos,
      challengerResult: chalOos,
      recommendedForApproval: meaningfulImprovement,
      reason
    };
  }
}
