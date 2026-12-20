import { Position, RiskStateSnapshot } from '../types';
import { sharedBrainTelemetry } from '../intelligence/brainTelemetry';

export type RiskProfileName = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE' | 'VERY_AGGRESSIVE';

export const RISK_PROFILES: Record<RiskProfileName, { riskPerTradePercent: number; maxDailyLossPercent: number; maxPortfolioHeatPercent: number; minRiskRewardRatio: number }> = {
  CONSERVATIVE: { riskPerTradePercent: 0.25, maxDailyLossPercent: 1.5, maxPortfolioHeatPercent: 1.5, minRiskRewardRatio: 2.2 },
  BALANCED: { riskPerTradePercent: 0.5, maxDailyLossPercent: 2.0, maxPortfolioHeatPercent: 2.0, minRiskRewardRatio: 2.0 },
  AGGRESSIVE: { riskPerTradePercent: 0.75, maxDailyLossPercent: 3.0, maxPortfolioHeatPercent: 3.0, minRiskRewardRatio: 1.8 },
  VERY_AGGRESSIVE: { riskPerTradePercent: 1.0, maxDailyLossPercent: 4.0, maxPortfolioHeatPercent: 4.0, minRiskRewardRatio: 1.6 }
};

export interface RiskConfig {
  riskProfile?: RiskProfileName;
  riskPerTradePercent: number;      // Default: 0.5% (BALANCED)
  maxDailyLossPercent: number;      // Default: 2.0%
  maxWeeklyLossPercent?: number;    // Default: 5.0%
  maxDailyTrades: number;           // Default: 12
  maxDailyTradesPerSymbol?: number; // Default: 3
  maxConsecutiveLosses: number;     // Default: 2
  maxCorrelatedRiskPercent?: number; // Default: 1.0% combined risk in correlated bucket
  drawdownThrottleTriggerPercent?: number; // Default: 3.0% DD -> throttle risk to 0.25%
  drawdownThrottleRiskPercent?: number;    // Default: 0.25%
  dailyProfitTargetPercent: number; // Default: 6.0% (0 disables)
  maxOpenPositions: number;         // Default: 1
  lossCooldownMinutes: number;      // Default: 30
  minRiskRewardRatio: number;       // Default: 2.0 (1:2)
  maxPortfolioHeatPercent: number;  // Default: 2.0% max total open risk
  maxPositionAllocationPercent: number; // Cap single-trade capital allocation (default 25%)
  kellyFraction: number;            // Kelly fraction for position sizing (0-1, default 0.25)
  useKellySizing: boolean;          // Enable Kelly position sizing override
  garchLookback: number;            // Lookback period for GARCH volatility (default 252)
  garchAlpha: number;               // GARCH alpha parameter (mean reversion, default 0.1)
  garchBeta: number;                // GARCH beta parameter (persistence, default 0.85)
  garchOmega: number;               // GARCH omega (long-run variance, default 1e-6)
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  riskPerTradePercent: 0.5,
  maxDailyLossPercent: 2.0,
  maxWeeklyLossPercent: 5.0,
  maxDailyTrades: 12,
  maxDailyTradesPerSymbol: 3,
  maxConsecutiveLosses: 2,
  maxCorrelatedRiskPercent: 1.0,
  drawdownThrottleTriggerPercent: 3.0,
  drawdownThrottleRiskPercent: 0.25,
  dailyProfitTargetPercent: 6.0,
  maxOpenPositions: 1,
  lossCooldownMinutes: 30,
  minRiskRewardRatio: 2.0,
  maxPortfolioHeatPercent: 2.0,
  maxPositionAllocationPercent: 25.0,
  kellyFraction: 0.25,
  useKellySizing: false,
  garchLookback: 252,
  garchAlpha: 0.1,
  garchBeta: 0.85,
  garchOmega: 0.000001
};

export interface RiskEntryDecision {
  allowed: boolean;
  reasons: string[];
  riskRewardRatio: number;
  portfolioHeatPercent: number;
}

export interface PositionSizeResult {
  quantity: number;
  notionalUsd: number;
  riskUsd: number;
  stopDistance: number;
  cappedByCash: boolean;
  cappedByAllocation: boolean;
  cappedByHeat: boolean;
  usedKellyFraction?: number;
  kellyEdge?: number;
}

function getUtcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function getUtcWeekKey(ts: number): string {
  const d = new Date(ts);
  const utcDay = d.getUTCDay() || 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - utcDay + 1));
  return monday.toISOString().slice(0, 10);
}

