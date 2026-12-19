import { Candle } from '../types';

/**
 * ICT Analysis Agent
 * Responsibility: Identify Institutional Market Structure patterns - Fair Value Gaps (FVG), 
 * Break of Structure (BoS), Change of Character (CHoCH), and Order Blocks.
 * Core ICT methodology for institutional footprint analysis.
 */
export interface ICTAgentConfig {
  fvgLookback: number;
  zoneMitigationThreshold: number; // Percentage of FVG that needs to be filled to mitigate
}

export interface ICTAgentSignal {
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number;
  patternType: 'FVG' | 'BOS' | 'CHOCH' | 'ORDER_BLOCK' | 'NONE';
  levelPrice: number;
  regime: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  reason: string;
}

/**
 * Identifies ICT patterns including Fair Value Gaps, Break of Structure, and Change of Character.
 */
export class ICTAnalysisAgent {
  private config: ICTAgentConfig;

  constructor(config: Partial<ICTAgentConfig> = {}) {
    this.config = {
      fvgLookback: config.fvgLookback ?? 30,
      zoneMitigationThreshold: config.zoneMitigationThreshold ?? 0.5,
    };
  }

  /**
   * Analyze candles for ICT patterns - FVGs, BOS, CHoCH.
   */
  analyze(candles: Candle[]): ICTAgentSignal {
    if (candles.length < this.config.fvgLookback + 5) {
      return {
        side: 'NEUTRAL',
        conviction: 0,
        patternType: 'NONE',
        levelPrice: 0,
        regime: 'NEUTRAL',
        reason: 'Insufficient candles for ICT analysis'
      };
    }

    const window = candles.slice(-this.config.fvgLookback);
    const current = window[window.length - 1];
    const prev = window[window.length - 2];
    const prevPrev = window[window.length - 3];

    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let conviction = 0;
    let patternType: 'FVG' | 'BOS' | 'CHOCH' | 'ORDER_BLOCK' | 'NONE' = 'NONE';
    let levelPrice = 0;
    let regime: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';

    // 1. Detect Fair Value Gaps
    const bullishFvg = this.detectBullishFVG(window);
    const bearishFvg = this.detectBearishFVG(window);

    // 2. Detect Break of Structure (BOS)
    // Bullish BOS: price makes higher high + higher low
    const bullishBos = this.detectBullishBos(window);
    // Bearish BOS: price makes lower low + lower high
    const bearishBos = this.detectBearishBos(window);

    // 3. Detect Change of Character (CHoCH)
    // CHoCH is essentially a BOS that confirms trend change
    const bullishChoch = this.detectBullishChoch(window);
    const bearishChoch = this.detectBearishChoch(window);

    // 4. Detect Order Blocks (inverse of FVG start)
    const bullishOrderBlock = this.detectBullishOrderBlock(window);
    const bearishOrderBlock = this.detectBearishOrderBlock(window);

    // Priority: FVG > BOS/CHoCH > Order Block
    // Check for unmitigated FVGs first
    if (bullishFvg && !bullishFvg.mitigated) {
      side = 'LONG';
      patternType = 'FVG';
      conviction = 70;
      levelPrice = bullishFvg.low;
      regime = 'BULLISH';
    } else if (bearishFvg && !bearishFvg.mitigated) {
      side = 'SHORT';
      patternType = 'FVG';
      conviction = 70;
      levelPrice = bearishFvg.high;
      regime = 'BEARISH';
    }
    // Then BOS/CHoCH
    else if (bullishBos) {
      side = 'LONG';
      patternType = 'BOS';
      conviction = 65;
      levelPrice = current.high;
      regime = 'BULLISH';
    } else if (bearishBos) {
      side = 'SHORT';
      patternType = 'BOS';
      conviction = 65;
      levelPrice = current.low;
      regime = 'BEARISH';
    }
    else if (bullishChoch) {
      side = 'LONG';
      patternType = 'CHOCH';
      conviction = 60;
      levelPrice = current.close;
      regime = 'BULLISH';
    } else if (bearishChoch) {
      side = 'SHORT';
      patternType = 'CHOCH';
      conviction = 60;
      levelPrice = current.close;
      regime = 'BEARISH';
    }
    // Order blocks as fallback
    else if (bullishOrderBlock) {
      side = 'LONG';
      patternType = 'ORDER_BLOCK';
      conviction = 55;
      levelPrice = bullishOrderBlock.price;
      regime = 'BULLISH';
    } else if (bearishOrderBlock) {
      side = 'SHORT';
      patternType = 'ORDER_BLOCK';
      conviction = 55;
      levelPrice = bearishOrderBlock.price;
      regime = 'BEARISH';
    }

    let reason = '';
    if (side === 'LONG') {
      reason = `ICT ${patternType} LONG | Regime: ${regime}`;
    } else if (side === 'SHORT') {
      reason = `ICT ${patternType} SHORT | Regime: ${regime}`;
    } else {
      reason = 'No ICT patterns detected';
    }

    return {
      side,
      conviction,
      patternType,
      levelPrice,
      regime,
      reason
    };
  }

