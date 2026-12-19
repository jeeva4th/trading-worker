import { TechnicalIndicators } from '../indicators';
import { computeVolumeProfile } from '../intelligence/marketStructure';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Range Breakout + Session VWAP + Volume Profile (VAH/VAL/POC) Strategy:
 * Filters out low-volume fakeouts by requiring RVOL >= 1.25 and VWAP alignment.
 */
export class OrbVwapStrategy implements Strategy {
  public readonly name = 'Range Breakout + VWAP + Volume Profile';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles =
      this.settings.requireClosedCandle !== false && candles.length > 48
        ? candles.slice(0, -1)
        : candles;

    if (evalCandles.length < 40) {
      const last = candles[candles.length - 1];
      return { type: 'HOLD', price: last?.close ?? 0, timestamp: last?.timestamp ?? Date.now(), reason: 'Insufficient candles for ORB+VWAP' };
    }

    const current = evalCandles[evalCandles.length - 1];
    const prev = evalCandles[evalCandles.length - 2];
    const lookback = evalCandles.slice(-21, -1);
    const rangeHigh = Math.max(...lookback.map(c => c.high));
    const rangeLow = Math.min(...lookback.map(c => c.low));

    const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() ?? current.close * 0.012;
    const adx = TechnicalIndicators.getADX(evalCandles, 14).pop()?.adx ?? 20;
    const vwap = TechnicalIndicators.getSessionVWAP(evalCandles).pop()?.vwap ?? current.close;
    const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20).pop() ?? current.volume;
    const rvol = volSma > 0 ? current.volume / volSma : 1;
    const vp = computeVolumeProfile(evalCandles, 60, 20);
    const rr = Math.max(2.2, this.settings.riskRewardRatio || 2.2);

    const brokeUp = current.close > rangeHigh && prev.close <= rangeHigh;
    const brokeDown = current.close < rangeLow && prev.close >= rangeLow;

    if (brokeUp && current.close > vwap && rvol >= 1.2 && adx >= 18 && (!vp || current.close > vp.poc)) {
      const stopLoss = Math.max(vwap, rangeHigh - atr * 1.1);
      const risk = Math.max(atr * 0.6, current.close - stopLoss);
      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close + risk * rr,
        reason: `Range Breakout > ${rangeHigh.toFixed(2)} above VWAP & POC (RVOL ${rvol.toFixed(2)}x, ADX ${adx.toFixed(1)})`
      };
    }

    if (brokeDown && current.close < vwap && rvol >= 1.2 && adx >= 18 && (!vp || current.close < vp.poc)) {
      const stopLoss = Math.min(vwap, rangeLow + atr * 1.1);
      const risk = Math.max(atr * 0.6, stopLoss - current.close);
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close - risk * rr,
        reason: `Range Breakdown < ${rangeLow.toFixed(2)} below VWAP & POC (RVOL ${rvol.toFixed(2)}x, ADX ${adx.toFixed(1)})`
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: 'No high-RVOL VWAP breakout setup'
    };
  }
}
