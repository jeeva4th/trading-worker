import { Candle, DEFAULT_STRATEGY_SETTINGS, Strategy, StrategySettings, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';
import { computeRoundTripCostFrac } from '../engine/costModel';
import { RiskManager } from '../engine/riskManager';
import type { MtfContext } from '../engine/confluenceEngine';

export type AdaptiveRegimeLabel = 'TRENDING_BULL' | 'TRENDING_BEAR' | 'RANGING' | 'TRANSITION' | 'CHAOS_HALT';

export interface FourPillarScore {
  trendRegime: number;       // 0-30 pts
  structureLevel: number;    // 0-25 pts
  momentum: number;          // 0-25 pts
  volumeVolatility: number;  // 0-20 pts
  total: number;             // 0-100 pts
}

/**
 * Refactored Adaptive Regime Strategy (Phase 2):
 * 1. Strictly evaluates confirmed closed candles only (zero mid-candle repainting).
 * 2. Classifies Market Regime first (ADX + EMA slope/alignment + ATR/BBWidth chaos halt).
 * 3. Enforces Multi-Timeframe (MTF) bias when provided.
 * 4. Replaces brittle stacked AND rules with a 4-Pillar Weighted Confluence Score (0-100 pts):
 *    Trend/Regime (30) + Structure/Level (25) + Momentum (25) + Volume/Volatility (20).
 * 5. Enforces dynamic ATR SL and net-of-cost >= 1:2 R:R Take-Profit.
 */
export class AdaptiveRegimeStrategy implements Strategy {
  name = 'Adaptive Regime (ADX + 200 EMA + ATR)';
  private settings: StrategySettings;

  constructor(
    private adxPeriod: number = 14,
    private trendEmaPeriod: number = 200,
    private fastEmaPeriod: number = 9,
    private slowEmaPeriod: number = 21,
    private requireClosedCandle: boolean = true,
    settings: Partial<StrategySettings> = {}
  ) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  }

  analyze(candles: Candle[], mtf?: MtfContext | null): TradeSignal {
    if (!candles || candles.length === 0) {
      return { type: 'HOLD', price: 0, timestamp: Date.now(), reason: 'No candle data available' };
    }

    // 1. Confirmed closed candles only (no mid-candle repainting)
    const evalCandles = this.requireClosedCandle && candles.length > 48
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    const prev = evalCandles[evalCandles.length - 2];

    const ema200 = TechnicalIndicators.getEMA(evalCandles, this.trendEmaPeriod);
    const fastEma = TechnicalIndicators.getEMA(evalCandles, this.fastEmaPeriod);
    const slowEma = TechnicalIndicators.getEMA(evalCandles, this.slowEmaPeriod);
    const adxResults = TechnicalIndicators.getADX(evalCandles, this.adxPeriod);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, this.settings.rsiPeriod || 14);
    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const bands = TechnicalIndicators.getBollingerBands(evalCandles, 20, 2);
    const macdList = TechnicalIndicators.getMACD(evalCandles, 12, 26, 9);
    const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20);

    if (
      fastEma.length < 3 ||
      slowEma.length < 3 ||
      adxResults.length < 2 ||
      rsiList.length < 2 ||
      atrList.length < 2 ||
      bands.length < 2
    ) {
      return { type: 'HOLD', price: current.close, timestamp: current.timestamp, reason: 'Calibrating indicators' };
    }

    const currentEma200 = ema200.length > 0 ? ema200[ema200.length - 1] : null;
    const currentFast = fastEma[fastEma.length - 1];
    const prevFast = fastEma[fastEma.length - 2];
    const currentSlow = slowEma[slowEma.length - 1];
    const prevSlow = slowEma[slowEma.length - 2];
    const slowSlope = currentSlow - prevSlow;
    const currentAdx = adxResults[adxResults.length - 1].adx;
    const currentRsi = rsiList[rsiList.length - 1];
    const currentAtr = atrList[atrList.length - 1];
    const currentBand = bands[bands.length - 1];
    const macdHist = macdList.length > 0 ? (macdList[macdList.length - 1].histogram ?? 0) : 0;
    const prevMacdHist = macdList.length > 1 ? (macdList[macdList.length - 2].histogram ?? 0) : macdHist;
    const avgVol = volSma.length > 0 ? volSma[volSma.length - 1] : current.volume;
    const hasVolFeed = avgVol > 0;
    const rvol = hasVolFeed ? current.volume / avgVol : 1;

    // 2. Volatility & Chaos Filter (ATR spike / extreme BB width)
    const recentAtr = atrList.slice(-100);
    const sortedAtr = [...recentAtr].sort((a, b) => a - b);
    const medianAtr = sortedAtr.length > 0 ? sortedAtr[Math.floor(sortedAtr.length / 2)] : currentAtr;
    const atrPercentile = recentAtr.length >= 10
      ? (recentAtr.filter(v => v <= currentAtr).length / recentAtr.length) * 100
      : 50;
    const bbWidthPct = currentBand.middle > 0
      ? ((currentBand.upper - currentBand.lower) / currentBand.middle) * 100
      : 0;

    let regime: AdaptiveRegimeLabel;
    if ((atrPercentile >= 95 && medianAtr > 0 && currentAtr >= medianAtr * 2.0) || bbWidthPct >= 8.0) {
      regime = 'CHAOS_HALT';
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Chaos/News Spike Halt: ATR ${(currentAtr / Math.max(1e-8, medianAtr)).toFixed(2)}x median, BBWidth ${bbWidthPct.toFixed(2)}%`
      };
    }

    if (currentAdx >= 22) {
      const bullMacro = currentEma200 === null ? currentSlow > prevSlow : current.close >= currentEma200;
      regime = bullMacro && slowSlope >= 0 ? 'TRENDING_BULL' : !bullMacro && slowSlope <= 0 ? 'TRENDING_BEAR' : 'TRANSITION';
    } else if (currentAdx <= 18) {
      regime = 'RANGING';
    } else {
      regime = 'TRANSITION';
    }

    if (regime === 'TRANSITION' && bbWidthPct < 0.25) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Dead chop compression (ADX ${currentAdx.toFixed(1)}, BBWidth ${bbWidthPct.toFixed(2)}%)`
      };
    }

    // 3. 4-Pillar Weighted Scoring (0-100 pts) per side
    const scoreDirection = (side: 'BUY' | 'SELL'): FourPillarScore => {
      const isBuy = side === 'BUY';
      let trendRegime = 0;      // max 30
      let structureLevel = 0;   // max 25
      let momentum = 0;         // max 25
      let volumeVolatility = 0; // max 20

      // Pillar 1: Trend / Regime (30 pts)
      const mtfAgrees = mtf ? (isBuy ? mtf.bias === 'BULLISH' : mtf.bias === 'BEARISH') : false;
      const mtfNeutral = !mtf || mtf.bias === 'NEUTRAL';
      const macroAligned = currentEma200 === null || (isBuy ? current.close >= currentEma200 : current.close <= currentEma200);

      if ((isBuy && regime === 'TRENDING_BULL') || (!isBuy && regime === 'TRENDING_BEAR')) {
        trendRegime += 18;
        if (isBuy ? currentFast > currentSlow : currentFast < currentSlow) trendRegime += 6;
      } else if (regime === 'RANGING') {
        trendRegime += 14; // Mean-reversion regime is valid when ADX <= 18
      } else if (macroAligned) {
        trendRegime += 10;
      }
      if (mtfAgrees) trendRegime += 6;
      else if (mtfNeutral) trendRegime += 3;

      // Pillar 2: Structure / Level (25 pts)
      if (regime === 'TRENDING_BULL' || regime === 'TRENDING_BEAR' || regime === 'TRANSITION') {
        const emaCross = isBuy
          ? prevFast <= prevSlow && currentFast > currentSlow
          : prevFast >= prevSlow && currentFast < currentSlow;
        const pullbackBounce = isBuy
          ? current.low <= currentSlow * 1.002 && current.close > currentSlow
          : current.high >= currentSlow * 0.998 && current.close < currentSlow;
        const breakout = isBuy ? current.close > prev.high : current.close < prev.low;
        if (emaCross) structureLevel += 16;
        if (pullbackBounce) structureLevel += 18;
        if (breakout) structureLevel += 7;
      } else {
        // RANGING: Mean-reversion band / swing touch
        const bandDist = Math.abs(current.close - (isBuy ? currentBand.lower : currentBand.upper));
        const nearBand = (isBuy ? current.low <= currentBand.lower * 1.002 : current.high >= currentBand.upper * 0.998)
          || bandDist <= currentAtr * 0.4;
        const rejectBand = isBuy ? current.close > current.open : current.close < current.open;
        if (nearBand) structureLevel += 18;
        if (rejectBand) structureLevel += 7;
      }

      // Pillar 3: Momentum (25 pts)
      const macdAligned = isBuy ? macdHist > prevMacdHist : macdHist < prevMacdHist;
      if (regime === 'RANGING') {
        const rsiExtreme = isBuy ? currentRsi <= 36 : currentRsi >= 64;
        const rsiWarm = isBuy ? currentRsi <= 44 : currentRsi >= 56;
        if (rsiExtreme) momentum += 16;
        else if (rsiWarm) momentum += 10;
      } else {
        const rsiHealthy = isBuy ? (currentRsi >= 44 && currentRsi <= 68) : (currentRsi <= 56 && currentRsi >= 32);
        if (rsiHealthy) momentum += 15;
      }
      if (macdAligned) momentum += 10;

      // Pillar 4: Volume / Volatility (20 pts)
      if (!hasVolFeed) {
        volumeVolatility += 12;
      } else if (rvol >= 1.2) {
        volumeVolatility += 14;
      } else if (rvol >= 0.85) {
        volumeVolatility += 10;
      } else if (rvol >= 0.5) {
        volumeVolatility += 6;
      }
      if (bbWidthPct >= 0.45 && bbWidthPct <= 5.5) {
        volumeVolatility += 6;
      }

      const t = Math.min(30, trendRegime);
      const s = Math.min(25, structureLevel);
      const m = Math.min(25, momentum);
      const v = Math.min(20, volumeVolatility);
      return { trendRegime: t, structureLevel: s, momentum: m, volumeVolatility: v, total: t + s + m + v };
    };

    const buyScore = scoreDirection('BUY');
    const sellScore = scoreDirection('SELL');
    const chosenSide: 'BUY' | 'SELL' = buyScore.total >= sellScore.total ? 'BUY' : 'SELL';
    const best = chosenSide === 'BUY' ? buyScore : sellScore;

    // Enforce strict regime directionality & MTF gate
    const mtfOpposes = mtf && ((chosenSide === 'BUY' && mtf.bias === 'BEARISH') || (chosenSide === 'SELL' && mtf.bias === 'BULLISH'));
    const regimeOpposes =
      (regime === 'TRENDING_BULL' && chosenSide === 'SELL') ||
      (regime === 'TRENDING_BEAR' && chosenSide === 'BUY');

    const threshold = this.settings.minSetupConfidence ?? 70;
    const effectiveThreshold = regime === 'TRANSITION' ? Math.max(threshold, 76) : threshold;

    if (mtfOpposes || regimeOpposes || best.total < effectiveThreshold) {
      const block = mtfOpposes
        ? `Counter-HTF (${mtf?.higherTimeframe} ${mtf?.bias})`
        : regimeOpposes
          ? `Counter-Regime (${regime})`
          : `Score ${best.total}/100 < ${effectiveThreshold}`;
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: `[${regime}] ${block} (T:${best.trendRegime} S:${best.structureLevel} M:${best.momentum} V:${best.volumeVolatility})`
      };
    }

    // 4. Dynamic ATR Stop-Loss & Net-of-Cost Take-Profit (>= 1:2 R:R)
    const slMult = regime === 'RANGING' ? 1.6 : 2.0;
    const minRr = Math.max(2.0, this.settings.minRiskRewardRatio ?? 2.0);
    const costRates = { feeBps: this.settings.feeBps, slippageBps: this.settings.slippageBps, spreadBps: this.settings.spreadBps };
    const roundTripCostFrac = computeRoundTripCostFrac(costRates);
    const minCostSafeStop = current.close * (roundTripCostFrac / 0.32);
    const stopDist = Math.max(currentAtr * slMult, minCostSafeStop);

    const sidePos: 'LONG' | 'SHORT' = chosenSide === 'BUY' ? 'LONG' : 'SHORT';
    const stopLoss = sidePos === 'LONG' ? current.close - stopDist : current.close + stopDist;
    const costAdjTp = RiskManager.computeCostAdjustedTakeProfit(sidePos, current.close, stopLoss, minRr, costRates);
    const takeProfit = regime === 'RANGING'
      ? (sidePos === 'LONG' ? Math.max(costAdjTp, currentBand.upper) : Math.min(costAdjTp, currentBand.lower))
      : costAdjTp;

    return {
      type: chosenSide,
      price: current.close,
      timestamp: current.timestamp,
      reason: `[${regime} ${best.total}/100] T:${best.trendRegime}/30 S:${best.structureLevel}/25 M:${best.momentum}/25 V:${best.volumeVolatility}/20`,
      stopLoss,
      takeProfit
    };
  }
}
