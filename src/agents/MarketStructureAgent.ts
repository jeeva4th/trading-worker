import { Candle } from '../types';

/**
 * Market Structure Agent
 * Responsibility: Detect market regime (trend, mean-reversion, chop), identify support/resistance levels,
 * analyze higher-timeframe structure, and detect chart patterns (BOS, CHoCH, accumulation/distribution).
 */
export interface MarketStructureConfig {
  lookbackBars: number;
  adxPeriod: number;
  adxTrendingThreshold: number;
  adxRangingThreshold: number;
  srLookback: number;
}

export interface MarketStructureAgentSignal {
  regime: 'TRENDING' | 'MEAN_REVERSION' | 'CHOP' | 'ACCUMULATION' | 'DISTRIBUTION';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  conviction: number;
  srLevel?: number; // Key support/resistance level
  srType: 'SUPPORT' | 'RESISTANCE' | 'NONE';
  reason: string;
}

/**
 * Analyzes market structure - regime detection, S/R levels, and bias determination.
 */
export class MarketStructureAgent {
  private config: MarketStructureConfig;

  constructor(config: Partial<MarketStructureConfig> = {}) {
    this.config = {
      lookbackBars: config.lookbackBars ?? 100,
      adxPeriod: config.adxPeriod ?? 14,
      adxTrendingThreshold: config.adxTrendingThreshold ?? 25,
      adxRangingThreshold: config.adxRangingThreshold ?? 20,
      srLookback: config.srLookback ?? 50,
    };
  }

  /**
   * Analyze market structure and determine regime + bias.
   */
  analyze(candles: Candle[]): MarketStructureAgentSignal {
    if (candles.length < Math.max(this.config.lookbackBars, this.config.srLookback) + 5) {
      return {
        regime: 'CHOP',
        bias: 'NEUTRAL',
        conviction: 0,
        srType: 'NONE',
        reason: 'Insufficient candles for market structure analysis'
      };
    }

    const window = candles.slice(-this.config.lookbackBars);
    const srWindow = candles.slice(-this.config.srLookback);
    const current = window[window.length - 1];
    const adxList = this.calculateADX(candles, this.config.adxPeriod);
    const adx = adxList.length > 0 ? adxList[adxList.length - 1] : 20;

    // 1. Regime detection via ADX
    const isTrending = adx >= this.config.adxTrendingThreshold;
    const isRanging = adx < this.config.adxRangingThreshold && adx > 10;

    let regime: 'TRENDING' | 'MEAN_REVERSION' | 'CHOP' | 'ACCUMULATION' | 'DISTRIBUTION' = 'CHOP';
    let bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let conviction = 0;

    if (adx >= this.config.adxTrendingThreshold) {
      regime = 'TRENDING';
    } else if (adx < this.config.adxRangingThreshold && adx > 10) {
      // Determine mean reversion regime subtype
      const recentBodySize = window.slice(-10).map(c => Math.abs(c.close - c.open));
      const avgBody = recentBodySize.reduce((a, b) => a + b, 0) / recentBodySize.length;
      
      const bodies = window.map(c => Math.abs(c.close - c.open));
      const avgBodyAll = bodies.reduce((a, b) => a + b, 0) / bodies.length;
      
      const largeBodies = bodies.filter(b => b > avgBodyAll * 1.5).length;
      
      if (largeBodies / bodies.length > 0.5) {
        const lastCandle = window[window.length - 1];
        const prevClose = window[window.length - 2].close;
        regime = lastCandle.close > prevClose ? 'DISTRIBUTION' : 'ACCUMULATION';
      } else {
        regime = 'CHOP';
      }
    } else {
      regime = 'CHOP';
      bias = 'NEUTRAL';
      conviction = 30;
    }

    // Type assertion to help TypeScript narrow the regime union type
    const regimeAsserted = regime as 'TRENDING' | 'MEAN_REVERSION' | 'CHOP' | 'ACCUMULATION' | 'DISTRIBUTION';


    // 2. Support/Resistance level identification
    let srLevel: number | undefined = undefined;
    let srType: 'SUPPORT' | 'RESISTANCE' | 'NONE' = 'NONE';

    // Find pivot highs and lows
    const pivotHighs: number[] = [];
    const pivotLows: number[] = [];

    for (let i = this.config.srLookback; i < srWindow.length - this.config.srLookback; i++) {
      const candle = srWindow[i];
      // Pivot high: higher than lookback bars on either side
      const isPh = candle.high >= Math.max(...srWindow.slice(i - this.config.srLookback, i).map(c => c.high))
        && candle.high >= Math.max(...srWindow.slice(i + 1, i + this.config.srLookback + 1).map(c => c.high));
      
      // Pivot low: lower than lookback bars on either side
      const isPl = candle.low <= Math.min(...srWindow.slice(i - this.config.srLookback, i).map(c => c.low))
        && candle.low <= Math.min(...srWindow.slice(i + 1, i + this.config.srLookback + 1).map(c => c.low));

      if (isPh) pivotHighs.push(candle.high);
      if (isPl) pivotLows.push(candle.low);
    }

    // Determine nearest S/R level
    if (pivotHighs.length > 0) {
      const nearestRes = pivotHighs.reduce((a, b) => Math.abs(b - current.close) < Math.abs(a - current.close) ? b : a);
      const distanceToRes = Math.abs(nearestRes - current.close);
      if (distanceToRes / Math.max(1e-8, current.high - current.low) < 0.05) {
        // Within 5% of recent high = resistance
        srLevel = nearestRes;
        srType = 'RESISTANCE';
      }
    }

    if (pivotLows.length > 0) {
      const nearestSup = pivotLows.reduce((a, b) => Math.abs(b - current.close) < Math.abs(a - current.close) ? b : a);
      const distanceToSup = Math.abs(nearestSup - current.close);
      if (distanceToSup / Math.max(1e-8, current.high - current.low) < 0.05) {
        // Within 5% of recent low = support
        srLevel = nearestSup;
        srType = 'SUPPORT';
      }
    }

    // If both support and resistance found, set bias toward the closer one
    if (srLevel && srType !== 'NONE') {
      if (srType === 'SUPPORT') {
        bias = 'BULLISH';
      } else if (srType === 'RESISTANCE') {
        bias = 'BEARISH';
      }
      conviction = Math.max(conviction, 50);
    }

    let reason = '';
    if ((regime as 'TRENDING' | 'MEAN_REVERSION' | 'CHOP' | 'ACCUMULATION' | 'DISTRIBUTION') === 'TRENDING') {
      reason = `Trending regime | ADX ${adx.toFixed(1)} | ${bias} bias | `;
    } else if ((regime as 'MEAN_REVERSION') === 'MEAN_REVERSION') {
      reason = `Mean reversion regime | ${bias} bias | `;
    } else {
      reason = `Chop regime | `;
    }
    reason += `SR level: ${srLevel?.toFixed(2) ?? 'none'}`;

    return {
      regime: regime as 'TRENDING' | 'MEAN_REVERSION' | 'CHOP' | 'ACCUMULATION' | 'DISTRIBUTION',
      bias,
      conviction,
      srLevel,
      srType,
      reason
    };
  }

