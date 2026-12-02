import { MacroNewsSnapshot } from './economicNewsEngine';

type MacroNewsHeadline = MacroNewsSnapshot['headlines'][number];

export interface ScoredNewsItem {
  id: string;
  title: string;
  source: string;
  publishedAt: number;
  credibilityScore: number; // 0-1
  freshnessScore: number;   // 0-1
  relevanceScore: number;   // 0-1
  severityScore: number;    // 0-1
  impactScore: number;      // 0-100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  verified: boolean;
}

export interface NewsIntelligenceReport {
  symbol: string;
  overallRegime: string;
  netBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  impactScore: number; // 0-100
  pricedInLikelihood: 'LOW' | 'MODERATE' | 'HIGH';
  confirmedByPriceAction: boolean;
  topStories: ScoredNewsItem[];
  duplicateCountFiltered: number;
  summary: string;
}

const SOURCE_CREDIBILITY: Record<string, number> = {
  reuters: 0.95,
  bloomberg: 0.95,
  'financial times': 0.92,
  cnbc: 0.88,
  wsj: 0.92,
  'economic times': 0.85,
  livemint: 0.85,
  moneycontrol: 0.82,
  coindesk: 0.84,
  cointelegraph: 0.78,
  fxstreet: 0.82,
  investing: 0.80,
  yahoo: 0.82
};

function getCredibility(source: string): number {
  const lower = (source || '').toLowerCase();
  for (const [k, v] of Object.entries(SOURCE_CREDIBILITY)) {
    if (lower.includes(k)) return v;
  }
  return 0.68;
}

function normalizeTitle(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * Agent 7 — Financial News Intelligence Engine.
 * Deduplicates headlines, scores source credibility, freshness, relevance, and severity,
 * and checks price-action confirmation before emitting directional impact.
 */
export class NewsIntelligenceAnalyzer {
  static analyze(
    symbol: string,
    snapshot: MacroNewsSnapshot | null | undefined,
    recentReturnPct = 0,
    now = Date.now()
  ): NewsIntelligenceReport {
    if (!snapshot || !Array.isArray(snapshot.headlines) || snapshot.headlines.length === 0) {
      return {
        symbol,
        overallRegime: 'NEUTRAL',
        netBias: 'NEUTRAL',
        impactScore: 0,
        pricedInLikelihood: 'LOW',
        confirmedByPriceAction: false,
        topStories: [],
        duplicateCountFiltered: 0,
        summary: 'No live news headlines available — relying on price & structure.'
      };
    }

    const upper = symbol.toUpperCase();
    const isGold = upper.includes('XAU') || upper.includes('GOLD');
    const isIndia = upper.includes('NIFTY') || upper.includes('SENSEX') || upper.endsWith('.NS') || upper.endsWith('.BO');
    const isCrypto = /^(BTC|ETH|SOL|BNB|XRP|DOGE)/.test(upper);

    // Deduplicate similar stories
    const seen = new Set<string>();
    const uniqueHeadlines: MacroNewsHeadline[] = [];
    let dupes = 0;
    for (const h of snapshot.headlines) {
      const key = normalizeTitle(h.title);
      if (seen.has(key)) {
        dupes += 1;
      } else {
        seen.add(key);
        uniqueHeadlines.push(h);
      }
    }

    const scored: ScoredNewsItem[] = [];
    let weightedSentiment = 0;
    let totalWeight = 0;

    for (const h of uniqueHeadlines) {
      const ageHrs = Math.max(0, (now - h.publishedAt) / 3600_000);
      const freshness = Math.exp(-ageHrs / 8); // Half-life ~5.5h
      const credibility = getCredibility(h.source);
      const rawScore = isGold ? h.goldScore : isIndia ? h.indiaScore : isCrypto ? h.cryptoScore : (h.goldScore + h.cryptoScore) / 2;
      const severity = Math.min(1, Math.abs(rawScore) / 80);

      const titleUpper = h.title.toUpperCase();
      const directMention =
        (isGold && /GOLD|XAU|BULLION|FED|TREASURY|INFLATION/.test(titleUpper)) ||
        (isIndia && /INDIA|RBI|NIFTY|SENSEX|RUPEE|SEBI/.test(titleUpper)) ||
        (isCrypto && /BITCOIN|BTC|ETH|CRYPTO|SEC|ETF|FED/.test(titleUpper));
      const relevance = directMention ? 1.0 : Math.abs(rawScore) >= 20 ? 0.72 : 0.4;

      const impactScore = Math.round(credibility * freshness * relevance * Math.max(0.2, severity) * 100);
      const verified = credibility >= 0.72 && ageHrs <= 24;
      const bias: ScoredNewsItem['bias'] = rawScore >= 15 ? 'BULLISH' : rawScore <= -15 ? 'BEARISH' : 'NEUTRAL';

      if (verified && impactScore >= 12) {
        const w = (impactScore / 100) * credibility;
        weightedSentiment += (rawScore / 100) * w;
        totalWeight += w;
      }

      scored.push({
        id: h.id,
        title: h.title,
        source: h.source,
        publishedAt: h.publishedAt,
        credibilityScore: Number(credibility.toFixed(2)),
        freshnessScore: Number(freshness.toFixed(2)),
        relevanceScore: Number(relevance.toFixed(2)),
        severityScore: Number(severity.toFixed(2)),
        impactScore,
        bias,
        verified
      });
    }

    scored.sort((a, b) => b.impactScore - a.impactScore);
    const avgSent = totalWeight > 0 ? weightedSentiment / totalWeight : 0;
    const netBias: NewsIntelligenceReport['netBias'] =
      avgSent >= 0.18 ? 'BULLISH' : avgSent <= -0.18 ? 'BEARISH' : 'NEUTRAL';
    const topImpact = scored[0]?.impactScore ?? 0;

    // Priced-in & price-action confirmation check (don't assume positive news always rallies)
    const confirmedByPriceAction =
      (netBias === 'BULLISH' && recentReturnPct > 0.1) ||
      (netBias === 'BEARISH' && recentReturnPct < -0.1);
    const pricedInLikelihood: NewsIntelligenceReport['pricedInLikelihood'] =
      (scored[0] && (now - scored[0].publishedAt) > 4 * 3600_000 && Math.abs(recentReturnPct) > 0.8)
        ? 'HIGH'
        : Math.abs(recentReturnPct) > 0.4
          ? 'MODERATE'
          : 'LOW';

    return {
      symbol,
      overallRegime: snapshot.overallRegime,
      netBias,
      impactScore: topImpact,
      pricedInLikelihood,
      confirmedByPriceAction,
      topStories: scored.slice(0, 5),
      duplicateCountFiltered: dupes,
      summary: topImpact > 0
        ? `News ${netBias} (Impact ${topImpact}/100, Priced-in: ${pricedInLikelihood}, PA-confirmed: ${confirmedByPriceAction})`
        : `News Neutral (${snapshot.overallRegime})`
    };
  }
}
