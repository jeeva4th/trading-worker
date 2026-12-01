import { ConfluenceEntryEngine, MtfContext } from '../engine/confluenceEngine';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from '../engine/costModel';
import { TechnicalIndicators } from '../indicators';
import { MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { MacroNewsSnapshot } from '../news';
import { AdaptiveRegimeStrategy } from '../strategies/adaptiveRegimeStrategy';
import { AlphaQuantStrategy } from '../strategies/alphaTrendStrategy';
import { EmaVwapLiquidityStrategy } from '../strategies/emaVwapLiquidityStrategy';
import { QuantEnsembleStrategy } from '../strategies/ensembleStrategy';
import { MeanReversionStrategy } from '../strategies/meanReversion';
import { TrendFollowingStrategy } from '../strategies/trendFollowing';
import {
  Candle,
  CouncilAgentVote,
  DEFAULT_STRATEGY_SETTINGS,
  SetupDiagnostics,
  SignalType,
  Strategy,
  StrategySettings,
  TradeSignal
} from '../types';

export interface CouncilDecision {
  symbol: string;
  action: SignalType;
  consensusScore: number;
  verdict: 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';
  riskMultiplier: number; // 0.75 (cautious) to 1.35 (high-conviction A+ unanimous)
  regime: MarketRegimeReport;
  votes: CouncilAgentVote[];
  vetoReasons: string[];
  modelBreakdown: Array<{ id: string; vote: SignalType; weight: number; reason: string }>;
  kalmanZScore: number;
  kalmanFairPrice: number;
  signal: TradeSignal;
  summary: string;
}

function computeCausalKalmanEdge(candles: Candle[]) {
  if (candles.length === 0) {
    return { fairPrice: 0, zScore: 0, gain: 0.35 };
  }
  let x = candles[0].close;
  let p = Math.max(1e-6, Math.pow(candles[0].close * 0.005, 2));
  let gain = 0.35;
  let zScore = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const barRange = Math.max(c.high - c.low, c.close * 0.0015);
    const q = Math.pow(barRange * 0.45, 2);
    const r = Math.pow(barRange * 0.85, 2);
    const pPred = p + q;
    const innovation = c.close - x;
    const s = pPred + r;
    gain = s > 0 ? pPred / s : 0.35;
    x = x + gain * innovation;
    p = (1 - gain) * pPred;
    const std = Math.sqrt(Math.max(1e-8, p + r * 0.35));
    zScore = std > 0 ? innovation / std : 0;
  }

  return {
    fairPrice: x,
    zScore: Math.max(-3.5, Math.min(3.5, zScore)),
    gain
  };
}

/**
 * 5-Agent Collaborative Quant Council:
 * 1. Regime & Macro Sentinel  - classifies trend/range/chop/shock & sets dynamic agent weights
 * 2. Smart-Money Structure    - evaluates BOS/CHoCH, Liquidity Sweeps, FVG, VWAP, S/R, Volume Profile
 * 3. Multi-Model Alpha        - runs all 6 uncorrelated strategy models with regime-weighted voting
 * 4. Kalman Flow & Momentum   - Kalman fair-value z-score + MACD slope + RVOL + RSI check
 * 5. Risk & Execution Critic  - devil's advocate: cost-to-risk, inter-agent conflict, R:R, and conviction sizing
 */
