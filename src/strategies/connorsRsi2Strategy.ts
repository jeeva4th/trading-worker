import { TechnicalIndicators } from '../indicators';
import { Candle, Strategy, StrategySettings, TradeSignal } from '../types';
import {
  buildDirectionalSignal,
  buildQuantSnapshot,
  holdSignal,
  mergeSettings
} from './strategyHelpers';

/**
 * Larry Connors RSI-2 Trend-Aligned Pullback Mean Reversion (Connors & Alvarez, 2008).
 * Buys extreme short-term RSI(2) < 12 oversold pullbacks inside a macro uptrend (and mirrors shorts).
 */
export class ConnorsRsi2Strategy implements Strategy {
  public readonly name = 'Connors RSI-2 Macro Pullback';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = mergeSettings(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    const snap = buildQuantSnapshot(candles, this.settings, 55);
    if (!snap) {
      return holdSignal(candles, 'Insufficient candles for Connors RSI-2 (need 55+)');
    }

    const { evalCandles, current, prev, atr, ema50, ema200, rvol, rr } = snap;
    const rsi2List = TechnicalIndicators.getRSI(evalCandles, 2);
    const ema5List = TechnicalIndicators.getEMA(evalCandles, 5);
    if (rsi2List.length < 2 || ema5List.length < 2) {
      return holdSignal(candles, 'Warming up RSI-2 / EMA-5');
    }

    const rsi2 = rsi2List[rsi2List.length - 1];
    const prevRsi2 = rsi2List[rsi2List.length - 2];
    const ema5 = ema5List[ema5List.length - 1];
    const macroAnchor = ema200 ?? ema50;

    const inMacroUp = current.close > macroAnchor && ema50 >= macroAnchor * 0.995;
    const inMacroDown = current.close < macroAnchor && ema50 <= macroAnchor * 1.005;

    const bullReversalBar = current.close > current.open && current.close > prev.close;
    const bearReversalBar = current.close < current.open && current.close < prev.close;
    const barRange = Math.max(1e-8, current.high - current.low);
    const lowerWickRatio = (Math.min(current.open, current.close) - current.low) / barRange;
    const upperWickRatio = (current.high - Math.max(current.open, current.close)) / barRange;

    if (inMacroUp && (prevRsi2 <= 12 || rsi2 <= 15) && prev.low <= ema5 && bullReversalBar) {
      const swingLow = Math.min(current.low, prev.low);
      const sl = Math.min(swingLow - atr * 0.6, current.close - atr * 1.6);
      const score = 74 + (prevRsi2 <= 5 ? 8 : 0) + (lowerWickRatio >= 0.35 ? 6 : 0) + (rvol >= 1.1 ? 5 : 0);
      return buildDirectionalSignal({
        side: 'BUY',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.1),
        score,
        regime: 'PULLBACK_IN_TREND',
        wickConfirmed: lowerWickRatio >= 0.35,
        reason: `Connors RSI(2) oversold reclaim (prev RSI2 ${prevRsi2.toFixed(1)}, Price > Macro EMA)`
      });
    }

    if (inMacroDown && (prevRsi2 >= 88 || rsi2 >= 85) && prev.high >= ema5 && bearReversalBar) {
      const swingHigh = Math.max(current.high, prev.high);
      const sl = Math.max(swingHigh + atr * 0.6, current.close + atr * 1.6);
      const score = 74 + (prevRsi2 >= 95 ? 8 : 0) + (upperWickRatio >= 0.35 ? 6 : 0) + (rvol >= 1.1 ? 5 : 0);
      return buildDirectionalSignal({
        side: 'SELL',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.1),
        score,
        regime: 'PULLBACK_IN_TREND',
        wickConfirmed: upperWickRatio >= 0.35,
        reason: `Connors RSI(2) overbought rejection (prev RSI2 ${prevRsi2.toFixed(1)}, Price < Macro EMA)`
      });
    }

    return holdSignal(candles, `No Connors RSI(2) pullback setup (RSI2 ${rsi2.toFixed(1)})`);
  }
}
