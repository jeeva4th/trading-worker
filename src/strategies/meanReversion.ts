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
    if (!candles || candles.length === 0) {
      return { type: 'HOLD', price: 0, timestamp: Date.now(), reason: 'No candle data available' };
    }
    const evalCandles = this.requireClosedCandle && candles.length > 35
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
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
      const risk = current.close - stopLoss;
      const takeProfit = Math.max(currentBand.middle, current.close + risk * 2.1);
      return {
        type: 'BUY',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Price below Lower BB (${currentBand.lower.toFixed(2)}) & RSI Oversold (${currentRsi.toFixed(1)})`,
        stopLoss,
        takeProfit
      };
    }

    // Overbought: exit signal (never masquerade as a level-less short entry)
    if (current.close >= currentBand.upper || currentRsi > 70) {
      return {
        type: 'SELL',
        intent: 'EXIT',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Price hit Upper BB (${currentBand.upper.toFixed(2)}) & RSI Overbought (${currentRsi.toFixed(1)})`
      };
    }

    return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'Within normal band range' };
  }
}
