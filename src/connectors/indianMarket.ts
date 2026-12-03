import { Candle } from '../types';

export interface IndianIndexMeta {
  symbol: string;
  displayName: string;
  yahooTicker: string;
  tvSymbol: string;
  exchange: 'NSE' | 'BSE';
}

export const INDIAN_INDEX_CATALOG: IndianIndexMeta[] = [
  { symbol: 'NIFTY50', displayName: 'NIFTY 50', yahooTicker: '^NSEI', tvSymbol: 'NSE:NIFTY', exchange: 'NSE' },
  { symbol: 'BANKNIFTY', displayName: 'BANK NIFTY', yahooTicker: '^NSEBANK', tvSymbol: 'NSE:BANKNIFTY', exchange: 'NSE' },
  { symbol: 'SENSEX', displayName: 'BSE SENSEX', yahooTicker: '^BSESN', tvSymbol: 'BSE:SENSEX', exchange: 'BSE' },
  { symbol: 'FINNIFTY', displayName: 'FIN NIFTY', yahooTicker: 'NIFTY_FIN_SERVICE.NS', tvSymbol: 'NSE:CNXFINANCE', exchange: 'NSE' },
  { symbol: 'MIDCPNIFTY', displayName: 'MIDCAP NIFTY', yahooTicker: '^NSEMDCP50', tvSymbol: 'NSE:MIDCPNIFTY', exchange: 'NSE' },
  { symbol: 'INDIAVIX', displayName: 'INDIA VIX', yahooTicker: '^INDIAVIX', tvSymbol: 'NSE:INDIAVIX', exchange: 'NSE' }
];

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
  return INDEX_BY_SYMBOL.has(upper) || upper.endsWith('.NS') || upper.endsWith('.BO') || upper.startsWith('^');
}

export function getIndianMeta(symbol: string): { yahooTicker: string; tvSymbol: string; displayName: string } {
  const upper = symbol.trim().toUpperCase();
  const known = INDEX_BY_SYMBOL.get(upper);
  if (known) {
    return { yahooTicker: known.yahooTicker, tvSymbol: known.tvSymbol, displayName: known.displayName };
  }
  if (upper.endsWith('.NS')) {
    const base = upper.slice(0, -3);
    return { yahooTicker: upper, tvSymbol: `NSE:${base}`, displayName: `${base} (NSE)` };
  }
  if (upper.endsWith('.BO')) {
    const base = upper.slice(0, -3);
    return { yahooTicker: upper, tvSymbol: `BSE:${base}`, displayName: `${base} (BSE)` };
  }
  return { yahooTicker: upper, tvSymbol: `NSE:${upper}`, displayName: upper };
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
      const { yahooTicker } = getIndianMeta(symbol);
      const { meta, candles } = await this.fetchYahooChart(yahooTicker, '1m', '1d');
      return Number(meta?.regularMarketPrice ?? candles[candles.length - 1]?.close) || null;
    } catch {
      return null;
    }
  }

  async fetchTicker(symbol: string) {
    const { yahooTicker } = getIndianMeta(symbol);
    const { meta, candles } = await this.fetchYahooChart(yahooTicker, '5m', '5d');
    const last = Number(meta?.regularMarketPrice ?? candles[candles.length - 1].close);
    const prevClose = Number(meta?.chartPreviousClose ?? meta?.previousClose ?? candles[0].open);
    const percentage = prevClose > 0 ? ((last - prevClose) / prevClose) * 100 : 0;
    const dayHigh = Number(meta?.regularMarketDayHigh ?? Math.max(...candles.slice(-78).map(c => c.high)));
    const dayLow = Number(meta?.regularMarketDayLow ?? Math.min(...candles.slice(-78).map(c => c.low)));
    const dayVol = Number(meta?.regularMarketVolume ?? candles.slice(-78).reduce((s, c) => s + c.volume, 0));

    return {
      last,
      percentage,
      high: dayHigh,
      low: dayLow,
      baseVolume: dayVol,
      currency: meta?.currency || 'INR'
    };
  }
}
