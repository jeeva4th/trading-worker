import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, Strategy, StrategySettings, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectFairValueGaps,
  detectSupportResistance
} from '../intelligence/marketStructure';

export class EmaVwapLiquidityStrategy implements Strategy {
  name = 'EMA VWAP Liquidity Reaction Model';
  private settings: StrategySettings;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  analyze(candles: Candle[]): TradeSignal {
    const evalCandles = this.settings.requireClosedCandle && candles.length > 30
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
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
    const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20);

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
    const currentMacro = macroEma.length > 0 ? macroEma[macroEma.length - 1] : currentSlow;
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
    const avgVol = volSma.length > 0 ? volSma[volSma.length - 1] : current.volume;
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
    const emaBullishAligned = currentFast >= currentSlow || (current.close > currentFast && current.close >= currentMacro * 0.995);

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
    const notChasing = Math.abs(current.close - currentSlow) <= currentAtr * 2.4;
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
    const anchorPrice = prev.close;
    const defaultSl = sellSideLiquidity - 0.5 * closedAtr;
    const suggestedStopLoss = (this.settings.slPercent && this.settings.slPercent > 0)
      ? anchorPrice * (1 - this.settings.slPercent / 100)
      : defaultSl;
    const riskDistance = Math.max(closedAtr * 0.5, Math.abs(anchorPrice - suggestedStopLoss));
    const rr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.5);
    const suggestedTakeProfit = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? anchorPrice * (1 + this.settings.tpPercent / 100)
      : Math.max(
          anchorPrice + riskDistance * rr,
          buySideLiquidity
        );

    const factorCount = [emaBullishAligned, vwapBullishReaction, bullishLiquiditySweep, bullishWickConfirmed, Boolean(activeBullFvg), structure.bias === 'BULLISH'].filter(Boolean).length;
    const isBuyTrigger =
      notChasing &&
      factorCount >= 3 &&
      score >= minScore &&
      ((bullishLiquiditySweep && (vwapBullishReaction || emaBullishAligned) && currentRsi < 72) ||
       (score >= 75 && currentRsi < 68));

    const isGreatEntry = isBuyTrigger || score >= 75;
    const entryQuality: SetupDiagnostics['entryQuality'] = score >= 80 || isBuyTrigger
      ? 'A+ ENTRY'
      : score >= 65
        ? 'HIGH'
        : score >= 45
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
      rvolConfirmed: avgVol <= 0 || rvol >= 1.15,
      rvolRatio: Number(rvol.toFixed(2)),
      fvgDetected: Boolean(activeBullFvg),
      fvgZone: activeBullFvg,
      volumeProfile: vp,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      suggestedEntry: Number((isBuyTrigger ? current.close : anchorPrice).toFixed(4)),
      suggestedStopLoss: Number(suggestedStopLoss.toFixed(4)),
      suggestedTakeProfit: Number(suggestedTakeProfit.toFixed(4))
    };

    // ENTRY TRIGGER: Liquidity Sweep + VWAP Reaction (or high confluence >= 75%) & RSI not exhausted
    if (isBuyTrigger) {
      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `SSL Sweep @ $${sellSideLiquidity.toFixed(2)} + VWAP Reaction ($${currentVwap.vwap.toFixed(2)}) | Confluence ${score}%`,
        stopLoss: suggestedStopLoss,
        takeProfit: suggestedTakeProfit,
        diagnostics
      };
    }

    // EXIT TRIGGER: Buy-side liquidity sweep rejection OR VWAP breakdown + bearish EMA
    if (
      (bearishLiquiditySweep && bearishWickConfirmed) ||
      (vwapBearishBreak && currentFast < currentSlow && currentRsi < 48)
    ) {
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        reason: bearishLiquiditySweep
          ? `BSL Sweep Rejection @ $${buySideLiquidity.toFixed(2)}`
          : `Lost VWAP ($${currentVwap.vwap.toFixed(2)}) & Bearish EMA Cross`,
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
