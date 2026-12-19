import { CouncilDecision, MultiAgentTradingCouncil } from '../agents/tradingCouncil';
import { PatternAnalyzer, PatternScanReport } from '../analyst/patternAnalyzer';
import { MtfContext } from '../engine/confluenceEngine';
import { TradeEntryPlan, TradeEntryToolkit } from '../engine/tradeEntryToolkit';
import { MacroNewsSnapshot } from '../news';
import { Candle, Position, StrategySettings } from '../types';

export type IndicationAction = 'STRONG_BUY' | 'BUY' | 'WAIT' | 'SELL' | 'STRONG_SELL';
export type PillarState = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'BLOCKED';

export interface IndicationPillar {
  name: string;
  state: PillarState;
  detail: string;
}

export interface TradeIndication {
  symbol: string;
  timeframe: string;
  price: number;
  indication: IndicationAction;
  confidence: number; // 0-100
  edgeGrade: 'A+' | 'A' | 'B' | 'C' | 'NO_TRADE';
  headline: string;
  reasonsFor: string[];
  risksAndBlockers: string[];
  pillars: IndicationPillar[];
  actionPlan: {
    side: 'BUY' | 'SELL' | 'WAIT';
    entry: number;
    pullbackZone: { low: number; high: number };
    stopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    breakEven: number;
    recommendedUnits: number;
    riskUsd: number;
    netRiskReward: number;
    expectedValueR: number;
    exposurePosture: string;
  } | null;
  topPatterns: Array<{ name: string; bias: string; confidence: number; skillSource?: string }>;
  activeSkillsCount: number;
  regime: string;
  generatedAt: number;
}

export interface TradeIndicationInput {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  mtf?: MtfContext | null;
  newsSnapshot?: MacroNewsSnapshot | null;
  accountEquity?: number;
  riskPercent?: number;
  dailyPnlPercent?: number;
  consecutiveLosses?: number;
  openPositions?: Position[];
  settings?: Partial<StrategySettings>;
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.abs(n) < 10 ? n.toFixed(4) : n.toFixed(2);
}

/**
 * Unified Trade Indication Engine.
 * Synthesizes Multi-Agent Trading Council, installed Pattern & Market Skills,
 * HTF Confluence, Macro News, and TradeEntryToolkit into one clear, actionable
 * indication (STRONG_BUY / BUY / WAIT / SELL / STRONG_SELL) with exact levels and risk plan.
 */
