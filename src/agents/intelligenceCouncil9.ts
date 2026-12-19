import { MarketIntelligenceCenterSnapshot } from '../intelligence/marketIntelligenceCenter';
import { SharedMarketContext } from '../intelligence/marketContext';
import { OpportunityRankingEngine } from '../engine/opportunityRanker';
import { RiskManager } from '../engine/riskManager';
import { DEFAULT_STRATEGY_SETTINGS, StrategySettings } from '../types';

export interface IntelligenceAgentReport {
  agentNumber: number;
  role: string;
  conclusion: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CAUTION' | 'NO_TRADE';
  confidence: number; // 0-100
  observations: string[];
  evidence: string[];
  challenges: string[];
}

export interface NineAgentAssessment {
  symbol: string;
  generatedAt: number;
  agents: IntelligenceAgentReport[];
  disagreements: string[];
  finalDecision: 'BUY' | 'SELL' | 'NO_TRADE';
  finalConfidence: number;
  summary: string;
}

/**
 * 9-Agent Analytical Intelligence Council:
 * Shares timestamped MarketIntelligenceCenterSnapshot + SharedMarketContext across all 9 roles.
 * Agents explicitly challenge conflicting evidence rather than blindly agreeing.
 */
export class NineAgentIntelligenceCouncil {
  static evaluate(params: {
    symbol: string;
    intel: MarketIntelligenceCenterSnapshot;
    marketCtx: SharedMarketContext | null;
    settings?: Partial<StrategySettings>;
  }): NineAgentAssessment {
    const { symbol, intel, marketCtx } = params;
    const settings = { ...DEFAULT_STRATEGY_SETTINGS, ...params.settings };
    const agents: IntelligenceAgentReport[] = [];
    const disagreements: string[] = [];

    // Agent 1: Global Macro Analyst
    const gScore = intel.global?.globalSentimentScore ?? 0;
    const gAvail = Boolean(intel.global && intel.global.items.some(i => i.price != null));
    const gConc: IntelligenceAgentReport['conclusion'] = !gAvail
      ? 'CAUTION'
      : gScore >= 18
        ? 'BULLISH'
        : gScore <= -18
          ? 'BEARISH'
          : 'NEUTRAL';
    agents.push({
      agentNumber: 1,
      role: 'Global Macro Analyst',
      conclusion: gConc,
      confidence: gAvail ? 76 : 30,
      observations: [
        intel.global?.summary || 'Global markets snapshot unavailable.',
        intel.correlations.summary
      ],
      evidence: intel.correlations.relationships.slice(0, 3).map(r => `${r.title}: ${r.observedState} (${r.status})`),
      challenges: intel.correlations.breakdowns
    });

    // Agent 2: News Intelligence Analyst
    const ni = intel.newsIntel;
    const nConc: IntelligenceAgentReport['conclusion'] = !ni
      ? 'CAUTION'
      : ni.conflictingReportsDetected
        ? 'CAUTION'
        : ni.netBias === 'BULLISH'
          ? 'BULLISH'
          : ni.netBias === 'BEARISH'
            ? 'BEARISH'
            : 'NEUTRAL';
    agents.push({
      agentNumber: 2,
      role: 'News Intelligence Analyst',
      conclusion: nConc,
      confidence: ni && ni.topStories.length > 0 ? Math.min(90, 55 + Math.round(ni.impactScore * 0.35)) : 35,
      observations: [
        ni?.summary || 'No news feed available.',
        ni?.topStories[0] ? `Top story: ${ni.topStories[0].title} [${ni.topStories[0].verificationStatus}]` : 'No high-impact headlines.'
      ],
      evidence: (ni?.topStories || []).slice(0, 3).map(s => `${s.source}: ${s.potentialMarketImpact} (${s.expectedImpactDuration})`),
      challenges: ni?.conflictSummary ? [ni.conflictSummary] : []
    });

    // Agent 3: Institutional Flow Analyst (FII/DII + Derivatives)
    const fiiNet = intel.institutional?.fiiDiiCash.available ? intel.institutional.fiiDiiCash.fiiNetCr : null;
    const diiNet = intel.institutional?.fiiDiiCash.available ? intel.institutional.fiiDiiCash.diiNetCr : null;
    const deriv = intel.derivatives.nifty;
    const flowBiasScore =
      (fiiNet ?? 0) * 0.02 +
      (diiNet ?? 0) * 0.015 +
      (deriv?.available && deriv.pcrOi != null ? (deriv.pcrOi > 1.1 ? 15 : deriv.pcrOi < 0.75 ? -15 : 0) : 0);
    const flowAvail = fiiNet !== null || Boolean(deriv?.available);
    const instConc: IntelligenceAgentReport['conclusion'] = !flowAvail
      ? 'CAUTION'
      : flowBiasScore >= 12
        ? 'BULLISH'
        : flowBiasScore <= -12
          ? 'BEARISH'
          : 'NEUTRAL';
    agents.push({
      agentNumber: 3,
      role: 'Institutional Flow Analyst',
      conclusion: instConc,
      confidence: flowAvail ? 74 : 28,
      observations: [
        fiiNet !== null
          ? `FII Net ₹${fiiNet} Cr | DII Net ₹${diiNet} Cr (${intel.institutional?.fiiDiiCash.date || 'Latest EOD'})`
          : 'NSE FII/DII cash feed unavailable — confidence reduced.',
        deriv?.available
          ? `NIFTY PCR ${deriv.pcrOi ?? 'N/A'}, Max Pain ${deriv.maxPainStrike ?? 'N/A'}, Dominant Flow: ${deriv.positioningFlows?.dominantFlow ?? 'N/A'}`
          : deriv?.unavailableReason || 'Option chain feed unavailable.'
      ],
      evidence: [
        `Bulk/Block deals tracked: ${intel.institutional?.largeDeals.length ?? 0}`,
        deriv?.positioningFlows?.oiContextNote || 'OI evaluated only with volume and price context.'
      ],
      challenges: fiiNet !== null && diiNet !== null && fiiNet * diiNet < 0
        ? [`FII (₹${fiiNet} Cr) and DII (₹${diiNet} Cr) are diverging.`]
        : []
    });

    // Agent 4: Sector Rotation Analyst
    const leader = intel.sectors?.strongestToday;
    const laggard = intel.sectors?.weakestToday;
    const secConc: IntelligenceAgentReport['conclusion'] = !leader
      ? 'NEUTRAL'
      : (leader.dayChangePct ?? 0) >= 0.6 && (intel.breadth?.advancePct ?? 50) >= 52
        ? 'BULLISH'
        : (laggard?.dayChangePct ?? 0) <= -0.8 && (intel.breadth?.advancePct ?? 50) <= 48
          ? 'BEARISH'
          : 'NEUTRAL';
    agents.push({
      agentNumber: 4,
      role: 'Sector Rotation Analyst',
      conclusion: secConc,
      confidence: leader ? 72 : 35,
      observations: [
        leader
          ? `Leading: ${leader.sectorName} (${leader.dayChangePct}%) | Lagging: ${laggard?.sectorName ?? 'N/A'} (${laggard?.dayChangePct ?? 'N/A'}%)`
          : 'Sector rotation data unavailable.',
        `Market breadth: ${intel.breadth?.advancePct ?? 'N/A'}% advancing`
      ],
      evidence: (intel.sectors?.rotationFlows || []).slice(0, 2).map(f => f.rationale),
      challenges: intel.breadth?.divergenceDetected ? [intel.breadth.divergenceExplanation] : []
    });

    // Agent 5: Market Structure Analyst
    const structBias = marketCtx?.structure.bias;
    const regimeTag = intel.regime.primaryRegime;
    const structConc: IntelligenceAgentReport['conclusion'] =
      structBias === 'BULLISH'
        ? 'BULLISH'
        : structBias === 'BEARISH'
          ? 'BEARISH'
          : regimeTag === 'STRONG_BULLISH'
            ? 'BULLISH'
            : regimeTag === 'STRONG_BEARISH'
              ? 'BEARISH'
              : 'NEUTRAL';
    agents.push({
      agentNumber: 5,
      role: 'Market Structure Analyst',
      conclusion: structConc,
      confidence: intel.regime.confidence,
      observations: [
        `Unified Regime: ${regimeTag} (${intel.regime.activeTags.join(', ')})`,
        marketCtx
          ? `${symbol} Structure: ${marketCtx.structure.bias} (${marketCtx.structure.event}) | Sweep: ${marketCtx.sweeps.bullishReactionConfirmed ? 'Bullish SSL' : marketCtx.sweeps.bearishReactionConfirmed ? 'Bearish BSL' : 'None'}`
          : 'Awaiting symbol OHLC structure context.'
      ],
      evidence: intel.regime.evidence.slice(0, 3),
      challenges: marketCtx && marketCtx.regime.detailedRegime === 'SIDEWAYS' && (regimeTag === 'STRONG_BULLISH' || regimeTag === 'STRONG_BEARISH')
        ? [`Symbol ${symbol} local structure is sideways while macro regime trends.`]
        : []
    });

    // Agent 6: Technical Analyst
    let techConc: IntelligenceAgentReport['conclusion'] = 'NEUTRAL';
    const techObs: string[] = [];
    const techEv: string[] = [];
    if (marketCtx) {
      const bullEma = marketCtx.ema9 > marketCtx.ema20 && marketCtx.current.close > marketCtx.vwap;
      const bearEma = marketCtx.ema9 < marketCtx.ema20 && marketCtx.current.close < marketCtx.vwap;
      techConc = bullEma ? 'BULLISH' : bearEma ? 'BEARISH' : 'NEUTRAL';
      techObs.push(
        `Price ${marketCtx.current.close.toFixed(2)} vs VWAP ${marketCtx.vwap.toFixed(2)} | EMA9/20/50: ${marketCtx.ema9.toFixed(2)}/${marketCtx.ema20.toFixed(2)}/${marketCtx.ema50.toFixed(2)}`
      );
      techEv.push(`RSI ${marketCtx.rsi.toFixed(1)} | ADX ${marketCtx.adx.toFixed(1)} | RVOL ${marketCtx.rvol.toFixed(2)}x`);
    } else {
      techObs.push('Symbol technical series not provided.');
    }
    agents.push({
      agentNumber: 6,
      role: 'Technical Analyst',
      conclusion: techConc,
      confidence: marketCtx ? (marketCtx.rvol >= 1.15 ? 78 : 65) : 30,
      observations: techObs,
      evidence: techEv,
      challenges: marketCtx && marketCtx.hasVolFeed && marketCtx.rvol < 0.8
        ? [`Low relative volume (${marketCtx.rvol.toFixed(2)}x) weakens breakout reliability.`]
        : []
    });

    // Agent 7: Trade Discovery Analyst
    let topOpp = null;
    if (marketCtx) {
      const opps = OpportunityRankingEngine.evaluateAllFamilies({
        symbol,
        ctx: marketCtx,
        settings,
        newsReport: ni
      }).filter(o => o.passed);
      topOpp = opps[0] || null;
    }
    const discConc: IntelligenceAgentReport['conclusion'] = topOpp
      ? topOpp.side === 'BUY'
        ? 'BULLISH'
        : 'BEARISH'
      : 'NO_TRADE';
    agents.push({
      agentNumber: 7,
      role: 'Trade Discovery Analyst',
      conclusion: discConc,
      confidence: topOpp ? topOpp.confidenceScore : 50,
      observations: [
        topOpp
          ? `Discovered ${topOpp.family} ${topOpp.side} (Score ${topOpp.confidenceScore}/100, R:R 1:${topOpp.riskRewardRatio.toFixed(2)})`
          : `No confirmed multi-factor entry on ${symbol}; NO_TRADE preferred over forced setups.`
      ],
      evidence: topOpp ? topOpp.supportingReasons : ['Waiting for aligned structure, VWAP, and volume confirmation.'],
      challenges: topOpp ? topOpp.opposingReasons : []
    });

    // Agent 8: Risk Management Analyst (Independent Gatekeeper)
    const vix = intel.indiaOverview?.volatilityCondition.indiaVix ?? null;
    const riskManager = new RiskManager(settings, settings.initialBalance);
    let riskPassed = true;
    const riskChallenges: string[] = [...intel.dataQuality.warnings];
    if (topOpp) {
      const evalRes = riskManager.evaluateEntry({
        symbol,
        side: topOpp.side === 'BUY' ? 'LONG' : 'SHORT',
        entryPrice: topOpp.entryPrice,
        stopLoss: topOpp.stopLoss,
        takeProfit: topOpp.takeProfit,
        currentEquity: settings.initialBalance,
        openPositions: []
      });
      riskPassed = evalRes.allowed;
      if (!evalRes.allowed) riskChallenges.push(...evalRes.reasons);
    }
    if (intel.regime.primaryRegime === 'EVENT_DRIVEN_MARKET') {
      riskChallenges.push('Event-driven regime: tighten position sizing or stand aside.');
    }
    if (vix != null && vix >= 22) {
      riskChallenges.push(`High India VIX (${vix.toFixed(2)}): elevated gap/stop-hunt risk.`);
    }

    agents.push({
      agentNumber: 8,
      role: 'Risk Management Analyst',
      conclusion: !topOpp || !riskPassed || intel.dataQuality.overallScore < 35 ? 'NO_TRADE' : riskChallenges.length > 0 ? 'CAUTION' : topOpp.side === 'BUY' ? 'BULLISH' : 'BEARISH',
      confidence: 88,
      observations: [
        `Data Quality Score: ${intel.dataQuality.overallScore}/100 | Missing feeds: ${intel.dataQuality.missingFeeds.length}`,
        topOpp ? `Proposed SL ${topOpp.stopLoss.toFixed(2)}, TP ${topOpp.takeProfit.toFixed(2)}, R:R 1:${topOpp.riskRewardRatio.toFixed(2)}` : 'No active trade risk exposure.'
      ],
      evidence: [`Max risk/trade ${settings.riskPerTradePercent}%, min R:R 1:${settings.minRiskRewardRatio ?? 2.0}`],
      challenges: riskChallenges
    });

    // Detect explicit cross-agent disagreements
    const bullCount = agents.filter(a => a.conclusion === 'BULLISH').length;
    const bearCount = agents.filter(a => a.conclusion === 'BEARISH').length;
    if (bullCount > 0 && bearCount > 0) {
      const bullRoles = agents.filter(a => a.conclusion === 'BULLISH').map(a => a.role).join(', ');
      const bearRoles = agents.filter(a => a.conclusion === 'BEARISH').map(a => a.role).join(', ');
      disagreements.push(`Directional Conflict: [${bullRoles}] BULLISH vs [${bearRoles}] BEARISH.`);
    }
    if (techConc !== 'NEUTRAL' && gConc !== 'NEUTRAL' && gConc !== 'CAUTION' && techConc !== gConc) {
      disagreements.push(`Technical Analyst (${techConc}) disagrees with Global Macro Analyst (${gConc}).`);
    }
    for (const a of agents) {
      if (a.challenges.length > 0 && (bullCount > 0 || bearCount > 0)) {
        disagreements.push(`${a.role} challenge: ${a.challenges[0]}`);
      }
    }
    if (topOpp && riskChallenges.length > 0) {
      disagreements.push(`Risk Management Analyst challenged setup: ${riskChallenges[0]}`);
    }

    // Agent 9: Final Decision Agent
    let finalDecision: NineAgentAssessment['finalDecision'] = 'NO_TRADE';
    if (
      topOpp &&
      riskPassed &&
      intel.dataQuality.overallScore >= 40 &&
      intel.regime.primaryRegime !== 'EVENT_DRIVEN_MARKET'
    ) {
      const aligned = agents.slice(0, 6).filter(a => a.conclusion === (topOpp.side === 'BUY' ? 'BULLISH' : 'BEARISH')).length;
      const opposed = agents.slice(0, 6).filter(a => a.conclusion === (topOpp.side === 'BUY' ? 'BEARISH' : 'BULLISH')).length;
      if (aligned >= 2 && aligned > opposed) {
        finalDecision = topOpp.side;
      } else {
        disagreements.push(`Final Decision Agent vetoed ${topOpp.side}: insufficient cross-intelligence consensus (${aligned} aligned vs ${opposed} opposed).`);
      }
    }

    const finalConfidence = Math.max(
      20,
      Math.min(
        92,
        Math.round(
          (topOpp?.confidenceScore ?? 50) * 0.55 +
            intel.dataQuality.overallScore * 0.3 +
            (finalDecision === 'NO_TRADE' ? 10 : 15) -
            disagreements.length * 8
        )
      )
    );

    agents.push({
      agentNumber: 9,
      role: 'Final Decision Agent',
      conclusion: finalDecision === 'BUY' ? 'BULLISH' : finalDecision === 'SELL' ? 'BEARISH' : 'NO_TRADE',
      confidence: finalConfidence,
      observations: [
        finalDecision === 'NO_TRADE'
          ? `Final Decision: NO TRADE on ${symbol}. Protecting capital until macro, structure, and risk align.`
          : `Final Decision: ${finalDecision} on ${symbol} via ${topOpp?.family} (Confidence ${finalConfidence}/100).`
      ],
      evidence: [
        `Consensus: ${bullCount} Bullish / ${bearCount} Bearish / ${agents.length - 1 - bullCount - bearCount} Neutral-Caution`,
        `Active Regime: ${intel.regime.primaryRegime}`
      ],
      challenges: disagreements
    });

    return {
      symbol,
      generatedAt: Date.now(),
      agents,
      disagreements,
      finalDecision,
      finalConfidence,
      summary:
        finalDecision === 'NO_TRADE'
          ? `9-Agent Council: NO TRADE (${disagreements[0] || 'Insufficient edge/confluence'})`
          : `9-Agent Council: ${finalDecision} ${symbol} (Confidence ${finalConfidence}/100, Regime ${intel.regime.primaryRegime})`
    };
  }
}
