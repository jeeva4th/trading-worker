import { OpportunityRankingEngine } from '../engine/opportunityRanker';
import { RiskManager } from '../engine/riskManager';
import { Candle, DEFAULT_STRATEGY_SETTINGS, StrategySettings } from '../types';
import { buildSharedMarketContext } from './marketContext';
import { MarketIntelligenceCenterSnapshot } from './marketIntelligenceCenter';
import { NineAgentAssessment, NineAgentIntelligenceCouncil } from '../agents/intelligenceCouncil9';
import { sharedIntelligenceMemory } from './intelligenceMemory';

export interface DiscoveryWeights {
  globalContext: number;       // default 10
  indianContext: number;       // default 10
  institutionalFlow: number;   // default 15
  derivativesPositioning: number; // default 10
  sectorStrength: number;      // default 10
  marketStructure: number;     // default 15
  technicalConfirmation: number; // default 20
  newsImpact: number;          // default 5
  riskAssessment: number;      // default 5
}

export const DEFAULT_DISCOVERY_WEIGHTS: DiscoveryWeights = {
  globalContext: 10,
  indianContext: 10,
  institutionalFlow: 15,
  derivativesPositioning: 10,
  sectorStrength: 10,
  marketStructure: 15,
  technicalConfirmation: 20,
  newsImpact: 5,
  riskAssessment: 5
};

export type SetupCategory = 'A+ Setup' | 'A Setup' | 'B Setup' | 'Weak Setup' | 'No Trade';

