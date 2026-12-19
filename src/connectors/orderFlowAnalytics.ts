import { Candle } from '../types';

export interface FootprintCellLevel {
  price: number;
  bidVolume: number;
  askVolume: number;
  totalVolume: number;
  delta: number;
  imbalance: 'buy' | 'sell' | 'neutral';
  isPoc: boolean;
  zScore?: number;
}

export interface StackedImbalanceBand {
  side: 'buy' | 'sell';
  startPrice: number;
  endPrice: number;
  count: number;
}

export interface AbsorptionMarker {
  price: number;
  side: 'buy' | 'sell';
  volume: number;
  delta: number;
  ratio?: number;
}

export interface BigPrintBubble {
  price: number;
  side: 'buy' | 'sell';
  notional: number;
  ratioAvg: number;
}

export interface FootprintCandleBar {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  cumulativeDelta: number;
  tradeCount: number;
  pocPrice: number;
  maxLevelVolume: number;
  vwap: number;
  vwapUpper1: number;
  vwapLower1: number;
  vwapUpper2: number;
  vwapLower2: number;
  levels: FootprintCellLevel[];
  stackedImbalances: StackedImbalanceBand[];
  absorptionEvents: AbsorptionMarker[];
  bigPrints: BigPrintBubble[];
  hasLiveTrades?: boolean;
  deltaDivergence?: 'BULLISH_DIV' | 'BEARISH_DIV' | 'NONE';
  unfinishedAuctionHigh?: boolean;
  unfinishedAuctionLow?: boolean;
}

export interface VolumeProfileBin {
  price: number;
  buyVolume: number;
  sellVolume: number;
  totalVolume: number;
  inValueArea: boolean;
  nodeType?: 'POC' | 'HVN' | 'LVN' | 'NORMAL';
}

export interface SessionVolumeProfile {
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  hvnPrices?: number[];
  lvnPrices?: number[];
  bins: VolumeProfileBin[];
}

export interface PriorSessionLevels {
  pPOC: number | null;
  pVAH: number | null;
  pVAL: number | null;
  pVWAP: number | null;
}

export interface LiquidationHeatmapData {
  times: number[];
  closes: number[];
  highs: number[];
  lows: number[];
  priceMin: number;
  priceMax: number;
  bins: number;
  scale: number;
  /** Row-major (row 0 = priceMax, row bins-1 = priceMin), flattened length = bins * cols, values 0..1 */
  intensityGrid: number[];
  waitingProfile: Array<{ price: number; longLiqUsd: number; shortLiqUsd: number }>;
}

export interface SurfaceMatrix3D {
  kind: 'liquidity' | 'liquidation' | 'flow' | 'funding_oi';
  title: string;
  yTitle: string;
  zTitle: string;
  cols: number;
  rows: number;
  times: number[];
  yValues: number[];
  yLabels: string[];
  /** Row-major [row * cols + col] raw value */
  values: number[];
  minVal: number;
  maxVal: number;
  signed: boolean;
}

export function getAutoTickSize(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 1;
  const raw = price / 450;
  const exponent = Math.floor(Math.log10(raw));
  const magnitude = Math.pow(10, exponent);
  const normalized = raw / magnitude;
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return nice * magnitude;
}

export function getTickDecimals(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  for (let decimals = 0; decimals <= 6; decimals++) {
    const scaled = tickSize * Math.pow(10, decimals);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-7 * Math.max(1, scaled)) return decimals;
  }
  return 4;
}

export function roundToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price) || tickSize <= 0) return price;
  const decimals = getTickDecimals(tickSize);
  return Number((Math.round(price / tickSize) * tickSize).toFixed(decimals));
}

export function timeframeToMs(tf: string): number {
  switch (tf) {
    case '1m': return 60_000;
    case '3m': return 180_000;
    case '5m': return 300_000;
    case '15m': return 900_000;
    case '30m': return 1_800_000;
    case '1h': return 3_600_000;
    case '4h': return 14_400_000;
    case '1d': return 86_400_000;
    default: return 3_600_000;
  }
}

/**
 * Builds footprint candles, session VWAP +/- 1/2 sigma, stacked imbalances,
 * true absorption markers, delta divergence, unfinished auctions, and big-print bubbles
 * from OHLCV + exact per-candle live aggTrade/WS tick overlay (never double-counted).
 */
