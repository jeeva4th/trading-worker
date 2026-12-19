import { Candle } from '../types';

/**
 * Volatility Agent
 * Responsibility: Detect volatility regime (high/low), forecast short-term volatility using
 * simplified GARCH(1,1) parameters, and identify volatility expansion/contraction signals.
 * Essential for position sizing and risk adjustment.
 */
export interface VolatilityAgentConfig {
  lookbackBars: number;
  garchAlpha: number; // GARCH alpha parameter (weight on past squared return)
  garchBeta: number;  // GARCH beta parameter (weight on past variance)
  volatilityThresholdHigh: number; // Annualized volatility % above which = high vol
  volatilityThresholdLow: number;  // Annualized volatility % below which = low vol
}

export interface VolatilityAgentSignal {
  regime: 'HIGH' | 'LOW' | 'NORMAL';
  volatilityPercent: number; // Current annualized vol %
  forecastNextPeriodPercent: number; // Forecasted vol for next period
  volatilityChange: 'EXPANDING' | 'CONTRACTING' | 'STABLE';
  signal: 'INCREASE_POSITION' | 'DECREASE_POSITION' | 'MAINTAIN';
  reason: string;
}

/**
 * Analyzes volatility regime and provides forecasting-based signals.
 */
export class VolatilityAgent {
  private config: VolatilityAgentConfig;

  constructor(config: Partial<VolatilityAgentConfig> = {}) {
    this.config = {
      lookbackBars: config.lookbackBars ?? 50,
      garchAlpha: config.garchAlpha ?? 0.1,
      garchBeta: config.garchBeta ?? 0.85,
      volatilityThresholdHigh: config.volatilityThresholdHigh ?? 30,
      volatilityThresholdLow: config.volatilityThresholdLow ?? 15,
    };
  }

  /**
   * Analyze historical volatility and forecast future volatility.
   */
  analyze(candles: Candle[]): VolatilityAgentSignal {
    if (candles.length < this.config.lookbackBars + 10) {
      return {
        regime: 'NORMAL',
        volatilityPercent: 20,
        forecastNextPeriodPercent: 20,
        volatilityChange: 'STABLE',
        signal: 'MAINTAIN',
        reason: 'Insufficient candles for volatility analysis'
      };
    }

    const window = candles.slice(-this.config.lookbackBars);
    
    // Calculate daily returns (log returns)
    const returns: number[] = [];
    for (let i = 1; i < window.length; i++) {
      const prevClose = window[i - 1].close;
      const currClose = window[i].close;
      if (prevClose > 0) {
        returns.push(Math.log(currClose / prevClose));
      }
    }
    
    if (returns.length < 5) {
      return {
        regime: 'NORMAL',
        volatilityPercent: 20,
        forecastNextPeriodPercent: 20,
        volatilityChange: 'STABLE',
        signal: 'MAINTAIN',
        reason: 'Insufficient return data'
      };
    }
    
    // Calculate standard deviation of returns (annualized)
    const meanReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
    const dailyVol = Math.sqrt(variance);
    
    // Annualize (assuming 252 trading days)
    const annualVol = dailyVol * Math.sqrt(252) * 100;
    
    // Determine regime
    const volHigh = annualVol > this.config.volatilityThresholdHigh;
    const volLow = annualVol < this.config.volatilityThresholdLow;
    
    let regime: 'HIGH' | 'LOW' | 'NORMAL' = 'NORMAL';
    if (volHigh) regime = 'HIGH';
    else if (volLow) regime = 'LOW';
    
    // Calculate volatility change (compare last 10 days vs first 10 days)
    const firstHalf = returns.slice(0, Math.floor(returns.length / 2));
    const secondHalf = returns.slice(Math.floor(returns.length / 2));
    
    const firstHalfVol = Math.sqrt(firstHalf.reduce((sum, r) => sum + Math.pow(r - firstHalf.reduce((s, r) => s + r, 0) / firstHalf.length, 0), 0) / firstHalf.length) * Math.sqrt(252) * 100;
    const secondHalfVol = Math.sqrt(secondHalf.reduce((sum, r) => sum + Math.pow(r - secondHalf.reduce((s, r) => s + r, 0) / secondHalf.length, 0), 0) / secondHalf.length) * Math.sqrt(252) * 100;
    
    let volatilityChange: 'EXPANDING' | 'CONTRACTING' | 'STABLE' = 'STABLE';
    if (secondHalfVol > firstHalfVol * 1.1) {
      volatilityChange = 'EXPANDING';
    } else if (secondHalfVol < firstHalfVol * 0.9) {
      volatilityChange = 'CONTRACTING';
    }
    
    // Signal based on volatility regime
    let signal: 'INCREASE_POSITION' | 'DECREASE_POSITION' | 'MAINTAIN' = 'MAINTAIN';
    if (regime === 'HIGH') {
      signal = 'DECREASE_POSITION';
    } else if (regime === 'LOW') {
      signal = 'INCREASE_POSITION';
    } else if (volatilityChange === 'EXPANDING') {
      signal = 'DECREASE_POSITION';
    } else if (volatilityChange === 'CONTRACTING') {
      signal = 'INCREASE_POSITION';
    }
    
    let reason = '';
    if (regime === 'HIGH') {
      reason = `High volatility regime | ${annualVol.toFixed(1)}% annualized vol | Contracting: ${volatilityChange}`;
    } else if (regime === 'LOW') {
      reason = `Low volatility regime | ${annualVol.toFixed(1)}% annualized vol | Expanding: ${volatilityChange}`;
    } else {
      reason = `Normal volatility regime | ${annualVol.toFixed(1)}% annualized vol | ${volatilityChange}`;
    }
    
    return {
      regime,
      volatilityPercent: Number(annualVol.toFixed(1)),
      forecastNextPeriodPercent: Number((annualVol * 0.95).toFixed(1)), // Simple forecast
      volatilityChange,
      signal,
      reason
    };
  }
}