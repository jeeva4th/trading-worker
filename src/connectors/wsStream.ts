import { Candle } from '../types';
import { resolveBinanceTarget } from '../config/instruments';
import { sharedCandleSync } from './candleSync';

interface WsPriceEntry {
  price: number;
  updatedAt: number;
}

interface WsKlineEntry {
  candle: Candle;
  updatedAt: number;
}

export interface WsAggTradeItem {
  id: number;
  price: number;
  qty: number;
  usd: number;
  side: 'BUY' | 'SELL';
  time: number;
  isMakerBuyer: boolean;
}

export interface WsDepthEntry {
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  updatedAt: number;
}

export interface WsLiquidationItem {
  symbol: string;
  side: 'LONG' | 'SHORT';
  price: number;
  qty: number;
  usd: number;
  time: number;
}

interface ActiveStream {
  key: string;
  url: string;
  ws: WebSocket | null;
  reconnectAttempts: number;
  reconnectTimer: NodeJS.Timeout | null;
  lastUsedAt: number;
  closedByOwner: boolean;
}

/**
 * Lightweight Binance Spot & Futures WebSocket stream cache with automatic
 * exponential-backoff reconnection and idle cleanup. Falls back gracefully to REST
 * whenever a stream is warming up or disconnected.
 */
export class BinanceWsStreamManager {
  private prices = new Map<string, WsPriceEntry>();
  private klines = new Map<string, WsKlineEntry>();
  private aggTrades = new Map<string, WsAggTradeItem[]>();
  private depths = new Map<string, WsDepthEntry>();
  private liquidations = new Map<string, WsLiquidationItem[]>();
  private streams = new Map<string, ActiveStream>();
  private gcTimer: NodeJS.Timeout | null = null;

  constructor(private idleTtlMs = 120_000) {
    this.gcTimer = setInterval(() => this.pruneIdleStreams(), 30_000);
    this.gcTimer.unref?.();
  }

  private toRestKey(symbol: string): { restSymbol: string; isFuture: boolean } {
    const t = resolveBinanceTarget(symbol);
    return { restSymbol: t.restSymbol, isFuture: t.isFuture };
  }

  ensureTickerStream(symbol: string): void {
    if (typeof WebSocket !== 'function') return;
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const key = `ticker:${isFuture ? 'fut' : 'spot'}:${restSymbol}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const base = isFuture ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
    const url = `${base}/${restSymbol.toLowerCase()}@miniTicker`;
    this.openStream(key, url, data => {
      const closePrice = Number(data?.c);
      if (Number.isFinite(closePrice) && closePrice > 0) {
        this.prices.set(`${isFuture ? 'fut' : 'spot'}:${restSymbol}`, {
          price: closePrice,
          updatedAt: Date.now()
        });
      }
    });
  }

  ensureKlineStream(symbol: string, timeframe: string): void {
    if (typeof WebSocket !== 'function') return;
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const key = `kline:${isFuture ? 'fut' : 'spot'}:${restSymbol}:${timeframe}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const base = isFuture ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
    const url = `${base}/${restSymbol.toLowerCase()}@kline_${timeframe}`;
    this.openStream(key, url, data => {
      const k = data?.k;
      if (!k) return;
      const candle: Candle = {
        timestamp: Number(k.t),
        open: Number(k.o),
        high: Number(k.h),
        low: Number(k.l),
        close: Number(k.c),
        volume: Number(k.v)
      };
      if (Number.isFinite(candle.close) && candle.close > 0) {
        const pKey = `${isFuture ? 'fut' : 'spot'}:${restSymbol}`;
        this.prices.set(pKey, { price: candle.close, updatedAt: Date.now() });
        this.klines.set(`${pKey}:${timeframe}`, { candle, updatedAt: Date.now() });
        sharedCandleSync.upsertLiveCandle(symbol, timeframe, candle);
      }
    });
  }

  getFreshPrice(symbol: string, maxAgeMs = 3000): number | null {
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const entry = this.prices.get(`${isFuture ? 'fut' : 'spot'}:${restSymbol}`);
    if (entry && Date.now() - entry.updatedAt <= maxAgeMs) {
      return entry.price;
    }
    return null;
  }