export class TradeIndicationEngine {
  static build(input: TradeIndicationInput): TradeIndication {
    const {
      symbol,
      timeframe,
      candles,
      mtf = null,
      newsSnapshot = null,
      accountEquity = 10000,
      riskPercent = 0.5,
      dailyPnlPercent = 0,
      consecutiveLosses = 0,
      openPositions = [],
      settings
    } = input;

    const spot = candles.length > 0 ? candles[candles.length - 1].close : 0;
    if (candles.length < 30 || spot <= 0) {
      return {
        symbol,
        timeframe,
        price: spot,
        indication: 'WAIT',
        confidence: 0,
        edgeGrade: 'NO_TRADE',
        headline: `WAIT on ${symbol} (${timeframe}) — insufficient candle history (${candles.length} bars).`,
        reasonsFor: [],
        risksAndBlockers: ['Need at least 30 closed candles for full multi-agent and pattern analysis.'],
        pillars: [
          { name: 'Structure & HTF', state: 'NEUTRAL', detail: 'Insufficient data' },
          { name: 'Patterns & SMC', state: 'NEUTRAL', detail: 'Insufficient data' },
          { name: 'Indicators & Regime', state: 'NEUTRAL', detail: 'Insufficient data' },
          { name: 'News & Flow', state: 'NEUTRAL', detail: 'Insufficient data' },
          { name: 'Risk & Entry Gate', state: 'BLOCKED', detail: 'Waiting for market feed' }
        ],
        actionPlan: null,
        topPatterns: [],
        activeSkillsCount: 0,
        regime: 'UNAVAILABLE',
        generatedAt: Date.now()
      };
    }

    const council = new MultiAgentTradingCouncil(settings);
    const decision: CouncilDecision = council.evaluate(candles, symbol, mtf, newsSnapshot, false, {
      equity: accountEquity,
      availableCash: accountEquity,
      openPositions
    });

    const patternReport: PatternScanReport =
      decision.patternReport || PatternAnalyzer.analyze(candles, symbol, timeframe);

    // Determine candidate direction from council or strong pattern/agent lean
    const buyVotes = decision.votes.filter(v => v.vote === 'BUY').length;
    const sellVotes = decision.votes.filter(v => v.vote === 'SELL').length;
    const leanSide: 'BUY' | 'SELL' | null =
      decision.action === 'BUY' || decision.action === 'SELL'
        ? decision.action
        : buyVotes >= sellVotes + 2
          ? 'BUY'
          : sellVotes >= buyVotes + 2
            ? 'SELL'
            : patternReport.overallBias === 'BULLISH'
              ? 'BUY'
              : patternReport.overallBias === 'BEARISH'
                ? 'SELL'
                : null;

    const entryPlan: TradeEntryPlan | null = leanSide
      ? TradeEntryToolkit.evaluate({
          symbol,
          side: leanSide,
          candles,
          accountEquity,
          riskPercent,
          dailyPnlPercent,
          consecutiveLosses,
          openPositions,
          consensusScore: decision.consensusScore,
          customEntryPrice: spot,
          customStopLoss: decision.signal.diagnostics?.suggestedStopLoss,
          customTakeProfit: decision.signal.diagnostics?.suggestedTakeProfit
        })
      : null;

    // 5-Pillar Synthesis
    const structVote = decision.votes.find(v => v.agent === 'Market Structure Analyst');
    const techVote = decision.votes.find(v => v.agent === 'Technical Analyst');
    const newsVote = decision.votes.find(v => v.agent === 'Financial News Intelligence');
    const flowVote = decision.votes.find(v => v.agent === 'Volume & Order Flow');

    const pillars: IndicationPillar[] = [
      {
        name: 'Structure & HTF',
        state:
          structVote?.vote === 'BUY'
            ? 'BULLISH'
            : structVote?.vote === 'SELL'
              ? 'BEARISH'
              : 'NEUTRAL',
        detail: structVote?.reason || `HTF ${mtf?.bias || 'Single-TF'}`
      },
      {
        name: 'Patterns & SMC',
        state:
          patternReport.overallBias === 'BULLISH'
            ? 'BULLISH'
            : patternReport.overallBias === 'BEARISH'
              ? 'BEARISH'
              : 'NEUTRAL',
        detail:
          patternReport.patterns.length > 0
            ? patternReport.patterns
                .slice(0, 2)
                .map(p => `${p.name} (${p.bias})`)
                .join(' · ')
            : 'No high-conviction pattern active'
      },
      {
        name: 'Indicators & Regime',
        state: !decision.regime.tradeable
          ? 'BLOCKED'
          : techVote?.vote === 'BUY'
            ? 'BULLISH'
            : techVote?.vote === 'SELL'
              ? 'BEARISH'
              : 'NEUTRAL',
        detail: `${decision.regime.detailedRegime} · ${techVote?.reason || 'Neutral'}`
      },
      {
        name: 'News & Flow',
        state:
          flowVote?.vote === 'BUY' || newsVote?.vote === 'BUY'
            ? 'BULLISH'
            : flowVote?.vote === 'SELL' || newsVote?.vote === 'SELL'
              ? 'BEARISH'
              : 'NEUTRAL',
        detail: flowVote?.reason || newsVote?.reason || 'Balanced flow & news'
      },
      {
        name: 'Risk & Entry Gate',
        state: !entryPlan
          ? 'NEUTRAL'
          : entryPlan.verdict === 'BLOCKED'
            ? 'BLOCKED'
            : leanSide === 'BUY'
              ? 'BULLISH'
              : 'BEARISH',
        detail: entryPlan
          ? `${entryPlan.verdict} · Net R:R 1:${entryPlan.riskReward.netRiskReward} · ${entryPlan.exposurePosture}`
          : 'No directional trigger yet'
      }
    ];

    // Collect plain-English Reasons For and Risks/Blockers
    const reasonsFor: string[] = [];
    if (decision.supportingAgents.length > 0) {
      reasonsFor.push(
        `${decision.supportingAgents.length} agents aligned (${decision.supportingAgents.slice(0, 4).join(', ')})`
      );
    }
    for (const pat of patternReport.patterns.slice(0, 2)) {
      if (!leanSide || (leanSide === 'BUY' && pat.bias === 'BULLISH') || (leanSide === 'SELL' && pat.bias === 'BEARISH')) {
        reasonsFor.push(`${pat.name} [${pat.confidence}%${pat.skillSource ? `, ${pat.skillSource}` : ''}]`);
      }
    }
    if (mtf && leanSide && ((leanSide === 'BUY' && mtf.bias === 'BULLISH') || (leanSide === 'SELL' && mtf.bias === 'BEARISH'))) {
      reasonsFor.push(`Aligned with higher-timeframe (${mtf.higherTimeframe}) ${mtf.bias} trend`);
    }
    if (entryPlan && entryPlan.verdict !== 'BLOCKED') {
      reasonsFor.push(
        `Net R:R 1:${entryPlan.riskReward.netRiskReward} (EV ${entryPlan.riskReward.expectedValueR >= 0 ? '+' : ''}${entryPlan.riskReward.expectedValueR}R, breakeven WR ${entryPlan.riskReward.breakevenWinRatePct}%)`
      );
    }

    const risksAndBlockers: string[] = [
      ...decision.vetoReasons,
      ...(entryPlan?.blockReasons || []),
      ...(entryPlan?.warnings || [])
    ];
    if (patternReport.marketHealthSignals?.exhaustionWarning && leanSide === 'BUY') {
      risksAndBlockers.push(
        `Distribution cluster detected (${patternReport.marketHealthSignals.distributionDays} high-vol down bars)`
      );
    }
    const dedupRisks = Array.from(new Set(risksAndBlockers)).slice(0, 4);

    // Final Actionable Indication & Grade
    const gateBlocked = Boolean(entryPlan && entryPlan.verdict === 'BLOCKED');
    const councilConfirmed = decision.action === 'BUY' || decision.action === 'SELL';
    const score = decision.consensusScore;

    let indication: IndicationAction = 'WAIT';
    if (councilConfirmed && !gateBlocked) {
      if (decision.action === 'BUY') {
        indication = score >= 80 && decision.verdict === 'CLEAN' ? 'STRONG_BUY' : 'BUY';
      } else {
        indication = score >= 80 && decision.verdict === 'CLEAN' ? 'STRONG_SELL' : 'SELL';
      }
    }

    const edgeGrade: TradeIndication['edgeGrade'] =
      indication === 'STRONG_BUY' || indication === 'STRONG_SELL'
        ? 'A+'
        : indication === 'BUY' || indication === 'SELL'
          ? score >= 72
            ? 'A'
            : 'B'
          : score >= 55 && leanSide && !gateBlocked
            ? 'C'
            : 'NO_TRADE';

    const headline =
      indication !== 'WAIT' && entryPlan
        ? `${indication.replace('_', ' ')} ${symbol} @ ${fmt(entryPlan.levels.entryPrice)} · SL ${fmt(entryPlan.levels.recommendedStopLoss)} · TP2 ${fmt(entryPlan.levels.tp2)} (Net R:R 1:${entryPlan.riskReward.netRiskReward}, Size ${entryPlan.sizing.recommendedUnits} u)`
        : dedupRisks.length > 0
          ? `WAIT on ${symbol} (${timeframe}) — ${dedupRisks[0]}`
          : `WAIT on ${symbol} (${timeframe}) — No high-probability edge yet (score ${score}/100, regime ${decision.regime.detailedRegime}).`;

    return {
      symbol,
      timeframe,
      price: Number(spot.toFixed(4)),
      indication,
      confidence: score,
      edgeGrade,
      headline,
      reasonsFor: reasonsFor.slice(0, 4),
      risksAndBlockers: dedupRisks,
      pillars,
      actionPlan: entryPlan
        ? {
            side: indication === 'WAIT' ? 'WAIT' : entryPlan.side,
            entry: entryPlan.levels.entryPrice,
            pullbackZone: {
              low: entryPlan.levels.optimalPullbackZone.low,
              high: entryPlan.levels.optimalPullbackZone.high
            },
            stopLoss: entryPlan.levels.recommendedStopLoss,
            tp1: entryPlan.levels.tp1,
            tp2: entryPlan.levels.tp2,
            tp3: entryPlan.levels.tp3,
            breakEven: entryPlan.levels.breakEvenTrigger,
            recommendedUnits: entryPlan.sizing.recommendedUnits,
            riskUsd: entryPlan.sizing.recommendedRiskUsd,
            netRiskReward: entryPlan.riskReward.netRiskReward,
            expectedValueR: entryPlan.riskReward.expectedValueR,
            exposurePosture: entryPlan.exposurePosture
          }
        : null,
      topPatterns: patternReport.patterns.slice(0, 4).map(p => ({
        name: p.name,
        bias: p.bias,
        confidence: p.confidence,
        skillSource: p.skillSource
      })),
      activeSkillsCount: decision.activeSkills?.length ?? 0,
      regime: decision.regime.detailedRegime,
      generatedAt: Date.now()
    };
  }
}