function getCorrelationBucket(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.includes('XAU') || upper.includes('GOLD')) return 'GOLD';
  if (
    upper.includes('NIFTY') ||
    upper.includes('SENSEX') ||
    upper.endsWith('.NS') ||
    upper.endsWith('.BO') ||
    upper.startsWith('^')
  ) {
    return 'INDIA_INDEX';
  }
  if (/^(BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|LINK|DOT)\//.test(upper)) {
    return 'CRYPTO_MAJOR';
  }
  return upper;
}

/**
 * Enforces capital-preservation risk controls, daily loss/profit circuit breakers,
 * consecutive-loss cooldowns, portfolio heat caps, and volatility/stop-based sizing.
 */
export class RiskManager {
  /**
   * Computes a minimum Take-Profit price that achieves `minRr` NET of worst-case round-trip fees, slippage, and spread.
   */
  static computeCostAdjustedTakeProfit(
    side: 'LONG' | 'SHORT',
    entryPrice: number,
    stopLoss: number,
    minRr = 2.0,
    costRates: { feeBps?: number; slippageBps?: number; spreadBps?: number } = {}
  ): number {
    const feeBps = costRates.feeBps ?? 4;
    const slipBps = costRates.slippageBps ?? 2;
    const spreadBps = costRates.spreadBps ?? 1;
    const roundTripCostPerUnit = entryPrice * ((feeBps * 2 + slipBps * 2 + spreadBps) / 10000);
    const grossRisk = Math.abs(entryPrice - stopLoss);
    const netRisk = grossRisk + roundTripCostPerUnit * 0.5;
    const requiredGrossReward = netRisk * minRr + roundTripCostPerUnit;
    return side === 'LONG' ? entryPrice + requiredGrossReward : entryPrice - requiredGrossReward;
  }

  private config: RiskConfig;
  private state: {
    dayKey: string;
    weekKey: string;
    dailyStartEquity: number;
    weeklyStartEquity: number;
    peakEquity: number;
    dailyTradesCount: number;
    dailyTradesBySymbol: Record<string, number>;
    consecutiveLosses: number;
    lastLossAt: number | null;
    cooldownUntil: number | null;
    dailyProfitTargetHit: boolean;
    dailyLossLimitHit: boolean;
    weeklyLossLimitHit: boolean;
    emergencyShutdown: boolean;
    killSwitchReason: string | null;
  };

  constructor(
    config: Partial<RiskConfig> = {},
    initialEquity = 10000,
    savedState?: Partial<RiskStateSnapshot>,
    now = Date.now()
  ) {
    this.config = { ...DEFAULT_RISK_CONFIG };
    this.updateConfig(config);
    const safeInitial = Number.isFinite(initialEquity) && initialEquity > 0 ? initialEquity : 10000;
    this.state = {
      dayKey: savedState?.dayKey || getUtcDayKey(now),
      weekKey: savedState?.weekKey || getUtcWeekKey(now),
      dailyStartEquity: savedState?.dailyStartEquity && Number.isFinite(savedState.dailyStartEquity) && savedState.dailyStartEquity > 0 ? savedState.dailyStartEquity : safeInitial,
      weeklyStartEquity: savedState?.weeklyStartEquity && Number.isFinite(savedState.weeklyStartEquity) && savedState.weeklyStartEquity > 0
        ? savedState.weeklyStartEquity
        : (savedState?.dailyStartEquity && Number.isFinite(savedState.dailyStartEquity) && savedState.dailyStartEquity > 0 ? savedState.dailyStartEquity : safeInitial),
      peakEquity: Math.max(safeInitial, Number.isFinite(savedState?.peakEquity ?? 0) ? (savedState?.peakEquity ?? 0) : 0, Number.isFinite(savedState?.dailyStartEquity ?? 0) ? (savedState?.dailyStartEquity ?? safeInitial) : safeInitial),
      dailyTradesCount: Number.isFinite(savedState?.dailyTradesCount ?? 0) ? Math.max(0, savedState?.dailyTradesCount ?? 0) : 0,
      dailyTradesBySymbol: savedState?.dailyTradesBySymbol ? { ...savedState.dailyTradesBySymbol } : {},
      consecutiveLosses: Number.isFinite(savedState?.consecutiveLosses ?? 0) ? Math.max(0, savedState?.consecutiveLosses ?? 0) : 0,
      lastLossAt: savedState?.lastLossAt ?? null,
      cooldownUntil: savedState?.cooldownUntil ?? null,
      dailyProfitTargetHit: Boolean(savedState?.dailyProfitTargetHit),
      dailyLossLimitHit: Boolean(savedState?.dailyLossLimitHit),
      weeklyLossLimitHit: Boolean(savedState?.weeklyLossLimitHit),
      emergencyShutdown: Boolean(savedState?.emergencyShutdown),
      killSwitchReason: savedState?.killSwitchReason ?? null
    };
  }

