import { Candle } from '../types';
import { getMarketSessionStatus } from '../intelligence/marketRegime';
import {
  getIndexById,
  getIndexCatalog,
  mergeDynamicNseIndices,
  updateConstituentWeightsFromNse
} from './catalog';
import { DataAttribution, DataFreshness, DataSourceName, IndianIndexDefinition } from './types';

export interface NormalizedQuote {
  symbol: string;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  open: number | null;
  previousClose: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  week52High: number | null;
  week52Low: number | null;
  volume: number | null;
  marketCapCr: number | null;
  attribution: DataAttribution;
}

export interface BrokerProviderStatus {
  name: string;
  configured: boolean;
  mode: 'LIVE_WS' | 'REST_POLL' | 'UNCONFIGURED';
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Official Moneycontrol appfeeds index IDs (returns exact live/EOD last, prevclose, change, %change in ~50-200ms)
const MONEYCONTROL_INDEX_ID_MAP: Record<string, number> = {
  NIFTY50: 9,
  SENSEX: 4,
  BANKNIFTY: 23,
  FINNIFTY: 47,
  NIFTYNEXT50: 6,
  INDIAVIX: 36,
  NIFTY100: 28,
  NIFTY200: 49,
  NIFTY500: 7,
  NIFTYMIDCAP100: 27,
  NIFTYSMALLCAP100: 53,
  NIFTYIT: 19,
  NIFTYAUTO: 52,
  NIFTYMETAL: 51,
  NIFTYENERGY: 38,
  NIFTYREALTY: 34,
  NIFTYINFRA: 35
};

function formatDateInTz(tsMs: number, tz = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(tsMs));
  } catch {
    return new Date(tsMs).toISOString().slice(0, 10);
  }
}

/**
 * Resolves the true previous-trading-day close from daily candles + Yahoo meta.
 * Never uses multi-day/2y `meta.chartPreviousClose` (which points to the start of the range).
 */
export function resolveAccuratePrevClose(dailyCandles: Candle[], meta?: any): number | null {
  const tz = String(meta?.exchangeTimezoneName || 'Asia/Kolkata');
  const regMs = meta?.regularMarketTime ? Number(meta.regularMarketTime) * 1000 : Date.now();
  const regDate = formatDateInTz(regMs, tz);

  if (dailyCandles && dailyCandles.length > 0) {
    const latest = dailyCandles[dailyCandles.length - 1];
    const latestDate = formatDateInTz(latest.timestamp, tz);
    if (latestDate === regDate) {
      if (dailyCandles.length >= 2) {
        return dailyCandles[dailyCandles.length - 2].close;
      }
    } else if (latestDate < regDate) {
      return latest.close;
    } else if (dailyCandles.length >= 2) {
      return dailyCandles[dailyCandles.length - 2].close;
    }
  }

  const metaPrev = parseNum(meta?.previousClose);
  if (metaPrev != null && metaPrev > 0) return metaPrev;
  return null;
}

function parseNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(String(val).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i], i);
    }
  }

  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => run());
  await Promise.all(runners);
  return results;
}

function mapTimeframeToYahoo(timeframe: string): { interval: string; range: string; bucketMinutes: number } {
  switch (timeframe) {
    case '1m':
      return { interval: '1m', range: '7d', bucketMinutes: 1 };
    case '3m':
      return { interval: '1m', range: '7d', bucketMinutes: 3 };
    case '5m':
      return { interval: '5m', range: '60d', bucketMinutes: 5 };
    case '15m':
      return { interval: '15m', range: '60d', bucketMinutes: 15 };
    case '30m':
      return { interval: '30m', range: '60d', bucketMinutes: 30 };
    case '1h':
      return { interval: '60m', range: '730d', bucketMinutes: 60 };
    case '4h':
      return { interval: '60m', range: '730d', bucketMinutes: 240 };
    case '1wk':
    case '1w':
      return { interval: '1wk', range: '10y', bucketMinutes: 0 };
    case '1mo':
    case '1M':
      return { interval: '1mo', range: 'max', bucketMinutes: 0 };
    case '1d':
    default:
      return { interval: '1d', range: '10y', bucketMinutes: 0 };
  }
}

