import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectCandlestickPattern,
  detectFairValueGaps,
  detectLiquiditySweeps,
  detectOrderBlocks,
  detectSupportResistance,
  detectSwingPivots,
  SwingPivot
} from '../intelligence/marketStructure';
import { Candle, FvgZone, VolumeProfileLevels } from '../types';

export interface DetectedPattern {
  name: string;
  category: 'CHART_PATTERN' | 'CANDLESTICK' | 'SMC_LIQUIDITY' | 'INDICATOR_STRUCTURE';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number; // 0-100
  status: 'CONFIRMED' | 'FORMING' | 'ACTIVE_ZONE';
  priceLevel?: number;
  description: string;
  skillSource?: string;
}

export interface MarketHealthSignals {
  maAlignment: 'BULLISH' | 'BEARISH' | 'MIXED';
  distributionDays: number;
  exhaustionWarning: boolean;
}

export interface PatternScanReport {
  symbol: string;
  timeframe: string;
  currentPrice: number;
  atr: number;
  rsi: number;
  bbWidthPct: number;
  overallBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  patterns: DetectedPattern[];
  supportLevels: number[];
  resistanceLevels: number[];
  activeBullFvgs: FvgZone[];
  activeBearFvgs: FvgZone[];
  volumeProfile: VolumeProfileLevels | null;
  vwap: number;
  ssl: number;
  bsl: number;
  emaFast: number;
  emaSlow: number;
  emaMacro: number | null;
  swingSequence: Array<'HH' | 'HL' | 'LH' | 'LL'>;
  structureEvent: string;
  candlestickCompositeScore?: number;
  marketHealthSignals?: MarketHealthSignals;
  appliedSkills?: string[];
}

function linearSlope(points: SwingPivot[]): number {
  if (points.length < 2) return 0;
  const n = points.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (const p of points) {
    sumX += p.index;
    sumY += p.price;
    sumXY += p.index * p.price;
    sumXX += p.index * p.index;
  }
  const denom = n * sumXX - sumX * sumX;
  return denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
}

/**
 * Comprehensive quantitative chart, candlestick, SMC, and divergence pattern detector.
 */
export class PatternAnalyzer {
  static analyze(candles: Candle[], symbol = 'ASSET', timeframe = '15m'): PatternScanReport {
    const empty: PatternScanReport = {
      symbol,
      timeframe,
      currentPrice: candles[candles.length - 1]?.close ?? 0,
      atr: 0,
      rsi: 50,
      bbWidthPct: 0,
      overallBias: 'NEUTRAL',
      patterns: [],
      supportLevels: [],
      resistanceLevels: [],
      activeBullFvgs: [],
      activeBearFvgs: [],
      volumeProfile: null,
      vwap: candles[candles.length - 1]?.close ?? 0,
      ssl: 0,
      bsl: 0,
      emaFast: candles[candles.length - 1]?.close ?? 0,
      emaSlow: candles[candles.length - 1]?.close ?? 0,
      emaMacro: null,
      swingSequence: [],
      structureEvent: 'NONE'
    };

    if (candles.length < 30) return empty;

    const evalCandles = candles.slice(-160);
    const cur = evalCandles[evalCandles.length - 1];
    const prev = evalCandles[evalCandles.length - 2];
    const prev2 = evalCandles[evalCandles.length - 3];

    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, 14);
    const ema9List = TechnicalIndicators.getEMA(evalCandles, 9);
    const ema21List = TechnicalIndicators.getEMA(evalCandles, 21);
    const ema200List = TechnicalIndicators.getEMA(candles, 200);
    const bbList = TechnicalIndicators.getBollingerBands(evalCandles, 20, 2);
    const vwapList = TechnicalIndicators.getSessionVWAP(evalCandles);

    const atr = atrList[atrList.length - 1] ?? cur.close * 0.01;
    const rsi = rsiList[rsiList.length - 1] ?? 50;
    const emaFast = ema9List[ema9List.length - 1] ?? cur.close;
    const prevFast = ema9List[ema9List.length - 2] ?? emaFast;
    const emaSlow = ema21List[ema21List.length - 1] ?? cur.close;
    const prevSlow = ema21List[ema21List.length - 2] ?? emaSlow;
    const emaMacro = ema200List.length > 0 ? ema200List[ema200List.length - 1] : null;
    const bb = bbList[bbList.length - 1];
    const bbWidthPct = bb && bb.middle > 0 ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;
    const vwap = vwapList[vwapList.length - 1]?.vwap ?? cur.close;

