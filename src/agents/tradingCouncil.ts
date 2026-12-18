import { MtfContext } from '../engine/confluenceEngine';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from '../engine/costModel';
import { validateEntryLevels } from '../engine/entryValidation';
import { OpportunityRankingEngine, RankedOpportunity } from '../engine/opportunityRanker';
import { RiskManager } from '../engine/riskManager';
import { buildSharedMarketContext, SharedMarketContext } from '../intelligence/marketContext';
import { MarketIntelligenceEngine, MarketRegimeReport, RegimeStrategyProfile } from '../intelligence/marketRegime';
import { LearningCenterPayload } from '../learning/learningCoordinator';
import { globalPerfMonitor } from '../monitoring/perfMonitor';
import { MacroNewsSnapshot } from '../news';
import { NewsIntelligenceReport } from '../news/newsIntelligence';
import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import { evaluateSpecializedAgents7To15 } from './specializedAgents';
import {
  Candle,
  CouncilAgentVote,
  DEFAULT_STRATEGY_SETTINGS,
  Position,
  SetupDiagnostics,
  SignalType,
  Strategy,
  StrategySettings,
  TradeSignal
} from '../types';

export interface CouncilRiskContext {
  equity: number;
  availableCash: number;
  openPositions: Position[];
  riskManager?: RiskManager;
  learningState?: LearningCenterPayload | null;
  orderFlow?: OrderFlowSnapshot | null;
}

export interface CouncilDecision {
  symbol: string;
  action: SignalType;
  consensusScore: number;
  verdict: 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';
  riskMultiplier: number;
  strategyProfile: RegimeStrategyProfile;
  regime: MarketRegimeReport;
  votes: CouncilAgentVote[];
  vetoReasons: string[];
  modelBreakdown: Array<{ id: string; vote: SignalType; weight: number; reason: string }>;
  rankedOpportunities: RankedOpportunity[];
  newsReport?: NewsIntelligenceReport;
  supportingAgents: string[];
  opposingAgents: string[];
  kalmanZScore: number;
  kalmanFairPrice: number;
  suggestedPositionSize?: number;
  signal: TradeSignal;
  summary: string;
}

function computeCausalKalmanEdge(candles: Candle[]) {
  if (candles.length === 0) {
    return { fairPrice: 0, zScore: 0, gain: 0.35 };
  }
  let x = candles[0].close;
  let p = Math.max(1e-6, Math.pow(candles[0].close * 0.005, 2));
  let gain = 0.35;
  let zScore = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const barRange = Math.max(c.high - c.low, c.close * 0.0015);
    const q = Math.pow(barRange * 0.45, 2);
    const r = Math.pow(barRange * 0.85, 2);
    const pPred = p + q;
    const innovation = c.close - x;
    const s = pPred + r;
    gain = s > 0 ? pPred / s : 0.35;
    x = x + gain * innovation;
    p = (1 - gain) * pPred;
    const std = Math.sqrt(Math.max(1e-8, p + r * 0.35));
    zScore = std > 0 ? innovation / std : 0;
  }

  return {
    fairPrice: x,
    zScore: Math.max(-3.5, Math.min(3.5, zScore)),
    gain
  };
}

/**
 * 6-Agent Algorithmic Trading Intelligence Council:
 * 1. Market Structure Analyst    - HH/HL, LH/LL, BOS, CHoCH, consolidation, HTF trend
 * 2. Liquidity Intelligence      - SSL/BSL pools, PDH/PDL, PWH/PWL, sweep + reaction confirmation
 * 3. Technical Analyst           - VWAP, EMA 9/20/50/200, RSI, MACD, ATR, Volume, S/R, FVG, Volume Profile
 * 4. Price Action & Entry Spec.  - Candle anatomy, rejection, breakout & retest, false breakout, SL/TP
 * 5. Risk Management Specialist  - Hard VETO authority, 0.5% risk, 2% max daily loss, >=1:2 R:R, max 1 pos
 * 6. Strategy Director           - Central intelligence: regime routing, conflict resolution, BUY/SELL/WAIT
 */
