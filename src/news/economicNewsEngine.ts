import { isIndianMarketSymbol } from '../connectors/indianMarket';

export type AssetBucket = 'gold' | 'crypto' | 'india';
export type NewsScope = 'INTERNATIONAL' | 'LOCAL';
export type MacroRegime =
  | 'DOVISH_LIQUIDITY'
  | 'RISK_ON'
  | 'RISK_OFF'
  | 'HAWKISH_TIGHTENING'
  | 'NEUTRAL';

export interface ScoredNewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  scope: NewsScope;
  publishedAt: number;
  catalyst: string;
  impactLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment: 'GOOD' | 'BAD' | 'NEUTRAL';
  goldScore: number;   // -100 to +100
  cryptoScore: number; // -100 to +100
  indiaScore: number;  // -100 to +100
  weight: number;
}

export interface ScopeSentiment {
  scope: NewsScope;
  label: string;
  count: number;
  score: number; // -100 to +100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  topDrivers: string[];
}

export interface BucketSentiment {
  bucket: AssetBucket;
  label: string;
  score: number; // -100 to +100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number; // 0 to 100
  topDrivers: string[];
}

export interface MacroNewsSnapshot {
  updatedAt: number;
  overallRegime: MacroRegime;
  regimeSummary: string;
  buckets: {
    gold: BucketSentiment;
    crypto: BucketSentiment;
    india: BucketSentiment;
  };
  scopeBreakdown?: {
    international: ScopeSentiment;
    local: ScopeSentiment;
  };
  headlines: ScoredNewsItem[];
  feedStatus: { url: string; ok: boolean; count: number; scope?: NewsScope }[];
}

export interface AssetNewsSignal {
  symbol: string;
  bucket: AssetBucket;
  score: number;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number;
  catalystSummary: string;
}

const RSS_SOURCES: Array<{ name: string; scope: NewsScope; url: string }> = [
  {
    name: 'Global Macro',
    scope: 'INTERNATIONAL',
    url: 'https://news.google.com/rss/search?q=Federal+Reserve+OR+CPI+inflation+OR+interest+rates+OR+gold+OR+bitcoin+OR+nifty&hl=en-US&gl=US&ceid=US:en'
  },
  {
    name: 'Yahoo Finance',
    scope: 'INTERNATIONAL',
    url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5ENSEI,GC=F,BTC-USD&region=US&lang=en-US'
  },
  {
    name: 'FXStreet Macro',
    scope: 'INTERNATIONAL',
    url: 'https://www.fxstreet.com/rss/news'
  },
  {
    name: 'India Markets',
    scope: 'LOCAL',
    url: 'https://news.google.com/rss/search?q=RBI+OR+Nifty+50+OR+Sensex+OR+India+GDP+OR+rupee&hl=en-IN&gl=IN&ceid=IN:en'
  },
  {
    name: 'Economic Times Markets',
    scope: 'LOCAL',
    url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms'
  },
  {
    name: 'Moneycontrol Markets',
    scope: 'LOCAL',
    url: 'https://www.moneycontrol.com/rss/marketreports.xml'
  },
  {
    name: 'Business Standard / Financial Express',
    scope: 'LOCAL',
    url: 'https://news.google.com/rss/search?q=(site:business-standard.com+OR+site:financialexpress.com)+NSE+OR+BSE+OR+RBI+OR+SEBI+OR+NIFTY&hl=en-IN&gl=IN&ceid=IN:en'
  },
  {
    name: 'Reuters / Bloomberg / CNBC Macro & Geopolitics',
    scope: 'INTERNATIONAL',
    url: 'https://news.google.com/rss/search?q=(Reuters+OR+Bloomberg+OR+CNBC)+(Federal+Reserve+OR+tariffs+OR+inflation+OR+GDP+OR+jobs+OR+geopolitical+OR+crude+oil)&hl=en-US&gl=US&ceid=US:en'
  }
];

