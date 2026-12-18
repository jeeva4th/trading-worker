import { Candle, FvgZone, VolumeProfileLevels } from '../types';

export interface SwingPivot {
  index: number;
  timestamp: number;
  price: number;
  type: 'HIGH' | 'LOW';
}

export interface MarketStructureAnalysis {
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  event: 'BOS_BULL' | 'BOS_BEAR' | 'CHOCH_BULL' | 'CHOCH_BEAR' | 'NONE';
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
  swingSequence: Array<'HH' | 'HL' | 'LH' | 'LL'>;
  pivots: SwingPivot[];
  isConsolidating?: boolean;
  structureQuality?: number; // 0-100
}

export interface CandlestickPatternResult {
  pattern: 'BULLISH_ENGULFING' | 'BEARISH_ENGULFING' | 'BULLISH_PINBAR' | 'BEARISH_PINBAR' | 'NONE';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface OrderBlockZone {
  type: 'BULLISH' | 'BEARISH';
  low: number;
  high: number;
  timestamp: number;
}

export interface SupportResistanceZones {
  supportLevels: number[];
  resistanceLevels: number[];
}

export interface LiquiditySweepAnalysis {
  sellSideLiquidity: number;
  buySideLiquidity: number;
  previousDayHigh: number | null;
  previousDayLow: number | null;
  previousWeekHigh: number | null;
  previousWeekLow: number | null;
  bullishSweep: boolean;
  bearishSweep: boolean;
  bullishReactionConfirmed: boolean;
  bearishReactionConfirmed: boolean;
  sweptLevelLabel: string | null;
  falseBreakoutUp: boolean;
  falseBreakoutDown: boolean;
  lowerWickRatio: number;
  upperWickRatio: number;
}

/**
 * Detects confirmed swing high/low pivots without look-ahead bias:
 * a pivot at index `i` is only confirmed once `rightBars` subsequent bars have closed.
 */
export function detectSwingPivots(candles: Candle[], leftBars = 3, rightBars = 3): SwingPivot[] {
  const pivots: SwingPivot[] = [];
  if (candles.length < leftBars + rightBars + 1) return pivots;

  for (let i = leftBars; i < candles.length - rightBars; i++) {
    const center = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - leftBars; j <= i + rightBars; j++) {
      if (j === i) continue;
      if (candles[j].high >= center.high) isHigh = false;
      if (candles[j].low <= center.low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      pivots.push({ index: i, timestamp: center.timestamp, price: center.high, type: 'HIGH' });
    }
    if (isLow) {
      pivots.push({ index: i, timestamp: center.timestamp, price: center.low, type: 'LOW' });
    }
  }

  return pivots;
}

/**
 * Identifies BOS (Break of Structure) and CHoCH (Change of Character) from confirmed swing pivots.
 */
export function analyzeMarketStructure(candles: Candle[], leftBars = 3, rightBars = 2): MarketStructureAnalysis {
  if (candles.length < 15) {
    return { bias: 'NEUTRAL', event: 'NONE', lastSwingHigh: null, lastSwingLow: null, swingSequence: [], pivots: [] };
  }

  const pivots = detectSwingPivots(candles, leftBars, rightBars);
  const highs = pivots.filter(p => p.type === 'HIGH');
  const lows = pivots.filter(p => p.type === 'LOW');

  const lastHigh = highs.length > 0 ? highs[highs.length - 1] : null;
  const prevHigh = highs.length > 1 ? highs[highs.length - 2] : null;
  const lastLow = lows.length > 0 ? lows[lows.length - 1] : null;
  const prevLow = lows.length > 1 ? lows[lows.length - 2] : null;

  let priorBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (lastHigh && prevHigh && lastLow && prevLow) {
    if (lastHigh.price > prevHigh.price && lastLow.price > prevLow.price) priorBias = 'BULLISH';
    else if (lastHigh.price < prevHigh.price && lastLow.price < prevLow.price) priorBias = 'BEARISH';
  }

  const current = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  let event: MarketStructureAnalysis['event'] = 'NONE';
  let bias = priorBias;

  if (lastHigh && current.close > lastHigh.price && prev.close <= lastHigh.price) {
    event = priorBias === 'BEARISH' ? 'CHOCH_BULL' : 'BOS_BULL';
    bias = 'BULLISH';
  } else if (lastLow && current.close < lastLow.price && prev.close >= lastLow.price) {
    event = priorBias === 'BULLISH' ? 'CHOCH_BEAR' : 'BOS_BEAR';
    bias = 'BEARISH';
  } else if (lastHigh && current.close > lastHigh.price) {
    bias = 'BULLISH';
    if (priorBias === 'BEARISH') event = 'CHOCH_BULL';
  } else if (lastLow && current.close < lastLow.price) {
    bias = 'BEARISH';
    if (priorBias === 'BULLISH') event = 'CHOCH_BEAR';
  }

  const swingSequence: Array<'HH' | 'HL' | 'LH' | 'LL'> = [];
  if (highs.length > 1 && lastHigh && prevHigh) {
    swingSequence.push(lastHigh.price > prevHigh.price ? 'HH' : 'LH');
  }
  if (lows.length > 1 && lastLow && prevLow) {
    swingSequence.push(lastLow.price > prevLow.price ? 'HL' : 'LL');
  }

  // Detect consolidation: mixed HH/LL or LH/HL without a fresh BOS/CHoCH, or tight swing compression
  const isMixed =
    (swingSequence.includes('HH') && swingSequence.includes('LL')) ||
    (swingSequence.includes('LH') && swingSequence.includes('HL'));
  const isConsolidating = event === 'NONE' && (priorBias === 'NEUTRAL' || isMixed);
  const structureQuality = event !== 'NONE'
    ? 85
    : (priorBias !== 'NEUTRAL' && !isMixed)
      ? 72
      : 40;

  return {
    bias,
    event,
    lastSwingHigh: lastHigh ? lastHigh.price : null,
    lastSwingLow: lastLow ? lastLow.price : null,
    swingSequence,
    pivots,
    isConsolidating,
    structureQuality
  };
}

/**
 * Clusters confirmed swing pivots into Support and Resistance levels relative to current price.
 */
export function detectSupportResistance(
  candles: Candle[],
  atr: number,
  maxLevels = 4
): SupportResistanceZones {
  if (candles.length < 15) return { supportLevels: [], resistanceLevels: [] };
  const currentClose = candles[candles.length - 1].close;
  const tol = Math.max(currentClose * 0.002, atr * 0.6);
  const pivots = detectSwingPivots(candles, 3, 2);

  const clusters: { price: number; touches: number; lastIdx: number }[] = [];
  for (const p of pivots) {
    const match = clusters.find(c => Math.abs(c.price - p.price) <= tol);
    if (match) {
      match.price = (match.price * match.touches + p.price) / (match.touches + 1);
      match.touches += 1;
      match.lastIdx = Math.max(match.lastIdx, p.index);
    } else {
      clusters.push({ price: p.price, touches: 1, lastIdx: p.index });
    }
  }

  clusters.sort((a, b) => (b.touches * 10 + b.lastIdx * 0.05) - (a.touches * 10 + a.lastIdx * 0.05));

  const supportLevels = clusters
    .filter(c => c.price <= currentClose)
    .slice(0, maxLevels)
    .map(c => Number(c.price.toFixed(4)))
    .sort((a, b) => b - a);

  const resistanceLevels = clusters
    .filter(c => c.price > currentClose)
    .slice(0, maxLevels)
    .map(c => Number(c.price.toFixed(4)))
    .sort((a, b) => a - b);

  return { supportLevels, resistanceLevels };
}

/**
 * Detects 3-candle Fair Value Gaps (FVG) and tracks whether subsequent bars mitigated them.
 */
export function detectFairValueGaps(candles: Candle[], lookback = 50): FvgZone[] {
  const zones: FvgZone[] = [];
  if (candles.length < 5) return zones;

  const start = Math.max(2, candles.length - lookback);
  for (let i = start; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];

    // Bullish FVG: candle[i-2].high < candle[i].low
    if (c2.low > c0.high) {
      let mitigated = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].low <= c0.high) {
          mitigated = true;
          break;
        }
      }
      zones.push({
        type: 'BULLISH',
        low: Number(c0.high.toFixed(4)),
        high: Number(c2.low.toFixed(4)),
        timestamp: candles[i - 1].timestamp,
        mitigated
      });
    }

    // Bearish FVG: candle[i-2].low > candle[i].high
    if (c2.high < c0.low) {
      let mitigated = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].high >= c0.low) {
          mitigated = true;
          break;
        }
      }
      zones.push({
        type: 'BEARISH',
        low: Number(c2.high.toFixed(4)),
        high: Number(c0.low.toFixed(4)),
        timestamp: candles[i - 1].timestamp,
        mitigated
      });
    }
  }

  return zones;
}

