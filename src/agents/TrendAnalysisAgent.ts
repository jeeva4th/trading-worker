import { Candle, TradeSignal, SetupDiagnostics, Strategy } from '../types';
import { TechnicalIndicators } from '../indicators';
import { Signal } from '../strategies/alphaTrendStrategy';

/**
 * Trend Analysis Agent
 * Responsibility: Identify trend direction (LONG/SHORT), trend strength (ADX), and momentum (EMA crossovers).
 * Analyzes both LONG and SHORT opportunities based on trend structure.
 */
export interface TrendAgentConfig {
  fastEmaPeriod: number;
  slowEmaPeriod: number;
  adxPeriod: number;
  adxThresholdTrend: number; // ADX above this = trending
  adxThresholdRange: number; // ADX below this = ranging
}

export interface TrendAgentSignal {
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number; // 0-100 belief strength
  entryTrigger: string; // e.g., 'EMA_CROSS_UP', 'ADX_BREAKOUT', 'STRUCTURE_BOS'
  entryPrice: number;
  stopLoss?: number;
  takeProfit?: number;
  regime: 'TRENDING' | 'RANGING' | 'CHOP';
  reason: string;
}

/**
 * Evaluates trend conditions from candles and returns a trading signal.
 */
export class TrendAnalysisAgent {
  private config: TrendAgentConfig;

  constructor(config: Partial<TrendAgentConfig> = {}) {
    this.config = {
      fastEmaPeriod: config.fastEmaPeriod ?? 9,
      slowEmaPeriod: config.slowEmaPeriod ?? 21,
      adxPeriod: config.adxPeriod ?? 14,
      adxThresholdTrend: config.adxThresholdTrend ?? 25,
      adxThresholdRange: config.adxThresholdRange ?? 20,
    };
  }

  /**
   * Analyze candles and determine trend direction and strength.
   * Returns a signal for LONG, SHORT, or NEUTRAL.
   */
  analyze(candles: Candle[]): TrendAgentSignal {
    if (candles.length < this.config.slowEmaPeriod + 5) {
      return {
        side: 'NEUTRAL',
        conviction: 0,
        entryTrigger: 'INSUFFICIENT_DATA',
        entryPrice: candles.length > 0 ? candles[candles.length - 1].close : 0,
        regime: 'CHOP',
        reason: 'Insufficient candles for trend analysis'
      };
    }

    const fastEma = TechnicalIndicators.getEMA(candles, this.config.fastEmaPeriod);
    const slowEma = TechnicalIndicators.getEMA(candles, this.config.slowEmaPeriod);
    const adxList = TechnicalIndicators.getADX(candles, this.config.adxPeriod);

    const currentCandle = candles[candles.length - 1];
    const prevCandle = candles[candles.length - 2];

    const fastCurrent = fastEma[fastEma.length - 1];
    const fastPrev = fastEma[fastEma.length - 2];
    const slowCurrent = slowEma[slowEma.length - 1];
    const slowPrev = slowEma[slowEma.length - 2];

    const adx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 20;

    // Determine regime
    const isTrending = adx >= this.config.adxThresholdTrend;
    const isRanging = adx < this.config.adxThresholdRange;

    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let conviction = 0;
    let entryTrigger = '';
    let regime: 'TRENDING' | 'RANGING' | 'CHOP' = 'CHOP';

    // EMA crossover signals
    const emaCrossUp = fastPrev <= slowPrev && fastCurrent > slowCurrent;
    const emaCrossDown = fastPrev >= slowPrev && fastCurrent < slowCurrent;

    // Trend identification
    const fastAboveSlow = fastCurrent > slowCurrent;
    const fastBelowSlow = fastCurrent < slowCurrent;

    // LONG condition: bullish EMA cross or fast above slow in uptrend
    if (emaCrossUp || (fastAboveSlow && isTrending)) {
      side = 'LONG';
      conviction = isTrending ? 85 : 65;
      entryTrigger = emaCrossUp ? 'EMA_CROSS_UP' : 'TREND_PULLBACK';
      regime = 'TRENDING';
    }
    // SHORT condition: bearish EMA cross or fast below slow in downtrend
    else if (emaCrossDown || (fastBelowSlow && isTrending)) {
      side = 'SHORT';
      conviction = isTrending ? 85 : 65;
      entryTrigger = emaCrossDown ? 'EMA_CROSS_DOWN' : 'TREND_PULLBACK';
      regime = 'TRENDING';
    }
    // Range-bound signals
    else if (!isTrending && isRanging) {
      // Check for range extremes
      const recentHighs = candles.slice(-10).map(c => c.high);
      const recentLows = candles.slice(-10).map(c => c.low);
      const rangeHigh = Math.max(...recentHighs);
      const rangeLow = Math.min(...recentLows);
      const currentClose = currentCandle.close;

      // LONG at support
      if (currentClose <= rangeLow * 1.005) {
        side = 'LONG';
        conviction = 55;
        entryTrigger = 'RANGE_SUPPORT';
        regime = 'RANGING';
      }
      // SHORT at resistance
      else if (currentClose >= rangeHigh * 0.995) {
        side = 'SHORT';
        conviction = 55;
        entryTrigger = 'RANGE_RESISTANCE';
        regime = 'RANGING';
      }
    }

    // Generate reason
    let reason = '';
    if (side === 'LONG') {
      reason = `Trend LONG | ADX ${adx.toFixed(1)} | EMA ${this.config.fastEmaPeriod}/${this.config.slowEmaPeriod} ${fastCurrent.toFixed(2)} vs ${slowCurrent.toFixed(2)}`;
    } else if (side === 'SHORT') {
      reason = `Trend SHORT | ADX ${adx.toFixed(1)} | EMA ${this.config.fastEmaPeriod}/${this.config.slowEmaPeriod} ${fastCurrent.toFixed(2)} vs ${slowCurrent.toFixed(2)}`;
    } else {
      reason = `Market ${regime.toLowerCase()} | ADX ${adx.toFixed(1)}`;
    }

    return {
      side,
      conviction,
      entryTrigger,
      entryPrice: currentCandle.close,
      regime,
      reason
    };
  }
}