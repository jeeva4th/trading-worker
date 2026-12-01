import { Candle } from '../types';

interface WsPriceEntry {
  price: number;
  updatedAt: number;
}

interface WsKlineEntry {
  candle: Candle;
  updatedAt: number;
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
  private streams = new Map<string, ActiveStream>();
  private gcTimer: NodeJS.Timeout | null = null;

  constructor(private idleTtlMs = 120_000) {
    this.gcTimer = setInterval(() => this.pruneIdleStreams(), 30_000);
    this.gcTimer.unref?.();
  }

  private toRestKey(symbol: string): { restSymbol: string; isFuture: boolean } {
    const upper = symbol.trim().toUpperCase();
    if (upper === 'XAU/USD' || upper === 'XAUUSD' || upper === 'XAU/USDT') {
      return { restSymbol: 'XAUUSDT', isFuture: true };
    }
    if (upper.includes(':')) {
      return { restSymbol: upper.split(':')[0].replace('/', ''), isFuture: true };
    }
    return { restSymbol: upper.replace('/', ''), isFuture: false };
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
