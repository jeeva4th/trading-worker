import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, Strategy, StrategySettings, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';
import { EmaVwapLiquidityStrategy } from './emaVwapLiquidityStrategy';
import { AdaptiveRegimeStrategy } from './adaptiveRegimeStrategy';
import { TrendFollowingStrategy } from './trendFollowing';
import { MeanReversionStrategy } from './meanReversion';

/**
 * Multi-Model Quant Ensemble:
 * Combines Liquidity/VWAP Structure, ADX Regime Filter, Trend Momentum,
 * Mean Reversion, 200-EMA Macro Alignment, and Relative Volume (RVOL > 1.25x)
 * into a unified consensus decision engine.
 */
export class QuantEnsembleStrategy implements Strategy {
  name = 'Multi-Model Quant Ensemble (RVOL + Confluence)';
  private settings: StrategySettings;
  private liquidityModel: EmaVwapLiquidityStrategy;
  private adaptiveModel: AdaptiveRegimeStrategy;
  private trendModel: TrendFollowingStrategy;
  private reversionModel: MeanReversionStrategy;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
    this.liquidityModel = new EmaVwapLiquidityStrategy(this.settings);
    this.adaptiveModel = new AdaptiveRegimeStrategy(
      14,
      this.settings.macroEmaPeriod,
      this.settings.fastEmaPeriod,
      this.settings.slowEmaPeriod
    );
    this.trendModel = new TrendFollowingStrategy(this.settings.fastEmaPeriod, this.settings.slowEmaPeriod, 14);
    this.reversionModel = new MeanReversionStrategy(20, 2, 14);
  }

  analyze(candles: Candle[]): TradeSignal {
    if (!candles || candles.length === 0) {
      return { type: 'HOLD', price: 0, timestamp: Date.now(), reason: 'No candle data available' };
    }
    const evalCandles = this.settings.requireClosedCandle && candles.length > 45
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1];
    if (evalCandles.length < 40) {
      return {
        type: 'HOLD',
        price: current.close,
        timestamp: current.timestamp,
        reason: 'Warming up ensemble models (need 40+ candles)'
      };
    }

    const liqSig = this.liquidityModel.analyze(evalCandles);
    const adpSig = this.adaptiveModel.analyze(evalCandles);
    const trdSig = this.trendModel.analyze(evalCandles);
    const revSig = this.reversionModel.analyze(evalCandles);

    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const adxList = TechnicalIndicators.getADX(evalCandles, 14);
    const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20);
    const macroEma = TechnicalIndicators.getEMA(evalCandles, this.settings.macroEmaPeriod);

    const currentAtr = atrList.length > 0 ? atrList[atrList.length - 1] : current.close * 0.015;
    const currentAdx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 20;
    const avgVol = volSma.length > 0 ? volSma[volSma.length - 1] : current.volume;
    const hasVolFeed = avgVol > 0;
    const rvol = hasVolFeed ? current.volume / avgVol : 1;
    const rvolOk = !hasVolFeed || rvol >= 0.85;
    const rvolConfirmed = !hasVolFeed || rvol >= 1.25;
    const currentMacro = macroEma.length > 0 ? macroEma[macroEma.length - 1] : null;
    const aboveMacro = currentMacro === null || current.close >= currentMacro * 0.992;

    // Weighted vote across engines
    const weights = {
      liquidity: 0.40,
      adaptive: 0.30,
      trend: 0.15,
      reversion: 0.15
    };

    const scoreSide = (target: 'BUY' | 'SELL') =>
      (liqSig.type === target ? weights.liquidity : 0) +
      (adpSig.type === target ? weights.adaptive : 0) +
      (trdSig.type === target ? weights.trend : 0) +
      (revSig.type === target ? weights.reversion : 0);

    const buyVote = scoreSide('BUY');
    const sellVote = scoreSide('SELL');

    const baseScore = liqSig.diagnostics?.score ?? 50;
    const ensembleScore = Math.min(
      100,
      Math.round(
        baseScore * 0.65 +
        buyVote * 35 +
        (rvolConfirmed ? 10 : 0) +
        (aboveMacro ? 5 : -10)
      )
    );

    const stopLoss = (this.settings.slPercent && this.settings.slPercent > 0)
      ? current.close * (1 - this.settings.slPercent / 100)
      : (liqSig.stopLoss ?? adpSig.stopLoss ?? (current.close - 2.0 * currentAtr));
    const riskDist = Math.max(currentAtr * 0.6, Math.abs(current.close - stopLoss));
    const takeProfit = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? current.close * (1 + this.settings.tpPercent / 100)
      : (liqSig.takeProfit ?? (current.close + riskDist * this.settings.riskRewardRatio));

    const diagnostics: SetupDiagnostics | undefined = liqSig.diagnostics
      ? {
          ...liqSig.diagnostics,
          setupName: this.name,
          score: ensembleScore,
          rvolConfirmed,
          rvolRatio: Number(rvol.toFixed(2)),
          entryQuality: ensembleScore >= 80 ? 'A+ ENTRY' : ensembleScore >= 65 ? 'HIGH' : ensembleScore >= 45 ? 'WATCH' : 'WAIT',
          isGreatEntry: ensembleScore >= 75 && buyVote >= 0.4,
          suggestedStopLoss: Number(stopLoss.toFixed(4)),
          suggestedTakeProfit: Number(takeProfit.toFixed(4))
        }
      : undefined;

    // Chop filter: ignore weak signals in transition ADX zone (18-22) unless liquidity sweep is strong
    const inChopZone = currentAdx >= 18 && currentAdx <= 22;

    // Consensus BUY: requires >= 0.40 vote OR strong liquidity+RVOL confluence above macro trend, and healthy volume
    const strongBuy =
      rvolOk &&
      ((buyVote >= 0.40 && aboveMacro && (!inChopZone || rvolConfirmed)) ||
      (buyVote >= 0.30 && ensembleScore >= 70 && aboveMacro && !inChopZone) ||
      (liqSig.type === 'BUY' && rvolConfirmed && aboveMacro && ensembleScore >= 70));

    if (strongBuy) {
      const voters = [
        liqSig.type === 'BUY' ? 'Liquidity' : null,
        adpSig.type === 'BUY' ? 'Adaptive' : null,
        trdSig.type === 'BUY' ? 'Trend' : null,
        revSig.type === 'BUY' ? 'Reversion' : null
      ].filter(Boolean);

      return {
        type: 'BUY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Ensemble BUY [${voters.join('+')}] | Score ${ensembleScore}% | RVOL ${rvol.toFixed(2)}x | ADX ${currentAdx.toFixed(1)}`,
        stopLoss,
        takeProfit,
        diagnostics
      };
    }

    if (sellVote >= 0.45 || (liqSig.type === 'SELL' && sellVote >= 0.4)) {
      return {
        type: 'SELL',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Ensemble SELL (${Math.round(sellVote * 100)}% bearish consensus) | ADX ${currentAdx.toFixed(1)}`,
        diagnostics
      };
    }

    return {
      type: 'HOLD',
      price: current.close,
      timestamp: current.timestamp,
      reason: `Ensemble HOLD (${ensembleScore}% confluence, RVOL ${rvol.toFixed(2)}x, ADX ${currentAdx.toFixed(1)})`,
      diagnostics
    };
  }
}