  getConfig(): RiskConfig {
    return { ...this.config };
  }

  setRiskProfile(profile: RiskProfileName): RiskConfig {
    const preset = RISK_PROFILES[profile];
    if (!preset) return this.getConfig();
    return this.updateConfig({ ...preset, riskProfile: profile });
  }

  updateConfig(partial: Partial<RiskConfig>): RiskConfig {
    const clampFinite = (val: unknown, fallback: number, min: number, max: number): number => {
      const n = Number(val);
      if (!Number.isFinite(n)) return Math.min(max, Math.max(min, fallback));
      return Math.min(max, Math.max(min, n));
    };
    this.config = {
      ...this.config,
      ...partial,
      riskPerTradePercent: clampFinite(partial.riskPerTradePercent ?? this.config.riskPerTradePercent, DEFAULT_RISK_CONFIG.riskPerTradePercent, 0.1, 5),
      maxDailyLossPercent: clampFinite(partial.maxDailyLossPercent ?? this.config.maxDailyLossPercent, DEFAULT_RISK_CONFIG.maxDailyLossPercent, 0.5, 20),
      maxWeeklyLossPercent: clampFinite(partial.maxWeeklyLossPercent ?? this.config.maxWeeklyLossPercent, DEFAULT_RISK_CONFIG.maxWeeklyLossPercent ?? 5.0, 1.0, 30),
      maxDailyTrades: Math.floor(clampFinite(partial.maxDailyTrades ?? this.config.maxDailyTrades, DEFAULT_RISK_CONFIG.maxDailyTrades, 1, 50)),
      maxDailyTradesPerSymbol: Math.floor(clampFinite(partial.maxDailyTradesPerSymbol ?? this.config.maxDailyTradesPerSymbol, DEFAULT_RISK_CONFIG.maxDailyTradesPerSymbol ?? 3, 1, 20)),
      maxConsecutiveLosses: Math.floor(clampFinite(partial.maxConsecutiveLosses ?? this.config.maxConsecutiveLosses, DEFAULT_RISK_CONFIG.maxConsecutiveLosses, 1, 15)),
      dailyProfitTargetPercent: clampFinite(partial.dailyProfitTargetPercent ?? this.config.dailyProfitTargetPercent, DEFAULT_RISK_CONFIG.dailyProfitTargetPercent, 0, 50),
      maxOpenPositions: Math.floor(clampFinite(partial.maxOpenPositions ?? this.config.maxOpenPositions, DEFAULT_RISK_CONFIG.maxOpenPositions, 1, 5)),
      lossCooldownMinutes: clampFinite(partial.lossCooldownMinutes ?? this.config.lossCooldownMinutes, DEFAULT_RISK_CONFIG.lossCooldownMinutes, 0, 1440),
      minRiskRewardRatio: clampFinite(partial.minRiskRewardRatio ?? this.config.minRiskRewardRatio, DEFAULT_RISK_CONFIG.minRiskRewardRatio, 1.5, 10),
      maxPortfolioHeatPercent: clampFinite(partial.maxPortfolioHeatPercent ?? this.config.maxPortfolioHeatPercent, DEFAULT_RISK_CONFIG.maxPortfolioHeatPercent, 0.5, 20),
      maxPositionAllocationPercent: clampFinite(partial.maxPositionAllocationPercent ?? this.config.maxPositionAllocationPercent, DEFAULT_RISK_CONFIG.maxPositionAllocationPercent, 5, 95)
    };
    return this.getConfig();
  }

  rollDayIfNeeded(currentEquity: number, now = Date.now()): boolean {
    const today = getUtcDayKey(now);
    const thisWeek = getUtcWeekKey(now);
    let rolled = false;
    // Monotonic roll: a past timestamp must never reset daily/weekly circuit breakers.
    if (thisWeek > this.state.weekKey) {
      this.state.weekKey = thisWeek;
      this.state.weeklyStartEquity = Math.max(1, Number.isFinite(currentEquity) ? currentEquity : this.state.weeklyStartEquity);
      this.state.weeklyLossLimitHit = false;
      rolled = true;
    }
    if (today > this.state.dayKey) {
      this.state.dayKey = today;
      this.state.dailyStartEquity = Math.max(1, Number.isFinite(currentEquity) ? currentEquity : this.state.dailyStartEquity);
      this.state.dailyTradesCount = 0;
      this.state.dailyTradesBySymbol = {};
      this.state.dailyProfitTargetHit = false;
      this.state.dailyLossLimitHit = false;
      rolled = true;
    }
    return rolled;
  }

