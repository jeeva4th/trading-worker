import { Strategy, Candle, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';

export class TrendFollowingStrategy implements Strategy {
  name = 'EMA Trend-Following + RSI Momentum';

  constructor(
    private fastPeriod: number = 9,
    private slowPeriod: number = 21,
    private rsiPeriod: number = 14,
    private requireClosedCandle: boolean = true
  ) {}

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles = this.requireClosedCandle && candles.length > 1
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    if (!current) return { type: 'HOLD', intent: 'ENTRY', price: 0, timestamp: 0, reason: 'No candles' };
    const prev = evalCandles[evalCandles.length - 2];

    const fastEma = TechnicalIndicators.getEMA(evalCandles, this.fastPeriod);
    const slowEma = TechnicalIndicators.getEMA(evalCandles, this.slowPeriod);
    const rsi = TechnicalIndicators.getRSI(evalCandles, this.rsiPeriod);
    const atr = TechnicalIndicators.getATR(evalCandles, 14);

    if (fastEma.length < 2 || slowEma.length < 2 || rsi.length < 2) {
      return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'Insufficient indicator data' };
    }

    const currentFast = fastEma[fastEma.length - 1];
    const prevFast = fastEma[fastEma.length - 2];
    const currentSlow = slowEma[slowEma.length - 1];
    const prevSlow = slowEma[slowEma.length - 2];
    const currentRsi = rsi[rsi.length - 1];
    const currentAtr = atr[atr.length - 1] || (current.close * 0.02);

    // Bullish Crossover: Fast EMA crosses above Slow EMA and RSI > 50
    const isBullishCross = prevFast <= prevSlow && currentFast > currentSlow;
    // Bearish Crossover: Fast EMA crosses below Slow EMA or RSI breaks below 45
    const isBearishCross = prevFast >= prevSlow && currentFast < currentSlow;

    if (isBullishCross && currentRsi > 50 && currentRsi < 75) {
      const stopLoss = current.close - (1.5 * currentAtr);
      const takeProfit = current.close + (3.0 * currentAtr);
      return {
        type: 'BUY',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `EMA Golden Cross (${this.fastPeriod}/${this.slowPeriod}) with RSI ${currentRsi.toFixed(1)}`,
        stopLoss,
        takeProfit
      };
    }

    // Death cross with momentum confirmation is a short ENTRY (with SL/TP);
    // RSI > 80 alone is only an EXIT of a long, never a short entry.
    if (isBearishCross && currentRsi < 50 && currentRsi > 25) {
      return {
        type: 'SELL',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `EMA Death Cross (${this.fastPeriod}/${this.slowPeriod}) with RSI ${currentRsi.toFixed(1)}`,
        stopLoss: current.close + (1.5 * currentAtr),
        takeProfit: current.close - (3.0 * currentAtr)
      };
    }
    if (isBearishCross || currentRsi > 80) {
      return {
        type: 'SELL',
        intent: 'EXIT',
        price: current.close,
        timestamp: current.timestamp,
        reason: `EMA Death Cross or RSI Overbought (${currentRsi.toFixed(1)}) — exit only`
      };
    }

    return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'No crossover trigger' };
  }
}