export class MultiAgentTradingCouncil {
  private settings: StrategySettings;
  private evalCache = new Map<string, { decision: CouncilDecision; expiresAt: number }>();

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  /**
   * Asynchronous parallel-aware evaluation with configurable timeout and graceful degradation.
   * Never executes a trade if critical Risk Management checks fail or time out.
   */
  async evaluateAsync(
    candles: Candle[],
    symbol = 'ASSET',
    mtf?: MtfContext | null,
    newsSnapshot?: MacroNewsSnapshot | null,
    enforceSessionHours = false,
    riskContext?: CouncilRiskContext,
    timeoutMs = 2000
  ): Promise<CouncilDecision> {
    const t0 = performance.now();
    try {
      const work = Promise.resolve().then(() =>
        this.evaluate(candles, symbol, mtf, newsSnapshot, enforceSessionHours, riskContext)
      );
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Council evaluation timeout')), timeoutMs)
      );
      return await Promise.race([work, timeout]);
    } catch {
      // Graceful degradation: HOLD on timeout — never trade without full risk check
      const last = candles[candles.length - 1];
      const fallbackRegime = MarketIntelligenceEngine.analyze(candles, symbol);
      return {
        symbol,
        action: 'HOLD',
        consensusScore: 0,
        verdict: 'DANGER',
        riskMultiplier: 0,
        strategyProfile: 'CAPITAL_PRESERVATION',
        regime: fallbackRegime,
        votes: [],
        vetoReasons: ['Agent evaluation timeout — risk-safe HOLD'],
        modelBreakdown: [],
        rankedOpportunities: [],
        supportingAgents: [],
        opposingAgents: ['Risk Management Specialist'],
        kalmanZScore: 0,
        kalmanFairPrice: last?.close ?? 0,
        signal: { type: 'HOLD', price: last?.close ?? 0, timestamp: Date.now(), reason: 'Evaluation timeout — WAIT' },
        summary: 'WAIT: Evaluation timeout (risk-safe)'
      };
    } finally {
      globalPerfMonitor.record('agentEvaluation', performance.now() - t0, `CouncilAsync(${symbol})`);
    }
  }

  evaluate(
    candles: Candle[],
    symbol = 'ASSET',
    mtf?: MtfContext | null,
    newsSnapshot?: MacroNewsSnapshot | null,
    enforceSessionHours = false,
    riskContext?: CouncilRiskContext
  ): CouncilDecision {
    const lastC = candles[candles.length - 1];
    const cacheKey = lastC
      ? `${symbol}:${candles.length}:${lastC.timestamp}:${lastC.close}:${mtf?.bias || 'N'}:${newsSnapshot?.updatedAt || 0}:${riskContext?.openPositions?.length || 0}`
      : '';
    if (cacheKey) {
      const hit = this.evalCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.decision;
      }
    }

    const tStart = performance.now();
    const ctx = buildSharedMarketContext(candles, symbol, this.settings, newsSnapshot, enforceSessionHours);
    const fallbackRegime = ctx?.regime ?? MarketIntelligenceEngine.analyze(candles, symbol, {
      adxPeriod: this.settings.adxPeriod,
      macroEmaPeriod: this.settings.macroEmaPeriod,
      enforceSessionHours,
      newsSnapshot
    });

    if (!ctx || ctx.evalCandles.length < 48) {
      const last = candles[candles.length - 1];
      const holdSig: TradeSignal = {
        type: 'HOLD',
        price: last?.close ?? 0,
        timestamp: last?.timestamp ?? Date.now(),
        reason: 'Council warming up (need 48+ closed bars)'
      };
      return {
        symbol,
        action: 'HOLD',
        consensusScore: 0,
        verdict: 'DANGER',
        riskMultiplier: 0,
        strategyProfile: 'CAPITAL_PRESERVATION',
        regime: fallbackRegime,
        votes: [],
        vetoReasons: ['Insufficient closed candle history'],
        modelBreakdown: [],
        rankedOpportunities: [],
        supportingAgents: [],
        opposingAgents: [],
        kalmanZScore: 0,
        kalmanFairPrice: last?.close ?? 0,
        signal: holdSig,
        summary: 'Council warming up'
      };
    }

    const { current, prev, atr, regime, structure, sweeps, sr, activeBullFvg, activeBearFvg, volumeProfile, candlestick } = ctx;
    const kalman = computeCausalKalmanEdge(ctx.evalCandles.slice(-60));
    const strategyProfile = regime.recommendedStrategy;

    // =========================================================================
    // AGENT 1 — MARKET STRUCTURE ANALYST
    // =========================================================================
    const htfBull = !mtf || mtf.bias === 'BULLISH' || mtf.bias === 'NEUTRAL';
    const htfBear = !mtf || mtf.bias === 'BEARISH' || mtf.bias === 'NEUTRAL';
    const seqStr = structure.swingSequence.join('/') || 'NEUTRAL';

    let structVote: SignalType = 'HOLD';
    let structConf = 45;
    let structReason = `Consolidation/Ranging (${seqStr}, HTF ${mtf?.bias || 'Single-TF'})`;

    if (structure.event === 'BOS_BULL' || structure.event === 'CHOCH_BULL') {
      structVote = htfBull ? 'BUY' : 'HOLD';
      structConf = htfBull ? 86 : 40;
      structReason = htfBull
        ? `${structure.event} confirmed (${seqStr}), aligned with HTF ${mtf?.bias || 'trend'}`
        : `${structure.event} blocked by HTF BEARISH trend`;
    } else if (structure.event === 'BOS_BEAR' || structure.event === 'CHOCH_BEAR') {
      structVote = htfBear ? 'SELL' : 'HOLD';
      structConf = htfBear ? 86 : 40;
      structReason = htfBear
        ? `${structure.event} confirmed (${seqStr}), aligned with HTF ${mtf?.bias || 'trend'}`
        : `${structure.event} blocked by HTF BULLISH trend`;
    } else if (!structure.isConsolidating && structure.bias === 'BULLISH' && htfBull) {
      structVote = 'BUY';
      structConf = 72;
      structReason = `Bullish structure (${seqStr}), HTF ${mtf?.bias || 'aligned'}`;
    } else if (!structure.isConsolidating && structure.bias === 'BEARISH' && htfBear) {
      structVote = 'SELL';
      structConf = 72;
      structReason = `Bearish structure (${seqStr}), HTF ${mtf?.bias || 'aligned'}`;
    }

    const agent1: CouncilAgentVote = {
      agent: 'Market Structure Analyst',
      role: 'HH/HL · BOS/CHoCH · HTF Trend',
      vote: structVote,
      confidence: structConf,
      weight: strategyProfile === 'TREND_PULLBACK' || strategyProfile === 'BREAKOUT_RETEST' ? 0.25 : 0.18,
      reason: structReason
    };

    // =========================================================================
    // AGENT 2 — LIQUIDITY INTELLIGENCE
    // =========================================================================
    let liqVote: SignalType = 'HOLD';
    let liqConf = 45;
    let liqReason = `No confirmed sweep (SSL ${sweeps.sellSideLiquidity.toFixed(2)}, BSL ${sweeps.buySideLiquidity.toFixed(2)})`;

    if (sweeps.bullishReactionConfirmed && !sweeps.bearishReactionConfirmed) {
      liqVote = 'BUY';
      liqConf = sweeps.sweptLevelLabel === 'PDL' || sweeps.sweptLevelLabel === 'PWL' ? 90 : 82;
      liqReason = `Confirmed ${sweeps.sweptLevelLabel || 'SSL'} liquidity sweep + bullish reaction`;
    } else if (sweeps.bearishReactionConfirmed && !sweeps.bullishReactionConfirmed) {
      liqVote = 'SELL';
      liqConf = sweeps.sweptLevelLabel === 'PDH' || sweeps.sweptLevelLabel === 'PWH' ? 90 : 82;
      liqReason = `Confirmed ${sweeps.sweptLevelLabel || 'BSL'} liquidity sweep + bearish reaction`;
    } else if (sweeps.bullishSweep || sweeps.bearishSweep) {
      liqVote = 'HOLD';
      liqConf = 42;
      liqReason = `Weak wick near ${sweeps.sweptLevelLabel || 'liquidity'} — awaiting meaningful reaction`;
    }

    const agent2: CouncilAgentVote = {
      agent: 'Liquidity Intelligence',
      role: 'SSL/BSL · PDH/PDL · PWH/PWL Sweeps',
      vote: liqVote,
      confidence: liqConf,
      weight: strategyProfile === 'LIQUIDITY_REVERSAL' || strategyProfile === 'MEAN_REVERSION' ? 0.28 : 0.20,
      reason: liqReason
    };

    // =========================================================================
    // AGENT 3 — TECHNICAL ANALYST (Regime-weighted, avoids indicator overload)
    // =========================================================================
    const { ema9, ema20, ema50, ema200, vwap, rsi, macd, prevMacd, rvol, hasVolFeed } = ctx;
    const macdHist = macd?.histogram ?? 0;
    const prevMacdHist = prevMacd?.histogram ?? 0;
    const macdRising = macdHist > prevMacdHist;
    const macdFalling = macdHist < prevMacdHist;

    const emaStackBull = ema9 > ema20 && ema20 > ema50 && (ema200 === null || current.close >= ema200 * 0.996);
    const emaStackBear = ema9 < ema20 && ema20 < ema50 && (ema200 === null || current.close <= ema200 * 1.004);
    const vwapBull = current.close >= vwap && Math.abs(current.close - vwap) <= atr * 1.8;
    const vwapBear = current.close <= vwap && Math.abs(current.close - vwap) <= atr * 1.8;
    const vpBull = Boolean(volumeProfile && current.close >= volumeProfile.val && current.close >= volumeProfile.poc * 0.998);
    const vpBear = Boolean(volumeProfile && current.close <= volumeProfile.vah && current.close <= volumeProfile.poc * 1.002);
    const volOk = !hasVolFeed || rvol >= 0.75;

    let techBullPts = 0;
    let techBearPts = 0;
    if (emaStackBull) techBullPts += 28;
    if (emaStackBear) techBearPts += 28;
    if (vwapBull) techBullPts += 20;
    if (vwapBear) techBearPts += 20;
    if (macdRising && rsi >= 42 && rsi <= 68) techBullPts += 18;
    if (macdFalling && rsi <= 58 && rsi >= 32) techBearPts += 18;
    if (activeBullFvg || vpBull) techBullPts += 18;
    if (activeBearFvg || vpBear) techBearPts += 18;
    if (volOk && rvol >= 1.0) {
      if (current.close >= current.open) techBullPts += 16;
      else techBearPts += 16;
    }

    let techVote: SignalType = 'HOLD';
    let techConf = 48;
    let techReason = `Technicals neutral (RSI ${rsi.toFixed(1)}, RVOL ${rvol.toFixed(2)}x, VWAP ${vwap.toFixed(2)})`;

    if (techBullPts >= 58 && techBullPts - techBearPts >= 20 && volOk) {
      techVote = 'BUY';
      techConf = Math.min(94, techBullPts);
      techReason = `Bullish Confluence (${techBullPts}pts): ${emaStackBull ? 'EMA9>20>50 ' : ''}${vwapBull ? 'VWAP+ ' : ''}${activeBullFvg ? 'FVG ' : ''}RSI ${rsi.toFixed(0)} RVOL ${rvol.toFixed(2)}x`;
    } else if (techBearPts >= 58 && techBearPts - techBullPts >= 20 && volOk) {
      techVote = 'SELL';
      techConf = Math.min(94, techBearPts);
      techReason = `Bearish Confluence (${techBearPts}pts): ${emaStackBear ? 'EMA9<20<50 ' : ''}${vwapBear ? 'VWAP- ' : ''}${activeBearFvg ? 'FVG ' : ''}RSI ${rsi.toFixed(0)} RVOL ${rvol.toFixed(2)}x`;
    }

    const agent3: CouncilAgentVote = {
      agent: 'Technical Analyst',
      role: 'VWAP · EMAs · FVG · Volume Profile',
      vote: techVote,
      confidence: techConf,
      weight: 0.22,
      reason: techReason
    };

    // =========================================================================
    // AGENT 4 — PRICE ACTION & ENTRY SPECIALIST
    // =========================================================================
    const barRange = Math.max(1e-8, current.high - current.low);
    const body = Math.abs(current.close - current.open);
    const isBullCandle = current.close > current.open && body >= barRange * 0.35;
    const isBearCandle = current.close < current.open && body >= barRange * 0.35;
    const notChasing = Math.abs(kalman.zScore) <= 2.1 && Math.abs(current.close - ema20) <= atr * 2.2;

    const bullBreakoutRetest =
      sr.supportLevels.some(lvl => current.low <= lvl * 1.003 && current.close > lvl) ||
      (prev.close > ema20 && current.low <= ema20 * 1.002 && current.close > ema20 && isBullCandle);
    const bearBreakoutRetest =
      sr.resistanceLevels.some(lvl => current.high >= lvl * 0.997 && current.close < lvl) ||
      (prev.close < ema20 && current.high >= ema20 * 0.998 && current.close < ema20 && isBearCandle);

    const bullReaction =
      notChasing &&
      !sweeps.falseBreakoutUp &&
      (candlestick.bias === 'BULLISH' || sweeps.bullishReactionConfirmed || (bullBreakoutRetest && isBullCandle));
    const bearReaction =
      notChasing &&
      !sweeps.falseBreakoutDown &&
      (candlestick.bias === 'BEARISH' || sweeps.bearishReactionConfirmed || (bearBreakoutRetest && isBearCandle));

    let paVote: SignalType = 'HOLD';
    let paConf = 45;
    let paReason = !notChasing
      ? `Extended from fair value (z=${kalman.zScore.toFixed(2)}) — rejecting chase`
      : 'Awaiting clean price-action rejection or retest';

    if (bullReaction && !bearReaction) {
      paVote = 'BUY';
      paConf = candlestick.bias === 'BULLISH' || sweeps.bullishReactionConfirmed ? 84 : 74;
      paReason = `Bullish PA (${candlestick.pattern !== 'NONE' ? candlestick.pattern : bullBreakoutRetest ? 'Support/EMA Retest' : 'Sweep Reclaim'})`;
    } else if (bearReaction && !bullReaction) {
      paVote = 'SELL';
      paConf = candlestick.bias === 'BEARISH' || sweeps.bearishReactionConfirmed ? 84 : 74;
      paReason = `Bearish PA (${candlestick.pattern !== 'NONE' ? candlestick.pattern : bearBreakoutRetest ? 'Resistance/EMA Retest' : 'Sweep Rejection'})`;
    } else if (sweeps.falseBreakoutUp || sweeps.falseBreakoutDown) {
      paConf = 30;
      paReason = sweeps.falseBreakoutUp ? 'False upside breakout detected — rejecting long' : 'False downside breakout detected — rejecting short';
    }

    const agent4: CouncilAgentVote = {
      agent: 'Price Action Specialist',
      role: 'Rejection · Retest · Optimal SL/TP',
      vote: paVote,
      confidence: paConf,
      weight: 0.22,
      reason: paReason
    };

    // =========================================================================
    // AGENTS 7-15 + 10-STRATEGY OPPORTUNITY RANKER (Event-Driven Extensions)
    // =========================================================================
    const ext = evaluateSpecializedAgents7To15({
      symbol,
      ctx,
      mtf,
      newsSnapshot,
      openPositions: riskContext?.openPositions || [],
      learningState: riskContext?.learningState,
      orderFlow: riskContext?.orderFlow
    });

    const rankedOpportunities = OpportunityRankingEngine.evaluateAllFamilies({
      symbol,
      ctx,
      settings: this.settings,
      newsReport: ext.newsReport,
      correlationPenalty: ext.correlationPenalty,
      learningAdjustment: ext.learningAdjustment
    });
    const topOpp = rankedOpportunities.find(o => o.passed) || rankedOpportunities[0] || null;

    // Update Agent 13 (Trade Opportunity Scanner) with top ranked discovery
    const agent13Idx = ext.votes.findIndex(v => v.agent === 'Trade Opportunity Scanner');
    if (agent13Idx >= 0 && topOpp) {
      ext.votes[agent13Idx] = {
        ...ext.votes[agent13Idx],
        vote: topOpp.passed ? topOpp.side : 'HOLD',
        confidence: topOpp.confidenceScore,
        reason: `${topOpp.family} ${topOpp.side} (${topOpp.confidenceScore}/100, EV +${topOpp.expectedValueR}R, R:R 1:${topOpp.riskRewardRatio}) [${rankedOpportunities.length} setups]`
      };
    }

    // =========================================================================
    // PRELIMINARY DIRECTIONAL SYNTHESIS (Agents 1-4 + Agent 9/10 + Ranker)
    // =========================================================================
    const specialistAgents = [agent1, agent2, agent3, agent4];
    for (const a of specialistAgents) {
      const mult = ext.adaptiveAdjustments.agentWeightMultipliers[a.agent];
      if (mult && mult > 0) {
        a.weight = Number((a.weight * mult).toFixed(4));
      }
    }
    let buyScore = 0;
    let sellScore = 0;
    let buyWeightSum = 0;
    let sellWeightSum = 0;
    let buyCount = 0;
    let sellCount = 0;

    for (const a of specialistAgents) {
      if (a.vote === 'BUY') {
        buyScore += a.confidence * a.weight;
        buyWeightSum += a.weight;
        buyCount += 1;
      } else if (a.vote === 'SELL') {
        sellScore += a.confidence * a.weight;
        sellWeightSum += a.weight;
        sellCount += 1;
      }
    }

    const minConf = this.settings.minSetupConfidence ?? 65;
    let candidateSide: SignalType =
      buyScore > sellScore && buyCount >= 2 && sellCount === 0
        ? 'BUY'
        : sellScore > buyScore && sellCount >= 2 && buyCount === 0
          ? 'SELL'
          : (topOpp && topOpp.passed && topOpp.confidenceScore >= minConf && (topOpp.side === 'BUY' ? sellCount === 0 : buyCount === 0))
            ? topOpp.side
            : 'HOLD';

    // Regime-aware directional gating (Phase 3)
    if (strategyProfile === 'CAPITAL_PRESERVATION') {
      candidateSide = 'HOLD';
    }

    // Optimal Structural Stop-Loss & Take-Profit (prefer topOpp if aligned, else structural)
    const roundTripCostFrac = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, this.settings));
    const minCostSafeStopDist = current.close * (roundTripCostFrac / 0.20);
    const minStopDist = Math.max(atr * 1.6 * ext.adaptiveAdjustments.slAtrBoost, Math.min(atr * 4.5, minCostSafeStopDist));
    const minRr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.2);

    const nearestSupport = sr.supportLevels[0] ?? sweeps.sellSideLiquidity;
    const nearestResistance = sr.resistanceLevels[0] ?? sweeps.buySideLiquidity;
    const rawAutoSl = (topOpp && topOpp.side === candidateSide)
      ? topOpp.stopLoss
      : candidateSide === 'SELL'
        ? Math.max(current.close + minStopDist, Math.min(current.close + atr * 3.5, nearestResistance + atr * 0.5))
        : Math.min(current.close - minStopDist, Math.max(current.close - atr * 3.5, nearestSupport - atr * 0.5));

    const sl = (this.settings.slPercent && this.settings.slPercent > 0)
      ? (candidateSide === 'SELL' ? current.close * (1 + this.settings.slPercent / 100) : current.close * (1 - this.settings.slPercent / 100))
      : rawAutoSl;

    const riskDist = Math.abs(current.close - sl);
    const tp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? (candidateSide === 'SELL' ? current.close * (1 - this.settings.tpPercent / 100) : current.close * (1 + this.settings.tpPercent / 100))
      : (topOpp && topOpp.side === candidateSide)
        ? topOpp.takeProfit
        : (candidateSide === 'SELL' ? current.close - riskDist * minRr : current.close + riskDist * minRr);

    // =========================================================================
    // AGENT 5 — RISK MANAGEMENT SPECIALIST (Veto Authority)
    // =========================================================================
    const vetoReasons: string[] = [];
    if (!regime.tradeable) {
      vetoReasons.push(regime.blockReasons[0] || `Regime ${regime.detailedRegime} not tradeable`);
    }
    if (strategyProfile === 'CAPITAL_PRESERVATION') {
      vetoReasons.push(`Regime ${regime.detailedRegime} requires Capital Preservation (WAIT)`);
    }
    if (buyCount > 0 && sellCount > 0) {
      vetoReasons.push(`Specialist conflict (${buyCount} BUY vs ${sellCount} SELL)`);
    }
    if (candidateSide === 'BUY' && ema200 !== null && current.close < ema200 * 0.992 && regime.detailedRegime === 'STRONG_BEAR_TREND') {
      vetoReasons.push('Counter-macro BUY blocked below 200 EMA in strong bear trend');
    }
    if (candidateSide === 'SELL' && ema200 !== null && current.close > ema200 * 1.008 && regime.detailedRegime === 'STRONG_BULL_TREND') {
      vetoReasons.push('Counter-macro SELL blocked above 200 EMA in strong bull trend');
    }

    if (candidateSide !== 'HOLD') {
      const levelCheck = validateEntryLevels({
        side: candidateSide,
        entryPrice: current.close,
        stopLoss: sl,
        takeProfit: tp,
        minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0,
        roundTripCostFrac
      });
      vetoReasons.push(...levelCheck.reasons);
    }

    let suggestedPositionSize: number | undefined;
    if (riskContext?.riskManager && candidateSide !== 'HOLD') {
      const rm = riskContext.riskManager;
      const riskDecision = rm.evaluateEntry({
        symbol,
        side: candidateSide === 'BUY' ? 'LONG' : 'SHORT',
        entryPrice: current.close,
        stopLoss: sl,
        takeProfit: tp,
        currentEquity: riskContext.equity,
        openPositions: riskContext.openPositions,
        feeBps: this.settings.feeBps,
        slippageBps: this.settings.slippageBps,
        spreadBps: this.settings.spreadBps,
        now: Date.now()
      });
      if (!riskDecision.allowed) {
        vetoReasons.push(...riskDecision.reasons);
      } else {
        const sizeRes = rm.calculatePositionSize({
          equity: riskContext.equity,
          availableCash: riskContext.availableCash,
          entryPrice: current.close,
          stopLoss: sl,
          openPositions: riskContext.openPositions,
          feeBps: this.settings.feeBps,
          slippageBps: this.settings.slippageBps,
          correlationPenalty: ext.correlationPenalty,
          atrPercentile: regime.atrPercentile
        });
        suggestedPositionSize = sizeRes.quantity;
        if (sizeRes.quantity <= 0 || sizeRes.notionalUsd < 10) {
          vetoReasons.push('Position size below minimum viable notional ($10)');
        }
      }
    }

    const riskVeto = vetoReasons.length > 0;
    const rrActual = riskDist > 0 ? Math.abs(tp - current.close) / riskDist : 0;
    const agent5: CouncilAgentVote = {
      agent: 'Risk Management Specialist',
      role: 'Veto Authority · 0.5% Risk · 1:2+ R:R',
      vote: riskVeto || candidateSide === 'HOLD' ? 'HOLD' : candidateSide,
      confidence: riskVeto ? 95 : 85,
      weight: 0.15,
      reason: riskVeto
        ? `VETO: ${vetoReasons[0]}`
        : candidateSide === 'HOLD'
          ? 'Risk Clear — awaiting specialist setup'
          : `APPROVED: ${this.settings.riskPerTradePercent}% risk, R:R 1:${rrActual.toFixed(2)}`,
      veto: riskVeto
    };

    // =========================================================================
    // AGENT 6 — STRATEGY DIRECTOR & DECISION MAKER
    // =========================================================================
    const activeConf = candidateSide === 'BUY'
      ? buyScore / Math.max(0.15, buyWeightSum)
      : candidateSide === 'SELL'
        ? sellScore / Math.max(0.15, sellWeightSum)
        : Math.max(buyScore, sellScore);

    const alignedCount = candidateSide === 'BUY' ? buyCount : candidateSide === 'SELL' ? sellCount : 0;
    const alignMult = alignedCount >= 4 ? 1.12 : alignedCount === 3 ? 1.03 : alignedCount === 2 ? 0.94 : 0.96;
    const orderFlowSnap = riskContext?.orderFlow;
    let precisionAdj = ext.learningAdjustment;
    if (candidateSide !== 'HOLD' && mtf) {
      if ((candidateSide === 'BUY' && mtf.bias === 'BULLISH') || (candidateSide === 'SELL' && mtf.bias === 'BEARISH')) {
        precisionAdj += 5;
      } else if ((candidateSide === 'BUY' && mtf.bias === 'BEARISH') || (candidateSide === 'SELL' && mtf.bias === 'BULLISH')) {
        precisionAdj -= 7;
      }
    }
    if (candidateSide !== 'HOLD' && orderFlowSnap) {
      if ((candidateSide === 'BUY' && orderFlowSnap.flowBias === 'BULLISH') || (candidateSide === 'SELL' && orderFlowSnap.flowBias === 'BEARISH')) {
        precisionAdj += 5;
      } else if (
        orderFlowSnap.flowConfidence >= 65 &&
        ((candidateSide === 'BUY' && orderFlowSnap.flowBias === 'BEARISH') || (candidateSide === 'SELL' && orderFlowSnap.flowBias === 'BULLISH'))
      ) {
        precisionAdj -= 7;
      }
    }

    const closePos = barRange > 0 ? (current.close - current.low) / barRange : 0.5;
    const candleMomentumConflict =
      (candidateSide === 'BUY' && closePos < 0.25 && !sweeps.bullishReactionConfirmed) ||
      (candidateSide === 'SELL' && closePos > 0.75 && !sweeps.bearishReactionConfirmed);
    if (candleMomentumConflict) {
      vetoReasons.push(`Candle close opposes ${candidateSide} momentum (${(closePos * 100).toFixed(0)}% bar pos)`);
    }

    const baseConsensus = (topOpp && topOpp.passed && topOpp.side === candidateSide && alignedCount < 2)
      ? topOpp.confidenceScore
      : Math.round(activeConf * alignMult + precisionAdj);
    let consensusScore = Math.max(0, Math.min(100, baseConsensus));
    if (riskVeto || candleMomentumConflict) consensusScore = Math.min(consensusScore, 39);

    const strategyTriggered = Boolean(topOpp && topOpp.passed && topOpp.side === candidateSide && topOpp.confidenceScore >= minConf);
    const directorApproved =
      candidateSide !== 'HOLD' &&
      !riskVeto &&
      !candleMomentumConflict &&
      (alignedCount >= 2 || strategyTriggered) &&
      consensusScore >= minConf;

    const finalAction: SignalType = directorApproved ? candidateSide : 'HOLD';
    const directorReason = directorApproved
      ? `${finalAction} [${topOpp?.family || strategyProfile}]: ${alignedCount}/4 core + 15-agent council (${consensusScore}/100, R:R 1:${rrActual.toFixed(2)})`
      : riskVeto
        ? `WAIT (Veto): ${vetoReasons[0]}`
        : `WAIT: ${alignedCount}/4 core aligned, score ${consensusScore}/100 (need >= ${minConf})`;

    const agent6: CouncilAgentVote = {
      agent: 'Strategy Director',
      role: 'Central Intelligence · BUY/SELL/WAIT',
      vote: finalAction,
      confidence: directorApproved ? consensusScore : Math.max(35, 100 - consensusScore),
      weight: 0.15,
      reason: directorReason
    };

    const votes = [agent1, agent2, agent3, agent4, agent5, agent6, ...ext.votes];
    const supportingAgents = votes.filter(v => finalAction !== 'HOLD' && v.vote === finalAction).map(v => v.agent);
    const opposingAgents = votes.filter(v => (finalAction !== 'HOLD' && v.vote !== 'HOLD' && v.vote !== finalAction) || v.veto).map(v => v.agent);
    const mtfAlignedOrNeutral =
      candidateSide === 'BUY'
        ? mtf?.bias !== 'BEARISH'
        : candidateSide === 'SELL'
          ? mtf?.bias !== 'BULLISH'
          : true;
    const volumeConfirmed = regime.rvol >= 1.05 || regime.rvol === 1;
    const isAPlus =
      directorApproved &&
      consensusScore >= 80 &&
      alignedCount >= 3 &&
      mtfAlignedOrNeutral &&
      volumeConfirmed &&
      rrActual >= 2.2 &&
      opposingAgents.length === 0;

    const verdict: CouncilDecision['verdict'] =
      riskVeto || consensusScore < 40
        ? 'DANGER'
        : consensusScore < minConf
          ? 'RISKY'
          : isAPlus || (directorApproved && consensusScore >= 84 && alignedCount >= 3)
            ? 'CLEAN'
            : 'OK';

    const riskMultiplier = !directorApproved
      ? 0
      : isAPlus
        ? 1.35
        : verdict === 'CLEAN' && alignedCount >= 3
          ? 1.25
          : consensusScore >= 75
            ? 1.0
            : 0.8;

    const diagnostics: SetupDiagnostics = {
      setupName: `6-Agent Intelligence (${strategyProfile})`,
      score: consensusScore,
      confidenceCalibrated: false,
      entryQuality: isAPlus || verdict === 'CLEAN' ? 'A+ ENTRY' : verdict === 'OK' ? 'HIGH' : verdict === 'RISKY' ? 'WATCH' : 'WAIT',
      isGreatEntry: isAPlus,
      structureState: sweeps.bullishReactionConfirmed
        ? 'SWEEP_RECLAIM'
        : structure.bias === 'BULLISH'
          ? 'BULLISH_BOS'
          : structure.bias === 'BEARISH'
            ? 'BEARISH_BOS'
            : 'RANGING',
      structureEvent: structure.event,
      vwap: Number(vwap.toFixed(4)),
      vwapUpper: Number(ctx.vwapUpper.toFixed(4)),
      vwapLower: Number(ctx.vwapLower.toFixed(4)),
      sellSideLiquidity: Number(sweeps.sellSideLiquidity.toFixed(4)),
      buySideLiquidity: Number(sweeps.buySideLiquidity.toFixed(4)),
      sweepType: sweeps.bullishReactionConfirmed ? 'BULLISH_SWEEP' : sweeps.bearishReactionConfirmed ? 'BEARISH_SWEEP' : 'NONE',
      emaAligned: finalAction === 'BUY' ? emaStackBull : finalAction === 'SELL' ? emaStackBear : (emaStackBull || emaStackBear),
      vwapReaction: finalAction === 'BUY' ? vwapBull : vwapBear,
      liquiditySwept: sweeps.bullishReactionConfirmed || sweeps.bearishReactionConfirmed,
      wickConfirmed: sweeps.lowerWickRatio >= this.settings.minWickRatio || sweeps.upperWickRatio >= this.settings.minWickRatio,
      rvolConfirmed: hasVolFeed && rvol >= 1.0,
      rvolRatio: Number(rvol.toFixed(2)),
      fvgDetected: Boolean(finalAction === 'BUY' ? activeBullFvg : activeBearFvg),
      fvgZone: finalAction === 'BUY' ? activeBullFvg : activeBearFvg,
      volumeProfile,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      mtfAligned: finalAction === 'BUY' ? htfBull : htfBear,
      mtfSummary: mtf ? `${mtf.higherTimeframe}: ${mtf.bias}` : 'Single-TF',
      regime: regime.detailedRegime,
      rejectionReasons: directorApproved ? [] : (vetoReasons.length > 0 ? vetoReasons : [directorReason]),
      verdict,
      redFlags: vetoReasons,
      caps: [],
      councilVotes: votes,
      suggestedRiskMultiplier: riskMultiplier,
      suggestedEntry: Number(current.close.toFixed(4)),
      suggestedStopLoss: Number(sl.toFixed(4)),
      suggestedTakeProfit: Number(tp.toFixed(4))
    };

    const summary = directorApproved
      ? `Council ${finalAction} [${verdict} ${consensusScore}/100 | ${alignedCount}/4 Specialists | ${strategyProfile}]`
      : `Council WAIT [${verdict} ${consensusScore}/100]: ${directorReason}`;

    const signal: TradeSignal = directorApproved
      ? {
          type: finalAction,
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: summary,
          stopLoss: sl,
          takeProfit: tp,
          diagnostics
        }
      : {
          type: 'HOLD',
          price: current.close,
          timestamp: current.timestamp,
          reason: summary,
          diagnostics
        };

    const decision: CouncilDecision = {
      symbol,
      action: finalAction,
      consensusScore,
      verdict,
      riskMultiplier,
      strategyProfile,
      regime,
      votes,
      vetoReasons,
      modelBreakdown: votes.map(v => ({
        id: v.agent,
        vote: v.vote,
        weight: v.weight,
        reason: v.reason
      })),
      rankedOpportunities,
      newsReport: ext.newsReport,
      supportingAgents,
      opposingAgents,
      kalmanZScore: Number(kalman.zScore.toFixed(3)),
      kalmanFairPrice: Number(kalman.fairPrice.toFixed(4)),
      suggestedPositionSize,
      signal,
      summary
    };

    if (cacheKey) {
      if (this.evalCache.size > 60) this.evalCache.clear();
      this.evalCache.set(cacheKey, { decision, expiresAt: Date.now() + 1500 });
    }
    globalPerfMonitor.record('agentEvaluation', performance.now() - tStart, `Council(${symbol})`);
    return decision;
  }
}

export class MultiAgentCouncilStrategy implements Strategy {
  name = 'Multi-Agent Quant Council (6 Specialized Agents)';
  private council: MultiAgentTradingCouncil;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.council = new MultiAgentTradingCouncil(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    return this.council.evaluate(candles).signal;
  }

  analyzeWithContext(
    candles: Candle[],
    symbol: string,
    mtf?: MtfContext | null,
    newsSnapshot?: MacroNewsSnapshot | null,
    enforceSessionHours = false,
    riskContext?: CouncilRiskContext
  ): CouncilDecision {
    return this.council.evaluate(candles, symbol, mtf, newsSnapshot, enforceSessionHours, riskContext);
  }
}