/**
 * Computes Volume Profile (POC, VAH, VAL) across the given candle window.
 */
export function computeVolumeProfile(candles: Candle[], bins = 24, valueAreaPct = 0.7): VolumeProfileLevels | null {
  if (candles.length < 5) return null;
  let minLow = Infinity;
  let maxHigh = -Infinity;
  let totalVolume = 0;

  for (const c of candles) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
    totalVolume += Math.max(0, c.volume);
  }

  if (!(maxHigh > minLow) || totalVolume <= 0) {
    const mid = candles[candles.length - 1].close;
    return { poc: mid, vah: mid, val: mid, totalVolume: 0 };
  }

  const binCount = Math.max(8, bins);
  const step = (maxHigh - minLow) / binCount;
  const volBins = new Array<number>(binCount).fill(0);

  for (const c of candles) {
    const vol = Math.max(0, c.volume);
    if (vol === 0) continue;
    const tp = (c.high + c.low + c.close) / 3;
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((tp - minLow) / step)));
    volBins[idx] += vol;
  }

  let pocIdx = 0;
  for (let i = 1; i < binCount; i++) {
    if (volBins[i] > volBins[pocIdx]) pocIdx = i;
  }

  const targetVol = totalVolume * valueAreaPct;
  let accVol = volBins[pocIdx];
  let lowIdx = pocIdx;
  let highIdx = pocIdx;

  while (accVol < targetVol && (lowIdx > 0 || highIdx < binCount - 1)) {
    const lowerVol = lowIdx > 0 ? volBins[lowIdx - 1] : -1;
    const upperVol = highIdx < binCount - 1 ? volBins[highIdx + 1] : -1;
    if (upperVol >= lowerVol && highIdx < binCount - 1) {
      highIdx += 1;
      accVol += volBins[highIdx];
    } else if (lowIdx > 0) {
      lowIdx -= 1;
      accVol += volBins[lowIdx];
    } else {
      break;
    }
  }

  const binCenter = (idx: number) => minLow + (idx + 0.5) * step;

  return {
    poc: Number(binCenter(pocIdx).toFixed(4)),
    vah: Number((minLow + (highIdx + 1) * step).toFixed(4)),
    val: Number((minLow + lowIdx * step).toFixed(4)),
    totalVolume: Number(totalVolume.toFixed(2))
  };
}

