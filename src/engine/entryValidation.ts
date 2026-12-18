/**
 * Shared entry-level validation.
 *
 * Every entry path (confluence, council, strategies, ranker) must pass the
 * same gate so that user percent overrides (tpPercent/slPercent) or a
 * strategy's own arithmetic can never silently trade a sub-minimum
 * risk:reward, or a stop so tight that round-trip fees/slippage/spread
 * consume a large fraction of 1R. The 2026-12-02 audit (avg win $14.41 vs
 * avg loss $25.29, fees ~46% of total loss) is exactly what an unguarded
 * 0.5R target / fee-trap stop produces.
 */

export interface EntryLevelCheck {
  valid: boolean;
  reasons: string[];
  /** Gross reward / risk using the actual SL distance (never ATR-floored). */
  riskRewardRatio: number;
  /** Round-trip cost as a fraction of the stop distance (cost in R). */
  costToRisk: number;
  riskDistance: number;
  rewardDistance: number;
}

export const MAX_COST_TO_RISK = 0.15;

export function validateEntryLevels(params: {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss?: number;
  takeProfit?: number;
  minRiskRewardRatio?: number;
  /** Round-trip cost as a fraction of entry price, e.g. 0.0013 = 13bps. */
  roundTripCostFrac?: number;
  maxCostToRisk?: number;
}): EntryLevelCheck {
  const reasons: string[] = [];
  const { side, entryPrice, stopLoss, takeProfit } = params;
  const minRr = params.minRiskRewardRatio ?? 2.0;
  const maxCostToRisk = params.maxCostToRisk ?? MAX_COST_TO_RISK;
  const costFrac = params.roundTripCostFrac ?? 0;

  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    reasons.push(`Invalid entry price (${entryPrice})`);
  }
  if (stopLoss === undefined || takeProfit === undefined ||
      !Number.isFinite(stopLoss) || !Number.isFinite(takeProfit)) {
    reasons.push('Stop-loss and take-profit are required for entry validation');
    return { valid: false, reasons, riskRewardRatio: 0, costToRisk: 0, riskDistance: 0, rewardDistance: 0 };
  }

  const validSl = side === 'BUY' ? stopLoss < entryPrice : stopLoss > entryPrice;
  const validTp = side === 'BUY' ? takeProfit > entryPrice : takeProfit < entryPrice;
  if (!validSl || !validTp) {
    reasons.push(`Invalid SL/TP placement for ${side} @ ${entryPrice}`);
  }

  const riskDistance = Math.abs(entryPrice - stopLoss);
  const rewardDistance = Math.abs(takeProfit - entryPrice);
  const rr = riskDistance > 0 ? rewardDistance / riskDistance : 0;
  if (validSl && validTp && rr + 1e-9 < minRr) {
    reasons.push(
      `Risk-to-reward 1:${rr.toFixed(2)} below minimum 1:${minRr.toFixed(2)} (percent overrides cannot bypass this)`
    );
  }

  const stopDistFrac = entryPrice > 0 ? riskDistance / entryPrice : 0;
  const costToRisk = stopDistFrac > 0 ? costFrac / stopDistFrac : 0;
  if (costFrac > 0 && costToRisk > maxCostToRisk) {
    reasons.push(
      `Fee/slippage trap: round-trip cost (${(costFrac * 100).toFixed(2)}%) is ${(costToRisk * 100).toFixed(0)}% of stop distance (max ${(maxCostToRisk * 100).toFixed(0)}%)`
    );
  }

  return {
    valid: reasons.length === 0,
    reasons,
    riskRewardRatio: Number(rr.toFixed(4)),
    costToRisk: Number(costToRisk.toFixed(4)),
    riskDistance,
    rewardDistance
  };
}
