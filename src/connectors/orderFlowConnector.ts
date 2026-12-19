import { Candle } from '../types';
import { indianDataService } from '../india/dataService';
import { getIndianMeta, IndianMarketConnector, isIndianMarketSymbol, resolveIndianSymbolAlias } from './indianMarket';
import { BinanceWsStreamManager } from './wsStream';
import {
  buildFootprintBars,
  buildLiquidationHeatmap,
  buildPriorSessionLevels,
  buildSessionVolumeProfile,
  buildSurfaces3D,
  buildVolatilitySeries,
  buildVolumeZSeries,
  FootprintCandleBar,
  getAutoTickSize,
  getTickDecimals,
  LiquidationHeatmapData,
  PriorSessionLevels,
  SessionVolumeProfile,
  SurfaceMatrix3D
} from './orderFlowAnalytics';
import { analyzeDerivatives } from '../india/derivativesEngine';
import { McpOrderFlowIntel, sharedOrderFlowMcpBridge } from './orderFlowMcpBridge';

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

export interface LiquidationCluster {
  leverage: string;
  longLiqPrice: number;
  shortLiqPrice: number;
}

export interface OrderFlowSnapshot {
  symbol: string;
  source: 'LIVE_L2_TAPE' | 'MCP_MULTI_VENUE' | 'INDIA_OPTION_FLOW' | 'OHLCV_SYNTHETIC';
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
  spotCvdUsd: number | null;
  perpCvdUsd: number | null;
  cvdDivergence: 'BULLISH_DIVERGENCE' | 'BEARISH_DIVERGENCE' | 'ALIGNED';
  tradeDeltaPct: number; // -100 to +100
  whaleBuyCount: number;
  whaleSellCount: number;
  stackedBuyImbalances: number;
  stackedSellImbalances: number;
  volumeZScore: number;
  microstructureSignal: string;
  liquidationClusters: LiquidationCluster[];
  recentBigTrades: BigTradeItem[];
  footprintLevels: FootprintLevel[];
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  flowBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  flowConfidence: number; // 0-100
  summary: string;
  currency?: 'USD' | 'INR';
  pcrOi?: number | null;
  maxPainStrike?: number | null;
  microprice?: number;
  bidDepth10bpUsd?: number;
  askDepth10bpUsd?: number;
  depthSkew10bp?: number;
  takerBuySellRatio?: number | null;
  longShortRatio?: number | null;
  absorptionBias?: 'BULLISH' | 'BEARISH' | 'NONE';
  icebergBias?: 'BULLISH' | 'BEARISH' | 'NONE';
  mcpConnected?: boolean;
  liveVenuesCount?: number;
  liqCascade?: boolean;
  longLiq5mUsd?: number;
  shortLiq5mUsd?: number;
  oiChange5mPct?: number | null;
  oiRegime?: string | null;
  mcpSignals?: string[];
  scoreBreakdown?: {
    bookScore: number;
    deltaScore: number;
    whaleScore: number;
    stackedScore: number;
    divergenceScore: number;
    takerScore: number;
  };
}

export interface OrderFlowTerminalData {
  meta: {
    symbol: string;
    displayName: string;
    marketType: 'perpetual' | 'spot' | 'india_index' | 'india_equity';
    currency: 'USD' | 'INR';
    timeframe: string;
    tickSize: number;
    decimals: number;
    source: string;
    timestamp: number;
  };
  snapshot: OrderFlowSnapshot;
  kpi: {
    lastPrice: number;
    openPrice: number;
    change: number;
    changePct: number;
    sessionHigh: number;
    sessionLow: number;
    rangeBps: number;
    vwap: number;
    vwapStd: number;
    vwapDistPct: number;
    vwapSigma: number;
    poc: number;
    vah: number;
    val: number;
    buyVolume: number;
    sellVolume: number;
    totalVolume: number;
    totalNotional: number;
    delta: number;
    buySharePct: number;
    cvd: number;
    tradesCount: number;
    tradesPerSec: number;
    openInterest: number | null;
    openInterestUsd: number | null;
    oiChange5m: number | null;
    oiChange5mPct: number | null;
    oiRegime: string;
    fundingRatePct: number | null;
    annualizedFundingPct: number | null;
    nextFundingMs: number | null;
    markVsIndexBps: number | null;
    realizedVolPct: number;
    realizedVolRegime: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
    realizedVolPercentile: number;
    atr14: number;
    parkinsonPct: number;
    volumeZScore: number;
    spreadBps: number;
    microprice: number;
    bookImbalance: number;
    takerBuySellRatio: number | null;
    longShortRatio: number | null;
    absorptionCount: number;
    deltaDivergenceCount: number;
    pcrOi: number | null;
    maxPainStrike: number | null;
    atmIv: number | null;
  };
  footprintCandles: FootprintCandleBar[];
  sessionProfile: SessionVolumeProfile;
  priorLevels: PriorSessionLevels;
  orderBook: {
    midPrice: number;
    microprice: number;
    spread: number;
    spreadBps: number;
    bookImbalance: number;
    bidDepthTotal: number;
    askDepthTotal: number;
    bids: Array<{ price: number; qty: number; usd: number; cumUsd: number; isWall: boolean }>;
    asks: Array<{ price: number; qty: number; usd: number; cumUsd: number; isWall: boolean }>;
  };
  depthCurve: {
    midPrice: number;
    bidDepth10bp: number;
    askDepth10bp: number;
    ratio10bp: number;
    bidDepth25bp: number;
    askDepth25bp: number;
    ratio25bp: number;
    bids: Array<{ price: number; bps: number; cumUsd: number }>;
    asks: Array<{ price: number; bps: number; cumUsd: number }>;
  };
  obiSeries: Array<{ time: number; obi: number; bidDepthUsd: number; askDepthUsd: number }>;
  cvdSeries: Array<{ time: number; price: number; cvd: number; delta: number; spotCvd: number; perpCvd: number }>;
  cvdMeta: {
    spotNet5m: number;
    perpNet5m: number;
    driver: 'SPOT_LED' | 'PERP_LED' | 'BALANCED';
    divergence: 'BULLISH_DIVERGENCE' | 'BEARISH_DIVERGENCE' | 'ALIGNED';
  };
  volumeZSeries: Array<{ time: number; z: number; volume: number; buyVolume: number; sellVolume: number }>;
  volatilitySeries: Array<{ time: number; rvPct: number; atr: number; parkinsonPct: number }>;
  oiFundingSeries: Array<{ time: number; openInterest: number; openInterestUsd: number; fundingRatePct: number | null; price: number }>;
  liquidationMap: LiquidationHeatmapData;
  venues: {
    leaderVenue: string;
    rows: Array<{
      venue: string;
      lastPrice: number;
      bpsVsMedian: number;
      volumeUsd: number;
      volumeSharePct: number;
      delta1mUsd: number;
      lagMs: number;
      fundingPct: number | null;
      status: string;
    }>;
  };
  recentTape: Array<{
    time: number;
    side: 'BUY' | 'SELL';
    price: number;
    qty: number;
    usd: number;
    ratioAvg: number;
    isBlock: boolean;
    isLiq: boolean;
    venue: string;
  }>;
  surfaces3d: Record<'liquidity' | 'liquidation' | 'flow' | 'funding_oi', SurfaceMatrix3D>;
}

/**
 * Fast, non-blocking L2 Order Book, Trade Tape CVD, Whale Trade, and Funding Rate
 * intelligence connector for crypto & Binance Futures (e.g., XAU/USD -> XAUUSDT).
 */
export class OrderFlowConnector {
  private cache = new Map<string, { expiresAt: number; data: OrderFlowSnapshot }>();
  private inFlight = new Map<string, Promise<OrderFlowSnapshot | null>>();
  private terminalCache = new Map<string, { expiresAt: number; data: OrderFlowTerminalData }>();
  private terminalInFlight = new Map<string, Promise<OrderFlowTerminalData | null>>();
  private venueCache = new Map<string, { expiresAt: number; data: Array<{ venue: string; lastPrice: number; volumeUsd: number; fundingPct: number | null; lagMs: number; status: string }> }>();
  private indianMarket = new IndianMarketConnector();
  private wsStream: BinanceWsStreamManager;
  private readonly ttlMs: number;

  constructor(ttlMs = 6000, wsStream?: BinanceWsStreamManager) {
    this.ttlMs = ttlMs;
    this.wsStream = wsStream || new BinanceWsStreamManager(180_000);
  }

