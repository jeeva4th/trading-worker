import { Candle } from '../types';

/**
 * Liquidity Analysis Agent
 * Responsibility: Identify liquidity pools (buy/side sell-side), liquidity sweeps, and order flow dynamics.
 * Critical for ICT-style analysis - identifies where stops are likely clustered.
 */
export interface LiquidityAgentConfig {
  lookbackBars: number;
  sweepThreshold: number; // Percentage of range for sweep detection
  volumeConfirmation: boolean;
}

export interface LiquidityAgentSignal {
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number;
  liquidityType: 'BUY_SIDE' | 'SELL_SIDE' | 'SWEEP' | 'RECLAIM';
  levelPrice: number;
  reason: string;
}

/**
 * Analyzes liquidity structure - identifies buy-side and sell-side liquidity levels,
 * potential sweep zones, and volume-confirmed liquidity moves.
 */
export class LiquidityAnalysisAgent {
  private config: LiquidityAgentConfig;

  constructor(config: Partial<LiquidityAgentConfig> = {}) {
    this.config = {
      lookbackBars: config.lookbackBars ?? 20,
      sweepThreshold: config.sweepThreshold ?? 0.6, // 60% of range
      volumeConfirmation: config.volumeConfirmation ?? true,
    };
  }

  /**
   * Identify key liquidity levels and potential sweeps from candle data.
   */
  analyze(candles: Candle[]): LiquidityAgentSignal {
    if (candles.length < this.config.lookbackBars + 3) {
      return {
        side: 'NEUTRAL',
        conviction: 0,
        liquidityType: 'RECLAIM',
        levelPrice: 0,
        reason: 'Insufficient candles for liquidity analysis'
      };
    }

    // Use last N bars for liquidity analysis
    const window = candles.slice(-(this.config.lookbackBars + 1));
    const current = window[window.length - 1];
    const prev = window[window.length - 2];

    // Buy-side liquidity = recent highs (where stops above are)
    const buySideLiquidity = Math.max(...window.slice(0, -1).map(c => c.high));
    // Sell-side liquidity = recent lows (where stops below are)
    const sellSideLiquidity = Math.min(...window.slice(0, -1).map(c => c.low));

    const range = Math.max(1e-8, current.high - current.low);
    const closeToHigh = (current.high - current.close) / range;
    const closeToLow = (current.close - current.low) / range;

    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let conviction = 0;
    let liquidityType: 'BUY_SIDE' | 'SELL_SIDE' | 'SWEEP' | 'RECLAIM' = 'RECLAIM';
    let levelPrice = 0;

    // Check for bullish sweep: price breaks below sell-side liquidity then reclaims
    const bullishSweep = current.low < sellSideLiquidity && current.close > sellSideLiquidity && current.close > current.open;
    // Check for bearish sweep: price breaks above buy-side liquidity then rejects
    const bearishSweep = current.high > buySideLiquidity && current.close < buySideLiquidity && current.close < current.open;

    // Check for buy-side reclaimed (price above buy-side liq after being below)
    const buySideReclaim = current.close > buySideLiquidity && prev.close <= buySideLiquidity;

    // Check for sell-side reclaimed (price below sell-side liq after being above)
    const sellSideReclaim = current.close < sellSideLiquidity && prev.close >= sellSideLiquidity;

    // LONG: bullish sweep or buy-side reclaim at support
    if (bullishSweep || buySideReclaim) {
      side = 'LONG';
      liquidityType = bullishSweep ? 'SWEEP' : 'RECLAIM';
      conviction = bullishSweep ? 75 : 65;
      levelPrice = sellSideLiquidity;
    }
    // SHORT: bearish sweep or sell-side reclaim at resistance
    else if (bearishSweep || sellSideReclaim) {
      side = 'SHORT';
      liquidityType = bearishSweep ? 'SWEEP' : 'RECLAIM';
      conviction = bearishSweep ? 75 : 65;
      levelPrice = buySideLiquidity;
    }
    // NEUTRAL: price in middle of liquidity zone
    else {
      const distanceToBuy = Math.abs(current.close - buySideLiquidity);
      const distanceToSell = Math.abs(current.close - sellSideLiquidity);
      const totalRange = Math.abs(sellSideLiquidity - buySideLiquidity);

      if (totalRange > 0 && distanceToBuy / totalRange < 0.3) {
        // Near buy-side - potential LONG
        side = 'LONG';
        liquidityType = 'BUY_SIDE';
        conviction = 45;
        levelPrice = buySideLiquidity;
      } else if (totalRange > 0 && distanceToSell / totalRange < 0.3) {
        // Near sell-side - potential SHORT
        side = 'SHORT';
        liquidityType = 'SELL_SIDE';
        conviction = 45;
        levelPrice = sellSideLiquidity;
      }
    }

    let reason = '';
    if (side === 'LONG') {
      reason = `${liquidityType} LONG at ${levelPrice.toFixed(2)} | Buy-side: ${buySideLiquidity.toFixed(2)} | Sell-side: ${sellSideLiquidity.toFixed(2)}`;
    } else if (side === 'SHORT') {
      reason = `${liquidityType} SHORT at ${levelPrice.toFixed(2)} | Buy-side: ${buySideLiquidity.toFixed(2)} | Sell-side: ${sellSideLiquidity.toFixed(2)}`;
    } else {
      reason = `Price ${current.close.toFixed(2)} in liquidity zone [${buySideLiquidity.toFixed(2)}, ${sellSideLiquidity.toFixed(2)}]`;
    }

    return {
      side,
      conviction,
      liquidityType,
      levelPrice,
      reason
    };
  }
}