function aggregateCandlesByBucket(candles: Candle[], bucketMinutes: number): Candle[] {
  if (bucketMinutes <= 1 || candles.length === 0) return candles;
  const bucketMs = bucketMinutes * 60_000;
  const buckets = new Map<number, Candle>();

  for (const c of candles) {
    const bucketTs = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const existing = buckets.get(bucketTs);
    if (!existing) {
      buckets.set(bucketTs, { ...c, timestamp: bucketTs });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export class IndianMarketDataService {
  private candleCache = new Map<string, { expiresAt: number; candles: Candle[]; meta: any }>();
  private inFlightCandles = new Map<string, Promise<{ candles: Candle[]; meta: any }>>();
  private quoteCache = new Map<string, { expiresAt: number; quote: NormalizedQuote }>();
  private inFlightQuotes = new Map<string, Promise<NormalizedQuote>>();
  private nseJsonCache = new Map<string, { expiresAt: number; data: any }>();
  private nseCookie: string = '';
  private nseCookieExpiresAt = 0;
  private nseBlockedUntil = 0;
  private yahooBlockedUntil = 0;

  getBrokerProvidersStatus(): BrokerProviderStatus[] {
    return [
      {
        name: 'Angel One SmartAPI',
        configured: Boolean(process.env.ANGEL_ONE_API_KEY && process.env.ANGEL_ONE_JWT),
        mode: process.env.ANGEL_ONE_API_KEY ? 'REST_POLL' : 'UNCONFIGURED'
      },
      {
        name: 'Zerodha Kite Connect',
        configured: Boolean(process.env.ZERODHA_KITE_API_KEY && process.env.ZERODHA_ACCESS_TOKEN),
        mode: process.env.ZERODHA_ACCESS_TOKEN ? 'REST_POLL' : 'UNCONFIGURED'
      },
      {
        name: 'Upstox API',
        configured: Boolean(process.env.UPSTOX_ACCESS_TOKEN),
        mode: process.env.UPSTOX_ACCESS_TOKEN ? 'REST_POLL' : 'UNCONFIGURED'
      },
      {
        name: 'Dhan API',
        configured: Boolean(process.env.DHAN_ACCESS_TOKEN),
        mode: process.env.DHAN_ACCESS_TOKEN ? 'REST_POLL' : 'UNCONFIGURED'
      },
      {
        name: 'Fyers API',
        configured: Boolean(process.env.FYERS_ACCESS_TOKEN),
        mode: process.env.FYERS_ACCESS_TOKEN ? 'REST_POLL' : 'UNCONFIGURED'
      }
    ];
  }

  buildAttribution(
    source: DataSourceName,
    freshness: DataFreshness,
    marketTimestamp?: number,
    confidence = 85
  ): DataAttribution {
    const now = Date.now();
    const session = getMarketSessionStatus('NIFTY50', now);
    const ageMs = marketTimestamp ? Math.max(0, now - marketTimestamp) : 0;
    const isStale =
      freshness === 'UNAVAILABLE' ||
      (session.isOpen && marketTimestamp != null && ageMs > 20 * 60_000);
    return {
      source,
      freshness,
      fetchedAt: now,
      marketTimestamp,
      confidence: isStale ? Math.min(confidence, 45) : confidence,
      isStale,
      staleReason: isStale ? 'Market is open but latest tick is older than 20 minutes or feed unavailable' : undefined
    };
  }

  private async ensureNseCookie(): Promise<string> {
    if (this.nseCookie && Date.now() < this.nseCookieExpiresAt) {
      return this.nseCookie;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch('https://www.nseindia.com/', {
        signal: controller.signal,
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      });
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      const joined = setCookie.map(c => c.split(';')[0]).filter(Boolean).join('; ');
      if (joined) {
        this.nseCookie = joined;
        this.nseCookieExpiresAt = Date.now() + 4 * 60_000;
      }
      return this.nseCookie;
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchNseJson<T = any>(apiPath: string, ttlMs = 15_000): Promise<T | null> {
    const cached = this.nseJsonCache.get(apiPath);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as T;
    }
    if (Date.now() < this.nseBlockedUntil) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const cookie = await this.ensureNseCookie();
      if (!cookie) {
        this.nseBlockedUntil = Date.now() + 600_000;
        return null;
      }
      const res = await fetch(`https://www.nseindia.com${apiPath}`, {
        signal: controller.signal,
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'application/json, text/plain, */*',
          Referer: 'https://www.nseindia.com/',
          Cookie: cookie
        }
      });
      if (res.status === 401 || res.status === 403 || res.status === 429 || !res.ok) {
        // Back off for 10 minutes on NSE WAF / rate-limit so UI stays instant
        this.nseBlockedUntil = Date.now() + 600_000;
        this.nseCookie = '';
        return null;
      }
      const data = (await res.json()) as T;
      this.nseJsonCache.set(apiPath, { expiresAt: Date.now() + ttlMs, data });
      return data;
    } catch {
      this.nseBlockedUntil = Date.now() + 600_000;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async syncDynamicCatalogFromNse(): Promise<{ synced: boolean; count: number }> {
    const allIndices = await this.fetchNseJson<{ data?: Array<{ index: string; key?: string }> }>('/api/allIndices', 60_000);
    if (allIndices?.data && Array.isArray(allIndices.data)) {
      mergeDynamicNseIndices(allIndices.data);
      return { synced: true, count: allIndices.data.length };
    }
    return { synced: false, count: getIndexCatalog().length };
  }

  async syncConstituentWeightsFromNse(indexId: 'NIFTY50' | 'BANKNIFTY' | 'FINNIFTY'): Promise<boolean> {
    const nseIndexParam =
      indexId === 'NIFTY50'
        ? 'NIFTY%2050'
        : indexId === 'BANKNIFTY'
          ? 'NIFTY%20BANK'
          : 'NIFTY%20FINANCIAL%20SERVICES';
    const payload = await this.fetchNseJson<{ data?: Array<{ symbol: string; ffmc?: number }> }>(
      `/api/equity-stockIndices?index=${nseIndexParam}`,
      60_000
    );
    if (payload?.data && Array.isArray(payload.data) && payload.data.length > 1) {
      updateConstituentWeightsFromNse(indexId, payload.data.filter(r => r.symbol && !r.symbol.includes('NIFTY')));
      return true;
    }
    return false;
  }

  resolveYahooTicker(symbolOrId: string): string {
    const upper = symbolOrId.trim().toUpperCase();
    const indexDef = getIndexById(upper);
    if (indexDef) return indexDef.yahooTicker;
    if (
      upper.startsWith('^') ||
      upper.endsWith('.NS') ||
      upper.endsWith('.BO') ||
      upper.includes('=') ||
      /-[A-Z]{3,5}$/.test(upper)
    ) {
      return upper;
    }
    if (upper.startsWith('NSE:')) return `${upper.slice(4)}.NS`;
    if (upper.startsWith('BSE:')) return `${upper.slice(4)}.BO`;
    return `${upper}.NS`;
  }

  async fetchYahooChart(
    yahooTicker: string,
    interval: string,
    range: string,
    allowEmptyCandles = false
  ): Promise<{ candles: Candle[]; meta: any }> {
    if (Date.now() < this.yahooBlockedUntil) {
      throw new Error(`Yahoo Finance rate-limit backoff active for ${yahooTicker}`);
    }
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
    let lastErr: Error | null = null;

    for (const host of hosts) {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(yahooTicker)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}&includePrePost=false&_=${Date.now()}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          cache: 'no-store',
          headers: { 'User-Agent': DEFAULT_UA, 'Cache-Control': 'no-cache' }
        });
        if (res.status === 429) {
          this.yahooBlockedUntil = Date.now() + 30_000;
          throw new Error(`Yahoo HTTP 429 rate-limited for ${yahooTicker}`);
        }
        if (!res.ok) {
          throw new Error(`Yahoo HTTP ${res.status} for ${yahooTicker}`);
        }
        const json = (await res.json()) as any;
        const result = json?.chart?.result?.[0];
        if (!result) {
          throw new Error(json?.chart?.error?.description || `No data for ${yahooTicker}`);
        }
        const timestamps: number[] = result.timestamp || [];
        const quote = result.indicators?.quote?.[0] || {};
        const opens: Array<number | null> = quote.open || [];
        const highs: Array<number | null> = quote.high || [];
        const lows: Array<number | null> = quote.low || [];
        const closes: Array<number | null> = quote.close || [];
        const volumes: Array<number | null> = quote.volume || [];

        const candles: Candle[] = [];
        for (let i = 0; i < timestamps.length; i++) {
          const o = opens[i];
          const h = highs[i];
          const l = lows[i];
          const c = closes[i];
          if (o == null || h == null || l == null || c == null) continue;
          if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
          candles.push({
            timestamp: Number(timestamps[i]) * 1000,
            open: Number(o),
            high: Number(h),
            low: Number(l),
            close: Number(c),
            volume: Number(volumes[i] || 0)
          });
        }
        if (candles.length === 0 && !allowEmptyCandles) {
          throw new Error(`Empty candles for ${yahooTicker}`);
        }
        return { candles, meta: result.meta || {} };
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastErr || new Error(`Failed to fetch ${yahooTicker}`);
  }

  private async fetchMoneycontrolIndexQuote(symbolUpper: string): Promise<NormalizedQuote | null> {
    const mcId = MONEYCONTROL_INDEX_ID_MAP[symbolUpper];
    if (!mcId) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
      const res = await fetch(`https://appfeeds.moneycontrol.com/jsonapi/market/indices&format=json&ind_id=${mcId}`, {
        signal: controller.signal,
        headers: { 'User-Agent': DEFAULT_UA }
      });
      if (!res.ok) return null;
      const json = (await res.json()) as any;
      const idx = json?.indices;
      if (!idx) return null;
      const price = parseNum(idx.lastprice);
      const previousClose = parseNum(idx.prevclose);
      if (price == null) return null;
      const change = parseNum(idx.change) ?? (previousClose != null ? price - previousClose : null);
      const changePercent = parseNum(idx.percentchange) ?? (change != null && previousClose && previousClose > 0 ? (change / previousClose) * 100 : null);
      const session = getMarketSessionStatus('NIFTY50');
      return {
        symbol: symbolUpper,
        price: Number(price.toFixed(2)),
        change: change != null ? Number(change.toFixed(2)) : null,
        changePercent: changePercent != null ? Number(changePercent.toFixed(2)) : null,
        open: parseNum(idx.open),
        previousClose: previousClose != null ? Number(previousClose.toFixed(2)) : null,
        dayHigh: parseNum(idx.high),
        dayLow: parseNum(idx.low),
        week52High: parseNum(idx.yearlyhigh),
        week52Low: parseNum(idx.yearlylow),
        volume: null,
        marketCapCr: null,
        attribution: this.buildAttribution('NSE_OFFICIAL', session.isOpen ? 'REALTIME' : 'EOD', Date.now(), 96)
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchMoneycontrolNifty50Snapshot(): Promise<Array<{
    name: string;
    price: number;
    change: number;
    changePercent: number;
    volumeText: string;
  }> | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const res = await fetch('https://appfeeds.moneycontrol.com/jsonapi/market/marketmap&format=json&type=0&ind_id=9', {
        signal: controller.signal,
        headers: { 'User-Agent': DEFAULT_UA }
      });
      if (!res.ok) return null;
      const json = (await res.json()) as any;
      if (!Array.isArray(json?.item)) return null;
      return json.item
        .map((row: any) => ({
          name: String(row.shortname || ''),
          price: parseNum(row.lastvalue) ?? 0,
          change: parseNum(row.change) ?? 0,
          changePercent: parseNum(row.percentchange) ?? 0,
          volumeText: String(row.volume || '')
        }))
        .filter((x: any) => x.price > 0);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchCandles(symbolOrId: string, timeframe = '1d', limit = 260): Promise<{ candles: Candle[]; meta: any }> {
    const yahooTicker = this.resolveYahooTicker(symbolOrId);
    const { interval, range, bucketMinutes } = mapTimeframeToYahoo(timeframe);
    const cacheKey = `${yahooTicker}:${timeframe}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { candles: cached.candles.slice(-limit), meta: cached.meta };
    }

    const existing = this.inFlightCandles.get(cacheKey);
    if (existing) {
      const res = await existing;
      return { candles: res.candles.slice(-limit), meta: res.meta };
    }

    const work = (async () => {
      const { candles: rawCandles, meta } = await this.fetchYahooChart(yahooTicker, interval, range);
      const aggregated = aggregateCandlesByBucket(rawCandles, bucketMinutes);
      const session = getMarketSessionStatus('NIFTY50');
      const ttlMs = session.isOpen ? 4_000 : timeframe === '1d' || timeframe === '1wk' || timeframe === '1mo' ? 30_000 : 6_000;
      this.candleCache.set(cacheKey, { expiresAt: Date.now() + ttlMs, candles: aggregated, meta });
      return { candles: aggregated, meta };
    })();

    this.inFlightCandles.set(cacheKey, work);
    try {
      const res = await work;
      return { candles: res.candles.slice(-limit), meta: res.meta };
    } finally {
      this.inFlightCandles.delete(cacheKey);
    }
  }

  /**
   * Bulk NIFTY 50 quote fetcher (1 HTTP call via NSE or Moneycontrol before Yahoo fallback).
   * Eliminates 50 sequential REST calls and tags every quote with explicit timestamp & isStale.
   */
  async fetchBulkNifty50Quotes(symbols: string[]): Promise<Map<string, NormalizedQuote>> {
    const result = new Map<string, NormalizedQuote>();
    const session = getMarketSessionStatus('NIFTY50');
    const freshness: DataFreshness = session.isOpen ? 'REALTIME' : 'EOD';
    const ttlMs = session.isOpen ? 2_000 : 20_000;

    // 1. Try NSE bulk equity-stockIndices endpoint
    if (Date.now() >= this.nseBlockedUntil) {
      const nseBulk = await this.fetchNseJson<{ data?: any[] }>('/api/equity-stockIndices?index=NIFTY%2050', 10_000);
      if (nseBulk?.data && Array.isArray(nseBulk.data)) {
        for (const row of nseBulk.data) {
          const sym = String(row.symbol || '').trim().toUpperCase();
          if (!sym || sym.includes('NIFTY')) continue;
          const price = parseNum(row.lastPrice);
          const prevClose = parseNum(row.previousClose);
          if (price == null || price <= 0) continue;
          const chg = parseNum(row.change) ?? (prevClose != null ? price - prevClose : null);
          const pct = parseNum(row.pChange) ?? (chg != null && prevClose && prevClose > 0 ? (chg / prevClose) * 100 : null);
          const quote: NormalizedQuote = {
            symbol: sym,
            price: Number(price.toFixed(2)),
            change: chg != null ? Number(chg.toFixed(2)) : null,
            changePercent: pct != null ? Number(pct.toFixed(2)) : null,
            open: parseNum(row.open),
            previousClose: prevClose,
            dayHigh: parseNum(row.dayHigh),
            dayLow: parseNum(row.dayLow),
            week52High: parseNum(row.yearHigh),
            week52Low: parseNum(row.yearLow),
            volume: parseNum(row.totalTradedVolume),
            marketCapCr: parseNum(row.ffmc) != null ? Number((Number(row.ffmc) / 1e7).toFixed(2)) : null,
            attribution: this.buildAttribution('NSE_OFFICIAL', freshness, Date.now(), 98)
          };
          result.set(sym, quote);
          this.quoteCache.set(sym, { expiresAt: Date.now() + ttlMs, quote });
        }
      }
    }

    // 2. Fallback to concurrent Yahoo Finance normalized quotes for any missing symbols
    const missing = symbols.map(s => s.toUpperCase()).filter(s => !result.has(s));
    if (missing.length > 0) {
      const fetched = await mapWithConcurrency(missing, 10, async sym => ({
        sym,
        quote: await this.fetchNormalizedQuote(`${sym}.NS`)
      }));
      for (const { sym, quote } of fetched) {
        result.set(sym, { ...quote, symbol: sym });
      }
    }

    return result;
  }

  async fetchNormalizedQuote(symbolOrId: string): Promise<NormalizedQuote> {
    const upper = symbolOrId.trim().toUpperCase();
    const cached = this.quoteCache.get(upper);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.quote;
    }

    const existing = this.inFlightQuotes.get(upper);
    if (existing) return existing;

    const work = (async (): Promise<NormalizedQuote> => {
      const session = getMarketSessionStatus('NIFTY50');
      const ttlMs = session.isOpen ? 2_000 : 20_000;

      // 1. Prefer official Moneycontrol live/EOD feed for major Indian indices (~50-180ms, exact previousClose)
      const mcQuote = await this.fetchMoneycontrolIndexQuote(upper);
      if (mcQuote) {
        this.quoteCache.set(upper, { expiresAt: Date.now() + ttlMs, quote: mcQuote });
        return mcQuote;
      }

      // 2. Fall back to Yahoo Finance 1d/5d with exact trading-day previousClose resolution
      const yahooTicker = this.resolveYahooTicker(upper);
      try {
        const { candles, meta } = await this.fetchYahooChart(yahooTicker, '1d', '5d', true);
        const latest = candles[candles.length - 1];
        const price = Number(meta?.regularMarketPrice ?? latest?.close);
        const previousClose = resolveAccuratePrevClose(candles, meta);
        const open = Number(meta?.regularMarketOpen ?? latest?.open ?? price);
        const dayHigh = Number(meta?.regularMarketDayHigh ?? latest?.high ?? price);
        const dayLow = Number(meta?.regularMarketDayLow ?? latest?.low ?? price);
        const week52High = meta?.fiftyTwoWeekHigh != null ? Number(meta.fiftyTwoWeekHigh) : null;
        const week52Low = meta?.fiftyTwoWeekLow != null ? Number(meta.fiftyTwoWeekLow) : null;
        const volume = Number(meta?.regularMarketVolume ?? latest?.volume ?? 0);
        const change = Number.isFinite(price) && previousClose != null ? price - previousClose : null;
        const changePercent =
          change != null && previousClose != null && previousClose > 0 ? (change / previousClose) * 100 : null;
        const marketTs = meta?.regularMarketTime ? Number(meta.regularMarketTime) * 1000 : (latest?.timestamp ?? Date.now());
        const freshness: DataFreshness = session.isOpen ? 'REALTIME' : 'EOD';

        const quote: NormalizedQuote = {
          symbol: upper,
          price: Number.isFinite(price) ? Number(price.toFixed(2)) : null,
          change: change != null ? Number(change.toFixed(2)) : null,
          changePercent: changePercent != null ? Number(changePercent.toFixed(2)) : null,
          open: Number.isFinite(open) ? Number(open.toFixed(2)) : null,
          previousClose: previousClose != null && Number.isFinite(previousClose) ? Number(previousClose.toFixed(2)) : null,
          dayHigh: Number.isFinite(dayHigh) ? Number(dayHigh.toFixed(2)) : null,
          dayLow: Number.isFinite(dayLow) ? Number(dayLow.toFixed(2)) : null,
          week52High: week52High != null && Number.isFinite(week52High) ? Number(week52High.toFixed(2)) : null,
          week52Low: week52Low != null && Number.isFinite(week52Low) ? Number(week52Low.toFixed(2)) : null,
          volume: Number.isFinite(volume) ? volume : null,
          marketCapCr: null,
          attribution: this.buildAttribution('YAHOO_FINANCE', freshness, marketTs, 92)
        };
        this.quoteCache.set(upper, { expiresAt: Date.now() + ttlMs, quote });
        return quote;
      } catch (err) {
        return {
          symbol: upper,
          price: null,
          change: null,
          changePercent: null,
          open: null,
          previousClose: null,
          dayHigh: null,
          dayLow: null,
          week52High: null,
          week52Low: null,
          volume: null,
          marketCapCr: null,
          attribution: {
            source: 'UNAVAILABLE',
            freshness: 'UNAVAILABLE',
            fetchedAt: Date.now(),
            confidence: 0,
            isStale: true,
            staleReason: err instanceof Error ? err.message : 'Feed unavailable'
          }
        };
      }
    })();

    this.inFlightQuotes.set(upper, work);
    try {
      return await work;
    } finally {
      this.inFlightQuotes.delete(upper);
    }
  }

  async fetchIndexQuotesBatch(definitions: IndianIndexDefinition[]): Promise<
    Array<{ def: IndianIndexDefinition; quote: NormalizedQuote; nseExtra?: any }>
  > {
    // Only probe NSE allIndices with a tight 800ms race if not currently backed off
    const nseMap = new Map<string, any>();
    if (Date.now() >= this.nseBlockedUntil) {
      const nseAll = await Promise.race([
        this.fetchNseJson<{ data?: any[] }>('/api/allIndices', 20_000),
        new Promise<null>(res => setTimeout(() => res(null), 800))
      ]);
      if (nseAll?.data && Array.isArray(nseAll.data)) {
        mergeDynamicNseIndices(nseAll.data);
        for (const row of nseAll.data) {
          if (row.index) nseMap.set(String(row.index).trim().toUpperCase(), row);
        }
      }
    }

    return mapWithConcurrency(definitions, 16, async def => {
      const nseRow = def.nseName ? nseMap.get(def.nseName.toUpperCase()) : undefined;
      if (nseRow && Number.isFinite(Number(nseRow.last))) {
        const last = Number(nseRow.last);
        const prev = Number(nseRow.previousClose ?? last);
        const chg = Number(nseRow.variation ?? last - prev);
        const pct = Number(nseRow.percentChange ?? (prev > 0 ? (chg / prev) * 100 : 0));
        const session = getMarketSessionStatus('NIFTY50');
        const quote: NormalizedQuote = {
          symbol: def.id,
          price: Number(last.toFixed(2)),
          change: Number(chg.toFixed(2)),
          changePercent: Number(pct.toFixed(2)),
          open: nseRow.open != null ? Number(nseRow.open) : null,
          previousClose: Number.isFinite(prev) ? Number(prev.toFixed(2)) : null,
          dayHigh: nseRow.high != null ? Number(nseRow.high) : null,
          dayLow: nseRow.low != null ? Number(nseRow.low) : null,
          week52High: nseRow.yearHigh != null ? Number(nseRow.yearHigh) : null,
          week52Low: nseRow.yearLow != null ? Number(nseRow.yearLow) : null,
          volume: null,
          marketCapCr: null,
          attribution: this.buildAttribution('NSE_OFFICIAL', session.isOpen ? 'REALTIME' : 'EOD', Date.now(), 98)
        };
        return { def, quote, nseExtra: nseRow };
      }
      const quote = await this.fetchNormalizedQuote(def.id);
      return { def, quote };
    });
  }
}

export const indianDataService = new IndianMarketDataService();