    const patterns: DetectedPattern[] = [];
    const structure = analyzeMarketStructure(evalCandles);
    const sr = detectSupportResistance(evalCandles, atr);
    const fvgs = detectFairValueGaps(evalCandles, 50);
    const activeBullFvgs = fvgs.filter(z => z.type === 'BULLISH' && !z.mitigated);
    const activeBearFvgs = fvgs.filter(z => z.type === 'BEARISH' && !z.mitigated);
    const sweeps = detectLiquiditySweeps(evalCandles, 20);
    const candlePat = detectCandlestickPattern(evalCandles);
    const orderBlocks = detectOrderBlocks(evalCandles, 40);
    const vp = computeVolumeProfile(evalCandles.slice(-60));
    const pivots = detectSwingPivots(evalCandles, 3, 2);
    const highs = pivots.filter(p => p.type === 'HIGH').slice(-5);
    const lows = pivots.filter(p => p.type === 'LOW').slice(-5);

    // 1. Classical Swing Chart Patterns
    const tol = Math.max(cur.close * 0.0025, atr * 0.8);

    // Double Top & Double Bottom
    if (highs.length >= 2) {
      const h2 = highs[highs.length - 1];
      const h1 = highs[highs.length - 2];
      if (h2.index - h1.index >= 4 && Math.abs(h2.price - h1.price) <= tol) {
        const betweenLows = evalCandles.slice(h1.index, h2.index + 1).map(c => c.low);
        const neckline = betweenLows.length > 0 ? Math.min(...betweenLows) : cur.low;
        const confirmed = cur.close < neckline;
        patterns.push({
          name: 'Double Top (M-Reversal)',
          category: 'CHART_PATTERN',
          bias: 'BEARISH',
          confidence: confirmed ? 84 : 66,
          status: confirmed ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(neckline.toFixed(4)),
          description: `Twin swing peaks near ${h1.price.toFixed(2)} & ${h2.price.toFixed(2)} with neckline at ${neckline.toFixed(2)}${confirmed ? ' (neckline broken)' : ''}.`,
          skillSource: 'double-top-bottom'
        });
      }
    }

    if (lows.length >= 2) {
      const l2 = lows[lows.length - 1];
      const l1 = lows[lows.length - 2];
      if (l2.index - l1.index >= 4 && Math.abs(l2.price - l1.price) <= tol) {
        const betweenHighs = evalCandles.slice(l1.index, l2.index + 1).map(c => c.high);
        const neckline = betweenHighs.length > 0 ? Math.max(...betweenHighs) : cur.high;
        const confirmed = cur.close > neckline;
        patterns.push({
          name: 'Double Bottom (W-Reversal)',
          category: 'CHART_PATTERN',
          bias: 'BULLISH',
          confidence: confirmed ? 84 : 66,
          status: confirmed ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(neckline.toFixed(4)),
          description: `Twin swing troughs near ${l1.price.toFixed(2)} & ${l2.price.toFixed(2)} with neckline at ${neckline.toFixed(2)}${confirmed ? ' (neckline broken)' : ''}.`,
          skillSource: 'double-top-bottom'
        });
      }
    }

    // Head & Shoulders / Inverse H&S
    if (highs.length >= 3) {
      const [ls, hd, rs] = highs.slice(-3);
      if (hd.price > ls.price + atr * 0.6 && hd.price > rs.price + atr * 0.6 && Math.abs(ls.price - rs.price) <= tol * 1.5) {
        const neckLows = evalCandles.slice(ls.index, rs.index + 1).map(c => c.low);
        const neckline = neckLows.length > 0 ? Math.min(...neckLows) : cur.low;
        const confirmed = cur.close < neckline;
        patterns.push({
          name: 'Head & Shoulders',
          category: 'CHART_PATTERN',
          bias: 'BEARISH',
          confidence: confirmed ? 86 : 68,
          status: confirmed ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(neckline.toFixed(4)),
          description: `Left shoulder ${ls.price.toFixed(2)}, Head ${hd.price.toFixed(2)}, Right shoulder ${rs.price.toFixed(2)}, neckline ${neckline.toFixed(2)}.`,
          skillSource: 'head-and-shoulders'
        });
      }
    }

    if (lows.length >= 3) {
      const [ls, hd, rs] = lows.slice(-3);
      if (hd.price < ls.price - atr * 0.6 && hd.price < rs.price - atr * 0.6 && Math.abs(ls.price - rs.price) <= tol * 1.5) {
        const neckHighs = evalCandles.slice(ls.index, rs.index + 1).map(c => c.high);
        const neckline = neckHighs.length > 0 ? Math.max(...neckHighs) : cur.high;
        const confirmed = cur.close > neckline;
        patterns.push({
          name: 'Inverse Head & Shoulders',
          category: 'CHART_PATTERN',
          bias: 'BULLISH',
          confidence: confirmed ? 86 : 68,
          status: confirmed ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(neckline.toFixed(4)),
          description: `Left shoulder ${ls.price.toFixed(2)}, Head ${hd.price.toFixed(2)}, Right shoulder ${rs.price.toFixed(2)}, neckline ${neckline.toFixed(2)}.`,
          skillSource: 'head-and-shoulders'
        });
      }
    }

