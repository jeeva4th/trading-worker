import { SharedMarketContext } from '../intelligence/marketContext';
import { NewsIntelligenceReport } from '../news/newsIntelligence';
import { StrategySettings } from '../types';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from './costModel';
import { MAX_COST_TO_RISK } from './entryValidation';

export type StrategyFamilyId =
  | 'TREND_FOLLOWING'
  | 'TREND_PULLBACK'
  | 'LIQUIDITY_SWEEP'
  | 'BREAKOUT_RETEST'
  | 'MOMENTUM_CONTINUATION'
  | 'MEAN_REVERSION'
  | 'VOLATILITY_EXPANSION'
  | 'VWAP_REVERSAL'
  | 'OPENING_RANGE_BREAKOUT'
  | 'SR_REACTION';

export interface RankedOpportunity {
  id: string;
  symbol: string;
  family: StrategyFamilyId;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskRewardRatio: number;
  confidenceScore: number; // 0-100 deterministic quality score
  estimatedWinProb: number; // 0.30-0.72 heuristic estimate (explicitly uncalibrated)
  expectedValueR: number;   // (p * RR) - (1 - p) - costR
  rankScore: number;        // Composite ranking score
  regimeFit: 'OPTIMAL' | 'GOOD' | 'NEUTRAL';
  supportingReasons: string[];
  opposingReasons: string[];
  passed: boolean;
}

/**
 * Evaluates 10 independent strategy families on SharedMarketContext and ranks
 * valid setups by Expected Value (R), Risk-to-Reward, Regime Fit, and Cost Efficiency.
 * Solves missed-opportunity bottlenecks without lowering quality to random trades.
 */
