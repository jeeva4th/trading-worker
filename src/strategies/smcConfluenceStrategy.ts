import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectFairValueGaps,
  detectLiquiditySweeps
} from '../intelligence/marketStructure';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Full Smart Money Concepts (SMC) Confluence Strategy:
 * Requires Sweep + Structure Shift (BOS/CHoCH) + FVG / Volume Profile POC alignment.
 */
export class SmcConfluenceStrategy implements Strategy {
  public readonly name = 'SMC Sweep + FVG + Structure Confluence';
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
      return { type: 'HOLD', price: last?.close ?? 0, timestamp: last?.timestamp ?? Date.now(), reason: 'Insufficient candles for SMC' };
    }

    const current = evalCandles[evalCandles.length - 1];
    const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() ?? current.close * 0.012;
    const structure = analyzeMarketStructure(evalCandles);
    const sweeps = detectLiquiditySweeps(evalCandles, this.settings.liquidityLookback || 20);
    const fvgs = detectFairValueGaps(evalCandles, 40);
    const vp = computeVolumeProfile(evalCandles, 60, 20);
    const rr = Math.max(2.4, this.settings.riskRewardRatio || 2.4);

    const bullFvg = fvgs.filter(z => z.type === 'BULLISH' && !z.mitigated).pop();
    const bearFvg = fvgs.filter(z => z.type === 'BEARISH' && !z.mitigated).pop();

    const bullScore =
      (sweeps.bullishSweep ? 35 : 0) +
      (structure.bias === 'BULLISH' || structure.event === 'CHOCH_BULL' || structure.event === 'BOS_BULL' ? 30 : 0) +
      (bullFvg && current.low <= bullFvg.high + atr * 0.4 ? 25 : 0) +
      (vp && current.close >= vp.val && current.close <= vp.poc * 1.01 ? 15 : 0);

    const bearScore =
      (sweeps.bearishSweep ? 35 : 0) +
      (structure.bias === 'BEARISH' || structure.event === 'CHOCH_BEAR' || structure.event === 'BOS_BEAR' ? 30 : 0) +
      (bearFvg && current.high >= bearFvg.low - atr * 0.4 ? 25 : 0) +
      (vp && current.close <= vp.vah && current.close >= vp.poc * 0.99 ? 15 : 0);

    if (bullScore >= 65 && current.close > current.open) {
      const stopLoss = Math.min(sweeps.sellSideLiquidity || current.low, current.low) - atr * 0.5;
      const risk = Math.max(atr * 0.5, current.close - stopLoss);
      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close + risk * rr,
        reason: `SMC Bullish Confluence (${bullScore}/100): ${sweeps.bullishSweep ? 'SSL Sweep + ' : ''}${structure.event} ${bullFvg ? '+ FVG' : ''}`
      };
    }

    if (bearScore >= 65 && current.close < current.open) {
      const stopLoss = Math.max(sweeps.buySideLiquidity || current.high, current.high) + atr * 0.5;
      const risk = Math.max(atr * 0.5, stopLoss - current.close);
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit: current.close - risk * rr,
        reason: `SMC Bearish Confluence (${bearScore}/100): ${sweeps.bearishSweep ? 'BSL Sweep + ' : ''}${structure.event} ${bearFvg ? '+ FVG' : ''}`
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: `SMC Confluence below threshold (Bull ${bullScore}, Bear ${bearScore})`
    };
  }
}
