import ccxt, { Exchange } from 'ccxt';
import { indianDataService } from '../india/dataService';
import { hydrateInstrumentFromCcxtMarket, resolveInstrument } from '../config/instruments';
import { sharedCandleSync } from './candleSync';
import { Candle } from '../types';
import { IndianMarketConnector, isIndianMarketSymbol } from './indianMarket';
import { BinanceWsStreamManager } from './wsStream';

function isGoldSymbol(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  return upper === 'XAU/USD' || upper === 'XAUUSD' || upper === 'XAU/USDT' || upper === 'GOLD';
}

function getYahooFallbackSymbols(symbol: string): string[] {
  const upper = symbol.trim().toUpperCase();
  if (isGoldSymbol(upper)) return ['GC=F', 'XAUUSD=X'];
  if (upper.startsWith('BTC/')) return ['BTC-USD'];
  if (upper.startsWith('ETH/')) return ['ETH-USD'];
  if (upper.startsWith('SOL/')) return ['SOL-USD'];
  if (upper.startsWith('BNB/')) return ['BNB-USD'];
  if (upper.startsWith('XRP/')) return ['XRP-USD'];
  return [];
}

export interface InstrumentConstraints {
  symbol: string;
  tickSize: number;
  stepSize: number;
  minQty: number;
  minNotional: number;
}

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
  private constraintsCache = new Map<string, InstrumentConstraints>();
  private marketsLoaded = { spot: false, future: false };
  private indianMarket = new IndianMarketConnector();
  private wsManager: BinanceWsStreamManager | null;
  private binanceRestCooldownUntil = 0;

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
    const inst = resolveInstrument(symbol);
    if (inst?.marketType === 'binance_futures') {
      return { client: this.futureExchange, marketSymbol: inst.ccxtSymbol, isFuture: true, restSymbol: inst.restSymbol };
    }
    const upper = symbol.trim().toUpperCase();
    if (upper.includes(':') && !upper.startsWith('NSE:') && !upper.startsWith('BSE:') && !upper.startsWith('BINANCE:')) {
      const clean = upper.split(':')[0].replace('/', '');
      return { client: this.futureExchange, marketSymbol: upper, isFuture: true, restSymbol: clean };
    }
    const fallbackRest = upper.replace('/', '');
    return {
      client: this.spotExchange,
      marketSymbol: inst?.ccxtSymbol || upper,
      isFuture: false,
      restSymbol: inst?.restSymbol || fallbackRest
    };
  }

  private recordBinanceCooldown(statusOrText: number | string): void {
    const now = Date.now();
    if (typeof statusOrText === 'string') {
      const m = statusOrText.match(/banned until (\d{10,15})/i);
      if (m) {
        const until = Number(m[1]);
        this.binanceRestCooldownUntil = Math.max(
          this.binanceRestCooldownUntil,
          Math.min(now + 15 * 60_000, Math.max(now + 60_000, until))
        );
        return;
      }
      if (/418|429|-1003|too many requests|teapot/i.test(statusOrText)) {
        this.binanceRestCooldownUntil = Math.max(this.binanceRestCooldownUntil, now + 90_000);
      }
      return;
    }
    if (statusOrText === 418 || statusOrText === 429) {
      this.binanceRestCooldownUntil = Math.max(this.binanceRestCooldownUntil, now + (statusOrText === 418 ? 120_000 : 45_000));
    }
  }

  private async fetchWithRetry(url: string, retries = 2, timeoutMs = 7000): Promise<Response | null> {
    if (url.includes('binance.com') && Date.now() < this.binanceRestCooldownUntil) {
      return null;
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (res.ok) return res;
        if (res.status === 418 || res.status === 429) {
          const bodyTxt = await res.text().catch(() => '');
          this.recordBinanceCooldown(bodyTxt || res.status);
          return null;
        }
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

    if (this.wsManager) {
      this.wsManager.ensureKlineStream(symbol, timeframe);
      if (limit <= 2) {
        const wsCandle = this.wsManager.getFreshLatestCandle(symbol, timeframe);
        if (wsCandle) {
          return [wsCandle];
        }
      }
    }
    if (Date.now() < this.binanceRestCooldownUntil) {
      return null;
    }

    const { isFuture, restSymbol } = this.resolveTarget(symbol);
    const base = isFuture
      ? 'https://fapi.binance.com/fapi/v1/klines'
      : 'https://api.binance.com/api/v3/klines';
    const maxBatch = isFuture ? 1500 : 1000;
    const targetLimit = Math.min(5000, Math.max(1, limit));

    const allRows: Candle[] = [];
    let endTime: number | undefined;
    let remaining = targetLimit;
    let batches = 0;

    while (remaining > 0 && batches < 6) {
      const batchLimit = Math.min(remaining, maxBatch);
      const url = `${base}?symbol=${encodeURIComponent(restSymbol)}&interval=${encodeURIComponent(timeframe)}&limit=${batchLimit}${endTime ? `&endTime=${endTime}` : ''}`;
      const res = await this.fetchWithRetry(url, 1);
      if (!res) break;
      const raw = (await res.json()) as any[][];
      if (!Array.isArray(raw) || raw.length === 0) break;

      const parsed = raw.map(row => ({
        timestamp: Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volume: Number(row[5])
      }));
      allRows.unshift(...parsed);
      remaining -= parsed.length;
      batches++;
      if (raw.length < batchLimit) break;
      endTime = parsed[0].timestamp - 1;
    }

    if (allRows.length === 0) return null;
    const deduped = new Map<number, Candle>();
    for (const c of allRows) deduped.set(c.timestamp, c);
    return Array.from(deduped.values()).sort((a, b) => a.timestamp - b.timestamp).slice(-targetLimit);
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
    if (res) {
      const data = (await res.json()) as { price?: string };
      const parsed = data.price ? Number(data.price) : null;
      if (parsed !== null && Number.isFinite(parsed)) {
        this.priceCache.set(symbol, { price: parsed, expiresAt: Date.now() + 1500 });
        return parsed;
      }
    }

    if (isGoldSymbol(symbol) || getYahooFallbackSymbols(symbol).length > 0) {
      for (const ySym of getYahooFallbackSymbols(symbol)) {
        const yahooQ = await indianDataService.fetchNormalizedQuote(ySym).catch(() => null);
        if (yahooQ?.price != null && Number.isFinite(yahooQ.price)) {
          this.priceCache.set(symbol, { price: yahooQ.price, expiresAt: Date.now() + 3000 });
          return yahooQ.price;
        }
      }
    }
    return null;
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
        sharedCandleSync.seedCandles(symbol, timeframe, candles, Math.max(limit, 500));
      }
      return candles;
    }

    // WS-first sliding candle store: serve seeded bars + live WS @kline updates without REST polling
    if (this.wsManager) {
      this.wsManager.ensureKlineStream(symbol, timeframe);
      const wsSeeded = sharedCandleSync.getCandles(symbol, timeframe, limit, 10 * 60_000);
      if (wsSeeded && wsSeeded.length >= Math.min(limit, 30)) {
        return wsSeeded;
      }
    }

    let candles = await this.fetchFastKlines(symbol, timeframe, limit).catch(() => null);
    if (!candles || candles.length === 0) {
      try {
        if (this.exchangeId === 'binance' && Date.now() < this.binanceRestCooldownUntil) {
          throw new Error('Binance REST cooldown active');
        }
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
      } catch (err: any) {
        this.recordBinanceCooldown(err?.message || String(err));
        for (const ySym of getYahooFallbackSymbols(symbol)) {
          const yahooRes = await indianDataService.fetchCandles(ySym, timeframe, Math.min(limit, 700)).catch(() => null);
          if (yahooRes?.candles && yahooRes.candles.length > 0) {
            candles = yahooRes.candles;
            break;
          }
        }
        if ((!candles || candles.length === 0) && isGoldSymbol(symbol) && Date.now() >= this.binanceRestCooldownUntil) {
          try {
            const rawPaxg = await this.spotExchange.fetchOHLCV('PAXG/USDT', timeframe, undefined, limit);
            candles = rawPaxg.map(([timestamp, open, high, low, close, volume]) => ({
              timestamp: Number(timestamp),
              open: Number(open),
              high: Number(high),
              low: Number(low),
              close: Number(close),
              volume: Number(volume)
            }));
          } catch {
            // Ignore PAXG REST failure during Binance rate-limit/418
          }
        }
        if ((!candles || candles.length === 0) && cached?.data && cached.data.length > 0) {
          candles = cached.data;
        }
        if (!candles || candles.length === 0) {
          throw err;
        }
      }
    }

    // Cache full historical queries briefly (15s) to avoid redundant REST calls & 418 bans
    if (limit >= 50 && candles.length > 0) {
      sharedCandleSync.seedCandles(symbol, timeframe, candles, Math.max(limit, 500));
      this.candleCache.set(cacheKey, {
        expiresAt: Date.now() + 15000,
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
    try {
      if (this.exchangeId === 'binance' && Date.now() < this.binanceRestCooldownUntil) {
        throw new Error('Binance REST cooldown active');
      }
      return await client.fetchTicker(marketSymbol);
    } catch (err: any) {
      this.recordBinanceCooldown(err?.message || String(err));
      for (const ySym of getYahooFallbackSymbols(symbol)) {
        const q = await indianDataService.fetchNormalizedQuote(ySym).catch(() => null);
        if (q?.price != null) {
          return {
            last: q.price,
            percentage: q.changePercent ?? 0,
            high: q.dayHigh ?? q.price,
            low: q.dayLow ?? q.price,
            baseVolume: q.volume ?? 0
          };
        }
      }
      if (isGoldSymbol(symbol)) {
        try {
          return await this.spotExchange.fetchTicker('PAXG/USDT');
        } catch {
          // Ignore PAXG REST failure during Binance rate-limit/418
        }
      }
      const fast = await this.fetchFastPrice(symbol).catch(() => null);
      if (fast != null) {
        return { last: fast, percentage: 0, high: fast, low: fast, baseVolume: 0 };
      }
      throw err;
    }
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

  /**
   * Resolves exchange-native tickSize, stepSize, minQty, and minNotional for a symbol
   * using CCXT market metadata when available, with safe asset-class fallbacks.
   */
  async getInstrumentConstraints(symbol: string): Promise<InstrumentConstraints> {
    const cached = this.constraintsCache.get(symbol);
    if (cached) return cached;

    const upper = symbol.trim().toUpperCase();
    const fallback: InstrumentConstraints = isIndianMarketSymbol(symbol)
      ? { symbol, tickSize: 0.05, stepSize: 1, minQty: 1, minNotional: 100 }
      : upper.includes('XAU') || upper.includes('GOLD')
        ? { symbol, tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 10 }
        : upper.startsWith('BTC/')
          ? { symbol, tickSize: 0.01, stepSize: 0.00001, minQty: 0.00001, minNotional: 10 }
          : { symbol, tickSize: 0.0001, stepSize: 0.001, minQty: 0.001, minNotional: 10 };

    if (isIndianMarketSymbol(symbol)) {
      this.constraintsCache.set(symbol, fallback);
      return fallback;
    }

    try {
      const { client, marketSymbol, isFuture } = this.resolveTarget(symbol);
      const key = isFuture ? 'future' : 'spot';
      if (!this.marketsLoaded[key]) {
        await client.loadMarkets();
        this.marketsLoaded[key] = true;
        for (const m of Object.values(client.markets || {})) {
          hydrateInstrumentFromCcxtMarket(m);
        }
      }
      const market = client.markets?.[marketSymbol];
      if (market) {
        hydrateInstrumentFromCcxtMarket(market);
        const pricePrec = market.precision?.price;
        const amtPrec = market.precision?.amount;
        const tickSize = typeof pricePrec === 'number'
          ? (pricePrec >= 1 ? Math.pow(10, -pricePrec) : pricePrec)
          : fallback.tickSize;
        const stepSize = typeof amtPrec === 'number'
          ? (amtPrec >= 1 ? Math.pow(10, -amtPrec) : amtPrec)
          : fallback.stepSize;
        const resolved: InstrumentConstraints = {
          symbol,
          tickSize: tickSize > 0 ? tickSize : fallback.tickSize,
          stepSize: stepSize > 0 ? stepSize : fallback.stepSize,
          minQty: Math.max(stepSize > 0 ? stepSize : fallback.stepSize, market.limits?.amount?.min ?? fallback.minQty),
          minNotional: market.limits?.cost?.min ?? fallback.minNotional
        };
        this.constraintsCache.set(symbol, resolved);
        return resolved;
      }
    } catch {
      // Offline / sandbox fallback to asset-class constraints
    }

    this.constraintsCache.set(symbol, fallback);
    return fallback;
  }
}
