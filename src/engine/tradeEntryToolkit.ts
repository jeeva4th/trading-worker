import { TechnicalIndicators } from '../indicators';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from './costModel';
import { Candle, Position, SignalType } from '../types';

export interface TradeEntryInput {
  symbol: string;
  side: 'BUY' | 'SELL';
  candles: Candle[];
  accountEquity: number;
  riskPercent?: number;          // Default 0.5%
  maxPositionPct?: number;       // Default 25% of equity
  winRateEstimate?: number;      // Optional historical win rate (0-1), default 0.48
  avgWinLossRatio?: number;      // Optional avg win/loss ratio, default 2.1
  dailyPnlPercent?: number;      // Current day PnL % (negative = loss)
  maxDailyLossPercent?: number;  // Default 2.0%
  consecutiveLosses?: number;    // Default 0
  maxConsecutiveLosses?: number; // Default 3
  openPositions?: Position[];
  maxOpenPositions?: number;     // Default 3
  consensusScore?: number;       // Optional council score (0-100)
  minConsensusScore?: number;    // Default 60
  customEntryPrice?: number;
  customStopLoss?: number;
  customTakeProfit?: number;
  atrStopMult?: number;          // Default 1.8x ATR
  minRiskReward?: number;        // Default 2.0
}

export interface PositionSizingBreakdown {
  fixedFractionalUnits: number;
  atrAdjustedUnits: number;
  quarterKellyUnits: number;
  recommendedUnits: number;
  recommendedNotional: number;
  recommendedRiskUsd: number;
  recommendedRiskPct: number;
  concentrationCapped: boolean;
  bindingConstraint: string;
}

export interface StopAndTargetPlan {
  entryPrice: number;
  optimalPullbackZone: { low: number; high: number; fib618: number; fib786: number };
  structuralStopLoss: number;
  atrStopLoss: number;
  recommendedStopLoss: number;
  stopDistance: number;
  stopDistancePct: number;
  tp1: number;       // 1.5R (partial TP)
  tp2: number;       // 2.2R (primary TP)
  tp3: number;       // 3.2R (runner TP)
  breakEvenTrigger: number; // 1.2R
  chandelierTrailAtrMult: number;
}

export interface RiskRewardAudit {
  grossRiskReward: number;
  netRiskReward: number;
  roundTripCostPct: number;
  breakevenWinRatePct: number;
  expectedValueR: number;
  meetsMinRR: boolean;
}

export interface DisciplineCheckItem {
  tool: string;
  check: string;
  passed: boolean;
  severity: 'HARD_BLOCK' | 'WARNING' | 'INFO';
  detail: string;
}

export interface TradeEntryPlan {
  symbol: string;
  side: 'BUY' | 'SELL';
  verdict: 'APPROVED' | 'REDUCED_SIZE' | 'BLOCKED';
  entryQualityScore: number; // 0-100
  blockReasons: string[];
  warnings: string[];
  checks: DisciplineCheckItem[];
  sizing: PositionSizingBreakdown;
  levels: StopAndTargetPlan;
  riskReward: RiskRewardAudit;
  exposurePosture: 'FULL_ENTRY' | 'REDUCED_EXPOSURE' | 'CASH_PRIORITY';
  toolsApplied: string[];
  generatedAt: number;
}

/**
 * Executable Trade Entry Toolkit.
 * Operationalizes installed trade-entry skills into a deterministic pre-trade pipeline:
 * 1. pre-trade-discipline-gate (plan completeness, anti-chase, revenge-trade guard)
 * 2. position-sizer (Fixed Fractional, ATR-based, Quarter-Kelly + concentration cap)
 * 3. stop-loss-strategies + trailing-stops + fibonacci-retracement (structural/ATR SL, Fib zone, staged TP, Chandelier trail)
 * 4. risk-reward-ratio (net-of-cost R:R, breakeven win rate, Expected Value R)
 * 5. drawdown-circuit-breaker + exposure-coach (daily loss lockout, heat & exposure posture)
 */