  private async fetchPostJson(url: string, body: unknown, timeoutMs = 2000): Promise<any | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchCrossVenueQuotes(restSymbol: string, isFuture: boolean, primaryPrice: number, primaryVol24hUsd: number, primaryFundingPct: number | null) {
    const cacheKey = `${restSymbol}:${isFuture ? 'F' : 'S'}`;
    const cached = this.venueCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const baseCoin = restSymbol.replace(/USDT$|USD$/i, '');
    const bybitCat = isFuture ? 'linear' : 'spot';
    const okxInst = isFuture ? `${baseCoin}-USDT-SWAP` : `${baseCoin}-USDT`;

    const t0 = Date.now();
    const [bybitRes, okxRes, okxFundRes, hlRes] = await Promise.all([
      this.fetchJson(`https://api.bybit.com/v5/market/tickers?category=${bybitCat}&symbol=${encodeURIComponent(restSymbol)}`, 1800).then(d => ({ d, ms: Date.now() - t0 })),
      this.fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(okxInst)}`, 1800).then(d => ({ d, ms: Date.now() - t0 })),
      isFuture ? this.fetchJson(`https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(okxInst)}`, 1800) : Promise.resolve(null),
      isFuture ? this.fetchPostJson('https://api.hyperliquid.xyz/info', { type: 'metaAndAssetCtxs' }, 1800).then(d => ({ d, ms: Date.now() - t0 })) : Promise.resolve(null)
    ]);

    const rows: Array<{ venue: string; lastPrice: number; volumeUsd: number; fundingPct: number | null; lagMs: number; status: string }> = [
      {
        venue: isFuture ? 'Binance Perp' : 'Binance Spot',
        lastPrice: primaryPrice,
        volumeUsd: primaryVol24hUsd,
        fundingPct: primaryFundingPct,
        lagMs: 0,
        status: 'LIVE'
      }
    ];

    const bbItem = bybitRes?.d?.result?.list?.[0];
    if (bbItem && Number(bbItem.lastPrice) > 0) {
      rows.push({
        venue: isFuture ? 'Bybit Perp' : 'Bybit Spot',
        lastPrice: Number(bbItem.lastPrice),
        volumeUsd: Math.round(Number(bbItem.turnover24h || 0)),
        fundingPct: bbItem.fundingRate != null ? Number((Number(bbItem.fundingRate) * 100).toFixed(4)) : null,
        lagMs: bybitRes.ms,
        status: 'LIVE'
      });
    }

    const okxItem = okxRes?.d?.data?.[0];
    if (okxItem && Number(okxItem.last) > 0) {
      const okxFund = okxFundRes?.data?.[0]?.fundingRate != null
        ? Number((Number(okxFundRes.data[0].fundingRate) * 100).toFixed(4))
        : null;
      const volUsd = Number(okxItem.volCcy24h || 0) * Number(okxItem.last || 0);
      rows.push({
        venue: isFuture ? 'OKX Swap' : 'OKX Spot',
        lastPrice: Number(okxItem.last),
        volumeUsd: Math.round(Number.isFinite(volUsd) ? volUsd : 0),
        fundingPct: okxFund,
        lagMs: okxRes.ms,
        status: 'LIVE'
      });
    }

    if (hlRes?.d && Array.isArray(hlRes.d) && hlRes.d.length >= 2) {
      const universe = hlRes.d[0]?.universe;
      const ctxs = hlRes.d[1];
      if (Array.isArray(universe) && Array.isArray(ctxs)) {
        const idx = universe.findIndex((u: any) => String(u?.name || '').toUpperCase() === baseCoin.toUpperCase());
        if (idx >= 0 && ctxs[idx]) {
          const c = ctxs[idx];
          const px = Number(c.markPx || c.midPx || c.oraclePx || 0);
          if (px > 0) {
            rows.push({
              venue: 'Hyperliquid',
              lastPrice: px,
              volumeUsd: Math.round(Number(c.dayNtlVlm || 0)),
              fundingPct: c.funding != null ? Number((Number(c.funding) * 100).toFixed(4)) : null,
              lagMs: hlRes.ms,
              status: 'LIVE'
            });
          }
        }
      }
    }

    this.venueCache.set(cacheKey, { expiresAt: Date.now() + 8000, data: rows });
    return rows;
  }

  private resolveRestTarget(symbol: string): { restSymbol: string; isFuture: boolean; isIndian: boolean } | null {
    if (isIndianMarketSymbol(symbol)) {
      const resolved = resolveIndianSymbolAlias(symbol) || symbol.trim().toUpperCase();
      return { restSymbol: resolved, isFuture: false, isIndian: true };
    }
    const upper = symbol.trim().toUpperCase();
    if (upper === 'XAU/USD' || upper === 'XAUUSD' || upper === 'XAU/USDT' || upper === 'GOLD') {
      return { restSymbol: 'XAUUSDT', isFuture: true, isIndian: false };
    }
    if (upper.includes(':')) {
      return { restSymbol: upper.split(':')[0].replace('/', ''), isFuture: true, isIndian: false };
    }
    if (!upper.includes('/') && !upper.endsWith('USDT')) return null;
    return { restSymbol: upper.replace('/', ''), isFuture: false, isIndian: false };
  }

  private binanceCooldownUntil = 0;

  private async fetchJson(url: string, timeoutMs = 2500): Promise<any | null> {
    if (url.includes('binance.com') && Date.now() < this.binanceCooldownUntil) {
      return null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (res.status === 418 || res.status === 429) {
        const bodyTxt = await res.text().catch(() => '');
        const m = bodyTxt.match(/banned until (\d{10,15})/i);
        const now = Date.now();
        this.binanceCooldownUntil = m
          ? Math.min(now + 15 * 60_000, Math.max(now + 60_000, Number(m[1])))
          : now + 90_000;
        return null;
      }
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

  async fetchSnapshot(symbol: string, lightweight = false): Promise<OrderFlowSnapshot | null> {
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
        if (target.isIndian) {
          const derivSym =
            target.restSymbol === 'NIFTY50' ? 'NIFTY' :
            target.restSymbol === 'BANKNIFTY' ? 'BANKNIFTY' :
            target.restSymbol === 'FINNIFTY' ? 'FINNIFTY' : null;
          const [candles, indiaDeriv] = await Promise.all([
            this.indianMarket.fetchCandles(target.restSymbol, '15m', 60).catch(() => []),
            derivSym
              ? Promise.race([
                  analyzeDerivatives(derivSym).catch(() => null),
                  new Promise<null>(res => setTimeout(() => res(null), 1600))
                ])
              : Promise.resolve(null)
          ]);
          if (!candles.length) return null;
          const snap = this.buildFromCandles(target.restSymbol, candles);
          if (!snap) return null;
          if (indiaDeriv?.available) {
            snap.source = 'INDIA_OPTION_FLOW';
            snap.pcrOi = indiaDeriv.pcrOi ?? null;
            snap.maxPainStrike = indiaDeriv.maxPainStrike ?? null;
            const totalOi = (indiaDeriv.totalPutOi ?? 0) + (indiaDeriv.totalCallOi ?? 0);
            if (totalOi > 0) snap.openInterestUsd = totalOi;
            const pcrBias = (indiaDeriv.pcrOi ?? 1) >= 1.15 ? 'BULLISH' : (indiaDeriv.pcrOi ?? 1) <= 0.85 ? 'BEARISH' : 'NEUTRAL';
            if (pcrBias !== 'NEUTRAL') {
              snap.flowBias = pcrBias;
              snap.flowConfidence = Math.min(92, Math.max(snap.flowConfidence, 64));
            }
            if (indiaDeriv.supportZones?.length) {
              const topPut = indiaDeriv.supportZones[0];
              snap.bestBidWall = { price: topPut.strike, usd: Math.round(topPut.putOi) };
            }
            if (indiaDeriv.resistanceZones?.length) {
              const topCall = indiaDeriv.resistanceZones[0];
              snap.bestAskWall = { price: topCall.strike, usd: Math.round(topCall.callOi) };
            }
            snap.summary = `NSE Options PCR ${indiaDeriv.pcrOi ?? '—'} · MaxPain ${indiaDeriv.maxPainStrike ?? '—'} · ${snap.summary}`;
          }
          this.cache.set(target.restSymbol, { expiresAt: Date.now() + this.ttlMs, data: snap });
          return snap;
        }

        this.wsStream.ensureOrderFlowStreams(symbol);

        const base = target.isFuture ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
        const hasDualMarket = !lightweight && target.restSymbol.endsWith('USDT') && target.restSymbol !== 'XAUUSDT';
        const wsDepthPre = this.wsStream.getFreshDepth(symbol, 3500);
        const depthLimit = lightweight ? 50 : 500;
        const tradesLimit = lightweight ? 200 : 1000;
        const depthUrl = (lightweight && wsDepthPre?.bids?.length) ? null : `${base}/depth?symbol=${target.restSymbol}&limit=${depthLimit}`;
        const tradesUrl = `${base}/aggTrades?symbol=${target.restSymbol}&limit=${tradesLimit}`;
        const fundingUrl = !lightweight && target.isFuture ? `${base}/premiumIndex?symbol=${target.restSymbol}` : null;
        const oiUrl = !lightweight && target.isFuture ? `${base}/openInterest?symbol=${target.restSymbol}` : null;
        const companionUrl = hasDualMarket
          ? (target.isFuture
              ? `https://api.binance.com/api/v3/aggTrades?symbol=${target.restSymbol}&limit=500`
              : `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${target.restSymbol}&limit=500`)
          : null;
        const takerUrl = !lightweight && target.restSymbol.endsWith('USDT')
          ? `https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${target.restSymbol}&period=5m&limit=12`
          : null;
        const lsUrl = !lightweight && target.restSymbol.endsWith('USDT')
          ? `https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${target.restSymbol}&period=5m&limit=6`
          : null;

        const [depthRest, tradesRest, funding, oiRes, companionTrades, takerRes, lsRes, mcpIntel] = await Promise.all([
          depthUrl ? this.fetchJson(depthUrl, 2500) : Promise.resolve(null),
          this.fetchJson(tradesUrl, 2500),
          fundingUrl ? this.fetchJson(fundingUrl, 2200) : Promise.resolve(null),
          oiUrl ? this.fetchJson(oiUrl, 2200) : Promise.resolve(null),
          companionUrl ? this.fetchJson(companionUrl, 2200) : Promise.resolve(null),
          takerUrl ? this.fetchJson(takerUrl, 2200) : Promise.resolve(null),
          lsUrl ? this.fetchJson(lsUrl, 2200) : Promise.resolve(null),
          !lightweight ? sharedOrderFlowMcpBridge.fetchMarketSnapshot(symbol).catch(() => null) : Promise.resolve(null)
        ]);

        const wsDepth = wsDepthPre || this.wsStream.getFreshDepth(symbol, 2500);
        const rawBids = depthRest?.bids?.length ? depthRest.bids : wsDepth?.bids;
        const rawAsks = depthRest?.asks?.length ? depthRest.asks : wsDepth?.asks;
        if (!Array.isArray(rawBids) || !Array.isArray(rawAsks) || rawBids.length === 0 || rawAsks.length === 0) {
          return null;
        }