export function detectNewsScope(title: string, source: string, explicitScope?: NewsScope): NewsScope {
  if (explicitScope) return explicitScope;
  const combined = `${title} ${source}`.toLowerCase();
  if (/\b(rbi|nifty|sensex|banknifty|bank nifty|india|rupee|inr|sebi|nse|bse|fii|dii|economic times|livemint|moneycontrol|mumbai|dalal street)\b/i.test(combined)) {
    return 'LOCAL';
  }
  return 'INTERNATIONAL';
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseRssItems(xml: string, fallbackSource: string): Array<{ title: string; link: string; pubDate: number; source: string }> {
  const items: Array<{ title: string; link: string; pubDate: number; source: string }> = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block);
    const dateMatch = /<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block);
    const sourceMatch = /<source[^>]*>([\s\S]*?)<\/source>/i.exec(block);

    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    if (!title) continue;

    const link = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    const parsedTime = dateMatch ? Date.parse(decodeXmlEntities(dateMatch[1])) : Date.now();
    const pubDate = Number.isFinite(parsedTime) ? parsedTime : Date.now();
    const source = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : fallbackSource;

    items.push({ title, link, pubDate, source });
  }
  return items;
}

export function classifyHeadlineImpact(
  title: string,
  source: string,
  publishedAt: number = Date.now(),
  link: string = '',
  explicitScope?: NewsScope
): ScoredNewsItem {
  const t = title.toLowerCase();
  let gold = 0;
  let crypto = 0;
  let india = 0;
  const tags: string[] = [];

  // Filter pure clickbait / generic listicles ("why is bitcoin...", "price prediction", "live - crypto news today")
  const isGenericListicle = /\b(why is|price prediction|here'?s why|live\s*[–-]\s*crypto news today|what to know today)\b/i.test(t)
    && !/\b(fed|federal reserve|cpi|ppi|rate cut|rate hike|fomc|etf|sec|rbi|inflation|war|hack)\b/i.test(t);

  if (!isGenericListicle) {
    // 1. Central Bank & Rate Policy (Fed / ECB / BoE / RBI)
    const isDovish = /\b(rate cut|cuts rates|dovish|easing|pivot|pause hikes|stimulus|liquidity injection|rate pause)\b/i.test(t);
    const isHawkish = /\b(rate hike|hikes rates|hawkish|tightening|higher for longer|restrictive|hot inflation|inflation surges|cpi beats|ppi hotter)\b/i.test(t);
    const isCoolingInflation = /\b(inflation cools|cooling inflation|cpi falls|disinflation|soft inflation|inflation slows|cpi misses)\b/i.test(t);

    if (isDovish || isCoolingInflation) {
      tags.push(isCoolingInflation ? 'Cooling CPI' : 'Dovish Central Bank');
      gold += 35;
      crypto += 40;
      india += 30;
    }
    if (isHawkish) {
      tags.push('Hawkish / Hot CPI');
      gold -= 15;
      crypto -= 40;
      india -= 30;
    }

    // 2. US Dollar / Yields
    if (/\b(dollar falls|dollar drops|usd weakens|weakens dollar|dxy slides|treasury yields fall|yields drop)\b/i.test(t)) {
      tags.push('Weak USD');
      gold += 30;
      crypto += 25;
      india += 15;
    }
    if (/\b(dollar surges|dollar rallies|usd strengthens|dxy jumps|treasury yields surge|yields spike)\b/i.test(t)) {
      tags.push('Strong USD');
      gold -= 30;
      crypto -= 25;
      india -= 20;
    }

    // 3. Geopolitics / Safe-Haven / Macro Shock (strict word boundaries!)
    if (/\b(war|missile|conflict|geopolitical|tariff|tariffs|sanction|sanctions|banking crisis|recession fears|default risk)\b/i.test(t)
      || /\bescalat(e|es|ed|ing|ion)\b/i.test(t)) {
      tags.push('Geopolitics / Risk-Off');
      gold += 45;
      crypto -= 20;
      india -= 20;
    }

    // 4. Global Equity / Risk-On Momentum
    if (/\b(stocks rally|wall street rally|s&p 500 hits|market-support|asian stocks rally|risk-on|gdp beats|jobs beat|unemployment falls)\b/i.test(t)) {
      tags.push('Risk-On Macro');
      crypto += 25;
      india += 25;
    }
    if (/\b(market crash|stocks plunge|sell-off|selloff|recession|layoffs surge|gdp contracts)\b/i.test(t)) {
      tags.push('Risk-Off Selloff');
      gold += 20;
      crypto -= 35;
      india -= 35;
    }

    // 5. Gold-specific catalysts
    if (/\b(gold|bullion|xau)\b/i.test(t)) {
      if (/\b(rally|rallies|surge|surges|record high|climbs|jumps|soars|safe haven|bullish|boosts)\b/i.test(t)) {
        tags.push('Gold Bullish');
        gold += 40;
      } else if (/\b(falls|drops|slumps|slides|declines|sell-off|bearish|retreats)\b/i.test(t)) {
        tags.push('Gold Bearish');
        gold -= 40;
      }
    }

    // 6. Crypto-specific catalysts
    if (/\b(bitcoin|btc|ethereum|eth|solana|sol|crypto)\b/i.test(t)) {
      if (/\b(etf inflow|approval|rally|rallies|surge|surges|bounce|jumps|soars|adoption|treasury|bullish|boosts|breakout)\b/i.test(t)) {
        tags.push('Crypto Bullish');
        crypto += 45;
      } else if (/\b(hack|hacked|sec lawsuit|ban|banned|crash|plunge|outflow|liquidated|liquidation|drops|falls|bearish|crackdown)\b/i.test(t)) {
        tags.push('Crypto Bearish');
        crypto -= 45;
      }
    }

    // 7. Indian Economy, RBI, Nifty & Sensex catalysts
    if (/\b(nifty|nifty 50|sensex|bank nifty|banknifty|rbi|india|rupee|fii|sebi)\b/i.test(t)) {
      if (/\b(rally|rallies|surge|surges|record high|rises|gains|beats|inflow|rate cut|growth|bullish|rebound|boosts)\b/i.test(t)) {
        tags.push('India Bullish');
        india += 45;
      } else if (/\b(falls|drops|tumbles|slumps|outflow|fii selling|weakens|deficit|bearish|plunge|crash)\b/i.test(t)) {
        tags.push('India Bearish');
        india -= 45;
      }
    }
  }

  const ageHours = Math.max(0, (Date.now() - publishedAt) / 3600000);
  const weight = ageHours <= 3 ? 1.0 : ageHours <= 12 ? 0.75 : ageHours <= 24 ? 0.45 : 0.2;

  const clamp = (v: number) => Math.max(-100, Math.min(100, Math.round(v)));
  const gS = clamp(gold);
  const cS = clamp(crypto);
  const iS = clamp(india);
  const maxAbs = Math.max(Math.abs(gS), Math.abs(cS), Math.abs(iS));
  const netSum = gS + cS + iS;
  const impactLevel: 'HIGH' | 'MEDIUM' | 'LOW' = maxAbs >= 35 ? 'HIGH' : maxAbs >= 18 ? 'MEDIUM' : 'LOW';
  const sentiment: 'GOOD' | 'BAD' | 'NEUTRAL' = netSum >= 15 ? 'GOOD' : netSum <= -15 ? 'BAD' : 'NEUTRAL';

  const scope = detectNewsScope(title, source, explicitScope);

  return {
    id: `${publishedAt}_${title.slice(0, 24).replace(/[^a-z0-9]/gi, '')}`,
    title,
    link,
    source,
    scope,
    publishedAt,
    catalyst: tags.length > 0 ? [...new Set(tags)].slice(0, 2).join(' · ') : 'General Macro',
    impactLevel,
    sentiment,
    goldScore: gS,
    cryptoScore: cS,
    indiaScore: iS,
    weight
  };
}

export function getAssetBucket(symbol: string): AssetBucket {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes('XAU') || upper.includes('GOLD')) return 'gold';
  if (isIndianMarketSymbol(upper)) return 'india';
  return 'crypto';
}

