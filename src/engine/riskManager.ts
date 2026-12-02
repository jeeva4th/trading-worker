import { Position, RiskStateSnapshot } from '../types';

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
  maxConsecutiveLosses: number;     // Default: 3
  dailyProfitTargetPercent: number; // Default: 6.0% (0 disables)
  maxOpenPositions: number;         // Default: 1
  lossCooldownMinutes: number;      // Default: 30
  minRiskRewardRatio: number;       // Default: 2.0 (1:2)
  maxPortfolioHeatPercent: number;  // Default: 2.0% max total open risk
  maxPositionAllocationPercent: number; // Cap single-trade capital allocation (default 25%)
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  riskPerTradePercent: 0.5,
  maxDailyLossPercent: 2.0,
  maxWeeklyLossPercent: 5.0,
  maxDailyTrades: 12,
  maxConsecutiveLosses: 3,
  dailyProfitTargetPercent: 6.0,
  maxOpenPositions: 1,
  lossCooldownMinutes: 30,
  minRiskRewardRatio: 2.0,
  maxPortfolioHeatPercent: 2.0,
  maxPositionAllocationPercent: 25.0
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
  private config: RiskConfig;
  private state: {
    dayKey: string;
    weekKey: string;
    dailyStartEquity: number;
    weeklyStartEquity: number;
    dailyTradesCount: number;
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
    this.config = { ...DEFAULT_RISK_CONFIG, ...config };
    this.state = {
      dayKey: savedState?.dayKey || getUtcDayKey(now),
      weekKey: getUtcWeekKey(now),
      dailyStartEquity: savedState?.dailyStartEquity && savedState.dailyStartEquity > 0 ? savedState.dailyStartEquity : initialEquity,
      weeklyStartEquity: savedState?.dailyStartEquity && savedState.dailyStartEquity > 0 ? savedState.dailyStartEquity : initialEquity,
      dailyTradesCount: savedState?.dailyTradesCount ?? 0,
      consecutiveLosses: savedState?.consecutiveLosses ?? 0,
      lastLossAt: savedState?.lastLossAt ?? null,
      cooldownUntil: savedState?.cooldownUntil ?? null,
      dailyProfitTargetHit: Boolean(savedState?.dailyProfitTargetHit),
      dailyLossLimitHit: Boolean(savedState?.dailyLossLimitHit),
      weeklyLossLimitHit: false,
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
    this.config = {
      ...this.config,
      ...partial,
      riskPerTradePercent: Math.min(5, Math.max(0.1, Number(partial.riskPerTradePercent ?? this.config.riskPerTradePercent))),
      maxDailyLossPercent: Math.min(20, Math.max(0.5, Number(partial.maxDailyLossPercent ?? this.config.maxDailyLossPercent))),
      maxDailyTrades: Math.min(5000, Math.max(1, Number(partial.maxDailyTrades ?? this.config.maxDailyTrades))),
      maxConsecutiveLosses: Math.min(15, Math.max(1, Number(partial.maxConsecutiveLosses ?? this.config.maxConsecutiveLosses))),
      dailyProfitTargetPercent: Math.min(50, Math.max(0, Number(partial.dailyProfitTargetPercent ?? this.config.dailyProfitTargetPercent))),
      maxOpenPositions: Math.min(15, Math.max(1, Number(partial.maxOpenPositions ?? this.config.maxOpenPositions))),
      lossCooldownMinutes: Math.min(1440, Math.max(0, Number(partial.lossCooldownMinutes ?? this.config.lossCooldownMinutes))),
      minRiskRewardRatio: Math.min(10, Math.max(1.0, Number(partial.minRiskRewardRatio ?? this.config.minRiskRewardRatio))),
      maxPortfolioHeatPercent: Math.min(20, Math.max(0.5, Number(partial.maxPortfolioHeatPercent ?? this.config.maxPortfolioHeatPercent))),
      maxPositionAllocationPercent: Math.min(95, Math.max(5, Number(partial.maxPositionAllocationPercent ?? this.config.maxPositionAllocationPercent)))
    };
    return this.getConfig();
  }

  rollDayIfNeeded(currentEquity: number, now = Date.now()): boolean {
    const today = getUtcDayKey(now);
    const thisWeek = getUtcWeekKey(now);
    let rolled = false;
    if (thisWeek !== this.state.weekKey) {
      this.state.weekKey = thisWeek;
      this.state.weeklyStartEquity = Math.max(1, currentEquity);
      this.state.weeklyLossLimitHit = false;
      rolled = true;
    }
    if (today !== this.state.dayKey) {
      this.state.dayKey = today;
      this.state.dailyStartEquity = Math.max(1, currentEquity);
      this.state.dailyTradesCount = 0;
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
    if (this.state.consecutiveLosses >= this.config.maxConsecutiveLosses) {
      if (this.state.cooldownUntil && now < this.state.cooldownUntil) {
        const minsLeft = Math.ceil((this.state.cooldownUntil - now) / 60000);
        reasons.push(`Max consecutive losses (${this.config.maxConsecutiveLosses}) hit — cooldown (${minsLeft}m left)`);
      } else if (!this.state.cooldownUntil) {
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

    // Correlation Guard: limit same-direction stacking in correlated asset buckets (max 2 per bucket)
    const bucket = getCorrelationBucket(params.symbol);
    const sameBucketSameSide = params.openPositions.filter(
      p => getCorrelationBucket(p.symbol) === bucket && (p.side || 'LONG') === params.side
    ).length;
    if (sameBucketSameSide >= 2) {
      reasons.push(`Correlation Guard: already holding ${sameBucketSameSide} ${params.side} positions in ${bucket}`);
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
        rr = risk > 0 ? reward / risk : 0;
        if (rr + 1e-4 < this.config.minRiskRewardRatio) {
          reasons.push(`Risk-to-reward 1:${rr.toFixed(2)} below minimum 1:${this.config.minRiskRewardRatio.toFixed(2)}`);
        }

        // Cost-to-Risk Guard: reject ultra-tight stops where round-trip transaction costs exceed 42% of stop risk
        const feeBps = params.feeBps ?? 4;
        const slipBps = params.slippageBps ?? 2;
        const spreadBps = params.spreadBps ?? 1;
        const roundTripCostFrac = (feeBps * 2 + slipBps * 2 + spreadBps) / 10000;
        const stopDistFrac = params.entryPrice > 0 ? risk / params.entryPrice : 0;
        if (stopDistFrac > 0 && roundTripCostFrac / stopDistFrac > 0.42) {
          reasons.push(
            `Fee/slippage trap: round-trip cost (${(roundTripCostFrac * 100).toFixed(2)}%) exceeds 42% of stop distance (${(stopDistFrac * 100).toFixed(2)}%)`
          );
        }
      }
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

    const convMult = params.convictionMultiplier && params.convictionMultiplier > 0
      ? Math.min(1.35, Math.max(0.5, params.convictionMultiplier))
      : 1.0;
    const corrScale = 1 - Math.min(0.5, Math.max(0, params.correlationPenalty ?? 0));
    const volScale = params.atrPercentile && params.atrPercentile >= 85 ? 0.75 : 1.0;
    // Anti-martingale: never increase size after consecutive losses
    const lossScale = this.state.consecutiveLosses >= 2 ? 0.75 : 1.0;

    const scaledRiskPct = this.config.riskPerTradePercent * convMult * corrScale * volScale * lossScale;
    const effectiveRiskPct = Math.min(scaledRiskPct, remainingHeatPct);
    const cappedByHeat = effectiveRiskPct < this.config.riskPerTradePercent;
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

  recordTradeOpened(currentEquity: number, now = Date.now()): void {
    this.rollDayIfNeeded(currentEquity, now);
    this.state.dailyTradesCount += 1;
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
    this.state.dailyProfitTargetHit = false;
    this.state.consecutiveLosses = 0;
    this.state.cooldownUntil = null;
    this.state.dailyStartEquity = Math.max(1, currentEquity);
    this.state.dayKey = getUtcDayKey(now);
  }

  getSnapshot(currentEquity: number, openPositions: Position[], now = Date.now()): RiskStateSnapshot {
    this.evaluateDailyLimits(currentEquity, now);
    const base = Math.max(1, this.state.dailyStartEquity);
    const dailyPnl = currentEquity - base;
    const dailyPnlPercent = (dailyPnl / base) * 100;
    return {
      dayKey: this.state.dayKey,
      dailyStartEquity: Number(this.state.dailyStartEquity.toFixed(2)),
      dailyPnl: Number(dailyPnl.toFixed(2)),
      dailyPnlPercent: Number(dailyPnlPercent.toFixed(2)),
      dailyTradesCount: this.state.dailyTradesCount,
      consecutiveLosses: this.state.consecutiveLosses,
      lastLossAt: this.state.lastLossAt,
      cooldownUntil: this.state.cooldownUntil,
      dailyProfitTargetHit: this.state.dailyProfitTargetHit,
      dailyLossLimitHit: this.state.dailyLossLimitHit,
      emergencyShutdown: this.state.emergencyShutdown,
      killSwitchReason: this.state.killSwitchReason,
      portfolioHeatPercent: Number(this.computePortfolioHeatPercent(openPositions, currentEquity).toFixed(2))
    };
  }
}