/**
 * Computes causal Previous Day High/Low (PDH/PDL) and Previous Week High/Low (PWH/PWL)
 * from closed bars prior to the current bar's UTC day/week.
 */
export function computeSessionHighLowLevels(candles: Candle[]): {
  previousDayHigh: number | null;
  previousDayLow: number | null;
  previousWeekHigh: number | null;
  previousWeekLow: number | null;
} {
  if (candles.length < 2) {
    return { previousDayHigh: null, previousDayLow: null, previousWeekHigh: null, previousWeekLow: null };
  }
  const latestTs = candles[candles.length - 1].timestamp;
  const currentDay = new Date(latestTs).toISOString().slice(0, 10);
  const getWeekKey = (ts: number) => {
    const d = new Date(ts);
    const utcDay = d.getUTCDay() || 7;
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - utcDay + 1));
    return monday.toISOString().slice(0, 10);
  };
  const currentWeek = getWeekKey(latestTs);

  let prevDayKey: string | null = null;
  let prevWeekKey: string | null = null;
  for (let i = candles.length - 2; i >= 0; i--) {
    const dk = new Date(candles[i].timestamp).toISOString().slice(0, 10);
    if (!prevDayKey && dk !== currentDay) prevDayKey = dk;
    const wk = getWeekKey(candles[i].timestamp);
    if (!prevWeekKey && wk !== currentWeek) prevWeekKey = wk;
    if (prevDayKey && prevWeekKey) break;
  }

  let pdh: number | null = null;
  let pdl: number | null = null;
  let pwh: number | null = null;
  let pwl: number | null = null;

  for (let i = 0; i < candles.length - 1; i++) {
    const c = candles[i];
    if (prevDayKey && new Date(c.timestamp).toISOString().slice(0, 10) === prevDayKey) {
      pdh = pdh === null ? c.high : Math.max(pdh, c.high);
      pdl = pdl === null ? c.low : Math.min(pdl, c.low);
    }
    if (prevWeekKey && getWeekKey(c.timestamp) === prevWeekKey) {
      pwh = pwh === null ? c.high : Math.max(pwh, c.high);
      pwl = pwl === null ? c.low : Math.min(pwl, c.low);
    }
  }

  return { previousDayHigh: pdh, previousDayLow: pdl, previousWeekHigh: pwh, previousWeekLow: pwl };
}