    // Triangles / Consolidation Wedges (last 3 highs & lows)
    if (highs.length >= 2 && lows.length >= 2) {
      const hSlope = linearSlope(highs.slice(-3));
      const lSlope = linearSlope(lows.slice(-3));
      const flatThresh = (atr * 0.08) / Math.max(1, highs[highs.length - 1].index - highs[Math.max(0, highs.length - 3)].index);

      if (Math.abs(hSlope) <= flatThresh && lSlope > flatThresh) {
        patterns.push({
          name: 'Ascending Triangle',
          category: 'CHART_PATTERN',
          bias: 'BULLISH',
          confidence: 72,
          status: cur.close > highs[highs.length - 1].price ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(highs[highs.length - 1].price.toFixed(4)),
          description: `Flat resistance near ${highs[highs.length - 1].price.toFixed(2)} with rising higher lows pressing upward.`,
          skillSource: 'triangle-patterns'
        });
      } else if (Math.abs(lSlope) <= flatThresh && hSlope < -flatThresh) {
        patterns.push({
          name: 'Descending Triangle',
          category: 'CHART_PATTERN',
          bias: 'BEARISH',
          confidence: 72,
          status: cur.close < lows[lows.length - 1].price ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(lows[lows.length - 1].price.toFixed(4)),
          description: `Flat support near ${lows[lows.length - 1].price.toFixed(2)} with lower highs compressing downward.`,
          skillSource: 'triangle-patterns'
        });
      } else if (hSlope < -flatThresh && lSlope > flatThresh) {
        patterns.push({
          name: 'Symmetrical Triangle / Coil',
          category: 'CHART_PATTERN',
          bias: 'NEUTRAL',
          confidence: 65,
          status: 'FORMING',
          description: 'Converging lower highs and higher lows building breakout energy.',
          skillSource: 'triangle-patterns'
        });
      } else if (hSlope > flatThresh && lSlope > flatThresh) {
        // Parallel ascending channel vs rising wedge (converging)
        const slopeDiff = Math.abs(hSlope - lSlope) / Math.max(Math.abs(hSlope), Math.abs(lSlope), 1e-8);
        if (lSlope > hSlope * 1.25) {
          const brokeDown = cur.close < lows[lows.length - 1].price;
          patterns.push({
            name: 'Rising Wedge (Bearish Reversal)',
            category: 'CHART_PATTERN',
            bias: 'BEARISH',
            confidence: brokeDown ? 81 : 69,
            status: brokeDown ? 'CONFIRMED' : 'FORMING',
            priceLevel: Number(lows[lows.length - 1].price.toFixed(4)),
            description: `Converging upward trendlines (support steeper than resistance); ${brokeDown ? 'lower boundary broken' : 'watch breakdown below support'}.`,
            skillSource: 'wedge-patterns'
          });
        } else if (slopeDiff <= 0.35) {
          const brokeDown = cur.close < lows[lows.length - 1].price;
          patterns.push({
            name: 'Ascending Channel',
            category: 'CHART_PATTERN',
            bias: brokeDown ? 'BEARISH' : 'BULLISH',
            confidence: brokeDown ? 78 : 71,
            status: brokeDown ? 'CONFIRMED' : 'ACTIVE_ZONE',
            priceLevel: Number(lows[lows.length - 1].price.toFixed(4)),
            description: `Parallel rising channel with 4+ swing touches (${brokeDown ? 'breakdown below lower rail' : 'riding upward boundary'}).`,
            skillSource: 'channel-trading'
          });
        }
      } else if (hSlope < -flatThresh && lSlope < -flatThresh) {
        // Parallel descending channel vs falling wedge (converging)
        const slopeDiff = Math.abs(hSlope - lSlope) / Math.max(Math.abs(hSlope), Math.abs(lSlope), 1e-8);
        if (Math.abs(hSlope) > Math.abs(lSlope) * 1.25) {
          const brokeUp = cur.close > highs[highs.length - 1].price;
          patterns.push({
            name: 'Falling Wedge (Bullish Reversal)',
            category: 'CHART_PATTERN',
            bias: 'BULLISH',
            confidence: brokeUp ? 81 : 69,
            status: brokeUp ? 'CONFIRMED' : 'FORMING',
            priceLevel: Number(highs[highs.length - 1].price.toFixed(4)),
            description: `Converging downward trendlines (resistance falling faster than support); ${brokeUp ? 'upper boundary broken' : 'watch breakout above resistance'}.`,
            skillSource: 'wedge-patterns'
          });
        } else if (slopeDiff <= 0.35) {
          const brokeUp = cur.close > highs[highs.length - 1].price;
          patterns.push({
            name: 'Descending Channel',
            category: 'CHART_PATTERN',
            bias: brokeUp ? 'BULLISH' : 'BEARISH',
            confidence: brokeUp ? 78 : 71,
            status: brokeUp ? 'CONFIRMED' : 'ACTIVE_ZONE',
            priceLevel: Number(highs[highs.length - 1].price.toFixed(4)),
            description: `Parallel descending channel with 4+ swing touches (${brokeUp ? 'upside breakout above upper rail' : 'respecting bearish boundary'}).`,
            skillSource: 'channel-trading'
          });
        }
      } else if (Math.abs(hSlope) <= flatThresh && Math.abs(lSlope) <= flatThresh) {
        const topRail = highs[highs.length - 1].price;
        const botRail = lows[lows.length - 1].price;
        if (topRail > botRail + atr * 0.8) {
          const brokeUp = cur.close > topRail;
          const brokeDown = cur.close < botRail;
          patterns.push({
            name: 'Horizontal Channel (Range)',
            category: 'CHART_PATTERN',
            bias: brokeUp ? 'BULLISH' : brokeDown ? 'BEARISH' : 'NEUTRAL',
            confidence: brokeUp || brokeDown ? 77 : 66,
            status: brokeUp || brokeDown ? 'CONFIRMED' : 'ACTIVE_ZONE',
            priceLevel: Number((brokeUp ? topRail : botRail).toFixed(4)),
            description: `Horizontal range [${botRail.toFixed(2)} – ${topRail.toFixed(2)}]${brokeUp ? ' (upside breakout)' : brokeDown ? ' (downside breakdown)' : ' (range bound)'}.`,
            skillSource: 'channel-trading'
          });
        }
      }
    }

