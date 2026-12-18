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

export class EmaVwapLiquidityStrategy implements Strategy {
  name = 'EMA VWAP Liquidity Reaction Model';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles = this.settings.requireClosedCandle && candles.length > 1
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    if (!current) return { type: 'HOLD', intent: 'ENTRY', price: 0, timestamp: 0, reason: 'No candles' };
    const lookback = Math.max(5, this.settings.liquidityLookback);

    if (evalCandles.length < lookback + 5) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: 'Warming up liquidity pools and EMAs'
      };
    }

    const fastEma = TechnicalIndicators.getEMA(evalCandles, this.settings.fastEmaPeriod);
    const slowEma = TechnicalIndicators.getEMA(evalCandles, this.settings.slowEmaPeriod);
    const macroEma = TechnicalIndicators.getEMA(evalCandles, this.settings.macroEmaPeriod);
    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, this.settings.rsiPeriod || 14);
    const vwapList = TechnicalIndicators.getSessionVWAP(evalCandles);

    if (fastEma.length < 2 || slowEma.length < 2 || vwapList.length < 2) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: 'Insufficient indicator history'
      };
    }

    const currentFast = fastEma[fastEma.length - 1];
    const currentSlow = slowEma[slowEma.length - 1];
    const currentMacro = macroEma.length > 0 ? macroEma[macroEma.length - 1] : null;
    const currentVwap = vwapList[vwapList.length - 1];
    const currentAtr = atrList.length > 0 ? atrList[atrList.length - 1] : current.close * 0.01;
    const currentRsi = rsiList.length > 0 ? rsiList[rsiList.length - 1] : 50;

    // 1. Identify Sell-Side Liquidity (SSL = prior swing low) & Buy-Side Liquidity (BSL = prior swing high)
    // Exclude the current candle (and optionally the immediately preceding candle if testing multi-bar sweep)
    const poolWindow = evalCandles.slice(-(lookback + 1), -1);
    const sellSideLiquidity = Math.min(...poolWindow.map(c => c.low));
    const buySideLiquidity = Math.max(...poolWindow.map(c => c.high));

    const structure = analyzeMarketStructure(evalCandles);
    const sr = detectSupportResistance(evalCandles, currentAtr);
    const fvgs = detectFairValueGaps(evalCandles, 35);
    const vp = computeVolumeProfile(evalCandles.slice(-60));
    const activeBullFvg = fvgs.find(z => z.type === 'BULLISH' && !z.mitigated && current.low <= z.high * 1.003 && current.close >= z.low * 0.997) || null;
    const avgVol = TechnicalIndicators.getPriorVolumeAverage(evalCandles, 20);
    const rvol = avgVol > 0 ? current.volume / avgVol : 1;

    // 2. Candle anatomy & rejection wick
    const prev = evalCandles[evalCandles.length - 2];
    const range = Math.max(1e-8, current.high - current.low);
    const lowerWick = Math.min(current.open, current.close) - current.low;
    const upperWick = current.high - Math.max(current.open, current.close);
    const lowerWickRatio = lowerWick / range;
    const upperWickRatio = upperWick / range;

    // 3. Liquidity Sweep Detection (current or previous candle swept pool and reclaimed/rejected)
    const sweptSslCurrent = current.low < sellSideLiquidity && current.close > sellSideLiquidity;
    const sweptSslPrev = prev.low < sellSideLiquidity && current.close > sellSideLiquidity && current.close > current.open;
    const bullishLiquiditySweep = sweptSslCurrent || sweptSslPrev;

    const sweptBslCurrent = current.high > buySideLiquidity && current.close < buySideLiquidity;
    const sweptBslPrev = prev.high > buySideLiquidity && current.close < buySideLiquidity && current.close < current.open;
    const bearishLiquiditySweep = sweptBslCurrent || sweptBslPrev;

    // 4. VWAP Reaction (reclaim above VWAP, bounce off VWAP/Lower Band, or bullish EMA pullback in trend above VWAP)
    const distanceToVwapAtr = Math.abs(current.close - currentVwap.vwap) / Math.max(1e-8, currentAtr);
    const emaPullbackInTrend =
      currentFast > currentSlow &&
      current.close > currentVwap.vwap &&
      current.low <= currentFast * 1.001 &&
      current.close > currentFast &&
      current.close > current.open;
    const vwapBullishReaction =
      (current.low <= currentVwap.vwap && current.close >= currentVwap.vwap) ||
      (current.low <= currentVwap.lower && current.close > currentVwap.lower) ||
      (current.close >= currentVwap.vwap && distanceToVwapAtr <= 1.25) ||
      emaPullbackInTrend;

    const vwapBearishBreak = current.close < currentVwap.vwap && prev.close >= vwapList[vwapList.length - 2].vwap;

    // 5. EMA Alignment
    const emaBullishAligned = currentFast > currentSlow && currentMacro !== null && current.close > currentMacro;

    // 6. Rejection Wick Confirmation
    const bullishWickConfirmed = lowerWickRatio >= this.settings.minWickRatio || (current.close > current.open && current.close > prev.high);
    const bearishWickConfirmed = upperWickRatio >= this.settings.minWickRatio;

    // 7. Trend Breakout / Momentum Continuation (when price is cleanly above VWAP + EMAs without deep sweep)
    const trendBreakoutBonus =
      emaBullishAligned &&
      currentFast > currentSlow &&
      current.close > currentVwap.vwap &&
      current.close > prev.high &&
      currentRsi >= 50 &&
      currentRsi <= 68;

    // Compute Setup Confluence Score (0-100, uncalibrated heuristic)
    const notChasing = Math.abs(current.close - currentSlow) <= currentAtr * 1.8;
    const minScore = this.settings.minSetupConfidence ?? 65;
    let score = 0;
    if (emaBullishAligned) score += 20;
    if (vwapBullishReaction) score += 20;
    if (bullishLiquiditySweep) score += 25;
    if (bullishWickConfirmed) score += 15;
    if (activeBullFvg || structure.bias === 'BULLISH') score += 10;
    if (!bullishLiquiditySweep && trendBreakoutBonus) score += 15;
    if (rvol >= 1.15) score += 10;
    score = Math.min(100, score);

    // Anchor structural SL/TP to closed-bar structure (SSL/BSL & closed candle ATR) so levels stay static within the bar
    const closedAtr = atrList.length > 1 ? atrList[atrList.length - 2] : currentAtr;
    const anchorPrice = current.close;
    const defaultSl = sellSideLiquidity - 0.5 * closedAtr;
    const suggestedStopLoss = (this.settings.slPercent && this.settings.slPercent > 0)
      ? anchorPrice * (1 - this.settings.slPercent / 100)
      : defaultSl;
    const riskDistance = Math.max(closedAtr * 0.5, Math.abs(anchorPrice - suggestedStopLoss));
    const rr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.5);
    const suggestedTakeProfit = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? anchorPrice * (1 + this.settings.tpPercent / 100)
      : Math.min(
          anchorPrice + riskDistance * rr,
          buySideLiquidity > anchorPrice ? buySideLiquidity - 0.1 * closedAtr : anchorPrice + riskDistance * rr
        );

    const factorCount = [emaBullishAligned, vwapBullishReaction, bullishLiquiditySweep, bullishWickConfirmed, Boolean(activeBullFvg), structure.bias === 'BULLISH'].filter(Boolean).length;
    const isBuyTrigger =
      notChasing &&
      factorCount >= 3 &&
      score >= minScore &&
      ((bullishLiquiditySweep && (vwapBullishReaction || emaBullishAligned) && currentRsi < 72) ||
       (score >= 75 && currentRsi < 68));

    // Symmetrical Bearish / SELL scoring
    const emaBearishAligned = currentFast < currentSlow && currentMacro !== null && current.close < currentMacro;
    const vwapBearishReaction =
      (current.high >= currentVwap.vwap && current.close <= currentVwap.vwap) ||
      (current.high >= currentVwap.upper && current.close < currentVwap.upper) ||
      (current.close <= currentVwap.vwap && distanceToVwapAtr <= 1.25) ||
      vwapBearishBreak;
    const activeBearFvg = fvgs.find(z => z.type === 'BEARISH' && !z.mitigated && current.high >= z.low * 0.997 && current.close <= z.high * 1.003) || null;
    let bearScore = 0;
    if (emaBearishAligned) bearScore += 20;
    if (vwapBearishReaction) bearScore += 20;
    if (bearishLiquiditySweep) bearScore += 25;
    if (bearishWickConfirmed) bearScore += 15;
    if (activeBearFvg || structure.bias === 'BEARISH') bearScore += 10;
    if (rvol >= 1.15) bearScore += 10;
    bearScore = Math.min(100, bearScore);
    const bearFactorCount = [emaBearishAligned, vwapBearishReaction, bearishLiquiditySweep, bearishWickConfirmed, Boolean(activeBearFvg), structure.bias === 'BEARISH'].filter(Boolean).length;
    const isSellTrigger =
      !isBuyTrigger &&
      notChasing &&
      bearFactorCount >= 3 &&
      bearScore >= minScore &&
      ((bearishLiquiditySweep && (vwapBearishReaction || emaBearishAligned) && currentRsi > 28) ||
       (bearScore >= 75 && currentRsi > 32));

    const shortSl = (this.settings.slPercent && this.settings.slPercent > 0)
      ? anchorPrice * (1 + this.settings.slPercent / 100)
      : buySideLiquidity + 0.5 * closedAtr;
    const shortRiskDist = Math.max(closedAtr * 0.5, Math.abs(shortSl - anchorPrice));
    const shortTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? anchorPrice * (1 - this.settings.tpPercent / 100)
      : Math.max(anchorPrice - shortRiskDist * rr, sellSideLiquidity < anchorPrice ? sellSideLiquidity + 0.1 * closedAtr : anchorPrice - shortRiskDist * rr);

    const costFrac = computeRoundTripCostFrac(resolveSymbolCostRates('BTC/USDT', this.settings));
    const buyLevelsOk = validateEntryLevels({
      side: 'BUY', entryPrice: current.close, stopLoss: suggestedStopLoss, takeProfit: suggestedTakeProfit,
      minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0, roundTripCostFrac: costFrac
    }).valid;
    const sellLevelsOk = validateEntryLevels({
      side: 'SELL', entryPrice: current.close, stopLoss: shortSl, takeProfit: shortTp,
      minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0, roundTripCostFrac: costFrac
    }).valid;
    const finalBuyTrigger = isBuyTrigger && score - bearScore >= 10 && buyLevelsOk;
    const finalSellTrigger = isSellTrigger && bearScore - score >= 10 && sellLevelsOk;
    const dominantScore = finalSellTrigger ? bearScore : Math.max(score, bearScore);
    const isGreatEntry = finalBuyTrigger || finalSellTrigger;
    const entryQuality: SetupDiagnostics['entryQuality'] = dominantScore >= 80 || finalBuyTrigger || finalSellTrigger
      ? 'A+ ENTRY'
      : dominantScore >= 65
        ? 'HIGH'
        : dominantScore >= 45
          ? 'WATCH'
          : 'WAIT';

    const structureState: SetupDiagnostics['structureState'] = bullishLiquiditySweep
      ? 'SWEEP_RECLAIM'
      : bearishLiquiditySweep
        ? 'BEARISH_BOS'
        : emaBullishAligned && current.close >= currentVwap.vwap
          ? 'BULLISH_BOS'
          : vwapBullishReaction
            ? 'ACCUMULATION'
            : 'RANGING';

    const diagnostics: SetupDiagnostics = {
      setupName: this.name,
      score,
      confidenceCalibrated: false,
      entryQuality,
      isGreatEntry,
      structureState,
      structureEvent: structure.event,
      vwap: Number(currentVwap.vwap.toFixed(4)),
      vwapUpper: Number(currentVwap.upper.toFixed(4)),
      vwapLower: Number(currentVwap.lower.toFixed(4)),
      sellSideLiquidity: Number(sellSideLiquidity.toFixed(4)),
      buySideLiquidity: Number(buySideLiquidity.toFixed(4)),
      sweepType: bullishLiquiditySweep ? 'BULLISH_SWEEP' : bearishLiquiditySweep ? 'BEARISH_SWEEP' : 'NONE',
      emaAligned: emaBullishAligned,
      vwapReaction: vwapBullishReaction,
      liquiditySwept: bullishLiquiditySweep,
      wickConfirmed: bullishWickConfirmed,
      rvolConfirmed: avgVol > 0 && rvol >= 1.15,
      rvolRatio: Number(rvol.toFixed(2)),
      fvgDetected: Boolean(activeBullFvg),
      fvgZone: activeBullFvg,
      volumeProfile: vp,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      suggestedEntry: Number(current.close.toFixed(4)),
      suggestedStopLoss: Number(suggestedStopLoss.toFixed(4)),
      suggestedTakeProfit: Number(suggestedTakeProfit.toFixed(4))
    };

    // ENTRY TRIGGER: Liquidity Sweep + VWAP Reaction (or high confluence >= 75%) & RSI not exhausted
    if (finalBuyTrigger) {
      return {
        type: 'BUY',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `SSL Sweep @ $${sellSideLiquidity.toFixed(2)} + VWAP Reaction ($${currentVwap.vwap.toFixed(2)}) | Confluence ${score}%`,
        stopLoss: suggestedStopLoss,
        takeProfit: suggestedTakeProfit,
        diagnostics
      };
    }

    // ENTRY TRIGGER (SHORT): Bearish BSL Sweep + VWAP Rejection or high bearish confluence
    if (finalSellTrigger) {
      return {
        type: 'SELL',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `BSL Sweep @ $${buySideLiquidity.toFixed(2)} + VWAP Rejection ($${currentVwap.vwap.toFixed(2)}) | Confluence ${bearScore}%`,
        stopLoss: shortSl,
        takeProfit: shortTp,
        diagnostics: {
          ...diagnostics,
          score: bearScore,
          suggestedStopLoss: Number(shortSl.toFixed(4)),
          suggestedTakeProfit: Number(shortTp.toFixed(4))
        }
      };
    }

    // EXIT TRIGGER: Buy-side liquidity sweep rejection OR VWAP breakdown + bearish EMA
    if (
      (bearishLiquiditySweep && bearishWickConfirmed) ||
      (vwapBearishBreak && currentFast < currentSlow && currentRsi < 48)
    ) {
      return {
        type: 'SELL',
        intent: 'EXIT',
        price: current.close,
        timestamp: current.timestamp,
        reason: bearishLiquiditySweep
          ? `BSL Sweep Rejection @ $${buySideLiquidity.toFixed(2)}`
          : `Lost VWAP ($${currentVwap.vwap.toFixed(2)}) & Bearish EMA Cross`,
        stopLoss: shortSl,
        takeProfit: shortTp,
        diagnostics
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: `Confluence ${score}% | SSL: $${sellSideLiquidity.toFixed(2)} | VWAP: $${currentVwap.vwap.toFixed(2)} | BSL: $${buySideLiquidity.toFixed(2)}`,
      diagnostics
    };
  }
}