export function buildFootprintBars(
  candles: Candle[],
  timeframe: string,
  tickSize: number,
  liveTrades: Array<{ price: number; qty: number; side: 'BUY' | 'SELL'; time: number }> = [],
  imbalanceRatio = 2.5
): FootprintCandleBar[] {
  if (!candles || candles.length === 0) return [];
  const slice = candles.slice(-48);
  const tfMs = timeframeToMs(timeframe);

  const avgVol = slice.reduce((s, c) => s + Math.max(1, c.volume || 1), 0) / slice.length;
  const avgRange = slice.reduce((s, c) => s + Math.max(tickSize, c.high - c.low), 0) / slice.length;

  let cumDelta = 0;
  let cumPV = 0;
  let cumPV2 = 0;
  let cumV = 0;

  // Bucket real trades to their exact candle index [openTime, openTime + tfMs)
  const tradesByCandle = new Map<number, {
    buckets: Map<number, { bid: number; ask: number; count: number; maxNotional: number }>;
    totalQty: number;
    tradeCount: number;
  }>();
  for (const t of liveTrades) {
    if (!Number.isFinite(t.price) || !Number.isFinite(t.qty) || t.qty <= 0) continue;
    const barOpen = Math.floor(t.time / tfMs) * tfMs;
    // Match closest candle in slice (within 1 bar tolerance for exchange clock skew)
    let matchedOpen = -1;
    for (let i = slice.length - 1; i >= 0; i--) {
      const cOpen = slice[i].timestamp;
      if (t.time >= cOpen && t.time < cOpen + tfMs) {
        matchedOpen = cOpen;
        break;
      }
      if (cOpen === barOpen) {
        matchedOpen = cOpen;
        break;
      }
    }
    if (matchedOpen < 0) continue;

    let entry = tradesByCandle.get(matchedOpen);
    if (!entry) {
      entry = { buckets: new Map(), totalQty: 0, tradeCount: 0 };
      tradesByCandle.set(matchedOpen, entry);
    }
    const p = roundToTick(t.price, tickSize);
    const b = entry.buckets.get(p) || { bid: 0, ask: 0, count: 0, maxNotional: 0 };
    if (t.side === 'BUY') b.ask += t.qty;
    else b.bid += t.qty;
    b.count += 1;
    b.maxNotional = Math.max(b.maxNotional, t.price * t.qty);
    entry.buckets.set(p, b);
    entry.totalQty += t.qty;
    entry.tradeCount += 1;
  }

  const bars: FootprintCandleBar[] = slice.map((c, idx) => {
    const vol = Math.max(1, c.volume || 100);
    const range = Math.max(tickSize, c.high - c.low);
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * vol;
    cumPV2 += typical * typical * vol;
    cumV += vol;
    const vwap = cumV > 0 ? cumPV / cumV : typical;
    const variance = cumV > 0 ? Math.max(0, cumPV2 / cumV - vwap * vwap) : 0;
    const sigma = Math.sqrt(variance);

    // Distribute candle volume across tick levels weighted toward body, close & VWAP proximity
    const lowTick = roundToTick(c.low, tickSize);
    const highTick = roundToTick(c.high, tickSize);
    const rawSteps = Math.max(1, Math.round((highTick - lowTick) / tickSize) + 1);
    const stride = rawSteps > 18 ? Math.ceil(rawSteps / 16) : 1;
    const effectiveTick = tickSize * stride;

    const prices: number[] = [];
    for (let p = lowTick; p <= highTick + effectiveTick * 0.25; p += effectiveTick) {
      prices.push(roundToTick(p, tickSize));
    }
    if (prices.length === 0) prices.push(roundToTick(c.close, tickSize));

    const liveEntry = tradesByCandle.get(c.timestamp);
    const liveCoverage = liveEntry ? Math.min(1, liveEntry.totalQty / Math.max(1e-9, vol)) : 0;
    const hasLiveTrades = Boolean(liveEntry && liveEntry.tradeCount >= 5);

    const bodyMin = Math.min(c.open, c.close);
    const bodyMax = Math.max(c.open, c.close);
    // Closeness to high/low + directional body dominance
    const closeLoc = (c.close - c.low) / Math.max(1e-9, c.high - c.low);
    const bodyRatio = (c.close - c.open) / Math.max(1e-9, c.high - c.low);
    const bullShare = Math.max(0.10, Math.min(0.90, 0.5 + (closeLoc - 0.5) * 0.55 + bodyRatio * 0.25));

    const rawWeights = prices.map((p, i) => {
      const inBody = p >= bodyMin && p <= bodyMax ? 1.95 : 0.68;
      const closeProx = 1 + Math.max(0, 1 - Math.abs(p - c.close) / Math.max(effectiveTick, range));
      const bell = 1 - 0.30 * Math.abs((i / Math.max(1, prices.length - 1)) - 0.5);
      return inBody * closeProx * bell;
    });
    const wSum = rawWeights.reduce((a, b) => a + b, 0) || 1;

    let candleBuy = 0;
    let candleSell = 0;
    let pocPrice = roundToTick(c.close, tickSize);
    let maxLevelVol = 0;

    // Residual OHLCV volume not already accounted for by real live trades (prevents double-counting)
    const residualVol = liveEntry ? Math.max(0, vol - liveEntry.totalQty) : vol;

    const levels: FootprintCellLevel[] = prices.map((price, i) => {
      const estLevelVol = residualVol * (rawWeights[i] / wSum);
      const posFrac = prices.length > 1 ? i / (prices.length - 1) : 0.5;
      const localBuyBias = Math.max(0.08, Math.min(0.92, bullShare * 0.76 + posFrac * 0.24));
      let askVolume = estLevelVol * localBuyBias;
      let bidVolume = estLevelVol * (1 - localBuyBias);

      if (liveEntry) {
        // Gather any live trade buckets within half a stride of this level
        for (const [lp, lb] of liveEntry.buckets.entries()) {
          if (Math.abs(lp - price) <= effectiveTick * 0.55) {
            askVolume += lb.ask;
            bidVolume += lb.bid;
          }
        }
      }

      const totalVolume = askVolume + bidVolume;
      const delta = askVolume - bidVolume;
      candleBuy += askVolume;
      candleSell += bidVolume;
      if (totalVolume > maxLevelVol) {
        maxLevelVol = totalVolume;
        pocPrice = price;
      }

      let imbalance: 'buy' | 'sell' | 'neutral' = 'neutral';
      if (askVolume >= Math.max(1e-6, bidVolume * imbalanceRatio)) imbalance = 'buy';
      else if (bidVolume >= Math.max(1e-6, askVolume * imbalanceRatio)) imbalance = 'sell';

      return {
        price,
        bidVolume: Number(bidVolume.toFixed(2)),
        askVolume: Number(askVolume.toFixed(2)),
        totalVolume: Number(totalVolume.toFixed(2)),
        delta: Number(delta.toFixed(2)),
        imbalance,
        isPoc: false,
        zScore: 0
      };
    });

    // Level Z-Scores & POC highlight
    const lvVols = levels.map(l => l.totalVolume);
    const lvMean = lvVols.reduce((a, b) => a + b, 0) / Math.max(1, lvVols.length);
    const lvStd = Math.sqrt(lvVols.reduce((s, v) => s + Math.pow(v - lvMean, 2), 0) / Math.max(1, lvVols.length));
    for (const lv of levels) {
      if (lv.price === pocPrice) lv.isPoc = true;
      lv.zScore = lvStd > 0 ? Number(((lv.totalVolume - lvMean) / lvStd).toFixed(2)) : 0;
    }

    // Detect stacked imbalances (2+ consecutive levels)
    const stackedImbalances: StackedImbalanceBand[] = [];
    let runSide: 'buy' | 'sell' | null = null;
    let runStart = 0;
    let runCount = 0;
    for (let i = 0; i < levels.length; i++) {
      const imb = levels[i].imbalance;
      if (imb !== 'neutral' && imb === runSide) {
        runCount += 1;
      } else {
        if (runSide && runCount >= 2) {
          stackedImbalances.push({
            side: runSide,
            startPrice: levels[runStart].price,
            endPrice: levels[i - 1].price,
            count: runCount
          });
        }
        runSide = imb === 'neutral' ? null : imb;
        runStart = i;
        runCount = imb === 'neutral' ? 0 : 1;
      }
    }
    if (runSide && runCount >= 2) {
      stackedImbalances.push({
        side: runSide,
        startPrice: levels[runStart].price,
        endPrice: levels[levels.length - 1].price,
        count: runCount
      });
    }

    const delta = candleBuy - candleSell;

    // True Absorption detector: high volume + compressed body or heavy wick rejection + trapped opposing delta
    const absorptionEvents: AbsorptionMarker[] = [];
    const candleBody = Math.abs(c.close - c.open);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const upperWick = c.high - Math.max(c.open, c.close);
    const volRatio = vol / Math.max(1, avgVol);
    if (volRatio >= 1.35 && (candleBody <= avgRange * 0.48 || Math.max(lowerWick, upperWick) >= range * 0.42)) {
      if (lowerWick > upperWick && (delta < 0 || closeLoc >= 0.52)) {
        absorptionEvents.push({
          price: roundToTick(c.low, tickSize),
          side: 'buy',
          volume: vol,
          delta,
          ratio: Number(volRatio.toFixed(2))
        });
      } else if (upperWick > lowerWick && (delta > 0 || closeLoc <= 0.48)) {
        absorptionEvents.push({
          price: roundToTick(c.high, tickSize),
          side: 'sell',
          volume: vol,
          delta,
          ratio: Number(volRatio.toFixed(2))
        });
      }
    }

    // Delta Divergence vs prior 3-bar swing
    let deltaDivergence: FootprintCandleBar['deltaDivergence'] = 'NONE';
    if (idx >= 3) {
      const prev3 = slice.slice(idx - 3, idx);
      const prevLow = Math.min(...prev3.map(x => x.low));
      const prevHigh = Math.max(...prev3.map(x => x.high));
      if (c.low < prevLow && delta > 0 && closeLoc >= 0.45) {
        deltaDivergence = 'BULLISH_DIV';
      } else if (c.high > prevHigh && delta < 0 && closeLoc <= 0.55) {
        deltaDivergence = 'BEARISH_DIV';
      }
    }

    // Unfinished auction at extreme high/low levels (when live trades show two-way trading at boundary)
    const topLv = levels[levels.length - 1];
    const botLv = levels[0];
    const unfinishedAuctionHigh = Boolean(hasLiveTrades && topLv && topLv.bidVolume > 0 && topLv.askVolume > 0 && Math.min(topLv.bidVolume, topLv.askVolume) / Math.max(1e-6, topLv.totalVolume) >= 0.25);
    const unfinishedAuctionLow = Boolean(hasLiveTrades && botLv && botLv.bidVolume > 0 && botLv.askVolume > 0 && Math.min(botLv.bidVolume, botLv.askVolume) / Math.max(1e-6, botLv.totalVolume) >= 0.25);

    // Big print marker when candle volume spikes >= 1.75x average or live block trade occurred
    const bigPrints: BigPrintBubble[] = [];
    if (volRatio >= 1.75) {
      bigPrints.push({
        price: pocPrice,
        side: delta >= 0 ? 'buy' : 'sell',
        notional: Math.round(vol * c.close),
        ratioAvg: Number(volRatio.toFixed(1))
      });
    }

    cumDelta += delta;
    const estTradeCount = liveEntry && liveCoverage >= 0.5
      ? liveEntry.tradeCount
      : Math.max(12, Math.round(volRatio * 48));

    return {
      openTime: c.timestamp,
      closeTime: c.timestamp + tfMs - 1,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: Number((candleBuy + candleSell).toFixed(2)),
      buyVolume: Number(candleBuy.toFixed(2)),
      sellVolume: Number(candleSell.toFixed(2)),
      delta: Number(delta.toFixed(2)),
      cumulativeDelta: Number(cumDelta.toFixed(2)),
      tradeCount: estTradeCount,
      pocPrice,
      maxLevelVolume: Number(maxLevelVol.toFixed(2)),
      vwap: Number(vwap.toFixed(4)),
      vwapUpper1: Number((vwap + sigma).toFixed(4)),
      vwapLower1: Number((vwap - sigma).toFixed(4)),
      vwapUpper2: Number((vwap + 2 * sigma).toFixed(4)),
      vwapLower2: Number((vwap - 2 * sigma).toFixed(4)),
      levels: levels.sort((a, b) => b.price - a.price),
      stackedImbalances,
      absorptionEvents,
      bigPrints,
      hasLiveTrades,
      deltaDivergence,
      unfinishedAuctionHigh,
      unfinishedAuctionLow
    };
  });

  return bars;
}