    // Bull/Bear Flag Continuation (flag-pennant skill)
    if (evalCandles.length >= 25 && atr > 0) {
      const poleWindow = evalCandles.slice(-20, -7);
      const flagWindow = evalCandles.slice(-7);
      if (poleWindow.length >= 8 && flagWindow.length >= 5) {
        const poleMove = poleWindow[poleWindow.length - 1].close - poleWindow[0].open;
        const flagHigh = Math.max(...flagWindow.map(c => c.high));
        const flagLow = Math.min(...flagWindow.map(c => c.low));
        const flagRange = flagHigh - flagLow;
        const flagDrift = flagWindow[flagWindow.length - 1].close - flagWindow[0].open;
        if (poleMove >= atr * 2.4 && flagRange <= Math.abs(poleMove) * 0.55 && flagDrift <= atr * 0.25) {
          const brokeOut = cur.close >= flagHigh - atr * 0.15;
          patterns.push({
            name: 'Bull Flag Continuation',
            category: 'CHART_PATTERN',
            bias: 'BULLISH',
            confidence: brokeOut ? 80 : 70,
            status: brokeOut ? 'CONFIRMED' : 'FORMING',
            priceLevel: Number(flagHigh.toFixed(4)),
            description: `Strong bullish impulse (+${(poleMove / atr).toFixed(1)} ATR) followed by tight pullback consolidation; breakout trigger ${flagHigh.toFixed(2)}.`,
            skillSource: 'flag-pennant'
          });
        } else if (poleMove <= -atr * 2.4 && flagRange <= Math.abs(poleMove) * 0.55 && flagDrift >= -atr * 0.25) {
          const brokeDown = cur.close <= flagLow + atr * 0.15;
          patterns.push({
            name: 'Bear Flag Continuation',
            category: 'CHART_PATTERN',
            bias: 'BEARISH',
            confidence: brokeDown ? 80 : 70,
            status: brokeDown ? 'CONFIRMED' : 'FORMING',
            priceLevel: Number(flagLow.toFixed(4)),
            description: `Sharp bearish impulse (${(poleMove / atr).toFixed(1)} ATR) followed by tight counter-rally flag; breakdown trigger ${flagLow.toFixed(2)}.`,
            skillSource: 'flag-pennant'
          });
        }
      }
    }

    // Cup & Handle (cup-and-handle skill)
    if (evalCandles.length >= 45 && atr > 0) {
      const cupSlice = evalCandles.slice(-45, -6);
      const handleSlice = evalCandles.slice(-6);
      const third = Math.floor(cupSlice.length / 3);
      const leftRim = Math.max(...cupSlice.slice(0, third).map(c => c.high));
      const cupBottom = Math.min(...cupSlice.slice(third, third * 2).map(c => c.low));
      const rightRim = Math.max(...cupSlice.slice(third * 2).map(c => c.high));
      const rimAvg = (leftRim + rightRim) / 2;
      const cupDepth = rimAvg - cupBottom;
      const handleLow = Math.min(...handleSlice.map(c => c.low));
      const handleDepth = rightRim - handleLow;
      if (
        cupDepth >= atr * 2.2 &&
        Math.abs(leftRim - rightRim) <= Math.max(tol * 1.4, cupDepth * 0.18) &&
        handleDepth > 0 &&
        handleDepth <= cupDepth * 0.48 &&
        cur.close >= handleLow
      ) {
        const confirmed = cur.close > rightRim;
        patterns.push({
          name: 'Cup & Handle',
          category: 'CHART_PATTERN',
          bias: 'BULLISH',
          confidence: confirmed ? 83 : 71,
          status: confirmed ? 'CONFIRMED' : 'FORMING',
          priceLevel: Number(rightRim.toFixed(4)),
          description: `Rounded base (rim ~${rimAvg.toFixed(2)}, bottom ${cupBottom.toFixed(2)}) with shallow handle pullback to ${handleLow.toFixed(2)}${confirmed ? ' — rim breakout confirmed' : ''}.`,
          skillSource: 'cup-and-handle'
        });
      }
    }

