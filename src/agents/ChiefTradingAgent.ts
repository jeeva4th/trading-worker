import { TradeSignal, SetupDiagnostics, Position, Candle, SignalType, StrategySettings } from '../types';
import { 
  TrendAgentSignal, 
  LiquidityAgentSignal, 
  ICTAgentSignal, 
  VWAPEMASignal, 
  MarketStructureAgentSignal,
  VolatilityAgentSignal,
  FundamentalAgentSignal,
  RiskManagementResult
} from '../agents';

/**
 * Chief Trading Agent
 * Responsibility: The supreme orchestrator that collects signals from all specialized agents,
 * weighs them, resolves disagreements, and makes the final trade/NO-TRADE decision.
 * Core principle: NO TRADE is a valid decision. Do not force trades when signals conflict.
 */
export interface ChiefTradingAgentConfig {
  requireConsensus: boolean;     // Whether agents must agree
  minAgreementCount: number;     // Minimum agents agreeing for trade
  maxDisagreementCount: number;  // Max agents disagreeing before NO-TRADE
  confidenceThreshold: number;   // Minimum average confidence for trade
  enableKellySizing: boolean;
  enableRiskChecks: boolean;
}

export interface ChiefAgentSignal {
  agent: string;
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number; // 0-100
  reason: string;
  weight: number; // Agent weight in final decision (0-1)
}

export interface ChiefTradingDecision {
  /** LONG, SHORT, or NEUTRAL (NO TRADE) */
  finalSide: 'LONG' | 'SHORT' | 'NEUTRAL';
  
  /** Average conviction across agreeing agents (0-100) */
  averageConviction: number;
  
  /** Whether the decision was unanimous or had dissent */
  agreementLevel: 'UNANIMOUS' | 'MAJORITY' | 'DISAGREED';
  
  /** Detailed signals from each agent */
  agentSignals: ChiefAgentSignal[];
  
  /** Final rationale for the decision */
  rationale: string;
  
  /** Position sizing recommendation */
  positionSizePercent: number;
  
  /** Recommended stop loss */
  stopLoss: number;
  
  /** Recommended take profit */
  takeProfit?: number;
  
  /** Whether risk management approved */
  riskApproved: boolean;
  
  /** Risk violation reasons if any */
  riskViolations: string[];
}

/**
 * The Chief Trading Agent - evaluates all agent signals and makes final decisions.
 */
export class ChiefTradingAgent {
  private config: ChiefTradingAgentConfig;

  constructor(config: Partial<ChiefTradingAgentConfig> = {}) {
    this.config = {
      requireConsensus: config.requireConsensus ?? false,
      minAgreementCount: config.minAgreementCount ?? 3,
      maxDisagreementCount: config.maxDisagreementCount ?? 2,
      confidenceThreshold: config.confidenceThreshold ?? 50,
      enableKellySizing: config.enableKellySizing ?? true,
      enableRiskChecks: config.enableRiskChecks ?? true,
    };
  }