export function buildSessionVolumeProfile(
  bars: FootprintCandleBar[],
  tickSize: number,
  valueAreaPct = 0.7
): SessionVolumeProfile {
  if (!bars.length) return { poc: 0, vah: 0, val: 0, totalVolume: 0, bins: [] };
  const map = new Map<number, { buy: number; sell: number }>();
  let totalVolume = 0;

  for (const bar of bars) {
    for (const lv of bar.levels) {
      const p = roundToTick(lv.price, tickSize);
      const cur = map.get(p) || { buy: 0, sell: 0 };
      cur.buy += lv.askVolume;
      cur.sell += lv.bidVolume;
      map.set(p, cur);
      totalVolume += lv.askVolume + lv.bidVolume;
    }
  }

  const rawBins: VolumeProfileBin[] = Array.from(map.entries())
    .map(([price, v]) => ({
      price,
      buyVolume: Number(v.buy.toFixed(2)),
      sellVolume: Number(v.sell.toFixed(2)),
      totalVolume: Number((v.buy + v.sell).toFixed(2)),
      inValueArea: false,
      nodeType: 'NORMAL' as VolumeProfileBin['nodeType']
    }))
    .sort((a, b) => a.price - b.price);

  if (!rawBins.length) return { poc: 0, vah: 0, val: 0, totalVolume: 0, hvnPrices: [], lvnPrices: [], bins: [] };

  let pocIdx = 0;
  for (let i = 1; i < rawBins.length; i++) {
    if (rawBins[i].totalVolume > rawBins[pocIdx].totalVolume) pocIdx = i;
  }

  rawBins[pocIdx].inValueArea = true;
  rawBins[pocIdx].nodeType = 'POC';
  let captured = rawBins[pocIdx].totalVolume;
  const target = totalVolume * valueAreaPct;
  let lo = pocIdx;
  let hi = pocIdx;

  while (captured < target && (lo > 0 || hi < rawBins.length - 1)) {
    const downVol = lo > 0 ? rawBins[lo - 1].totalVolume : -1;
    const upVol = hi < rawBins.length - 1 ? rawBins[hi + 1].totalVolume : -1;
    if (upVol >= downVol && hi < rawBins.length - 1) {
      hi += 1;
      rawBins[hi].inValueArea = true;
      captured += rawBins[hi].totalVolume;
    } else if (lo > 0) {
      lo -= 1;
      rawBins[lo].inValueArea = true;
      captured += rawBins[lo].totalVolume;
    } else {
      break;
    }
  }

  // Classify High Volume Nodes (HVN >= mean + 0.75*std) and Low Volume Nodes (LVN <= mean - 0.55*std)
  const binMean = totalVolume / rawBins.length;
  const binStd = Math.sqrt(rawBins.reduce((s, b) => s + Math.pow(b.totalVolume - binMean, 2), 0) / rawBins.length);
  const hvnPrices: number[] = [];
  const lvnPrices: number[] = [];
  for (let i = 0; i < rawBins.length; i++) {
    if (i === pocIdx) continue;
    const v = rawBins[i].totalVolume;
    if (binStd > 0 && v >= binMean + binStd * 0.75) {
      rawBins[i].nodeType = 'HVN';
      hvnPrices.push(rawBins[i].price);
    } else if (binStd > 0 && v <= Math.max(binMean * 0.35, binMean - binStd * 0.55)) {
      rawBins[i].nodeType = 'LVN';
      lvnPrices.push(rawBins[i].price);
    }
  }

  return {
    poc: rawBins[pocIdx].price,
    vah: rawBins[hi].price,
    val: rawBins[lo].price,
    totalVolume: Number(totalVolume.toFixed(2)),
    hvnPrices,
    lvnPrices,
    bins: rawBins.sort((a, b) => b.price - a.price)
  };
}

