import path from 'path';
import { BacktestEngine } from '../engine/backtester';
import { TechnicalIndicators } from '../indicators';
import { MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { analyzeMarketStructure } from '../intelligence/marketStructure';
import { createStrategy } from '../strategies';
import {
  Candle,
  DEFAULT_STRATEGY_SETTINGS,
  Position,
  SignalType,
  Strategy,
  StrategyId,
  StrategySettings
} from '../types';
import { readJsonWithBackup, writeJsonAtomic } from '../utils/logger';

export const ALL_MTF_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'] as const;
export type MtfTimeframe = (typeof ALL_MTF_TIMEFRAMES)[number];

export type AutonomousAgentId =
  | 'scalping'
  | 'intraday'
  | 'swing'
  | 'trend'
  | 'breakout'
  | 'liquidity'
  | 'vwap'
  | 'ema';

export interface AutonomousAgentProfile {
  id: AutonomousAgentId;
  name: string;
  role: string;
  strategyId: StrategyId;
  strategyLabel: string;
  settingsOverrides: Partial<StrategySettings>;
}

export const AUTONOMOUS_AGENT_PROFILES: AutonomousAgentProfile[] = [
  {
    id: 'scalping',
    name: 'Scalping Agent',
    role: 'Short-term microstructure & rapid momentum opportunities',
    strategyId: 'alpha_quant',
    strategyLabel: 'Alpha Quant (Fast Momentum)',
    settingsOverrides: { fastEmaPeriod: 5, slowEmaPeriod: 13, riskRewardRatio: 1.8, trailingStopAtrMult: 1.4 }
  },
  {
    id: 'intraday',
    name: 'Intraday Agent',
    role: 'Intraday session directional & RVOL swings',
    strategyId: 'ensemble',
    strategyLabel: 'Quant Ensemble (RVOL + Confluence)',
    settingsOverrides: { fastEmaPeriod: 9, slowEmaPeriod: 21, riskRewardRatio: 2.0 }
  },
  {
    id: 'swing',
    name: 'Swing Agent',
    role: 'Medium-term multi-session structural trends',
    strategyId: 'adaptive',
    strategyLabel: 'Adaptive Regime (ADX + 200 EMA)',
    settingsOverrides: { fastEmaPeriod: 12, slowEmaPeriod: 26, riskRewardRatio: 2.5, trailingStopAtrMult: 2.4 }
  },
  {
    id: 'trend',
    name: 'Trend Agent',
    role: 'Trend continuation & momentum alignment',
    strategyId: 'trend',
    strategyLabel: 'EMA Trend-Following + RSI',
    settingsOverrides: { fastEmaPeriod: 9, slowEmaPeriod: 21, riskRewardRatio: 2.2 }
  },
  {
    id: 'breakout',
    name: 'Breakout Agent',
    role: 'Support/resistance & volatility expansion breakouts',
    strategyId: 'alpha_quant',
    strategyLabel: 'Alpha Quant (Breakout + Supertrend)',
    settingsOverrides: { supertrendPeriod: 10, supertrendMultiplier: 2.5, riskRewardRatio: 2.3 }
  },
  {
    id: 'liquidity',
    name: 'Liquidity Agent',
    role: 'Liquidity sweeps, stop-runs & market structure shifts',
    strategyId: 'ema_vwap_liquidity',
    strategyLabel: 'EMA VWAP Liquidity Reaction',
    settingsOverrides: { liquidityLookback: 20, minWickRatio: 0.35, riskRewardRatio: 2.2 }
  },
  {
    id: 'vwap',
    name: 'VWAP Agent',
    role: 'Session VWAP mean-reversion & institutional bands',
    strategyId: 'reversion',
    strategyLabel: 'VWAP / Bollinger Mean Reversion',
    settingsOverrides: { bbPeriod: 20, bbStdDev: 2.0, riskRewardRatio: 2.0 }
  },
  {
    id: 'ema',
    name: 'EMA Agent',
    role: 'Moving average ribbon alignment & dynamic S/R',
    strategyId: 'trend',
    strategyLabel: 'EMA 9/20/200 Ribbon',
    settingsOverrides: { fastEmaPeriod: 9, slowEmaPeriod: 20, macroEmaPeriod: 200, riskRewardRatio: 2.1 }
  }
];

export interface TimeframePerformanceMetrics {
  timeframe: MtfTimeframe;
  candleCount: number;
  winRate: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  riskRewardRatio: number;
  totalTrades: number;
  expectancy: number;
  sharpeRatio: number;
  totalPnlPercent: number;
  // Out-of-sample (35% chronological holdout) validation
  oosTrades: number;
  oosWinRate: number;
  oosProfitFactor: number;
  oosExpectancy: number;
  oosPnlPercent: number;
  // Market structure & signal quality
  trendAccuracy: number; // 0-100
  structureScore: number; // 0-100
  signalQualityScore: number; // 0-100 composite validated score
  regime: string;
}

export interface TimeframeSwitchRecord {
  timestamp: number;
  agentId: AutonomousAgentId;
  agentName: string;
  symbol: string;
  previousTimeframe: MtfTimeframe;
  newTimeframe: MtfTimeframe;
  reason: string;
  previousScore: number;
  newScore: number;
  metrics: {
    winRate: number;
    profitFactor: number;
    maxDrawdownPercent: number;
    expectancy: number;
    oosProfitFactor: number;
    totalTrades: number;
  };
}

export interface AutonomousAgentSnapshot {
  id: AutonomousAgentId;
  name: string;
  role: string;
  strategyId: StrategyId;
  strategyLabel: string;
  selectedTimeframe: MtfTimeframe;
  signal: SignalType;
  confidence: number; // 0-100
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  riskRewardRatio: number;
  reason: string;
  performance: TimeframePerformanceMetrics;
  timeframeComparison: TimeframePerformanceMetrics[];
  lastEvaluatedAt: number;
}

export interface AutonomousMtfRiskConfig {
  maxRiskPerTradePercent: number;
  maxDailyLossPercent: number;
  minRiskRewardRatio: number;
  allowDuplicatePositions: boolean;
  executionMode: 'PAPER' | 'LIVE';
  liveExecutionApproved: boolean;
}

export const DEFAULT_AUTONOMOUS_MTF_RISK: AutonomousMtfRiskConfig = {
  maxRiskPerTradePercent: 0.5,
  maxDailyLossPercent: 2.0,
  minRiskRewardRatio: 1.8,
  allowDuplicatePositions: false,
  executionMode: 'PAPER',
  liveExecutionApproved: false
};

export interface AutonomousMtfConsensusReport {
  symbol: string;
  timestamp: number;
  marketCondition: {
    regime: string;
    tradeable: boolean;
    adx: number;
    trendDirection: string;
    summary: string;
  };
  consensusAction: SignalType;
  consensusConfidence: number;
  consensusReason: string;
  conflictDetected: boolean;
  conflictSummary: string;
  buyVotes: number;
  sellVotes: number;
  holdVotes: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  riskRewardRatio: number;
  riskApproved: boolean;
  riskReasons: string[];
  riskConfig: AutonomousMtfRiskConfig;
  agents: AutonomousAgentSnapshot[];
  switchHistory: TimeframeSwitchRecord[];
}

interface PersistedMtfState {
  selectedBySymbolAgent: Record<string, { timeframe: MtfTimeframe; score: number; updatedAt: number }>;
  switchHistory: TimeframeSwitchRecord[];
  riskConfig: AutonomousMtfRiskConfig;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeTrendAccuracy(candles: Candle[]): number {
  if (candles.length < 30) return 50;
  const emaFast = TechnicalIndicators.getEMA(candles, 9);
  const emaSlow = TechnicalIndicators.getEMA(candles, 21);
  if (emaFast.length < 2 || emaSlow.length < 2) return 50;
  let aligned = 0;
  let total = 0;
  const count = Math.min(60, emaSlow.length - 1);
  for (let k = 0; k < count; k++) {
    const fVal = emaFast[emaFast.length - 1 - count + k];
    const sVal = emaSlow[emaSlow.length - 1 - count + k];
    const cIdx = candles.length - 1 - count + k;
    const dir = fVal >= sVal ? 1 : -1;
    const nextMove = candles[cIdx + 1].close - candles[cIdx].close;
    if ((dir > 0 && nextMove >= 0) || (dir < 0 && nextMove <= 0)) {
      aligned++;
    }
    total++;
  }
  return total > 0 ? Number(((aligned / total) * 100).toFixed(1)) : 50;
}

function computeStructureClarity(candles: Candle[], symbol: string): { score: number; regime: string; trendDirection: string; adx: number; tradeable: boolean; summary: string } {
  if (candles.length < 48) {
    return { score: 40, regime: 'INSUFFICIENT_DATA', trendDirection: 'NEUTRAL', adx: 0, tradeable: false, summary: 'Insufficient bars' };
  }
  const regime = MarketIntelligenceEngine.analyze(candles, symbol);
  const struct = analyzeMarketStructure(candles);
  let clarity = struct.structureQuality ?? 50;
  if (struct.bias === 'BULLISH' || struct.bias === 'BEARISH') clarity += 10;
  if (struct.event !== 'NONE') clarity += 12;
  if (regime.tradeable) clarity += 10;
  else clarity -= 15;
  return {
    score: clamp(Number(clarity.toFixed(1)), 0, 100),
    regime: regime.detailedRegime,
    trendDirection: struct.bias,
    adx: regime.adx,
    tradeable: regime.tradeable,
    summary: regime.summary
  };
}

/**
 * Evaluates one agent across a single timeframe using both full-sample backtest
 * and strict chronological In-Sample (65%) / Out-of-Sample (35%) validation
 * with transaction costs and slippage included.
 */
export function evaluateAgentOnTimeframe(
  profile: AutonomousAgentProfile,
  symbol: string,
  timeframe: MtfTimeframe,
  candles: Candle[],
  baseSettings: StrategySettings = DEFAULT_STRATEGY_SETTINGS
): TimeframePerformanceMetrics {
  const mergedSettings: StrategySettings = {
    ...DEFAULT_STRATEGY_SETTINGS,
    ...baseSettings,
    ...profile.settingsOverrides,
    feeBps: Math.max(2, baseSettings.feeBps ?? 4),
    slippageBps: Math.max(1, baseSettings.slippageBps ?? 2)
  };

  const structInfo = computeStructureClarity(candles, symbol);
  const trendAccuracy = computeTrendAccuracy(candles);

  if (candles.length < 60) {
    return {
      timeframe,
      candleCount: candles.length,
      winRate: 0,
      profitFactor: 0,
      maxDrawdownPercent: 0,
      riskRewardRatio: 0,
      totalTrades: 0,
      expectancy: 0,
      sharpeRatio: 0,
      totalPnlPercent: 0,
      oosTrades: 0,
      oosWinRate: 0,
      oosProfitFactor: 0,
      oosExpectancy: 0,
      oosPnlPercent: 0,
      trendAccuracy,
      structureScore: structInfo.score,
      signalQualityScore: 0,
      regime: structInfo.regime
    };
  }

  const strategyInstance = createStrategy(profile.strategyId, mergedSettings) as Strategy;
  const costConfig = {
    feeBps: mergedSettings.feeBps,
    slippageBps: mergedSettings.slippageBps,
    spreadBps: mergedSettings.spreadBps
  };
  const fullBt = new BacktestEngine(
    strategyInstance,
    mergedSettings.initialBalance,
    mergedSettings.riskPerTradePercent,
    mergedSettings.useTrailingStop,
    costConfig,
    mergedSettings
  ).run(candles, symbol);

  // Chronological split: 65% In-Sample, 35% Out-of-Sample
  const splitIdx = Math.floor(candles.length * 0.65);
  const oosCandles = candles.slice(Math.max(0, splitIdx - 30)); // 30-bar warmup context
  const oosBt = oosCandles.length >= 45
    ? new BacktestEngine(
        strategyInstance,
        mergedSettings.initialBalance,
        mergedSettings.riskPerTradePercent,
        mergedSettings.useTrailingStop,
        costConfig,
        mergedSettings
      ).run(oosCandles, symbol)
    : fullBt;

  const avgLoss = Math.max(1e-6, fullBt.avgLoss);
  const realizedRr = fullBt.avgWin > 0 ? Number((fullBt.avgWin / avgLoss).toFixed(2)) : 0;

  // Composite validated signal quality score (0-100):
  // Heavily weights Out-of-Sample profit factor, expectancy, drawdown control, and sample size
  let score = 20;
  const oosPfCapped = Math.min(3.5, oosBt.profitFactor);
  const fullPfCapped = Math.min(3.5, fullBt.profitFactor);
  score += oosPfCapped * 14; // up to +49
  score += fullPfCapped * 5; // up to +17.5
  score += clamp(oosBt.expectancy / 10, -15, 15);
  score += (trendAccuracy - 50) * 0.25;
  score += (structInfo.score - 50) * 0.2;
  score -= Math.min(25, fullBt.maxDrawdownPercent * 1.4);

  // Statistical sample-size penalty: avoid choosing a timeframe on 1-2 lucky trades
  if (fullBt.totalTrades === 0) score = 5;
  else if (fullBt.totalTrades < 3) score *= 0.55;
  else if (oosBt.totalTrades === 0) score *= 0.65;

  const signalQualityScore = clamp(Number(score.toFixed(1)), 0, 100);

  return {
    timeframe,
    candleCount: candles.length,
    winRate: fullBt.winRate,
    profitFactor: fullBt.profitFactor,
    maxDrawdownPercent: fullBt.maxDrawdownPercent,
    riskRewardRatio: realizedRr,
    totalTrades: fullBt.totalTrades,
    expectancy: fullBt.expectancy,
    sharpeRatio: fullBt.sharpeRatio,
    totalPnlPercent: fullBt.totalPnlPercent,
    oosTrades: oosBt.totalTrades,
    oosWinRate: oosBt.winRate,
    oosProfitFactor: oosBt.profitFactor,
    oosExpectancy: oosBt.expectancy,
    oosPnlPercent: oosBt.totalPnlPercent,
    trendAccuracy,
    structureScore: structInfo.score,
    signalQualityScore,
    regime: structInfo.regime
  };
}

/**
 * Autonomous Multi-Timeframe Coordinator:
 * - Manages 8 independent trading personalities across 1m..1d
 * - Performs out-of-sample validated timeframe selection & dynamic switching
 * - Computes multi-agent consensus, detects conflicts, and enforces strict risk rules
 */
export class AutonomousMtfCoordinator {
  private readonly statePath: string;
  private state: PersistedMtfState;
  private cache = new Map<string, { report: AutonomousMtfConsensusReport; expiresAt: number }>();

  constructor(dataDir: string = path.join(process.cwd(), 'data')) {
    this.statePath = path.join(dataDir, 'autonomous_mtf_agents.json');
    this.state = this.loadState();
  }

  private loadState(): PersistedMtfState {
    const loaded = readJsonWithBackup<PersistedMtfState>(this.statePath);
    return {
      selectedBySymbolAgent: loaded?.selectedBySymbolAgent || {},
      switchHistory: Array.isArray(loaded?.switchHistory) ? loaded.switchHistory : [],
      riskConfig: {
        ...DEFAULT_AUTONOMOUS_MTF_RISK,
        ...(loaded?.riskConfig || {})
      }
    };
  }

  private saveState(): void {
    writeJsonAtomic(this.statePath, this.state);
  }

  getRiskConfig(): AutonomousMtfRiskConfig {
    return { ...this.state.riskConfig };
  }

  updateRiskConfig(patch: Partial<AutonomousMtfRiskConfig>): AutonomousMtfRiskConfig {
    // Explicit approval required to enable LIVE mode
    const nextLiveApproved = patch.liveExecutionApproved !== undefined
      ? Boolean(patch.liveExecutionApproved)
      : this.state.riskConfig.liveExecutionApproved;
    const requestedMode = patch.executionMode === 'LIVE' && nextLiveApproved ? 'LIVE' : 'PAPER';

    this.state.riskConfig = {
      ...this.state.riskConfig,
      ...patch,
      maxRiskPerTradePercent: clamp(Number(patch.maxRiskPerTradePercent ?? this.state.riskConfig.maxRiskPerTradePercent), 0.1, 2.0),
      maxDailyLossPercent: clamp(Number(patch.maxDailyLossPercent ?? this.state.riskConfig.maxDailyLossPercent), 0.5, 10.0),
      minRiskRewardRatio: clamp(Number(patch.minRiskRewardRatio ?? this.state.riskConfig.minRiskRewardRatio), 1.2, 5.0),
      liveExecutionApproved: nextLiveApproved,
      executionMode: patch.executionMode ? requestedMode : this.state.riskConfig.executionMode
    };
    this.saveState();
    return this.getRiskConfig();
  }

  getSwitchHistory(limit = 40): TimeframeSwitchRecord[] {
    return this.state.switchHistory.slice(0, limit);
  }

  /**
   * Evaluates all 8 agents across all provided timeframe candle maps,
   * selects/adapts each agent's optimal timeframe, generates live signals,
   * resolves multi-agent consensus & conflicts, and validates risk rules.
   */
  evaluate(params: {
    symbol: string;
    candlesByTimeframe: Partial<Record<MtfTimeframe, Candle[]>>;
    baseSettings?: StrategySettings;
    openPositions?: Position[];
    dailyPnlPercent?: number;
    forceReeval?: boolean;
  }): AutonomousMtfConsensusReport {
    const {
      symbol,
      candlesByTimeframe,
      baseSettings = DEFAULT_STRATEGY_SETTINGS,
      openPositions = [],
      dailyPnlPercent = 0,
      forceReeval = false
    } = params;

    const cached = this.cache.get(symbol);
    if (!forceReeval && cached && cached.expiresAt > Date.now()) {
      return cached.report;
    }

    const now = Date.now();
    const agents: AutonomousAgentSnapshot[] = [];
    let stateChanged = false;

    for (const profile of AUTONOMOUS_AGENT_PROFILES) {
      const comparison: TimeframePerformanceMetrics[] = [];
      for (const tf of ALL_MTF_TIMEFRAMES) {
        const tfCandles = candlesByTimeframe[tf];
        if (!tfCandles || tfCandles.length < 40) continue;
        comparison.push(evaluateAgentOnTimeframe(profile, symbol, tf, tfCandles, baseSettings));
      }

      if (comparison.length === 0) {
        continue;
      }

      // Rank timeframes by validated out-of-sample signal quality
      const ranked = [...comparison].sort((a, b) => b.signalQualityScore - a.signalQualityScore);
      const best = ranked[0];
      const key = `${symbol}::${profile.id}`;
      const prev = this.state.selectedBySymbolAgent[key];

      let chosen = best;
      if (prev && !forceReeval) {
        const prevMetrics = comparison.find(m => m.timeframe === prev.timeframe);
        // Hysteresis: keep current timeframe unless a better timeframe beats it by >= 4.0 pts
        if (prevMetrics && best.timeframe !== prev.timeframe && (best.signalQualityScore - prevMetrics.signalQualityScore) < 4.0) {
          chosen = prevMetrics;
        }
      }

      if (!prev) {
        this.state.selectedBySymbolAgent[key] = {
          timeframe: chosen.timeframe,
          score: chosen.signalQualityScore,
          updatedAt: now
        };
        stateChanged = true;
      } else if (prev.timeframe !== chosen.timeframe) {
        const switchRec: TimeframeSwitchRecord = {
          timestamp: now,
          agentId: profile.id,
          agentName: profile.name,
          symbol,
          previousTimeframe: prev.timeframe,
          newTimeframe: chosen.timeframe,
          reason: `OOS validated score improved from ${prev.score.toFixed(1)} to ${chosen.signalQualityScore.toFixed(1)} (PF ${chosen.oosProfitFactor.toFixed(2)}, DD ${chosen.maxDrawdownPercent.toFixed(1)}%)`,
          previousScore: prev.score,
          newScore: chosen.signalQualityScore,
          metrics: {
            winRate: chosen.winRate,
            profitFactor: chosen.profitFactor,
            maxDrawdownPercent: chosen.maxDrawdownPercent,
            expectancy: chosen.expectancy,
            oosProfitFactor: chosen.oosProfitFactor,
            totalTrades: chosen.totalTrades
          }
        };
        this.state.switchHistory.unshift(switchRec);
        if (this.state.switchHistory.length > 100) this.state.switchHistory.length = 100;
        this.state.selectedBySymbolAgent[key] = {
          timeframe: chosen.timeframe,
          score: chosen.signalQualityScore,
          updatedAt: now
        };
        stateChanged = true;
      }

      // Generate live signal on the agent's selected timeframe
      const activeCandles = candlesByTimeframe[chosen.timeframe] || [];
      const mergedSettings: StrategySettings = {
        ...DEFAULT_STRATEGY_SETTINGS,
        ...baseSettings,
        ...profile.settingsOverrides
      };
      const strategy = createStrategy(profile.strategyId, mergedSettings);
      const rawSignal = strategy.analyze(activeCandles);
      const lastPrice = activeCandles[activeCandles.length - 1]?.close || 0;
      const atrVals = activeCandles.length >= 20 ? TechnicalIndicators.getATR(activeCandles, 14) : [];
      const atr = atrVals[atrVals.length - 1] || lastPrice * 0.008;

      let stopLoss: number | null = rawSignal.stopLoss ?? null;
      let takeProfit: number | null = rawSignal.takeProfit ?? null;
      if (rawSignal.type === 'BUY') {
        if (!stopLoss || stopLoss >= lastPrice) stopLoss = Number((lastPrice - atr * 1.5).toFixed(4));
        if (!takeProfit || takeProfit <= lastPrice) takeProfit = Number((lastPrice + atr * 3.0).toFixed(4));
      } else if (rawSignal.type === 'SELL') {
        if (!stopLoss || stopLoss <= lastPrice) stopLoss = Number((lastPrice + atr * 1.5).toFixed(4));
        if (!takeProfit || takeProfit >= lastPrice) takeProfit = Number((lastPrice - atr * 3.0).toFixed(4));
      }

      const riskDist = stopLoss ? Math.abs(lastPrice - stopLoss) : 0;
      const rewardDist = takeProfit ? Math.abs(takeProfit - lastPrice) : 0;
      const rr = riskDist > 0 ? Number((rewardDist / riskDist).toFixed(2)) : 0;
      const rawScore = rawSignal.diagnostics?.score ?? (rawSignal.type === 'HOLD' ? 50 : 70);
      const confidence = clamp(
        Math.round(rawScore * 0.6 + chosen.signalQualityScore * 0.4),
        0,
        100
      );

      agents.push({
        id: profile.id,
        name: profile.name,
        role: profile.role,
        strategyId: profile.strategyId,
        strategyLabel: profile.strategyLabel,
        selectedTimeframe: chosen.timeframe,
        signal: rawSignal.type,
        confidence,
        entryPrice: lastPrice,
        stopLoss,
        takeProfit,
        riskRewardRatio: rr,
        reason: `[${chosen.timeframe}] ${rawSignal.reason} (OOS PF ${chosen.oosProfitFactor.toFixed(2)}, WR ${chosen.winRate.toFixed(0)}%)`,
        performance: chosen,
        timeframeComparison: ranked,
        lastEvaluatedAt: now
      });
    }

    if (stateChanged) this.saveState();

    // Overall market condition from 1h (or best available)
    const refCandles = candlesByTimeframe['1h'] || candlesByTimeframe['15m'] || Object.values(candlesByTimeframe).find(c => c && c.length >= 48) || [];
    const marketRegime: MarketRegimeReport | null = refCandles.length >= 48 ? MarketIntelligenceEngine.analyze(refCandles, symbol) : null;
    const marketStruct = refCandles.length >= 48 ? analyzeMarketStructure(refCandles) : null;
    const marketCondition = {
      regime: marketRegime?.detailedRegime || 'UNKNOWN',
      tradeable: marketRegime?.tradeable ?? false,
      adx: marketRegime?.adx ?? 0,
      trendDirection: marketStruct?.bias || 'NEUTRAL',
      summary: marketRegime?.summary || 'Insufficient data for market regime classification'
    };

    // Multi-Agent Consensus & Conflict Detection
    const buyAgents = agents.filter(a => a.signal === 'BUY');
    const sellAgents = agents.filter(a => a.signal === 'SELL');
    const holdAgents = agents.filter(a => a.signal === 'HOLD');

    const buyScore = buyAgents.reduce((s, a) => s + a.confidence * (0.5 + a.performance.signalQualityScore / 200), 0);
    const sellScore = sellAgents.reduce((s, a) => s + a.confidence * (0.5 + a.performance.signalQualityScore / 200), 0);

    const conflictDetected = buyAgents.length > 0 && sellAgents.length > 0;
    const conflictSummary = conflictDetected
      ? `Conflict: ${buyAgents.map(a => `${a.name}(${a.selectedTimeframe})`).join(', ')} BUY vs ${sellAgents.map(a => `${a.name}(${a.selectedTimeframe})`).join(', ')} SELL`
      : 'No directional conflict among active agents';

    let consensusAction: SignalType = 'HOLD';
    let consensusConfidence = 50;
    let consensusReason = 'Insufficient directional conviction across autonomous agents';

    if (buyAgents.length >= 2 && buyScore > sellScore * 1.35) {
      consensusAction = 'BUY';
      consensusConfidence = clamp(Math.round(buyAgents.reduce((s, a) => s + a.confidence, 0) / buyAgents.length), 0, 100);
      consensusReason = `${buyAgents.length}/${agents.length} agents aligned BUY (${buyAgents.map(a => `${a.id}:${a.selectedTimeframe}`).join(', ')})`;
    } else if (sellAgents.length >= 2 && sellScore > buyScore * 1.35) {
      consensusAction = 'SELL';
      consensusConfidence = clamp(Math.round(sellAgents.reduce((s, a) => s + a.confidence, 0) / sellAgents.length), 0, 100);
      consensusReason = `${sellAgents.length}/${agents.length} agents aligned SELL (${sellAgents.map(a => `${a.id}:${a.selectedTimeframe}`).join(', ')})`;
    } else if (conflictDetected) {
      consensusAction = 'HOLD';
      consensusConfidence = 35;
      consensusReason = `Capital protected due to agent conflict (${buyAgents.length} BUY vs ${sellAgents.length} SELL)`;
    }

    // Derive consensus SL/TP from supporting agents
    const supporting = consensusAction === 'BUY' ? buyAgents : consensusAction === 'SELL' ? sellAgents : [];
    const refPrice = agents[0]?.entryPrice || refCandles[refCandles.length - 1]?.close || 0;
    let consensusSl: number | null = null;
    let consensusTp: number | null = null;
    let consensusRr = 0;

    if (supporting.length > 0) {
      const validSls = supporting.map(a => a.stopLoss).filter((v): v is number => v !== null && v > 0);
      const validTps = supporting.map(a => a.takeProfit).filter((v): v is number => v !== null && v > 0);
      if (validSls.length > 0 && validTps.length > 0) {
        consensusSl = Number((validSls.reduce((s, v) => s + v, 0) / validSls.length).toFixed(4));
        consensusTp = Number((validTps.reduce((s, v) => s + v, 0) / validTps.length).toFixed(4));
        const r = Math.abs(refPrice - consensusSl);
        const rw = Math.abs(consensusTp - refPrice);
        consensusRr = r > 0 ? Number((rw / r).toFixed(2)) : 0;
      }
    }

    // Strict Risk Management Gate
    const riskReasons: string[] = [];
    const rc = this.state.riskConfig;
    if (consensusAction !== 'HOLD') {
      if (!consensusSl || consensusSl <= 0) {
        riskReasons.push('Missing defined stop-loss');
      }
      if (consensusRr < rc.minRiskRewardRatio) {
        riskReasons.push(`R:R ${consensusRr.toFixed(2)} below minimum ${rc.minRiskRewardRatio.toFixed(2)}`);
      }
      if (!rc.allowDuplicatePositions && openPositions.some(p => p.symbol === symbol)) {
        riskReasons.push(`Duplicate position already open on ${symbol}`);
      }
      if (dailyPnlPercent <= -Math.abs(rc.maxDailyLossPercent)) {
        riskReasons.push(`Daily loss limit reached (${dailyPnlPercent.toFixed(2)}% <= -${rc.maxDailyLossPercent}%)`);
      }
    }
    const riskApproved = consensusAction === 'HOLD' ? true : riskReasons.length === 0;
    if (!riskApproved) {
      consensusReason = `${consensusReason} — BLOCKED by Risk Gate: ${riskReasons.join('; ')}`;
      consensusAction = 'HOLD';
    }

    const report: AutonomousMtfConsensusReport = {
      symbol,
      timestamp: now,
      marketCondition,
      consensusAction,
      consensusConfidence,
      consensusReason,
      conflictDetected,
      conflictSummary,
      buyVotes: buyAgents.length,
      sellVotes: sellAgents.length,
      holdVotes: holdAgents.length,
      entryPrice: refPrice,
      stopLoss: consensusSl,
      takeProfit: consensusTp,
      riskRewardRatio: consensusRr,
      riskApproved,
      riskReasons,
      riskConfig: this.getRiskConfig(),
      agents,
      switchHistory: this.getSwitchHistory(25)
    };

    this.cache.set(symbol, { report, expiresAt: now + 20000 });
    return report;
  }
}