    // Bollinger Band Squeeze
    if (bbList.length >= 25) {
      const recentWidths = bbList.slice(-30).map(b => (b.middle > 0 ? ((b.upper - b.lower) / b.middle) * 100 : 0));
      const minW = Math.min(...recentWidths);
      if (bbWidthPct > 0 && bbWidthPct <= minW * 1.15) {
        patterns.push({
          name: 'Volatility Squeeze (BB Compression)',
          category: 'INDICATOR_STRUCTURE',
          bias: cur.close >= vwap ? 'BULLISH' : 'BEARISH',
          confidence: 70,
          status: 'ACTIVE_ZONE',
          description: `Bollinger bandwidth compressed to ${bbWidthPct.toFixed(2)}% (near 30-bar low) — breakout expansion imminent.`
        });
      }
    }

    // 2. Smart-Money & Liquidity Patterns
    if (structure.event !== 'NONE') {
      patterns.push({
        name: structure.event.replace('_', ' '),
        category: 'SMC_LIQUIDITY',
        bias: structure.event.includes('BULL') ? 'BULLISH' : 'BEARISH',
        confidence: structure.event.includes('CHOCH') ? 78 : 74,
        status: 'CONFIRMED',
        priceLevel: Number((structure.event.includes('BULL') ? (structure.lastSwingHigh ?? cur.close) : (structure.lastSwingLow ?? cur.close)).toFixed(4)),
        description: structure.event.includes('CHOCH')
          ? `Character shift (${structure.event}) breaking prior swing structure.`
          : `Trend continuation Break of Structure (${structure.event}) [${structure.swingSequence.join(' / ')}].`
      });
    } else if (structure.swingSequence.length > 0) {
      patterns.push({
        name: `Swing Structure (${structure.swingSequence.join(' + ')})`,
        category: 'SMC_LIQUIDITY',
        bias: structure.bias,
        confidence: 62,
        status: 'ACTIVE_ZONE',
        description: `Market structure bias is ${structure.bias} (${structure.swingSequence.join(', ')}).`
      });
    }

    if (sweeps.bullishSweep) {
      patterns.push({
        name: 'SSL Liquidity Sweep & Reclaim',
        category: 'SMC_LIQUIDITY',
        bias: 'BULLISH',
        confidence: 80,
        status: 'CONFIRMED',
        priceLevel: Number(sweeps.sellSideLiquidity.toFixed(4)),
        description: `Swept sell-side stops below ${sweeps.sellSideLiquidity.toFixed(2)} and reclaimed back inside range.`
      });
    }
    if (sweeps.bearishSweep) {
      patterns.push({
        name: 'BSL Liquidity Sweep & Rejection',
        category: 'SMC_LIQUIDITY',
        bias: 'BEARISH',
        confidence: 80,
        status: 'CONFIRMED',
        priceLevel: Number(sweeps.buySideLiquidity.toFixed(4)),
        description: `Swept buy-side stops above ${sweeps.buySideLiquidity.toFixed(2)} and rejected back below.`
      });
    }

    const nearBullFvg = activeBullFvgs.find(z => cur.low <= z.high * 1.004 && cur.close >= z.low * 0.996);
    if (nearBullFvg) {
      patterns.push({
        name: 'Unmitigated Bullish FVG Tap',
        category: 'SMC_LIQUIDITY',
        bias: 'BULLISH',
        confidence: 74,
        status: 'ACTIVE_ZONE',
        priceLevel: Number(((nearBullFvg.low + nearBullFvg.high) / 2).toFixed(4)),
        description: `Price reacting inside Bullish Fair Value Gap [${nearBullFvg.low.toFixed(2)} – ${nearBullFvg.high.toFixed(2)}].`
      });
    }
    const nearBearFvg = activeBearFvgs.find(z => cur.high >= z.low * 0.996 && cur.close <= z.high * 1.004);
    if (nearBearFvg) {
      patterns.push({
        name: 'Unmitigated Bearish FVG Tap',
        category: 'SMC_LIQUIDITY',
        bias: 'BEARISH',
        confidence: 74,
        status: 'ACTIVE_ZONE',
        priceLevel: Number(((nearBearFvg.low + nearBearFvg.high) / 2).toFixed(4)),
        description: `Price testing Bearish Fair Value Gap [${nearBearFvg.low.toFixed(2)} – ${nearBearFvg.high.toFixed(2)}].`
      });
    }

