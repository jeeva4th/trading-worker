import {
  buildFootprintBars,
  buildSessionVolumeProfile,
  buildVolumeZSeries,
  getAutoTickSize
} from '../connectors/orderFlowAnalytics';
import { TechnicalIndicators } from '../indicators';
import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';

/**
 * Institutional Order Flow Footprint + Session Value Area + CVD Strategy:
 * Evaluates footprint level imbalances, absorption events, delta divergence,
 * Volume Z-Score participation, and Session VWAP / POC / Value Area alignment.
 */
export class OrderFlowFootprintStrategy implements Strategy {
  public readonly name = 'Order Flow Footprint + CVD Model';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles =
      this.settings.requireClosedCandle !== false && candles.length > 48
        ? candles.slice(0, -1)
        : candles;

    if (evalCandles.length < 36) {
      const last = candles[candles.length - 1];
      return {
        type: 'HOLD',
        price: last?.close ?? 0,
        timestamp: last?.timestamp ?? Date.now(),
        reason: 'Insufficient candles for Order Flow Footprint model'
      };
    }

    const window = evalCandles.slice(-48);
    const current = window[window.length - 1];
    const prev = window[window.length - 2];
    const tickSize = getAutoTickSize(current.close);

    const fpBars = buildFootprintBars(window, '15m', tickSize);
    const profile = buildSessionVolumeProfile(fpBars, tickSize);
    const volZ = buildVolumeZSeries(window, 20);

    const lastFp = fpBars[fpBars.length - 1];
    const prevFp = fpBars[fpBars.length - 2];
    const lastVolZ = volZ[volZ.length - 1]?.z ?? 0;

    const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() ?? current.close * 0.01;
    const ema21 = TechnicalIndicators.getEMA(evalCandles, 21).pop() ?? current.close;
    const ema50 = TechnicalIndicators.getEMA(evalCandles, 50).pop() ?? ema21;

    const vwap = lastFp?.vwap || current.close;
    const vwapUpper = lastFp?.vwapUpper1 || (vwap + atr * 0.8);
    const vwapLower = lastFp?.vwapLower1 || (vwap - atr * 0.8);

    const barBuyStacks = (lastFp?.stackedImbalances || []).filter(s => s.side === 'buy').length
      + (prevFp?.stackedImbalances || []).filter(s => s.side === 'buy').length;
    const barSellStacks = (lastFp?.stackedImbalances || []).filter(s => s.side === 'sell').length
      + (prevFp?.stackedImbalances || []).filter(s => s.side === 'sell').length;

    const bullAbsorption = (lastFp?.absorptionEvents || []).some(a => a.side === 'buy')
      || (prevFp?.absorptionEvents || []).some(a => a.side === 'buy');
    const bearAbsorption = (lastFp?.absorptionEvents || []).some(a => a.side === 'sell')
      || (prevFp?.absorptionEvents || []).some(a => a.side === 'sell');

    const bullDiv = lastFp?.deltaDivergence === 'BULLISH_DIV' || prevFp?.deltaDivergence === 'BULLISH_DIV';
    const bearDiv = lastFp?.deltaDivergence === 'BEARISH_DIV' || prevFp?.deltaDivergence === 'BEARISH_DIV';

    const cvdSlopeBull = (lastFp?.cumulativeDelta ?? 0) > (prevFp?.cumulativeDelta ?? 0) && (lastFp?.delta ?? 0) > 0;
    const cvdSlopeBear = (lastFp?.cumulativeDelta ?? 0) < (prevFp?.cumulativeDelta ?? 0) && (lastFp?.delta ?? 0) < 0;

    const range = Math.max(1e-9, current.high - current.low);
    const closeLoc = (current.close - current.low) / range;

    // Value Area / POC / VWAP reaction checks
    const nearValueSupport = current.low <= Math.max(profile.val, vwap) + atr * 0.35 && current.close >= Math.min(profile.val, vwap) * 0.997;
    const nearValueResistance = current.high >= Math.min(profile.vah, vwap) - atr * 0.35 && current.close <= Math.max(profile.vah, vwap) * 1.003;

    const bullScore =
      (cvdSlopeBull ? 26 : 0) +
      (barBuyStacks > 0 ? Math.min(24, barBuyStacks * 12) : 0) +
      (bullAbsorption ? 20 : 0) +
      (bullDiv ? 18 : 0) +
      (current.close >= vwap ? 12 : 0) +
      (nearValueSupport ? 10 : 0) +
      (lastVolZ >= 0.8 ? 10 : 0) +
      (current.close > ema21 && ema21 >= ema50 * 0.998 ? 8 : 0);

    const bearScore =
      (cvdSlopeBear ? 26 : 0) +
      (barSellStacks > 0 ? Math.min(24, barSellStacks * 12) : 0) +
      (bearAbsorption ? 20 : 0) +
      (bearDiv ? 18 : 0) +
      (current.close <= vwap ? 12 : 0) +
      (nearValueResistance ? 10 : 0) +
      (lastVolZ >= 0.8 ? 10 : 0) +
      (current.close < ema21 && ema21 <= ema50 * 1.002 ? 8 : 0);

    const rr = Math.max(2.1, this.settings.riskRewardRatio || 2.2);
    const ssl = Math.min(...window.slice(-12).map(c => c.low));
    const bsl = Math.max(...window.slice(-12).map(c => c.high));