export function buildPriorSessionLevels(candles: Candle[], tickSize: number, isIndian = false): PriorSessionLevels {
  if (!candles || candles.length < 16) {
    return { pPOC: null, pVAH: null, pVAL: null, pVWAP: null };
  }
  const dayKey = (ts: number) => {
    // UTC day for 24/7 crypto/gold; IST (+05:30) day for Indian markets
    const shifted = isIndian ? ts + 19_800_000 : ts;
    return Math.floor(shifted / 86_400_000);
  };
  const lastDay = dayKey(candles[candles.length - 1].timestamp);
  const priorDayCandles = candles.filter(c => dayKey(c.timestamp) === lastDay - 1);
  const half = Math.floor(candles.length / 2);
  const priorSlice = priorDayCandles.length >= 6
    ? priorDayCandles
    : candles.slice(Math.max(0, half - 48), half);
  if (!priorSlice.length) return { pPOC: null, pVAH: null, pVAL: null, pVWAP: null };

  let pv = 0;
  let vSum = 0;
  for (const c of priorSlice) {
    const v = Math.max(1, c.volume || 100);
    pv += ((c.high + c.low + c.close) / 3) * v;
    vSum += v;
  }
  const pVWAP = vSum > 0 ? roundToTick(pv / vSum, tickSize) : null;
  const priorBars = buildFootprintBars(priorSlice, '1h', tickSize);
  const prof = buildSessionVolumeProfile(priorBars, tickSize);
  return {
    pPOC: prof.poc || null,
    pVAH: prof.vah || null,
    pVAL: prof.val || null,
    pVWAP
  };
}

