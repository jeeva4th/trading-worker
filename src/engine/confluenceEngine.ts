import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectCandlestickPattern,
  detectFairValueGaps,
  detectLiquiditySweeps,
  detectOrderBlocks,
  detectSupportResistance
} from '../intelligence/marketStructure';
import { MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, StrategySettings, TradeSignal } from '../types';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from './costModel';
import { MAX_COST_TO_RISK, validateEntryLevels } from './entryValidation';

export interface MtfContext {
  higherTimeframe: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface ConfluenceEvaluation {
  signal: TradeSignal;
  regime: MarketRegimeReport;
  dominantSide: 'BUY' | 'SELL';
  scoreMargin: number;
  confidenceScore: number;
  confidenceCalibrated: false; // Explicitly non-calibrated deterministic rule score
  verdict: 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';
  redFlags: string[];
  caps: string[];
  pillarScores: {
    trendMacro: number;
    valueVwap: number;
    liquidityStructure: number;
    volumeRvol: number;
    mtfMomentum: number;
  };
  bullishFactors: string[];
  bearishFactors: string[];
  rejectionReasons: string[];
  passed: boolean;
}

/**
 * Unified Confluence Decision & Deterministic Verdict Engine.
 * Evaluates 5 transparent pillars (100 pts total), enforces hard Red Flags (DANGER)
 * and Verdict Caps (RISKY <= 59), and never silent-passes incomplete or low-volume data.
 */
export class ConfluenceEntryEngine {
  static evaluate(
    candles: Candle[],
    symbol: string,
    settings: Partial<StrategySettings> = {},
    mtf?: MtfContext | null,
    regimeOverride?: MarketRegimeReport | null
  ): ConfluenceEvaluation {
    const cfg = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
    const evalCandles = cfg.requireClosedCandle && candles.length > 1
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];

    const regime = regimeOverride || MarketIntelligenceEngine.analyze(evalCandles, symbol, {
      adxPeriod: cfg.adxPeriod,
      macroEmaPeriod: cfg.macroEmaPeriod,
      minRvol: 0.5,
      // Anchor session checks to the evaluated bar (historically correct);
      // live callers may pass a regimeOverride computed against wall-clock.
      enforceSessionHours: true,
      sessionTimestampMs: current?.timestamp
    });

    const emptyPillars = {
      trendMacro: 0,
      valueVwap: 0,
      liquidityStructure: 0,
      volumeRvol: 0,
      mtfMomentum: 0
    };

    if (evalCandles.length < 40) {
      const hold: TradeSignal = {
        type: 'HOLD',
        price: current?.close ?? 0,
        timestamp: current?.timestamp ?? Date.now(),
        reason: 'Insufficient closed candles for confluence engine'
      };
      return {
        signal: hold,
        regime,
        dominantSide: 'BUY',
        scoreMargin: 0,
        confidenceScore: 0,
        confidenceCalibrated: false,
        verdict: 'DANGER',
        redFlags: ['Insufficient candle history (< 40 closed bars)'],
        caps: [],
        pillarScores: emptyPillars,
        bullishFactors: [],
        bearishFactors: [],
        rejectionReasons: ['Insufficient candle history'],
        passed: false
      };
    }

    const fastEma = TechnicalIndicators.getEMA(evalCandles, cfg.fastEmaPeriod);
    const slowEma = TechnicalIndicators.getEMA(evalCandles, cfg.slowEmaPeriod);
    const macroEma = TechnicalIndicators.getEMA(evalCandles, cfg.macroEmaPeriod);
    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, cfg.rsiPeriod);
    const vwapList = TechnicalIndicators.getSessionVWAP(evalCandles);

