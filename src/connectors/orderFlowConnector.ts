import { isIndianMarketSymbol } from './indianMarket';

export interface DomLevel {
  price: number;
  qty: number;
  usd: number;
}

export interface BigTradeItem {
  side: 'BUY' | 'SELL';
  price: number;
  usd: number;
  time: number;
}

export interface FootprintLevel {
  price: number;
  bidUsd: number;
  askUsd: number;
  deltaUsd: number;
}

export interface OrderFlowSnapshot {
  symbol: string;
  timestamp: number;
  isFuture: boolean;
  midPrice: number;
  spreadBps: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  bookImbalance: number; // -1 (heavy ask) to +1 (heavy bid)
  bestBidWall: { price: number; usd: number } | null;
  bestAskWall: { price: number; usd: number } | null;
  topBids: DomLevel[];
  topAsks: DomLevel[];
  buyVolumeUsd: number;
  sellVolumeUsd: number;
  cvdUsd: number;
  tradeDeltaPct: number; // -100 to +100
  whaleBuyCount: number;
  whaleSellCount: number;
  recentBigTrades: BigTradeItem[];
  footprintLevels: FootprintLevel[];
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  flowBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  flowConfidence: number; // 0-100
  summary: string;
}

/**
 * Fast, non-blocking L2 Order Book, Trade Tape CVD, Whale Trade, and Funding Rate
 * intelligence connector for crypto & Binance Futures (e.g., XAU/USD -> XAUUSDT).
 */
export class OrderFlowConnector {
  private cache = new Map<string, { expiresAt: number; data: OrderFlowSnapshot }>();
  private inFlight = new Map<string, Promise<OrderFlowSnapshot | null>>();
  private readonly ttlMs: number;

  constructor(ttlMs = 6000) {
    this.ttlMs = ttlMs;
  }

  private resolveRestTarget(symbol: string): { restSymbol: string; isFuture: boolean } | null {
    if (isIndianMarketSymbol(symbol)) return null;
    const upper = symbol.trim().toUpperCase();
    if (upper === 'XAU/USD' || upper === 'XAUUSD' || upper === 'XAU/USDT' || upper === 'GOLD') {
      return { restSymbol: 'XAUUSDT', isFuture: true };
    }
    if (upper.includes(':')) {
      return { restSymbol: upper.split(':')[0].replace('/', ''), isFuture: true };
    }
    if (!upper.includes('/') && !upper.endsWith('USDT')) return null;
    return { restSymbol: upper.replace('/', ''), isFuture: false };
  }

  private async fetchJson(url: string, timeoutMs = 2500): Promise<any | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Returns cached Order Flow snapshot in <1ms and triggers background refresh if stale.
   */
  getCachedOrRefresh(symbol: string): OrderFlowSnapshot | null {
    const target = this.resolveRestTarget(symbol);
    if (!target) return null;

    const cached = this.cache.get(target.restSymbol);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    if (!this.inFlight.has(target.restSymbol)) {
      void this.fetchSnapshot(symbol).catch(() => null);
    }
    return cached?.data ?? null;
  }

