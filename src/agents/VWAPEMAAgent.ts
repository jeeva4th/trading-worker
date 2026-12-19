import { Candle } from '../types';

/**
 * VWAP/EMA Agent
 * Responsibility: VWAP session analysis (opening, closing, value areas), EMA trend alignment,
 * and mean-reversion signals around VWAP. Critical for intraday and session-based trading.
 */
export interface VWAPEMAConfig {
  vwapPeriod: number;
  fastEmaPeriod: number;
  slowEmaPeriod: number;
  valueAreaPercent: number; // Percentage of session for VAH/VAL
}

export interface VWAPEMASignal {
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number;
  valueArea: 'ABOVE_VWAP' | 'BELOW_VWAP' | 'WITHIN_VA' | 'NONE';
  emaAlignment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  entryTrigger: 'VWAP_RECLAIM' | 'EMA_CROSS' | 'MEAN_REVERSION' | 'NONE' | 'INSUFFICIENT_DATA' | 'TREND_ALIGNMENT';
  levelPrice: number;
  reason: string;
}

/**
 * Analyzes VWAP and EMA relationship for intraday trading signals.
 */
export class VWAPEMAAgent {
  private config: VWAPEMAConfig;

  constructor(config: Partial<VWAPEMAConfig> = {}) {
    this.config = {
      vwapPeriod: config.vwapPeriod ?? 20,
      fastEmaPeriod: config.fastEmaPeriod ?? 9,
      slowEmaPeriod: config.slowEmaPeriod ?? 21,
      valueAreaPercent: config.valueAreaPercent ?? 70,
    };
  }

