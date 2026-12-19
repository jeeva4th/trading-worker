import { getMarketSessionStatus } from '../intelligence/marketRegime';
import { analyzeBankingIntelligence } from './bankingEngine';
import { analyzeMarketBreadth } from './breadthEngine';
import { calculateIndexContribution } from './contributionEngine';
import { analyzeDerivatives } from './derivativesEngine';
import { fetchIndianEconomicAndNews } from './economicCalendar';
import { buildIndianMarketOverview } from './marketOverview';
import { detectIndianMarketRegime } from './regimeEngine';
import { analyzeSectorRotation } from './sectorRotation';
import { niftyIntelligenceSynthesizer } from './niftyWorkers';
import { evaluateNiftySignalConfirmation, SignalConfirmationRequest } from './signalConfirmation';
import { AgentIntelligenceContext, ConfirmationAssessment } from './types';

let cachedContext: { expiresAt: number; data: AgentIntelligenceContext } | null = null;

export async function getAgentIndianIntelligenceContext(forceRefresh = false): Promise<AgentIntelligenceContext> {
  if (!forceRefresh && cachedContext && cachedContext.expiresAt > Date.now()) {
    return cachedContext.data;
  }

  const session = getMarketSessionStatus('NIFTY50');
  const [overview, contrib, bn, breadth, sectors, regime, derivs, news] = await Promise.all([
    buildIndianMarketOverview().catch(() => null),
    calculateIndexContribution('NIFTY50').catch(() => null),
    analyzeBankingIntelligence().catch(() => null),
    analyzeMarketBreadth().catch(() => null),
    analyzeSectorRotation().catch(() => null),
    detectIndianMarketRegime().catch(() => null),
    analyzeDerivatives('NIFTY').catch(() => null),
    fetchIndianEconomicAndNews().catch(() => null)
  ]);

  const nifty = overview?.coreIndices.find(i => i.id === 'NIFTY50');
  const bankNifty = overview?.coreIndices.find(i => i.id === 'BANKNIFTY');
  const vix = overview?.coreIndices.find(i => i.id === 'INDIAVIX')?.value ?? null;

  const niftyTrend: AgentIntelligenceContext['niftyTrend'] =
    (nifty?.changePercent ?? 0) > 0.2 ? 'BULLISH' : (nifty?.changePercent ?? 0) < -0.2 ? 'BEARISH' : 'NEUTRAL';

  const bankNiftyConfirmation =
    niftyTrend === 'NEUTRAL'
      ? false
      : niftyTrend === 'BULLISH'
        ? (bankNifty?.changePercent ?? 0) > 0.15
        : (bankNifty?.changePercent ?? 0) < -0.15;

  const bankSector = sectors?.sectors.find(s => s.indexId === 'BANKNIFTY');
  const itSector = sectors?.sectors.find(s => s.indexId === 'NIFTYIT');

  const bankingStrength: AgentIntelligenceContext['bankingStrength'] =
    (bankSector?.momentumScore ?? 0) >= 15 ? 'STRONG' : (bankSector?.momentumScore ?? 0) <= -15 ? 'WEAK' : 'NEUTRAL';
  const itStrength: AgentIntelligenceContext['itStrength'] =
    (itSector?.momentumScore ?? 0) >= 15 ? 'STRONG' : (itSector?.momentumScore ?? 0) <= -15 ? 'WEAK' : 'NEUTRAL';

  const riskWarnings: string[] = [];
  if (vix != null && vix >= 20) riskWarnings.push(`Elevated INDIA VIX (${vix.toFixed(2)})`);
  if (breadth?.divergenceDetected) riskWarnings.push(breadth.divergenceExplanation);
  if (!session.isOpen) riskWarnings.push(`NSE/BSE session closed: ${session.reason}`);
  const staleDataBlocked = Boolean(nifty?.attribution.isStale);
  if (staleDataBlocked) riskWarnings.push('Stale market data detected; intelligence confidence reduced.');

  const highImpactNews = (news?.newsItems || [])
    .filter(n => n.impactLevel === 'HIGH')
    .slice(0, 5)
    .map(n => n.title);

  const dataConfidence = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        ((nifty?.attribution.confidence ?? 50) +
          (regime?.confidence ?? 50) +
          (breadth?.attribution.confidence ?? 50)) /
          3
      )
    )
  );

  const ctx: AgentIntelligenceContext = {
    generatedAt: Date.now(),
    marketSessionOpen: session.isOpen,
    sessionReason: session.reason,
    niftyTrend,
    bankNiftyConfirmation,
    topContributors: (contrib?.allContributors || []).slice(0, 10),
    bankingStrength,
    itStrength,
    breadth: {
      advanceDeclineRatio: breadth?.advanceDeclineRatio ?? null,
      advancePct: breadth?.advancePct ?? 50,
      divergenceDetected: breadth?.divergenceDetected ?? false
    },
    indiaVix: vix,
    derivativesSummary: {
      available: Boolean(derivs?.available),
      pcrOi: derivs?.pcrOi ?? null,
      maxPain: derivs?.maxPainStrike ?? null,
      futuresBuildup: derivs?.futures.buildupState || 'UNAVAILABLE'
    },
    regime: regime?.primaryRegime || 'SIDEWAYS_CONSOLIDATION',
    regimeConfidence: regime?.confidence ?? 50,
    relevantNewsCount: news?.newsItems.length ?? 0,
    highImpactNews,
    dataConfidence,
    riskWarnings,
    staleDataBlocked
  };

  cachedContext = { expiresAt: Date.now() + 60_000, data: ctx };
  return ctx;
}

export async function getNiftySignalConfirmation(
  request: SignalConfirmationRequest,
  forceRefresh = false
): Promise<ConfirmationAssessment> {
  const snapshot = await niftyIntelligenceSynthesizer.synthesize(forceRefresh, false);
  return evaluateNiftySignalConfirmation(snapshot, request);
}