function summarizeScope(scope: NewsScope, label: string, items: ScoredNewsItem[]): ScopeSentiment {
  const scoped = items.filter(i => i.scope === scope);
  if (scoped.length === 0) {
    return {
      scope,
      label,
      count: 0,
      score: 0,
      bias: 'NEUTRAL',
      topDrivers: [`No recent ${label.toLowerCase()} headlines`]
    };
  }
  const weightedSum = scoped.reduce((s, i) => {
    const net = (i.goldScore + i.cryptoScore + i.indiaScore) / 3;
    return s + net * i.weight;
  }, 0);
  const totalWeight = scoped.reduce((s, i) => s + i.weight, 0);
  const score = totalWeight > 0 ? Math.max(-100, Math.min(100, Math.round(weightedSum / Math.max(1.2, totalWeight)))) : 0;
  const bias: ScopeSentiment['bias'] = score >= 12 ? 'BULLISH' : score <= -12 ? 'BEARISH' : 'NEUTRAL';
  const topDrivers = [...scoped]
    .sort((a, b) => {
      const aMag = Math.max(Math.abs(a.goldScore), Math.abs(a.cryptoScore), Math.abs(a.indiaScore)) * a.weight;
      const bMag = Math.max(Math.abs(b.goldScore), Math.abs(b.cryptoScore), Math.abs(b.indiaScore)) * b.weight;
      return bMag - aMag;
    })
    .slice(0, 3)
    .map(i => `[${i.catalyst}] ${i.title.slice(0, 95)}`);

  return { scope, label, count: scoped.length, score, bias, topDrivers };
}

