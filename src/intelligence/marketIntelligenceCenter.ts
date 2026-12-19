import { analyzeDerivatives } from '../india/derivativesEngine';
import { analyzeGlobalMarkets } from '../india/globalMarkets';
import { fetchInstitutionalActivity } from '../india/institutionalEngine';
import { buildIndianMarketOverview, IndianMarketOverviewReport } from '../india/marketOverview';
import { analyzeMarketBreadth } from '../india/breadthEngine';
import { calculateIndexContribution } from '../india/contributionEngine';
import { analyzeSectorRotation } from '../india/sectorRotation';
import { detectIndianMarketRegime } from '../india/regimeEngine';
import {
  DataFreshness,
  DerivativesIntelligenceReport,
  GlobalMarketsReport,
  InstitutionalActivityReport,
  MarketBreadthReport,
  SectorRotationReport
} from '../india/types';
import { EconomicNewsEngine, MacroNewsSnapshot } from '../news/economicNewsEngine';
import { NewsIntelligenceAnalyzer, NewsIntelligenceReport } from '../news/newsIntelligence';
import { MarketCorrelationEngine, MarketCorrelationReport } from './correlationEngine';
import { IntelligenceMemoryStore, sharedIntelligenceMemory } from './intelligenceMemory';
import { StrategyId } from '../types';

export type UnifiedRegimeClass =
  | 'STRONG_BULLISH'
  | 'WEAK_BULLISH'
  | 'STRONG_BEARISH'
  | 'WEAK_BEARISH'
  | 'SIDEWAYS'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'TRENDING'
  | 'MEAN_REVERSION'
  | 'BREAKOUT_ENVIRONMENT'
  | 'BREAKDOWN_ENVIRONMENT'
  | 'EVENT_DRIVEN_MARKET';

export interface FeedHealthEntry {
  name: string;
  source: string;
  freshness: DataFreshness;
  isStale: boolean;
  available: boolean;
  confidence: number;
  note?: string;
}

export interface UnifiedRegimeAssessment {
  primaryRegime: UnifiedRegimeClass;
  activeTags: UnifiedRegimeClass[];
  confidence: number;
  recommendedStrategies: StrategyId[];
  avoidStrategies: string[];
  evidence: string[];
}

export interface MarketSentimentState {
  label: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNCERTAIN';
  score: number; // -100 to +100
  drivers: string[];
}

export interface MarketIntelligenceCenterSnapshot {
  generatedAt: number;
  global: GlobalMarketsReport | null;
  indiaOverview: IndianMarketOverviewReport | null;
  breadth: MarketBreadthReport | null;
  sectors: SectorRotationReport | null;
  institutional: InstitutionalActivityReport | null;
  derivatives: {
    nifty: DerivativesIntelligenceReport | null;
    bankNifty: DerivativesIntelligenceReport | null;
    sensex: DerivativesIntelligenceReport | null;
  };
  newsMacro: MacroNewsSnapshot | null;
  newsIntel: NewsIntelligenceReport | null;
  correlations: MarketCorrelationReport;
  regime: UnifiedRegimeAssessment;
  sentiment: MarketSentimentState;
  dataQuality: {
    overallScore: number; // 0-100
    feeds: FeedHealthEntry[];
    staleFeeds: string[];
    missingFeeds: string[];
    warnings: string[];
  };
  memorySummary: ReturnType<IntelligenceMemoryStore['getSummary']>;
}

const newsEngine = new EconomicNewsEngine();
let cachedCenter: { expiresAt: number; data: MarketIntelligenceCenterSnapshot } | null = null;
let inflightCenter: Promise<MarketIntelligenceCenterSnapshot> | null = null;

