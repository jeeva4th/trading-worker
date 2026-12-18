import { Strategy, Candle, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';

export class MeanReversionStrategy implements Strategy {
  name = 'Bollinger Bands + RSI Mean Reversion';

  constructor(
    private bbPeriod: number = 20,
    private bbStdDev: number = 2,
    private rsiPeriod: number = 14,
    private requireClosedCandle: boolean = true
  ) {}

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles = this.requireClosedCandle && candles.length > 1
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    if (!current) return { type: 'HOLD', intent: 'ENTRY', price: 0, timestamp: 0, reason: 'No candles' };
    const bands = TechnicalIndicators.getBollingerBands(evalCandles, this.bbPeriod, this.bbStdDev);
    const rsi = TechnicalIndicators.getRSI(evalCandles, this.rsiPeriod);

    if (bands.length === 0 || rsi.length === 0) {
      return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'Insufficient data' };
    }

    const currentBand = bands[bands.length - 1];
    const currentRsi = rsi[rsi.length - 1];

    // Oversold: Price touches/drops below lower band and RSI < 35
    if (current.close <= currentBand.lower && currentRsi < 35) {
      const stopLoss = current.close * 0.98;
      if (currentBand.middle - current.close < 2 * (current.close - stopLoss)) {
        return { type: 'HOLD', intent: 'ENTRY', price: current.close, timestamp: current.timestamp, reason: 'Mean-reversion bounce rejected: target pays < 1:2 R:R' };
      }
      return {
        type: 'BUY',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Price below Lower BB (${currentBand.lower.toFixed(2)}) & RSI Oversold (${currentRsi.toFixed(1)})`,
        stopLoss,
        takeProfit: currentBand.middle
      };
    }

    // Overbought at the upper band WITH RSI confirmation: short ENTRY if it
    // pays >= 1:2, otherwise an EXIT of a long. RSI alone never shorts.
    if (current.close >= currentBand.upper && currentRsi > 70) {
      const stopLoss = current.close * 1.02;
      if (current.close - currentBand.middle >= 2 * (stopLoss - current.close)) {
        return {
          type: 'SELL',
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: `Price hit Upper BB (${currentBand.upper.toFixed(2)}) & RSI Overbought (${currentRsi.toFixed(1)})`,
          stopLoss,
          takeProfit: currentBand.middle
        };
      }
      return {
        type: 'SELL',
        intent: 'EXIT',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Price hit Upper BB (${currentBand.upper.toFixed(2)}) & RSI Overbought (${currentRsi.toFixed(1)}) — exit only`
      };
    }
    if (currentRsi > 80) {
      return {
        type: 'SELL',
        intent: 'EXIT',
        price: current.close,
        timestamp: current.timestamp,
        reason: `RSI extreme overbought (${currentRsi.toFixed(1)}) — exit only`
      };
    }

    return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'Within normal band range' };
  }
}