function summarizeBucket(
  bucket: AssetBucket,
  label: string,
  items: ScoredNewsItem[]
): BucketSentiment {
  const scoreKey = bucket === 'gold' ? 'goldScore' : bucket === 'crypto' ? 'cryptoScore' : 'indiaScore';
  const relevant = items.filter(i => i[scoreKey] !== 0);

  if (relevant.length === 0) {
    return {
      bucket,
      label,
      score: 0,
      bias: 'NEUTRAL',
      confidence: 0,
      topDrivers: ['No strong macro catalysts in recent headlines']
    };
  }

  const weightedSum = relevant.reduce((s, i) => s + i[scoreKey] * i.weight, 0);
  const totalWeight = relevant.reduce((s, i) => s + i.weight, 0);
  const avgScore = totalWeight > 0 ? Math.max(-100, Math.min(100, Math.round(weightedSum / Math.max(1.5, totalWeight)))) : 0;
  const confidence = Math.min(100, Math.round(Math.min(1, relevant.length / 5) * 45 + Math.min(1, Math.abs(avgScore) / 50) * 55));
  const bias: BucketSentiment['bias'] = avgScore >= 18 ? 'BULLISH' : avgScore <= -18 ? 'BEARISH' : 'NEUTRAL';

  const topDrivers = [...relevant]
    .sort((a, b) => Math.abs(b[scoreKey] * b.weight) - Math.abs(a[scoreKey] * a.weight))
    .slice(0, 3)
    .map(i => `${i[scoreKey] > 0 ? '+' : ''}${i[scoreKey]} [${i.catalyst}]: ${i.title.slice(0, 90)}`);

  return { bucket, label, score: avgScore, bias, confidence, topDrivers };
}

function classifyMacroRegime(gold: BucketSentiment, crypto: BucketSentiment, india: BucketSentiment): { overallRegime: MacroRegime; regimeSummary: string } {
  if (crypto.score >= 25 && india.score >= 20 && gold.score >= 15) {
    return {
      overallRegime: 'DOVISH_LIQUIDITY',
      regimeSummary: 'Broad global liquidity tailwind across Gold, Crypto, and Indian Equities.'
    };
  }
  if (crypto.score >= 20 && india.score >= 15) {
    return {
      overallRegime: 'RISK_ON',
      regimeSummary: 'Risk-On macro appetite favoring Crypto & Equities.'
    };
  }
  if (gold.score >= 25 && (crypto.score <= -15 || india.score <= -15)) {
    return {
      overallRegime: 'RISK_OFF',
      regimeSummary: 'Safe-Haven Risk-Off rotation into Gold (XAU/USD) while risk assets face headwinds.'
    };
  }
  if (crypto.score <= -25 && india.score <= -20) {
    return {
      overallRegime: 'HAWKISH_TIGHTENING',
      regimeSummary: 'Hawkish / Tightening macro pressure weighing on Crypto and Equities.'
    };
  }
  return {
    overallRegime: 'NEUTRAL',
    regimeSummary: 'Mixed global economic headlines — deferring to price structure & liquidity triggers.'
  };
}

