import { analyzeBankingIntelligence } from './bankingEngine';
import { analyzeMarketBreadth } from './breadthEngine';
import { calculateIndexContribution } from './contributionEngine';
import { analyzeDerivatives } from './derivativesEngine';
import { fetchIndianEconomicAndNews } from './economicCalendar';
import { analyzeGlobalMarkets } from './globalMarkets';
import { fetchInstitutionalActivity } from './institutionalEngine';
import { buildIndianMarketOverview } from './marketOverview';
import { detectIndianMarketRegime } from './regimeEngine';
import { analyzeSectorRotation } from './sectorRotation';
import { AiIntelligenceAnswer } from './types';

export async function askIndianMarketIntelligenceAgent(question: string): Promise<AiIntelligenceAnswer> {
  const q = question.trim() || 'What is the current state of the Indian market?';
  const now = Date.now();

  const [overview, niftyContrib, bnIntel, breadth, sectors, regime, derivs, fiiDii, global, news] =
    await Promise.all([
      buildIndianMarketOverview(),
      calculateIndexContribution('NIFTY50'),
      analyzeBankingIntelligence(),
      analyzeMarketBreadth(),
      analyzeSectorRotation(),
      detectIndianMarketRegime(),
      analyzeDerivatives('NIFTY').catch(() => null),
      fetchInstitutionalActivity().catch(() => null),
      analyzeGlobalMarkets().catch(() => null),
      fetchIndianEconomicAndNews().catch(() => null)
    ]);

  const nifty = overview.coreIndices.find(i => i.id === 'NIFTY50');
  const bankNifty = overview.coreIndices.find(i => i.id === 'BANKNIFTY');
  const vix = overview.coreIndices.find(i => i.id === 'INDIAVIX');

  const supportingData: AiIntelligenceAnswer['supportingData'] = [
    {
      label: 'NIFTY 50',
      value: `${nifty?.value ?? 'N/A'} (${nifty?.changePercent != null ? `${nifty.changePercent >= 0 ? '+' : ''}${nifty.changePercent}%` : 'N/A'})`,
      source: nifty?.attribution.source || 'UNAVAILABLE'
    },
    {
      label: 'BANK NIFTY',
      value: `${bankNifty?.value ?? 'N/A'} (${bankNifty?.changePercent != null ? `${bankNifty.changePercent >= 0 ? '+' : ''}${bankNifty.changePercent}%` : 'N/A'})`,
      source: bankNifty?.attribution.source || 'UNAVAILABLE'
    },
    {
      label: 'INDIA VIX',
      value: `${vix?.value ?? 'N/A'} (${overview.volatilityCondition.regime})`,
      source: vix?.attribution.source || 'UNAVAILABLE'
    },
    {
      label: 'Market Breadth (NIFTY 50)',
      value: `${breadth.advances} Adv / ${breadth.declines} Dec (${breadth.advancePct}% advancing, A/D ${breadth.advanceDeclineRatio ?? 'N/A'})`,
      source: breadth.attribution.source
    },
    {
      label: 'Index Driver',
      value: `${niftyContrib.driverClassification}: ${niftyContrib.driverExplanation}`,
      source: niftyContrib.attribution.source
    },
    {
      label: 'Leading / Lagging Sectors',
      value: `Leader: ${sectors.strongestToday?.sectorName ?? 'N/A'} (${sectors.strongestToday?.dayChangePct ?? 0}%) | Laggard: ${sectors.weakestToday?.sectorName ?? 'N/A'} (${sectors.weakestToday?.dayChangePct ?? 0}%)`,
      source: sectors.attribution.source
    },
    {
      label: 'Market Regime',
      value: `${regime.primaryRegime} (${regime.confidence}% confidence)`,
      source: regime.attribution.source
    }
  ];

  const missingInformation: string[] = [];
  if (!derivs?.available) {
    missingInformation.push(derivs?.unavailableReason || 'Live NSE Option Chain OI/PCR unavailable.');
  } else {
    supportingData.push({
      label: 'NIFTY Options Positioning',
      value: `PCR ${derivs.pcrOi ?? 'N/A'}, Max Pain ${derivs.maxPainStrike ?? 'N/A'}, ATM IV ${derivs.atmIv ?? 'N/A'}%`,
      source: derivs.attribution.source
    });
  }

  if (!fiiDii?.fiiDiiCash.available) {
    missingInformation.push('Official NSE FII/DII EOD cash flow data unavailable at query time.');
  } else {
    supportingData.push({
      label: `FII/DII Cash (${fiiDii.fiiDiiCash.date || 'Latest'})`,
      value: `FII Net ₹${fiiDii.fiiDiiCash.fiiNetCr ?? 'N/A'} Cr | DII Net ₹${fiiDii.fiiDiiCash.diiNetCr ?? 'N/A'} Cr`,
      source: fiiDii.fiiDiiCash.attribution.source
    });
  }

  const topPos = niftyContrib.topPositive
    .slice(0, 3)
    .map(c => `${c.symbol} (+${c.contributionPercentPoints.toFixed(2)}%pt, ${c.stockChangePercent >= 0 ? '+' : ''}${c.stockChangePercent}%)`)
    .join(', ');
  const topNeg = niftyContrib.topNegative
    .slice(0, 3)
    .map(c => `${c.symbol} (${c.contributionPercentPoints.toFixed(2)}%pt, ${c.stockChangePercent}%)`)
    .join(', ');

  const bnVsNifty =
    bnIntel.relativeStrengthVsNiftyPct != null
      ? bnIntel.relativeStrengthVsNiftyPct > 0.15
        ? `BANK NIFTY is outperforming NIFTY 50 by +${bnIntel.relativeStrengthVsNiftyPct}% (${bnIntel.privateVsPsu.leader} leading).`
        : bnIntel.relativeStrengthVsNiftyPct < -0.15
          ? `BANK NIFTY is underperforming NIFTY 50 by ${bnIntel.relativeStrengthVsNiftyPct}%.`
          : `BANK NIFTY is moving broadly in line with NIFTY 50 (${bnIntel.relativeStrengthVsNiftyPct}% spread).`
      : 'BANK NIFTY relative strength could not be computed.';

  const observation = `NIFTY 50 is at ${nifty?.value ?? 'N/A'} (${nifty?.changePercent != null ? `${nifty.changePercent >= 0 ? '+' : ''}${nifty.changePercent}%` : 'N/A'}) under a ${regime.primaryRegime} regime. ${niftyContrib.driverExplanation}`;

  const reasoning: string[] = [
    `Top positive index contributors: ${topPos || 'None'}. Top negative drags: ${topNeg || 'None'}.`,
    `Market breadth shows ${breadth.advances} advancing vs ${breadth.declines} declining NIFTY 50 stocks (${breadth.advancePct}%). ${breadth.divergenceDetected ? breadth.divergenceExplanation : 'Breadth aligns with index direction.'}`,
    bnVsNifty,
    `Sector rotation: Capital favors ${sectors.strongestToday?.sectorName ?? 'N/A'} while lagging in ${sectors.weakestToday?.sectorName ?? 'N/A'}.`,
    global ? global.summary : 'Global markets snapshot unavailable.',
    news && news.newsItems.length > 0
      ? `Latest macro/market headline: "${news.newsItems[0].title}" (${news.newsItems[0].source}).`
      : 'No live news headlines retrieved.'
  ];

  // Tailor lead observation if user asked a specific question
  const lower = q.toLowerCase();
  let tailoredObservation = observation;
  if (lower.includes('bank')) {
    tailoredObservation = `${bnVsNifty} Banking breadth: ${bnIntel.breadth.advances} adv / ${bnIntel.breadth.declines} dec. Private avg ${bnIntel.privateVsPsu.privateAvgChangePct ?? 'N/A'}% vs PSU avg ${bnIntel.privateVsPsu.psuAvgChangePct ?? 'N/A'}%.`;
  } else if (lower.includes('sector') || lower.includes('capital')) {
    tailoredObservation = `Strongest sector today: ${sectors.strongestToday?.sectorName ?? 'N/A'} (${sectors.strongestToday?.dayChangePct ?? 0}%). Weakest: ${sectors.weakestToday?.sectorName ?? 'N/A'} (${sectors.weakestToday?.dayChangePct ?? 0}%). ${sectors.rotationFlows[0]?.rationale || ''}`;
  } else if (lower.includes('regime')) {
    tailoredObservation = `Overall Indian market regime is ${regime.primaryRegime} (${regime.confidence}% confidence). ${regime.reasons.join(' ')}`;
  }

  const dataSources = Array.from(new Set(supportingData.map(s => s.source).filter(s => s !== 'UNAVAILABLE')));
  const confidenceLevel = Math.max(
    30,
    Math.min(95, regime.confidence - missingInformation.length * 8)
  );

  return {
    question: q,
    observation: tailoredObservation,
    supportingData,
    reasoning,
    confidenceLevel,
    timestamp: now,
    dataSources,
    invalidationCriteria:
      nifty?.changePercent != null && nifty.changePercent >= 0
        ? `Bullish thesis invalidates if NIFTY 50 loses ${breadth.advancePct < 45 ? 'current heavyweight support' : 'intraday VWAP'} or breadth drops below 40% advancing with INDIA VIX spiking above 20.`
        : `Bearish/cautious thesis invalidates if NIFTY 50 reclaims VWAP/20-EMA with >60% advancing breadth and BANK NIFTY outperformance.`,
    missingInformation
  };
}
