import { Candle } from '../types';

/**
 * Fundamental Analysis Agent
 * Responsibility: Analyze fundamental factors, earnings trends, macroeconomic tilts, and 
 * intrinsic value assessments. Provides fundamental conviction scores that supplement technical signals.
 */
export interface FundamentalAgentConfig {
  lookbackBars: number;
  earningsLookbackDays: number;
  macroEmaFast: number;
  macroEmaSlow: number;
}

export interface FundamentalAgentSignal {
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  conviction: number; // 0-100 fundamental conviction
  rationale: string;
  macroTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  earningsScore: number; // 0-100 earnings quality score
  intrinsicValueUpside?: number; // Percentage upside/downside from intrinsic value
  reason: string;
}

/**
 * Analyzes fundamental factors including trend momentum and earnings quality.
 */
export class FundamentalAnalysisAgent {
  private config: FundamentalAgentConfig;

  constructor(config: Partial<FundamentalAgentConfig> = {}) {
    this.config = {
      lookbackBars: config.lookbackBars ?? 30,
      earningsLookbackDays: config.earningsLookbackDays ?? 90,
      macroEmaFast: config.macroEmaFast ?? 20,
      macroEmaSlow: config.macroEmaSlow ?? 50,
    };
  }

  /**
   * Analyze fundamental signals from price data and configured parameters.
   * In a full implementation, this would integrate with fundamental data APIs.
   */
  analyze(candles: Candle[]): FundamentalAgentSignal {
    if (candles.length < Math.max(this.config.lookbackBars, this.config.macroEmaSlow) + 5) {
      return {
        side: 'NEUTRAL',
        conviction: 0,
        rationale: 'Insufficient data for fundamental analysis',
        reason: 'Insufficient data for fundamental analysis',
        macroTrend: 'NEUTRAL',
        earningsScore: 50,
      };
    }

    const window = candles.slice(-this.config.lookbackBars);
    const macroWindow = candles.slice(-this.config.macroEmaSlow);
    
    const currentClose = window[window.length - 1].close;
    
    // Calculate macro trend using EMA
    const macroFast = this.calculateEMA(macroWindow, this.config.macroEmaFast);
    const macroSlow = this.calculateEMA(macroWindow, this.config.macroEmaSlow);
    
    const fastCurrent = macroFast[macroFast.length - 1];
    const slowCurrent = macroSlow[macroSlow.length - 1];
    
    const isBullishMacro = fastCurrent > slowCurrent;
    const macroTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = isBullishMacro ? 'BULLISH' : 'BEARISH';
    
    // Earnings quality score based on recent price action consistency
    const returns: number[] = [];
    for (let i = 1; i < window.length; i++) {
      const prev = window[i - 1].close;
      const curr = window[i].close;
      if (prev > 0) returns.push((curr - prev) / prev);
    }
    
    const avgReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const returnStdev = Math.sqrt(returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length);
    
    // Earnings score: higher when returns are consistent and positive
    const positiveReturnPct = returns.filter(r => r > 0).length / returns.length;
    const consistencyScore = 1 - Math.min(1, Math.abs(avgReturn) / Math.max(1e-8, returnStdev + 1e-8));
    
    let earningsScore = Math.round((positiveReturnPct * 100 + consistencyScore * 50) / 2);
    // Ensure within 0-100
    earningsScore = Math.max(0, Math.min(100, earningsScore));
    
    // Fundamental conviction combines macro trend and earnings quality
    let conviction = 50; // Base conviction
    let side: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    let rationale = '';
    
    if (isBullishMacro && positiveReturnPct > 0.5) {
      conviction = 60 + positiveReturnPct * 30; // 60-90 range
      side = 'LONG';
      rationale = `Bullish macro trend (+${(positiveReturnPct * 100).toFixed(1)}% positive days) + ${earningsScore}% earnings quality`;
    } else if (!isBullishMacro && positiveReturnPct < 0.5) {
      conviction = 60 + (1 - positiveReturnPct) * 30; // 60-90 range for short
      side = 'SHORT';
      rationale = `Bearish macro trend + ${(1 - positiveReturnPct) * 100}% negative days | ${earningsScore}% earnings quality`;
    } else if (isBullishMacro && positiveReturnPct <= 0.5) {
      // Bullish macro but mixed earnings - cautious LONG
      conviction = 45;
      side = 'LONG';
      rationale = `Bullish macro but mixed earnings (${positiveReturnPct * 100}% positive days) | ${earningsScore}% earnings quality`;
    } else if (!isBullishMacro && positiveReturnPct > 0.5) {
      // Bearish macro but positive price action - cautious SHORT
      conviction = 45;
      side = 'SHORT';
      rationale = `Bearish macro but positive price action (${positiveReturnPct * 100}% positive days) | ${earningsScore}% earnings quality`;
    } else {
      // Opposing signals - neutral
      conviction = 30;
      side = 'NEUTRAL';
      rationale = `Opposing signals: ${macroTrend} macro, ${positiveReturnPct * 100}% positive days | ${earningsScore}% earnings quality`;
    }
    
    return {
      side,
      conviction: Math.min(conviction, 100),
      rationale,
      reason: rationale,
      macroTrend: macroTrend,
      earningsScore,
    };
  }

  /**
   * Calculate EMA series.
   */
  private calculateEMA(candles: Candle[], period: number): number[] {
    if (candles.length === 0) return [];
    
    const ema: number[] = [];
    const multiplier = 2 / (period + 1);
    
    // Start with simple average of first 'period' candles
    const start = Math.min(period, candles.length);
    let sum = 0;
    for (let i = 0; i < start; i++) {
      const typicalPrice = (candles[i].open + candles[i].high + candles[i].low + candles[i].close) / 4;
      sum += typicalPrice;
    }
    let initialEMA = sum / start;
    ema.push(initialEMA);
    
    // Calculate EMA for rest
    for (let i = start; i < candles.length; i++) {
      const typicalPrice = (candles[i].open + candles[i].high + candles[i].low + candles[i].close) / 4;
      initialEMA = typicalPrice * multiplier + initialEMA * (1 - multiplier);
      ema.push(initialEMA);
    }
    
    return ema;
  }
}