/**
 * Evaluates SSL/BSL liquidity sweeps (including PDH/PDL & PWH/PWL), reaction confirmation,
 * rejection wicks, and false breakouts. Avoids treating every tiny wick as a valid sweep.
 */
export function detectLiquiditySweeps(candles: Candle[], lookback = 20): LiquiditySweepAnalysis {
  const current = candles[candles.length - 1];
  if (!current || candles.length < 2) {
    const px = current?.close ?? 0;
    return {
      sellSideLiquidity: px, buySideLiquidity: px,
      previousDayHigh: null, previousDayLow: null,
      previousWeekHigh: null, previousWeekLow: null,
      bullishSweep: false, bearishSweep: false,
      bullishReactionConfirmed: false, bearishReactionConfirmed: false,
      sweptLevelLabel: null, falseBreakoutUp: false, falseBreakoutDown: false,
      lowerWickRatio: 0, upperWickRatio: 0
    };
  }
  const prev = candles[candles.length - 2] || current;
  const poolWindow = candles.slice(-(lookback + 1), -1);
  const sellSideLiquidity = Math.min(...poolWindow.map(c => c.low));
  const buySideLiquidity = Math.max(...poolWindow.map(c => c.high));

  const sessionLevels = computeSessionHighLowLevels(candles);

  const range = Math.max(1e-8, current.high - current.low);
  const prevRange = Math.max(1e-8, prev.high - prev.low);
  const lowerWick = Math.min(current.open, current.close) - current.low;
  const upperWick = current.high - Math.max(current.open, current.close);
  const lowerWickRatio = lowerWick / range;
  const upperWickRatio = upperWick / range;

  // Average recent range & volume for reaction confirmation (avoid weak noise wicks)
  const recentBars = candles.slice(-15, -1);
  const avgRange = recentBars.length > 0
    ? recentBars.reduce((s, c) => s + (c.high - c.low), 0) / recentBars.length
    : range;
  const avgVol = recentBars.length > 0
    ? recentBars.reduce((s, c) => s + c.volume, 0) / recentBars.length
    : current.volume;
  const hasMeaningfulSize = range >= avgRange * 0.65 || prevRange >= avgRange * 0.65;
  const hasVolumeSupport = avgVol <= 0 || current.volume >= avgVol * 0.75 || prev.volume >= avgVol * 0.85;

  const sslTargets: Array<{ level: number; label: string }> = [{ level: sellSideLiquidity, label: 'SSL' }];
  if (sessionLevels.previousDayLow !== null) sslTargets.push({ level: sessionLevels.previousDayLow, label: 'PDL' });
  if (sessionLevels.previousWeekLow !== null) sslTargets.push({ level: sessionLevels.previousWeekLow, label: 'PWL' });

  const bslTargets: Array<{ level: number; label: string }> = [{ level: buySideLiquidity, label: 'BSL' }];
  if (sessionLevels.previousDayHigh !== null) bslTargets.push({ level: sessionLevels.previousDayHigh, label: 'PDH' });
  if (sessionLevels.previousWeekHigh !== null) bslTargets.push({ level: sessionLevels.previousWeekHigh, label: 'PWH' });

  let sweptLevelLabel: string | null = null;
  let sweptSslCurrent = false;
  let sweptSslPrev = false;
  for (const t of sslTargets) {
    if (current.low < t.level && current.close > t.level) {
      sweptSslCurrent = true;
      sweptLevelLabel = t.label;
      break;
    }
    if (prev.low < t.level && current.close > t.level && current.close > current.open) {
      sweptSslPrev = true;
      sweptLevelLabel = t.label;
      break;
    }
  }

  let sweptBslCurrent = false;
  let sweptBslPrev = false;
  for (const t of bslTargets) {
    if (current.high > t.level && current.close < t.level) {
      sweptBslCurrent = true;
      sweptLevelLabel = sweptLevelLabel || t.label;
      break;
    }
    if (prev.high > t.level && current.close < t.level && current.close < current.open) {
      sweptBslPrev = true;
      sweptLevelLabel = sweptLevelLabel || t.label;
      break;
    }
  }

  // Meaningful reaction confirmation:
  // Either a strong lower/upper wick rejection (>= 0.35) closing back inside with volume/size,
  // OR a 2-bar sweep-and-displace closing strongly in reversal direction above/below prior bar.
  const bullishReactionConfirmed =
    (sweptSslCurrent && lowerWickRatio >= 0.32 && current.close >= current.open - range * 0.15 && hasMeaningfulSize && hasVolumeSupport) ||
    (sweptSslPrev && current.close > prev.high && current.close > current.open && hasVolumeSupport);

  const bearishReactionConfirmed =
    (sweptBslCurrent && upperWickRatio >= 0.32 && current.close <= current.open + range * 0.15 && hasMeaningfulSize && hasVolumeSupport) ||
    (sweptBslPrev && current.close < prev.low && current.close < current.open && hasVolumeSupport);

  const bullishSweep = bullishReactionConfirmed || sweptSslCurrent || sweptSslPrev;
  const bearishSweep = bearishReactionConfirmed || sweptBslCurrent || sweptBslPrev;

  // False breakout up: wicked above resistance/BSL and closed back below with notable upper wick
  const falseBreakoutUp = current.high > buySideLiquidity && current.close <= buySideLiquidity && upperWickRatio >= 0.3;
  // False breakout down: wicked below support/SSL and closed back above with notable lower wick
  const falseBreakoutDown = current.low < sellSideLiquidity && current.close >= sellSideLiquidity && lowerWickRatio >= 0.3;

  return {
    sellSideLiquidity,
    buySideLiquidity,
    previousDayHigh: sessionLevels.previousDayHigh,
    previousDayLow: sessionLevels.previousDayLow,
    previousWeekHigh: sessionLevels.previousWeekHigh,
    previousWeekLow: sessionLevels.previousWeekLow,
    bullishSweep,
    bearishSweep,
    bullishReactionConfirmed,
    bearishReactionConfirmed,
    sweptLevelLabel,
    falseBreakoutUp,
    falseBreakoutDown,
    lowerWickRatio,
    upperWickRatio
  };
}

