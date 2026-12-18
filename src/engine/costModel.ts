import { isIndianMarketSymbol } from '../connectors/indianMarket';
import { Candle, StrategySettings } from '../types';

export interface CostModelConfig {
  feeBps: number;      // Per-side exchange fee in basis points (e.g. 4 bps = 0.04%)
  slippageBps: number; // Base per-side slippage in basis points (e.g. 2 bps = 0.02%)
  spreadBps: number;   // Bid-ask spread in basis points (e.g. 1 bps = 0.01% -> 0.5 bps half-spread per side)
  volatilitySlippageMultiplier: number; // Scales slippage when ATR/price spikes
}

export const DEFAULT_COST_MODEL: CostModelConfig = {
  feeBps: 4,
  slippageBps: 2,
  spreadBps: 1,
  volatilitySlippageMultiplier: 0.15
};

/**
 * Resolves asset-class realistic execution cost rates (per-side fee/slippage & spread in bps)
 * so Indian indices and Gold futures are not penalized with 32 bps crypto spot taker fees.
 */
export function resolveSymbolCostRates(
  symbol: string,
  settings?: Partial<Pick<StrategySettings, 'feeBps' | 'slippageBps' | 'spreadBps'>>
): { feeBps: number; slippageBps: number; spreadBps: number } {
  const floorRate = (v: number | undefined, d: number) =>
    Number.isFinite(v) ? Math.max(0, v as number) : d;
  const rawFee = floorRate(settings?.feeBps, DEFAULT_COST_MODEL.feeBps);
  const rawSlip = floorRate(settings?.slippageBps, DEFAULT_COST_MODEL.slippageBps);
  const rawSpread = floorRate(settings?.spreadBps, DEFAULT_COST_MODEL.spreadBps);
  const upper = (symbol || '').trim().toUpperCase();

  if (isIndianMarketSymbol(symbol)) {
    return {
      feeBps: Math.min(rawFee, 2),
      slippageBps: Math.min(rawSlip, 1.5),
      spreadBps: Math.min(rawSpread, 1)
    };
  }
  if (upper.includes('XAU') || upper.includes('GOLD')) {
    return {
      feeBps: Math.min(rawFee, 4),
      slippageBps: Math.min(rawSlip, 2),
      spreadBps: Math.min(rawSpread, 1)
    };
  }
  return {
    feeBps: rawFee,
    slippageBps: rawSlip,
    spreadBps: rawSpread
  };
}

export function computeRoundTripCostFrac(rates: {
  feeBps?: number;
  slippageBps?: number;
  spreadBps?: number;
}): number {
  const feeBps = Math.max(0, Number.isFinite(rates.feeBps) ? rates.feeBps! : DEFAULT_COST_MODEL.feeBps);
  const slippageBps = Math.max(0, Number.isFinite(rates.slippageBps) ? rates.slippageBps! : DEFAULT_COST_MODEL.slippageBps);
  const spreadBps = Math.max(0, Number.isFinite(rates.spreadBps) ? rates.spreadBps! : DEFAULT_COST_MODEL.spreadBps);
  return (feeBps * 2 + slippageBps * 2 + spreadBps) / 10000;
}

export interface FillCostEstimate {
  effectivePrice: number;
  feeAmount: number;
  slippageCost: number;
  spreadCost: number;
  effectiveSlippageBps: number;
}

/**
 * Models realistic exchange trading fees, bid-ask spread crossing, volatility-adjusted slippage,
 * and constant-product AMM price impact for DEX/CEX execution.
 */
export class ExecutionCostModel {
  private config: CostModelConfig;

  constructor(config: Partial<CostModelConfig> = {}) {
    this.config = { ...DEFAULT_COST_MODEL, ...config };
  }

  /**
   * Computes volatility-adjusted slippage in basis points for a given candle and ATR.
   */
  estimateSlippageBps(candle: Pick<Candle, 'close'> | number, atr?: number): number {
    const price = typeof candle === 'number' ? candle : candle.close;
    if (!(price > 0)) return this.config.slippageBps;
    const atrPctBps = atr && atr > 0 ? (atr / price) * 10000 : 0;
    const volComponent = atrPctBps * this.config.volatilitySlippageMultiplier * 0.1;
    return Math.min(250, Math.max(0, this.config.slippageBps + volComponent));
  }

  /**
   * Applies adverse half-spread + slippage and calculates fee for an entry or exit fill.
   */
  applyFill(
    side: 'BUY' | 'SELL',
    rawPrice: number,
    quantity: number,
    atr?: number
  ): FillCostEstimate {
    const safePrice = Math.max(1e-12, rawPrice);
    const safeQty = Math.max(0, quantity);
    const slipBps = this.estimateSlippageBps(safePrice, atr);
    const halfSpreadBps = Math.max(0, this.config.spreadBps || 0) / 2;

    const slipFrac = slipBps / 10000;
    const halfSpreadFrac = halfSpreadBps / 10000;
    const totalAdverseFrac = slipFrac + halfSpreadFrac;
    const feeFrac = Math.max(0, this.config.feeBps) / 10000;

    const effectivePrice = side === 'BUY'
      ? safePrice * (1 + totalAdverseFrac)
      : safePrice * (1 - totalAdverseFrac);

    const notional = effectivePrice * safeQty;
    const feeAmount = notional * feeFrac;
    const spreadCost = safePrice * halfSpreadFrac * safeQty;
    const slippageCost = safePrice * slipFrac * safeQty;

    return {
      effectivePrice,
      feeAmount,
      slippageCost,
      spreadCost,
      effectiveSlippageBps: Number(slipBps.toFixed(2))
    };
  }

  /**
   * Constant-product AMM price impact (x * y = k) when selling `sellTokens` into `reserveTokens`.
   * Returns a fraction in [0, 1], e.g. 0.42 means 42% downward price impact.
   */
  static constantProductSellImpact(sellTokens: number, reserveTokens: number): number {
    if (!(sellTokens > 0) || !(reserveTokens > 0)) return 0;
    const ratio = reserveTokens / (reserveTokens + sellTokens);
    return Math.max(0, Math.min(1, 1 - ratio * ratio));
  }
}