    const fast = fastEma[fastEma.length - 1] ?? current.close;
    const prevFast = fastEma[fastEma.length - 2] ?? fast;
    const slow = slowEma[slowEma.length - 1] ?? current.close;
    const prevSlow = slowEma[slowEma.length - 2] ?? slow;
    const macro = macroEma.length > 0 ? macroEma[macroEma.length - 1] : null;
    const atr = atrList[atrList.length - 1] ?? current.close * 0.01;
    const rsi = rsiList[rsiList.length - 1] ?? 50;
    const vwap = vwapList[vwapList.length - 1] ?? { vwap: current.close, upper: current.close, lower: current.close, timestamp: current.timestamp };
    const avgVol = TechnicalIndicators.getPriorVolumeAverage(evalCandles, 20);
    const hasVolFeed = avgVol > 0;
    const rvol = hasVolFeed ? current.volume / avgVol : 1;

    const structure = analyzeMarketStructure(evalCandles);
    const sr = detectSupportResistance(evalCandles, atr);
    const fvgs = detectFairValueGaps(evalCandles, 40);
    const unmitigatedBullFvg = fvgs.filter(z => z.type === 'BULLISH' && !z.mitigated);
    const unmitigatedBearFvg = fvgs.filter(z => z.type === 'BEARISH' && !z.mitigated);
    const activeBullFvg = unmitigatedBullFvg.find(z => current.low <= z.high * 1.003 && current.close >= z.low * 0.997)
      || unmitigatedBullFvg[unmitigatedBullFvg.length - 1]
      || null;
    const activeBearFvg = unmitigatedBearFvg.find(z => current.high >= z.low * 0.997 && current.close <= z.high * 1.003)
      || unmitigatedBearFvg[unmitigatedBearFvg.length - 1]
      || null;

    const vp = computeVolumeProfile(evalCandles.slice(-60));
    const sweeps = detectLiquiditySweeps(evalCandles, cfg.liquidityLookback);
    const candlePat = detectCandlestickPattern(evalCandles);
    const orderBlocks = detectOrderBlocks(evalCandles, 40);
    const nearBullOb = orderBlocks.some(ob => ob.type === 'BULLISH' && current.low <= ob.high * 1.003 && current.close >= ob.low * 0.997);
    const nearBearOb = orderBlocks.some(ob => ob.type === 'BEARISH' && current.high >= ob.low * 0.997 && current.close <= ob.high * 1.003);

    const bullishFactors: string[] = [];
    const bearishFactors: string[] = [];

    // 1. Trend & Macro Alignment (25 pts)
    const emaCrossUp = prevFast <= prevSlow && fast > slow;
    const emaCrossDown = prevFast >= prevSlow && fast < slow;
    const aboveMacro = macro !== null && current.close > macro;
    const belowMacro = macro !== null && current.close < macro;
    const emaBull = fast > slow && aboveMacro;
    const emaBear = fast < slow && belowMacro;
    const structBull = structure.event === 'BOS_BULL' || structure.event === 'CHOCH_BULL' || structure.bias === 'BULLISH';
    const structBear = structure.event === 'BOS_BEAR' || structure.event === 'CHOCH_BEAR' || structure.bias === 'BEARISH';
    if (emaBull || emaCrossUp) bullishFactors.push(emaCrossUp ? 'EMA Bullish Cross' : 'EMA 9/21/200 Aligned Bull');
    if (emaBear || emaCrossDown) bearishFactors.push(emaCrossDown ? 'EMA Bearish Cross' : 'EMA 9/21/200 Aligned Bear');
    if (structBull) bullishFactors.push(structure.event !== 'NONE' ? structure.event : 'Bullish Structure');
    if (structBear) bearishFactors.push(structure.event !== 'NONE' ? structure.event : 'Bearish Structure');