  /**
   * Detect bullish Fair Value Gap: gap up where high of prevPrev < low of prev
   */
  private detectBullishFVG(window: Candle[]): { low: number; high: number; mitigated: boolean } | null {
    if (window.length < 3) return null;
    const c0 = window[window.length - 3];
    const c1 = window[window.length - 2];
    const c2 = window[window.length - 1];

    // Bullish FVG: c1's high < c0's low (gap up)
    if (c1.high < c0.low) {
      // Check if mitigated: current price has covered the gap
      const current = window[0];
      const mitigated = current.low >= c1.high || current.high <= c0.low;
      return {
        low: c1.high,
        high: c0.low,
        mitigated
      };
    }
    return null;
  }

  /**
   * Detect bearish Fair Value Gap: gap down where low of prevPrev > high of prev
   */
  private detectBearishFVG(window: Candle[]): { high: number; low: number; mitigated: boolean } | null {
    if (window.length < 3) return null;
    const c0 = window[window.length - 3];
    const c1 = window[window.length - 2];
    const c2 = window[window.length - 1];

    // Bearish FVG: c1's low > c0's high (gap down)
    if (c1.low > c0.high) {
      const current = window[0];
      const mitigated = current.high <= c1.low || current.low >= c0.high;
      return {
        high: c1.low,
        low: c0.high,
        mitigated
      };
    }
    return null;
  }

  /**
   * Detect Bullish Break of Structure: higher high + higher low
   */
  private detectBullishBos(window: Candle[]): boolean {
    if (window.length < 3) return false;
    const c0 = window[window.length - 3];
    const c1 = window[window.length - 2];
    const c2 = window[window.length - 1];

    // Higher high
    const higherHigh = c2.high > c0.high;
    // Higher low
    const higherLow = c2.low > c1.low;

    return higherHigh && higherLow;
  }

  /**
   * Detect Bearish Break of Structure: lower low + lower high
   */
  private detectBearishBos(window: Candle[]): boolean {
    if (window.length < 3) return false;
    const c0 = window[window.length - 3];
    const c1 = window[window.length - 2];
    const c2 = window[window.length - 1];

    // Lower low
    const lowerLow = c2.low < c0.low;
    // Lower high
    const lowerHigh = c2.high < c1.high;

    return lowerLow && lowerHigh;
  }

  /**
   * Detect Bullish Change of Character: shift from lower highs to higher high
   */
  private detectBullishChoch(window: Candle[]): boolean {
    if (window.length < 4) return false;
    // Look at the last 4 candles for CHoCH pattern
    const c0 = window[window.length - 4];
    const c1 = window[window.length - 3];
    const c2 = window[window.length - 2];
    const c3 = window[window.length - 1];

    // Previously making lower highs, now making higher high
    const prevLowerHigh = c1.high < c0.high;
    const nowHigherHigh = c3.high > c2.high;

    return prevLowerHigh && nowHigherHigh;
  }

  /**
   * Detect Bearish Change of Character: shift from higher lows to lower low
   */
  private detectBearishChoch(window: Candle[]): boolean {
    if (window.length < 4) return false;
    const c0 = window[window.length - 4];
    const c1 = window[window.length - 3];
    const c2 = window[window.length - 2];
    const c3 = window[window.length - 1];

    // Previously making higher lows, now making lower low
    const prevHigherLow = c1.low > c0.low;
    const nowLowerLow = c3.low < c2.low;

    return prevHigherLow && nowLowerLow;
  }

  /**
   * Detect Bullish Order Block: candle that precedes a bullish move
   */
  private detectBullishOrderBlock(window: Candle[]): { price: number } | null {
    if (window.length < 2) return null;
    const prev = window[window.length - 2];
    const current = window[window.length - 1];

    // Bullish OB: a down candle followed by upward move
    // Typically a bearish candle where the next candle pushes up
    if (prev.close < prev.open) { // Bearish candle
      // Check if current made a higher low
      if (current.low > prev.low) {
        return { price: prev.low };
      }
    }
    return null;
  }

  /**
   * Detect Bearish Order Block: candle that precedes a bearish move
   */
  private detectBearishOrderBlock(window: Candle[]): { price: number } | null {
    if (window.length < 2) return null;
    const prev = window[window.length - 2];
    const current = window[window.length - 1];

    // Bearish OB: an up candle followed by downward move
    if (prev.close > prev.open) { // Bullish candle
      // Check if current made a lower high
      if (current.high < prev.high) {
        return { price: prev.high };
      }
    }
    return null;
  }
}