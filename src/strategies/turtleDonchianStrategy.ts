import { Candle, Strategy, StrategySettings, TradeSignal } from '../types';
import {
  buildDirectionalSignal,
  buildQuantSnapshot,
  computeDonchian,
  holdSignal,
  mergeSettings
} from './strategyHelpers';

/**
 * Turtle Donchian Channel Breakout (Dennis & Eckhardt, 1983 / AQR Century of Trend Following).
 * Enters on fresh 20-bar Donchian high/low breakouts aligned with macro trend and ATR (N) stops.
 */
export class TurtleDonchianStrategy implements Strategy {
  public readonly name = 'Turtle Donchian 20/10 Breakout';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = mergeSettings(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    const snap = buildQuantSnapshot(candles, this.settings, 45);
    if (!snap) {
      return holdSignal(candles, 'Insufficient candles for Turtle Donchian (need 45+)');
    }

    const { evalCandles, current, prev, atr, adx, ema200, vwap, rvol, rr } = snap;
    const entryPeriod = 20;
    const exitPeriod = 10;

    const priorEntryCh = computeDonchian(evalCandles.slice(-(entryPeriod + 1), -1), entryPeriod);
    const prevEntryCh = computeDonchian(evalCandles.slice(-(entryPeriod + 2), -2), entryPeriod);
    const exitCh = computeDonchian(evalCandles.slice(-(exitPeriod + 1), -1), exitPeriod);

    const macroBull = ema200 === null || current.close > ema200;
    const macroBear = ema200 === null || current.close < ema200;
    const trendReady = adx >= 18;
    const volReady = rvol >= 0.95;

    const brokeUp = current.close > priorEntryCh.high && prev.close <= prevEntryCh.high;
    const brokeDown = current.close < priorEntryCh.low && prev.close >= prevEntryCh.low;

    if (brokeUp && macroBull && trendReady && volReady && current.close >= vwap) {
      const sl = Math.max(exitCh.low, current.close - atr * 2.0);
      const score = 72 + (adx >= 24 ? 8 : 0) + (rvol >= 1.25 ? 8 : 0) + (ema200 !== null ? 6 : 0);
      return buildDirectionalSignal({
        side: 'BUY',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.5),
        score,
        regime: adx >= 22 ? 'TRENDING' : 'BREAKOUT',
        reason: `Turtle 20-bar breakout > ${priorEntryCh.high.toFixed(2)} (ADX ${adx.toFixed(1)}, RVOL ${rvol.toFixed(2)}x, 2N SL)`
      });
    }

    if (brokeDown && macroBear && trendReady && volReady && current.close <= vwap) {
      const sl = Math.min(exitCh.high, current.close + atr * 2.0);
      const score = 72 + (adx >= 24 ? 8 : 0) + (rvol >= 1.25 ? 8 : 0) + (ema200 !== null ? 6 : 0);
      return buildDirectionalSignal({
        side: 'SELL',
        setupName: this.name,
        snap,
        stopLoss: sl,
        rr: Math.max(rr, 2.5),
        score,
        regime: adx >= 22 ? 'TRENDING' : 'BREAKOUT',
        reason: `Turtle 20-bar breakdown < ${priorEntryCh.low.toFixed(2)} (ADX ${adx.toFixed(1)}, RVOL ${rvol.toFixed(2)}x, 2N SL)`
      });
    }

    return holdSignal(candles, `No fresh Turtle 20-bar Donchian breakout (ADX ${adx.toFixed(1)})`);
  }
}