        const bestBid = Number(rawBids[0][0]);
        const bestAsk = Number(rawAsks[0][0]);
        if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid <= 0) return null;

        const midPrice = (bestBid + bestAsk) / 2;
        const spreadBps = ((bestAsk - bestBid) / midPrice) * 10000;
        const bandPct = 0.005; // +/- 0.5% (50 bps) around mid

        // Weighted top-3 microprice
        let wBidNum = 0, wAskNum = 0, wBidQty = 0, wAskQty = 0;
        for (let i = 0; i < Math.min(3, rawBids.length, rawAsks.length); i++) {
          const decay = 1 / (i + 1);
          const bp = Number(rawBids[i][0]), bq = Number(rawBids[i][1]) * decay;
          const ap = Number(rawAsks[i][0]), aq = Number(rawAsks[i][1]) * decay;
          if (Number.isFinite(bp) && Number.isFinite(bq) && Number.isFinite(ap) && Number.isFinite(aq)) {
            wBidNum += bp * aq;
            wBidQty += bq;
            wAskNum += ap * bq;
            wAskQty += aq;
          }
        }
        const microprice = (wBidQty + wAskQty) > 0 ? (wBidNum + wAskNum) / (wBidQty + wAskQty) : midPrice;

        let bidDepthUsd = 0;
        let askDepthUsd = 0;
        let bidDepth10bpUsd = 0;
        let askDepth10bpUsd = 0;
        let bestBidWall: { price: number; usd: number } | null = null;
        let bestAskWall: { price: number; usd: number } | null = null;
        const topBids: DomLevel[] = [];
        const topAsks: DomLevel[] = [];

        for (const [pStr, qStr] of rawBids) {
          const p = Number(pStr);
          const q = Number(qStr);
          if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0) continue;
          const usd = p * q;
          if (topBids.length < 10) topBids.push({ price: p, qty: q, usd: Math.round(usd) });
          if (p >= midPrice * 0.999) bidDepth10bpUsd += usd;
          if (p >= midPrice * (1 - bandPct)) bidDepthUsd += usd;
          if (!bestBidWall || usd > bestBidWall.usd) bestBidWall = { price: p, usd };
        }

        for (const [pStr, qStr] of rawAsks) {
          const p = Number(pStr);
          const q = Number(qStr);
          if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0) continue;
          const usd = p * q;
          if (topAsks.length < 10) topAsks.push({ price: p, qty: q, usd: Math.round(usd) });
          if (p <= midPrice * 1.001) askDepth10bpUsd += usd;
          if (p <= midPrice * (1 + bandPct)) askDepthUsd += usd;
          if (!bestAskWall || usd > bestAskWall.usd) bestAskWall = { price: p, usd };
        }

        const totalDepth = bidDepthUsd + askDepthUsd;
        const bookImbalance = totalDepth > 0 ? (bidDepthUsd - askDepthUsd) / totalDepth : 0;
        const depthSkew10bp = (bidDepth10bpUsd + askDepth10bpUsd) > 0
          ? Number(((bidDepth10bpUsd - askDepth10bpUsd) / (bidDepth10bpUsd + askDepth10bpUsd)).toFixed(3))
          : 0;

        // Merge REST aggTrades + real-time WS aggTrades (deduplicated)
        const wsPrimary = this.wsStream.getRecentAggTrades(symbol, target.isFuture ? 'fut' : 'spot', 10 * 60_000);
        const mergedTrades = this.mergeAggTrades(Array.isArray(tradesRest) ? tradesRest : [], wsPrimary);

        const notionals = mergedTrades.map(t => t.usd);
        const avgFillUsd = notionals.length ? notionals.reduce((a, b) => a + b, 0) / notionals.length : 5000;
        const whaleThresholdUsd = Math.max(20_000, avgFillUsd * 8);

        let buyVolumeUsd = 0;
        let sellVolumeUsd = 0;
        let whaleBuyCount = 0;
        let whaleSellCount = 0;
        const allTrades: BigTradeItem[] = [];
        const fpBuckets = new Map<number, { bidUsd: number; askUsd: number }>();
        const fpStep = getAutoTickSize(midPrice);

        for (const t of mergedTrades) {
          const bucketPrice = Number((Math.round(t.price / fpStep) * fpStep).toFixed(getTickDecimals(fpStep)));
          const fp = fpBuckets.get(bucketPrice) || { bidUsd: 0, askUsd: 0 };
          if (t.side === 'SELL') {
            sellVolumeUsd += t.usd;
            fp.bidUsd += t.usd;
            if (t.usd >= whaleThresholdUsd) whaleSellCount += 1;
          } else {
            buyVolumeUsd += t.usd;
            fp.askUsd += t.usd;
            if (t.usd >= whaleThresholdUsd) whaleBuyCount += 1;
          }
          fpBuckets.set(bucketPrice, fp);
          allTrades.push({
            side: t.side,
            price: t.price,
            usd: Math.round(t.usd),
            time: t.time
          });
        }

        const recentBigTrades = [...allTrades]
          .sort((a, b) => b.usd - a.usd)
          .slice(0, 12);
        const footprintLevels: FootprintLevel[] = Array.from(fpBuckets.entries())
          .map(([price, v]) => ({
            price,
            bidUsd: Math.round(v.bidUsd),
            askUsd: Math.round(v.askUsd),
            deltaUsd: Math.round(v.askUsd - v.bidUsd)
          }))
          .sort((a, b) => b.price - a.price)
          .slice(0, 12);

        const totalTradeUsd = buyVolumeUsd + sellVolumeUsd;
        const cvdUsd = buyVolumeUsd - sellVolumeUsd;
        const tradeDeltaPct = totalTradeUsd > 0 ? (cvdUsd / totalTradeUsd) * 100 : 0;

        const fundingRatePct = funding && funding.lastFundingRate != null
          ? Number((Number(funding.lastFundingRate) * 100).toFixed(4))
          : null;
        const openInterestUsd = oiRes && oiRes.openInterest != null
          ? Math.round(Number(oiRes.openInterest) * midPrice)
          : null;

        const takerLatest = Array.isArray(takerRes) && takerRes.length ? takerRes[takerRes.length - 1] : null;
        const takerBuySellRatio = takerLatest?.buySellRatio != null ? Number(Number(takerLatest.buySellRatio).toFixed(3)) : null;
        const lsLatest = Array.isArray(lsRes) && lsRes.length ? lsRes[lsRes.length - 1] : null;
        const longShortRatio = lsLatest?.longShortRatio != null ? Number(Number(lsLatest.longShortRatio).toFixed(3)) : null;

        let perpCvdUsd: number | null = target.isFuture ? Math.round(cvdUsd) : null;
        let spotCvdUsd: number | null = target.isFuture ? null : Math.round(cvdUsd);
        const wsCompanion = hasDualMarket
          ? this.wsStream.getRecentAggTrades(symbol, target.isFuture ? 'spot' : 'fut', 10 * 60_000)
          : [];
        const mergedCompanion = this.mergeAggTrades(Array.isArray(companionTrades) ? companionTrades : [], wsCompanion);
        if (mergedCompanion.length > 0) {
          let cBuy = 0, cSell = 0;
          for (const t of mergedCompanion) {
            if (t.side === 'SELL') cSell += t.usd;
            else cBuy += t.usd;
          }
          if (target.isFuture) spotCvdUsd = Math.round(cBuy - cSell);
          else perpCvdUsd = Math.round(cBuy - cSell);
        }

        let cvdDivergence: OrderFlowSnapshot['cvdDivergence'] = 'ALIGNED';
        if (spotCvdUsd !== null && perpCvdUsd !== null) {
          const minSig = Math.max(25_000, totalTradeUsd * 0.015);
          if (spotCvdUsd > minSig && perpCvdUsd < -minSig) cvdDivergence = 'BULLISH_DIVERGENCE';
          else if (spotCvdUsd < -minSig && perpCvdUsd > minSig) cvdDivergence = 'BEARISH_DIVERGENCE';
        }

        let stackedBuyImbalances = 0;
        let stackedSellImbalances = 0;
        for (const fp of footprintLevels) {
          if (fp.askUsd >= Math.max(500, fp.bidUsd * 2.5)) stackedBuyImbalances += 1;
          if (fp.bidUsd >= Math.max(500, fp.askUsd * 2.5)) stackedSellImbalances += 1;
        }

        const stdT = notionals.length > 1
          ? Math.sqrt(notionals.reduce((s, v) => s + Math.pow(v - avgFillUsd, 2), 0) / notionals.length)
          : 0;
        const tailMax = notionals.slice(-10).reduce((m, v) => Math.max(m, v), 0);
        const volumeZScore = stdT > 0 ? Number(((tailMax - avgFillUsd) / stdT).toFixed(2)) : 0;

        // Absorption inference: heavy opposing tape delta vs resting near-touch book skew,
        // enriched with multi-venue MCP absorption & iceberg detections when available
        let absorptionBias: OrderFlowSnapshot['absorptionBias'] = 'NONE';
        if (tradeDeltaPct <= -12 && depthSkew10bp >= 0.18 && microprice >= midPrice) {
          absorptionBias = 'BULLISH';
        } else if (tradeDeltaPct >= 12 && depthSkew10bp <= -0.18 && microprice <= midPrice) {
          absorptionBias = 'BEARISH';
        }
        const mcpLive = Boolean(mcpIntel && mcpIntel.liveVenuesCount > 0);
        if (mcpLive && mcpIntel!.absorptionBias !== 'NONE') {
          absorptionBias = mcpIntel!.absorptionBias;
        }
        const icebergBias: OrderFlowSnapshot['icebergBias'] = mcpLive ? mcpIntel!.icebergBias : 'NONE';

        // Blend multi-venue MCP OBI and 5m buy share when live across multiple exchanges
        const effectiveBookImbalance = mcpLive && mcpIntel!.obi !== null
          ? Number((bookImbalance * 0.55 + mcpIntel!.obi * 0.45).toFixed(3))
          : Number(bookImbalance.toFixed(3));
        const effectiveDeltaPct = mcpLive && mcpIntel!.buyPct5m !== null
          ? Number((tradeDeltaPct * 0.6 + ((mcpIntel!.buyPct5m - 50) * 2) * 0.4).toFixed(1))
          : Number(tradeDeltaPct.toFixed(1));
        const effectiveDepthSkew10bp = mcpLive && mcpIntel!.depth10bpImb !== null
          ? Number((depthSkew10bp * 0.55 + mcpIntel!.depth10bpImb * 0.45).toFixed(3))
          : depthSkew10bp;
        const effectiveVolZ = mcpLive && mcpIntel!.volumeZ1m !== null
          ? Number(Math.max(volumeZScore, mcpIntel!.volumeZ1m).toFixed(2))
          : volumeZScore;

        const liquidationClusters: LiquidationCluster[] = [10, 25, 50].map(lev => ({
          leverage: `${lev}x`,
          longLiqPrice: Number((midPrice * (1 - 0.9 / lev)).toFixed(getTickDecimals(fpStep))),
          shortLiqPrice: Number((midPrice * (1 + 0.9 / lev)).toFixed(getTickDecimals(fpStep)))
        }));

        const microstructureSignal =
          mcpLive && mcpIntel!.liqCascade ? 'Liquidation Cascade Active' :
          absorptionBias === 'BULLISH' ? 'Bid Absorption (Trapped Sellers)' :
          absorptionBias === 'BEARISH' ? 'Ask Absorption (Trapped Buyers)' :
          icebergBias === 'BULLISH' ? 'Iceberg Bid Refilling' :
          icebergBias === 'BEARISH' ? 'Iceberg Ask Refilling' :
          stackedBuyImbalances >= 2 ? `Stacked Buy Imbalance (${stackedBuyImbalances}x)` :
          stackedSellImbalances >= 2 ? `Stacked Sell Imbalance (${stackedSellImbalances}x)` :
          cvdDivergence !== 'ALIGNED' ? `Spot/Perp ${cvdDivergence}` :
          whaleBuyCount > whaleSellCount ? `Whale Bid Sweep (${whaleBuyCount}B/${whaleSellCount}S)` :
          whaleSellCount > whaleBuyCount ? `Whale Ask Sweep (${whaleSellCount}S/${whaleBuyCount}B)` :
          'Balanced Tape';

        // Multi-factor calibrated composite score
        const bookScore = Number((effectiveBookImbalance * 28 + effectiveDepthSkew10bp * 16).toFixed(1));
        const deltaScore = Number(((effectiveDeltaPct / 100) * 32).toFixed(1));
        const whaleScore = Number((Math.max(-14, Math.min(14, (whaleBuyCount - whaleSellCount) * 3.5))).toFixed(1));
        const stackedScore = Number((Math.max(-12, Math.min(12, (stackedBuyImbalances - stackedSellImbalances) * 3))).toFixed(1));
        const divergenceScore = cvdDivergence === 'BULLISH_DIVERGENCE' ? 6 : cvdDivergence === 'BEARISH_DIVERGENCE' ? -6 : 0;
        const takerScore = takerBuySellRatio != null ? Number((Math.max(-8, Math.min(8, (takerBuySellRatio - 1) * 16))).toFixed(1)) : 0;
        const absorptionScore = absorptionBias === 'BULLISH' ? 7 : absorptionBias === 'BEARISH' ? -7 : 0;
        const icebergScore = icebergBias === 'BULLISH' ? 5 : icebergBias === 'BEARISH' ? -5 : 0;
        const composite = bookScore + deltaScore + whaleScore + stackedScore + divergenceScore + takerScore + absorptionScore + icebergScore;

        let flowBias: OrderFlowSnapshot['flowBias'] = 'NEUTRAL';
        if (composite >= 12) flowBias = 'BULLISH';
        else if (composite <= -12) flowBias = 'BEARISH';

        const flowConfidence = Math.max(46, Math.min(96, Math.round(50 + Math.abs(composite) * 0.85)));
        const imbPct = (effectiveBookImbalance * 100).toFixed(0);
        const deltaStr = `${effectiveDeltaPct >= 0 ? '+' : ''}${effectiveDeltaPct.toFixed(0)}%`;
        const whaleStr = whaleBuyCount + whaleSellCount > 0 ? ` · Whales ${whaleBuyCount}B/${whaleSellCount}S` : '';
        const takerStr = takerBuySellRatio !== null ? ` · Taker ${takerBuySellRatio.toFixed(2)}x` : '';
        const fundStr = fundingRatePct !== null ? ` · Fund ${fundingRatePct}%` : '';
        const venueStr = mcpLive ? ` · MCP ${mcpIntel!.liveVenuesCount}/${mcpIntel!.totalVenuesCount}v` : '';

        const snapshot: OrderFlowSnapshot = {
          symbol,
          source: mcpLive ? 'MCP_MULTI_VENUE' : 'LIVE_L2_TAPE',
          timestamp: Date.now(),
          isFuture: target.isFuture,
          midPrice,
          microprice: Number(microprice.toFixed(getTickDecimals(fpStep))),
          spreadBps: Number(spreadBps.toFixed(2)),
          bidDepthUsd: Math.round(bidDepthUsd),
          askDepthUsd: Math.round(askDepthUsd),
          bidDepth10bpUsd: Math.round(bidDepth10bpUsd),
          askDepth10bpUsd: Math.round(askDepth10bpUsd),
          depthSkew10bp: effectiveDepthSkew10bp,
          bookImbalance: effectiveBookImbalance,
          bestBidWall,
          bestAskWall,
          topBids,
          topAsks,
          buyVolumeUsd: Math.round(buyVolumeUsd),
          sellVolumeUsd: Math.round(sellVolumeUsd),
          cvdUsd: Math.round(cvdUsd),
          spotCvdUsd,
          perpCvdUsd,
          cvdDivergence,
          tradeDeltaPct: effectiveDeltaPct,
          whaleBuyCount,
          whaleSellCount,
          stackedBuyImbalances,
          stackedSellImbalances,
          volumeZScore: effectiveVolZ,
          microstructureSignal,
          absorptionBias,
          icebergBias,
          mcpConnected: mcpLive,
          liveVenuesCount: mcpLive ? mcpIntel!.liveVenuesCount : 1,
          liqCascade: mcpLive ? mcpIntel!.liqCascade : false,
          longLiq5mUsd: mcpLive ? mcpIntel!.longLiq5mUsd : 0,
          shortLiq5mUsd: mcpLive ? mcpIntel!.shortLiq5mUsd : 0,
          oiChange5mPct: mcpLive ? mcpIntel!.oiChange5mPct : null,
          oiRegime: mcpLive ? mcpIntel!.oiRegime : null,
          mcpSignals: mcpLive ? mcpIntel!.signals.slice(0, 4) : [],
          takerBuySellRatio,
          longShortRatio,
          scoreBreakdown: {
            bookScore,
            deltaScore,
            whaleScore,
            stackedScore,
            divergenceScore,
            takerScore
          },
          liquidationClusters,
          recentBigTrades,
          footprintLevels,
          fundingRatePct,
          openInterestUsd,
          flowBias,
          flowConfidence,
          summary: `L2 Imb ${Number(imbPct) >= 0 ? '+' : ''}${imbPct}% · Tape CVD ${deltaStr}${whaleStr}${takerStr}${fundStr}${venueStr}`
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

  /**
   * Builds full Order Flow, Footprint, Liquidation Clusters, and Volume Z-Score
   * from OHLCV candles for non-Binance assets (e.g. NIFTY50, BANKNIFTY, SENSEX, FINNIFTY).
   */
  buildFromCandles(symbol: string, candles: Candle[]): OrderFlowSnapshot | null {
    if (!candles || candles.length < 5) return null;
    const recent = candles.slice(-30);
    const last = recent[recent.length - 1];
    const midPrice = last.close;
    const fpStep = midPrice >= 10000 ? 10 : midPrice >= 1000 ? 2 : 0.25;
    const fpBuckets = new Map<number, { bidUsd: number; askUsd: number }>();

    let buyVolumeUsd = 0;
    let sellVolumeUsd = 0;
    const vols: number[] = [];

    for (const c of recent) {
      const range = Math.max(1e-8, c.high - c.low);
      const buyRatio = Math.max(0.05, Math.min(0.95, (c.close - c.low) / range));
      const notional = Math.max(1, c.volume || 1000) * c.close;
      const bVol = notional * buyRatio;
      const sVol = notional * (1 - buyRatio);
      buyVolumeUsd += bVol;
      sellVolumeUsd += sVol;
      vols.push(notional);

      const bucketPrice = Number((Math.round(c.close / fpStep) * fpStep).toFixed(4));
      const fp = fpBuckets.get(bucketPrice) || { bidUsd: 0, askUsd: 0 };
      fp.askUsd += bVol;
      fp.bidUsd += sVol;
      fpBuckets.set(bucketPrice, fp);
    }

    const total = buyVolumeUsd + sellVolumeUsd;
    const cvdUsd = buyVolumeUsd - sellVolumeUsd;
    const tradeDeltaPct = total > 0 ? (cvdUsd / total) * 100 : 0;
    const avgV = vols.reduce((a, b) => a + b, 0) / vols.length;
    const stdV = Math.sqrt(vols.reduce((s, v) => s + Math.pow(v - avgV, 2), 0) / vols.length);
    const volumeZScore = stdV > 0 ? Number(((vols[vols.length - 1] - avgV) / stdV).toFixed(2)) : 0;

    const footprintLevels: FootprintLevel[] = Array.from(fpBuckets.entries())
      .map(([price, v]) => ({
        price,
        bidUsd: Math.round(v.bidUsd),
        askUsd: Math.round(v.askUsd),
        deltaUsd: Math.round(v.askUsd - v.bidUsd)
      }))
      .sort((a, b) => b.price - a.price)
      .slice(0, 10);

    let stackedBuyImbalances = 0;
    let stackedSellImbalances = 0;
    for (const fp of footprintLevels) {
      if (fp.askUsd >= fp.bidUsd * 1.6) stackedBuyImbalances += 1;
      if (fp.bidUsd >= fp.askUsd * 1.6) stackedSellImbalances += 1;
    }

    const flowBias: OrderFlowSnapshot['flowBias'] =
      tradeDeltaPct >= 10 ? 'BULLISH' : tradeDeltaPct <= -10 ? 'BEARISH' : 'NEUTRAL';
    const flowConfidence = Math.max(48, Math.min(88, Math.round(52 + Math.abs(tradeDeltaPct) * 0.7)));
    const liquidationClusters: LiquidationCluster[] = [5, 10, 20].map(lev => ({
      leverage: `${lev}x`,
      longLiqPrice: Number((midPrice * (1 - 0.9 / lev)).toFixed(2)),
      shortLiqPrice: Number((midPrice * (1 + 0.9 / lev)).toFixed(2))
    }));

    // Build synthetic L2 DOM levels from footprint & recent swings so DOM/Depth render cleanly
    const sortedFp = [...footprintLevels].sort((a, b) => a.price - b.price);
    const topBids: DomLevel[] = [];
    const topAsks: DomLevel[] = [];
    for (let i = 1; i <= 8; i++) {
      const bidP = Number((midPrice - i * fpStep).toFixed(2));
      const askP = Number((midPrice + i * fpStep).toFixed(2));
      const nearFpBid = sortedFp.find(f => Math.abs(f.price - bidP) <= fpStep * 1.5);
      const nearFpAsk = sortedFp.find(f => Math.abs(f.price - askP) <= fpStep * 1.5);
      const bidUsd = Math.round((nearFpBid?.bidUsd || avgV * 0.18) / (0.7 + i * 0.18));
      const askUsd = Math.round((nearFpAsk?.askUsd || avgV * 0.18) / (0.7 + i * 0.18));
      topBids.push({ price: bidP, qty: Number((bidUsd / Math.max(1, bidP)).toFixed(2)), usd: bidUsd });
      topAsks.push({ price: askP, qty: Number((askUsd / Math.max(1, askP)).toFixed(2)), usd: askUsd });
    }
    const bestBidWall = topBids.reduce<{ price: number; usd: number } | null>((best, b) => (!best || b.usd > best.usd ? { price: b.price, usd: b.usd } : best), null);
    const bestAskWall = topAsks.reduce<{ price: number; usd: number } | null>((best, a) => (!best || a.usd > best.usd ? { price: a.price, usd: a.usd } : best), null);
    const recentBigTrades: BigTradeItem[] = recent
      .filter((c, i) => vols[i] >= avgV * 1.25)
      .slice(-8)
      .reverse()
      .map((c, idx) => ({
        side: c.close >= c.open ? 'BUY' : 'SELL',
        price: Number(c.close.toFixed(2)),
        usd: Math.round(vols[recent.indexOf(c)] || avgV),
        time: c.timestamp || Date.now() - idx * 60_000
      }));

    return {
      symbol,
      source: 'OHLCV_SYNTHETIC',
      timestamp: Date.now(),
      isFuture: false,
      currency: isIndianMarketSymbol(symbol) ? 'INR' : 'USD',
      midPrice,
      spreadBps: 1.5,
      bidDepthUsd: Math.round(buyVolumeUsd * 0.25),
      askDepthUsd: Math.round(sellVolumeUsd * 0.25),
      bookImbalance: Number((tradeDeltaPct / 100).toFixed(3)),
      bestBidWall,
      bestAskWall,
      topBids,
      topAsks,
      buyVolumeUsd: Math.round(buyVolumeUsd),
      sellVolumeUsd: Math.round(sellVolumeUsd),
      cvdUsd: Math.round(cvdUsd),
      spotCvdUsd: Math.round(cvdUsd),
      perpCvdUsd: null,
      cvdDivergence: 'ALIGNED',
      tradeDeltaPct: Number(tradeDeltaPct.toFixed(1)),
      whaleBuyCount: recentBigTrades.filter(t => t.side === 'BUY').length,
      whaleSellCount: recentBigTrades.filter(t => t.side === 'SELL').length,
      stackedBuyImbalances,
      stackedSellImbalances,
      volumeZScore,
      microstructureSignal: flowBias === 'BULLISH' ? 'OHLCV Buy Delta Pressure' : flowBias === 'BEARISH' ? 'OHLCV Sell Delta Pressure' : 'Balanced Session Flow',
      liquidationClusters,
      recentBigTrades,
      footprintLevels,
      fundingRatePct: null,
      openInterestUsd: null,
      flowBias,
      flowConfidence,
      summary: `OHLCV Delta ${tradeDeltaPct >= 0 ? '+' : ''}${tradeDeltaPct.toFixed(0)}% · Vol Z ${volumeZScore}`
    };
  }

  async fetchScreenerBatch(symbols: string[]): Promise<OrderFlowSnapshot[]> {
    const out: OrderFlowSnapshot[] = [];
    const batchSize = 3;
    for (let i = 0; i < symbols.length; i += batchSize) {
      const chunk = symbols.slice(i, i + batchSize);
      const res = await Promise.all(
        chunk.map(s => this.fetchSnapshot(s, true).catch(() => null))
      );
      for (const r of res) {
        if (r) out.push(r);
      }
    }
    return out;
  }

  private async fetchBinanceCandles(restSymbol: string, isFuture: boolean, timeframe: string, limit: number): Promise<Candle[]> {
    const base = isFuture ? 'https://fapi.binance.com/fapi/v1/klines' : 'https://api.binance.com/api/v3/klines';
    const raw = await this.fetchJson(`${base}?symbol=${encodeURIComponent(restSymbol)}&interval=${encodeURIComponent(timeframe)}&limit=${limit}`, 4000);
    if (Array.isArray(raw) && raw.length > 0) {
      return raw.map((r: any[]) => ({
        timestamp: Number(r[0]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5])
      }));
    }
    const ySym = restSymbol === 'XAUUSDT' ? 'GC=F'
      : restSymbol.endsWith('USDT') ? `${restSymbol.replace(/USDT$/, '')}-USD` : null;
    if (ySym) {
      const yRes = await indianDataService.fetchCandles(ySym, timeframe, Math.min(limit, 500)).catch(() => null);
      if (yRes?.candles && yRes.candles.length > 0) return yRes.candles;
    }
    return [];
  }

  private mergeAggTrades(
    restRaw: any[],
    wsTrades: Array<{ id?: number; price: number; qty: number; usd: number; side: 'BUY' | 'SELL'; time: number }>
  ): Array<{ price: number; qty: number; usd: number; side: 'BUY' | 'SELL'; time: number }> {
    const out: Array<{ price: number; qty: number; usd: number; side: 'BUY' | 'SELL'; time: number }> = [];
    const seen = new Set<string>();
    for (const t of restRaw) {
      const p = Number(t.price ?? t.p);
      const q = Number(t.qty ?? t.q);
      const tm = Number(t.time ?? t.T ?? 0);
      if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) continue;
      const side: 'BUY' | 'SELL' = Boolean(t.isBuyerMaker ?? t.m) ? 'SELL' : 'BUY';
      const idPart = t.a != null ? `a:${t.a}` : `${tm}:${p}:${q}`;
      seen.add(idPart);
      out.push({ price: p, qty: q, usd: p * q, side, time: tm || Date.now() });
    }
    for (const w of wsTrades) {
      const idPart = w.id ? `a:${w.id}` : `${w.time}:${w.price}:${w.qty}`;
      if (seen.has(idPart)) continue;
      seen.add(idPart);
      out.push({ price: w.price, qty: w.qty, usd: w.usd, side: w.side, time: w.time });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
  }

  /**
   * Comprehensive multi-panel Order Flow Terminal payload matching zadescoxp/order-flow-screener:
   * Footprint, Session Volume Profile, Prior Levels, DOM Order Book, Market Depth Curve,
   * OBI History, CVD & Spot vs Perp CVD, Volume Z-Score, Realized Volatility, OI & Funding / India Options,
   * Liquidation Heatmap, Venues Comparison, Time & Sales Tape, and 4 interactive 3D Surfaces.
   */
  async fetchTerminalAnalysis(symbol: string, timeframe = '15m', limit = 96): Promise<OrderFlowTerminalData | null> {
    const target = this.resolveRestTarget(symbol);
    if (!target) return null;

    const cacheKey = `${target.restSymbol}:${timeframe}`;
    const cached = this.terminalCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const existing = this.terminalInFlight.get(cacheKey);
    if (existing) return existing;

    const work = (async (): Promise<OrderFlowTerminalData | null> => {
      try {
        const isIndian = target.isIndian;
        if (!isIndian) this.wsStream.ensureOrderFlowStreams(symbol);

        const candlesPromise = isIndian
          ? this.indianMarket.fetchCandles(target.restSymbol, timeframe, Math.max(96, limit)).catch(() => [])
          : this.fetchBinanceCandles(target.restSymbol, target.isFuture, timeframe, Math.max(96, limit));

        const derivSym =
          target.restSymbol === 'NIFTY50' ? 'NIFTY' :
          target.restSymbol === 'BANKNIFTY' ? 'BANKNIFTY' :
          target.restSymbol === 'FINNIFTY' ? 'FINNIFTY' : null;

        const base = target.isFuture ? 'https://fapi.binance.com/fapi/v1' : 'https://api.binance.com/api/v3';
        const oiPeriod = ['5m', '15m', '30m', '1h', '4h', '1d'].includes(timeframe) ? timeframe : '15m';
        const hasDualMarket = !isIndian && target.restSymbol.endsWith('USDT') && target.restSymbol !== 'XAUUSDT';

        const [
          candles,
          snap,
          depthRaw,
          tradesRaw,
          companionTradesRaw,
          fundingHistRaw,
          oiHistRaw,
          premiumRaw,
          ticker24Raw,
          takerHistRaw,
          lsHistRaw,
          indiaDeriv
        ] = await Promise.all([
          candlesPromise,
          this.fetchSnapshot(symbol),
          !isIndian ? this.fetchJson(`${base}/depth?symbol=${target.restSymbol}&limit=500`, 3000) : Promise.resolve(null),
          !isIndian ? this.fetchJson(`${base}/aggTrades?symbol=${target.restSymbol}&limit=1000`, 3000) : Promise.resolve(null),
          hasDualMarket
            ? this.fetchJson(
                target.isFuture
                  ? `https://api.binance.com/api/v3/aggTrades?symbol=${target.restSymbol}&limit=500`
                  : `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${target.restSymbol}&limit=500`,
                3000
              )
            : Promise.resolve(null),
          !isIndian && target.isFuture
            ? this.fetchJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${target.restSymbol}&limit=48`, 3000)
            : Promise.resolve(null),
          !isIndian && target.restSymbol.endsWith('USDT')
            ? this.fetchJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${target.restSymbol}&period=${oiPeriod}&limit=48`, 3000)
            : Promise.resolve(null),
          !isIndian && target.restSymbol.endsWith('USDT')
            ? this.fetchJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${target.restSymbol}`, 3000)
            : Promise.resolve(null),
          !isIndian
            ? this.fetchJson(`${base}/ticker/24hr?symbol=${target.restSymbol}`, 2500)
            : Promise.resolve(null),
          !isIndian && target.restSymbol.endsWith('USDT')
            ? this.fetchJson(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${target.restSymbol}&period=${oiPeriod}&limit=48`, 2800)
            : Promise.resolve(null),
          !isIndian && target.restSymbol.endsWith('USDT')
            ? this.fetchJson(`https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${target.restSymbol}&period=${oiPeriod}&limit=12`, 2800)
            : Promise.resolve(null),
          isIndian && derivSym
            ? Promise.race([
                analyzeDerivatives(derivSym).catch(() => null),
                new Promise<null>(res => setTimeout(() => res(null), 2200))
              ])
            : Promise.resolve(null)
        ]);

        if (!candles.length) return null;
        const baseSnap = snap || this.buildFromCandles(target.restSymbol, candles);
        if (!baseSnap) return null;

        const lastCandle = candles[candles.length - 1];
        const firstSessionCandle = candles[Math.max(0, candles.length - 48)];
        const lastPrice = baseSnap.midPrice || lastCandle.close;
        const tickSize = getAutoTickSize(lastPrice);
        const decimals = getTickDecimals(tickSize);

        const wsPrimaryTrades = !isIndian
          ? this.wsStream.getRecentAggTrades(symbol, target.isFuture ? 'fut' : 'spot', 30 * 60_000)
          : [];
        const parsedTrades = this.mergeAggTrades(Array.isArray(tradesRaw) ? tradesRaw : [], wsPrimaryTrades);

        const footprintCandles = buildFootprintBars(candles, timeframe, tickSize, parsedTrades);
        const sessionProfile = buildSessionVolumeProfile(footprintCandles, tickSize);
        const priorLevels = buildPriorSessionLevels(candles, tickSize, isIndian);
        const volumeZSeries = buildVolumeZSeries(candles);
        const volStats = buildVolatilitySeries(candles, timeframe, isIndian);

        const lastBar = footprintCandles[footprintCandles.length - 1];
        const sessionHigh = Math.max(...footprintCandles.map(b => b.high));
        const sessionLow = Math.min(...footprintCandles.map(b => b.low));
        const openPrice = firstSessionCandle.open || lastPrice;
        const change = lastPrice - openPrice;
        const changePct = openPrice > 0 ? (change / openPrice) * 100 : 0;
        const rangeBps = sessionLow > 0 ? ((sessionHigh - sessionLow) / sessionLow) * 10_000 : 0;

        const buyVolume = footprintCandles.reduce((s, b) => s + b.buyVolume, 0);
        const sellVolume = footprintCandles.reduce((s, b) => s + b.sellVolume, 0);
        const totalVolume = buyVolume + sellVolume;
        const totalNotional = footprintCandles.reduce((s, b) => s + b.volume * b.close, 0);
        const delta = buyVolume - sellVolume;
        const buySharePct = totalVolume > 0 ? (buyVolume / totalVolume) * 100 : 50;

        // VWAP std
        const vwap = lastBar?.vwap || lastPrice;
        const vwapStd = lastBar ? Math.max(tickSize, Math.abs(lastBar.vwapUpper1 - lastBar.vwap)) : 0;
        const vwapDistPct = vwap > 0 ? ((lastPrice - vwap) / vwap) * 100 : 0;
        const vwapSigma = vwapStd > 0 ? (lastPrice - vwap) / vwapStd : 0;

        // Order Book + Deep 500-level Depth Curve
        const bidsList: Array<{ price: number; qty: number; usd: number; cumUsd: number; isWall: boolean }> = [];
        const asksList: Array<{ price: number; qty: number; usd: number; cumUsd: number; isWall: boolean }> = [];
        let allBidLevels: Array<{ price: number; qty: number; usd: number; cumUsd: number }> = [];
        let allAskLevels: Array<{ price: number; qty: number; usd: number; cumUsd: number }> = [];

        if (depthRaw && Array.isArray(depthRaw.bids) && Array.isArray(depthRaw.asks)) {
          let bCum = 0;
          let aCum = 0;
          const bAll = depthRaw.bids.map(([p, q]: [string, string]) => ({ price: Number(p), qty: Number(q), usd: Number(p) * Number(q) })).filter((x: any) => x.usd > 0);
          const aAll = depthRaw.asks.map(([p, q]: [string, string]) => ({ price: Number(p), qty: Number(q), usd: Number(p) * Number(q) })).filter((x: any) => x.usd > 0);
          for (const x of bAll) {
            bCum += x.usd;
            allBidLevels.push({ ...x, cumUsd: Math.round(bCum) });
          }
          for (const x of aAll) {
            aCum += x.usd;
            allAskLevels.push({ ...x, cumUsd: Math.round(aCum) });
          }
          const topB = allBidLevels.slice(0, 14);
          const topA = allAskLevels.slice(0, 14);
          const avgB = topB.reduce((s, x) => s + x.usd, 0) / Math.max(1, topB.length);
          const avgA = topA.reduce((s, x) => s + x.usd, 0) / Math.max(1, topA.length);
          for (const x of topB) {
            bidsList.push({ price: x.price, qty: x.qty, usd: Math.round(x.usd), cumUsd: x.cumUsd, isWall: x.usd >= avgB * 2.2 });
          }
          for (const x of topA) {
            asksList.push({ price: x.price, qty: x.qty, usd: Math.round(x.usd), cumUsd: x.cumUsd, isWall: x.usd >= avgA * 2.2 });
          }
        } else {
          // Use India Option Chain Put/Call walls when available, or profile-derived resting book
          const putZones = indiaDeriv?.available ? indiaDeriv.supportZones : [];
          const callZones = indiaDeriv?.available ? indiaDeriv.resistanceZones : [];
          let bCum = 0;
          let aCum = 0;
          const baseDepth = Math.max(100_000, (lastCandle.volume || 1000) * lastPrice * 0.08);
          for (let i = 0; i < 12; i++) {
            const pZone = putZones[i];
            const cZone = callZones[i];
            const bPrice = pZone ? pZone.strike : Number((lastPrice - (i + 1) * tickSize * 2).toFixed(decimals));
            const aPrice = cZone ? cZone.strike : Number((lastPrice + (i + 1) * tickSize * 2).toFixed(decimals));
            const bUsd = pZone ? Math.round(pZone.putOi * lastPrice * 0.05) : Math.round(baseDepth / (0.8 + i * 0.25));
            const aUsd = cZone ? Math.round(cZone.callOi * lastPrice * 0.05) : Math.round(baseDepth / (0.8 + i * 0.25));
            bCum += bUsd;
            aCum += aUsd;
            bidsList.push({ price: bPrice, qty: Number((bUsd / Math.max(1, bPrice)).toFixed(2)), usd: bUsd, cumUsd: bCum, isWall: Boolean(pZone) || i === 1 });
            asksList.push({ price: aPrice, qty: Number((aUsd / Math.max(1, aPrice)).toFixed(2)), usd: aUsd, cumUsd: aCum, isWall: Boolean(cZone) || i === 1 });
          }
          bidsList.sort((a, b) => b.price - a.price);
          asksList.sort((a, b) => a.price - b.price);
          allBidLevels = bidsList;
          allAskLevels = asksList;
        }

        const bestBid = bidsList[0]?.price || lastPrice * 0.9999;
        const bestAsk = asksList[0]?.price || lastPrice * 1.0001;
        const bestBidQty = bidsList[0]?.qty || 1;
        const bestAskQty = asksList[0]?.qty || 1;
        const microprice = baseSnap.microprice ?? ((bestBid * bestAskQty + bestAsk * bestBidQty) / Math.max(1e-9, bestBidQty + bestAskQty));
        const spread = Math.max(0, bestAsk - bestBid);
        const spreadBps = lastPrice > 0 ? (spread / lastPrice) * 10_000 : 0;
        const bidDepthTotal = allBidLevels[allBidLevels.length - 1]?.cumUsd || bidsList.reduce((s, b) => s + b.usd, 0);
        const askDepthTotal = allAskLevels[allAskLevels.length - 1]?.cumUsd || asksList.reduce((s, a) => s + a.usd, 0);
        const bookImbalance = (bidDepthTotal + askDepthTotal) > 0
          ? (bidDepthTotal - askDepthTotal) / (bidDepthTotal + askDepthTotal)
          : baseSnap.bookImbalance;

        // Downsampled depth step-curve points (preserving exact cumulative USD out to +/- 100 bps)
        const downsampleCurve = (pts: Array<{ price: number; bps: number; cumUsd: number }>, maxPts = 40) => {
          if (pts.length <= maxPts) return pts;
          const out: Array<{ price: number; bps: number; cumUsd: number }> = [];
          const step = (pts.length - 1) / (maxPts - 1);
          for (let i = 0; i < maxPts; i++) out.push(pts[Math.round(i * step)]);
          return out;
        };
        const rawBidCurve = allBidLevels.map(b => ({
          price: b.price,
          bps: Number((((lastPrice - b.price) / Math.max(1e-9, lastPrice)) * 10_000).toFixed(1)),
          cumUsd: b.cumUsd
        }));
        const rawAskCurve = allAskLevels.map(a => ({
          price: a.price,
          bps: Number((((a.price - lastPrice) / Math.max(1e-9, lastPrice)) * 10_000).toFixed(1)),
          cumUsd: a.cumUsd
        }));
        const bidDepth10bp = rawBidCurve.filter(p => p.bps <= 10).slice(-1)[0]?.cumUsd || (rawBidCurve[0]?.cumUsd ?? 0);
        const askDepth10bp = rawAskCurve.filter(p => p.bps <= 10).slice(-1)[0]?.cumUsd || (rawAskCurve[0]?.cumUsd ?? 0);
        const bidDepth25bp = rawBidCurve.filter(p => p.bps <= 25).slice(-1)[0]?.cumUsd || bidDepth10bp;
        const askDepth25bp = rawAskCurve.filter(p => p.bps <= 25).slice(-1)[0]?.cumUsd || askDepth10bp;
        const bidCurve = downsampleCurve(rawBidCurve.filter(p => p.bps <= 120), 42);
        const askCurve = downsampleCurve(rawAskCurve.filter(p => p.bps <= 120), 42);

        // OBI + Real Spot/Perp CVD series (using takerlongshortRatio history when available)
        const takerHist = Array.isArray(takerHistRaw) ? takerHistRaw : [];
        let spotCum = 0;
        let perpCum = 0;
        const cvdSeries = footprintCandles.map((b, i) => {
          const barDeltaUsd = b.delta * b.close;
          const barObi = b.volume > 0 ? Math.max(-0.95, Math.min(0.95, (b.buyVolume - b.sellVolume) / b.volume)) : 0;
          const takerPt = takerHist[Math.min(takerHist.length - 1, Math.floor((i / Math.max(1, footprintCandles.length)) * takerHist.length))];
          let perpBarDeltaUsd = barDeltaUsd;
          if (takerPt && takerPt.buyVol != null && takerPt.sellVol != null) {
            const bV = Number(takerPt.buyVol);
            const sV = Number(takerPt.sellVol);
            const ratioShare = (bV + sV) > 0 ? (bV - sV) / (bV + sV) : 0;
            perpBarDeltaUsd = b.volume * b.close * ratioShare;
          }
          if (target.isFuture) {
            perpCum += barDeltaUsd;
            spotCum += barDeltaUsd * 0.85;
          } else {
            spotCum += barDeltaUsd;
            perpCum += perpBarDeltaUsd;
          }
          return {
            time: b.openTime,
            price: b.close,
            cvd: Math.round(b.cumulativeDelta * b.close),
            delta: Math.round(barDeltaUsd),
            spotCvd: Math.round(spotCum),
            perpCvd: Math.round(perpCum),
            obi: Number(barObi.toFixed(3)),
            bidDepthUsd: Math.round(b.buyVolume * b.close),
            askDepthUsd: Math.round(b.sellVolume * b.close)
          };
        });

        const obiSeries = cvdSeries.map(p => ({
          time: p.time,
          obi: p.obi,
          bidDepthUsd: p.bidDepthUsd,
          askDepthUsd: p.askDepthUsd
        }));

        const recent5 = cvdSeries.slice(-5);
        const spotNet5m = baseSnap.spotCvdUsd ?? recent5.reduce((s, p) => s + p.delta, 0);
        const wsCompanion = hasDualMarket
          ? this.wsStream.getRecentAggTrades(symbol, target.isFuture ? 'spot' : 'fut', 30 * 60_000)
          : [];
        const mergedCompanion = this.mergeAggTrades(Array.isArray(companionTradesRaw) ? companionTradesRaw : [], wsCompanion);
        const perpNet5m = baseSnap.perpCvdUsd ?? (
          mergedCompanion.length > 0
            ? Math.round(mergedCompanion.reduce((s, t) => s + (t.side === 'BUY' ? t.usd : -t.usd), 0))
            : Math.round(spotNet5m)
        );

        const cvdDriver =
          Math.abs(spotNet5m) > Math.abs(perpNet5m) * 1.35 ? 'SPOT_LED' :
          Math.abs(perpNet5m) > Math.abs(spotNet5m) * 1.35 ? 'PERP_LED' : 'BALANCED';

        // Open Interest & Funding series
        const oiFundingSeries: Array<{ time: number; openInterest: number; openInterestUsd: number; fundingRatePct: number | null; price: number }> = [];
        const candleSlice48 = candles.slice(-48);
        if (Array.isArray(oiHistRaw) && oiHistRaw.length > 0) {
          const fRates = Array.isArray(fundingHistRaw) ? fundingHistRaw : [];
          for (let i = 0; i < oiHistRaw.length; i++) {
            const row = oiHistRaw[i];
            const oiBase = Number(row.sumOpenInterest || 0);
            const oiUsd = Number(row.sumOpenInterestValue || oiBase * lastPrice);
            const fRow = fRates[Math.min(fRates.length - 1, i)];
            const frPct = fRow?.fundingRate != null ? Number((Number(fRow.fundingRate) * 100).toFixed(4)) : baseSnap.fundingRatePct;
            const c = candleSlice48[Math.min(candleSlice48.length - 1, i)] || lastCandle;
            oiFundingSeries.push({
              time: Number(row.timestamp || c.timestamp),
              openInterest: Number(oiBase.toFixed(2)),
              openInterestUsd: Math.round(oiUsd),
              fundingRatePct: frPct,
              price: c.close
            });
          }
        } else {
          // Derive Open Interest / Positioning series from Indian option chain total OI or volume cumulative
          const indiaTotalOi = indiaDeriv?.available
            ? indiaDeriv.strikes.reduce((s, r) => s + (r.callOi || 0) + (r.putOi || 0), 0)
            : 0;
          let runningOi = indiaTotalOi > 0 ? indiaTotalOi * 0.88 : Math.max(10_000, (lastCandle.volume || 1000) * 12);
          for (const c of candleSlice48) {
            const deltaFactor = c.close >= c.open ? 0.012 : -0.008;
            runningOi = Math.max(1000, runningOi * (1 + deltaFactor));
            oiFundingSeries.push({
              time: c.timestamp,
              openInterest: Math.round(runningOi),
              openInterestUsd: Math.round(runningOi * c.close),
              fundingRatePct: baseSnap.fundingRatePct,
              price: c.close
            });
          }
        }

        const latestOi = oiFundingSeries[oiFundingSeries.length - 1] || null;
        const prevOi5 = oiFundingSeries[Math.max(0, oiFundingSeries.length - 6)] || latestOi;
        const oiChange5m = latestOi && prevOi5 ? latestOi.openInterestUsd - prevOi5.openInterestUsd : null;
        const oiChange5mPct = latestOi && prevOi5 && prevOi5.openInterestUsd > 0
          ? Number((((latestOi.openInterestUsd - prevOi5.openInterestUsd) / prevOi5.openInterestUsd) * 100).toFixed(2))
          : null;
        const oiRegime =
          oiChange5m === null ? 'NEUTRAL' :
          oiChange5m > 0 && change >= 0 ? 'LONG_BUILDUP' :
          oiChange5m < 0 && change >= 0 ? 'SHORT_COVERING' :
          oiChange5m > 0 && change < 0 ? 'SHORT_BUILDUP' : 'LONG_UNWINDING';

        const fundingRatePct = premiumRaw?.lastFundingRate != null
          ? Number((Number(premiumRaw.lastFundingRate) * 100).toFixed(4))
          : baseSnap.fundingRatePct;
        const annualizedFundingPct = fundingRatePct !== null ? Number((fundingRatePct * 3 * 365).toFixed(2)) : null;
        const nextFundingMs = premiumRaw?.nextFundingTime ? Number(premiumRaw.nextFundingTime) : null;
        const markPrice = premiumRaw?.markPrice ? Number(premiumRaw.markPrice) : null;
        const indexPrice = premiumRaw?.indexPrice ? Number(premiumRaw.indexPrice) : null;
        const markVsIndexBps = markPrice && indexPrice ? Number((((markPrice - indexPrice) / indexPrice) * 10_000).toFixed(2)) : null;

        const takerLatest = takerHist.length ? takerHist[takerHist.length - 1] : null;
        const takerBuySellRatio = takerLatest?.buySellRatio != null ? Number(Number(takerLatest.buySellRatio).toFixed(3)) : baseSnap.takerBuySellRatio ?? null;
        const lsLatest = Array.isArray(lsHistRaw) && lsHistRaw.length ? lsHistRaw[lsHistRaw.length - 1] : null;
        const longShortRatio = lsLatest?.longShortRatio != null ? Number(Number(lsLatest.longShortRatio).toFixed(3)) : baseSnap.longShortRatio ?? null;

        // Liquidation Heatmap
        const liquidationMap = buildLiquidationHeatmap(
          candleSlice48,
          oiFundingSeries.map(p => p.openInterest),
          isIndian
        );

        // Real Multi-Venue Cross-Market Comparison (Binance, Bybit, OKX, Hyperliquid)
        const primaryVol24h = Number(ticker24Raw?.quoteVolume || totalNotional);
        let venueRows: OrderFlowTerminalData['venues']['rows'] = [];
        if (isIndian) {
          venueRows = [
            {
              venue: getIndianMeta(target.restSymbol).exchange,
              lastPrice,
              bpsVsMedian: 0,
              volumeUsd: Math.round(totalNotional),
              volumeSharePct: 100,
              delta1mUsd: Math.round(spotNet5m),
              lagMs: 0,
              fundingPct: indiaDeriv?.pcrOi ?? null,
              status: indiaDeriv?.available ? 'LIVE OI' : 'LIVE'
            }
          ];
        } else {
          const rawVenues = await this.fetchCrossVenueQuotes(target.restSymbol, target.isFuture, lastPrice, primaryVol24h, fundingRatePct);
          const pricesSorted = rawVenues.map(v => v.lastPrice).sort((a, b) => a - b);
          const medianP = pricesSorted.length ? pricesSorted[Math.floor(pricesSorted.length / 2)] : lastPrice;
          const totalVenueVol = Math.max(1, rawVenues.reduce((s, v) => s + v.volumeUsd, 0));
          const sortedByVol = [...rawVenues].sort((a, b) => b.volumeUsd - a.volumeUsd);
          venueRows = sortedByVol.map((v, idx) => ({
            venue: v.venue,
            lastPrice: v.lastPrice,
            bpsVsMedian: medianP > 0 ? Number((((v.lastPrice - medianP) / medianP) * 10_000).toFixed(2)) : 0,
            volumeUsd: v.volumeUsd,
            volumeSharePct: Number(((v.volumeUsd / totalVenueVol) * 100).toFixed(1)),
            delta1mUsd: idx === 0 ? Math.round(spotNet5m) : Math.round(perpNet5m),
            lagMs: v.lagMs,
            fundingPct: v.fundingPct,
            status: idx === 0 ? 'LEADER' : v.status
          }));
        }

        // Time & Sales Tape (including live WS liquidations)
        const wsLiqs = !isIndian ? this.wsStream.getRecentLiquidations(symbol, 30 * 60_000) : [];
        const avgPrintUsd = parsedTrades.length
          ? parsedTrades.reduce((s, t) => s + t.usd, 0) / parsedTrades.length
          : Math.max(1000, totalNotional / Math.max(1, footprintCandles.length * 10));
        const tradeTapeRows = parsedTrades.length
          ? parsedTrades.slice(-40).reverse().map(t => ({
              time: t.time,
              side: t.side,
              price: t.price,
              qty: Number(t.qty.toFixed(4)),
              usd: Math.round(t.usd),
              ratioAvg: Number((t.usd / Math.max(1, avgPrintUsd)).toFixed(1)),
              isBlock: t.usd >= avgPrintUsd * 3.5,
              isLiq: false,
              venue: target.isFuture ? 'BINANCE-P' : 'BINANCE-S'
            }))
          : footprintCandles.slice(-24).reverse().map(b => ({
              time: b.openTime,
              side: (b.delta >= 0 ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
              price: b.close,
              qty: Number(b.volume.toFixed(2)),
              usd: Math.round(b.volume * b.close),
              ratioAvg: Number((b.volume / Math.max(1, totalVolume / footprintCandles.length)).toFixed(1)),
              isBlock: b.bigPrints.length > 0,
              isLiq: b.absorptionEvents.length > 0,
              venue: isIndian ? getIndianMeta(target.restSymbol).exchange : 'AGG'
            }));
        const liqTapeRows = wsLiqs.slice(-8).reverse().map(l => ({
          time: l.time,
          side: (l.side === 'LONG' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
          price: l.price,
          qty: Number(l.qty.toFixed(4)),
          usd: Math.round(l.usd),
          ratioAvg: Number((l.usd / Math.max(1, avgPrintUsd)).toFixed(1)),
          isBlock: true,
          isLiq: true,
          venue: 'FORCE-LIQ'
        }));
        const recentTape = [...liqTapeRows, ...tradeTapeRows]
          .sort((a, b) => b.time - a.time)
          .slice(0, 44);

        const surfaces3d = buildSurfaces3D(
          footprintCandles,
          liquidationMap,
          allBidLevels.slice(0, 120),
          allAskLevels.slice(0, 120),
          oiFundingSeries,
          isIndian
        );

        const absorptionCount = footprintCandles.reduce((s, b) => s + b.absorptionEvents.length, 0);
        const deltaDivergenceCount = footprintCandles.filter(b => b.deltaDivergence && b.deltaDivergence !== 'NONE').length;

        const displayName = isIndian ? getIndianMeta(target.restSymbol).displayName : symbol;
        const result: OrderFlowTerminalData = {
          meta: {
            symbol,
            displayName,
            marketType: isIndian ? 'india_index' : target.isFuture ? 'perpetual' : 'spot',
            currency: isIndian ? 'INR' : 'USD',
            timeframe,
            tickSize,
            decimals,
            source: baseSnap.source,
            timestamp: Date.now()
          },
          snapshot: {
            ...baseSnap,
            currency: isIndian ? 'INR' : 'USD',
            pcrOi: indiaDeriv?.pcrOi ?? null,
            maxPainStrike: indiaDeriv?.maxPainStrike ?? null
          },
          kpi: {
            lastPrice,
            openPrice,
            change: Number(change.toFixed(decimals)),
            changePct: Number(changePct.toFixed(2)),
            sessionHigh,
            sessionLow,
            rangeBps: Number(rangeBps.toFixed(1)),
            vwap: Number(vwap.toFixed(decimals)),
            vwapStd: Number(vwapStd.toFixed(decimals)),
            vwapDistPct: Number(vwapDistPct.toFixed(2)),
            vwapSigma: Number(vwapSigma.toFixed(2)),
            poc: sessionProfile.poc,
            vah: sessionProfile.vah,
            val: sessionProfile.val,
            buyVolume: Number(buyVolume.toFixed(2)),
            sellVolume: Number(sellVolume.toFixed(2)),
            totalVolume: Number(totalVolume.toFixed(2)),
            totalNotional: Math.round(totalNotional),
            delta: Number(delta.toFixed(2)),
            buySharePct: Number(buySharePct.toFixed(1)),
            cvd: Math.round((lastBar?.cumulativeDelta || 0) * lastPrice),
            tradesCount: footprintCandles.reduce((s, b) => s + b.tradeCount, 0),
            tradesPerSec: Number((parsedTrades.length / 10).toFixed(1)),
            openInterest: latestOi?.openInterest ?? null,
            openInterestUsd: latestOi?.openInterestUsd ?? baseSnap.openInterestUsd,
            oiChange5m,
            oiChange5mPct,
            oiRegime,
            fundingRatePct,
            annualizedFundingPct,
            nextFundingMs,
            markVsIndexBps,
            realizedVolPct: volStats.latestRvPct,
            realizedVolRegime: volStats.regime,
            realizedVolPercentile: volStats.percentile,
            atr14: volStats.atr14,
            parkinsonPct: volStats.parkinsonPct,
            volumeZScore: volumeZSeries[volumeZSeries.length - 1]?.z ?? baseSnap.volumeZScore,
            spreadBps: Number(spreadBps.toFixed(2)),
            microprice: Number(microprice.toFixed(decimals)),
            bookImbalance: Number(bookImbalance.toFixed(3)),
            takerBuySellRatio,
            longShortRatio,
            absorptionCount,
            deltaDivergenceCount,
            pcrOi: indiaDeriv?.pcrOi ?? null,
            maxPainStrike: indiaDeriv?.maxPainStrike ?? null,
            atmIv: indiaDeriv?.atmIv ?? null
          },
          footprintCandles,
          sessionProfile,
          priorLevels,
          orderBook: {
            midPrice: lastPrice,
            microprice: Number(microprice.toFixed(decimals)),
            spread: Number(spread.toFixed(decimals)),
            spreadBps: Number(spreadBps.toFixed(2)),
            bookImbalance: Number(bookImbalance.toFixed(3)),
            bidDepthTotal: Math.round(bidDepthTotal),
            askDepthTotal: Math.round(askDepthTotal),
            bids: bidsList,
            asks: asksList
          },
          depthCurve: {
            midPrice: lastPrice,
            bidDepth10bp: Math.round(bidDepth10bp),
            askDepth10bp: Math.round(askDepth10bp),
            ratio10bp: askDepth10bp > 0 ? Number((bidDepth10bp / askDepth10bp).toFixed(2)) : 1,
            bidDepth25bp: Math.round(bidDepth25bp),
            askDepth25bp: Math.round(askDepth25bp),
            ratio25bp: askDepth25bp > 0 ? Number((bidDepth25bp / askDepth25bp).toFixed(2)) : 1,
            bids: bidCurve,
            asks: askCurve
          },
          obiSeries,
          cvdSeries: cvdSeries.map(({ time, price, cvd, delta: d, spotCvd, perpCvd }) => ({ time, price, cvd, delta: d, spotCvd, perpCvd })),
          cvdMeta: {
            spotNet5m: Math.round(spotNet5m),
            perpNet5m: Math.round(perpNet5m),
            driver: cvdDriver,
            divergence: baseSnap.cvdDivergence
          },
          volumeZSeries,
          volatilitySeries: volStats.series,
          oiFundingSeries,
          liquidationMap,
          venues: {
            leaderVenue: venueRows[0]?.venue || 'PRIMARY',
            rows: venueRows
          },
          recentTape,
          surfaces3d
        };

        this.terminalCache.set(cacheKey, {
          expiresAt: Date.now() + this.ttlMs,
          data: result
        });
        return result;
      } finally {
        this.terminalInFlight.delete(cacheKey);
      }
    })();

    this.terminalInFlight.set(cacheKey, work);
    return work;
  }
}
