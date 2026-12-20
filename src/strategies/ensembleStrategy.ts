import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, Strategy, StrategySettings, TradeSignal } from '../types';
import { TechnicalIndicators } from '../indicators';
import { EmaVwapLiquidityStrategy } from './emaVwapLiquidityStrategy';
import { AdaptiveRegimeStrategy } from './adaptiveRegimeStrategy';
import { TrendFollowingStrategy } from './trendFollowing';
import { MeanReversionStrategy } from './meanReversion';
import { validateEntryLevels } from '../engine/entryValidation';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from '../engine/costModel';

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
    if (!current) {
      return { type: 'HOLD', intent: 'ENTRY', price: 0, timestamp: 0, reason: 'No candles' };
    }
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
    const macroEma = TechnicalIndicators.getEMA(evalCandles, this.settings.macroEmaPeriod);

    const currentAtr = atrList.length > 0 ? atrList[atrList.length - 1] : current.close * 0.015;
    const currentAdx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 20;
    const avgVol = TechnicalIndicators.getPriorVolumeAverage(evalCandles, 20);
    const hasVolFeed = avgVol > 0;
    const rvol = hasVolFeed ? current.volume / avgVol : 1;
    const rvolOk = !hasVolFeed || rvol >= 0.85;
    const rvolConfirmed = !hasVolFeed || rvol >= 1.25;
    const currentMacro = macroEma.length > 0 ? macroEma[macroEma.length - 1] : null;
    const aboveMacro = currentMacro !== null && current.close > currentMacro;
    const belowMacro = currentMacro !== null && current.close < currentMacro;

    // Weighted vote across engines
    const weights = {
      liquidity: 0.40,
      adaptive: 0.30,
      trend: 0.15,
      reversion: 0.15
    };

    const isEntry = (sig: TradeSignal, target: 'BUY' | 'SELL') =>
      sig.type === target && sig.intent !== 'EXIT';
    const scoreSide = (target: 'BUY' | 'SELL') =>
      (isEntry(liqSig, target) ? weights.liquidity : 0) +
      (isEntry(adpSig, target) ? weights.adaptive : 0) +
      (isEntry(trdSig, target) ? weights.trend : 0) +
      (isEntry(revSig, target) ? weights.reversion : 0);

    const buyVote = scoreSide('BUY');
    const sellVote = scoreSide('SELL');

    const baseScore = liqSig.diagnostics?.score ?? 50;
    const buyScore = Math.min(100, Math.round(baseScore * 0.65 + buyVote * 35 + (rvolConfirmed ? 10 : 0) + (aboveMacro ? 5 : -10)));
    const sellScore = Math.min(100, Math.round(baseScore * 0.65 + sellVote * 35 + (rvolConfirmed ? 10 : 0) + (belowMacro ? 5 : -10)));
    const ensembleScore = sellVote > buyVote ? sellScore : buyScore;

    const stopLoss = (this.settings.slPercent && this.settings.slPercent > 0)
      ? current.close * (1 - this.settings.slPercent / 100)
      : ((isEntry(liqSig, 'BUY') ? liqSig.stopLoss : undefined) ?? (isEntry(adpSig, 'BUY') ? adpSig.stopLoss : undefined) ?? (current.close - 2.0 * currentAtr));
    const riskDist = Math.max(currentAtr * 0.6, Math.abs(current.close - stopLoss));
    const takeProfit = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? current.close * (1 + this.settings.tpPercent / 100)
      : ((isEntry(liqSig, 'BUY') ? liqSig.takeProfit : undefined) ?? (current.close + riskDist * Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.2)));

    const diagnostics: SetupDiagnostics | undefined = liqSig.diagnostics
      ? {
          ...liqSig.diagnostics,
          setupName: this.name,
          score: ensembleScore,
          rvolConfirmed,
          rvolRatio: Number(rvol.toFixed(2)),
          entryQuality: ensembleScore >= 80 ? 'A+ ENTRY' : ensembleScore >= 65 ? 'HIGH' : ensembleScore >= 45 ? 'WATCH' : 'WAIT',
          isGreatEntry: ensembleScore >= 75 && Math.max(buyVote, sellVote) >= 0.4,
          suggestedStopLoss: Number(stopLoss.toFixed(4)),
          suggestedTakeProfit: Number(takeProfit.toFixed(4))
        }
      : undefined;

    // Chop filter: ignore weak signals in transition ADX zone (18-22) unless liquidity sweep is strong
    const inChopZone = currentAdx >= 18 && currentAdx <= 22;
    const slowEma = TechnicalIndicators.getEMA(evalCandles, this.settings.slowEmaPeriod);
    const slowVal = slowEma.length > 0 ? slowEma[slowEma.length - 1] : current.close;
    const notChasing = Math.abs(current.close - slowVal) <= currentAtr * 1.8;
    const costFrac = computeRoundTripCostFrac(resolveSymbolCostRates('BTC/USDT', this.settings));
    const minRr = this.settings.minRiskRewardRatio ?? 2.0;

    // Consensus BUY: requires >= 0.40 vote OR strong liquidity+RVOL confluence above macro trend, and valid R:R + cost gate
    const buyLevels = validateEntryLevels({
      side: 'BUY',
      entryPrice: current.close,
      stopLoss,
      takeProfit,
      minRiskRewardRatio: minRr,
      roundTripCostFrac: costFrac
    });
    const strongBuy =
      rvolOk && notChasing && buyLevels.valid && buyVote - sellVote >= 0.15 &&
      ((buyVote >= 0.40 && aboveMacro && (!inChopZone || rvolConfirmed)) ||
      (buyVote >= 0.30 && buyScore >= 70 && aboveMacro && !inChopZone) ||
      (isEntry(liqSig, 'BUY') && rvolConfirmed && aboveMacro && buyScore >= 70));

    if (strongBuy) {
      const voters = [
        isEntry(liqSig, 'BUY') ? 'Liquidity' : null,
        isEntry(adpSig, 'BUY') ? 'Adaptive' : null,
        isEntry(trdSig, 'BUY') ? 'Trend' : null,
        isEntry(revSig, 'BUY') ? 'Reversion' : null
      ].filter(Boolean);

      return {
        type: 'BUY',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Ensemble BUY [${voters.join('+')}] | Score ${buyScore}% | RVOL ${rvol.toFixed(2)}x | ADX ${currentAdx.toFixed(1)}`,
        stopLoss,
        takeProfit,
        diagnostics
      };
    }

    const shortStop = (this.settings.slPercent && this.settings.slPercent > 0)
      ? current.close * (1 + this.settings.slPercent / 100)
      : ((isEntry(liqSig, 'SELL') ? liqSig.stopLoss : undefined) ?? (isEntry(adpSig, 'SELL') ? adpSig.stopLoss : undefined) ?? (current.close + 2.0 * currentAtr));
    const shortRiskDist = Math.abs(shortStop - current.close);
    const shortTp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? current.close * (1 - this.settings.tpPercent / 100)
      : ((isEntry(liqSig, 'SELL') ? liqSig.takeProfit : undefined) ?? (current.close - shortRiskDist * Math.max(minRr, this.settings.riskRewardRatio || 2.2)));
    const sellLevels = validateEntryLevels({
      side: 'SELL',
      entryPrice: current.close,
      stopLoss: shortStop,
      takeProfit: shortTp,
      minRiskRewardRatio: minRr,
      roundTripCostFrac: costFrac
    });
    const strongSell =
      rvolOk && notChasing && sellLevels.valid && sellVote - buyVote >= 0.15 && belowMacro &&
      ((sellVote >= 0.45 && (!inChopZone || rvolConfirmed)) ||
       (isEntry(liqSig, 'SELL') && sellVote >= 0.4 && sellScore >= 70));

    if (strongSell) {
      return {
        type: 'SELL',
        intent: 'ENTRY',
        price: current.close,
        timestamp: current.timestamp,
        reason: `Ensemble SELL (${Math.round(sellVote * 100)}% bearish consensus) | Score ${sellScore}% | RVOL ${rvol.toFixed(2)}x | ADX ${currentAdx.toFixed(1)}`,
        stopLoss: shortStop,
        takeProfit: shortTp,
        diagnostics: diagnostics
          ? { ...diagnostics, score: sellScore, suggestedStopLoss: Number(shortStop.toFixed(4)), suggestedTakeProfit: Number(shortTp.toFixed(4)) }
          : undefined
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