  computePortfolioHeatPercent(openPositions: Position[], currentEquity: number): number {
    if (currentEquity <= 0 || openPositions.length === 0) return 0;
    let totalRiskUsd = 0;
    for (const pos of openPositions) {
      const side = pos.side || 'LONG';
      if (pos.stopLoss === undefined) {
        totalRiskUsd += pos.amount * pos.entryPrice * 0.02;
        continue;
      }
      // If trailing/BE stop is already locked in profit, residual risk is 0
      const isRiskFree = side === 'LONG'
        ? pos.stopLoss >= pos.entryPrice
        : pos.stopLoss <= pos.entryPrice;
      if (isRiskFree) continue;
      const dist = Math.abs(pos.entryPrice - pos.stopLoss);
      totalRiskUsd += dist * pos.amount;
    }
    return (totalRiskUsd / currentEquity) * 100;
  }

  evaluateDailyLimits(currentEquity: number, now = Date.now()): void {
    this.rollDayIfNeeded(currentEquity, now);
    if (currentEquity > this.state.peakEquity) {
      this.state.peakEquity = currentEquity;
    }
    const base = Math.max(1, this.state.dailyStartEquity);
    const dailyPnlPct = ((currentEquity - base) / base) * 100;

    if (dailyPnlPct <= -Math.abs(this.config.maxDailyLossPercent)) {
      this.state.dailyLossLimitHit = true;
    }
    const weekBase = Math.max(1, this.state.weeklyStartEquity);
    const weeklyPnlPct = ((currentEquity - weekBase) / weekBase) * 100;
    const maxWeekly = this.config.maxWeeklyLossPercent ?? 5.0;
    if (weeklyPnlPct <= -Math.abs(maxWeekly)) {
      this.state.weeklyLossLimitHit = true;
    }
    if (this.config.dailyProfitTargetPercent > 0 && dailyPnlPct >= this.config.dailyProfitTargetPercent) {
      this.state.dailyProfitTargetHit = true;
    }
  }