    // 2. Institutional Value: VWAP + Volume Profile (20 pts)
    const vwapDistAtr = Math.abs(current.close - vwap.vwap) / Math.max(1e-8, atr);
    const vwapBuffer = atr * 0.05;
    const vwapBull = current.close > vwap.vwap + vwapBuffer && vwapDistAtr <= 1.25;
    const vwapBear = current.close < vwap.vwap - vwapBuffer && vwapDistAtr <= 1.25;
    if (vwapBull) bullishFactors.push('Session VWAP Value Support');
    if (vwapBear) bearishFactors.push('Session VWAP Value Resistance');
    const vpBull = Boolean(vp && vp.totalVolume > 0 && current.close >= vp.val && current.close > vp.poc + vwapBuffer);
    const vpBear = Boolean(vp && vp.totalVolume > 0 && current.close <= vp.vah && current.close < vp.poc - vwapBuffer);
    if (vpBull) bullishFactors.push('Volume Profile Above VAL/POC');
    if (vpBear) bearishFactors.push('Volume Profile Below VAH/POC');

    // 3. Liquidity Sweep, FVG & S/R (25 pts)
    const sweepBull = sweeps.bullishSweep && sweeps.lowerWickRatio >= cfg.minWickRatio * 0.7;
    const sweepBear = sweeps.bearishSweep && sweeps.upperWickRatio >= cfg.minWickRatio * 0.7;
    if (sweepBull) bullishFactors.push('SSL Sweep Reclaim');
    if (sweepBear) bearishFactors.push('BSL Sweep Rejection');

    const nearBullFvg = Boolean(activeBullFvg && current.low <= activeBullFvg.high * 1.004 && current.close >= activeBullFvg.low * 0.996);
    const nearBearFvg = Boolean(activeBearFvg && current.high >= activeBearFvg.low * 0.996 && current.close <= activeBearFvg.high * 1.004);
    if (nearBullFvg) bullishFactors.push('Bullish FVG Support');
    if (nearBearFvg) bearishFactors.push('Bearish FVG Resistance');

    const nearSupport = sr.supportLevels.some(lvl => Math.abs(current.low - lvl) <= atr * 0.9 || Math.abs(current.close - lvl) <= atr * 0.8);
    const nearResistance = sr.resistanceLevels.some(lvl => Math.abs(current.high - lvl) <= atr * 0.9 || Math.abs(current.close - lvl) <= atr * 0.8);
    if (nearSupport) bullishFactors.push('Support Zone Bounce');
    if (nearResistance) bearishFactors.push('Resistance Zone Rejection');
    if (nearBullOb) bullishFactors.push('Bullish Demand Order Block');
    if (nearBearOb) bearishFactors.push('Bearish Supply Order Block');
    if (candlePat.bias === 'BULLISH') bullishFactors.push(candlePat.pattern.replace('_', ' '));
    if (candlePat.bias === 'BEARISH') bearishFactors.push(candlePat.pattern.replace('_', ' '));

    // 4. Volume Participation (15 pts)
    const volumeConfirmed = hasVolFeed && rvol >= 1.0;
    const volumeAcceptable = !hasVolFeed || rvol >= 0.35;

    // 5. Multi-Timeframe & Momentum Confirmation (15 pts)
    const mtfBull = !mtf || mtf.bias !== 'BEARISH';
    const mtfBear = !mtf || mtf.bias !== 'BULLISH';

