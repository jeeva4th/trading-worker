import { MtfContext } from '../engine/confluenceEngine';
import { SharedMarketContext } from '../intelligence/marketContext';
import { LearningCenterPayload } from '../learning/learningCoordinator';
import { MacroNewsSnapshot } from '../news/economicNewsEngine';
import { NewsIntelligenceAnalyzer, NewsIntelligenceReport } from '../news/newsIntelligence';
import { CouncilAgentVote, Position, SignalType } from '../types';

export interface ExtendedAgentsInput {
  symbol: string;
  ctx: SharedMarketContext;
  mtf?: MtfContext | null;
  newsSnapshot?: MacroNewsSnapshot | null;
  openPositions?: Position[];
  learningState?: LearningCenterPayload | null;
}

export function getAssetCorrelationBucket(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes('XAU') || upper.includes('GOLD') || upper.includes('XAG')) return 'PRECIOUS_METALS';
  if (upper.includes('NIFTY') || upper.includes('SENSEX') || upper.endsWith('.NS') || upper.endsWith('.BO')) return 'INDIA_EQUITIES';
  if (/^(BTC|ETH|SOL|BNB|XRP|DOGE)/.test(upper)) return 'CRYPTO_RISK';
  if (/^(EUR|GBP|USD|JPY)/.test(upper)) return 'FOREX_G10';
  return 'GLOBAL_OTHER';
}

export interface ExtendedAgentsResult {
  votes: CouncilAgentVote[]; // Agents 7-15
  newsReport: NewsIntelligenceReport;
  correlationPenalty: number; // 0 to 0.5 reduction for correlated stacking
  exitDirective: {
    recommendedTrailingMult: number;
    recommendedPartialTpR: number;
    recommendedBreakEvenR: number;
    reason: string;
  };
  learningAdjustment: number; // -10 to +8 advisory confidence adjustment
}

/**
 * Evaluates Specialized Agents 7 through 15 cleanly from SharedMarketContext,
 * Macro/News snapshots, Portfolio correlation, and Continuous Learning memory.
 */
