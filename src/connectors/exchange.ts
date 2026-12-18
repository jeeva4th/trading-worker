import ccxt, { Exchange } from 'ccxt';
import { Candle } from '../types';
import { IndianMarketConnector, isIndianMarketSymbol } from './indianMarket';
import { BinanceWsStreamManager } from './wsStream';
import { resolveBinanceTarget } from '../config/instruments';

interface CachedCandles {
  expiresAt: number;
  data: Candle[];
}

export class ExchangeConnector {
  private spotExchange: Exchange;
  private futureExchange: Exchange;
  private exchangeId: string;
  private candleCache = new Map<string, CachedCandles>();
  private priceCache = new Map<string, { expiresAt: number; price: number }>();
  private indianMarket = new IndianMarketConnector();
  private wsManager: BinanceWsStreamManager | null;

  constructor(exchangeId: string = 'binance', enableWebSocket = true) {
    this.exchangeId = exchangeId.toLowerCase();
    const ExchangeClass = (ccxt as any)[exchangeId];
    if (!ExchangeClass) {
      throw new Error(`Exchange ${exchangeId} not supported by CCXT.`);
    }

    this.spotExchange = new ExchangeClass({
      enableRateLimit: true,
      options: { defaultType: 'spot' }
    });

    this.futureExchange = new ExchangeClass({
      enableRateLimit: true,
      options: { defaultType: 'future' }
    });

    this.wsManager = (enableWebSocket && this.exchangeId === 'binance')
      ? new BinanceWsStreamManager()
      : null;
  }

  private resolveTarget(symbol: string): { client: Exchange; marketSymbol: string; isFuture: boolean; restSymbol: string } {
    const t = resolveBinanceTarget(symbol);
    return {
      client: t.isFuture ? this.futureExchange : this.spotExchange,
      marketSymbol: t.ccxtSymbol,
      isFuture: t.isFuture,
      restSymbol: t.restSymbol
    };
  }