    const scoreSide = (side: 'BUY' | 'SELL') => {
      const isBuySide = side === 'BUY';
      const trendMacro =
        ((isBuySide ? (emaBull || emaCrossUp) : (emaBear || emaCrossDown)) ? 13 : 0) +
        ((isBuySide ? structBull : structBear) ? 12 : 0);
      const valueVwap =
        ((isBuySide ? vwapBull : vwapBear) ? 12 : 0) +
        ((isBuySide ? vpBull : vpBear) ? 8 : 0);
      const liquidityStructure =
        ((isBuySide ? sweepBull : sweepBear) ? 11 : 0) +
        ((isBuySide ? (nearBullFvg || nearBullOb) : (nearBearFvg || nearBearOb)) ? 7 : 0) +
        ((isBuySide ? nearSupport : nearResistance) ? 4 : 0) +
        ((isBuySide ? candlePat.bias === 'BULLISH' : candlePat.bias === 'BEARISH') ? 3 : 0);
      // Volume only confirms the side the bar actually closed toward;
      // missing volume data earns nothing (it is capped below, not rewarded).
      const barConfirmsSide = isBuySide ? current.close > current.open : current.close < current.open;
      const volumeRvol = !hasVolFeed || !barConfirmsSide ? 0
        : rvol >= 1.15 ? 15 : rvol >= 0.75 ? 12 : rvol >= 0.45 ? 9 : rvol >= 0.35 ? 6 : 0;
      const rsiHealthy = isBuySide ? (rsi > 50 && rsi <= 68) : (rsi < 50 && rsi >= 32);
      const mtfStrong = mtf ? (isBuySide ? mtf.bias === 'BULLISH' : mtf.bias === 'BEARISH') : false;
      const mtfMomentum = (mtfStrong ? 10 : 0) + (rsiHealthy ? 5 : 0);

      const total = Math.min(100, trendMacro + valueVwap + liquidityStructure + volumeRvol + mtfMomentum);
      return {
        total,
        pillars: { trendMacro, valueVwap, liquidityStructure, volumeRvol, mtfMomentum }
      };
    };

    const bullEval = scoreSide('BUY');
    const bearEval = scoreSide('SELL');
    const dominantSide: 'BUY' | 'SELL' = bullEval.total >= bearEval.total ? 'BUY' : 'SELL';
    let dominantScore = dominantSide === 'BUY' ? bullEval.total : bearEval.total;
    const pillarScores = dominantSide === 'BUY' ? bullEval.pillars : bearEval.pillars;
    const dominantFactors = dominantSide === 'BUY' ? bullishFactors : bearishFactors;

    // --- QuantOrb-Style Deterministic Red Flags (Force DANGER & Block) ---
    const redFlags: string[] = [...regime.blockReasons];
    if (dominantSide === 'BUY' && sweeps.falseBreakoutUp) {
      redFlags.push('False upside breakout trap (upper wick rejection back below BSL)');
    }
    if (dominantSide === 'SELL' && sweeps.falseBreakoutDown) {
      redFlags.push('False downside breakout trap (lower wick reclaim above SSL)');
    }
    if (dominantSide === 'BUY' && !mtfBull) {
      redFlags.push(`Counter-HTF trend: ${mtf?.higherTimeframe} bias is BEARISH`);
    }
    if (dominantSide === 'SELL' && !mtfBear) {
      redFlags.push(`Counter-HTF trend: ${mtf?.higherTimeframe} bias is BULLISH`);
    }
    if (dominantSide === 'BUY' && rsi > 72) {
      redFlags.push(`RSI overbought exhaustion (${rsi.toFixed(1)} > 72)`);
    }
    if (dominantSide === 'SELL' && rsi < 28) {
      redFlags.push(`RSI oversold exhaustion (${rsi.toFixed(1)} < 28)`);
    }