/**
 * Fetches, scores, and caches live world economic news across Gold, Crypto, and Indian Markets.
 */
export class EconomicNewsEngine {
  private cache: { expiresAt: number; snapshot: MacroNewsSnapshot } | null = null;
  private customHeadlines: ScoredNewsItem[] = [];

  async getMacroSnapshot(forceRefresh = false): Promise<MacroNewsSnapshot> {
    if (!forceRefresh && this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.snapshot;
    }

    const feedResults = await Promise.all(
      RSS_SOURCES.map(async src => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 7000);
          try {
            const res = await fetch(src.url, {
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
              signal: controller.signal
            });
            if (!res.ok) return { url: src.url, ok: false, items: [] as ScoredNewsItem[] };
            const xml = await res.text();
            const parsed = parseRssItems(xml, src.name).slice(0, 15);
            const scored = parsed.map(p => classifyHeadlineImpact(p.title, p.source, p.pubDate, p.link, src.scope));
            return { url: src.url, scope: src.scope, ok: true, items: scored };
          } finally {
            clearTimeout(timeout);
          }
        } catch {
          return { url: src.url, scope: src.scope, ok: false, items: [] as ScoredNewsItem[] };
        }
      })
    );

    const seenTitles = new Set<string>();
    const combined: ScoredNewsItem[] = [];
    for (const item of [...this.customHeadlines, ...feedResults.flatMap(f => f.items)]) {
      const key = item.title.toLowerCase().slice(0, 60);
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      combined.push(item);
    }

    combined.sort((a, b) => b.publishedAt - a.publishedAt);

    const gold = summarizeBucket('gold', 'Gold (XAU/USD)', combined);
    const crypto = summarizeBucket('crypto', 'Crypto (BTC/ETH/SOL)', combined);
    const india = summarizeBucket('india', 'India Indices (NIFTY/SENSEX)', combined);
    const international = summarizeScope('INTERNATIONAL', 'International / Global News', combined);
    const local = summarizeScope('LOCAL', 'Local / India Market News', combined);
    const { overallRegime, regimeSummary } = classifyMacroRegime(gold, crypto, india);

    const snapshot: MacroNewsSnapshot = {
      updatedAt: Date.now(),
      overallRegime,
      regimeSummary,
      buckets: { gold, crypto, india },
      scopeBreakdown: { international, local },
      headlines: combined.slice(0, 35),
      feedStatus: feedResults.map(f => ({ url: f.url, ok: f.ok, count: f.items.length, scope: f.scope }))
    };

    this.cache = { expiresAt: Date.now() + 120000, snapshot };
    return snapshot;
  }

  injectCustomHeadline(headline: string, source = 'Operator / Agent'): { item: ScoredNewsItem; snapshotPromise: Promise<MacroNewsSnapshot> } {
    const item = classifyHeadlineImpact(headline.trim(), source, Date.now(), '');
    this.customHeadlines.unshift(item);
    if (this.customHeadlines.length > 10) {
      this.customHeadlines = this.customHeadlines.slice(0, 10);
    }
    this.cache = null;
    return { item, snapshotPromise: this.getMacroSnapshot(true) };
  }

  async getAssetNewsSignal(symbol: string): Promise<AssetNewsSignal> {
    const snap = await this.getMacroSnapshot();
    const bucket = getAssetBucket(symbol);
    const b = snap.buckets[bucket];
    return {
      symbol,
      bucket,
      score: b.score,
      bias: b.bias,
      confidence: b.confidence,
      catalystSummary: b.topDrivers[0] || snap.regimeSummary
    };
  }
}