  getFreshLatestCandle(symbol: string, timeframe: string, maxAgeMs = 4000): Candle | null {
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const entry = this.klines.get(`${isFuture ? 'fut' : 'spot'}:${restSymbol}:${timeframe}`);
    if (entry && Date.now() - entry.updatedAt <= maxAgeMs) {
      return entry.candle;
    }
    return null;
  }

  /**
   * Opens live Order Flow streams (@aggTrade + @depth20@100ms, plus @forceOrder on futures,
   * and companion perp/spot @aggTrade for Spot-vs-Perp CVD accuracy).
   */
  ensureOrderFlowStreams(symbol: string): void {
    if (typeof WebSocket !== 'function') return;
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    if (!restSymbol || !restSymbol.endsWith('USDT')) return;

    this.ensureAggTradeChannel(restSymbol, isFuture);
    this.ensureDepthChannel(restSymbol, isFuture);
    // Automatic Bybit v5 public WebSocket failover for L2 depth & trades if Binance stalls/418s
    if (restSymbol !== 'XAUUSDT') {
      this.ensureBybitFailoverChannels(restSymbol, isFuture);
    }

    // Companion market @aggTrade for real Spot vs Perp CVD comparison
    if (!isFuture) {
      this.ensureAggTradeChannel(restSymbol, true);
      this.ensureForceOrderChannel(restSymbol);
    } else {
      this.ensureForceOrderChannel(restSymbol);
      if (restSymbol !== 'XAUUSDT') {
        this.ensureAggTradeChannel(restSymbol, false);
      }
    }
  }

  private ensureAggTradeChannel(restSymbol: string, isFuture: boolean): void {
    const market = isFuture ? 'fut' : 'spot';
    const key = `aggTrade:${market}:${restSymbol}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const base = isFuture ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
    const url = `${base}/${restSymbol.toLowerCase()}@aggTrade`;
    this.openStream(key, url, data => {
      const p = Number(data?.p);
      const q = Number(data?.q);
      if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) return;
      const isMakerBuyer = Boolean(data?.m); // m=true -> seller is aggressor
      const item: WsAggTradeItem = {
        id: Number(data?.a ?? 0),
        price: p,
        qty: q,
        usd: p * q,
        side: isMakerBuyer ? 'SELL' : 'BUY',
        time: Number(data?.T ?? data?.E ?? Date.now()),
        isMakerBuyer
      };
      const bufKey = `${market}:${restSymbol}`;
      let list = this.aggTrades.get(bufKey);
      if (!list) {
        list = [];
        this.aggTrades.set(bufKey, list);
      }
      list.push(item);
      if (list.length > 3000) list.splice(0, list.length - 3000);
      this.prices.set(bufKey, { price: p, updatedAt: Date.now() });
    });
  }

  private ensureDepthChannel(restSymbol: string, isFuture: boolean): void {
    const market = isFuture ? 'fut' : 'spot';
    const key = `depth20:${market}:${restSymbol}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const base = isFuture ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
    const url = `${base}/${restSymbol.toLowerCase()}@depth20@100ms`;
    this.openStream(key, url, data => {
      const rawBids = data?.b ?? data?.bids;
      const rawAsks = data?.a ?? data?.asks;
      if (!Array.isArray(rawBids) || !Array.isArray(rawAsks)) return;
      const bids: Array<[number, number]> = [];
      const asks: Array<[number, number]> = [];
      for (const [ps, qs] of rawBids) {
        const p = Number(ps);
        const q = Number(qs);
        if (Number.isFinite(p) && Number.isFinite(q) && q > 0) bids.push([p, q]);
      }
      for (const [ps, qs] of rawAsks) {
        const p = Number(ps);
        const q = Number(qs);
        if (Number.isFinite(p) && Number.isFinite(q) && q > 0) asks.push([p, q]);
      }
      if (bids.length && asks.length) {
        this.depths.set(`${market}:${restSymbol}`, {
          bids,
          asks,
          updatedAt: Date.now()
        });
      }
    });
  }