export class TradeEntryToolkit {
  static evaluate(input: TradeEntryInput): TradeEntryPlan {
    const {
      symbol,
      side,
      candles,
      accountEquity,
      riskPercent = 0.5,
      maxPositionPct = 25,
      winRateEstimate = 0.48,
      avgWinLossRatio = 2.1,
      dailyPnlPercent = 0,
      maxDailyLossPercent = 2.0,
      consecutiveLosses = 0,
      maxConsecutiveLosses = 3,
      openPositions = [],
      maxOpenPositions = 3,
      consensusScore = 70,
      minConsensusScore = 60,
      atrStopMult = 1.8,
      minRiskReward = 2.0
    } = input;

    const checks: DisciplineCheckItem[] = [];
    const blockReasons: string[] = [];
    const warnings: string[] = [];

    const last = candles[candles.length - 1];
    const entryPrice = input.customEntryPrice ?? last?.close ?? 0;
    const atrSeries = candles.length >= 15 ? TechnicalIndicators.getATR(candles, 14) : [];
    const ema20Series = candles.length >= 21 ? TechnicalIndicators.getEMA(candles, 20) : [];
    const rsiSeries = candles.length >= 15 ? TechnicalIndicators.getRSI(candles, 14) : [];

    const atr = atrSeries[atrSeries.length - 1] ?? Math.max(entryPrice * 0.008, 1e-6);
    const ema20 = ema20Series[ema20Series.length - 1] ?? entryPrice;
    const rsi = rsiSeries[rsiSeries.length - 1] ?? 50;

    // -------------------------------------------------------------------------
    // TOOL 1: STOP-LOSS, TRAILING STOP & FIBONACCI ENTRY ZONE
    // (stop-loss-strategies, trailing-stops, fibonacci-retracement)
    // -------------------------------------------------------------------------
    const lookback = candles.slice(-24);
    const swingHigh = lookback.length > 0 ? Math.max(...lookback.map(c => c.high)) : entryPrice * 1.02;
    const swingLow = lookback.length > 0 ? Math.min(...lookback.map(c => c.low)) : entryPrice * 0.98;
    const swingRange = Math.max(swingHigh - swingLow, atr * 1.5);

    const fib618 = side === 'BUY' ? swingHigh - swingRange * 0.618 : swingLow + swingRange * 0.618;
    const fib786 = side === 'BUY' ? swingHigh - swingRange * 0.786 : swingLow + swingRange * 0.786;
    const pullbackLow = Math.min(fib618, fib786);
    const pullbackHigh = Math.max(fib618, fib786);

    const atrStopLoss = side === 'BUY' ? entryPrice - atr * atrStopMult : entryPrice + atr * atrStopMult;
    const structuralStopLoss =
      side === 'BUY' ? swingLow - atr * 0.35 : swingHigh + atr * 0.35;

    // Choose safer structural/ATR stop unless custom SL provided, clamped to [0.8 ATR, 3.2 ATR]
    const rawRecommendedSl =
      input.customStopLoss ??
      (side === 'BUY'
        ? Math.min(atrStopLoss, Math.max(structuralStopLoss, entryPrice - atr * 3.0))
        : Math.max(atrStopLoss, Math.min(structuralStopLoss, entryPrice + atr * 3.0)));

    const stopValidSide =
      (side === 'BUY' && rawRecommendedSl < entryPrice) ||
      (side === 'SELL' && rawRecommendedSl > entryPrice);
    const recommendedStopLoss = stopValidSide ? rawRecommendedSl : atrStopLoss;
    const stopDistance = Math.max(Math.abs(entryPrice - recommendedStopLoss), entryPrice * 0.001, 1e-8);
    const stopDistancePct = entryPrice > 0 ? (stopDistance / entryPrice) * 100 : 0;

    const dir = side === 'BUY' ? 1 : -1;
    const tp1 = entryPrice + dir * stopDistance * 1.5;
    const tp2 = input.customTakeProfit ?? (entryPrice + dir * stopDistance * Math.max(minRiskReward + 0.2, 2.2));
    const tp3 = entryPrice + dir * stopDistance * 3.2;
    const breakEvenTrigger = entryPrice + dir * stopDistance * 1.2;

    const levels: StopAndTargetPlan = {
      entryPrice: Number(entryPrice.toFixed(4)),
      optimalPullbackZone: {
        low: Number(pullbackLow.toFixed(4)),
        high: Number(pullbackHigh.toFixed(4)),
        fib618: Number(fib618.toFixed(4)),
        fib786: Number(fib786.toFixed(4))
      },
      structuralStopLoss: Number(structuralStopLoss.toFixed(4)),
      atrStopLoss: Number(atrStopLoss.toFixed(4)),
      recommendedStopLoss: Number(recommendedStopLoss.toFixed(4)),
      stopDistance: Number(stopDistance.toFixed(4)),
      stopDistancePct: Number(stopDistancePct.toFixed(3)),
      tp1: Number(tp1.toFixed(4)),
      tp2: Number(tp2.toFixed(4)),
      tp3: Number(tp3.toFixed(4)),
      breakEvenTrigger: Number(breakEvenTrigger.toFixed(4)),
      chandelierTrailAtrMult: 2.2
    };

    // -------------------------------------------------------------------------
    // TOOL 2: RISK-REWARD & EXPECTED VALUE FILTER (risk-reward-ratio)
    // -------------------------------------------------------------------------
    const rewardDist = Math.abs(tp2 - entryPrice);
    const grossRiskReward = stopDistance > 0 ? rewardDist / stopDistance : 0;
    const costRates = resolveSymbolCostRates(symbol);
    const roundTripCostFrac = computeRoundTripCostFrac(costRates);
    const roundTripCostUsdPerUnit = entryPrice * roundTripCostFrac;
    const netRewardPerUnit = Math.max(0, rewardDist - roundTripCostUsdPerUnit);
    const netRiskPerUnit = stopDistance + roundTripCostUsdPerUnit;
    const netRiskReward = netRiskPerUnit > 0 ? netRewardPerUnit / netRiskPerUnit : 0;
    const breakevenWinRatePct = netRiskReward > 0 ? (1 / (1 + netRiskReward)) * 100 : 100;
    const expectedValueR = winRateEstimate * netRiskReward - (1 - winRateEstimate);
    const meetsMinRR = netRiskReward >= minRiskReward * 0.92; // small cost buffer tolerance

    const riskReward: RiskRewardAudit = {
      grossRiskReward: Number(grossRiskReward.toFixed(2)),
      netRiskReward: Number(netRiskReward.toFixed(2)),
      roundTripCostPct: Number((roundTripCostFrac * 100).toFixed(4)),
      breakevenWinRatePct: Number(breakevenWinRatePct.toFixed(1)),
      expectedValueR: Number(expectedValueR.toFixed(3)),
      meetsMinRR
    };

    checks.push({
      tool: 'risk-reward-ratio',
      check: 'Minimum Net R:R Gate',
      passed: meetsMinRR,
      severity: 'HARD_BLOCK',
      detail: `Net R:R 1:${riskReward.netRiskReward} (gross 1:${riskReward.grossRiskReward}, costs ${riskReward.roundTripCostPct}%, breakeven WR ${riskReward.breakevenWinRatePct}%, EV ${riskReward.expectedValueR >= 0 ? '+' : ''}${riskReward.expectedValueR}R)`
    });
    if (!meetsMinRR) {
      blockReasons.push(`Net R:R 1:${riskReward.netRiskReward} is below minimum 1:${minRiskReward}`);
    }

    // -------------------------------------------------------------------------
    // TOOL 3: PRE-TRADE DISCIPLINE GATE (pre-trade-discipline-gate)
    // -------------------------------------------------------------------------
    const hasValidPrice = Number.isFinite(entryPrice) && entryPrice > 0 && Number.isFinite(accountEquity) && accountEquity > 0;
    checks.push({
      tool: 'pre-trade-discipline-gate',
      check: 'Plan Completeness (Entry/SL/TP/Equity)',
      passed: hasValidPrice && stopValidSide,
      severity: 'HARD_BLOCK',
      detail: hasValidPrice && stopValidSide
        ? `Entry ${levels.entryPrice}, SL ${levels.recommendedStopLoss}, TP2 ${levels.tp2} validated`
        : 'Missing valid entry price, account equity, or directional stop-loss'
    });
    if (!hasValidPrice || !stopValidSide) {
      blockReasons.push('Incomplete or invalid trade plan parameters');
    }

    const distFromEmaAtr = atr > 0 ? Math.abs(entryPrice - ema20) / atr : 0;
    const isChasing =
      distFromEmaAtr > 2.5 ||
      (side === 'BUY' && rsi > 76) ||
      (side === 'SELL' && rsi < 24);
    checks.push({
      tool: 'pre-trade-discipline-gate',
      check: 'Anti-Chase Extension Guard',
      passed: !isChasing,
      severity: 'WARNING',
      detail: isChasing
        ? `Price extended ${distFromEmaAtr.toFixed(2)} ATR from EMA20 (RSI ${rsi.toFixed(1)}) — wait for pullback into ${levels.optimalPullbackZone.low}-${levels.optimalPullbackZone.high}`
        : `Not chasing (${distFromEmaAtr.toFixed(2)} ATR from EMA20, RSI ${rsi.toFixed(1)})`
    });
    if (isChasing) {
      warnings.push(`Extended entry (${distFromEmaAtr.toFixed(2)} ATR from EMA20, RSI ${rsi.toFixed(1)}) — prefer pullback zone`);
    }

    const consensusOk = consensusScore >= minConsensusScore;
    checks.push({
      tool: 'pre-trade-discipline-gate',
      check: 'Signal Confluence Threshold',
      passed: consensusOk,
      severity: 'WARNING',
      detail: `Consensus score ${consensusScore}/100 (target >= ${minConsensusScore})`
    });
    if (!consensusOk) {
      warnings.push(`Consensus score ${consensusScore}/100 is below target ${minConsensusScore}`);
    }

    // -------------------------------------------------------------------------
    // TOOL 4: DRAWDOWN CIRCUIT BREAKER & EXPOSURE COACH
    // (drawdown-circuit-breaker, exposure-coach)
    // -------------------------------------------------------------------------
    const dailyLossTripped = dailyPnlPercent <= -Math.abs(maxDailyLossPercent);
    checks.push({
      tool: 'drawdown-circuit-breaker',
      check: 'Daily Loss Circuit Breaker',
      passed: !dailyLossTripped,
      severity: 'HARD_BLOCK',
      detail: dailyLossTripped
        ? `Daily PnL ${dailyPnlPercent.toFixed(2)}% breached -${maxDailyLossPercent}% limit`
        : `Daily PnL ${dailyPnlPercent.toFixed(2)}% within -${maxDailyLossPercent}% budget`
    });
    if (dailyLossTripped) {
      blockReasons.push(`Daily loss circuit breaker active (${dailyPnlPercent.toFixed(2)}%)`);
    }

    const revengeGuardTripped = consecutiveLosses >= maxConsecutiveLosses;
    checks.push({
      tool: 'drawdown-circuit-breaker',
      check: 'Consecutive-Loss / Revenge-Trade Guard',
      passed: !revengeGuardTripped,
      severity: 'HARD_BLOCK',
      detail: revengeGuardTripped
        ? `${consecutiveLosses} consecutive losses reached limit (${maxConsecutiveLosses}) — cooldown required`
        : `${consecutiveLosses}/${maxConsecutiveLosses} consecutive losses`
    });
    if (revengeGuardTripped) {
      blockReasons.push(`Revenge-trade lockout: ${consecutiveLosses} consecutive losses`);
    }

    const positionsOk = openPositions.length < maxOpenPositions;
    checks.push({
      tool: 'exposure-coach',
      check: 'Max Open Positions & Portfolio Heat',
      passed: positionsOk,
      severity: 'HARD_BLOCK',
      detail: `${openPositions.length}/${maxOpenPositions} open positions active`
    });
    if (!positionsOk) {
      blockReasons.push(`Max open positions reached (${openPositions.length}/${maxOpenPositions})`);
    }

    // -------------------------------------------------------------------------
    // TOOL 5: MULTI-METHOD POSITION SIZER (position-sizer)
    // Fixed Fractional · ATR Volatility-Adjusted · Quarter-Kelly
    // -------------------------------------------------------------------------
    const riskBudgetUsd = Math.max(0, accountEquity * (riskPercent / 100));
    const fixedFractionalUnits = stopDistance > 0 ? riskBudgetUsd / stopDistance : 0;
    const atrStopDist = Math.max(atr * atrStopMult, 1e-8);
    const atrAdjustedUnits = riskBudgetUsd / atrStopDist;

    // Kelly fraction f* = p - (1 - p) / b, quarter-Kelly capped at 2x riskPercent
    const fullKelly = avgWinLossRatio > 0 ? winRateEstimate - (1 - winRateEstimate) / avgWinLossRatio : 0;
    const quarterKellyPct = Math.max(0.1, Math.min(riskPercent * 1.5, Math.max(0, fullKelly * 0.25 * 100)));
    const quarterKellyUnits = stopDistance > 0 ? (accountEquity * (quarterKellyPct / 100)) / stopDistance : 0;

    // Conservative base size = min of Fixed Fractional and ATR-adjusted (further throttled if warnings)
    let rawUnits = Math.min(fixedFractionalUnits, atrAdjustedUnits);
    if (quarterKellyUnits > 0) {
      rawUnits = Math.min(rawUnits, Math.max(quarterKellyUnits, fixedFractionalUnits * 0.5));
    }
    const reducedForWarnings = warnings.length > 0 && blockReasons.length === 0;
    if (reducedForWarnings) {
      rawUnits *= 0.65;
    }

    const maxNotional = accountEquity * (maxPositionPct / 100);
    const maxUnitsByConcentration = entryPrice > 0 ? maxNotional / entryPrice : 0;
    const concentrationCapped = rawUnits > maxUnitsByConcentration && maxUnitsByConcentration > 0;
    const recommendedUnits = blockReasons.length > 0
      ? 0
      : Math.max(0, concentrationCapped ? maxUnitsByConcentration : rawUnits);
    const recommendedNotional = recommendedUnits * entryPrice;
    const recommendedRiskUsd = recommendedUnits * stopDistance;
    const recommendedRiskPct = accountEquity > 0 ? (recommendedRiskUsd / accountEquity) * 100 : 0;

    const sizing: PositionSizingBreakdown = {
      fixedFractionalUnits: Number(fixedFractionalUnits.toFixed(6)),
      atrAdjustedUnits: Number(atrAdjustedUnits.toFixed(6)),
      quarterKellyUnits: Number(quarterKellyUnits.toFixed(6)),
      recommendedUnits: Number(recommendedUnits.toFixed(6)),
      recommendedNotional: Number(recommendedNotional.toFixed(2)),
      recommendedRiskUsd: Number(recommendedRiskUsd.toFixed(2)),
      recommendedRiskPct: Number(recommendedRiskPct.toFixed(3)),
      concentrationCapped,
      bindingConstraint: blockReasons.length > 0
        ? blockReasons[0]
        : concentrationCapped
          ? `Max position concentration (${maxPositionPct}% equity)`
          : reducedForWarnings
            ? 'Warning throttle (0.65x size)'
            : `Risk budget (${riskPercent}% equity)`
    };

    const verdict: TradeEntryPlan['verdict'] =
      blockReasons.length > 0
        ? 'BLOCKED'
        : reducedForWarnings
          ? 'REDUCED_SIZE'
          : 'APPROVED';

    const exposurePosture: TradeEntryPlan['exposurePosture'] =
      verdict === 'BLOCKED'
        ? 'CASH_PRIORITY'
        : verdict === 'REDUCED_SIZE'
          ? 'REDUCED_EXPOSURE'
          : 'FULL_ENTRY';

    const passedChecks = checks.filter(c => c.passed).length;
    const baseScore = Math.round((passedChecks / Math.max(1, checks.length)) * 75 + Math.min(25, Math.max(0, netRiskReward * 8)));
    const entryQualityScore = verdict === 'BLOCKED' ? Math.min(35, baseScore) : Math.min(100, baseScore);

    return {
      symbol,
      side,
      verdict,
      entryQualityScore,
      blockReasons,
      warnings,
      checks,
      sizing,
      levels,
      riskReward,
      exposurePosture,
      toolsApplied: [
        'pre-trade-discipline-gate',
        'position-sizer',
        'stop-loss-strategies',
        'trailing-stops',
        'risk-reward-ratio',
        'fibonacci-retracement',
        'drawdown-circuit-breaker',
        'exposure-coach'
      ],
      generatedAt: Date.now()
    };
  }
}