    const nearBullOb = orderBlocks.find(ob => ob.type === 'BULLISH' && cur.low <= ob.high * 1.004 && cur.close >= ob.low * 0.996);
    if (nearBullOb) {
      patterns.push({
        name: 'Bullish Demand Order Block',
        category: 'SMC_LIQUIDITY',
        bias: 'BULLISH',
        confidence: 73,
        status: 'ACTIVE_ZONE',
        priceLevel: Number(nearBullOb.high.toFixed(4)),
        description: `Testing institutional demand Order Block [${nearBullOb.low.toFixed(2)} – ${nearBullOb.high.toFixed(2)}].`
      });
    }
    const nearBearOb = orderBlocks.find(ob => ob.type === 'BEARISH' && cur.high >= ob.low * 0.996 && cur.close <= ob.high * 1.004);
    if (nearBearOb) {
      patterns.push({
        name: 'Bearish Supply Order Block',
        category: 'SMC_LIQUIDITY',
        bias: 'BEARISH',
        confidence: 73,
        status: 'ACTIVE_ZONE',
        priceLevel: Number(nearBearOb.low.toFixed(4)),
        description: `Testing institutional supply Order Block [${nearBearOb.low.toFixed(2)} – ${nearBearOb.high.toFixed(2)}].`
      });
    }

    // 3. Candlestick Patterns (latest bars)
    if (candlePat.pattern !== 'NONE') {
      patterns.push({
        name: candlePat.pattern.replace(/_/g, ' '),
        category: 'CANDLESTICK',
        bias: candlePat.bias,
        confidence: 71,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: `Latest candle printed ${candlePat.pattern.replace(/_/g, ' ')} at ${cur.close.toFixed(2)}.`
      });
    }

    // Inside Bar & 3-Bar Morning/Evening Star & Doji
    if (cur.high < prev.high && cur.low > prev.low) {
      patterns.push({
        name: 'Inside Bar Compression',
        category: 'CANDLESTICK',
        bias: 'NEUTRAL',
        confidence: 64,
        status: 'FORMING',
        description: `Range contracted inside prior bar [${prev.low.toFixed(2)} – ${prev.high.toFixed(2)}]; watch break of mother bar.`
      });
    }
    const curBody = Math.abs(cur.close - cur.open);
    const curRange = Math.max(1e-8, cur.high - cur.low);
    if (curBody / curRange < 0.12 && candlePat.pattern === 'NONE') {
      patterns.push({
        name: 'Doji Indecision',
        category: 'CANDLESTICK',
        bias: 'NEUTRAL',
        confidence: 58,
        status: 'CONFIRMED',
        description: `Tight body/range (${((curBody / curRange) * 100).toFixed(0)}%) signaling equilibrium before directional expansion.`
      });
    }
    if (
      prev2.close < prev2.open &&
      Math.abs(prev.close - prev.open) < Math.abs(prev2.close - prev2.open) * 0.45 &&
      cur.close > cur.open &&
      cur.close > (prev2.open + prev2.close) / 2
    ) {
      patterns.push({
        name: 'Morning Star (3-Bar Reversal)',
        category: 'CANDLESTICK',
        bias: 'BULLISH',
        confidence: 76,
        status: 'CONFIRMED',
        description: '3-candle bullish reversal closing above midpoint of prior bearish impulse.'
      });
    } else if (
      prev2.close > prev2.open &&
      Math.abs(prev.close - prev.open) < Math.abs(prev2.close - prev2.open) * 0.45 &&
      cur.close < cur.open &&
      cur.close < (prev2.open + prev2.close) / 2
    ) {
      patterns.push({
        name: 'Evening Star (3-Bar Reversal)',
        category: 'CANDLESTICK',
        bias: 'BEARISH',
        confidence: 76,
        status: 'CONFIRMED',
        description: '3-candle bearish reversal closing below midpoint of prior bullish impulse.'
      });
    }

    // 4. EMA Crossovers & RSI Divergences
    if (prevFast <= prevSlow && emaFast > emaSlow) {
      patterns.push({
        name: 'EMA 9/21 Bullish Crossover',
        category: 'INDICATOR_STRUCTURE',
        bias: 'BULLISH',
        confidence: 72,
        status: 'CONFIRMED',
        priceLevel: Number(emaFast.toFixed(4)),
        description: `Fast EMA(9) crossed above Slow EMA(21) near ${emaFast.toFixed(2)}.`
      });
    } else if (prevFast >= prevSlow && emaFast < emaSlow) {
      patterns.push({
        name: 'EMA 9/21 Bearish Crossover',
        category: 'INDICATOR_STRUCTURE',
        bias: 'BEARISH',
        confidence: 72,
        status: 'CONFIRMED',
        priceLevel: Number(emaFast.toFixed(4)),
        description: `Fast EMA(9) crossed below Slow EMA(21) near ${emaFast.toFixed(2)}.`
      });
    }