  /**
   * Calculate ADX series from candles.
   */
  private calculateADX(candles: Candle[], period: number): number[] {
    if (candles.length < period + 2) return [];
    
    // Calculate +DM, -DM, TR, and SMoothed values
    const plusDM: number[] = [];
    const minusDM: number[] = [];
    const tr: number[] = [];
    const smoothedPlusDM: number[] = [];
    const smoothedMinusDM: number[] = [];
    const smoothedTR: number[] = [];
    const adx: number[] = [];
    
    const multiplier = 1 / period;
    
    for (let i = 1; i < candles.length; i++) {
      const curr = candles[i];
      const prev = candles[i - 1];
      
      const upMove = curr.high - prev.high;
      const downMove = prev.low - curr.low;
      
      // Positive DM: current high - previous high, but only if greater than current low - previous low
      const pdm = upMove > downMove && upMove > 0 ? upMove : 0;
      const mdm = downMove > upMove && downMove > 0 ? downMove : 0;
      
      // True Range = max(high-low, high-prevClose, prevClose-low)
      const trValue = Math.max(
        curr.high - curr.low,
        Math.abs(curr.high - prev.close),
        Math.abs(prev.close - curr.low)
      );
      
      plusDM.push(pdm);
      minusDM.push(mdm);
      tr.push(trValue);
    }
    
    // Exponential smoothing for first period, then simple average
    // Initialize with simple sums
    let sumPlusDM = 0;
    let sumMinusDM = 0;
    let sumTR = 0;
    
    for (let i = 0; i < period; i++) {
      sumPlusDM += plusDM[i] || 0;
      sumMinusDM += minusDM[i] || 0;
      sumTR += tr[i] || 0;
    }
    
    let smoothedPlus = sumPlusDM;
    let smoothedMinus = sumMinusDM;
    let smoothedTrue = sumTR;
    
    // Store the smoothed values starting from index period
    smoothedPlusDM.push(smoothedPlus);
    smoothedMinusDM.push(smoothedMinus);
    smoothedTR.push(smoothedTrue);
    
    // Continue smoothing
    for (let i = period; i < candles.length - 1; i++) {
      smoothedPlus = smoothedPlus * (1 - multiplier) + (plusDM[i] || 0) * multiplier;
      smoothedMinus = smoothedMinus * (1 - multiplier) + (minusDM[i] || 0) * multiplier;
      smoothedTrue = smoothedTrue * (1 - multiplier) + (tr[i] || 0) * multiplier;
      
      smoothedPlusDM.push(smoothedPlus);
      smoothedMinusDM.push(smoothedMinus);
      smoothedTR.push(smoothedTrue);
    }
    
    // Calculate ADX = 100 * |+DM - -DM| / (+DM + -DM)
    for (let i = 0; i < smoothedPlusDM.length; i++) {
      const plus = smoothedPlusDM[i];
      const minus = smoothedMinusDM[i];
      const trueRange = smoothedTR[i];
      
      if (plus + minus === 0) {
        adx.push(0);
      } else {
        const dx = Math.abs(plus - minus) / (plus + minus) * 100;
        adx.push(dx);
      }
    }
    
    return adx;
  }
}