export class OpportunityRankingEngine {
  static evaluateAllFamilies(params: {
    symbol: string;
    ctx: SharedMarketContext;
    settings: StrategySettings;
    newsReport?: NewsIntelligenceReport | null;
    correlationPenalty?: number;
    learningAdjustment?: number;
  }): RankedOpportunity[] {
    const { symbol, ctx, settings, newsReport, correlationPenalty = 0, learningAdjustment = 0 } = params;
    const { current, prev, ema9, ema20, ema50, ema200, vwap, vwapUpper, vwapLower, rsi, macd, prevMacd, atr, adx, rvol, hasVolFeed, structure, sweeps, sr, activeBullFvg, activeBearFvg, candlestick, regime } = ctx;

    const roundTripCostFrac = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, settings));
    // Floor must match the entry/grading gate (MAX_COST_TO_RISK): a 0.20 floor
    // generated stops the 0.15 gate always rejected as fee traps.
    const minCostSafeStop = current.close * (roundTripCostFrac / (MAX_COST_TO_RISK * 0.99));
    const baseStop = Math.max(atr * 1.6, minCostSafeStop);
    const minRr = Math.max(1.5, settings.minRiskRewardRatio ?? 2.0);
    const macdHist = macd?.histogram ?? 0;
    const prevMacdHist = prevMacd?.histogram ?? 0;
    const volOk = !hasVolFeed || rvol >= 0.65;
    const volStrong = !hasVolFeed || rvol >= 1.15;
    const notOverextended = Math.abs(current.close - ema20) <= atr * 1.8;
    const barRange = Math.max(1e-8, current.high - current.low);
    const bullBar = current.close > current.open;
    const bearBar = current.close < current.open;

    const candidates: Array<{
      family: StrategyFamilyId;
      side: 'BUY' | 'SELL';
      triggered: boolean;
      targetRr: number;
      slDist: number;
      confidence: number;
      winProb: number;
      regimeFit: RankedOpportunity['regimeFit'];
      support: string[];
      oppose: string[];
    }> = [];

    const add = (
      family: StrategyFamilyId,
      side: 'BUY' | 'SELL',
      triggered: boolean,
      targetRr: number,
      slDist: number,
      confidence: number,
      winProb: number,
      regimeFit: RankedOpportunity['regimeFit'],
      support: string[],
      oppose: string[] = []
    ) => {
      if (!triggered) return;
      candidates.push({ family, side, triggered, targetRr: Math.max(minRr, targetRr), slDist: Math.max(baseStop, slDist), confidence, winProb, regimeFit, support, oppose });
    };

    const bullTrend = ema9 > ema20 && ema20 > ema50 && (ema200 === null || current.close >= ema200 * 0.995);
    const bearTrend = ema9 < ema20 && ema20 < ema50 && (ema200 === null || current.close <= ema200 * 1.005);
    const isTrending = regime.detailedRegime === 'STRONG_BULL_TREND' || regime.detailedRegime === 'STRONG_BEAR_TREND';

    // 1. TREND FOLLOWING
    add('TREND_FOLLOWING', 'BUY',
      bullTrend && adx >= 21 && current.close > vwap && bullBar && macdHist > prevMacdHist && rsi >= 45 && rsi <= 69 && volOk && notOverextended,
      2.5, atr * 2.0, 74, 0.50, isTrending ? 'OPTIMAL' : 'GOOD',
      ['EMA 9>20>50 aligned', `ADX ${adx.toFixed(1)}`, 'Above VWAP + MACD rising'],
      rsi > 66 ? ['RSI approaching 70'] : []
    );
    add('TREND_FOLLOWING', 'SELL',
      bearTrend && adx >= 21 && current.close < vwap && bearBar && macdHist < prevMacdHist && rsi <= 55 && rsi >= 31 && volOk && notOverextended,
      2.5, atr * 2.0, 74, 0.50, isTrending ? 'OPTIMAL' : 'GOOD',
      ['EMA 9<20<50 aligned', `ADX ${adx.toFixed(1)}`, 'Below VWAP + MACD falling'],
      rsi < 34 ? ['RSI approaching 30'] : []
    );

    // 2. TREND PULLBACK (EMA20 / FVG Retest in Trend)
    add('TREND_PULLBACK', 'BUY',
      bullTrend && (current.low <= ema20 * 1.002 || Boolean(activeBullFvg)) && current.close > ema20 && bullBar && rsi >= 40 && rsi <= 64,
      2.4, atr * 1.8, 76, 0.52, isTrending ? 'OPTIMAL' : 'GOOD',
      ['EMA20/FVG pullback reclaim in bull trend', `RSI ${rsi.toFixed(1)} reset`]
    );
    add('TREND_PULLBACK', 'SELL',
      bearTrend && (current.high >= ema20 * 0.998 || Boolean(activeBearFvg)) && current.close < ema20 && bearBar && rsi <= 60 && rsi >= 36,
      2.4, atr * 1.8, 76, 0.52, isTrending ? 'OPTIMAL' : 'GOOD',
      ['EMA20/FVG pullback rejection in bear trend', `RSI ${rsi.toFixed(1)} reset`]
    );

    // 3. LIQUIDITY SWEEP
    add('LIQUIDITY_SWEEP', 'BUY',
      sweeps.bullishReactionConfirmed && rsi < 68 && !sweeps.falseBreakoutUp,
      2.3, atr * 1.8, 80, 0.54, regime.detailedRegime === 'REVERSAL' || regime.detailedRegime === 'SIDEWAYS' ? 'OPTIMAL' : 'GOOD',
      [`Confirmed ${sweeps.sweptLevelLabel || 'SSL'} sweep + reaction`]
    );
    add('LIQUIDITY_SWEEP', 'SELL',
      sweeps.bearishReactionConfirmed && rsi > 32 && !sweeps.falseBreakoutDown,
      2.3, atr * 1.8, 80, 0.54, regime.detailedRegime === 'REVERSAL' || regime.detailedRegime === 'SIDEWAYS' ? 'OPTIMAL' : 'GOOD',
      [`Confirmed ${sweeps.sweptLevelLabel || 'BSL'} sweep + reaction`]
    );

    // 4. BREAKOUT & RETEST
    add('BREAKOUT_RETEST', 'BUY',
      (structure.event === 'BOS_BULL' || structure.event === 'CHOCH_BULL') && volStrong && current.close > vwap && notOverextended,
      2.4, atr * 1.9, 75, 0.49, regime.detailedRegime === 'BREAKOUT' ? 'OPTIMAL' : 'GOOD',
      [`${structure.event} on ${rvol.toFixed(2)}x RVOL`, 'Above VWAP']
    );
    add('BREAKOUT_RETEST', 'SELL',
      (structure.event === 'BOS_BEAR' || structure.event === 'CHOCH_BEAR') && volStrong && current.close < vwap && notOverextended,
      2.4, atr * 1.9, 75, 0.49, regime.detailedRegime === 'BREAKOUT' ? 'OPTIMAL' : 'GOOD',
      [`${structure.event} on ${rvol.toFixed(2)}x RVOL`, 'Below VWAP']
    );

    // 5. MOMENTUM TRADING
    add('MOMENTUM_CONTINUATION', 'BUY',
      volStrong && notOverextended && (current.close - current.open) / barRange >= 0.55 && current.close > prev.high && ema9 > ema20 && rsi >= 52 && rsi <= 68,
      2.0, atr * 1.9, 70, 0.48, isTrending || regime.detailedRegime === 'BREAKOUT' ? 'OPTIMAL' : 'NEUTRAL',
      [`Strong bullish displacement (${rvol.toFixed(2)}x RVOL)`, 'Broke prior bar high']
    );
    add('MOMENTUM_CONTINUATION', 'SELL',
      volStrong && notOverextended && (current.open - current.close) / barRange >= 0.55 && current.close < prev.low && ema9 < ema20 && rsi <= 48 && rsi >= 32,
      2.0, atr * 1.9, 70, 0.48, isTrending || regime.detailedRegime === 'BREAKOUT' ? 'OPTIMAL' : 'NEUTRAL',
      [`Strong bearish displacement (${rvol.toFixed(2)}x RVOL)`, 'Broke prior bar low']
    );

    // 6. MEAN REVERSION (Sideways / Range)
    add('MEAN_REVERSION', 'BUY',
      regime.detailedRegime === 'SIDEWAYS' && current.low <= vwapLower && current.close > vwapLower && rsi < 42 && (candlestick.bias === 'BULLISH' || bullBar),
      2.0, atr * 1.7, 72, 0.53, regime.detailedRegime === 'SIDEWAYS' ? 'OPTIMAL' : 'NEUTRAL',
      ['Sideways lower VWAP band bounce', `RSI ${rsi.toFixed(1)} oversold`]
    );
    add('MEAN_REVERSION', 'SELL',
      regime.detailedRegime === 'SIDEWAYS' && current.high >= vwapUpper && current.close < vwapUpper && rsi > 58 && (candlestick.bias === 'BEARISH' || bearBar),
      2.0, atr * 1.7, 72, 0.53, regime.detailedRegime === 'SIDEWAYS' ? 'OPTIMAL' : 'NEUTRAL',
      ['Sideways upper VWAP band rejection', `RSI ${rsi.toFixed(1)} overbought`]
    );

    // 7. VOLATILITY EXPANSION
    add('VOLATILITY_EXPANSION', 'BUY',
      regime.detailedRegime === 'BREAKOUT' && regime.atrPercentile >= 55 && bullBar && current.close > vwap && volStrong && notOverextended,
      2.3, atr * 2.1, 71, 0.48, 'OPTIMAL',
      [`Volatility expansion (${regime.atrPercentile}th pct)`, `RVOL ${rvol.toFixed(2)}x`]
    );
    add('VOLATILITY_EXPANSION', 'SELL',
      regime.detailedRegime === 'BREAKOUT' && regime.atrPercentile >= 55 && bearBar && current.close < vwap && volStrong && notOverextended,
      2.3, atr * 2.1, 71, 0.48, 'OPTIMAL',
      [`Volatility expansion (${regime.atrPercentile}th pct)`, `RVOL ${rvol.toFixed(2)}x`]
    );

    // 8. VWAP REVERSAL
    add('VWAP_REVERSAL', 'BUY',
      prev.close < ctx.prevVwap && current.close > vwap && bullBar && macdHist > prevMacdHist && volOk,
      2.1, atr * 1.8, 70, 0.50, 'GOOD',
      ['Fresh Session VWAP reclaim', 'MACD histogram rising']
    );
    add('VWAP_REVERSAL', 'SELL',
      prev.close > ctx.prevVwap && current.close < vwap && bearBar && macdHist < prevMacdHist && volOk,
      2.1, atr * 1.8, 70, 0.50, 'GOOD',
      ['Fresh Session VWAP breakdown', 'MACD histogram falling']
    );

    // 9. OPENING RANGE BREAKOUT (ORB)
    const isOrbSession = regime.session === 'NSE_ACTIVE' || regime.session === 'BSE_ACTIVE' || regime.session === 'LONDON' || regime.session === 'LDN_NY_OVERLAP' || regime.session === 'NEW_YORK';
    add('OPENING_RANGE_BREAKOUT', 'BUY',
      isOrbSession && volStrong && current.close > sweeps.buySideLiquidity && bullBar && notOverextended,
      2.2, atr * 1.9, 71, 0.49, 'GOOD',
      [`Active ${regime.session} breakout above range high`, `RVOL ${rvol.toFixed(2)}x`]
    );
    add('OPENING_RANGE_BREAKOUT', 'SELL',
      isOrbSession && volStrong && current.close < sweeps.sellSideLiquidity && bearBar && notOverextended,
      2.2, atr * 1.9, 71, 0.49, 'GOOD',
      [`Active ${regime.session} breakdown below range low`, `RVOL ${rvol.toFixed(2)}x`]
    );

    // 10. SUPPORT & RESISTANCE REACTION
    const nearSup = sr.supportLevels.some(lvl => current.low <= lvl * 1.003 && current.close > lvl);
    const nearRes = sr.resistanceLevels.some(lvl => current.high >= lvl * 0.997 && current.close < lvl);
    add('SR_REACTION', 'BUY',
      nearSup && (candlestick.bias === 'BULLISH' || bullBar) && rsi < 62 && volOk,
      2.1, atr * 1.7, 69, 0.50, 'GOOD',
      ['Key Support cluster bounce', candlestick.pattern !== 'NONE' ? candlestick.pattern : 'Bullish close']
    );
    add('SR_REACTION', 'SELL',
      nearRes && (candlestick.bias === 'BEARISH' || bearBar) && rsi > 38 && volOk,
      2.1, atr * 1.7, 69, 0.50, 'GOOD',
      ['Key Resistance cluster rejection', candlestick.pattern !== 'NONE' ? candlestick.pattern : 'Bearish close']
    );

    const ranked: RankedOpportunity[] = candidates.map((c, idx) => {
      const stopLoss = c.side === 'BUY' ? current.close - c.slDist : current.close + c.slDist;
      const takeProfit = c.side === 'BUY' ? current.close + c.slDist * c.targetRr : current.close - c.slDist * c.targetRr;
      const stopFrac = current.close > 0 ? c.slDist / current.close : 0.01;
      const costInR = stopFrac > 0 ? roundTripCostFrac / stopFrac : 0.1;

      const newsBonus = newsReport && newsReport.impactScore >= 30 && newsReport.confirmedByPriceAction
        ? ((newsReport.netBias === 'BULLISH' && c.side === 'BUY') || (newsReport.netBias === 'BEARISH' && c.side === 'SELL') ? 4 : -6)
        : 0;
      const corrPenaltyPts = Math.round(correlationPenalty * 14);
      const adjConfidence = Math.max(25, Math.min(96, Math.round(c.confidence + newsBonus + learningAdjustment - corrPenaltyPts)));
      const expectedValueR = Number(((c.winProb * c.targetRr) - (1 - c.winProb) - costInR).toFixed(3));
      const rankScore = Number((expectedValueR * 45 + adjConfidence * 0.55 + (c.regimeFit === 'OPTIMAL' ? 8 : 0)).toFixed(2));

      const oppose = [...c.oppose];
      if (costInR > MAX_COST_TO_RISK) oppose.push(`High cost-to-risk (${(costInR * 100).toFixed(0)}% of 1R)`);
      if (regime.recommendedStrategy === 'CAPITAL_PRESERVATION') oppose.push(`Regime ${regime.detailedRegime} favors Capital Preservation`);

      const passed = regime.tradeable && regime.recommendedStrategy !== 'CAPITAL_PRESERVATION' && costInR <= MAX_COST_TO_RISK && expectedValueR > 0.15 && adjConfidence >= (settings.minSetupConfidence ?? 65);

      return {
        id: `opp_${symbol}_${c.family}_${idx}`,
        symbol,
        family: c.family,
        side: c.side,
        entryPrice: Number(current.close.toFixed(4)),
        stopLoss: Number(stopLoss.toFixed(4)),
        takeProfit: Number(takeProfit.toFixed(4)),
        riskRewardRatio: Number(c.targetRr.toFixed(2)),
        confidenceScore: adjConfidence,
        estimatedWinProb: Number(c.winProb.toFixed(2)),
        expectedValueR,
        rankScore,
        regimeFit: c.regimeFit,
        supportingReasons: c.support,
        opposingReasons: oppose,
        passed
      };
    });

    const sorted = ranked.sort((a, b) => b.rankScore - a.rankScore);
    // One trade idea per bar: only the best family per side may pass, and if
    // both sides pass the bar is conflicted — neither may pass.
    const bestPassedBySide = new Map<string, RankedOpportunity>();
    for (const opp of sorted) {
      if (opp.passed && !bestPassedBySide.has(opp.side)) bestPassedBySide.set(opp.side, opp);
    }
    const conflicted = bestPassedBySide.has('BUY') && bestPassedBySide.has('SELL');
    for (const opp of sorted) {
      if (!opp.passed) continue;
      if (conflicted) {
        opp.passed = false;
        opp.opposingReasons.push('Opposite-side setup also passed — conflicted bar, no entry');
      } else if (bestPassedBySide.get(opp.side) !== opp) {
        opp.passed = false;
        opp.opposingReasons.push('Superseded by higher-ranked same-side family (duplicate setup)');
      }
    }
    return sorted;
  }
}