export class MultiAgentTradingCouncil {
  private settings: StrategySettings;
  private alphaModel: AlphaQuantStrategy;
  private liqModel: EmaVwapLiquidityStrategy;
  private ensembleModel: QuantEnsembleStrategy;
  private adaptiveModel: AdaptiveRegimeStrategy;
  private trendModel: TrendFollowingStrategy;
  private reversionModel: MeanReversionStrategy;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.settings = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
    this.alphaModel = new AlphaQuantStrategy(this.settings);
    this.liqModel = new EmaVwapLiquidityStrategy(this.settings);
    this.ensembleModel = new QuantEnsembleStrategy(this.settings);
    this.adaptiveModel = new AdaptiveRegimeStrategy(
      14,
      this.settings.macroEmaPeriod,
      this.settings.fastEmaPeriod,
      this.settings.slowEmaPeriod,
      this.settings.requireClosedCandle !== false
    );
    this.trendModel = new TrendFollowingStrategy(
      this.settings.fastEmaPeriod,
      this.settings.slowEmaPeriod,
      14,
      this.settings.requireClosedCandle !== false
    );
    this.reversionModel = new MeanReversionStrategy(
      this.settings.bbPeriod,
      this.settings.bbStdDev,
      14,
      this.settings.requireClosedCandle !== false
    );
  }

  evaluate(
    candles: Candle[],
    symbol = 'ASSET',
    mtf?: MtfContext | null,
    newsSnapshot?: MacroNewsSnapshot | null,
    enforceSessionHours = false
  ): CouncilDecision {
    const evalCandles = this.settings.requireClosedCandle !== false && candles.length > 50
      ? candles.slice(0, -1)
      : candles;
    const current = evalCandles[evalCandles.length - 1] || candles[candles.length - 1];

    const regime = MarketIntelligenceEngine.analyze(evalCandles, symbol, {
      adxPeriod: this.settings.adxPeriod,
      macroEmaPeriod: this.settings.macroEmaPeriod,
      minRvol: 0.25,
      enforceSessionHours,
      newsSnapshot
    });

    if (evalCandles.length < 48) {
      const holdSig: TradeSignal = {
        type: 'HOLD',
        price: current?.close ?? 0,
        timestamp: current?.timestamp ?? Date.now(),
        reason: 'Council warming up (need 48+ closed bars)'
      };
      return {
        symbol,
        action: 'HOLD',
        consensusScore: 0,
        verdict: 'DANGER',
        riskMultiplier: 0,
        regime,
        votes: [],
        vetoReasons: ['Insufficient closed candle history'],
        modelBreakdown: [],
        kalmanZScore: 0,
        kalmanFairPrice: current?.close ?? 0,
        signal: holdSig,
        summary: 'Council warming up'
      };
    }

    // --- AGENT 1: Regime & Macro Sentinel ---
    const emaMacro = TechnicalIndicators.getEMA(evalCandles, this.settings.macroEmaPeriod);
    const macroVal = emaMacro.length > 0 ? emaMacro[emaMacro.length - 1] : null;
    let regimeVote: SignalType = 'HOLD';
    let regimeConf = 50;
    let regimeReason = regime.summary;
    const regimeVeto = !regime.tradeable;

    if (regimeVeto) {
      regimeConf = 15;
      regimeReason = `VETO: ${regime.blockReasons[0] || regime.regime}`;
    } else if (regime.regime === 'TRENDING_BULL' && (!mtf || mtf.bias !== 'BEARISH')) {
      regimeVote = 'BUY';
      regimeConf = Math.min(92, Math.round(62 + Math.min(30, (regime.adx - 20) * 1.4)));
      regimeReason = `Bullish Trend Regime (ADX ${regime.adx}, above macro anchor, RVOL ${regime.rvol}x)`;
    } else if (regime.regime === 'TRENDING_BEAR' && (!mtf || mtf.bias !== 'BULLISH')) {
      regimeVote = 'SELL';
      regimeConf = Math.min(92, Math.round(62 + Math.min(30, (regime.adx - 20) * 1.4)));
      regimeReason = `Bearish Trend Regime (ADX ${regime.adx}, below macro anchor, RVOL ${regime.rvol}x)`;
    } else {
      regimeVote = 'HOLD';
      regimeConf = 55;
      regimeReason = `${regime.regime} regime — deferring direction to Structure & Kalman agents`;
    }

    const agent1: CouncilAgentVote = {
      agent: 'Regime Sentinel',
      role: 'Macro & Regime Filter',
      vote: regimeVote,
      confidence: regimeConf,
      weight: 0.15,
      reason: regimeReason,
      veto: regimeVeto
    };

    // --- AGENT 2: Smart-Money & Liquidity Structure ---
    const confluence = ConfluenceEntryEngine.evaluate(candles, symbol, this.settings, mtf, regime);
    const diag = confluence.signal.diagnostics;
    const structHasEdge =
      confluence.redFlags.length === 0 &&
      confluence.confidenceScore >= 42 &&
      confluence.scoreMargin >= 8;
    const structVote: SignalType = confluence.signal.type !== 'HOLD'
      ? confluence.signal.type
      : structHasEdge
        ? confluence.dominantSide
        : 'HOLD';
    const structConf = confluence.confidenceScore;
    const agent2: CouncilAgentVote = {
      agent: 'Structure & Liquidity',
      role: 'SMC / VWAP / FVG / S&R',
      vote: structVote,
      confidence: structConf,
      weight: regime.regime === 'RANGING' ? 0.35 : 0.30,
      reason: structVote === 'HOLD'
        ? (confluence.rejectionReasons[0] || `Structure HOLD (${structConf}/100)`)
        : `${confluence.verdict} ${structVote} (${structConf}/100) [${diag?.structureState || 'BOS'}]`,
      veto: confluence.redFlags.length > 0
    };

    // --- AGENT 3: Multi-Model Alpha Council (6 uncorrelated strategies) ---
    const isTrending = regime.regime === 'TRENDING_BULL' || regime.regime === 'TRENDING_BEAR';
    const modelWeights = isTrending
      ? { alpha: 0.30, liq: 0.22, adaptive: 0.20, ensemble: 0.18, trend: 0.10, reversion: 0.00 }
      : { alpha: 0.22, liq: 0.28, adaptive: 0.14, ensemble: 0.08, trend: 0.00, reversion: 0.28 };

    const modelSignals = [
      { id: 'alpha_quant', sig: this.alphaModel.analyze(candles), weight: modelWeights.alpha },
      { id: 'ema_vwap_liquidity', sig: this.liqModel.analyze(candles), weight: modelWeights.liq },
      { id: 'adaptive', sig: this.adaptiveModel.analyze(candles), weight: modelWeights.adaptive },
      { id: 'ensemble', sig: this.ensembleModel.analyze(candles), weight: modelWeights.ensemble },
      { id: 'trend', sig: this.trendModel.analyze(candles), weight: modelWeights.trend },
      { id: 'reversion', sig: this.reversionModel.analyze(candles), weight: modelWeights.reversion }
    ];

    let buyWeight = 0;
    let sellWeight = 0;
    for (const m of modelSignals) {
      if (m.sig.type === 'BUY') buyWeight += m.weight;
      else if (m.sig.type === 'SELL') sellWeight += m.weight;
    }

    const modelConflict = buyWeight >= 0.22 && sellWeight >= 0.22 && Math.abs(buyWeight - sellWeight) < 0.18;
    let alphaVote: SignalType = 'HOLD';
    let alphaConf = 45;
    let alphaReason = 'Alpha models neutral';

    if (modelConflict) {
      alphaVote = 'HOLD';
      alphaConf = 30;
      alphaReason = `Model conflict: ${(buyWeight * 100).toFixed(0)}% BUY vs ${(sellWeight * 100).toFixed(0)}% SELL`;
    } else if (buyWeight >= 0.16 && buyWeight > sellWeight) {
      alphaVote = 'BUY';
      alphaConf = Math.min(96, Math.round(56 + buyWeight * 55));
      const backers = modelSignals.filter(m => m.sig.type === 'BUY' && m.weight > 0).map(m => m.id);
      alphaReason = `Alpha Consensus BUY (${(buyWeight * 100).toFixed(0)}% weight: ${backers.join(', ')})`;
    } else if (sellWeight >= 0.16 && sellWeight > buyWeight) {
      alphaVote = 'SELL';
      alphaConf = Math.min(96, Math.round(56 + sellWeight * 55));
      const backers = modelSignals.filter(m => m.sig.type === 'SELL' && m.weight > 0).map(m => m.id);
      alphaReason = `Alpha Consensus SELL (${(sellWeight * 100).toFixed(0)}% weight: ${backers.join(', ')})`;
    }

    const agent3: CouncilAgentVote = {
      agent: 'Multi-Model Alpha',
      role: '6-Strategy Consensus',
      vote: alphaVote,
      confidence: alphaConf,
      weight: isTrending ? 0.35 : 0.25,
      reason: alphaReason
    };

    // --- AGENT 4: Kalman Fair-Value & Order-Flow Agent ---
    const kalman = computeCausalKalmanEdge(evalCandles.slice(-60));
    const macdList = TechnicalIndicators.getMACD(evalCandles, 12, 26, 9);
    const rsiList = TechnicalIndicators.getRSI(evalCandles, this.settings.rsiPeriod || 14);
    const atrList = TechnicalIndicators.getATR(evalCandles, 14);
    const curMacd = macdList[macdList.length - 1];
    const prevMacd = macdList[macdList.length - 2];
    const macdUp = Boolean(curMacd && prevMacd && (curMacd.histogram ?? 0) > (prevMacd.histogram ?? 0));
    const macdDown = Boolean(curMacd && prevMacd && (curMacd.histogram ?? 0) < (prevMacd.histogram ?? 0));
    const rsi = rsiList[rsiList.length - 1] ?? 50;
    const atr = atrList[atrList.length - 1] ?? current.close * 0.015;

    let flowVote: SignalType = 'HOLD';
    let flowConf = 50;
    let flowReason = `Kalman z=${kalman.zScore.toFixed(2)}, RSI ${rsi.toFixed(1)}, RVOL ${regime.rvol}x`;

    if (kalman.zScore > 2.3) {
      flowVote = 'HOLD';
      flowConf = 35;
      flowReason = `Overextended above Kalman fair value (z=+${kalman.zScore.toFixed(2)}) — anti-chase`;
    } else if (kalman.zScore < -2.3) {
      flowVote = 'HOLD';
      flowConf = 35;
      flowReason = `Overextended below Kalman fair value (z=${kalman.zScore.toFixed(2)}) — anti-chase`;
    } else if (macdUp && rsi >= 38 && rsi <= 70 && kalman.zScore <= 1.65 && regime.rvol >= 0.35) {
      flowVote = 'BUY';
      flowConf = Math.min(92, Math.round(64 + (regime.rvol >= 1.15 ? 15 : 7) + (kalman.zScore < 0 ? 10 : 4)));
      flowReason = `Bullish Flow: MACD rising, RSI ${rsi.toFixed(1)}, Kalman z=${kalman.zScore.toFixed(2)}, RVOL ${regime.rvol}x`;
    } else if (macdDown && rsi <= 62 && rsi >= 30 && kalman.zScore >= -1.65 && regime.rvol >= 0.35) {
      flowVote = 'SELL';
      flowConf = Math.min(92, Math.round(64 + (regime.rvol >= 1.15 ? 15 : 7) + (kalman.zScore > 0 ? 10 : 4)));
      flowReason = `Bearish Flow: MACD falling, RSI ${rsi.toFixed(1)}, Kalman z=${kalman.zScore.toFixed(2)}, RVOL ${regime.rvol}x`;
    }

    const agent4: CouncilAgentVote = {
      agent: 'Kalman & Flow',
      role: 'State-Space Fair Value & Momentum',
      vote: flowVote,
      confidence: flowConf,
      weight: regime.regime === 'RANGING' ? 0.25 : 0.20,
      reason: flowReason
    };

    // --- Synthesize Directional Support & Critic Veto ---
    const votingAgents = [agent1, agent2, agent3, agent4];
    let buyScore = 0;
    let sellScore = 0;
    let buyWeightSum = 0;
    let sellWeightSum = 0;
    let buyAgentsCount = 0;
    let sellAgentsCount = 0;

    for (const a of votingAgents) {
      if (a.vote === 'BUY') {
        buyScore += a.confidence * a.weight;
        buyWeightSum += a.weight;
        buyAgentsCount += 1;
      } else if (a.vote === 'SELL') {
        sellScore += a.confidence * a.weight;
        sellWeightSum += a.weight;
        sellAgentsCount += 1;
      }
    }

    const candidateSide: SignalType =
      buyScore > sellScore && buyAgentsCount >= 2 && sellAgentsCount === 0
        ? 'BUY'
        : sellScore > buyScore && sellAgentsCount >= 2 && buyAgentsCount === 0
          ? 'SELL'
          : 'HOLD';

    // Select best structural SL / TP from agreeing models or Confluence Engine with cost-safe floor
    const roundTripCostFrac = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, this.settings));
    const minCostSafeStopDist = current.close * (roundTripCostFrac / 0.32);
    const minStopDist = Math.max(atr * 1.8, Math.min(atr * 4.5, minCostSafeStopDist));
    const agreeingModel = modelSignals.find(m => m.sig.type === candidateSide && m.sig.stopLoss && m.sig.takeProfit)?.sig;
    const minRr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.5);

    const rawAutoSl = agreeingModel?.stopLoss ?? diag?.suggestedStopLoss ?? (candidateSide === 'SELL' ? current.close + atr * 2.0 : current.close - atr * 2.0);
    const boundedAutoSl = candidateSide === 'SELL'
      ? Math.max(rawAutoSl, current.close + minStopDist)
      : Math.min(rawAutoSl, current.close - minStopDist);

    const sl = (this.settings.slPercent && this.settings.slPercent > 0)
      ? (candidateSide === 'SELL' ? current.close * (1 + this.settings.slPercent / 100) : current.close * (1 - this.settings.slPercent / 100))
      : boundedAutoSl;

    const riskDist = Math.max(atr * 0.8, Math.abs(current.close - sl));
    const rawAutoTp = agreeingModel?.takeProfit ?? diag?.suggestedTakeProfit;
    const minTpDist = riskDist * minRr;
    const boundedAutoTp = rawAutoTp !== undefined && (candidateSide === 'SELL' ? current.close - rawAutoTp >= minTpDist : rawAutoTp - current.close >= minTpDist)
      ? rawAutoTp
      : (candidateSide === 'SELL' ? current.close - minTpDist : current.close + minTpDist);
    const tp = (this.settings.tpPercent && this.settings.tpPercent > 0)
      ? (candidateSide === 'SELL' ? current.close * (1 - this.settings.tpPercent / 100) : current.close * (1 + this.settings.tpPercent / 100))
      : boundedAutoTp;

    // --- AGENT 5: Risk & Execution Critic ---
    const vetoReasons: string[] = [];
    if (regimeVeto) vetoReasons.push(regimeReason);
    if (confluence.redFlags.length > 0) vetoReasons.push(...confluence.redFlags);
    if (buyAgentsCount > 0 && sellAgentsCount > 0) {
      vetoReasons.push(`Council split (${buyAgentsCount} BUY vs ${sellAgentsCount} SELL agents)`);
    }
    if (candidateSide === 'BUY' && macroVal !== null && current.close < macroVal * 0.992 && regime.regime === 'TRENDING_BEAR') {
      vetoReasons.push('Counter-macro BUY blocked below 200 EMA in bear trend');
    }
    if (candidateSide === 'SELL' && macroVal !== null && current.close > macroVal * 1.008 && regime.regime === 'TRENDING_BULL') {
      vetoReasons.push('Counter-macro SELL blocked above 200 EMA in bull trend');
    }

    const stopDistFrac = current.close > 0 ? riskDist / current.close : 0;
    if (candidateSide !== 'HOLD' && stopDistFrac > 0 && roundTripCostFrac / stopDistFrac > 0.42) {
      vetoReasons.push(`Cost-to-risk trap (${(roundTripCostFrac * 100).toFixed(2)}% cost > 42% of stop)`);
    }

    const activeWeightedConf = candidateSide === 'BUY'
      ? buyScore / Math.max(0.15, buyWeightSum)
      : candidateSide === 'SELL'
        ? sellScore / Math.max(0.15, sellWeightSum)
        : Math.max(buyScore, sellScore, confluence.confidenceScore * 0.55);
    const alignedAgents = candidateSide === 'BUY' ? buyAgentsCount : candidateSide === 'SELL' ? sellAgentsCount : 0;
    const alignMult = alignedAgents >= 4 ? 1.08 : alignedAgents === 3 ? 0.98 : alignedAgents === 2 ? 0.88 : 1.0;
    const softCapPenalty = candidateSide !== 'HOLD' ? confluence.caps.length * 4 : 0;
    const rawConsensus = candidateSide !== 'HOLD'
      ? Math.round(activeWeightedConf * alignMult - softCapPenalty)
      : Math.round(activeWeightedConf);

    let consensusScore = Math.max(0, Math.min(100, rawConsensus));
    if (vetoReasons.length > 0) consensusScore = Math.min(consensusScore, 39);

    const minConf = this.settings.minSetupConfidence ?? 65;
    const criticApproved =
      candidateSide !== 'HOLD' &&
      vetoReasons.length === 0 &&
      consensusScore >= minConf;

    const criticReason = criticApproved
      ? `APPROVED ${candidateSide} (${buyAgentsCount || sellAgentsCount}/4 agents aligned, R:R 1:${(Math.abs(tp - current.close) / riskDist).toFixed(2)})`
      : vetoReasons[0] || `Waiting for >=2 aligned agents & score >= ${minConf} (got ${consensusScore})`;

    const agent5: CouncilAgentVote = {
      agent: 'Risk Critic',
      role: 'Devil\'s Advocate & Capital Allocator',
      vote: criticApproved ? candidateSide : 'HOLD',
      confidence: criticApproved ? consensusScore : 35,
      weight: 0.20,
      reason: criticReason,
      veto: vetoReasons.length > 0
    };

    const votes = [agent1, agent2, agent3, agent4, agent5];
    const finalAction: SignalType = criticApproved ? candidateSide : 'HOLD';

    const verdict: CouncilDecision['verdict'] =
      vetoReasons.length > 0 || consensusScore < 40
        ? 'DANGER'
        : confluence.caps.length > 0 || consensusScore < 60
          ? 'RISKY'
          : consensusScore >= 80
            ? 'CLEAN'
            : 'OK';

    const alignedCount = finalAction === 'BUY' ? buyAgentsCount : finalAction === 'SELL' ? sellAgentsCount : 0;
    const riskMultiplier = !criticApproved
      ? 0
      : verdict === 'CLEAN' && alignedCount >= 3
        ? 1.35
        : consensusScore >= 75
          ? 1.1
          : 0.8;

    const mergedDiag: SetupDiagnostics | undefined = diag
      ? {
          ...diag,
          setupName: 'Multi-Agent Quant Council (5 Agents · 6 Models)',
          score: consensusScore,
          verdict,
          redFlags: vetoReasons,
          caps: confluence.caps,
          councilVotes: votes,
          suggestedRiskMultiplier: riskMultiplier,
          entryQuality: verdict === 'CLEAN' ? 'A+ ENTRY' : verdict === 'OK' ? 'HIGH' : verdict === 'RISKY' ? 'WATCH' : 'WAIT',
          isGreatEntry: criticApproved && consensusScore >= 78,
          suggestedEntry: Number(current.close.toFixed(4)),
          suggestedStopLoss: Number(sl.toFixed(4)),
          suggestedTakeProfit: Number(tp.toFixed(4))
        }
      : undefined;

    const summary = criticApproved
      ? `Council ${finalAction} [${verdict} ${consensusScore}/100 | ${alignedCount}/4 Agents | ${riskMultiplier}x size]`
      : `Council HOLD [${verdict} ${consensusScore}/100]: ${criticReason}`;

    const signal: TradeSignal = criticApproved
      ? {
          type: finalAction,
          price: current.close,
          timestamp: current.timestamp,
          reason: summary,
          stopLoss: sl,
          takeProfit: tp,
          diagnostics: mergedDiag
        }
      : {
          type: 'HOLD',
          price: current.close,
          timestamp: current.timestamp,
          reason: summary,
          diagnostics: mergedDiag
        };

    return {
      symbol,
      action: finalAction,
      consensusScore,
      verdict,
      riskMultiplier,
      regime,
      votes,
      vetoReasons,
      modelBreakdown: modelSignals.map(m => ({
        id: m.id,
        vote: m.sig.type,
        weight: m.weight,
        reason: m.sig.reason
      })),
      kalmanZScore: Number(kalman.zScore.toFixed(3)),
      kalmanFairPrice: Number(kalman.fairPrice.toFixed(4)),
      signal,
      summary
    };
  }
}

export class MultiAgentCouncilStrategy implements Strategy {
  name = 'Multi-Agent Quant Council (5 Agents · 6 Models)';
  private council: MultiAgentTradingCouncil;

  constructor(settings: Partial<StrategySettings> = {}) {
    this.council = new MultiAgentTradingCouncil(settings);
  }

  analyze(candles: Candle[]): TradeSignal {
    return this.council.evaluate(candles).signal;
  }

  analyzeWithContext(
    candles: Candle[],
    symbol: string,
    mtf?: MtfContext | null,
    newsSnapshot?: MacroNewsSnapshot | null,
    enforceSessionHours = false
  ): CouncilDecision {
    return this.council.evaluate(candles, symbol, mtf, newsSnapshot, enforceSessionHours);
  }
}
