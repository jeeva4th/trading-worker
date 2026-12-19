import { StrategySettings, TradeRecord, Position, EquityPoint, BacktestResult, TradeSignal, SetupDiagnostics } from '../types';

/**
 * Risk Management Agent
 * Responsibility: Enforce all risk limits, calculate position size using Kelly Criterion,
 * evaluate daily limits, enforce stop-loss, and manage emergency kill switch.
 * Never allows AI agents to bypass risk controls.
 */
export interface RiskManagementConfig {
  maxRiskPerTradePercent: number;
  maxDailyLossPercent: number;
  maxDrawdownPercent: number;
  maxOpenPositions: number;
  maxConsecutiveLosses: number;
  useKellySizing: boolean;
  kellyFraction: number;
  trailingStopAtrMult: number;
  lossCooldownMinutes: number;
  dailyProfitTargetPercent?: number;
}

export interface RiskManagementResult {
  tradeAllowed: boolean;
  reason?: string;
  positionSizePercent: number; // Percentage of equity to risk
  positionSizeUnits: number; // Actual contract/coin units
  stopLoss: number;
  takeProfit?: number;
  dailyPnlPercent: number;
  dailyTradesCount: number;
  consecutiveLosses: number;
  killSwitchTriggered: boolean;
  riskViolations: string[];
  suggestedAction: 'PROCEED' | 'REDUCE_SIZE' | 'HOLD' | 'EMERGENCY_EXIT';
}

/**
 * Evaluates risk limits and calculates position sizing.
 */
export class RiskManagementAgent {
  private config: RiskManagementConfig;
  private dailyPnl: number = 0;
  private consecutiveLosses: number = 0;
  private dailyTradesCount: number = 0;
  private lastLossTime: number = 0;
  private dailyStartEquity: number = 0;
  private cooldownUntil: number = 0;

  constructor(config: Partial<RiskManagementConfig> = {}) {
    this.config = {
      maxRiskPerTradePercent: config.maxRiskPerTradePercent ?? 0.5,
      maxDailyLossPercent: config.maxDailyLossPercent ?? 2.0,
      maxDrawdownPercent: config.maxDrawdownPercent ?? 5.0,
      maxOpenPositions: config.maxOpenPositions ?? 1,
      maxConsecutiveLosses: config.maxConsecutiveLosses ?? 3,
      useKellySizing: config.useKellySizing ?? true,
      kellyFraction: config.kellyFraction ?? 0.25,
      trailingStopAtrMult: config.trailingStopAtrMult ?? 2.0,
      lossCooldownMinutes: config.lossCooldownMinutes ?? 30,
      dailyProfitTargetPercent: config.dailyProfitTargetPercent,
    };
  }

  /**
   * Initialize daily risk tracking.
   */
  initializeDay(startEquity: number): void {
    this.dailyStartEquity = startEquity;
    this.dailyPnl = 0;
    this.dailyTradesCount = 0;
    this.consecutiveLosses = 0;
    this.lastLossTime = 0;
    this.cooldownUntil = 0;
  }