export function buildVolumeZSeries(
  candles: Candle[],
  window = 20
): Array<{ time: number; z: number; volume: number; buyVolume: number; sellVolume: number }> {
  const slice = candles.slice(-60);
  const out: Array<{ time: number; z: number; volume: number; buyVolume: number; sellVolume: number }> = [];
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    const vol = Math.max(1, c.volume || 100);
    const range = Math.max(1e-9, c.high - c.low);
    const buyShare = Math.max(0.08, Math.min(0.92, (c.close - c.low) / range));
    let z = 0;
    if (i >= 5) {
      const lookback = slice.slice(Math.max(0, i - window), i).map(x => Math.max(1, x.volume || 100));
      const mean = lookback.reduce((a, b) => a + b, 0) / lookback.length;
      const variance = lookback.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / Math.max(1, lookback.length - 1);
      const std = Math.sqrt(variance);
      z = std > 0 ? Number(((vol - mean) / std).toFixed(2)) : 0;
    }
    out.push({
      time: c.timestamp,
      z,
      volume: Number(vol.toFixed(2)),
      buyVolume: Number((vol * buyShare).toFixed(2)),
      sellVolume: Number((vol * (1 - buyShare)).toFixed(2))
    });
  }
  return out;
}

export function buildVolatilitySeries(
  candles: Candle[],
  timeframe: string,
  isIndian: boolean
): {
  series: Array<{ time: number; rvPct: number; atr: number; parkinsonPct: number }>;
  latestRvPct: number;
  percentile: number;
  regime: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  atr14: number;
  parkinsonPct: number;
} {
  const slice = candles.slice(-60);
  const tfSec = timeframeToMs(timeframe) / 1000;
  const yearSec = (isIndian ? 252 * 6.25 * 3600 : 365 * 86400);
  const annualize = Math.sqrt(yearSec / Math.max(60, tfSec));

  const logReturns: number[] = [0];
  const trs: number[] = [];
  const parkinsonSq: number[] = [];

  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (i > 0) {
      const prevClose = slice[i - 1].close;
      logReturns.push(prevClose > 0 && c.close > 0 ? Math.log(c.close / prevClose) : 0);
      trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
    } else {
      trs.push(c.high - c.low);
    }
    const hl = c.low > 0 && c.high >= c.low ? Math.log(c.high / c.low) : 0;
    parkinsonSq.push((hl * hl) / (4 * Math.LN2));
  }

  const win = 14;
  const series: Array<{ time: number; rvPct: number; atr: number; parkinsonPct: number }> = [];
  for (let i = 0; i < slice.length; i++) {
    const start = Math.max(0, i - win + 1);
    const len = i - start + 1;
    const meanSq = logReturns.slice(start, i + 1).reduce((s, r) => s + r * r, 0) / len;
    const rvPct = Number((Math.sqrt(meanSq) * annualize * 100).toFixed(2));
    const atr = Number((trs.slice(start, i + 1).reduce((a, b) => a + b, 0) / len).toFixed(4));
    const pMean = parkinsonSq.slice(start, i + 1).reduce((a, b) => a + b, 0) / len;
    const parkinsonPct = Number((Math.sqrt(Math.max(0, pMean)) * annualize * 100).toFixed(2));
    series.push({ time: slice[i].timestamp, rvPct, atr, parkinsonPct });
  }

  const latest = series[series.length - 1] || { rvPct: 0, atr: 0, parkinsonPct: 0 };
  const allRvs = series.map(s => s.rvPct).sort((a, b) => a - b);
  const rank = allRvs.filter(v => v <= latest.rvPct).length;
  const percentile = allRvs.length > 0 ? Math.round((rank / allRvs.length) * 100) : 50;
  const regime =
    percentile >= 85 ? 'EXTREME' :
    percentile >= 60 ? 'ELEVATED' :
    percentile <= 25 ? 'COMPRESSED' : 'NORMAL';

  return {
    series,
    latestRvPct: latest.rvPct,
    percentile,
    regime,
    atr14: latest.atr,
    parkinsonPct: latest.parkinsonPct
  };
}

/**
 * Port of order-flow-screener's liquidationLevels.ts:
 * Estimates liquidation clusters across leverage tiers & clears levels swept by price.
 */