export function evaluateSpecializedAgents7To15(input: ExtendedAgentsInput): ExtendedAgentsResult {
  const { symbol, ctx, mtf, newsSnapshot, openPositions = [], learningState } = input;
  const { current, prev, regime, rvol, hasVolFeed } = ctx;

  // Recent 5-bar return for priced-in news check
  const c5 = ctx.evalCandles[Math.max(0, ctx.evalCandles.length - 6)] || prev;
  const recentRetPct = c5.close > 0 ? ((current.close - c5.close) / c5.close) * 100 : 0;

  // ===========================================================================
  // AGENT 7 — FINANCIAL NEWS INTELLIGENCE
  // ===========================================================================
  const newsReport = NewsIntelligenceAnalyzer.analyze(symbol, newsSnapshot, recentRetPct);
  const newsVote: SignalType =
    newsReport.impactScore >= 35 && newsReport.confirmedByPriceAction
      ? (newsReport.netBias === 'BULLISH' ? 'BUY' : newsReport.netBias === 'BEARISH' ? 'SELL' : 'HOLD')
      : 'HOLD';
  const agent7: CouncilAgentVote = {
    agent: 'Financial News Intelligence',
    role: 'Credibility · Freshness · Priced-In Check',
    vote: newsVote,
    confidence: newsReport.impactScore > 0 ? Math.min(90, 45 + Math.round(newsReport.impactScore * 0.45)) : 50,
    weight: 0.08,
    reason: newsReport.summary
  };

  // ===========================================================================
  // AGENT 8 — MACROECONOMIC INTELLIGENCE
  // ===========================================================================
  const macroRegime = newsSnapshot?.overallRegime || 'NEUTRAL';
  const bucket = getAssetCorrelationBucket(symbol);
  let macroVote: SignalType = 'HOLD';
  let macroConf = 50;
  let macroReason = `Macro ${macroRegime} (neutral cross-asset impulse)`;

  if (macroRegime === 'DOVISH_LIQUIDITY' || macroRegime === 'RISK_ON') {
    macroVote = 'BUY';
    macroConf = 72;
    macroReason = `${macroRegime}: Falling real yields / liquidity tailwind supports ${bucket}`;
  } else if (macroRegime === 'HAWKISH_TIGHTENING' || macroRegime === 'RISK_OFF') {
    macroVote = bucket === 'PRECIOUS_METALS' && current.close > ctx.vwap ? 'HOLD' : 'SELL';
    macroConf = 70;
    macroReason = `${macroRegime}: Tighter USD/yields pressure ${bucket}`;
  }
  const agent8: CouncilAgentVote = {
    agent: 'Macroeconomic Intelligence',
    role: 'Rates · Inflation · USD & Liquidity',
    vote: macroVote,
    confidence: macroConf,
    weight: 0.07,
    reason: macroReason
  };

  // ===========================================================================
  // AGENT 9 — VOLUME & ORDER FLOW INTELLIGENCE
  // ===========================================================================
  const barRange = Math.max(1e-8, current.high - current.low);
  const closePos = (current.close - current.low) / barRange; // 0 = closed at low, 1 = closed at high
  const buyingPressure = hasVolFeed && rvol >= 1.1 && closePos >= 0.65;
  const sellingPressure = hasVolFeed && rvol >= 1.1 && closePos <= 0.35;
  const absorptionBull = hasVolFeed && rvol >= 1.2 && (Math.min(current.open, current.close) - current.low) / barRange >= 0.42;
  const absorptionBear = hasVolFeed && rvol >= 1.2 && (current.high - Math.max(current.open, current.close)) / barRange >= 0.42;

  let flowVote: SignalType = 'HOLD';
  let flowConf = 48;
  let flowReason = hasVolFeed
    ? `RVOL ${rvol.toFixed(2)}x (balanced OHLCV flow; L2/OI proxy only)`
    : 'No volume feed — order flow neutral';

  if (buyingPressure || absorptionBull) {
    flowVote = 'BUY';
    flowConf = Math.min(88, Math.round(62 + rvol * 10));
    flowReason = absorptionBull
      ? `Bullish absorption wick on ${rvol.toFixed(2)}x RVOL`
      : `Buying pressure (${(closePos * 100).toFixed(0)}% bar close, ${rvol.toFixed(2)}x RVOL)`;
  } else if (sellingPressure || absorptionBear) {
    flowVote = 'SELL';
    flowConf = Math.min(88, Math.round(62 + rvol * 10));
    flowReason = absorptionBear
      ? `Bearish absorption wick on ${rvol.toFixed(2)}x RVOL`
      : `Selling pressure (${(closePos * 100).toFixed(0)}% bar close, ${rvol.toFixed(2)}x RVOL)`;
  }
  const agent9: CouncilAgentVote = {
    agent: 'Volume & Order Flow',
    role: 'RVOL · Absorption · Imbalance Proxy',
    vote: flowVote,
    confidence: flowConf,
    weight: 0.10,
    reason: flowReason
  };

  // ===========================================================================
  // AGENT 10 — MULTI-TIMEFRAME ANALYST
  // ===========================================================================
  const mtfVote: SignalType = mtf?.bias === 'BULLISH' ? 'BUY' : mtf?.bias === 'BEARISH' ? 'SELL' : 'HOLD';
  const agent10: CouncilAgentVote = {
    agent: 'Multi-Timeframe Analyst',
    role: '1m..1w Alignment & HTF Bias',
    vote: mtfVote,
    confidence: mtf ? (mtf.bias === 'NEUTRAL' ? 50 : 80) : 50,
    weight: 0.10,
    reason: mtf ? `${mtf.higherTimeframe} structure bias is ${mtf.bias}` : 'Single-timeframe evaluation (HTF neutral)'
  };

  // ===========================================================================
  // AGENT 11 — MARKET REGIME DETECTOR
  // ===========================================================================
  const regVote: SignalType =
    regime.detailedRegime === 'STRONG_BULL_TREND'
      ? 'BUY'
      : regime.detailedRegime === 'STRONG_BEAR_TREND'
        ? 'SELL'
        : 'HOLD';
  const agent11: CouncilAgentVote = {
    agent: 'Market Regime Detector',
    role: '7-Class Regime & Strategy Router',
    vote: regVote,
    confidence: regime.regimeConfidence,
    weight: 0.10,
    reason: `${regime.detailedRegime} -> ${regime.recommendedStrategy} (ADX ${regime.adx}, ATR ${regime.atrPercentile}th pct)`
  };

  // ===========================================================================
  // AGENT 12 — CORRELATION & ASSET INTELLIGENCE
  // ===========================================================================
  const sameBucketCount = openPositions.filter(p => getAssetCorrelationBucket(p.symbol) === bucket).length;
  const correlationPenalty = sameBucketCount >= 2 ? 0.5 : sameBucketCount === 1 ? 0.25 : 0;
  const agent12: CouncilAgentVote = {
    agent: 'Correlation & Asset Intel',
    role: 'Cross-Asset Exposure & Diversification',
    vote: 'HOLD',
    confidence: sameBucketCount >= 2 ? 85 : 65,
    weight: 0.06,
    reason: sameBucketCount > 0
      ? `${sameBucketCount} active position(s) in ${bucket} bucket — ${(correlationPenalty * 100).toFixed(0)}% correlation size trim`
      : `Diversified: 0 correlated exposure in ${bucket}`,
    veto: sameBucketCount >= 3
  };

  // ===========================================================================
  // AGENT 13 — TRADE OPPORTUNITY SCANNER (Populated further by Ranker)
  // ===========================================================================
  const agent13: CouncilAgentVote = {
    agent: 'Trade Opportunity Scanner',
    role: '10-Strategy Family Discovery',
    vote: 'HOLD',
    confidence: 55,
    weight: 0.10,
    reason: 'Scanning 10 independent strategy families'
  };

  // ===========================================================================
  // AGENT 14 — TRADE EXIT SPECIALIST
  // ===========================================================================
  const isStrongTrend = regime.detailedRegime === 'STRONG_BULL_TREND' || regime.detailedRegime === 'STRONG_BEAR_TREND';
  const exitDirective = isStrongTrend
    ? {
        recommendedTrailingMult: 2.3,
        recommendedPartialTpR: 1.9,
        recommendedBreakEvenR: 1.35,
        reason: 'Trend regime: wider 2.3x ATR trail & 1.9R partial TP to let winners run'
      }
    : {
        recommendedTrailingMult: 1.8,
        recommendedPartialTpR: 1.5,
        recommendedBreakEvenR: 1.15,
        reason: 'Non-trending/reversal regime: 1.5R partial TP & 1.8x ATR trail to lock gains'
      };
  const agent14: CouncilAgentVote = {
    agent: 'Trade Exit Specialist',
    role: 'Trailing · Partial TP · Break-Even',
    vote: 'HOLD',
    confidence: 78,
    weight: 0.06,
    reason: exitDirective.reason
  };

  // ===========================================================================
  // AGENT 15 — SELF-IMPROVEMENT INTELLIGENCE
  // ===========================================================================
  let learningAdjustment = 0;
  let learnReason = 'Observing trades (baseline calibration)';
  if (learningState && learningState.totalTradesObserved >= 5) {
    const worstRegimeMistake = learningState.recentMistakes.filter(m => m.regime === regime.detailedRegime).length;
    const bestPattern = learningState.discoveredPatterns.find(p => p.regime === regime.detailedRegime && p.wins >= 2);
    if (worstRegimeMistake >= 3) {
      learningAdjustment = -6;
      learnReason = `Caution: ${worstRegimeMistake} recent mistakes logged in ${regime.detailedRegime}`;
    } else if (bestPattern) {
      learningAdjustment = 5;
      learnReason = `Validated edge in ${regime.detailedRegime} (${bestPattern.wins}/${bestPattern.occurrences} wins, ${bestPattern.avgR}R)`;
    } else {
      learnReason = `${learningState.totalTradesObserved} learned trades · Champion ${learningState.champion.versionId}`;
    }
  }
  const agent15: CouncilAgentVote = {
    agent: 'Self-Improvement Intel',
    role: 'Post-Trade Memory & Calibration',
    vote: 'HOLD',
    confidence: Math.max(40, Math.min(90, 65 + learningAdjustment * 2)),
    weight: 0.06,
    reason: learnReason
  };

  return {
    votes: [agent7, agent8, agent9, agent10, agent11, agent12, agent13, agent14, agent15],
    newsReport,
    correlationPenalty,
    exitDirective,
    learningAdjustment
  };
}