  private async fetchWithRetry(url: string, retries = 2, timeoutMs = 7000): Promise<Response | null> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (res.ok) return res;
        if (res.status >= 400 && res.status < 429) return null;
      } catch {
        // Retry with small backoff
      } finally {
        clearTimeout(timer);
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
      }
    }
    return null;
  }

  async fetchFastKlines(symbol: string, timeframe: string, limit: number): Promise<Candle[] | null> {
    if (isIndianMarketSymbol(symbol)) {
      return await this.indianMarket.fetchCandles(symbol, timeframe, limit).catch(() => null);
    }
    if (this.exchangeId !== 'binance') return null;

    if (this.wsManager && limit <= 2) {
      this.wsManager.ensureKlineStream(symbol, timeframe);
      const wsCandle = this.wsManager.getFreshLatestCandle(symbol, timeframe);
      if (wsCandle) {
        return [wsCandle];
      }
    }

    const { isFuture, restSymbol } = this.resolveTarget(symbol);
    const base = isFuture
      ? 'https://fapi.binance.com/fapi/v1/klines'
      : 'https://api.binance.com/api/v3/klines';
    const url = `${base}?symbol=${encodeURIComponent(restSymbol)}&interval=${encodeURIComponent(timeframe)}&limit=${limit}`;

    const res = await this.fetchWithRetry(url, 1);
    if (!res) return null;
    const raw = (await res.json()) as any[][];
    if (!Array.isArray(raw)) return null;

    return raw.map(row => ({
      timestamp: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5])
    }));
  }

  async fetchFastPrice(symbol: string): Promise<number | null> {
    if (isIndianMarketSymbol(symbol)) {
      return await this.indianMarket.fetchFastPrice(symbol);
    }
    if (this.exchangeId !== 'binance') return null;

    if (this.wsManager) {
      this.wsManager.ensureTickerStream(symbol);
      const wsPrice = this.wsManager.getFreshPrice(symbol);
      if (wsPrice !== null) {
        return wsPrice;
      }
    }

    const cached = this.priceCache.get(symbol);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.price;
    }

    const { isFuture, restSymbol } = this.resolveTarget(symbol);
    const base = isFuture
      ? 'https://fapi.binance.com/fapi/v1/ticker/price'
      : 'https://api.binance.com/api/v3/ticker/price';
    const res = await this.fetchWithRetry(`${base}?symbol=${encodeURIComponent(restSymbol)}`, 1, 4500);
    if (!res) return null;
    const data = (await res.json()) as { price?: string };
    const parsed = data.price ? Number(data.price) : null;
    if (parsed !== null && Number.isFinite(parsed)) {
      this.priceCache.set(symbol, { price: parsed, expiresAt: Date.now() + 1500 });
    }
    return parsed;
  }

  async fetchCandles(symbol: string = 'BTC/USDT', timeframe: string = '1h', limit: number = 200): Promise<Candle[]> {
    const cacheKey = `${symbol}:${timeframe}:${limit}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    if (isIndianMarketSymbol(symbol)) {
      const candles = await this.indianMarket.fetchCandles(symbol, timeframe, limit);
      if (limit >= 50) {
        this.candleCache.set(cacheKey, { expiresAt: Date.now() + 5000, data: candles });
      }
      return candles;
    }

    let candles = await this.fetchFastKlines(symbol, timeframe, limit).catch(() => null);
    if (!candles) {
      const { client, marketSymbol } = this.resolveTarget(symbol);
      const raw = await client.fetchOHLCV(marketSymbol, timeframe, undefined, limit);
      candles = raw.map(([timestamp, open, high, low, close, volume]) => ({
        timestamp: Number(timestamp),
        open: Number(open),
        high: Number(high),
        low: Number(low),
        close: Number(close),
        volume: Number(volume)
      }));
    }

    // Cache full historical queries briefly (5s) to avoid redundant downloads across endpoints
    if (limit >= 50) {
      this.candleCache.set(cacheKey, {
        expiresAt: Date.now() + 5000,
        data: candles
      });
    }

    return candles;
  }

  async fetchTicker(symbol: string = 'BTC/USDT') {
    if (isIndianMarketSymbol(symbol)) {
      return await this.indianMarket.fetchTicker(symbol);
    }
    const { client, marketSymbol, isFuture, restSymbol } = this.resolveTarget(symbol);
    if (this.exchangeId === 'binance') {
      try {
        const base = isFuture
          ? 'https://fapi.binance.com/fapi/v1/ticker/24hr'
          : 'https://api.binance.com/api/v3/ticker/24hr';
        const res = await this.fetchWithRetry(`${base}?symbol=${encodeURIComponent(restSymbol)}`, 1);
        if (res) {
          const d = (await res.json()) as any;
          return {
            last: Number(d.lastPrice),
            percentage: Number(d.priceChangePercent),
            high: Number(d.highPrice),
            low: Number(d.lowPrice),
            baseVolume: Number(d.volume)
          };
        }
      } catch {
        // Fallback to CCXT below
      }
    }
    return await client.fetchTicker(marketSymbol);
  }

  /** CCXT markets for registry precision hydration (spot + futures merged). */
  async loadMarketsForHydration(): Promise<Record<string, any>> {
    const [spot, futures] = await Promise.allSettled([
      this.spotExchange.loadMarkets(),
      this.futureExchange.loadMarkets()
    ]);
    return {
      ...(spot.status === 'fulfilled' ? spot.value : {}),
      ...(futures.status === 'fulfilled' ? futures.value : {})
    };
  }

  getStreamStats() {
    return {
      wsActiveStreams: this.wsManager ? this.wsManager.getActiveStreamCount() : 0,
      cachedCandleSeries: this.candleCache.size
    };
  }

  getExchangeName(): string {
    return this.spotExchange.name || 'Exchange';
  }
}
