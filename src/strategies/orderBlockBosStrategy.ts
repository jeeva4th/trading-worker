import { TechnicalIndicators } from '../indicators';
import { analyzeMarketStructure, detectOrderBlocks } from '../intelligence/marketStructure';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Order Block + BOS/CHoCH Strategy:
 * Enters when price retests a recent institutional Order Block aligned with Market Structure BOS/CHoCH.
 */
export class OrderBlockBosStrategy implements Strategy {
  public readonly name = 'Order Block + BOS/CHoCH Model';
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
      return { type: 'HOLD', price: last?.close ?? 0, timestamp: last?.timestamp ?? Date.now(), reason: 'Insufficient candles for OB+BOS' };
    }

    const current = evalCandles[evalCandles.length - 1];
    const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() ?? current.close * 0.012;
    const rsi = TechnicalIndicators.getRSI(evalCandles, 14).pop() ?? 50;
    const structure = analyzeMarketStructure(evalCandles);
    const obs = detectOrderBlocks(evalCandles, 40);

    const bullOb = obs
      .filter(ob => ob.type === 'BULLISH')
      .reverse()
      .find(ob => current.low <= ob.high + atr * 0.25 && current.close >= ob.low && current.close > current.open);

    const bearOb = obs
      .filter(ob => ob.type === 'BEARISH')
      .reverse()
      .find(ob => current.high >= ob.low - atr * 0.25 && current.close <= ob.high && current.close < current.open);

    const rr = Math.max(2.3, this.settings.riskRewardRatio || 2.3);

    if (bullOb && (structure.bias === 'BULLISH' || structure.event === 'BOS_BULL' || structure.event === 'CHOCH_BULL') && rsi < 68) {
      const stopLoss = bullOb.low - atr * 0.5;
      const risk = Math.max(atr * 0.5, current.close - stopLoss);
      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close + risk * rr,
        reason: `Bullish Order Block [${bullOb.low.toFixed(2)}-${bullOb.high.toFixed(2)}] + ${structure.event} (RSI ${rsi.toFixed(1)})`
      };
    }

    if (bearOb && (structure.bias === 'BEARISH' || structure.event === 'BOS_BEAR' || structure.event === 'CHOCH_BEAR') && rsi > 32) {
      const stopLoss = bearOb.high + atr * 0.5;
      const risk = Math.max(atr * 0.5, stopLoss - current.close);
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close - risk * rr,
        reason: `Bearish Order Block [${bearOb.low.toFixed(2)}-${bearOb.high.toFixed(2)}] + ${structure.event} (RSI ${rsi.toFixed(1)})`
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: 'No Order Block + BOS/CHoCH retest setup'
    };
  }
}
