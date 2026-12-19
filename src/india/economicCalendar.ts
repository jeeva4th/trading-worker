import { indianDataService } from './dataService';
import { EconomicCalendarReport, EconomicNewsItem } from './types';

const INDIA_RSS_FEEDS: Array<{
  name: string;
  url: string;
  defaultCategory: EconomicNewsItem['category'];
  verificationStatus: EconomicNewsItem['verificationStatus'];
}> = [
  {
    name: 'RBI / Macro Policy',
    url: 'https://news.google.com/rss/search?q=RBI+repo+rate+OR+CPI+inflation+OR+GDP+India+OR+GST+collections&hl=en-IN&gl=IN&ceid=IN:en',
    defaultCategory: 'RBI_MONETARY',
    verificationStatus: 'VERIFIED_NEWS'
  },
  {
    name: 'NSE / BSE / SEBI Circulars',
    url: 'https://news.google.com/rss/search?q=SEBI+OR+NSE+circular+OR+BSE+announcement+OR+RBI+notification&hl=en-IN&gl=IN&ceid=IN:en',
    defaultCategory: 'REGULATORY_CIRCULAR',
    verificationStatus: 'VERIFIED_OFFICIAL'
  },
  {
    name: 'Corporate Earnings & Deals',
    url: 'https://news.google.com/rss/search?q=NIFTY+quarterly+results+OR+dividend+OR+buyback+OR+merger+NSE&hl=en-IN&gl=IN&ceid=IN:en',
    defaultCategory: 'CORPORATE_RESULTS',
    verificationStatus: 'VERIFIED_NEWS'
  }
];