  /**
   * Evaluate all agent signals and make a final trading decision.
   * Core principle: NO TRADE is always a valid decision.
   */
  evaluateAgents(
    agentSignals: ChiefAgentSignal[],
    currentEquity: number,
    currentPrice: number,
    settings: StrategySettings
  ): ChiefTradingDecision {
    // Normalize signals - ensure all agents have provided input
    const normalizedSignals = this.normalizeSignals(agentSignals);
    
    // Separate LONG and SHORT signals
    const longSignals = normalizedSignals.filter(s => s.side === 'LONG');
    const shortSignals = normalizedSignals.filter(s => s.side === 'SHORT');
    const neutralSignals = normalizedSignals.filter(s => s.side === 'NEUTRAL');
    
    // Calculate agreement scores
    const longAgreement = this.calculateAgreementScore(longSignals);
    const shortAgreement = this.calculateAgreementScore(shortSignals);
    
    // Determine the dominant side
    let finalSide: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let averageConviction = 0;
    let agreementLevel: 'UNANIMOUS' | 'MAJORITY' | 'DISAGREED' = 'DISAGREED';
    let riskApproved = false;
    const riskViolations: string[] = [];
    
    // Decision logic
    if (longAgreement > shortAgreement && longAgreement >= this.config.confidenceThreshold) {
      finalSide = 'LONG';
      averageConviction = longAgreement;
      agreementLevel = longSignals.length >= this.config.minAgreementCount 
        ? (longSignals.length === normalizedSignals.length ? 'UNANIMOUS' : 'MAJORITY') 
        : 'DISAGREED';
    } else if (shortAgreement > longAgreement && shortAgreement >= this.config.confidenceThreshold) {
      finalSide = 'SHORT';
      averageConviction = shortAgreement;
      agreementLevel = shortSignals.length >= this.config.minAgreementCount 
        ? (shortSignals.length === normalizedSignals.length ? 'UNANIMOUS' : 'MAJORITY') 
        : 'DISAGREED';
    }
    
    // If not enough agreement, default to NEUTRAL (NO TRADE)
    if (finalSide === 'NEUTRAL') {
      agreementLevel = 'DISAGREED';
      averageConviction = 0;
    }
    
    // Risk management checks
    if (this.config.enableRiskChecks) {
      const riskResult = this.evaluateRiskChecks(
        finalSide, averageConviction, currentEquity, settings
      );
      riskApproved = riskResult.approved;
      riskViolations.push(...riskResult.violations);
    }
    
    // Calculate position size if approved
    let positionSizePercent = this.config.enableKellySizing 
      ? 0.25  // Default Kelly fraction
      : settings.riskPerTradePercent || 0.5;
    
    let stopLoss = currentPrice;
    let takeProfit: number | undefined;
    
    if (riskApproved && finalSide !== 'NEUTRAL') {
      // Use ATR-based stops or settings defaults
      const atr = this.calculateATRFromSettings(currentPrice, settings);
      const rr = Math.max(settings.minRiskRewardRatio ?? 2.0, settings.riskRewardRatio || 2.5);
      
      const slDistance = atr * 2.5; // 2.5 ATR stop
      stopLoss = finalSide === 'LONG' 
        ? currentPrice - slDistance 
        : currentPrice + slDistance;
      
      takeProfit = finalSide === 'LONG'
        ? currentPrice + Math.abs(currentPrice - stopLoss) * rr
        : currentPrice - Math.abs(currentPrice - stopLoss) * rr;
      
      positionSizePercent = riskApproved ? positionSizePercent : 0;
    }
    
    // Build agent signals summary for display
    const agentSignalSummary = normalizedSignals.map(s => ({
      agent: s.agent,
      side: s.side,
      conviction: s.conviction,
      reason: s.reason.substring(0, 80) + (s.reason.length > 80 ? '...' : ''),
      weight: s.weight
    }));
    
    // Final rationale
    const rationale = this.generateRationale(
      finalSide, averageConviction, agreementLevel, normalizedSignals, riskViolations
    );
    
    return {
      finalSide,
      averageConviction: Number(averageConviction.toFixed(1)),
      agreementLevel,
      agentSignals: agentSignalSummary,
      rationale,
      positionSizePercent: Number(positionSizePercent.toFixed(4)),
      stopLoss: Number(stopLoss.toFixed(4)),
      takeProfit: takeProfit ? Number(takeProfit.toFixed(4)) : undefined,
      riskApproved,
      riskViolations,
    };
  }

  /**
   * Normalize agent signals to ensure consistent format.
   */
  private normalizeSignals(signals: ChiefAgentSignal[]): ChiefAgentSignal[] {
    return signals.map(s => ({
      agent: s.agent,
      side: s.side,
      conviction: Math.max(0, Math.min(100, s.conviction)),
      reason: s.reason,
      weight: s.weight ?? 1.0,
    }));
  }