  /**
   * Analyze candles for VWAP and EMA signal generation.
   */
  analyze(candles: Candle[]): VWAPEMASignal {
    if (candles.length < this.config.vwapPeriod + 5) {
      return {
        side: 'NEUTRAL',
        conviction: 0,
        valueArea: 'NONE',
        emaAlignment: 'NEUTRAL',
        entryTrigger: 'NONE',
        levelPrice: 0,
        reason: 'Insufficient candles for VWAP/EMA analysis'
      };
    }

    const window = candles.slice(-this.config.vwapPeriod);
    const current = window[window.length - 1];
    const prev = window[window.length - 2];

    // Calculate VWAP for the session
    let vwapSum = 0;
    let totalVolume = 0;
    for (let i = 0; i < window.length; i++) {
      vwapSum += (window[i].open + window[i].high + window[i].low + window[i].close) / 4 * window[i].volume;
      totalVolume += window[i].volume;
    }
    const vwap = totalVolume > 0 ? vwapSum / totalVolume : current.close;

    // Calculate EMA values
    const fastEMA = this.calculateEMA(candles, this.config.fastEmaPeriod);
    const slowEMA = this.calculateEMA(candles, this.config.slowEmaPeriod);

    const fastCurrent = fastEMA[fastEMA.length - 1];
    const slowCurrent = slowEMA[slowEMA.length - 1];
    const fastPrev = fastEMA[fastEMA.length - 2];
    const slowPrev = slowEMA[slowEMA.length - 2];

    // Determine value area (approximate: high-low range where ~70% of volume occurs)
    const sessionHigh = Math.max(...window.map(c => c.high));
    const sessionLow = Math.min(...window.map(c => c.low));
    const vaHigh = sessionHigh; // Value Area High
    const vaLow = sessionLow;   // Value Area Low

    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let conviction = 0;
    let valueArea: 'ABOVE_VWAP' | 'BELOW_VWAP' | 'WITHIN_VA' | 'NONE' = 'NONE';
    let emaAlignment: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let entryTrigger: 'VWAP_RECLAIM' | 'EMA_CROSS' | 'MEAN_REVERSION' | 'NONE' = 'NONE';
    let levelPrice = 0;

    // EMA alignment
    const emaBullish = fastCurrent > slowCurrent;
    const emaBearish = fastCurrent < slowCurrent;
    const emaCrossUp = fastPrev <= slowPrev && fastCurrent > slowCurrent;
    const emaCrossDown = fastPrev >= slowPrev && fastCurrent < slowCurrent;

    if (emaBullish) {
      emaAlignment = 'BULLISH';
    } else if (emaBearish) {
      emaAlignment = 'BEARISH';
    }

    // Value area determination relative to VWAP
    const currentClose = current.close;
    const distanceToVwap = Math.abs(currentClose - vwap) / Math.max(1e-8, vwap);
    const isAboveVwap = currentClose > vwap;
    const isBelowVwap = currentClose < vwap;

    if (isAboveVwap && emaBullish) {
      valueArea = 'ABOVE_VWAP';
    } else if (isBelowVwap && emaBearish) {
      valueArea = 'BELOW_VWAP';
    } else if (Math.abs(currentClose - vwap) / Math.max(1e-8, (sessionHigh - sessionLow) / 2) < 0.3) {
      valueArea = 'WITHIN_VA';
    }

    // LONG signals
    // 1. VWAP reclaimed from below (price crosses above VWAP with bullish EMA)
    const vwapReclaimLong = isBelowVwap && currentClose > vwap && emaCrossUp;
    // 2. Mean reversion: price below VA low with bullish alignment
    const meanReversionLong = isBelowVwap && currentClose < vaLow && emaBullish;
    // 3. EMA cross up
    const emaCrossLong = emaCrossUp;

    // SHORT signals
    // 1. VWAP rejected from above (price crosses below VWAP with bearish EMA)
    const vwapRejectShort = isAboveVwap && currentClose < vwap && emaCrossDown;
    // 2. Mean reversion: price above VA high with bearish alignment
    const meanReversionShort = isAboveVwap && currentClose > vaHigh && emaBearish;
    // 3. EMA cross down
    const emaCrossShort = emaCrossDown;

    // Decision logic with conviction priority
    // LONG entries
    if (vwapReclaimLong) {
      side = 'LONG';
      conviction = 80;
      entryTrigger = 'VWAP_RECLAIM';
      levelPrice = vwap;
    } else if (meanReversionLong) {
      side = 'LONG';
      conviction = 60;
      entryTrigger = 'MEAN_REVERSION';
      levelPrice = vaLow;
    } else if (emaCrossLong) {
      side = 'LONG';
      conviction = 65;
      entryTrigger = 'EMA_CROSS';
      levelPrice = fastCurrent;
    }

    // SHORT entries
    if (side !== 'LONG') { // Only set SHORT if not already LONG
      if (vwapRejectShort) {
        side = 'SHORT';
        conviction = 80;
        entryTrigger = 'VWAP_RECLAIM';
        levelPrice = vwap;
      } else if (meanReversionShort) {
        side = 'SHORT';
        conviction = 60;
        entryTrigger = 'MEAN_REVERSION';
        levelPrice = vaHigh;
      } else if (emaCrossShort) {
        side = 'SHORT';
        conviction = 65;
        entryTrigger = 'EMA_CROSS';
        levelPrice = fastCurrent;
      }
    }

    // If no specific trigger, determine based on dominant alignment
    if (side === 'NEUTRAL') {
      if (emaBullish && isAboveVwap) {
        side = 'LONG';
        conviction = 45;
        entryTrigger = 'EMA_CROSS';
        levelPrice = currentClose;
      } else if (emaBearish && isBelowVwap) {
        side = 'SHORT';
        conviction = 45;
        entryTrigger = 'EMA_CROSS';
        levelPrice = currentClose;
      }
    }

    let reason = '';
    if (side === 'LONG') {
      reason = `${entryTrigger} LONG | VWAP:${Number(vwap.toFixed(2))} | EMA${this.config.fastEmaPeriod}/${this.config.slowEmaPeriod} ${fastCurrent.toFixed(2)}/${slowCurrent.toFixed(2)} | VA:${valueArea}`;
    } else if (side === 'SHORT') {
      reason = `${entryTrigger} SHORT | VWAP:${Number(vwap.toFixed(2))} | EMA${this.config.fastEmaPeriod}/${this.config.slowEmaPeriod} ${fastCurrent.toFixed(2)}/${slowCurrent.toFixed(2)} | VA:${valueArea}`;
    } else {
      reason = `VWAP:${Number(vwap.toFixed(2))} price=${currentClose.toFixed(2)} EMA alignment=${emaAlignment}`;
    }

    return {
      side,
      conviction,
      valueArea,
      emaAlignment,
      entryTrigger,
      levelPrice,
      reason
    };
  }

  /**
   * Calculate EMA series from candles.
   */
  private calculateEMA(candles: Candle[], period: number): number[] {
    if (candles.length === 0) return [];
    
    const ema: number[] = [];
    let multiplier = 2 / (period + 1);
    
    // Start with simple average of first 'period' candles
    const start = Math.min(period, candles.length);
    let sum = 0;
    for (let i = 0; i < start; i++) {
      sum += (candles[i].open + candles[i].high + candles[i].low + candles[i].close) / 4;
    }
    let initialEMA = sum / start;
    ema.push(initialEMA);
    
    // Calculate EMA for rest
    for (let i = start; i < candles.length; i++) {
      const typicalPrice = (candles[i].open + candles[i].high + candles[i].low + candles[i].close) / 4;
      initialEMA = typicalPrice * multiplier + initialEMA * (1 - multiplier);
      ema.push(initialEMA);
    }
    
    return ema;
  }
}