    const rsiOffset = evalCandles.length - rsiList.length;
    if (lows.length >= 2) {
      const l2 = lows[lows.length - 1];
      const l1 = lows[lows.length - 2];
      const r1 = rsiList[l1.index - rsiOffset];
      const r2 = rsiList[l2.index - rsiOffset];
      if (r1 !== undefined && r2 !== undefined && l2.price < l1.price && r2 > r1 + 2.5) {
        patterns.push({
          name: 'Bullish RSI Divergence',
          category: 'INDICATOR_STRUCTURE',
          bias: 'BULLISH',
          confidence: 77,
          status: 'CONFIRMED',
          priceLevel: Number(l2.price.toFixed(4)),
          description: `Price made lower low (${l2.price.toFixed(2)} < ${l1.price.toFixed(2)}) while RSI made higher low (${r2.toFixed(1)} > ${r1.toFixed(1)}).`
        });
      }
    }
    if (highs.length >= 2) {
      const h2 = highs[highs.length - 1];
      const h1 = highs[highs.length - 2];
      const r1 = rsiList[h1.index - rsiOffset];
      const r2 = rsiList[h2.index - rsiOffset];
      if (r1 !== undefined && r2 !== undefined && h2.price > h1.price && r2 < r1 - 2.5) {
        patterns.push({
          name: 'Bearish RSI Divergence',
          category: 'INDICATOR_STRUCTURE',
          bias: 'BEARISH',
          confidence: 77,
          status: 'CONFIRMED',
          priceLevel: Number(h2.price.toFixed(4)),
          description: `Price made higher high (${h2.price.toFixed(2)} > ${h1.price.toFixed(2)}) while RSI made lower high (${r2.toFixed(1)} < ${r1.toFixed(1)}).`
        });
      }
    }

    // 5. 13-Pattern Composite Candlestick Engine (candlestick skill — HKUDS/Vibe-Trading)
    let candlestickCompositeScore = 0;
    const prevBody = Math.abs(prev.close - prev.open);
    const prevRange = Math.max(1e-8, prev.high - prev.low);
    const upperShadow = cur.high - Math.max(cur.open, cur.close);
    const lowerShadow = Math.min(cur.open, cur.close) - cur.low;
    const safeBody = Math.max(curBody, curRange * 0.05);

    // Single-candle: Hammer (+1), Inverted Hammer (+1), Shooting Star (-1)
    if (lowerShadow >= safeBody * 2 && upperShadow <= safeBody * 0.5 && cur.close < emaSlow) {
      candlestickCompositeScore += 1;
    }
    if (upperShadow >= safeBody * 2 && lowerShadow <= safeBody * 0.5) {
      if (cur.close > emaSlow) candlestickCompositeScore -= 1; // Shooting Star
      else candlestickCompositeScore += 1; // Inverted Hammer
    }
    // Double-candle: Engulfing, Harami, Piercing / Dark Cloud
    const bullEngulf = prev.close < prev.open && cur.close > cur.open && cur.open <= prev.close && cur.close >= prev.open;
    const bearEngulf = prev.close > prev.open && cur.close < cur.open && cur.open >= prev.close && cur.close <= prev.open;
    if (bullEngulf) candlestickCompositeScore += 1;
    if (bearEngulf) candlestickCompositeScore -= 1;
    const bullHarami = prev.close < prev.open && cur.close > cur.open && curBody < prevBody * 0.6 && cur.open > prev.close && cur.close < prev.open;
    const bearHarami = prev.close > prev.open && cur.close < cur.open && curBody < prevBody * 0.6 && cur.open < prev.close && cur.close > prev.open;
    if (bullHarami) {
      candlestickCompositeScore += 1;
      patterns.push({
        name: 'Bullish Harami',
        category: 'CANDLESTICK',
        bias: 'BULLISH',
        confidence: 68,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Compact bullish body nested inside prior bearish bar (candlestick skill).',
        skillSource: 'candlestick'
      });
    } else if (bearHarami) {
      candlestickCompositeScore -= 1;
      patterns.push({
        name: 'Bearish Harami',
        category: 'CANDLESTICK',
        bias: 'BEARISH',
        confidence: 68,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Compact bearish body nested inside prior bullish bar (candlestick skill).',
        skillSource: 'candlestick'
      });
    }
    if (prev.close < prev.open && cur.close > cur.open && cur.open < prev.low && cur.close > (prev.open + prev.close) / 2 && cur.close < prev.open) {
      candlestickCompositeScore += 1;
      patterns.push({
        name: 'Piercing Line',
        category: 'CANDLESTICK',
        bias: 'BULLISH',
        confidence: 70,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Bullish bar gapped below prior low and closed above prior midpoint.',
        skillSource: 'candlestick'
      });
    } else if (prev.close > prev.open && cur.close < cur.open && cur.open > prev.high && cur.close < (prev.open + prev.close) / 2 && cur.close > prev.open) {
      candlestickCompositeScore -= 1;
      patterns.push({
        name: 'Dark Cloud Cover',
        category: 'CANDLESTICK',
        bias: 'BEARISH',
        confidence: 70,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Bearish bar gapped above prior high and closed below prior midpoint.',
        skillSource: 'candlestick'
      });
    }
    // Triple-candle: Three White Soldiers / Three Black Crows
    if (
      prev2.close > prev2.open && prev.close > prev.open && cur.close > cur.open &&
      prev.close > prev2.close && cur.close > prev.close &&
      curBody / curRange >= 0.55 && prevBody / prevRange >= 0.55
    ) {
      candlestickCompositeScore += 1;
      patterns.push({
        name: 'Three White Soldiers',
        category: 'CANDLESTICK',
        bias: 'BULLISH',
        confidence: 78,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Three consecutive strong bullish candles with progressive higher closes.',
        skillSource: 'candlestick'
      });
    } else if (
      prev2.close < prev2.open && prev.close < prev.open && cur.close < cur.open &&
      prev.close < prev2.close && cur.close < prev.close &&
      curBody / curRange >= 0.55 && prevBody / prevRange >= 0.55
    ) {
      candlestickCompositeScore -= 1;
      patterns.push({
        name: 'Three Black Crows',
        category: 'CANDLESTICK',
        bias: 'BEARISH',
        confidence: 78,
        status: 'CONFIRMED',
        priceLevel: Number(cur.close.toFixed(4)),
        description: 'Three consecutive strong bearish candles with progressive lower closes.',
        skillSource: 'candlestick'
      });
    }
    if (candlePat.bias === 'BULLISH' && candlestickCompositeScore === 0) candlestickCompositeScore += 1;
    if (candlePat.bias === 'BEARISH' && candlestickCompositeScore === 0) candlestickCompositeScore -= 1;

