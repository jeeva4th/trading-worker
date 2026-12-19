import { Candle, Strategy, StrategySettings, TradeSignal } from '../types';
import {
  buildDirectionalSignal,
  buildQuantSnapshot,
  holdSignal,
  mergeSettings
} from './strategyHelpers';

/**
 * Dual Momentum Strategy (Gary Antonacci / Moskowitz-Ooi-Pedersen Time-Series Momentum).
 * Combines multi-horizon positive/negative ROC with EMA 20/50/200 alignment, MACD slope, and RVOL.
 */
export class DualMomentumStrategy implements Strategy {
  public readonly name = 'Dual Time-Series Momentum (TSMOM)';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = mergeSettings(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    const snap = buildQuantSnapshot(candles, this.settings, 65);
    if (!snap) {
      return holdSignal(candles, 'Insufficient candles for Dual Momentum (need 65+)');
    }

    const { evalCandles, current, prev, atr, adx, rsi14, ema20, ema50, ema200, vwap, rvol, macdHist, prevMacdHist, rr } = snap;
    const close20Ago = evalCandles[evalCandles.length - 21].close;
    const close60Ago = evalCandles[evalCandles.length - 61].close;
    const roc20 = close20Ago > 0 ? (current.close - close20Ago) / close20Ago : 0;
    const roc60 = close60Ago > 0 ? (current.close - close60Ago) / close60Ago : 0;

    const bullStructure = ema20 > ema50 && (ema200 === null || current.close > ema200);
    const bearStructure = ema20 < ema50 && (ema200 === null || current.close < ema200);
    const bullTrigger = current.close > prev.high || (prev.low <= ema20 * 1.003 && current.close > ema20 && current.close > current.open);
    const bearTrigger = current.close < prev.low || (prev.high >= ema20 * 0.997 && current.close < ema20 && current.close < current.open);

    if (
      roc20 > 0 &&
      roc60 > 0 &&
      bullStructure &&
      current.close > vwap &&
      macdHist > prevMacdHist &&
      adx >= 20 &&
      rsi14 >= 45 &&
      rsi14 <= 71 &&
      rvol >= 1.0 &&
      bullTrigger
    ) {
      const sl = Math.max(current.close - atr * 2.4, Math.min(ema50 - atr * 0.4, current.close - atr * 1.6));
      const score = 74 + (adx >= 25 ? 7 : 0) + (rvol >= 1.25 ? 7 : 0) + (roc20 > 0.015 ? 5 : 0);
      return buildDirectionalSignal({
        side: 'BUY',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.3),
        score,
        regime: 'TRENDING',
        reason: `Dual Momentum LONG (ROC20 ${(roc20 * 100).toFixed(2)}%, ROC60 ${(roc60 * 100).toFixed(2)}%, ADX ${adx.toFixed(1)})`
      });
    }

    if (
      roc20 < 0 &&
      roc60 < 0 &&
      bearStructure &&
      current.close < vwap &&
      macdHist < prevMacdHist &&
      adx >= 20 &&
      rsi14 <= 55 &&
      rsi14 >= 29 &&
      rvol >= 1.0 &&
      bearTrigger
    ) {
      const sl = Math.min(current.close + atr * 2.4, Math.max(ema50 + atr * 0.4, current.close + atr * 1.6));
      const score = 74 + (adx >= 25 ? 7 : 0) + (rvol >= 1.25 ? 7 : 0) + (roc20 < -0.015 ? 5 : 0);
      return buildDirectionalSignal({
        side: 'SELL',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.3),
        score,
        regime: 'TRENDING',
        reason: `Dual Momentum SHORT (ROC20 ${(roc20 * 100).toFixed(2)}%, ROC60 ${(roc60 * 100).toFixed(2)}%, ADX ${adx.toFixed(1)})`
      });
    }

    return holdSignal(candles, `Dual Momentum awaiting trend + ROC alignment (ADX ${adx.toFixed(1)})`);
  }
}