function decodeXml(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function classifyNewsItem(title: string, defaultCat: EconomicNewsItem['category']): {
  category: EconomicNewsItem['category'];
  impactLevel: EconomicNewsItem['impactLevel'];
  sentiment: EconomicNewsItem['sentiment'];
  verificationStatus: EconomicNewsItem['verificationStatus'];
} {
  const lower = title.toLowerCase();
  const isOpinion = /\b(opinion|column|view|analyst says|brokerage|target price|may hit|could rally|rumour|buzz)\b/.test(lower);
  const isOfficial = /\b(rbi|sebi|nse|bse|ministry of finance|mospi|gst council)\b/.test(lower);

  let category = defaultCat;
  if (/\b(rbi|repo rate|mpc|monetary policy|bond yield|rupee)\b/.test(lower)) category = 'RBI_MONETARY';
  else if (/\b(cpi|wpi|gdp|iip|inflation|pmi|gst|fiscal deficit|budget)\b/.test(lower)) category = 'MACRO_DATA';
  else if (/\b(sebi|circular|nse|bse|regulator)\b/.test(lower)) category = 'REGULATORY_CIRCULAR';
  else if (/\b(q1|q2|q3|q4|earnings|results|profit|dividend|buyback|merger|acquisition)\b/.test(lower)) category = 'CORPORATE_RESULTS';

  const impactLevel: EconomicNewsItem['impactLevel'] =
    /\b(rbi|repo|cpi|gdp|budget|sebi|rate cut|rate hike|crash|surge)\b/.test(lower)
      ? 'HIGH'
      : /\b(results|dividend|buyback|gst|iip|wpi|rupee|yield)\b/.test(lower)
        ? 'MEDIUM'
        : 'LOW';

  const pos = /\b(surge|rally|beat|growth|rate cut|cooling inflation|record|upgrade|surplus|buyback|approval)\b/.test(lower);
  const neg = /\b(fall|slump|miss|rate hike|high inflation|deficit|penalty|ban|probe|warning|downgrade|loss)\b/.test(lower);
  const sentiment: EconomicNewsItem['sentiment'] = pos && !neg ? 'BULLISH' : neg && !pos ? 'BEARISH' : 'NEUTRAL';

  return {
    category,
    impactLevel,
    sentiment,
    verificationStatus: isOpinion ? 'OPINION_ANALYSIS' : isOfficial ? 'VERIFIED_OFFICIAL' : 'VERIFIED_NEWS'
  };
}

async function fetchRssFeed(feed: typeof INDIA_RSS_FEEDS[number]): Promise<EconomicNewsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(feed.url, { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) return [];
    const xml = await res.text();
    const items: EconomicNewsItem[] = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(xml)) !== null && items.length < 12) {
      const block = match[1];
      const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
      const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
      const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
      const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);

      const title = titleMatch ? decodeXml(titleMatch[1]) : '';
      if (!title) continue;
      const publishedAt = dateMatch ? Date.parse(decodeXml(dateMatch[1])) || Date.now() : Date.now();
      const cls = classifyNewsItem(title, feed.defaultCategory);

      items.push({
        id: `${feed.name}-${publishedAt}-${items.length}`,
        title,
        source: sourceMatch ? decodeXml(sourceMatch[1]) : feed.name,
        url: linkMatch ? decodeXml(linkMatch[1]) : '',
        publishedAt,
        publishedIso: new Date(publishedAt).toISOString(),
        category: cls.category,
        verificationStatus: cls.verificationStatus,
        impactLevel: cls.impactLevel,
        sentiment: cls.sentiment,
        affectedSymbols: title.toUpperCase().includes('BANK') ? ['BANKNIFTY', 'NIFTY50'] : ['NIFTY50']
      });
    }
    return items;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchIndianEconomicAndNews(): Promise<EconomicCalendarReport> {
  const feedResults = await Promise.all(INDIA_RSS_FEEDS.map(fetchRssFeed));
  const allNews = feedResults.flat().sort((a, b) => b.publishedAt - a.publishedAt);

  const rbiAndRegulatoryUpdates = allNews.filter(
    n => n.category === 'RBI_MONETARY' || n.category === 'REGULATORY_CIRCULAR' || n.category === 'MACRO_DATA'
  );
  const corporateUpdates = allNews.filter(n => n.category === 'CORPORATE_RESULTS');

  const upcomingAndRecentEvents: EconomicCalendarReport['upcomingAndRecentEvents'] = [
    { event: 'RBI Monetary Policy Committee (MPC) & Repo Rate', category: 'Monetary Policy', importance: 'HIGH', scheduleNote: 'Bi-monthly RBI schedule', source: 'RBI' },
    { event: 'India CPI Retail Inflation (MoM / YoY)', category: 'Inflation', importance: 'HIGH', scheduleNote: 'Monthly (12th of month, 5:30 PM IST)', source: 'MOSPI' },
    { event: 'India WPI Wholesale Inflation', category: 'Inflation', importance: 'MEDIUM', scheduleNote: 'Monthly (14th of month)', source: 'DPIIT' },
    { event: 'India IIP Industrial Production', category: 'Growth', importance: 'MEDIUM', scheduleNote: 'Monthly (12th of month, 5:30 PM IST)', source: 'MOSPI' },
    { event: 'India Quarterly GDP Growth', category: 'Growth', importance: 'HIGH', scheduleNote: 'Quarterly release (end of Feb/May/Aug/Nov)', source: 'MOSPI' },
    { event: 'Monthly GST Collections & Fiscal Deficit', category: 'Fiscal', importance: 'MEDIUM', scheduleNote: '1st of every month / CGA release', source: 'Ministry of Finance' },
    { event: 'Union Budget & Economic Survey', category: 'Fiscal Policy', importance: 'HIGH', scheduleNote: 'Annual (Feb 1)', source: 'Government of India' }
  ];

  return {
    updatedAt: Date.now(),
    upcomingAndRecentEvents,
    newsItems: allNews.slice(0, 30),
    rbiAndRegulatoryUpdates: rbiAndRegulatoryUpdates.slice(0, 15),
    corporateUpdates: corporateUpdates.slice(0, 15),
    attribution: indianDataService.buildAttribution('RSS_OFFICIAL', allNews.length > 0 ? 'REALTIME' : 'UNAVAILABLE', Date.now(), allNews.length > 0 ? 85 : 0)
  };
}