function classifyUnifiedRegime(params: {
  indiaOverview: IndianMarketOverviewReport | null;
  indiaRegimeRaw: Awaited<ReturnType<typeof detectIndianMarketRegime>> | null;
  breadth: MarketBreadthReport | null;
  newsIntel: NewsIntelligenceReport | null;
  correlations: MarketCorrelationReport;
}): UnifiedRegimeAssessment {
  const { indiaOverview, indiaRegimeRaw, breadth, newsIntel, correlations } = params;
  const tags: UnifiedRegimeClass[] = [];
  const evidence: string[] = [];

  const vix = indiaOverview?.volatilityCondition.indiaVix ?? null;
  const advPct = breadth?.advancePct ?? 50;
  const niftyChg = indiaOverview?.coreIndices.find(i => i.id === 'NIFTY50')?.changePercent ?? 0;
  const rawPrimary = indiaRegimeRaw?.primaryRegime ?? 'SIDEWAYS_CONSOLIDATION';
  const rawFlags = indiaRegimeRaw?.secondaryFlags ?? [];

  if (newsIntel && newsIntel.impactScore >= 60 && newsIntel.conflictingReportsDetected) {
    tags.push('EVENT_DRIVEN_MARKET');
    evidence.push(`High-impact conflicting news (${newsIntel.impactScore}/100) driving event risk.`);
  } else if (newsIntel && newsIntel.impactScore >= 68) {
    tags.push('EVENT_DRIVEN_MARKET');
    evidence.push(`High-impact macro/regulatory catalyst (${newsIntel.impactScore}/100).`);
  }

  if (vix != null && vix >= 20) {
    tags.push('HIGH_VOLATILITY');
    evidence.push(`India VIX elevated at ${vix.toFixed(2)} (>= 20).`);
  } else if (vix != null && vix <= 13) {
    tags.push('LOW_VOLATILITY');
    evidence.push(`India VIX compressed at ${vix.toFixed(2)} (<= 13).`);
  }

  if (rawFlags.includes('BREAKOUT_ENVIRONMENT') || (niftyChg > 0.7 && advPct >= 62)) {
    tags.push('BREAKOUT_ENVIRONMENT');
    evidence.push(`Upside expansion: NIFTY ${niftyChg >= 0 ? '+' : ''}${niftyChg}% with ${advPct}% advancing breadth.`);
  } else if (niftyChg < -0.7 && advPct <= 38) {
    tags.push('BREAKDOWN_ENVIRONMENT');
    evidence.push(`Downside breakdown: NIFTY ${niftyChg}% with ${advPct}% advancing breadth.`);
  }

  let primaryRegime: UnifiedRegimeClass = 'SIDEWAYS';
  if (tags.includes('EVENT_DRIVEN_MARKET')) {
    primaryRegime = 'EVENT_DRIVEN_MARKET';
  } else if (rawPrimary === 'STRONG_BULLISH_TREND') {
    primaryRegime = 'STRONG_BULLISH';
    tags.push('STRONG_BULLISH', 'TRENDING');
  } else if (rawPrimary === 'WEAK_BULLISH_TREND') {
    primaryRegime = 'WEAK_BULLISH';
    tags.push('WEAK_BULLISH');
  } else if (rawPrimary === 'STRONG_BEARISH_TREND') {
    primaryRegime = 'STRONG_BEARISH';
    tags.push('STRONG_BEARISH', 'TRENDING');
  } else if (rawPrimary === 'WEAK_BEARISH_TREND') {
    primaryRegime = 'WEAK_BEARISH';
    tags.push('WEAK_BEARISH');
  } else if (rawPrimary === 'HIGH_VOLATILITY_ENVIRONMENT') {
    primaryRegime = 'HIGH_VOLATILITY';
  } else {
    primaryRegime = 'SIDEWAYS';
    tags.push('SIDEWAYS', 'MEAN_REVERSION');
  }

  if (tags.includes('BREAKOUT_ENVIRONMENT') && primaryRegime === 'SIDEWAYS') {
    primaryRegime = 'BREAKOUT_ENVIRONMENT';
  } else if (tags.includes('BREAKDOWN_ENVIRONMENT') && primaryRegime === 'SIDEWAYS') {
    primaryRegime = 'BREAKDOWN_ENVIRONMENT';
  }

  for (const r of indiaRegimeRaw?.reasons || []) {
    evidence.push(r);
  }
  if (correlations.breakdowns.length > 0) {
    evidence.push(correlations.breakdowns[0]);
  }

  // Regime -> Strategy Activation Mapping
  let recommendedStrategies: StrategyId[] = ['multi_agent_council', 'ema_vwap_liquidity'];
  let avoidStrategies: string[] = [];

  if (primaryRegime === 'EVENT_DRIVEN_MARKET' || primaryRegime === 'HIGH_VOLATILITY') {
    recommendedStrategies = ['multi_agent_council', 'ema_vwap_liquidity', 'keltner_squeeze'];
    avoidStrategies = ['Uncapped range fades', 'Tight-stop scalping during event spikes'];
  } else if (primaryRegime === 'STRONG_BULLISH' || primaryRegime === 'STRONG_BEARISH' || tags.includes('TRENDING')) {
    recommendedStrategies = ['dual_momentum', 'turtle_donchian', 'alpha_quant', 'connors_rsi2', 'multi_agent_council'];
    avoidStrategies = ['Counter-trend mean reversion against 200 EMA'];
  } else if (primaryRegime === 'BREAKOUT_ENVIRONMENT' || primaryRegime === 'BREAKDOWN_ENVIRONMENT') {
    recommendedStrategies = ['keltner_squeeze', 'dual_thrust', 'orb_vwap', 'turtle_donchian'];
    avoidStrategies = ['Fade breakouts without liquidity sweep confirmation'];
  } else {
    recommendedStrategies = ['reversion', 'ema_vwap_liquidity', 'smc_confluence', 'multi_agent_council'];
    avoidStrategies = ['Late momentum breakout chasing in sideways chop'];
  }

  return {
    primaryRegime,
    activeTags: Array.from(new Set(tags)),
    confidence: indiaRegimeRaw?.confidence ?? 55,
    recommendedStrategies,
    avoidStrategies,
    evidence: evidence.slice(0, 8)
  };
}