  async fetchSnapshot(symbol: string): Promise<OrderFlowSnapshot | null> {
    const target = this.resolveRestTarget(symbol);
    if (!target) return null;

    const cached = this.cache.get(target.restSymbol);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const existingPromise = this.inFlight.get(target.restSymbol);
    if (existingPromise) return existingPromise;

    const work = (async (): Promise<OrderFlowSnapshot | null> => {
      try {
        const base = target.isFuture ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
        const depthUrl = `${base}/depth?symbol=${target.restSymbol}&limit=50`;
        const tradesUrl = `${base}/trades?symbol=${target.restSymbol}&limit=100`;
        const fundingUrl = target.isFuture ? `${base}/premiumIndex?symbol=${target.restSymbol}` : null;
        const oiUrl = target.isFuture ? `${base}/openInterest?symbol=${target.restSymbol}` : null;

        const [depth, trades, funding, oiRes] = await Promise.all([
          this.fetchJson(depthUrl),
          this.fetchJson(tradesUrl),
          fundingUrl ? this.fetchJson(fundingUrl) : Promise.resolve(null),
          oiUrl ? this.fetchJson(oiUrl) : Promise.resolve(null)
        ]);

        if (!depth || !Array.isArray(depth.bids) || !Array.isArray(depth.asks) || depth.bids.length === 0 || depth.asks.length === 0) {
          return null;
        }

        const bestBid = Number(depth.bids[0][0]);
        const bestAsk = Number(depth.asks[0][0]);
        if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid <= 0) return null;

        const midPrice = (bestBid + bestAsk) / 2;
        const spreadBps = ((bestAsk - bestBid) / midPrice) * 10000;
        const bandPct = 0.005; // +/- 0.5% around mid

        let bidDepthUsd = 0;
        let askDepthUsd = 0;
        let bestBidWall: { price: number; usd: number } | null = null;
        let bestAskWall: { price: number; usd: number } | null = null;
        const topBids: DomLevel[] = [];
        const topAsks: DomLevel[] = [];

        for (const [pStr, qStr] of depth.bids) {
          const p = Number(pStr);
          const q = Number(qStr);
          if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
          const usd = p * q;
          if (topBids.length < 8) topBids.push({ price: p, qty: q, usd: Math.round(usd) });
          if (p >= midPrice * (1 - bandPct)) bidDepthUsd += usd;
          if (!bestBidWall || usd > bestBidWall.usd) bestBidWall = { price: p, usd };
        }

        for (const [pStr, qStr] of depth.asks) {
          const p = Number(pStr);
          const q = Number(qStr);
          if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
          const usd = p * q;
          if (topAsks.length < 8) topAsks.push({ price: p, qty: q, usd: Math.round(usd) });
          if (p <= midPrice * (1 + bandPct)) askDepthUsd += usd;
          if (!bestAskWall || usd > bestAskWall.usd) bestAskWall = { price: p, usd };
        }

        const totalDepth = bidDepthUsd + askDepthUsd;
        const bookImbalance = totalDepth > 0 ? (bidDepthUsd - askDepthUsd) / totalDepth : 0;

        let buyVolumeUsd = 0;
        let sellVolumeUsd = 0;
        let whaleBuyCount = 0;
        let whaleSellCount = 0;
        const whaleThresholdUsd = 20000;
        const allTrades: BigTradeItem[] = [];
        const fpBuckets = new Map<number, { bidUsd: number; askUsd: number }>();
        const fpStep = midPrice >= 10000 ? 10 : midPrice >= 1000 ? 1 : midPrice >= 50 ? 0.1 : 0.002;

        if (Array.isArray(trades)) {
          for (const t of trades) {
            const p = Number(t.price ?? t.p);
            const q = Number(t.qty ?? t.q);
            if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
            const usd = p * q;
            const isSellerMaker = Boolean(t.isBuyerMaker ?? t.m); // m=true => buyer is maker => aggressive SELL
            const bucketPrice = Number((Math.round(p / fpStep) * fpStep).toFixed(4));
            const fp = fpBuckets.get(bucketPrice) || { bidUsd: 0, askUsd: 0 };
            if (isSellerMaker) {
              sellVolumeUsd += usd;
              fp.bidUsd += usd;
              if (usd >= whaleThresholdUsd) whaleSellCount += 1;
            } else {
              buyVolumeUsd += usd;
              fp.askUsd += usd;
              if (usd >= whaleThresholdUsd) whaleBuyCount += 1;
            }
            fpBuckets.set(bucketPrice, fp);
            allTrades.push({
              side: isSellerMaker ? 'SELL' : 'BUY',
              price: p,
              usd: Math.round(usd),
              time: Number(t.time ?? t.T ?? Date.now())
            });
          }
        }

        const recentBigTrades = [...allTrades]
          .sort((a, b) => b.usd - a.usd)
          .slice(0, 10);
        const footprintLevels: FootprintLevel[] = Array.from(fpBuckets.entries())
          .map(([price, v]) => ({
            price,
            bidUsd: Math.round(v.bidUsd),
            askUsd: Math.round(v.askUsd),
            deltaUsd: Math.round(v.askUsd - v.bidUsd)
          }))
          .sort((a, b) => b.price - a.price)
          .slice(0, 10);

        const totalTradeUsd = buyVolumeUsd + sellVolumeUsd;
        const cvdUsd = buyVolumeUsd - sellVolumeUsd;
        const tradeDeltaPct = totalTradeUsd > 0 ? (cvdUsd / totalTradeUsd) * 100 : 0;

        const fundingRatePct = funding && funding.lastFundingRate != null
          ? Number((Number(funding.lastFundingRate) * 100).toFixed(4))
          : null;
        const openInterestUsd = oiRes && oiRes.openInterest != null
          ? Math.round(Number(oiRes.openInterest) * midPrice)
          : null;

        // Composite Order Flow Bias
        const composite = bookImbalance * 55 + (tradeDeltaPct / 100) * 45 + (whaleBuyCount - whaleSellCount) * 4;
        let flowBias: OrderFlowSnapshot['flowBias'] = 'NEUTRAL';
        if (composite >= 14) flowBias = 'BULLISH';
        else if (composite <= -14) flowBias = 'BEARISH';

        const flowConfidence = Math.max(45, Math.min(95, Math.round(50 + Math.abs(composite) * 0.9)));
        const imbPct = (bookImbalance * 100).toFixed(0);
        const deltaStr = `${tradeDeltaPct >= 0 ? '+' : ''}${tradeDeltaPct.toFixed(0)}%`;
        const whaleStr = whaleBuyCount + whaleSellCount > 0 ? ` · Whales ${whaleBuyCount}B/${whaleSellCount}S` : '';
        const fundStr = fundingRatePct !== null ? ` · Fund ${fundingRatePct}%` : '';

        const snapshot: OrderFlowSnapshot = {
          symbol,
          timestamp: Date.now(),
          isFuture: target.isFuture,
          midPrice,
          spreadBps: Number(spreadBps.toFixed(2)),
          bidDepthUsd: Math.round(bidDepthUsd),
          askDepthUsd: Math.round(askDepthUsd),
          bookImbalance: Number(bookImbalance.toFixed(3)),
          bestBidWall,
          bestAskWall,
          topBids,
          topAsks,
          buyVolumeUsd: Math.round(buyVolumeUsd),
          sellVolumeUsd: Math.round(sellVolumeUsd),
          cvdUsd: Math.round(cvdUsd),
          tradeDeltaPct: Number(tradeDeltaPct.toFixed(1)),
          whaleBuyCount,
          whaleSellCount,
          recentBigTrades,
          footprintLevels,
          fundingRatePct,
          openInterestUsd,
          flowBias,
          flowConfidence,
          summary: `L2 Imb ${Number(imbPct) >= 0 ? '+' : ''}${imbPct}% · Tape CVD ${deltaStr}${whaleStr}${fundStr}`
        };

        this.cache.set(target.restSymbol, {
          expiresAt: Date.now() + this.ttlMs,
          data: snapshot
        });
        return snapshot;
      } finally {
        this.inFlight.delete(target.restSymbol);
      }
    })();

    this.inFlight.set(target.restSymbol, work);
    return work;
  }

  async fetchScreenerBatch(symbols: string[]): Promise<OrderFlowSnapshot[]> {
    const results = await Promise.all(
      symbols.map(s => this.fetchSnapshot(s).catch(() => null))
    );
    return results.filter((r): r is OrderFlowSnapshot => Boolean(r));
  }
}