    // Automatic SL / TP Calculation + Cost-to-Risk Trap Check
    const roundTripCostFrac = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, cfg));
    const minCostSafeStopDist = current.close * (roundTripCostFrac / (MAX_COST_TO_RISK * 0.99));
    const minStopDist = Math.max(atr * 1.8, minCostSafeStopDist);
    const minRr = Math.max(cfg.minRiskRewardRatio ?? 2.0, cfg.riskRewardRatio || 2.5);
    const nearestSupport = sr.supportLevels[0] ?? sweeps.sellSideLiquidity;
    const nearestResistance = sr.resistanceLevels[0] ?? sweeps.buySideLiquidity;

    const rawSl = dominantSide === 'BUY'
      ? Math.min(current.close - minStopDist, Math.max(current.close - Math.max(atr * 3.2, minStopDist), nearestSupport - atr * 0.4))
      : Math.max(current.close + minStopDist, Math.min(current.close + Math.max(atr * 3.2, minStopDist), nearestResistance + atr * 0.4));
    const sl = cfg.slPercent && cfg.slPercent > 0
      ? (dominantSide === 'BUY' ? current.close * (1 - cfg.slPercent / 100) : current.close * (1 + cfg.slPercent / 100))
      : rawSl;
    const riskDist = Math.abs(current.close - sl);
    let tp = cfg.tpPercent && cfg.tpPercent > 0
      ? (dominantSide === 'BUY' ? current.close * (1 + cfg.tpPercent / 100) : current.close * (1 - cfg.tpPercent / 100))
      : (dominantSide === 'BUY' ? current.close + riskDist * minRr : current.close - riskDist * minRr);
    // Never target through the nearest opposing liquidity/S-R level: cap the
    // target before it and let the R:R gate below reject if that is too close.
    if (!(cfg.tpPercent && cfg.tpPercent > 0)) {
      if (dominantSide === 'BUY' && nearestResistance > current.close) {
        tp = Math.min(tp, nearestResistance - atr * 0.1);
      } else if (dominantSide === 'SELL' && nearestSupport > 0 && nearestSupport < current.close) {
        tp = Math.max(tp, nearestSupport + atr * 0.1);
      }
    }
    const levelCheck = validateEntryLevels({
      side: dominantSide,
      entryPrice: current.close,
      stopLoss: sl,
      takeProfit: tp,
      minRiskRewardRatio: cfg.minRiskRewardRatio ?? 2.0,
      roundTripCostFrac
    });
    redFlags.push(...levelCheck.reasons);

    // --- QuantOrb-Style Verdict Caps (At best RISKY = 59, prevents auto-entry) ---
    const caps: string[] = [];
    const distFromSlowAtr = Math.abs(current.close - slow) / Math.max(1e-8, atr);
    if (distFromSlowAtr > 1.8) {
      caps.push(`Anti-chasing cap: extended ${distFromSlowAtr.toFixed(2)}x ATR from EMA${cfg.slowEmaPeriod}`);
    }
    if (!volumeAcceptable && hasVolFeed) {
      caps.push(`Weak volume participation (RVOL ${rvol.toFixed(2)}x < 0.35x)`);
    }
    const activePillars = [
      pillarScores.trendMacro >= 12,
      pillarScores.valueVwap >= 8,
      pillarScores.liquidityStructure >= 7,
      pillarScores.volumeRvol >= 9,
      pillarScores.mtfMomentum >= 5
    ].filter(Boolean).length;
    if (activePillars < 3) {
      caps.push(`Insufficient independent pillars (${activePillars}/3 minimum required)`);
    }
    if (macro === null) {
      caps.push(`Macro 200-EMA warming up (${evalCandles.length}/${cfg.macroEmaPeriod} bars)`);
    }
    const oppositeScore = dominantSide === 'BUY' ? bearEval.total : bullEval.total;
    const scoreMargin = dominantScore - oppositeScore;
    if (scoreMargin < 12) {
      caps.push(`Conflicting directional signals (margin ${scoreMargin} < 12 pts)`);
    }

    if (redFlags.length > 0) {
      dominantScore = Math.min(dominantScore, 39);
    } else if (caps.length > 0) {
      dominantScore = Math.min(dominantScore, 59);
    }

    const minConfidence = cfg.minSetupConfidence ?? 65;
    const verdict: ConfluenceEvaluation['verdict'] =
      redFlags.length > 0 || dominantScore < 40
        ? 'DANGER'
        : caps.length > 0 || dominantScore < 60
          ? 'RISKY'
          : dominantScore >= 80
            ? 'CLEAN'
            : 'OK';

    const rejectionReasons = [...redFlags, ...caps];
    if (dominantScore < minConfidence && rejectionReasons.length === 0) {
      rejectionReasons.push(`Setup score ${dominantScore}/100 below threshold ${minConfidence}`);
    }

    const passed = redFlags.length === 0 && caps.length === 0 && dominantScore >= minConfidence && regime.tradeable;

    const diagnostics: SetupDiagnostics = {
      setupName: 'Confluence Intelligence Engine',
      score: dominantScore,
      confidenceCalibrated: false,
      verdict,
      redFlags,
      caps,
      pillarScores,
      entryQuality: verdict === 'CLEAN' ? 'A+ ENTRY' : verdict === 'OK' ? 'HIGH' : verdict === 'RISKY' ? 'WATCH' : 'WAIT',
      isGreatEntry: passed && dominantScore >= 75,
      structureState: sweeps.bullishSweep
        ? 'SWEEP_RECLAIM'
        : structure.bias === 'BULLISH'
          ? 'BULLISH_BOS'
          : structure.bias === 'BEARISH'
            ? 'BEARISH_BOS'
            : 'RANGING',
      structureEvent: structure.event,
      vwap: Number(vwap.vwap.toFixed(4)),
      vwapUpper: Number(vwap.upper.toFixed(4)),
      vwapLower: Number(vwap.lower.toFixed(4)),
      sellSideLiquidity: Number(sweeps.sellSideLiquidity.toFixed(4)),
      buySideLiquidity: Number(sweeps.buySideLiquidity.toFixed(4)),
      sweepType: sweeps.bullishSweep ? 'BULLISH_SWEEP' : sweeps.bearishSweep ? 'BEARISH_SWEEP' : 'NONE',
      emaAligned: dominantSide === 'BUY' ? emaBull : emaBear,
      vwapReaction: dominantSide === 'BUY' ? vwapBull : vwapBear,
      liquiditySwept: dominantSide === 'BUY' ? sweepBull : sweepBear,
      wickConfirmed: dominantSide === 'BUY' ? sweeps.lowerWickRatio >= cfg.minWickRatio : sweeps.upperWickRatio >= cfg.minWickRatio,
      rvolConfirmed: volumeConfirmed,
      rvolRatio: Number(rvol.toFixed(2)),
      fvgDetected: Boolean(dominantSide === 'BUY' ? activeBullFvg : activeBearFvg),
      fvgZone: dominantSide === 'BUY' ? activeBullFvg : activeBearFvg,
      volumeProfile: vp,
      supportLevels: sr.supportLevels,
      resistanceLevels: sr.resistanceLevels,
      mtfAligned: dominantSide === 'BUY' ? mtfBull : mtfBear,
      mtfSummary: mtf ? `${mtf.higherTimeframe}: ${mtf.bias}` : 'Single-TF',
      regime: regime.regime,
      rejectionReasons: passed ? [] : rejectionReasons,
      suggestedEntry: Number(current.close.toFixed(4)),
      suggestedStopLoss: Number(sl.toFixed(4)),
      suggestedTakeProfit: Number(tp.toFixed(4))
    };

    const signal: TradeSignal = passed
      ? {
          type: dominantSide,
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: `[${verdict} ${dominantScore}/100] ${dominantSide} (${dominantFactors.slice(0, 3).join(' + ')})`,
          stopLoss: sl,
          takeProfit: tp,
          diagnostics
        }
      : {
          type: 'HOLD',
          intent: 'ENTRY',
          price: current.close,
          timestamp: current.timestamp,
          reason: rejectionReasons[0] || `[${verdict} ${dominantScore}/100] HOLD`,
          diagnostics
        };

    return {
      signal,
      regime,
      dominantSide,
      scoreMargin,
      confidenceScore: dominantScore,
      confidenceCalibrated: false,
      verdict,
      redFlags,
      caps,
      pillarScores,
      bullishFactors,
      bearishFactors,
      rejectionReasons: passed ? [] : rejectionReasons,
      passed
    };
  }
}
