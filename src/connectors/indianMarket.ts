import { Candle } from '../types';
import { INITIAL_INDIAN_INDEX_CATALOG } from '../india/catalog';
import { indianDataService } from '../india/dataService';

export interface IndianIndexMeta {
  symbol: string;
  displayName: string;
  yahooTicker: string;
  tvSymbol: string;
  exchange: 'NSE' | 'BSE';
  category?: string;
  isCore?: boolean;
}

export const INDIAN_INDEX_CATALOG: IndianIndexMeta[] = INITIAL_INDIAN_INDEX_CATALOG.map(item => ({
  symbol: item.id,
  displayName: item.name,
  yahooTicker: item.yahooTicker,
  tvSymbol: item.tvSymbol,
  exchange: item.exchange,
  category: item.category,
  isCore: Boolean(item.isCore)
}));

const INDEX_BY_SYMBOL = new Map<string, IndianIndexMeta>(
  INDIAN_INDEX_CATALOG.map(item => [item.symbol, item])
);

const ALIAS_TO_INDEX: Record<string, string> = {
  NIFTY: 'NIFTY50',
  NIFTY50: 'NIFTY50',
  'NIFTY 50': 'NIFTY50',
  '^NSEI': 'NIFTY50',
  NSEI: 'NIFTY50',
  BANKNIFTY: 'BANKNIFTY',
  NIFTYBANK: 'BANKNIFTY',
  'BANK NIFTY': 'BANKNIFTY',
  '^NSEBANK': 'BANKNIFTY',
  NSEBANK: 'BANKNIFTY',
  SENSEX: 'SENSEX',
  BSESENSEX: 'SENSEX',
  '^BSESN': 'SENSEX',
  BSESN: 'SENSEX',
  FINNIFTY: 'FINNIFTY',
  CNXFINANCE: 'FINNIFTY',
  'NIFTY_FIN_SERVICE.NS': 'FINNIFTY',
  MIDCPNIFTY: 'MIDCPNIFTY',
  '^NSEMDCP50': 'MIDCPNIFTY',
  INDIAVIX: 'INDIAVIX',
  'INDIA VIX': 'INDIAVIX',
  '^INDIAVIX': 'INDIAVIX'
};

for (const item of INITIAL_INDIAN_INDEX_CATALOG) {
  const id = item.id.toUpperCase();
  ALIAS_TO_INDEX[id] = item.id;
  ALIAS_TO_INDEX[item.name.toUpperCase()] = item.id;
  ALIAS_TO_INDEX[item.name.toUpperCase().replace(/\s+/g, '')] = item.id;
  ALIAS_TO_INDEX[item.yahooTicker.toUpperCase()] = item.id;
  const tvShort = item.tvSymbol.split(':').pop()?.toUpperCase();
  if (tvShort) ALIAS_TO_INDEX[tvShort] = item.id;
  if (item.nseName) {
    ALIAS_TO_INDEX[item.nseName.toUpperCase()] = item.id;
    ALIAS_TO_INDEX[item.nseName.toUpperCase().replace(/\s+/g, '')] = item.id;
  }
}

export function resolveIndianSymbolAlias(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase();
  const noPrefix = cleaned.includes(':') ? cleaned.split(':').pop() || cleaned : cleaned;
  const compact = noPrefix.replace(/\s+/g, '');

  if (ALIAS_TO_INDEX[noPrefix]) return ALIAS_TO_INDEX[noPrefix];
  if (ALIAS_TO_INDEX[compact]) return ALIAS_TO_INDEX[compact];

  if (noPrefix.endsWith('.NS') || noPrefix.endsWith('.BO')) {
    return noPrefix;
  }

  if (cleaned.startsWith('NSE:')) {
    return `${noPrefix}.NS`;
  }
  if (cleaned.startsWith('BSE:')) {
    return `${noPrefix}.BO`;
  }

  return null;
}

export function isIndianMarketSymbol(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  const noPrefix = upper.includes(':') ? upper.split(':').pop() || upper : upper;
  return (
    INDEX_BY_SYMBOL.has(upper) ||
    Boolean(ALIAS_TO_INDEX[noPrefix]) ||
    Boolean(ALIAS_TO_INDEX[noPrefix.replace(/\s+/g, '')]) ||
    upper.endsWith('.NS') ||
    upper.endsWith('.BO') ||
    upper.startsWith('NSE:') ||
    upper.startsWith('BSE:') ||
    upper.startsWith('^')
  );
}

export function getIndianMeta(symbol: string): { yahooTicker: string; tvSymbol: string; displayName: string; exchange: 'NSE' | 'BSE' } {
  const upper = symbol.trim().toUpperCase();
  const resolved = resolveIndianSymbolAlias(upper);
  const known = INDEX_BY_SYMBOL.get(resolved || upper);
  if (known) {
    return { yahooTicker: known.yahooTicker, tvSymbol: known.tvSymbol, displayName: known.displayName, exchange: known.exchange };
  }
  if (upper.endsWith('.NS')) {
    const base = upper.slice(0, -3);
    return { yahooTicker: upper, tvSymbol: `NSE:${base}`, displayName: `${base} (NSE)`, exchange: 'NSE' };
  }
  if (upper.endsWith('.BO')) {
    const base = upper.slice(0, -3);
    return { yahooTicker: upper, tvSymbol: `BSE:${base}`, displayName: `${base} (BSE)`, exchange: 'BSE' };
  }
  return { yahooTicker: upper, tvSymbol: `NSE:${upper}`, displayName: upper, exchange: 'NSE' };
}