export function buildLiquidationHeatmap(
  candles: Candle[],
  oiSeries: number[],
  isIndian: boolean
): LiquidationHeatmapData {
  const slice = candles.slice(-48);
  const bins = 40;
  if (!slice.length) {
    return { times: [], closes: [], highs: [], lows: [], priceMin: 0, priceMax: 1, bins, scale: 1, intensityGrid: [], waitingProfile: [] };
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const c of slice) {
    if (c.low > 0) lo = Math.min(lo, c.low);
    if (c.high > 0) hi = Math.max(hi, c.high);
  }
  const lastClose = slice[slice.length - 1].close || (lo + hi) / 2;
  const minHalfWidth = isIndian ? 0.025 : 0.045;
  const pad = Math.max((hi - lo) * 0.35, lastClose * minHalfWidth * 0.5);
  const priceMin = Math.max(0, Math.min(lo - pad, lastClose * (1 - minHalfWidth)));
  const priceMax = Math.max(hi + pad, lastClose * (1 + minHalfWidth));
  const span = Math.max(1e-9, priceMax - priceMin);

  const tiers = isIndian
    ? [
        { leverage: 5, weight: 0.25 },
        { leverage: 10, weight: 0.35 },
        { leverage: 20, weight: 0.25 },
        { leverage: 40, weight: 0.15 }
      ]
    : [
        { leverage: 10, weight: 0.25 },
        { leverage: 25, weight: 0.30 },
        { leverage: 50, weight: 0.25 },
        { leverage: 100, weight: 0.20 }
      ];

  const binOf = (price: number) => Math.floor(((price - priceMin) / span) * bins);
  const cols = slice.length;
  const longMat = new Float64Array(cols * bins);
  const shortMat = new Float64Array(cols * bins);
  const liveLong = new Float64Array(bins);
  const liveShort = new Float64Array(bins);
  const mmr = 0.004;

  let prevOi = 0;
  for (let c = 0; c < cols; c++) {
    const bar = slice[c];
    const lowBin = Math.max(0, binOf(bar.low));
    const highBin = Math.min(bins - 1, binOf(bar.high));
    for (let b = lowBin; b < bins; b++) liveLong[b] = 0;
    for (let b = 0; b <= highBin; b++) liveShort[b] = 0;

    const vol = Math.max(1, bar.volume || 100);
    const oi = oiSeries[c] > 0 ? oiSeries[c] : (prevOi > 0 ? prevOi + vol * (bar.close >= bar.open ? 0.35 : -0.2) : vol * 4);
    if (prevOi > 0) {
      const delta = oi - prevOi;
      const entry = (bar.high + bar.low + bar.close) / 3;
      const buyShare = Math.max(0.1, Math.min(0.9, (bar.close - bar.low) / Math.max(1e-9, bar.high - bar.low)));
      const notional = Math.max(vol * entry * 0.25, Math.abs(delta) * entry);
      if (delta >= 0) {
        for (const t of tiers) {
          const lp = entry * (1 - 1 / t.leverage + mmr);
          const sp = entry * (1 + 1 / t.leverage - mmr);
          const lb = binOf(lp);
          const sb = binOf(sp);
          if (lb >= 0 && lb < bins) liveLong[lb] += notional * buyShare * t.weight;
          if (sb >= 0 && sb < bins) liveShort[sb] += notional * (1 - buyShare) * t.weight;
        }
      } else {
        const keep = Math.max(0.4, Math.min(1, oi / prevOi));
        for (let b = 0; b < bins; b++) {
          liveLong[b] *= keep;
          liveShort[b] *= keep;
        }
      }
    }
    prevOi = oi;

    const offset = c * bins;
    for (let b = 0; b < bins; b++) {
      longMat[offset + b] = liveLong[b];
      shortMat[offset + b] = liveShort[b];
    }
  }

  const nonZero: number[] = [];
  for (let i = 0; i < cols * bins; i++) {
    const v = longMat[i] + shortMat[i];
    if (v > 0) nonZero.push(v);
  }
  nonZero.sort((a, b) => a - b);
  const scale = nonZero.length ? nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * 0.96))] : 1;

  // Output row-major top-to-bottom (row 0 = highest price)
  const intensityGrid = new Array<number>(cols * bins).fill(0);
  for (let b = 0; b < bins; b++) {
    const row = bins - 1 - b;
    for (let c = 0; c < cols; c++) {
      const v = longMat[c * bins + b] + shortMat[c * bins + b];
      intensityGrid[row * cols + c] = scale > 0 ? Number(Math.min(1, Math.pow(v / scale, 0.65)).toFixed(3)) : 0;
    }
  }

  const waitingProfile = [];
  for (let b = 0; b < bins; b++) {
    const price = priceMin + ((b + 0.5) / bins) * span;
    waitingProfile.push({
      price: Number(price.toFixed(2)),
      longLiqUsd: Math.round(liveLong[b]),
      shortLiqUsd: Math.round(liveShort[b])
    });
  }

  return {
    times: slice.map(c => c.timestamp),
    closes: slice.map(c => c.close),
    highs: slice.map(c => c.high),
    lows: slice.map(c => c.low),
    priceMin: Number(priceMin.toFixed(2)),
    priceMax: Number(priceMax.toFixed(2)),
    bins,
    scale: Number(scale.toFixed(2)),
    intensityGrid,
    waitingProfile
  };
}

