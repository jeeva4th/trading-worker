import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  detectFairValueGaps,
  detectLiquiditySweeps
} from '../intelligence/marketStructure';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Inversion Fair Value Gap (IFVG) Strategy:
 * When a bearish FVG is decisively closed above by a bullish candle, it inverts into bullish support (Bullish IFVG).
 * When a bullish FVG is decisively closed below by a bearish candle, it inverts into bearish resistance (Bearish IFVG).
 * Entries trigger on retest/reaction from the inverted zone with VWAP/EMA & RVOL confirmation.
 */
export class IfvgInversionStrategy implements Strategy {
  public readonly name = 'IFVG Inversion + Liquidity Model';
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
      return { type: 'HOLD', price: last?.close ?? 0, timestamp: last?.timestamp ?? Date.now(), reason: 'Insufficient candles for IFVG' };
    }

    const current = evalCandles[evalCandles.length - 1];
    const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() ?? current.close * 0.012;
    const vwap = TechnicalIndicators.getSessionVWAP(evalCandles).pop()?.vwap ?? current.close;
    const ema50 = TechnicalIndicators.getEMA(evalCandles, 50).pop() ?? current.close;
    const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20).pop() ?? current.volume;
    const rvol = volSma > 0 ? current.volume / volSma : 1;

    const fvgs = detectFairValueGaps(evalCandles, 50);
    const sweeps = detectLiquiditySweeps(evalCandles, this.settings.liquidityLookback || 20);
    const structure = analyzeMarketStructure(evalCandles);

    // Inverted Bearish FVG -> Bullish IFVG (price previously closed above a bearish FVG and now retests/holds above it)
    const bullishIfvg = fvgs
      .filter(z => z.type === 'BEARISH' && z.mitigated)
      .reverse()
      .find(z => current.low <= z.high + atr * 0.35 && current.close > z.high && current.close > current.open);

    // Inverted Bullish FVG -> Bearish IFVG (price previously closed below a bullish FVG and now retests/rejects below it)
    const bearishIfvg = fvgs
      .filter(z => z.type === 'BULLISH' && z.mitigated)
      .reverse()
      .find(z => current.high >= z.low - atr * 0.35 && current.close < z.low && current.close < current.open);

    const rr = Math.max(2.2, this.settings.riskRewardRatio || 2.2);

    if (bullishIfvg && current.close >= vwap * 0.998 && rvol >= 1.0 && structure.bias !== 'BEARISH') {
      const stopLoss = Math.min(bullishIfvg.low, current.low) - atr * 0.6;
      const risk = Math.max(atr * 0.5, current.close - stopLoss);
      const takeProfit = current.close + risk * rr;
      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit,
        reason: `Bullish IFVG retest [${bullishIfvg.low.toFixed(2)}-${bullishIfvg.high.toFixed(2)}] above VWAP (RVOL ${rvol.toFixed(2)}x${current.close > ema50 ? ', >EMA50' : ''})`
      };
    }

    if (bearishIfvg && current.close <= vwap * 1.002 && rvol >= 1.0 && structure.bias !== 'BULLISH') {
      const stopLoss = Math.max(bearishIfvg.high, current.high) + atr * 0.6;
      const risk = Math.max(atr * 0.5, stopLoss - current.close);
      const takeProfit = current.close - risk * rr;
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit,
        reason: `Bearish IFVG retest [${bearishIfvg.low.toFixed(2)}-${bearishIfvg.high.toFixed(2)}] below VWAP (RVOL ${rvol.toFixed(2)}x${current.close < ema50 ? ', <EMA50' : ''})`
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: 'No confirmed IFVG inversion retest setup'
    };
  }
}