export interface DiscoveredTradeOpportunity {
  instrument: string;
  timeframe: string;
  direction: 'BUY' | 'SELL' | 'NO_TRADE';
  category: SetupCategory;
  compositeScore: number; // 0-100 (explicitly uncalibrated heuristic, NOT win probability)
  scoreIsProbability: false;
  factorBreakdown: Record<keyof DiscoveryWeights, { score: number; maxWeight: number; note: string }>;
  entryPrice: number;
  entryZone: { low: number; high: number };
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  riskRewardRatio: number | null;
  supportingEvidence: string[];
  contradictingEvidence: string[];
  globalContext: string;
  institutionalContext: string;
  technicalConfirmation: string;
  invalidatingConditions: string[];
  confidenceAndDataQuality: {
    confidence: number;
    dataQualityScore: number;
    missingFeeds: string[];
    note: string;
  };
  councilAssessment: NineAgentAssessment;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function categorize(score: number, valid: boolean): SetupCategory {
  if (!valid || score < 48) return 'No Trade';
  if (score >= 82) return 'A+ Setup';
  if (score >= 70) return 'A Setup';
  if (score >= 58) return 'B Setup';
  return 'Weak Setup';
}

/**
 * Multi-Factor Trade Entry Discovery Engine.
 * Combines Global, Indian, Institutional, Derivatives, Sector, Structure, Technical, News, and Risk factors.
 * Explicitly treats NO TRADE as an intelligent first-class outcome.
 */
export class TradeDiscoveryEngine {
  static evaluateInstrument(params: {
    symbol: string;
    timeframe: string;
    candles: Candle[];
    intel: MarketIntelligenceCenterSnapshot;
    weights?: Partial<DiscoveryWeights>;
    settings?: Partial<StrategySettings>;
  }): DiscoveredTradeOpportunity {
    const { symbol, timeframe, candles, intel } = params;
    const weights: DiscoveryWeights = { ...DEFAULT_DISCOVERY_WEIGHTS, ...params.weights };
    const settings: StrategySettings = { ...DEFAULT_STRATEGY_SETTINGS, ...params.settings };

    const ctx = candles.length >= 60 ? buildSharedMarketContext(candles, symbol, settings) : null;
    const councilAssessment = NineAgentIntelligenceCouncil.evaluate({
      symbol,
      intel,
      marketCtx: ctx,
      settings
    });

    const lastPrice = candles[candles.length - 1]?.close ?? 0;
    const atr = ctx?.atr ?? lastPrice * 0.012;
    const ranked = ctx
      ? OpportunityRankingEngine.evaluateAllFamilies({
          symbol,
          ctx,
          settings,
          newsReport: intel.newsIntel
        })
      : [];
    const bestOpp = ranked.find(r => r.passed) || ranked[0] || null;

    const candidateDir: 'BUY' | 'SELL' | 'NO_TRADE' =
      councilAssessment.finalDecision !== 'NO_TRADE'
        ? councilAssessment.finalDecision
        : bestOpp && bestOpp.passed
          ? bestOpp.side
          : 'NO_TRADE';

    const isBuy = candidateDir === 'BUY';
    const isSell = candidateDir === 'SELL';
    const hasDir = isBuy || isSell;

    // Score each of the 9 configurable factors in [0, weight]
    const gScore = intel.global?.globalSentimentScore ?? 0;
    const globalRatio = !hasDir
      ? 0.4
      : isBuy
        ? clamp01(0.5 + gScore / 120)
        : clamp01(0.5 - gScore / 120);

    const breadthPct = intel.breadth?.advancePct ?? 50;
    const indiaRatio = !hasDir
      ? 0.4
      : isBuy
        ? clamp01(breadthPct / 100)
        : clamp01((100 - breadthPct) / 100);

    const fiiNet = intel.institutional?.fiiDiiCash.available ? intel.institutional.fiiDiiCash.fiiNetCr : null;
    const diiNet = intel.institutional?.fiiDiiCash.available ? intel.institutional.fiiDiiCash.diiNetCr : null;
    const instAvail = fiiNet !== null && diiNet !== null;
    const netInst = (fiiNet ?? 0) + (diiNet ?? 0);
    const instRatio = !instAvail
      ? 0.35 // reduced when missing, never fabricated
      : !hasDir
        ? 0.5
        : isBuy
          ? clamp01(0.5 + netInst / 3000)
          : clamp01(0.5 - netInst / 3000);

    const deriv = intel.derivatives.nifty;
    const derivAvail = Boolean(deriv?.available);
    const pcr = deriv?.pcrOi ?? 1.0;
    const derivRatio = !derivAvail
      ? 0.35
      : !hasDir
        ? 0.5
        : isBuy
          ? clamp01(0.5 + (pcr - 0.95) * 0.7)
          : clamp01(0.5 + (1.05 - pcr) * 0.7);

    const leaderPct = intel.sectors?.strongestToday?.dayChangePct ?? 0;
    const sectorRatio = !intel.sectors
      ? 0.35
      : !hasDir
        ? 0.45
        : isBuy
          ? clamp01(0.5 + leaderPct / 3)
          : clamp01(0.5 - (intel.sectors.weakestToday?.dayChangePct ?? 0) / 3);

    const structRatio = !ctx
      ? 0.2
      : !hasDir
        ? 0.35
        : (isBuy && (ctx.structure.bias === 'BULLISH' || ctx.sweeps.bullishReactionConfirmed)) ||
            (isSell && (ctx.structure.bias === 'BEARISH' || ctx.sweeps.bearishReactionConfirmed))
          ? 0.9
          : 0.45;

    const techRatio = !ctx
      ? 0.2
      : bestOpp && bestOpp.passed
        ? clamp01(bestOpp.confidenceScore / 100)
        : 0.35;

    const newsBias = intel.newsIntel?.netBias ?? 'NEUTRAL';
    const newsRatio = !hasDir
      ? 0.5
      : (isBuy && newsBias === 'BULLISH') || (isSell && newsBias === 'BEARISH')
        ? 0.9
        : newsBias === 'NEUTRAL'
          ? 0.6
          : 0.2;

    const rm = new RiskManager(settings, settings.initialBalance);
    let riskEvalAllowed = false;
    let rrActual: number | null = null;
    let sl: number | null = null;
    let t1: number | null = null;
    let t2: number | null = null;
    if (bestOpp && hasDir) {
      sl = bestOpp.stopLoss;
      t2 = bestOpp.takeProfit;
      const risk = Math.abs(bestOpp.entryPrice - sl);
      t1 = isBuy ? bestOpp.entryPrice + risk * 1.3 : bestOpp.entryPrice - risk * 1.3;
      rrActual = risk > 0 ? Number((Math.abs(t2 - bestOpp.entryPrice) / risk).toFixed(2)) : null;
      const ev = rm.evaluateEntry({
        symbol,
        side: isBuy ? 'LONG' : 'SHORT',
        entryPrice: bestOpp.entryPrice,
        stopLoss: sl,
        takeProfit: t2,
        currentEquity: settings.initialBalance,
        openPositions: []
      });
      riskEvalAllowed = ev.allowed;
    }
    const riskRatio = riskEvalAllowed && (rrActual ?? 0) >= 2.0 ? 0.95 : 0.25;

    const factorBreakdown: DiscoveredTradeOpportunity['factorBreakdown'] = {
      globalContext: {
        score: Number((globalRatio * weights.globalContext).toFixed(1)),
        maxWeight: weights.globalContext,
        note: intel.global?.summary || 'Global feed unavailable'
      },
      indianContext: {
        score: Number((indiaRatio * weights.indianContext).toFixed(1)),
        maxWeight: weights.indianContext,
        note: `Breadth ${breadthPct}% advancing | Regime ${intel.regime.primaryRegime}`
      },
      institutionalFlow: {
        score: Number((instRatio * weights.institutionalFlow).toFixed(1)),
        maxWeight: weights.institutionalFlow,
        note: instAvail ? `FII ₹${fiiNet} Cr | DII ₹${diiNet} Cr` : 'FII/DII feed unavailable'
      },
      derivativesPositioning: {
        score: Number((derivRatio * weights.derivativesPositioning).toFixed(1)),
        maxWeight: weights.derivativesPositioning,
        note: derivAvail ? `PCR ${pcr} | Max Pain ${deriv?.maxPainStrike ?? 'N/A'}` : 'Option chain unavailable'
      },
      sectorStrength: {
        score: Number((sectorRatio * weights.sectorStrength).toFixed(1)),
        maxWeight: weights.sectorStrength,
        note: intel.sectors?.strongestToday
          ? `Lead: ${intel.sectors.strongestToday.sectorName} (${leaderPct}%)`
          : 'Sector feed unavailable'
      },
      marketStructure: {
        score: Number((structRatio * weights.marketStructure).toFixed(1)),
        maxWeight: weights.marketStructure,
        note: ctx ? `${ctx.structure.bias} (${ctx.structure.event})` : 'No OHLC structure'
      },
      technicalConfirmation: {
        score: Number((techRatio * weights.technicalConfirmation).toFixed(1)),
        maxWeight: weights.technicalConfirmation,
        note: bestOpp ? `${bestOpp.family} (${bestOpp.confidenceScore}/100)` : 'No confirmed trigger'
      },
      newsImpact: {
        score: Number((newsRatio * weights.newsImpact).toFixed(1)),
        maxWeight: weights.newsImpact,
        note: intel.newsIntel?.summary || 'News neutral'
      },
      riskAssessment: {
        score: Number((riskRatio * weights.riskAssessment).toFixed(1)),
        maxWeight: weights.riskAssessment,
        note: riskEvalAllowed ? `Risk & cost guard PASSED (R:R 1:${rrActual ?? 'N/A'})` : 'Risk/R:R gate not met'
      }
    };

    const compositeScore = Math.round(
      Object.values(factorBreakdown).reduce((sum, f) => sum + f.score, 0)
    );

    const validTrade =
      hasDir &&
      riskEvalAllowed &&
      councilAssessment.finalDecision !== 'NO_TRADE' &&
      intel.dataQuality.overallScore >= 40;

    const category = categorize(compositeScore, validTrade);
    const finalDirection: DiscoveredTradeOpportunity['direction'] =
      category === 'No Trade' || category === 'Weak Setup' ? 'NO_TRADE' : candidateDir;

    const supportingEvidence: string[] = [
      ...(bestOpp?.supportingReasons || []),
      ...councilAssessment.agents
        .filter(a => a.conclusion === (isBuy ? 'BULLISH' : 'BEARISH'))
        .map(a => `${a.role}: ${a.observations[0]}`)
    ].slice(0, 6);

    const contradictingEvidence: string[] = [
      ...(bestOpp?.opposingReasons || []),
      ...councilAssessment.disagreements,
      ...intel.correlations.breakdowns
    ].slice(0, 6);

    const invalidatingConditions: string[] = [
      sl != null ? `Price closes beyond stop-loss (${sl.toFixed(2)}).` : 'Structure breaks against bias.',
      intel.regime.primaryRegime === 'EVENT_DRIVEN_MARKET'
        ? 'Ongoing event volatility invalidates technical entries.'
        : 'Sudden macro/news shock or VIX spike above 22.'
    ];

    const opp: DiscoveredTradeOpportunity = {
      instrument: symbol,
      timeframe,
      direction: finalDirection,
      category,
      compositeScore,
      scoreIsProbability: false,
      factorBreakdown,
      entryPrice: Number((bestOpp?.entryPrice ?? lastPrice).toFixed(2)),
      entryZone: {
        low: Number(((bestOpp?.entryPrice ?? lastPrice) - atr * 0.25).toFixed(2)),
        high: Number(((bestOpp?.entryPrice ?? lastPrice) + atr * 0.25).toFixed(2))
      },
      stopLoss: sl != null ? Number(sl.toFixed(2)) : null,
      target1: t1 != null ? Number(t1.toFixed(2)) : null,
      target2: t2 != null ? Number(t2.toFixed(2)) : null,
      riskRewardRatio: rrActual,
      supportingEvidence,
      contradictingEvidence,
      globalContext: intel.global?.summary || 'Global market context unavailable.',
      institutionalContext: instAvail
        ? `FII ₹${fiiNet} Cr | DII ₹${diiNet} Cr | ${derivAvail ? `PCR ${pcr}` : 'Option chain unavailable'}`
        : 'Institutional cash/options feed unavailable (confidence penalized).',
      technicalConfirmation: ctx
        ? `VWAP ${ctx.vwap.toFixed(2)} | ADX ${ctx.adx.toFixed(1)} | RSI ${ctx.rsi.toFixed(1)} | RVOL ${ctx.rvol.toFixed(2)}x`
        : 'Insufficient OHLC history',
      invalidatingConditions,
      confidenceAndDataQuality: {
        confidence: councilAssessment.finalConfidence,
        dataQualityScore: intel.dataQuality.overallScore,
        missingFeeds: intel.dataQuality.missingFeeds,
        note: 'Composite score is an uncalibrated multi-factor heuristic, NOT a statistical win probability.'
      },
      councilAssessment
    };

    if (finalDirection !== 'NO_TRADE' && sl != null && t1 != null) {
      sharedIntelligenceMemory.recordSetup({
        id: `setup_${symbol}_${Date.now()}`,
        timestamp: Date.now(),
        symbol,
        direction: finalDirection,
        grade: category === 'A+ Setup' ? 'A+' : category === 'A Setup' ? 'A' : 'B',
        score: compositeScore,
        regime: intel.regime.primaryRegime,
        entryPrice: opp.entryPrice,
        stopLoss: sl,
        target1: t1,
        outcome: 'OPEN'
      });
    }

    return opp;
  }
}