/**
 * Detects classic price-action candlestick reversal/engulfing patterns on the latest closed bar.
 */
export function detectCandlestickPattern(candles: Candle[]): CandlestickPatternResult {
  if (candles.length < 2) return { pattern: 'NONE', bias: 'NEUTRAL' };
  const cur = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const range = Math.max(1e-8, cur.high - cur.low);
  const body = Math.abs(cur.close - cur.open);
  const lowerWick = Math.min(cur.open, cur.close) - cur.low;
  const upperWick = cur.high - Math.max(cur.open, cur.close);

  if (prev.close < prev.open && cur.close > cur.open && cur.close >= prev.open && cur.open <= prev.close && body > range * 0.45) {
    return { pattern: 'BULLISH_ENGULFING', bias: 'BULLISH' };
  }
  if (prev.close > prev.open && cur.close < cur.open && cur.close <= prev.open && cur.open >= prev.close && body > range * 0.45) {
    return { pattern: 'BEARISH_ENGULFING', bias: 'BEARISH' };
  }
  if (lowerWick >= range * 0.55 && upperWick <= range * 0.2 && cur.close >= cur.open) {
    return { pattern: 'BULLISH_PINBAR', bias: 'BULLISH' };
  }
  if (upperWick >= range * 0.55 && lowerWick <= range * 0.2 && cur.close <= cur.open) {
    return { pattern: 'BEARISH_PINBAR', bias: 'BEARISH' };
  }
  return { pattern: 'NONE', bias: 'NEUTRAL' };
}

/**
 * Identifies unmitigated Bullish (Demand) and Bearish (Supply) Order Blocks prior to impulsive displacements.
 */
export function detectOrderBlocks(candles: Candle[], lookback = 40): OrderBlockZone[] {
  const obs: OrderBlockZone[] = [];
  if (candles.length < 10) return obs;
  const start = Math.max(1, candles.length - lookback);
  for (let i = start; i < candles.length - 2; i++) {
    const ob = candles[i];
    const next = candles[i + 1];
    const next2 = candles[i + 2];
    const obRange = Math.max(1e-8, ob.high - ob.low);
    // Bullish OB: bearish candle followed by strong bullish displacement
    if (ob.close < ob.open && next.close > ob.high && next2.close > next.open && (next.close - next.open) > obRange * 1.1) {
      obs.push({ type: 'BULLISH', low: ob.low, high: ob.high, timestamp: ob.timestamp });
    }
    // Bearish OB: bullish candle followed by strong bearish displacement
    if (ob.close > ob.open && next.close < ob.low && next2.close < next.open && (next.open - next.close) > obRange * 1.1) {
      obs.push({ type: 'BEARISH', low: ob.low, high: ob.high, timestamp: ob.timestamp });
    }
  }
  return obs.slice(-6);
}