function mapTimeframeToYahoo(timeframe: string): { interval: string; range: string; bucketMinutes: number } {
  switch (timeframe) {
    case '1m':
      return { interval: '1m', range: '5d', bucketMinutes: 1 };
    case '3m':
      return { interval: '1m', range: '5d', bucketMinutes: 3 };
    case '5m':
      return { interval: '5m', range: '30d', bucketMinutes: 5 };
    case '15m':
      return { interval: '15m', range: '60d', bucketMinutes: 15 };
    case '30m':
      return { interval: '30m', range: '60d', bucketMinutes: 30 };
    case '1h':
      return { interval: '60m', range: '90d', bucketMinutes: 60 };
    case '4h':
      return { interval: '60m', range: '180d', bucketMinutes: 240 };
    case '1d':
    default:
      return { interval: '1d', range: '2y', bucketMinutes: 0 };
  }
}

function aggregateCandlesByBucket(candles: Candle[], bucketMinutes: number): Candle[] {
  if (bucketMinutes <= 0 || candles.length === 0) return candles;
  const bucketMs = bucketMinutes * 60_000;
  const buckets = new Map<number, Candle>();

  for (const c of candles) {
    const bucketTs = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const existing = buckets.get(bucketTs);
    if (!existing) {
      buckets.set(bucketTs, {
        timestamp: bucketTs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Fetches live OHLCV candles and quotes for Indian market indices (NIFTY50, BANKNIFTY,
 * SENSEX, FINNIFTY, INDIAVIX) and NSE/BSE equities via Yahoo Finance public chart API.
 */
export class IndianMarketConnector {
  private cache = new Map<string, { expiresAt: number; candles: Candle[]; meta: any }>();

  private async fetchYahooChart(yahooTicker: string, interval: string, range: string): Promise<{ candles: Candle[]; meta: any }> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}&includePrePost=false`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });
    if (!res.ok) {
      throw new Error(`Indian market feed HTTP ${res.status} for ${yahooTicker}`);
    }
    const json = (await res.json()) as any;
    const result = json?.chart?.result?.[0];
    if (!result) {
      const errDesc = json?.chart?.error?.description || `No data returned for ${yahooTicker}`;
      throw new Error(errDesc);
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

    if (candles.length === 0) {
      throw new Error(`Empty candle series for ${yahooTicker}`);
    }

    return { candles, meta: result.meta || {} };
  }

  async fetchCandles(symbol: string, timeframe: string = '1h', limit: number = 260): Promise<Candle[]> {
    const { yahooTicker } = getIndianMeta(symbol);
    const { interval, range, bucketMinutes } = mapTimeframeToYahoo(timeframe);
    const cacheKey = `${yahooTicker}:${timeframe}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.candles.slice(-limit);
    }

    const { candles: rawCandles, meta } = await this.fetchYahooChart(yahooTicker, interval, range);
    const aggregated = aggregateCandlesByBucket(rawCandles, bucketMinutes);

    this.cache.set(cacheKey, {
      expiresAt: Date.now() + 4000,
      candles: aggregated,
      meta
    });

    return aggregated.slice(-limit);
  }

  async fetchFastPrice(symbol: string): Promise<number | null> {
    try {
      const q = await indianDataService.fetchNormalizedQuote(symbol);
      if (q.price != null && Number.isFinite(q.price)) return q.price;
      const { yahooTicker } = getIndianMeta(symbol);
      const { meta, candles } = await this.fetchYahooChart(yahooTicker, '1m', '1d');
      return Number(meta?.regularMarketPrice ?? candles[candles.length - 1]?.close) || null;
    } catch {
      return null;
    }
  }

  async fetchTicker(symbol: string) {
    const q = await indianDataService.fetchNormalizedQuote(symbol);
    if (q.price != null && q.changePercent != null) {
      return {
        last: q.price,
        percentage: q.changePercent,
        high: q.dayHigh ?? q.price,
        low: q.dayLow ?? q.price,
        baseVolume: q.volume ?? 0,
        currency: 'INR'
      };
    }

    const { yahooTicker } = getIndianMeta(symbol);
    const { meta, candles } = await this.fetchYahooChart(yahooTicker, '1d', '5d');
    const last = Number(meta?.regularMarketPrice ?? candles[candles.length - 1].close);
    const prevCandle = candles.length > 1 ? candles[candles.length - 2] : candles[candles.length - 1];
    const prevClose = Number(prevCandle.close || last);
    const percentage = prevClose > 0 ? ((last - prevClose) / prevClose) * 100 : 0;

    return {
      last,
      percentage: Number(percentage.toFixed(2)),
      high: Number(meta?.regularMarketDayHigh ?? candles[candles.length - 1].high),
      low: Number(meta?.regularMarketDayLow ?? candles[candles.length - 1].low),
      baseVolume: Number(meta?.regularMarketVolume ?? candles[candles.length - 1].volume ?? 0),
      currency: meta?.currency || 'INR'
    };
  }
}
