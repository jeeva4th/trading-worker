import { MtfContext } from '../engine/confluenceEngine';
import { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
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
  orderFlow?: OrderFlowSnapshot | null;
}

export function getAssetCorrelationBucket(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes('XAU') || upper.includes('GOLD') || upper.includes('XAG')) return 'PRECIOUS_METALS';
  if (upper.includes('NIFTY') || upper.includes('SENSEX') || upper.endsWith('.NS') || upper.endsWith('.BO')) return 'INDIA_EQUITIES';
  if (/^(BTC|ETH|SOL|BNB|XRP|DOGE)/.test(upper)) return 'CRYPTO_RISK';
  if (/^(EUR|GBP|USD|JPY)/.test(upper)) return 'FOREX_G10';
  return 'GLOBAL_OTHER';
}

export interface AdaptiveLearningAdjustments {
  slAtrBoost: number; // 1.0 baseline, up to 1.25 when SL stop-hunt mistakes detected
  agentWeightMultipliers: Record<string, number>; // 0.65 to 1.35 per agent name
  activeSolutions: string[];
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
  learningAdjustment: number; // -4 to +8 advisory confidence adjustment (never starves entries)
  adaptiveAdjustments: AdaptiveLearningAdjustments;
}

/**
 * Evaluates Specialized Agents 7 through 15 cleanly from SharedMarketContext,
 * Macro/News snapshots, Portfolio correlation, and Continuous Learning memory.
 */