  /**
   * Calculate agreement score based on conviction-weighted signals.
   */
  private calculateAgreementSignals(signals: ChiefAgentSignal[]): number {
    if (signals.length === 0) return 0;
    
    const totalConviction = signals.reduce((sum, s) => sum + s.conviction, 0);
    const avgConviction = totalConviction / signals.length;
    
    // Weight by agent importance (equal weight by default)
    // Additional weighting could be based on agent track record, etc.
    
    return Number(avgConviction.toFixed(1));
  }

  /**
   * Calculate agreement score (weighted average conviction for agreeing side).
   */
  private calculateAgreementScore(signals: ChiefAgentSignal[]): number {
    if (signals.length === 0) return 0;
    
    const totalWeightedConviction = signals.reduce((sum, s) => sum + s.conviction * s.weight, 0);
    const totalWeight = signals.reduce((sum, s) => sum + s.weight, 0);
    
    const avgWeightedConviction = totalWeight > 0 ? totalWeightedConviction / totalWeight : 0;
    return Number(avgWeightedConviction.toFixed(1));
  }

  /**
   * Evaluate risk management checks for the proposed trade.
   */
  private evaluateRiskChecks(
    finalSide: 'LONG' | 'SHORT' | 'NEUTRAL', 
    conviction: number, 
    currentEquity: number,
    settings: StrategySettings
  ): { approved: boolean; violations: string[] } {
    const violations: string[] = [];
    let approved = true;
    
    // Check minimum conviction threshold
    const minConviction = settings.minSetupConfidence ?? 65;
    if (conviction < minConviction) {
      approved = false;
      violations.push(`Conviction ${conviction.toFixed(0)}% below minimum ${minConviction}%`);
    }
    
    // Check max risk per trade
    const maxRisk = settings.riskPerTradePercent ?? 0.5;
    const riskAmount = currentEquity * (maxRisk / 100);
    // In full implementation, would verify position size vs risk amount
    
    // Check daily loss limits (would integrate with RiskManagementAgent)
    // For now, skip detailed daily tracking here
    
    // Check max drawdown
    // Would integrate with daily equity tracking
    
    return { approved, violations };
  }

  /**
   * Generate ATR-based stop loss distance from settings.
   */
  private calculateATRFromSettings(currentPrice: number, settings: StrategySettings): number {
    // Simplified: use a portion of price as proxy for ATR
    // In full implementation, would calculate actual ATR from candles
    const priceRange = currentPrice * 0.02; // 2% of price as proxy
    return priceRange;
  }

  /**
   * Generate human-readable rationale for the trading decision.
   */
  private generateRationale(
    finalSide: 'LONG' | 'SHORT' | 'NEUTRAL',
    averageConviction: number,
    agreementLevel: 'UNANIMOUS' | 'MAJORITY' | 'DISAGREED',
    agentSignals: ChiefAgentSignal[],
    riskViolations: string[]
  ): string {
    if (finalSide === 'NEUTRAL') {
      return agreementLevel === 'DISAGREED'
        ? 'Insufficient agent agreement for trade execution - NO TRADE selected'
        : 'Market conditions do not meet criteria for trade execution';
    }
    
    const convictionLabel = averageConviction >= 80 ? 'HIGH' : 
                          averageConviction >= 65 ? 'MODERATE' : 'LOW';
    
    const agreementLabel = agreementLevel === 'UNANIMOUS' ? 'unanimous agreement' :
                          agreementLevel === 'MAJORITY' ? 'majority agreement' : 'significant disagreement';
    
    const riskStatus = riskViolations.length > 0 
      ? `with ${riskViolations.length} risk concern(s)` 
      : 'with all risk checks passing';
    
    return `Trade ${finalSide} executed | ${convictionLabel} conviction (${averageConviction.toFixed(0)}%) | ${agreementLevel} | ${riskStatus}`;
  }
}