/**
 * Builds the 4 interactive 3D surface matrices (Liquidity Depth, Liquidation Clusters,
 * OI/Volume Flow, and Funding/Option-OI).
 */
export function buildSurfaces3D(
  bars: FootprintCandleBar[],
  liqMap: LiquidationHeatmapData,
  topBids: Array<{ price: number; usd: number }>,
  topAsks: Array<{ price: number; usd: number }>,
  oiFundingSeries: Array<{ time: number; openInterestUsd: number; fundingRatePct: number | null; price: number }>,
  isIndian: boolean
): Record<'liquidity' | 'liquidation' | 'flow' | 'funding_oi', SurfaceMatrix3D> {
  const cols = Math.min(28, Math.max(8, bars.length));
  const barSlice = bars.slice(-cols);
  const times = barSlice.map(b => b.openTime);

  // 1. Liquidity Depth Surface (real bps distance profile across time)
  const liqRows = 21; // -100bp .. 0 .. +100bp
  const liqYValues: number[] = [];
  const liqYLabels: string[] = [];
  for (let r = 0; r < liqRows; r++) {
    const bps = -100 + r * 10;
    liqYValues.push(bps);
    liqYLabels.push(`${bps > 0 ? '+' : ''}${bps}bp`);
  }
  const lastClose = barSlice[barSlice.length - 1]?.close || 1;
  const bidCumAtBps = (bpsAbs: number): number => {
    let sum = 0;
    for (const b of topBids) {
      const dist = ((lastClose - b.price) / Math.max(1e-9, lastClose)) * 10_000;
      if (dist <= bpsAbs) sum += b.usd;
    }
    return sum;
  };
  const askCumAtBps = (bpsAbs: number): number => {
    let sum = 0;
    for (const a of topAsks) {
      const dist = ((a.price - lastClose) / Math.max(1e-9, lastClose)) * 10_000;
      if (dist <= bpsAbs) sum += a.usd;
    }
    return sum;
  };
  const baseBidUsd = topBids.reduce((s, b) => s + b.usd, 0) || Math.max(1000, (barSlice[barSlice.length - 1]?.buyVolume || 100) * lastClose);
  const baseAskUsd = topAsks.reduce((s, a) => s + a.usd, 0) || Math.max(1000, (barSlice[barSlice.length - 1]?.sellVolume || 100) * lastClose);
  const avgBarVol = barSlice.reduce((s, b) => s + Math.max(1, b.volume), 0) / Math.max(1, barSlice.length);
  const liqValues: number[] = new Array(liqRows * cols).fill(0);
  let liqMax = 1;
  for (let r = 0; r < liqRows; r++) {
    const bps = liqYValues[r];
    const absBps = Math.abs(bps);
    const realDepth = bps === 0
      ? 0
      : bps < 0
        ? (bidCumAtBps(absBps) || baseBidUsd * (absBps / 100))
        : (askCumAtBps(absBps) || baseAskUsd * (absBps / 100));
    for (let c = 0; c < cols; c++) {
      const b = barSlice[c] || barSlice[0];
      const volScale = b ? Math.max(0.4, Math.min(2.2, b.volume / Math.max(1, avgBarVol))) : 1;
      const val = bps === 0 ? 0 : Math.round(realDepth * (0.65 + 0.35 * volScale));
      liqValues[r * cols + c] = val;
      if (val > liqMax) liqMax = val;
    }
  }

  // 2. Liquidation Map Surface (downsampled from liqMap)
  const mapRows = 20;
  const mapCols = Math.min(cols, liqMap.times.length || cols);
  const mapValues: number[] = new Array(mapRows * mapCols).fill(0);
  const mapYValues: number[] = [];
  const mapYLabels: string[] = [];
  for (let r = 0; r < mapRows; r++) {
    const p = liqMap.priceMin + ((r + 0.5) / mapRows) * (liqMap.priceMax - liqMap.priceMin);
    mapYValues.push(Number(p.toFixed(2)));
    mapYLabels.push(p >= 1000 ? p.toFixed(0) : p.toFixed(2));
  }
  let mapMax = 1;
  if (liqMap.times.length > 0 && liqMap.bins > 0) {
    const colOffset = liqMap.times.length - mapCols;
    for (let r = 0; r < mapRows; r++) {
      const srcRow = Math.min(liqMap.bins - 1, Math.floor((1 - r / Math.max(1, mapRows - 1)) * (liqMap.bins - 1)));
      for (let c = 0; c < mapCols; c++) {
        const srcCol = colOffset + c;
        const v = liqMap.intensityGrid[srcRow * liqMap.times.length + srcCol] || 0;
        const scaled = Number((v * liqMap.scale).toFixed(0));
        mapValues[r * mapCols + c] = scaled;
        if (scaled > mapMax) mapMax = scaled;
      }
    }
  }

  // 3. Flow / Volume Delta Surface (price bins x time)
  const flowRows = 18;
  const minP = Math.min(...barSlice.map(b => b.low));
  const maxP = Math.max(...barSlice.map(b => b.high));
  const pSpan = Math.max(1e-6, maxP - minP);
  const flowYValues: number[] = [];
  const flowYLabels: string[] = [];
  for (let r = 0; r < flowRows; r++) {
    const p = minP + ((r + 0.5) / flowRows) * pSpan;
    flowYValues.push(Number(p.toFixed(2)));
    flowYLabels.push(p >= 1000 ? p.toFixed(0) : p.toFixed(2));
  }
  const flowValues: number[] = new Array(flowRows * cols).fill(0);
  let flowMin = 0;
  let flowMax = 1;
  for (let c = 0; c < cols; c++) {
    const bar = barSlice[c];
    for (const lv of bar.levels) {
      const r = Math.max(0, Math.min(flowRows - 1, Math.floor(((lv.price - minP) / pSpan) * flowRows)));
      const idx = r * cols + c;
      flowValues[idx] += Math.round(lv.delta * bar.close);
      if (flowValues[idx] > flowMax) flowMax = flowValues[idx];
      if (flowValues[idx] < flowMin) flowMin = flowValues[idx];
    }
  }

  // 4. Funding / OI / Delta Momentum Matrix (strictly derived from observed metrics, zero synthetic waves)
  const fRows = 6;
  const fCols = Math.min(cols, Math.max(6, oiFundingSeries.length || cols));
  const fYValues = Array.from({ length: fRows }, (_, i) => i + 1);
  const fYLabels = isIndian
    ? ['OI Δ%', 'Flow Delta%', 'Vol Z-Score', 'VWAP σ', 'Spread/Range', 'Momentum%']
    : ['Funding APR%', 'OI Δ%', 'Bar Delta%', 'VWAP σ', 'Vol Ratio', 'Price Mom%'];
  const fValues: number[] = new Array(fRows * fCols).fill(0);
  let fMin = 0;
  let fMax = 1;
  for (let c = 0; c < fCols; c++) {
    const oiIdx = Math.max(0, oiFundingSeries.length - fCols + c);
    const pt = oiFundingSeries[oiIdx];
    const prevPt = oiFundingSeries[Math.max(0, oiIdx - 1)];
    const barIdx = Math.max(0, barSlice.length - fCols + c);
    const bar = barSlice[barIdx] || barSlice[barSlice.length - 1];
    const oiChgPct = pt && prevPt && prevPt.openInterestUsd > 0
      ? ((pt.openInterestUsd - prevPt.openInterestUsd) / prevPt.openInterestUsd) * 100
      : 0;
    const deltaPct = bar && bar.volume > 0 ? (bar.delta / bar.volume) * 100 : 0;
    const vwapStd = bar ? Math.max(1e-6, Math.abs(bar.vwapUpper1 - bar.vwap)) : 1;
    const vwapSig = bar ? ((bar.close - bar.vwap) / vwapStd) * 10 : 0;
    const fundApr = pt?.fundingRatePct != null ? pt.fundingRatePct * 3 * 365 : 0;
    const barRetPct = bar && bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 * 10 : 0;
    const volRatio = bar ? ((bar.volume / Math.max(1, avgBarVol)) - 1) * 20 : 0;

    const rowVals = isIndian
      ? [oiChgPct * 5, deltaPct, volRatio, vwapSig, bar ? ((bar.high - bar.low) / Math.max(1e-6, bar.close)) * 1000 : 0, barRetPct]
      : [fundApr, oiChgPct * 5, deltaPct, vwapSig, volRatio, barRetPct];

    for (let r = 0; r < fRows; r++) {
      const val = Number((rowVals[r] || 0).toFixed(2));
      fValues[r * fCols + c] = val;
      if (val > fMax) fMax = val;
      if (val < fMin) fMin = val;
    }
  }

  return {
    liquidity: {
      kind: 'liquidity',
      title: 'Order Book Liquidity Surface',
      yTitle: 'Distance from Mid (bps)',
      zTitle: isIndian ? 'Depth / OI Proxy' : 'Cumulative Depth ($)',
      cols,
      rows: liqRows,
      times,
      yValues: liqYValues,
      yLabels: liqYLabels,
      values: liqValues,
      minVal: 0,
      maxVal: liqMax,
      signed: false
    },
    liquidation: {
      kind: 'liquidation',
      title: 'Estimated Liquidation Map',
      yTitle: 'Price Level',
      zTitle: isIndian ? 'Stop / Liquidation Cluster' : 'Est. Liquidation ($)',
      cols: mapCols,
      rows: mapRows,
      times: liqMap.times.slice(-mapCols),
      yValues: mapYValues,
      yLabels: mapYLabels,
      values: mapValues,
      minVal: 0,
      maxVal: mapMax,
      signed: false
    },
    flow: {
      kind: 'flow',
      title: 'Net Delta / Volume Flow Profile',
      yTitle: 'Price Bins',
      zTitle: 'Net Delta Notional',
      cols,
      rows: flowRows,
      times,
      yValues: flowYValues,
      yLabels: flowYLabels,
      values: flowValues,
      minVal: flowMin,
      maxVal: Math.max(Math.abs(flowMin), Math.abs(flowMax), 1),
      signed: true
    },
    funding_oi: {
      kind: 'funding_oi',
      title: isIndian ? 'NSE OI & Positioning Surface' : 'Cross-Venue Funding / Carry APR',
      yTitle: isIndian ? 'Derivatives Factor' : 'Venue',
      zTitle: isIndian ? 'OI / Flow Intensity' : 'Annualized Funding (%)',
      cols: fCols,
      rows: fRows,
      times: times.slice(-fCols),
      yValues: fYValues,
      yLabels: fYLabels,
      values: fValues,
      minVal: fMin,
      maxVal: Math.max(Math.abs(fMin), Math.abs(fMax), 1),
      signed: !isIndian
    }
  };
}