    // 6. Market Health & Distribution-Day Check (technical-analyst & market-top-detector skills)
    const recent25 = evalCandles.slice(-25);
    let distributionDays = 0;
    for (let i = 1; i < recent25.length; i++) {
      const bar = recent25[i];
      const prior = recent25[i - 1];
      const dropPct = prior.close > 0 ? ((bar.close - prior.close) / prior.close) * 100 : 0;
      if (dropPct <= -0.2 && bar.volume > prior.volume && bar.volume > 0) {
        distributionDays += 1;
      }
    }
    const maAlignment: MarketHealthSignals['maAlignment'] =
      emaFast > emaSlow && (emaMacro === null || emaSlow >= emaMacro)
        ? 'BULLISH'
        : emaFast < emaSlow && (emaMacro === null || emaSlow <= emaMacro)
          ? 'BEARISH'
          : 'MIXED';
    const exhaustionWarning = distributionDays >= 5;
    if (exhaustionWarning) {
      patterns.push({
        name: `Distribution Cluster (${distributionDays} High-Vol Down Bars)`,
        category: 'INDICATOR_STRUCTURE',
        bias: 'BEARISH',
        confidence: Math.min(82, 64 + distributionDays * 3),
        status: 'ACTIVE_ZONE',
        description: `${distributionDays} institutional distribution bars in last 25 sessions (market-top-detector skill).`,
        skillSource: 'market-top-detector'
      });
    }

    const appliedSkills = Array.from(
      new Set([
        'technical-analyst',
        'candlestick',
        'smc',
        ...patterns.map(p => p.skillSource).filter((s): s is string => Boolean(s))
      ])
    );

    // Sort by confidence descending
    patterns.sort((a, b) => b.confidence - a.confidence);

    const bullWeight = patterns.filter(p => p.bias === 'BULLISH').reduce((s, p) => s + p.confidence, 0);
    const bearWeight = patterns.filter(p => p.bias === 'BEARISH').reduce((s, p) => s + p.confidence, 0);
    const overallBias: PatternScanReport['overallBias'] =
      bullWeight > bearWeight + 35 ? 'BULLISH' : bearWeight > bullWeight + 35 ? 'BEARISH' : 'NEUTRAL';

    return {
      symbol,
      timeframe,
      currentPrice: cur.close,
      atr: Number(atr.toFixed(4)),
      rsi: Number(rsi.toFixed(1)),
      bbWidthPct: Number(bbWidthPct.toFixed(2)),
      overallBias,
      patterns,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      activeBullFvgs: activeBullFvgs.slice(-3),
      activeBearFvgs: activeBearFvgs.slice(-3),
      volumeProfile: vp,
      vwap: Number(vwap.toFixed(4)),
      ssl: Number(sweeps.sellSideLiquidity.toFixed(4)),
      bsl: Number(sweeps.buySideLiquidity.toFixed(4)),
      emaFast: Number(emaFast.toFixed(4)),
      emaSlow: Number(emaSlow.toFixed(4)),
      emaMacro: emaMacro !== null ? Number(emaMacro.toFixed(4)) : null,
      swingSequence: structure.swingSequence,
      structureEvent: structure.event,
      candlestickCompositeScore,
      marketHealthSignals: {
        maAlignment,
        distributionDays,
        exhaustionWarning
      },
      appliedSkills
    };
  }
}