  private ensureForceOrderChannel(restSymbol: string): void {
    const key = `forceOrder:fut:${restSymbol}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const url = `wss://fstream.binance.com/ws/${restSymbol.toLowerCase()}@forceOrder`;
    this.openStream(key, url, data => {
      const o = data?.o;
      if (!o) return;
      const p = Number(o.ap || o.p);
      const q = Number(o.z || o.q);
      if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) return;
      // Binance forceOrder: S === 'SELL' means a LONG position was forced to sell (long liquidation)
      const liqSide: 'LONG' | 'SHORT' = String(o.S).toUpperCase() === 'SELL' ? 'LONG' : 'SHORT';
      const item: WsLiquidationItem = {
        symbol: String(o.s || restSymbol),
        side: liqSide,
        price: p,
        qty: q,
        usd: p * q,
        time: Number(o.T ?? data?.E ?? Date.now())
      };
      let list = this.liquidations.get(restSymbol);
      if (!list) {
        list = [];
        this.liquidations.set(restSymbol, list);
      }
      list.push(item);
      if (list.length > 200) list.splice(0, list.length - 200);
    });
  }

  private ensureBybitFailoverChannels(restSymbol: string, isFuture: boolean): void {
    const key = `bybit:${isFuture ? 'linear' : 'spot'}:${restSymbol}`;
    const existing = this.streams.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return;
    }
    const url = isFuture ? 'wss://stream.bybit.com/v5/public/linear' : 'wss://stream.bybit.com/v5/public/spot';
    const market = isFuture ? 'fut' : 'spot';
    const depthTopic = `orderbook.50.${restSymbol}`;
    const tradeTopic = `publicTrade.${restSymbol}`;
    const stream: ActiveStream = {
      key,
      url,
      ws: null,
      reconnectAttempts: 0,
      reconnectTimer: null,
      lastUsedAt: Date.now(),
      closedByOwner: false
    };
    this.streams.set(key, stream);
    const connect = () => {
      if (stream.closedByOwner) return;
      try {
        const ws = new WebSocket(url);
        stream.ws = ws;
        ws.addEventListener('open', () => {
          stream.reconnectAttempts = 0;
          try {
            ws.send(JSON.stringify({ op: 'subscribe', args: [depthTopic, tradeTopic] }));
          } catch { /* ignore */ }
        });
        ws.addEventListener('message', ev => {
          try {
            const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
            const topic = String(msg?.topic || '');
            // Only populate fallback cache if Binance primary data is stale/missing
            if (topic.startsWith('orderbook.')) {
              const cur = this.depths.get(`${market}:${restSymbol}`);
              if (!cur || Date.now() - cur.updatedAt > 4000) {
                const bids = Array.isArray(msg?.data?.b)
                  ? msg.data.b.map((r: any) => [Number(r[0]), Number(r[1])] as [number, number]).filter((r: [number, number]) => r[0] > 0 && r[1] > 0)
                  : [];
                const asks = Array.isArray(msg?.data?.a)
                  ? msg.data.a.map((r: any) => [Number(r[0]), Number(r[1])] as [number, number]).filter((r: [number, number]) => r[0] > 0 && r[1] > 0)
                  : [];
                if (bids.length && asks.length) {
                  this.depths.set(`${market}:${restSymbol}`, { bids, asks, updatedAt: Date.now() });
                }
              }
            } else if (topic.startsWith('publicTrade.') && Array.isArray(msg?.data)) {
              const dKey = `${market}:${restSymbol}`;
              let list = this.aggTrades.get(dKey);
              const primaryFresh = list && list.length > 0 && Date.now() - list[list.length - 1].time < 4000;
              if (!primaryFresh) {
                if (!list) {
                  list = [];
                  this.aggTrades.set(dKey, list);
                }
                for (const t of msg.data) {
                  const p = Number(t?.p);
                  const q = Number(t?.v);
                  const time = Number(t?.T || Date.now());
                  if (Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0) {
                    const isMakerBuyer = String(t?.S) === 'Sell';
                    list.push({
                      id: Number(t?.i || time),
                      price: p,
                      qty: q,
                      usd: p * q,
                      side: isMakerBuyer ? 'SELL' : 'BUY',
                      time,
                      isMakerBuyer
                    });
                    this.prices.set(dKey, { price: p, updatedAt: Date.now() });
                  }
                }
                if (list.length > 2500) list.splice(0, list.length - 2500);
              }
            }
          } catch { /* ignore malformed frame */ }
        });
        ws.addEventListener('close', () => {
          stream.ws = null;
          if (!stream.closedByOwner) {
            const delay = Math.min(30_000, 1500 * Math.pow(2, stream.reconnectAttempts++));
            stream.reconnectTimer = setTimeout(connect, delay);
            stream.reconnectTimer.unref?.();
          }
        });
        ws.addEventListener('error', () => { try { ws.close(); } catch { /* ignore */ } });
      } catch {
        const delay = Math.min(30_000, 2000 * Math.pow(2, stream.reconnectAttempts++));
        stream.reconnectTimer = setTimeout(connect, delay);
        stream.reconnectTimer.unref?.();
      }
    };
    connect();
  }

  getRecentAggTrades(symbol: string, market?: 'spot' | 'fut', maxAgeMs = 15 * 60_000): WsAggTradeItem[] {
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const m = market ?? (isFuture ? 'fut' : 'spot');
    const list = this.aggTrades.get(`${m}:${restSymbol}`);
    if (!list || list.length === 0) return [];
    const cutoff = Date.now() - maxAgeMs;
    return list.filter(t => t.time >= cutoff);
  }

  getFreshDepth(symbol: string, maxAgeMs = 2500): WsDepthEntry | null {
    const { restSymbol, isFuture } = this.toRestKey(symbol);
    const entry = this.depths.get(`${isFuture ? 'fut' : 'spot'}:${restSymbol}`);
    if (entry && Date.now() - entry.updatedAt <= maxAgeMs) {
      return entry;
    }
    return null;
  }

  getRecentLiquidations(symbol: string, maxAgeMs = 30 * 60_000): WsLiquidationItem[] {
    const { restSymbol } = this.toRestKey(symbol);
    const list = this.liquidations.get(restSymbol);
    if (!list || list.length === 0) return [];
    const cutoff = Date.now() - maxAgeMs;
    return list.filter(l => l.time >= cutoff);
  }

  private openStream(key: string, url: string, onMessage: (data: any) => void): void {
    const stream: ActiveStream = {
      key,
      url,
      ws: null,
      reconnectAttempts: 0,
      reconnectTimer: null,
      lastUsedAt: Date.now(),
      closedByOwner: false
    };
    this.streams.set(key, stream);

    const connect = () => {
      if (stream.closedByOwner) return;
      try {
        const ws = new WebSocket(url);
        stream.ws = ws;

        ws.addEventListener('open', () => {
          stream.reconnectAttempts = 0;
        });

        ws.addEventListener('message', ev => {
          try {
            const parsed = JSON.parse(String(ev.data));
            onMessage(parsed);
          } catch {
            // Ignore malformed frame
          }
        });

        const scheduleReconnect = () => {
          if (stream.closedByOwner) return;
          if (stream.reconnectTimer) return;
          stream.reconnectAttempts += 1;
          const delayMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(5, stream.reconnectAttempts)));
          stream.reconnectTimer = setTimeout(() => {
            stream.reconnectTimer = null;
            connect();
          }, delayMs);
          stream.reconnectTimer.unref?.();
        };

        ws.addEventListener('error', () => {
          try {
            ws.close();
          } catch {
            // Ignore
          }
        });

        ws.addEventListener('close', () => {
          stream.ws = null;
          scheduleReconnect();
        });
      } catch {
        // Non-fatal: REST fallback remains active
      }
    };

    connect();
  }

  private pruneIdleStreams(): void {
    const now = Date.now();
    for (const [key, stream] of this.streams.entries()) {
      if (now - stream.lastUsedAt > this.idleTtlMs) {
        stream.closedByOwner = true;
        if (stream.reconnectTimer) clearTimeout(stream.reconnectTimer);
        try {
          stream.ws?.close();
        } catch {
          // Ignore
        }
        this.streams.delete(key);
      }
    }
  }

  getActiveStreamCount(): number {
    return this.streams.size;
  }

  shutdown(): void {
    if (this.gcTimer) clearInterval(this.gcTimer);
    for (const stream of this.streams.values()) {
      stream.closedByOwner = true;
      if (stream.reconnectTimer) clearTimeout(stream.reconnectTimer);
      try {
        stream.ws?.close();
      } catch {
        // Ignore
      }
    }
    this.streams.clear();
  }
}