export function evaluateSpecializedAgents7To15(input: ExtendedAgentsInput): ExtendedAgentsResult {
  const { symbol, ctx, mtf, newsSnapshot, openPositions = [], learningState, orderFlow } = input;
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
  // AGENT 9 — VOLUME & ORDER FLOW INTELLIGENCE (Live L2 + Tape CVD + RVOL)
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
    ? `RVOL ${rvol.toFixed(2)}x (balanced OHLCV flow)`
    : 'No volume feed — order flow neutral';

  if (orderFlow) {
    const microNote = orderFlow.microstructureSignal && orderFlow.microstructureSignal !== 'Balanced Tape'
      ? ` · ${orderFlow.microstructureSignal}`
      : '';
    const depthSkewNote = typeof orderFlow.depthSkew10bp === 'number'
      ? ` · ±10bp ${(orderFlow.depthSkew10bp * 100).toFixed(0)}%`
      : '';
    const takerNote = orderFlow.takerBuySellRatio != null
      ? ` · Taker ${orderFlow.takerBuySellRatio.toFixed(2)}x`
      : '';

    const absorbBull = orderFlow.absorptionBias === 'BULLISH' || ((buyingPressure || absorptionBull) && orderFlow.bookImbalance >= -0.05);
    const absorbBear = orderFlow.absorptionBias === 'BEARISH' || ((sellingPressure || absorptionBear) && orderFlow.bookImbalance <= 0.05);

    if (orderFlow.flowBias === 'BULLISH' || (orderFlow.flowBias !== 'BEARISH' && absorbBull)) {
      flowVote = 'BUY';
      flowConf = Math.min(95, Math.max(orderFlow.flowConfidence, absorbBull ? 76 : 66));
      flowReason = `${orderFlow.summary}${microNote}${depthSkewNote}${takerNote} | RVOL ${rvol.toFixed(2)}x`;
    } else if (orderFlow.flowBias === 'BEARISH' || absorbBear) {
      flowVote = 'SELL';
      flowConf = Math.min(95, Math.max(orderFlow.flowConfidence, absorbBear ? 76 : 66));
      flowReason = `${orderFlow.summary}${microNote}${depthSkewNote}${takerNote} | RVOL ${rvol.toFixed(2)}x`;
    } else {
      flowConf = orderFlow.flowConfidence;
      flowReason = `${orderFlow.summary}${microNote}${depthSkewNote} (balanced)`;
    }
  } else if (buyingPressure || absorptionBull) {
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
    role: orderFlow ? 'Live L2 Book · Tape CVD · Whales · RVOL' : 'RVOL · Absorption · Imbalance Proxy',
    vote: flowVote,
    confidence: flowConf,
    weight: orderFlow ? 0.13 : 0.10,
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

  // Enhance exit directive with order flow data if available
  if (input.orderFlow) {
    const { flowBias, flowConfidence, microstructureSignal, cvdUsd, perpCvdUsd, spotCvdUsd, stackedBuyImbalances, stackedSellImbalances } = input.orderFlow;
    const isStrongTrend = regime.detailedRegime === 'STRONG_BULL_TREND' || regime.detailedRegime === 'STRONG_BEAR_TREND';
    const flowSupportsTrend = (flowBias === 'BULLISH' && isStrongTrend) || (flowBias === 'BEARISH' && !isStrongTrend);

    exitDirective.recommendedTrailingMult = isStrongTrend
      ? flowSupportsTrend ? 2.7 : 2.3
      : flowSupportsTrend ? 2.1 : 1.8;
    exitDirective.recommendedPartialTpR = isStrongTrend
      ? flowSupportsTrend ? 2.3 : 1.9
      : flowSupportsTrend ? 1.7 : 1.5;
    exitDirective.recommendedBreakEvenR = isStrongTrend
      ? flowSupportsTrend ? 1.5 : 1.35
      : flowSupportsTrend ? 1.3 : 1.15;
    exitDirective.reason += flowSupportsTrend ? ' · Flow confirms trend' : '';
  }
  const agent14: CouncilAgentVote = {
    agent: 'Trade Exit Specialist',
    role: 'Trailing · Partial TP · Break-Even',
    vote: 'HOLD',
    confidence: 78,
    weight: 0.06,
    reason: exitDirective.reason
  };

  // ===========================================================================
  // AGENT 15 — SELF-IMPROVEMENT INTELLIGENCE & ADAPTIVE MISTAKE SOLUTIONS
  // ===========================================================================
  let learningAdjustment = 0;
  let learnReason = 'Observing trades (baseline calibration)';
  let slAtrBoost = 1.0;
  const agentWeightMultipliers: Record<string, number> = {};
  const activeSolutions: string[] = [];

  if (learningState && learningState.totalTradesObserved >= 3) {
    const detailedRegime = regime.detailedRegime;
    const macroRegime = regime.regime;

    // 1. Dynamic specialist weight calibration from historical + regime accuracy (0.65x .. 1.35x)
    for (const profile of learningState.agentProfiles || []) {
      if (profile.alignedDecisions < 3) continue;
      const regRow = profile.byRegime?.find(r => r.regime === detailedRegime || r.regime === macroRegime);
      const acc = regRow && regRow.decisions >= 3 ? regRow.accuracy : profile.directionalAccuracy;
      // Map accuracy (30%..80%) -> multiplier (0.65..1.35)
      const mult = Math.max(0.65, Math.min(1.35, 1.0 + ((acc - 52) / 50) * 0.55));
      agentWeightMultipliers[profile.agent] = Number(mult.toFixed(2));
    }

    // 2. Mistake-to-Solution auto-adaptation (fix mistakes instead of blocking entries)
    const relevantMistakes = (learningState.recentMistakes || []).filter(
      m => m.symbol === symbol || m.regime === detailedRegime || m.regime === macroRegime
    );
    const countMistake = (cls: string) => relevantMistakes.filter(m => m.mistakeClass === cls).length;

    const stopHunts = countMistake('SL_TOO_TIGHT_STOP_HUNT');
    if (stopHunts >= 1) {
      slAtrBoost = stopHunts >= 2 ? 1.25 : 1.15;
      activeSolutions.push(`SL buffer +${Math.round((slAtrBoost - 1) * 100)}% ATR (${stopHunts}x stop-hunt fix)`);
    }

    const prematureExits = countMistake('PREMATURE_EXIT');
    if (prematureExits >= 1) {
      exitDirective.recommendedBreakEvenR = Number((exitDirective.recommendedBreakEvenR + 0.2).toFixed(2));
      exitDirective.recommendedTrailingMult = Number((exitDirective.recommendedTrailingMult + 0.25).toFixed(2));
      exitDirective.reason += ` · +0.2R BE & +0.25x trail (${prematureExits}x premature-exit fix)`;
      activeSolutions.push(`Widened BE/Trail (+0.2R / +0.25x ATR)`);
    }

    const whipsaws = countMistake('SIDEWAYS_TECHNICAL_WHIPSAW');
    if (whipsaws >= 1 && (detailedRegime.includes('SIDEWAYS') || macroRegime === 'RANGING')) {
      agentWeightMultipliers['Technical Analyst'] = Math.min(agentWeightMultipliers['Technical Analyst'] ?? 1.0, 0.7);
      agentWeightMultipliers['Liquidity Intelligence'] = Math.max(agentWeightMultipliers['Liquidity Intelligence'] ?? 1.0, 1.25);
      activeSolutions.push(`SIDEWAYS shift: Liquidity 1.25x, Technical 0.70x`);
    }

    const earlySweep = countMistake('EARLY_ENTRY_AFTER_SWEEP');
    if (earlySweep >= 1) {
      agentWeightMultipliers['Price Action Specialist'] = Math.max(agentWeightMultipliers['Price Action Specialist'] ?? 1.0, 1.25);
      activeSolutions.push(`Sweep confirmation: Price Action 1.25x`);
    }

    const counterTrend = countMistake('COUNTER_TREND_CONFLICT');
    if (counterTrend >= 1) {
      agentWeightMultipliers['Market Structure Analyst'] = Math.max(agentWeightMultipliers['Market Structure Analyst'] ?? 1.0, 1.25);
      activeSolutions.push(`Structure alignment: Structure Analyst 1.25x`);
    }

    // 3. Confidence boost for validated symbol/regime winning patterns (keeps entry frequency strong)
    const symbolPattern = (learningState.discoveredPatterns || []).find(
      p => (p.regime === detailedRegime || p.regime === macroRegime) && p.wins >= 2 && p.occurrences > 0 && (p.wins / p.occurrences) >= 0.55
    );
    if (symbolPattern) {
      learningAdjustment = symbolPattern.avgR >= 1.2 ? 6 : 4;
      learnReason = `Validated edge in ${detailedRegime} (${symbolPattern.wins}/${symbolPattern.occurrences} wins, ${symbolPattern.avgR}R)`;
    } else if (activeSolutions.length > 0) {
      learningAdjustment = 1; // Adapted & ready — do not starve entry frequency
      learnReason = `Active AI Solutions (${activeSolutions.length}): ${activeSolutions.slice(0, 2).join(' | ')}`;
    } else {
      learnReason = `${learningState.totalTradesObserved} learned trades · Champion ${learningState.champion.versionId}`;
    }
  }
  const agent15: CouncilAgentVote = {
    agent: 'Self-Improvement Intel',
    role: 'Post-Trade Memory & Calibration',
    vote: 'HOLD',
    confidence: Math.max(45, Math.min(92, 68 + learningAdjustment * 2)),
    weight: 0.06,
    reason: learnReason
  };

  return {
    votes: [agent7, agent8, agent9, agent10, agent11, agent12, agent13, agent14, agent15],
    newsReport,
    correlationPenalty,
    exitDirective,
    learningAdjustment,
    adaptiveAdjustments: {
      slAtrBoost,
      agentWeightMultipliers,
      activeSolutions
    }
  };
}
