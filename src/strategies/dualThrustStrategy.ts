import { Candle, Strategy, StrategySettings, TradeSignal } from '../types';
import {
  buildDirectionalSignal,
  buildQuantSnapshot,
  holdSignal,
  mergeSettings
} from './strategyHelpers';

/**
 * Dual Thrust Adaptive Range Breakout (Michael Chalek / Futures Truth Top-Ranked System).
 * Computes adaptive N-bar Range = max(HH - LC, HC - LL) and breaks out from anchor open with VWAP + RVOL confirmation.
 */
export class DualThrustStrategy implements Strategy {
  public readonly name = 'Dual Thrust Volatility Breakout';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = mergeSettings(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    const snap = buildQuantSnapshot(candles, this.settings, 45);
    if (!snap) {
      return holdSignal(candles, 'Insufficient candles for Dual Thrust (need 45+)');
    }

    const { evalCandles, current, prev, atr, adx, vwap, rvol, rr } = snap;
    const lookback = 20;
    const anchorLookback = 6;
    const k1 = 0.45;
    const k2 = 0.45;

    const window = evalCandles.slice(-(lookback + anchorLookback), -anchorLookback);
    if (window.length < lookback) {
      return holdSignal(candles, 'Insufficient lookback window for Dual Thrust');
    }

    const hh = Math.max(...window.map(c => c.high));
    const ll = Math.min(...window.map(c => c.low));
    const hc = Math.max(...window.map(c => c.close));
    const lc = Math.min(...window.map(c => c.close));
    const range = Math.max(hh - lc, hc - ll);

    const anchorOpen = evalCandles[evalCandles.length - anchorLookback].open;
    const upperTrigger = anchorOpen + k1 * range;
    const lowerTrigger = anchorOpen - k2 * range;

    const crossedUp = current.close > upperTrigger && prev.close <= upperTrigger;
    const crossedDown = current.close < lowerTrigger && prev.close >= lowerTrigger;

    if (crossedUp && current.close > vwap && adx >= 18 && rvol >= 1.1) {
      const sl = Math.max(anchorOpen - atr * 0.5, current.close - atr * 1.9);
      const score = 73 + (rvol >= 1.3 ? 8 : 0) + (adx >= 23 ? 6 : 0);
      return buildDirectionalSignal({
        side: 'BUY',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.2),
        score,
        regime: 'BREAKOUT',
        reason: `Dual Thrust Upper Trigger > ${upperTrigger.toFixed(2)} (Range ${range.toFixed(2)}, RVOL ${rvol.toFixed(2)}x)`
      });
    }

    if (crossedDown && current.close < vwap && adx >= 18 && rvol >= 1.1) {
      const sl = Math.min(anchorOpen + atr * 0.5, current.close + atr * 1.9);
      const score = 73 + (rvol >= 1.3 ? 8 : 0) + (adx >= 23 ? 6 : 0);
      return buildDirectionalSignal({
        side: 'SELL',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.2),
        score,
        regime: 'BREAKOUT',
        reason: `Dual Thrust Lower Trigger < ${lowerTrigger.toFixed(2)} (Range ${range.toFixed(2)}, RVOL ${rvol.toFixed(2)}x)`
      });
    }

    return holdSignal(candles, `Inside Dual Thrust bands [${lowerTrigger.toFixed(2)}, ${upperTrigger.toFixed(2)}]`);
  }
}