  evaluateEntry(params: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    stopLoss?: number;
    takeProfit?: number;
    currentEquity: number;
    openPositions: Position[];
    feeBps?: number;
    slippageBps?: number;
    spreadBps?: number;
    now?: number;
  }): RiskEntryDecision {
    const now = params.now ?? Date.now();
    this.evaluateDailyLimits(params.currentEquity, now);

    const reasons: string[] = [];
    const heatPct = this.computePortfolioHeatPercent(params.openPositions, params.currentEquity);

    if (this.state.emergencyShutdown) {
      reasons.push(`Emergency trading shutdown active${this.state.killSwitchReason ? `: ${this.state.killSwitchReason}` : ''}`);
    }
    if (this.state.dailyLossLimitHit) {
      reasons.push(`Maximum daily loss limit (${this.config.maxDailyLossPercent}%) reached`);
    }
    if (this.state.weeklyLossLimitHit) {
      reasons.push(`Maximum weekly loss limit (${this.config.maxWeeklyLossPercent ?? 5.0}%) reached`);
    }
    if (this.state.dailyProfitTargetHit) {
      reasons.push(`Daily profit target (+${this.config.dailyProfitTargetPercent}%) reached — capital locked`);
    }
    if (this.state.dailyTradesCount >= this.config.maxDailyTrades) {
      reasons.push(`Maximum daily trades (${this.config.maxDailyTrades}) reached`);
    }
    const maxPerSym = this.config.maxDailyTradesPerSymbol ?? 3;
    const symKey = params.symbol.trim().toUpperCase();
    const symTradesToday = this.state.dailyTradesBySymbol[symKey] ?? 0;
    if (symTradesToday >= maxPerSym) {
      reasons.push(`Max daily trades per instrument (${maxPerSym}) reached for ${symKey}`);
    }
    if (!Number.isFinite(params.entryPrice) || params.entryPrice <= 0) {
      reasons.push(`Invalid entry price (${params.entryPrice})`);
    }
    if (!Number.isFinite(params.currentEquity) || params.currentEquity <= 0) {
      reasons.push(`Invalid account equity (${params.currentEquity})`);
    }
    if (this.state.consecutiveLosses >= this.config.maxConsecutiveLosses) {
      if (this.state.cooldownUntil && now < this.state.cooldownUntil) {
        const minsLeft = Math.ceil((this.state.cooldownUntil - now) / 60000);
        reasons.push(`Max consecutive losses (${this.config.maxConsecutiveLosses}) hit — cooldown (${minsLeft}m left)`);
      } else if (!this.state.cooldownUntil && this.config.lossCooldownMinutes > 0) {
        reasons.push(`Max consecutive losses (${this.config.maxConsecutiveLosses}) reached — reset or wait required`);
      }
    } else if (this.state.cooldownUntil && now < this.state.cooldownUntil) {
      const minsLeft = Math.ceil((this.state.cooldownUntil - now) / 60000);
      reasons.push(`Loss cooldown active (${minsLeft}m remaining)`);
    }

    if (params.openPositions.some(p => p.symbol === params.symbol)) {
      reasons.push(`Duplicate position prevented: already holding ${params.symbol}`);
    }
    if (params.openPositions.length >= this.config.maxOpenPositions) {
      reasons.push(`Max open positions (${this.config.maxOpenPositions}) reached`);
    }

    // Correlation Guard: limit same-direction stacking & combined risk <= 1.0% in correlated asset buckets
    const bucket = getCorrelationBucket(params.symbol);
    const sameBucketSameSidePositions = params.openPositions.filter(
      p => getCorrelationBucket(p.symbol) === bucket && (p.side || 'LONG') === params.side
    );
    if (sameBucketSameSidePositions.length >= 2) {
      reasons.push(`Correlation Guard: already holding ${sameBucketSameSidePositions.length} ${params.side} positions in ${bucket}`);
    } else if (sameBucketSameSidePositions.length >= 1 && params.currentEquity > 0) {
      const existingBucketRiskPct = this.computePortfolioHeatPercent(sameBucketSameSidePositions, params.currentEquity);
      const maxCorrRisk = this.config.maxCorrelatedRiskPercent ?? 1.0;
      const incomingRiskPct = this.getEffectiveRiskPercent(params.currentEquity);
      if (existingBucketRiskPct + incomingRiskPct > maxCorrRisk + 1e-6) {
        reasons.push(
          `Correlation Exposure Guard: ${bucket} ${params.side} combined risk (${(existingBucketRiskPct + incomingRiskPct).toFixed(2)}%) exceeds ${maxCorrRisk.toFixed(2)}% cap`
        );
      }
    }

    if (heatPct >= this.config.maxPortfolioHeatPercent) {
      reasons.push(`Portfolio risk heat (${heatPct.toFixed(2)}%) at cap (${this.config.maxPortfolioHeatPercent}%)`);
    }

    let rr = 0;
    if (params.stopLoss === undefined || params.takeProfit === undefined) {
      reasons.push('Stop-loss and take-profit are required for risk validation');
    } else {
      const validSlDirection = params.side === 'LONG'
        ? params.stopLoss < params.entryPrice
        : params.stopLoss > params.entryPrice;
      const validTpDirection = params.side === 'LONG'
        ? params.takeProfit > params.entryPrice
        : params.takeProfit < params.entryPrice;

      if (!validSlDirection || !validTpDirection) {
        reasons.push(`Invalid SL/TP placement for ${params.side} @ ${params.entryPrice.toFixed(4)}`);
      } else {
        const risk = Math.abs(params.entryPrice - params.stopLoss);
        const reward = Math.abs(params.takeProfit - params.entryPrice);
        const feeBps = params.feeBps ?? 4;
        const slipBps = params.slippageBps ?? 2;
        const spreadBps = params.spreadBps ?? 1;
        const roundTripCostFrac = (feeBps * 2 + slipBps * 2 + spreadBps) / 10000;
        const roundTripCostPerUnit = params.entryPrice * roundTripCostFrac;

        // Net-of-cost R:R: deduct worst-case round-trip fees/slippage/spread from reward
        const netReward = Math.max(0, reward - roundTripCostPerUnit);
        const netRisk = risk + roundTripCostPerUnit * 0.5;
        const grossRr = risk > 0 ? reward / risk : 0;
        const netRr = netRisk > 0 ? netReward / netRisk : 0;
        rr = netRr;

        if (grossRr + 1e-4 < this.config.minRiskRewardRatio) {
          reasons.push(`Risk-to-reward 1:${grossRr.toFixed(2)} below minimum 1:${this.config.minRiskRewardRatio.toFixed(2)}`);
        } else if (netRr + 1e-4 < this.config.minRiskRewardRatio * 0.88) {
          reasons.push(`Net-of-cost R:R 1:${netRr.toFixed(2)} below fee-adjusted minimum 1:${(this.config.minRiskRewardRatio * 0.88).toFixed(2)}`);
        }

        // Cost-to-Risk Guard: reject ultra-tight stops where round-trip transaction costs exceed 42% of stop risk
        const stopDistFrac = params.entryPrice > 0 ? risk / params.entryPrice : 0;
        if (stopDistFrac > 0 && roundTripCostFrac / stopDistFrac > 0.42) {
          reasons.push(
            `Fee/slippage trap: round-trip cost (${(roundTripCostFrac * 100).toFixed(2)}%) exceeds 42% of stop distance (${(stopDistFrac * 100).toFixed(2)}%)`
          );
        }
      }
    }

    if (reasons.length > 0) {
      try {
        sharedBrainTelemetry.emitPulse({
          cycleId: sharedBrainTelemetry.nextCycleId(params.symbol),
          sourceNode: 'RISK_SHIELD',
          targetNode: 'EXECUTION_CORE',
          signalType: 'RISK_VETO',
          weight: 1,
          confidence: 100,
          latencyMs: 0.2,
          symbol: params.symbol,
          reason: reasons[0]
        });
      } catch {}
    }

    return {
      allowed: reasons.length === 0,
      reasons,
      riskRewardRatio: Number(rr.toFixed(2)),
      portfolioHeatPercent: Number(heatPct.toFixed(2))
    };
  }

  /**
   * Computes risk-budgeted position size strictly from account equity, risk %, and stop distance,
   * bounded by available cash, max allocation %, and remaining portfolio heat.
   */
  calculatePositionSize(params: {
    equity: number;
    availableCash: number;
    entryPrice: number;
    stopLoss: number;
    openPositions: Position[];
    feeBps?: number;
    slippageBps?: number;
    convictionMultiplier?: number;
    correlationPenalty?: number; // 0 to 0.5
    atrPercentile?: number;      // 0 to 100
  }): PositionSizeResult {
    const safePrice = Math.max(1e-12, params.entryPrice);
    const stopDistance = Math.max(safePrice * 0.001, Math.abs(safePrice - params.stopLoss));
    const currentHeatPct = this.computePortfolioHeatPercent(params.openPositions, params.equity);
    const remainingHeatPct = Math.max(0, this.config.maxPortfolioHeatPercent - currentHeatPct);

    const convMult = params.convictionMultiplier && Number.isFinite(params.convictionMultiplier) && params.convictionMultiplier > 0
      ? Math.min(1.0, Math.max(0.5, params.convictionMultiplier))
      : 1.0;
    const corrScale = 1 - Math.min(0.5, Math.max(0, params.correlationPenalty ?? 0));
    const volScale = params.atrPercentile && params.atrPercentile >= 85 ? 0.75 : 1.0;
    // Anti-martingale: never increase size after consecutive losses
    const lossScale = this.state.consecutiveLosses >= 2 ? 0.75 : 1.0;

    const baseRiskPct = this.getEffectiveRiskPercent(params.equity);
    const scaledRiskPct = baseRiskPct * convMult * corrScale * volScale * lossScale;
    const effectiveRiskPct = Math.min(scaledRiskPct, remainingHeatPct);
    const cappedByHeat = effectiveRiskPct < baseRiskPct;
    const riskUsd = Math.max(0, params.equity * (effectiveRiskPct / 100));
    let qty = stopDistance > 0 ? riskUsd / stopDistance : 0;

    // Cap by max single-position allocation % of equity
    const maxAllocUsd = params.equity * (this.config.maxPositionAllocationPercent / 100);
    let cappedByAllocation = false;
    if (qty * safePrice > maxAllocUsd) {
      qty = maxAllocUsd / safePrice;
      cappedByAllocation = true;
    }

    // Cap by available cash including fee + slippage buffer
    const costBuffer = 1 + ((params.feeBps ?? 10) + (params.slippageBps ?? 5)) / 10000;
    const maxAffordableUsd = Math.max(0, (params.availableCash * 0.98) / costBuffer);
    let cappedByCash = false;
    if (qty * safePrice > maxAffordableUsd) {
      qty = maxAffordableUsd / safePrice;
      cappedByCash = true;
    }

    qty = Math.max(0, qty);
    return {
      quantity: qty,
      notionalUsd: qty * safePrice,
      riskUsd: qty * stopDistance,
      stopDistance,
      cappedByCash,
      cappedByAllocation,
      cappedByHeat
    };
  }

  /**
   * Kelly Criterion position sizing: fraction = edge / odds
   * Uses recent win rate and average win/loss to estimate edge.
   */
  kellyPositionSize(params: {
    equity: number;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    openPositions: Position[];
    recentTrades: { pnl: number; win: boolean }[];
    atr: number;
    correlationPenalty?: number; // 0 to 0.5
    feeBps?: number;
    slippageBps?: number;
  }): PositionSizeResult {
    const safePrice = Math.max(1e-12, params.entryPrice);
    const stopDistance = Math.max(safePrice * 0.001, Math.abs(safePrice - params.stopLoss));
    const takeProfitDistance = Math.abs(params.takeProfit - params.entryPrice);
    const riskDistance = Math.max(stopDistance, 1e-8);
    const rewardDistance = Math.max(takeProfitDistance, 1e-8);
    const edge = this.estimateEdge(params.recentTrades, riskDistance, rewardDistance);
    const odds = Math.max(1e-8, rewardDistance / riskDistance);
    const fullKelly = Math.max(0, Math.min(1, edge / odds));
    const corrPenalty = Math.max(0, Math.min(0.5, params.correlationPenalty ?? 0));
    const fractionalKelly = fullKelly * Math.max(0, Math.min(1, this.config.kellyFraction)) * (1 - corrPenalty);
    const maxRiskCap = Math.max(0.001, (this.config.maxPortfolioHeatPercent || 2.0) / 100);
    const usedKellyFraction = Math.min(fractionalKelly, maxRiskCap);
    const riskUsd = Math.max(0, params.equity * usedKellyFraction);
    let qty = stopDistance > 0 ? riskUsd / stopDistance : 0;

    // Cap by max single-position allocation % of equity
    const maxAllocUsd = params.equity * (this.config.maxPositionAllocationPercent / 100);
    let cappedByAllocation = false;
    if (qty * safePrice > maxAllocUsd) {
      qty = maxAllocUsd / safePrice;
      cappedByAllocation = true;
    }

    // Cap by available cash including fee + slippage buffer
    const costBuffer = 1 + ((params.feeBps ?? 10) + (params.slippageBps ?? 5)) / 10000;
    const maxAffordableUsd = Math.max(0, (params.equity * 0.98) / costBuffer);
    let cappedByCash = false;
    if (qty * safePrice > maxAffordableUsd) {
      qty = maxAffordableUsd / safePrice;
      cappedByCash = true;
    }

    // Anti-martingale: reduce size after consecutive losses
    const lossScale = this.state.consecutiveLosses >= 2 ? 0.75 : 1.0;
    const finalQty = Math.max(0, qty * lossScale);

    return {
      quantity: finalQty,
      notionalUsd: finalQty * safePrice,
      riskUsd: finalQty * stopDistance,
      stopDistance,
      cappedByCash,
      cappedByAllocation,
      cappedByHeat: false,
      usedKellyFraction: Number((usedKellyFraction * 100).toFixed(2)),
      kellyEdge: Number((edge * 100).toFixed(2))
    };
  }

  /**
   * Estimate edge from recent trade history using win rate and payoff ratio.
   */
  private estimateEdge(trades: { pnl: number; win: boolean }[], riskDist: number, rewardDist: number): number {
    if (trades.length === 0) return 0;
    const winningTrades = trades.filter(t => t.win).length;
    const winRate = winningTrades / trades.length;
    const avgWin = trades.filter(t => t.win).reduce((sum, t) => sum + Math.abs(t.pnl), 0) / Math.max(1, winningTrades);
    const avgLoss = trades.filter(t => !t.win).reduce((sum, t) => sum + Math.abs(t.pnl), 0) / Math.max(1, trades.length - winningTrades);
    if (avgLoss === 0 || avgWin === 0) return 0;
    // Edge = (prob * payoff) - (1 - prob) where payoff = avgWin / avgLoss
    const payoffRatio = avgWin / avgLoss;
    const edge = (winRate * payoffRatio) - (1 - winRate);
    return Math.max(0, edge);
  }

  /**
   * GARCH(1,1) volatility forecast for the next period.
   * Uses historical squared returns to estimate long-run variance.
   */
  garchVolatilityForecast(returns: number[], lookback: number, alpha: number, beta: number, omega: number): number {
    if (!returns || returns.length === 0) return 0;
    const n = Math.min(returns.length, Math.max(1, lookback));
    const lastReturns = returns.slice(-n);
    const sumSquared = lastReturns.reduce((sum, r) => sum + (Number.isFinite(r) ? r * r : 0), 0);
    const varianceEst = sumSquared / n;
    if (n < 10) return Math.max(0, varianceEst);

    const persistence = alpha + beta;
    const longRunVar = persistence < 0.999 ? omega / Math.max(1e-10, 1 - persistence) : varianceEst;
    let currentVar = Math.max(0, (varianceEst + longRunVar) / 2);

    for (const r of lastReturns) {
      const safeR = Number.isFinite(r) ? r : 0;
      currentVar = omega + alpha * safeR * safeR + beta * currentVar;
    }

    return Math.max(0, Number.isFinite(currentVar) ? currentVar : varianceEst);
  }

  getEffectiveRiskPercent(currentEquity: number): number {
    const peak = Math.max(this.state.peakEquity, currentEquity, 1);
    const drawdownPct = ((peak - currentEquity) / peak) * 100;
    const ddTrigger = this.config.drawdownThrottleTriggerPercent ?? 3.0;
    const ddRisk = this.config.drawdownThrottleRiskPercent ?? 0.25;
    if (drawdownPct >= ddTrigger) {
      return Math.min(this.config.riskPerTradePercent, ddRisk);
    }
    return this.config.riskPerTradePercent;
  }

  shouldFlattenOnDailyLoss(currentEquity: number, now = Date.now()): boolean {
    this.evaluateDailyLimits(currentEquity, now);
    return this.state.dailyLossLimitHit || this.state.emergencyShutdown;
  }

  recordTradeOpened(currentEquity: number, now = Date.now(), symbol?: string): void {
    this.rollDayIfNeeded(currentEquity, now);
    this.state.dailyTradesCount += 1;
    if (symbol) {
      const symKey = symbol.trim().toUpperCase();
      this.state.dailyTradesBySymbol[symKey] = (this.state.dailyTradesBySymbol[symKey] ?? 0) + 1;
    }
  }

  recordTradeClosed(pnl: number, currentEquity: number, now = Date.now()): void {
    this.rollDayIfNeeded(currentEquity, now);
    if (pnl <= 0) {
      this.state.consecutiveLosses += 1;
      this.state.lastLossAt = now;
      if (this.state.consecutiveLosses >= this.config.maxConsecutiveLosses && this.config.lossCooldownMinutes > 0) {
        this.state.cooldownUntil = now + this.config.lossCooldownMinutes * 60 * 1000;
      }
    } else {
      this.state.consecutiveLosses = 0;
      this.state.cooldownUntil = null;
    }
    this.evaluateDailyLimits(currentEquity, now);
  }

  triggerEmergencyShutdown(reason: string): void {
    this.state.emergencyShutdown = true;
    this.state.killSwitchReason = reason;
  }

  resetCircuitBreakers(currentEquity: number, now = Date.now()): void {
    this.state.emergencyShutdown = false;
    this.state.killSwitchReason = null;
    this.state.dailyLossLimitHit = false;
    this.state.weeklyLossLimitHit = false;
    this.state.dailyProfitTargetHit = false;
    this.state.consecutiveLosses = 0;
    this.state.cooldownUntil = null;
    this.state.dailyStartEquity = Math.max(1, currentEquity);
    this.state.weeklyStartEquity = Math.max(1, currentEquity);
    this.state.dayKey = getUtcDayKey(now);
    this.state.weekKey = getUtcWeekKey(now);
    this.state.dailyTradesBySymbol = {};
  }

  getSnapshot(currentEquity: number, openPositions: Position[], now = Date.now()): RiskStateSnapshot {
    this.evaluateDailyLimits(currentEquity, now);
    const base = Math.max(1, this.state.dailyStartEquity);
    const dailyPnl = currentEquity - base;
    const dailyPnlPercent = (dailyPnl / base) * 100;
    return {
      dayKey: this.state.dayKey,
      weekKey: this.state.weekKey,
      dailyStartEquity: Number(this.state.dailyStartEquity.toFixed(2)),
      weeklyStartEquity: Number(this.state.weeklyStartEquity.toFixed(2)),
      peakEquity: Number(this.state.peakEquity.toFixed(2)),
      dailyPnl: Number(dailyPnl.toFixed(2)),
      dailyPnlPercent: Number(dailyPnlPercent.toFixed(2)),
      dailyTradesCount: this.state.dailyTradesCount,
      dailyTradesBySymbol: { ...this.state.dailyTradesBySymbol },
      consecutiveLosses: this.state.consecutiveLosses,
      lastLossAt: this.state.lastLossAt,
      cooldownUntil: this.state.cooldownUntil,
      dailyProfitTargetHit: this.state.dailyProfitTargetHit,
      dailyLossLimitHit: this.state.dailyLossLimitHit,
      weeklyLossLimitHit: this.state.weeklyLossLimitHit,
      emergencyShutdown: this.state.emergencyShutdown,
      killSwitchReason: this.state.killSwitchReason,
      portfolioHeatPercent: Number(this.computePortfolioHeatPercent(openPositions, currentEquity).toFixed(2))
    };
  }
}
