import { TechnicalIndicators } from '../indicators';
import { Candle, Strategy, StrategySettings, TradeSignal } from '../types';
import {
  buildDirectionalSignal,
  buildQuantSnapshot,
  holdSignal,
  mergeSettings
} from './strategyHelpers';

/**
 * Bollinger Band / Keltner Channel Volatility Squeeze Breakout (Bollinger / Keltner / TTM Squeeze).
 * Detects volatility compression (BB inside KC) followed by high-RVOL expansion breakout.
 */
export class KeltnerSqueezeStrategy implements Strategy {
  public readonly name = 'Bollinger-Keltner Volatility Squeeze';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = mergeSettings(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    const snap = buildQuantSnapshot(candles, this.settings, 50);
    if (!snap) {
      return holdSignal(candles, 'Insufficient candles for Keltner Squeeze (need 50+)');
    }

    const { evalCandles, current, atr, ema20, vwap, rvol, macdHist, prevMacdHist, rr } = snap;
    const bbList = TechnicalIndicators.getBollingerBands(evalCandles, 20, 2.0);
    const ema20List = TechnicalIndicators.getEMA(evalCandles, 20);
    const atr20List = TechnicalIndicators.getATR(evalCandles, 20);

    if (bbList.length < 7 || ema20List.length < 7 || atr20List.length < 7) {
      return holdSignal(candles, 'Warming up Bollinger & Keltner bands');
    }

    // Check recent compression: BB inside KC(EMA20 +/- 1.5 * ATR20) in at least 3 of prior 6 closed bars
    let compressedBars = 0;
    for (let offset = 2; offset <= 7; offset++) {
      const bb = bbList[bbList.length - offset];
      const mid = ema20List[ema20List.length - offset];
      const kAtr = atr20List[atr20List.length - offset];
      const kcUpper = mid + 1.5 * kAtr;
      const kcLower = mid - 1.5 * kAtr;
      if (bb.upper < kcUpper && bb.lower > kcLower) {
        compressedBars++;
      }
    }

    const curBb = bbList[bbList.length - 1];
    const curMid = ema20List[ema20List.length - 1];
    const curKAtr = atr20List[atr20List.length - 1];
    const curKcUpper = curMid + 1.5 * curKAtr;
    const curKcLower = curMid - 1.5 * curKAtr;

    const squeezeWasActive = compressedBars >= 3;
    const brokeUp = current.close > curKcUpper && current.close > curBb.upper;
    const brokeDown = current.close < curKcLower && current.close < curBb.lower;

    if (squeezeWasActive && brokeUp && macdHist > 0 && macdHist > prevMacdHist && rvol >= 1.15 && current.close >= vwap) {
      const sl = Math.min(ema20, current.close - atr * 1.8);
      const score = 75 + (compressedBars >= 5 ? 7 : 0) + (rvol >= 1.4 ? 8 : 0);
      return buildDirectionalSignal({
        side: 'BUY',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.3),
        score,
        regime: 'BREAKOUT',
        reason: `BB/KC Squeeze bullish expansion (${compressedBars}/6 bars compressed, RVOL ${rvol.toFixed(2)}x)`
      });
    }

    if (squeezeWasActive && brokeDown && macdHist < 0 && macdHist < prevMacdHist && rvol >= 1.15 && current.close <= vwap) {
      const sl = Math.max(ema20, current.close + atr * 1.8);
      const score = 75 + (compressedBars >= 5 ? 7 : 0) + (rvol >= 1.4 ? 8 : 0);
      return buildDirectionalSignal({
        side: 'SELL',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.3),
        score,
        regime: 'BREAKOUT',
        reason: `BB/KC Squeeze bearish expansion (${compressedBars}/6 bars compressed, RVOL ${rvol.toFixed(2)}x)`
      });
    }

    return holdSignal(candles, `No BB/KC Squeeze release (${compressedBars}/6 recent bars compressed)`);
  }
}
