import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, Strategy, StrategySettings, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectFairValueGaps,
  detectSupportResistance
} from '../intelligence/marketStructure';
import { validateEntryLevels } from '../engine/entryValidation';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from '../engine/costModel';

/**
 * Alpha Quant Pro Strategy:
 * Institutional multi-factor quantitative engine combining:
 * 1. Market Regime Filter (ADX 14) - separates trend, mean-reversion, and chop
 * 2. Macro Anchor (200 EMA + ATR Supertrend) - aligns trades with dominant flow
 * 3. VWAP + SSL/BSL Liquidity Reaction + FVG + Volume Profile + BOS/CHoCH + RVOL confirmation
 * 4. Bidirectional LONG & SHORT entries with asymmetric 1:2.5+ Risk/Reward
 */

export interface Signal {
  conviction: number; // [-1, +1] belief strength
  thesis: string; // Human-readable rationale
  side: 'LONG' | 'SHORT' | 'NEUTRAL'
  entryPrice: number
  stopLoss?: number
  takeProfit?: number
  regime?: string
}

export interface AlphaModel {
  name: string;
  predict(ticker: string, date: string, dataClient: any): Signal;
  analyze(candles: Candle[]): TradeSignal;
}

export class AlphaQuantStrategy implements Strategy, AlphaModel {
  name = 'Alpha Quant Pro (Long/Short + Supertrend + RVOL)';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  /**
   * Technical analysis + signal generation for the Alpha Quant strategy.
   * Returns a TradeSignal for execution engine compatibility.
   */
  analyze(candles: Candle[]): TradeSignal {
    if (!candles || candles.length === 0) {
      return { type: 'HOLD', price: 0, timestamp: Date.now(), reason: 'No candle data available' };
    }
    // Evaluate on closed candle when requireClosedCandle is enabled and enough bars exist
    const evalCandles = this.settings.requireClosedCandle && candles.length > 1
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    if (!current) return { type: 'HOLD', intent: 'ENTRY', price: 0, timestamp: 0, reason: 'No candles' };
    const prev = evalCandles[evalCandles.length - 2];
    const lookback = Math.max(10, this.settings.liquidityLookback || 20);

    if (evalCandles.length < 45) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: 'Warming up Alpha Quant indicators (need 45+ bars)'
      };
    }

    const emaFast = TechnicalIndicators.getEMA(evalCandles, this.settings.fastEmaPeriod || 9);
    const emaSlow = TechnicalIndicators.getEMA(evalCandles, this.settings.slowEmaPeriod || 21);
    const emaMacro = TechnicalIndicators.getEMA(evalCandles, this.settings.macroEmaPeriod || 200);
    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, this.settings.rsiPeriod || 14);
    const adxList = TechnicalIndicators.getADX(evalCandles, this.settings.adxPeriod || 14);
    const macdList = TechnicalIndicators.getMACD(evalCandles, 12, 26, 9);
    const bbList = TechnicalIndicators.getBollingerBands(evalCandles, this.settings.bbPeriod || 20, this.settings.bbStdDev || 2);
    const vwapList = TechnicalIndicators.getSessionVWAP(evalCandles);
    const stList = TechnicalIndicators.getSupertrend(
      evalCandles,
      this.settings.supertrendPeriod || 10,
      this.settings.supertrendMultiplier || 3
    );

    if (emaFast.length < 2 || emaSlow.length < 2 || atrList.length < 2 || rsiList.length < 2 || stList.length < 2) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: 'Calibrating Alpha Quant multi-factor series'
      };
    }

    const ema50 = TechnicalIndicators.getEMA(evalCandles, 50);
    const fast = emaFast[emaFast.length - 1];
    const prevFast = emaFast[emaFast.length - 2];
    const slow = emaSlow[emaSlow.length - 1];
    const prevSlow = emaSlow[emaSlow.length - 2];
    const midTrend = ema50.length > 0 ? ema50[ema50.length - 1] : slow;
    const macro = emaMacro.length > 0 ? emaMacro[emaMacro.length - 1] : null;
    const atr = atrList[atrList.length - 1];
    const closedAtr = atrList[atrList.length - 2] || atr;
    const rsi = rsiList[rsiList.length - 1];
    const prevRsi = rsiList[rsiList.length - 2];
    const adx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 20;
    const macd = macdList.length > 0 ? macdList[macdList.length - 1] : null;
    const prevMacd = macdList.length > 1 ? macdList[macdList.length - 2] : null;
    const bb = bbList.length > 0 ? bbList[bbList.length - 1] : null;
    const vwap = vwapList.length > 0 ? vwapList[vwapList.length - 1] : { vwap: current.close, upper: current.close, lower: current.close };
    const st = stList[stList.length - 1];
    const prevSt = stList[stList.length - 2];
    const avgVol = TechnicalIndicators.getPriorVolumeAverage(evalCandles, 20);
    const rvol = avgVol > 0 ? current.volume / avgVol : 1;

    const poolWindow = evalCandles.slice(-(lookback + 1), -1);
    const sellSideLiquidity = Math.min(...poolWindow.map(c => c.low));
    const buySideLiquidity = Math.max(...poolWindow.map(c => c.high));

    const structure = analyzeMarketStructure(evalCandles);
    const sr = detectSupportResistance(evalCandles, atr);
    const fvgs = detectFairValueGaps(evalCandles, 35);
    const vp = computeVolumeProfile(evalCandles.slice(-60));
    const bullFvg = fvgs.find(z => z.type === 'BULLISH' && !z.mitigated && current.low <= z.high * 1.003 && current.close >= z.low * 0.997) || null;
    const bearFvg = fvgs.find(z => z.type === 'BEARISH' && !z.mitigated && current.high >= z.low * 0.997 && current.close <= z.high * 1.003) || null;

    const range = Math.max(1e-8, current.high - current.low);
    const lowerWickRatio = (Math.min(current.open, current.close) - current.low) / range;
    const upperWickRatio = (current.high - Math.max(current.open, current.close)) / range;

    const bullishSweep =
      (current.low < sellSideLiquidity && current.close > sellSideLiquidity && current.close > current.open) ||
      (prev.low < sellSideLiquidity && current.close > sellSideLiquidity && current.close > prev.high);

    const bearishSweep =
      (current.high > buySideLiquidity && current.close < buySideLiquidity && current.close < current.open) ||
      (prev.high > buySideLiquidity && current.close < buySideLiquidity && current.close < prev.low);

    const macdBullish = Boolean(macd && prevMacd && (macd.histogram ?? 0) > (prevMacd.histogram ?? 0));
    const macdBearish = Boolean(macd && prevMacd && (macd.histogram ?? 0) < (prevMacd.histogram ?? 0));

    const aboveMacro = macro !== null && current.close > macro && midTrend > macro;
    const belowMacro = macro !== null && current.close < macro && midTrend < macro;
    const hasVolFeed = avgVol > 0;
    const rvolOk = !hasVolFeed || rvol >= 0.65;
    const rvolStrong = !hasVolFeed || rvol >= 1.1;
    const stFlippedUp = prevSt.trend === 'DOWN' && st.trend === 'UP';
    const stFlippedDown = prevSt.trend === 'UP' && st.trend === 'DOWN';
    const emaCrossUp = prevFast <= prevSlow && fast > slow;
    const emaCrossDown = prevFast >= prevSlow && fast < slow;

    // 1. Trend Momentum / Pullback / Supertrend Continuation (requires real volume participation)
    const trendLong =
      rvolOk &&
      (adx >= 20 || rvol >= 1.25) &&
      st.trend === 'UP' &&
      aboveMacro &&
      fast > slow &&
      current.close > slow &&
      current.close > current.open &&
      (emaCrossUp || stFlippedUp || prev.low <= slow * 1.003 || current.close >= prev.high || rvolStrong) &&
      rsi >= 42 && rsi <= 70 &&
      (macdBullish || (macd && (macd.histogram ?? 0) > 0));

    const trendShort =
      rvolOk &&
      (adx >= 20 || rvol >= 1.25) &&
      st.trend === 'DOWN' &&
      belowMacro &&
      fast < slow &&
      current.close < slow &&
      current.close < current.open &&
      (emaCrossDown || stFlippedDown || prev.high >= slow * 0.997 || current.close <= prev.low || rvolStrong) &&
      rsi <= 58 && rsi >= 30 &&
      (macdBearish || (macd && (macd.histogram ?? 0) < 0));

    // 2. Confirmed Liquidity Sweep + Reclaim (requires genuine wick rejection + volume)
    const sweepLong =
      rvolOk &&
      bullishSweep &&
      lowerWickRatio >= 0.30 &&
      (aboveMacro || current.close >= vwap.vwap) &&
      rsi > prevRsi && rsi < 66;

    const sweepShort =
      rvolOk &&
      bearishSweep &&
      upperWickRatio >= 0.30 &&
      (belowMacro || current.close <= vwap.vwap) &&
      rsi < prevRsi && rsi > 34;

    // 3. Mean Reversion Band Extremes (strictly low-ADX ranging regimes)
    const rangeLong = Boolean(
      rvolOk &&
      adx < 18 &&
      bb &&
      prev.low <= bb.lower &&
      current.close > bb.lower &&
      current.close > current.open &&
      rsi < 35
    );

    const rangeShort = Boolean(
      rvolOk &&
      adx < 18 &&
      bb &&
      prev.high >= bb.upper &&
      current.close < bb.upper &&
      current.close < current.open &&
      rsi > 65
    );

    // Anti-chasing guard & 5-pillar calibrated score (0-100)
    const notChasing = Math.abs(current.close - slow) <= atr * 1.8;
    const minScore = this.settings.minSetupConfidence ?? 65;

    const volPoints = !hasVolFeed ? 0 : rvol >= 1.15 ? 15 : rvolOk ? 8 : 0;
    let longScore = 0;
    if (st.trend === 'UP' && fast > slow) longScore += 20;
    if (aboveMacro) longScore += 15;
    if (bullishSweep) longScore += 20;
    if (current.close > current.open) longScore += volPoints;
    if (macdBullish) longScore += 10;
    if (st.trend === 'UP' && current.close > vwap.vwap) longScore += 10;
    if (st.trend === 'UP' && (bullFvg || structure.bias === 'BULLISH')) longScore += 10;
    let shortScore = 0;
    if (st.trend === 'DOWN' && fast < slow) shortScore += 20;
    if (belowMacro) shortScore += 15;
    if (bearishSweep) shortScore += 20;
    if (current.close < current.open) shortScore += volPoints;
    if (macdBearish) shortScore += 10;
    if (st.trend === 'DOWN' && current.close < vwap.vwap) shortScore += 10;
    if (st.trend === 'DOWN' && (bearFvg || structure.bias === 'BEARISH')) shortScore += 10;
    longScore = Math.min(100, longScore);
    shortScore = Math.min(100, shortScore);
    let score = Math.max(longScore, shortScore);

    const redFlags: string[] = [];
    const caps: string[] = [];
    if (hasVolFeed && rvol < 0.50) redFlags.push(`Dead volume (RVOL ${rvol.toFixed(2)}x < 0.50x)`);
    else if (hasVolFeed && rvol < 0.65) caps.push(`Weak volume participation (RVOL ${rvol.toFixed(2)}x < 0.65x)`);
    if (!notChasing) caps.push(`Extended from EMA21 (${(Math.abs(current.close - slow) / Math.max(1e-8, atr)).toFixed(2)}x ATR)`);
    if (adx >= 18 && adx <= 22 && !sweepLong && !sweepShort) caps.push(`Chop transition zone (ADX ${adx.toFixed(1)})`);

    if (redFlags.length > 0) score = Math.min(score, 39);
    else if (caps.length > 0) score = Math.min(score, 59);

    const verdict: SetupDiagnostics['verdict'] =
      redFlags.length > 0 || score < 40
        ? 'DANGER'
        : caps.length > 0 || score < 60
          ? 'RISKY'
          : score >= 80
            ? 'CLEAN'
            : 'OK';

    const gatesClear = redFlags.length === 0 && caps.length === 0;
    const isBuy = gatesClear && longScore >= minScore && longScore - shortScore >= 10 && (trendLong || sweepLong || rangeLong);
    const isSell = !isBuy && gatesClear && shortScore >= minScore && shortScore - longScore >= 10 && (trendShort || sweepShort || rangeShort);

    // Wider structural ATR stop (2.5x ATR) so intraday noise does not stop out trend trades prematurely
    const anchor = current.close;
    const rr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.5);
    const slDist = Math.max(closedAtr * 2.2, Math.min(closedAtr * 3.2, Math.abs(anchor - sellSideLiquidity) * 0.4 + closedAtr * 1.8));
    const longSl = (this.settings.slPercent && this.settings.slPercent > 0)
      ? anchor * (1 - this.settings.slPercent / 100)
      : anchor - slDist;
    const longTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? anchor * (1 + this.settings.tpPercent / 100)
      : anchor + Math.abs(anchor - longSl) * rr;

    const shortSl = (this.settings.slPercent && this.settings.slPercent > 0)
      ? anchor * (1 + this.settings.slPercent / 100)
      : anchor + slDist;
    const shortTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? anchor * (1 - this.settings.tpPercent / 100)
      : anchor - Math.abs(shortSl - anchor) * rr;

    const diagnostics: SetupDiagnostics = {
      setupName: this.name,
      score,
      confidenceCalibrated: false,
      entryQuality: score >= 80 || isBuy || isSell ? 'A+ ENTRY' : score >= 65 ? 'HIGH' : score >= 45 ? 'WATCH' : 'WAIT',
      isGreatEntry: isBuy || isSell,
      structureState: bullishSweep
        ? 'SWEEP_RECLAIM'
        : isSell || st.trend === 'DOWN'
          ? 'BEARISH_BOS'
          : st.trend === 'UP' && fast > slow
            ? 'BULLISH_BOS'
            : 'RANGING',
      structureEvent: structure.event,
      vwap: Number(vwap.vwap.toFixed(4)),
      vwapUpper: Number(vwap.upper.toFixed(4)),
      vwapLower: Number(vwap.lower.toFixed(4)),
      sellSideLiquidity: Number(sellSideLiquidity.toFixed(4)),
      buySideLiquidity: Number(buySideLiquidity.toFixed(4)),
      sweepType: bullishSweep ? 'BULLISH_SWEEP' : bearishSweep ? 'BEARISH_SWEEP' : 'NONE',
      emaAligned: st.trend === 'UP' && fast > slow,
      vwapReaction: current.close >= vwap.vwap || sweepLong,
      liquiditySwept: bullishSweep || bearishSweep,
      wickConfirmed: lowerWickRatio >= 0.25 || upperWickRatio >= 0.25,
      rvolConfirmed: rvolStrong,
      rvolRatio: Number(rvol.toFixed(2)),
      fvgDetected: Boolean(bullFvg || bearFvg),
      fvgZone: bullFvg || bearFvg,
      volumeProfile: vp,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      verdict,
      redFlags,
      caps,
      rejectionReasons: [...redFlags, ...caps],
      suggestedEntry: Number((isBuy || isSell ? current.close : anchor).toFixed(4)),
      suggestedStopLoss: Number((isSell ? shortSl : longSl).toFixed(4)),
      suggestedTakeProfit: Number((isSell ? shortTp : longTp).toFixed(4))
    };

    if (isBuy) {
      const triggerTag = sweepLong ? 'SSL Sweep Reclaim' : trendLong ? 'Supertrend Pullback' : 'Lower BB Reversal';
      const activeSl = (this.settings.slPercent && this.settings.slPercent > 0)
        ? current.close * (1 - this.settings.slPercent / 100)
        : current.close - slDist;
      const activeTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
        ? current.close * (1 + this.settings.tpPercent / 100)
        : current.close + Math.abs(current.close - activeSl) * rr;
      const check = validateEntryLevels({
        side: 'BUY', entryPrice: current.close, stopLoss: activeSl, takeProfit: activeTp,
        minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0,
        roundTripCostFrac: computeRoundTripCostFrac(resolveSymbolCostRates('BTC/USDT', this.settings))
      });
      if (check.valid) {
        return {
          type: 'BUY',
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: `Alpha LONG [${triggerTag}] | ADX ${adx.toFixed(1)} | RVOL ${rvol.toFixed(2)}x | Score ${longScore}%`,
          stopLoss: activeSl,
          takeProfit: activeTp,
          diagnostics: { ...diagnostics, score: longScore }
        };
      }
      diagnostics.rejectionReasons = [...(diagnostics.rejectionReasons || []), ...check.reasons];
    }

    if (isSell) {
      const triggerTag = sweepShort ? 'BSL Sweep Rejection' : trendShort ? 'Bearish Supertrend Pullback' : 'Upper BB Rejection';
      const activeSl = (this.settings.slPercent && this.settings.slPercent > 0)
        ? current.close * (1 + this.settings.slPercent / 100)
        : current.close + slDist;
      const activeTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
        ? current.close * (1 - this.settings.tpPercent / 100)
        : current.close - Math.abs(activeSl - current.close) * rr;
      const check = validateEntryLevels({
        side: 'SELL', entryPrice: current.close, stopLoss: activeSl, takeProfit: activeTp,
        minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0,
        roundTripCostFrac: computeRoundTripCostFrac(resolveSymbolCostRates('BTC/USDT', this.settings))
      });
      if (check.valid) {
        return {
          type: 'SELL',
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: `Alpha SHORT [${triggerTag}] | ADX ${adx.toFixed(1)} | RVOL ${rvol.toFixed(2)}x | Score ${shortScore}%`,
          stopLoss: activeSl,
          takeProfit: activeTp,
          diagnostics: { ...diagnostics, score: shortScore }
        };
      }
      diagnostics.rejectionReasons = [...(diagnostics.rejectionReasons || []), ...check.reasons];
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: `Alpha HOLD (${st.trend} ST, ADX ${adx.toFixed(1)}, RSI ${rsi.toFixed(1)}, RVOL ${rvol.toFixed(2)}x)`,
      diagnostics
    };
  }

  /**
   * AlphaModel implementation: generate a conviction-based Signal from market data.
   * Returns a Signal with conviction in [-1, +1], thesis, side, and price levels.
   */
  predict(ticker: string, date: string, dataClient: any): Signal {
    // Fetch candles from data client
    let candles: Candle[];
    try {
      candles = dataClient.fetchCandles(ticker, date, 200) || [];
    } catch {
      candles = [];
    }

    if (candles.length < 45) {
      return {
        conviction: 0,
        thesis: 'Insufficient data for Alpha Quant prediction',
        side: 'NEUTRAL',
        entryPrice: 0
      };
    }

    const result = this.analyze(candles);

    // Convert TradeSignal to Signal format
    let conviction = 0;
    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let thesis = result.reason || 'No thesis generated';
    let entryPrice = result.price || 0;
    let stopLoss: number | undefined;
    let takeProfit: number | undefined;
    let regime: string | undefined;

    if (result.type === 'BUY') {
      conviction = Math.min(1, (result.diagnostics?.score ?? 0) / 100);
      side = 'LONG';
      thesis = result.reason || 'No thesis generated';
      entryPrice = result.price || 0;
      stopLoss = result.stopLoss;
      takeProfit = result.takeProfit;
      regime = result.diagnostics?.regime;
    } else if (result.type === 'SELL') {
      conviction = -Math.min(1, Math.abs(result.diagnostics?.score ?? 0) / 100);
      side = 'SHORT';
      thesis = result.reason || 'No thesis generated';
      entryPrice = result.price || 0;
      stopLoss = result.stopLoss;
      takeProfit = result.takeProfit;
      regime = result.diagnostics?.regime;
    }

    return {
      conviction,
      thesis,
      side,
      entryPrice,
      stopLoss,
      takeProfit,
      regime
    };
  }
}