/**
 * Collects, validates, and caches the full Market Intelligence Center snapshot.
 * Shared across all agents and dashboard panels. Never fabricates missing data.
 */
export async function buildMarketIntelligenceCenterSnapshot(
  forceRefresh = false,
  memory: IntelligenceMemoryStore = sharedIntelligenceMemory
): Promise<MarketIntelligenceCenterSnapshot> {
  if (!forceRefresh && cachedCenter && cachedCenter.expiresAt > Date.now()) {
    return cachedCenter.data;
  }
  if (!forceRefresh && inflightCenter) {
    return inflightCenter;
  }

  const run = (async () => {
    const [
      global,
      indiaOverview,
      breadth,
      sectors,
      institutional,
      niftyDeriv,
      bnDeriv,
      sensexDeriv,
      indiaRegimeRaw,
      contrib,
      newsMacro
    ] = await Promise.all([
      analyzeGlobalMarkets().catch(() => null),
      buildIndianMarketOverview().catch(() => null),
      analyzeMarketBreadth().catch(() => null),
      analyzeSectorRotation().catch(() => null),
      fetchInstitutionalActivity().catch(() => null),
      analyzeDerivatives('NIFTY').catch(() => null),
      analyzeDerivatives('BANKNIFTY').catch(() => null),
      analyzeDerivatives('SENSEX').catch(() => null),
      detectIndianMarketRegime().catch(() => null),
      calculateIndexContribution('NIFTY50').catch(() => null),
      newsEngine.getMacroSnapshot(forceRefresh).catch(() => null)
    ]);

    const niftyQuote = indiaOverview?.coreIndices.find(i => i.id === 'NIFTY50');
    const niftyChgPct = niftyQuote?.changePercent ?? 0;
    const newsIntel = NewsIntelligenceAnalyzer.analyze('NIFTY50', newsMacro, niftyChgPct);

    // Attach real IV percentile from persistent IntelligenceMemory (null if < 5 observations)
    for (const d of [niftyDeriv, bnDeriv, sensexDeriv]) {
      if (d?.available && d.atmIv != null) {
        memory.recordIvObservation(d.symbol, d.atmIv);
        d.ivPercentile = memory.computeIvPercentileAsOf(d.symbol, d.atmIv);
      }
    }

    const correlations = MarketCorrelationEngine.analyze({
      global,
      overview: indiaOverview,
      sectors,
      breadth,
      institutional,
      topStocks: contrib?.topPositive?.map(c => ({
        symbol: c.symbol,
        changePercent: c.stockChangePercent,
        contributionPercentPoints: c.contributionPercentPoints
      }))
    });

    const regime = classifyUnifiedRegime({
      indiaOverview,
      indiaRegimeRaw,
      breadth,
      newsIntel,
      correlations
    });

    // Data quality & reliability audit
    const feeds: FeedHealthEntry[] = [
      {
        name: 'Global Markets',
        source: global?.attribution.source ?? 'UNAVAILABLE',
        freshness: global?.attribution.freshness ?? 'UNAVAILABLE',
        isStale: Boolean(global?.attribution.isStale),
        available: Boolean(global && global.items.some(i => i.price != null)),
        confidence: global?.attribution.confidence ?? 0
      },
      {
        name: 'Indian Indices & Breadth',
        source: indiaOverview?.attribution.source ?? 'UNAVAILABLE',
        freshness: indiaOverview?.attribution.freshness ?? 'UNAVAILABLE',
        isStale: Boolean(indiaOverview?.attribution.isStale),
        available: Boolean(indiaOverview && indiaOverview.coreIndices.some(i => i.value != null)),
        confidence: indiaOverview?.attribution.confidence ?? 0
      },
      {
        name: 'FII/DII Institutional Flow',
        source: institutional?.fiiDiiCash.attribution.source ?? 'UNAVAILABLE',
        freshness: institutional?.fiiDiiCash.attribution.freshness ?? 'UNAVAILABLE',
        isStale: Boolean(institutional?.fiiDiiCash.attribution.isStale),
        available: Boolean(institutional?.fiiDiiCash.available),
        confidence: institutional?.fiiDiiCash.attribution.confidence ?? 0,
        note: institutional?.missingDataNotes?.[0]
      },
      {
        name: 'NIFTY Option Chain',
        source: niftyDeriv?.attribution.source ?? 'UNAVAILABLE',
        freshness: niftyDeriv?.attribution.freshness ?? 'UNAVAILABLE',
        isStale: Boolean(niftyDeriv?.attribution.isStale),
        available: Boolean(niftyDeriv?.available),
        confidence: niftyDeriv?.attribution.confidence ?? 0,
        note: niftyDeriv?.unavailableReason
      },
      {
        name: 'Macro & India News RSS',
        source: newsMacro ? 'RSS_OFFICIAL' : 'UNAVAILABLE',
        freshness: newsMacro ? 'REALTIME' : 'UNAVAILABLE',
        isStale: false,
        available: Boolean(newsMacro && newsMacro.headlines.length > 0),
        confidence: newsMacro && newsMacro.headlines.length > 0 ? 85 : 0
      }
    ];

    const staleFeeds = feeds.filter(f => f.isStale).map(f => f.name);
    const missingFeeds = feeds.filter(f => !f.available).map(f => f.name);
    const warnings: string[] = [];
    if (missingFeeds.length > 0) {
      warnings.push(`Unavailable feeds (never fabricated): ${missingFeeds.join(', ')}. Confidence reduced accordingly.`);
    }
    if (staleFeeds.length > 0) {
      warnings.push(`Stale feeds detected: ${staleFeeds.join(', ')}.`);
    }
    if (newsIntel.conflictingReportsDetected && newsIntel.conflictSummary) {
      warnings.push(newsIntel.conflictSummary);
    }

    const overallScore = Math.max(
      0,
      Math.min(
        100,
        Math.round(feeds.reduce((s, f) => s + (f.available ? f.confidence : 0), 0) / feeds.length)
      )
    );

    // Market Sentiment classification (Bullish / Bearish / Neutral / Uncertain)
    const globalScore = global?.globalSentimentScore ?? 0;
    const breadthScore = breadth ? (breadth.advancePct - 50) * 1.5 : 0;
    const newsScore = newsIntel.netBias === 'BULLISH' ? newsIntel.impactScore * 0.4 : newsIntel.netBias === 'BEARISH' ? -newsIntel.impactScore * 0.4 : 0;
    const sentimentScore = Math.max(-100, Math.min(100, Math.round(globalScore * 0.35 + breadthScore * 0.45 + newsScore * 0.2)));
    const uncertain =
      overallScore < 45 ||
      correlations.breakdowns.length >= 2 ||
      Boolean(newsIntel.conflictingReportsDetected) ||
      (indiaOverview?.volatilityCondition.indiaVix ?? 0) >= 22;

    const sentimentLabel: MarketSentimentState['label'] = uncertain
      ? 'UNCERTAIN'
      : sentimentScore >= 18
        ? 'BULLISH'
        : sentimentScore <= -18
          ? 'BEARISH'
          : 'NEUTRAL';

    const sentimentDrivers = [
      `Global score: ${globalScore}`,
      `NIFTY50 Breadth: ${breadth?.advancePct ?? 'N/A'}% advancing`,
      `News bias: ${newsIntel.netBias} (Impact ${newsIntel.impactScore}/100)`,
      `Correlation state: ${correlations.netCorrelationBias}`
    ];

    // Persist into time-aware IntelligenceMemory
    memory.recordRegime(
      regime.primaryRegime,
      regime.confidence,
      indiaOverview?.volatilityCondition.indiaVix ?? null
    );
    if (sectors?.strongestToday && sectors?.weakestToday) {
      memory.recordSectorSnapshot(
        sectors.strongestToday.sectorName,
        sectors.weakestToday.sectorName,
        sectors.strongestToday.dayChangePct ?? 0
      );
    }
    if (newsIntel.topStories[0]) {
      memory.recordNewsEvent(
        newsIntel.topStories[0].title,
        newsIntel.topStories[0].bias,
        newsIntel.topStories[0].impactScore,
        'NIFTY50',
        newsIntel.topStories[0].publishedAt
      );
    }
    for (const bd of correlations.breakdowns) {
      memory.addTimelineEvent({
        timestamp: Date.now(),
        category: 'CORRELATION_BREAKDOWN',
        title: 'Correlation Breakdown Detected',
        detail: bd,
        impact: 'HIGH',
        agentConclusionChange: 'Global Macro & Risk Analysts flagged divergence penalty.'
      });
    }

    const snapshot: MarketIntelligenceCenterSnapshot = {
      generatedAt: Date.now(),
      global,
      indiaOverview,
      breadth,
      sectors,
      institutional,
      derivatives: {
        nifty: niftyDeriv,
        bankNifty: bnDeriv,
        sensex: sensexDeriv
      },
      newsMacro,
      newsIntel,
      correlations,
      regime,
      sentiment: {
        label: sentimentLabel,
        score: sentimentScore,
        drivers: sentimentDrivers
      },
      dataQuality: {
        overallScore,
        feeds,
        staleFeeds,
        missingFeeds,
        warnings
      },
      memorySummary: memory.getSummary()
    };

    cachedCenter = { expiresAt: Date.now() + 45_000, data: snapshot };
    return snapshot;
  })();

  inflightCenter = run;
  try {
    return await run;
  } finally {
    inflightCenter = null;
  }
}

export function getCachedMarketIntelligenceSnapshot(): MarketIntelligenceCenterSnapshot | null {
  return cachedCenter?.data ?? null;
}