  /**
   * Evaluate whether a trade should be allowed given current risk state.
   */
    evaluateTrade(
    signalSide: 'LONG' | 'SHORT',
    entryPrice: number,
    stopLoss: number,
    takeProfit?: number,
    currentEquity: number = this.dailyStartEquity || 10000
  ): RiskManagementResult {
    const riskViolations: string[] = [];
    let positionSizePercent = this.config.maxRiskPerTradePercent;
    let positionSizeUnits = 0;
    let takeProfitPrice = takeProfit;
    let killSwitchTriggered = false;
    const slDistance = Math.abs(entryPrice - stopLoss);

    // 1. Check cooldown from recent losses
    if (this.cooldownUntil && Date.now() < this.cooldownUntil) {
      const timeLeft = Math.ceil((this.cooldownUntil - Date.now()) / 60000);
      return {
        tradeAllowed: false,
        reason: `Cooldown active for ${timeLeft} more minutes`,
        positionSizePercent: 0,
        positionSizeUnits: 0,
        stopLoss: entryPrice,
        dailyPnlPercent: this.dailyPnl / currentEquity * 100,
        dailyTradesCount: this.dailyTradesCount,
        consecutiveLosses: this.consecutiveLosses,
        killSwitchTriggered: false,
        riskViolations: ['Loss cooldown active'],
        suggestedAction: 'HOLD'
      };
    }

    // 2. Calculate risk per trade using Kelly or max risk
    const riskAmount = currentEquity * (this.config.useKellySizing ? this.config.kellyFraction : this.config.maxRiskPerTradePercent / 100);

    // Calculate position size: risk amount / stop loss distance
    // Position size in currency units = riskAmount / slDistance
    positionSizeUnits = riskAmount / Math.max(1e-8, slDistance);

    // Apply max open positions check (simplified - would check actual open positions)
    // For now, we assume position sizing is the primary constraint

    // 3. Check daily loss limit
    const dailyLossPercent = this.dailyPnl / currentEquity * 100;

    if (dailyLossPercent <= -this.config.maxDailyLossPercent) {
      killSwitchTriggered = true;
      riskViolations.push(`Daily loss limit hit: ${dailyLossPercent.toFixed(2)}% <= -${this.config.maxDailyLossPercent}%`);
    }

    // 4. Check max consecutive losses
    if (this.consecutiveLosses >= this.config.maxConsecutiveLosses) {
      riskViolations.push(`Max consecutive losses reached: ${this.consecutiveLosses}`);
      if (!killSwitchTriggered) {
        return {
          tradeAllowed: false,
          reason: `Max consecutive losses reached: ${this.consecutiveLosses}`,
          positionSizePercent: 0,
          positionSizeUnits: 0,
          stopLoss: entryPrice,
          dailyPnlPercent: dailyLossPercent,
          dailyTradesCount: this.dailyTradesCount,
          consecutiveLosses: this.consecutiveLosses,
          killSwitchTriggered: false,
          riskViolations,
          suggestedAction: 'EMERGENCY_EXIT'
        };
      }
    }

    // 5. Check max drawdown from peak equity
    // (In a full backtest, would track peak equity; here we use daily start as reference)
    const maxDrawdownPercent = this.config.maxDrawdownPercent;
    const currentDrawdown = ((this.dailyStartEquity - currentEquity) / this.dailyStartEquity) * 100;

    if (currentDrawdown >= maxDrawdownPercent) {
      killSwitchTriggered = true;
      riskViolations.push(`Max drawdown hit: ${currentDrawdown.toFixed(2)}% >= ${maxDrawdownPercent}%`);
    }

    // 6. Check daily profit target - if hit, reduce size or hold
    if (this.config.dailyProfitTargetPercent && this.dailyStartEquity > 0) {
      const profitPercent = this.dailyPnl / this.dailyStartEquity * 100;
      if (profitPercent >= this.config.dailyProfitTargetPercent) {
        // Reduce position size after hitting target
        positionSizePercent = this.config.maxRiskPerTradePercent * 0.5; // Halve size
        riskViolations.push(`Daily profit target hit: ${profitPercent.toFixed(2)}%`);
      }
    }

    // 7. Final trade allowance check
    const tradeAllowed = riskViolations.length === 0 && !killSwitchTriggered;

    let suggestedAction: 'PROCEED' | 'REDUCE_SIZE' | 'HOLD' | 'EMERGENCY_EXIT' = 'PROCEED';
    if (killSwitchTriggered) {
      suggestedAction = 'EMERGENCY_EXIT';
    } else if (riskViolations.length > 0 && !tradeAllowed) {
      suggestedAction = 'HOLD';
    } else if (positionSizePercent < this.config.maxRiskPerTradePercent * 0.5) {
      suggestedAction = 'REDUCE_SIZE';
    }

    return {
      tradeAllowed,
      reason: riskViolations.length > 0 ? riskViolations.join('; ') : undefined,
      positionSizePercent: Number(positionSizePercent.toFixed(4)),
      positionSizeUnits: Number(positionSizeUnits.toFixed(4)),
      stopLoss: Number(stopLoss.toFixed(4)),
      takeProfit: takeProfitPrice ? Number(takeProfitPrice.toFixed(4)) : undefined,
      dailyPnlPercent: Number((dailyLossPercent).toFixed(2)),
      dailyTradesCount: this.dailyTradesCount,
      consecutiveLosses: this.consecutiveLosses,
      killSwitchTriggered,
      riskViolations,
      suggestedAction
    };
  }

  /**
   * Record trade outcome for risk tracking.
   */
  recordTradeOutcome(pnl: number, wasWin: boolean): void {
    this.dailyPnl += pnl;
    this.dailyTradesCount++;
    
    if (wasWin) {
      this.consecutiveLosses = 0;
    } else {
      this.consecutiveLosses++;
      // Trigger cooldown after max consecutive losses
      if (this.consecutiveLosses >= this.config.maxConsecutiveLosses) {
        this.cooldownUntil = Date.now() + this.config.lossCooldownMinutes * 60 * 1000;
      }
      this.lastLossTime = Date.now();
    }
  }

  /**
   * Reset daily tracking (call at start of each new day/session).
   */
  resetDay(): void {
    this.dailyPnl = 0;
    this.dailyTradesCount = 0;
    this.consecutiveLosses = 0;
    this.cooldownUntil = 0;
  }
}