    const buildDiagnostics = (side: 'BUY' | 'SELL' | 'HOLD', score: number, entry: number, sl: number, tp: number) => ({
      setupName: 'Order Flow Footprint + CVD',
      score: Math.min(98, Math.max(25, score)),
      entryQuality: (score >= 82 ? 'A+ ENTRY' : score >= 68 ? 'HIGH' : score >= 52 ? 'WATCH' : 'WAIT') as 'A+ ENTRY' | 'HIGH' | 'WATCH' | 'WAIT',
      isGreatEntry: score >= 70 && side !== 'HOLD',
      structureState: (side === 'BUY' ? (bullAbsorption || bullDiv ? 'SWEEP_RECLAIM' : 'BULLISH_BOS') : side === 'SELL' ? 'BEARISH_BOS' : 'RANGING') as 'BULLISH_BOS' | 'SWEEP_RECLAIM' | 'ACCUMULATION' | 'BEARISH_BOS' | 'RANGING',
      vwap,
      vwapUpper,
      vwapLower,
      sellSideLiquidity: ssl,
      buySideLiquidity: bsl,
      sweepType: (bullAbsorption || bullDiv ? 'BULLISH_SWEEP' : bearAbsorption || bearDiv ? 'BEARISH_SWEEP' : 'NONE') as 'NONE' | 'BULLISH_SWEEP' | 'BEARISH_SWEEP',
      emaAligned: side === 'BUY' ? current.close > ema21 : side === 'SELL' ? current.close < ema21 : false,
      vwapReaction: side === 'BUY' ? current.close >= vwap : side === 'SELL' ? current.close <= vwap : false,
      liquiditySwept: bullAbsorption || bearAbsorption || bullDiv || bearDiv,
      wickConfirmed: side === 'BUY' ? closeLoc >= 0.55 : side === 'SELL' ? closeLoc <= 0.45 : false,
      rvolConfirmed: lastVolZ >= 0.8,
      rvolRatio: Number((1 + Math.max(0, lastVolZ) * 0.45).toFixed(2)),
      volumeProfile: { poc: profile.poc, vah: profile.vah, val: profile.val, totalVolume: profile.totalVolume },
      pillarScores: {
        trendMacro: current.close > ema50 ? 78 : 42,
        valueVwap: Math.min(95, Math.round(50 + (current.close >= vwap ? 25 : -10))),
        liquidityStructure: bullAbsorption || bearAbsorption ? 85 : 55,
        volumeRvol: Math.min(96, Math.round(55 + lastVolZ * 14)),
        mtfMomentum: Math.min(95, Math.max(30, score))
      },
      suggestedEntry: entry,
      suggestedStopLoss: sl,
      suggestedTakeProfit: tp
    });

    if (bullScore >= 64 && bullScore > bearScore + 12 && closeLoc >= 0.48 && (cvdSlopeBull || bullAbsorption || bullDiv)) {
      const stopLoss = Math.min(current.low, prev.low, profile.val || current.low) - atr * 0.55;
      const risk = Math.max(atr * 0.65, current.close - stopLoss);
      const takeProfit = current.close + risk * rr;
      const tags: string[] = [];
      if (cvdSlopeBull) tags.push('CVD+');
      if (barBuyStacks > 0) tags.push(`Stack(${barBuyStacks})`);
      if (bullAbsorption) tags.push('BidAbsorb');
      if (bullDiv) tags.push('BullDiv');
      if (lastVolZ >= 0.8) tags.push(`VolZ ${lastVolZ.toFixed(1)}σ`);

      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit,
        reason: `OrderFlow LONG [${tags.join(' · ')}] above POC ${profile.poc.toFixed(2)} / VWAP ${vwap.toFixed(2)}`,
        diagnostics: buildDiagnostics('BUY', bullScore, current.close, stopLoss, takeProfit)
      };
    }

    if (bearScore >= 64 && bearScore > bullScore + 12 && closeLoc <= 0.52 && (cvdSlopeBear || bearAbsorption || bearDiv)) {
      const stopLoss = Math.max(current.high, prev.high, profile.vah || current.high) + atr * 0.55;
      const risk = Math.max(atr * 0.65, stopLoss - current.close);
      const takeProfit = current.close - risk * rr;
      const tags: string[] = [];
      if (cvdSlopeBear) tags.push('CVD-');
      if (barSellStacks > 0) tags.push(`Stack(${barSellStacks})`);
      if (bearAbsorption) tags.push('AskAbsorb');
      if (bearDiv) tags.push('BearDiv');
      if (lastVolZ >= 0.8) tags.push(`VolZ ${lastVolZ.toFixed(1)}σ`);

      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        stopLoss,
        takeProfit,
        reason: `OrderFlow SHORT [${tags.join(' · ')}] below POC ${profile.poc.toFixed(2)} / VWAP ${vwap.toFixed(2)}`,
        diagnostics: buildDiagnostics('SELL', bearScore, current.close, stopLoss, takeProfit)
      };
    }

    const neutralSl = current.close - atr * 1.2;
    const neutralTp = current.close + atr * 2.4;
    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: `OrderFlow balanced (Bull ${bullScore} vs Bear ${bearScore} · POC ${profile.poc.toFixed(2)} · VolZ ${lastVolZ.toFixed(1)}σ)`,
      diagnostics: buildDiagnostics('HOLD', Math.max(bullScore, bearScore), current.close, neutralSl, neutralTp)
    };
  }
}
