import { Candle, SignalType, StrategyId, StrategySettings } from '../types';
import { createStrategy } from './index';

export interface StrategyWeight {
  strategyId: StrategyId;
  sharpeProxy: number;
  maxDrawdownPct: number;
  signal: SignalType;
  weight: number;
}

export interface FinrlEnsembleResult {
  ensembleSignal: SignalType;
  buyWeight: number;
  sellWeight: number;
  holdWeight: number;
  weights: StrategyWeight[];
}

const CANDIDATE_STRATEGIES: StrategyId[] = [
  'ema_vwap_liquidity',
  'smc_confluence',
  'turtle_donchian',
  'dual_momentum',
  'connors_rsi2',
  'keltner_squeeze'
];

/**
 * FinRL-inspired rolling Sharpe-weighted ensemble allocator across core strategies.
 */
export function computeFinrlEnsembleWeights(
  candles: Candle[],
  settings: StrategySettings
): FinrlEnsembleResult {
  const closed = candles.length > 2 ? candles.slice(0, -1) : candles;
  const rawScores: Array<{
    strategyId: StrategyId;
    sharpeProxy: number;
    maxDrawdownPct: number;
    signal: SignalType;
    utility: number;
  }> = [];

  const lookback = Math.min(closed.length, 160);
  const startIdx = Math.max(30, closed.length - lookback);

  for (const strategyId of CANDIDATE_STRATEGIES) {
    const strat = createStrategy(strategyId, settings);
    const rets: number[] = [];
    let equity = 1;
    let peak = 1;
    let maxDd = 0;

    for (let i = startIdx; i < closed.length - 1; i += 4) {
      const slice = closed.slice(Math.max(0, i - 120), i + 1);
      if (slice.length < 30) continue;
      const sig = strat.analyze(slice).type;
      const barRet = (closed[i + 1].close - closed[i].close) / Math.max(closed[i].close, 1e-9);
      const posRet = sig === 'BUY' ? barRet : sig === 'SELL' ? -barRet : 0;
      rets.push(posRet);
      equity *= 1 + posRet;
      if (equity > peak) peak = equity;
      const dd = (peak - equity) / Math.max(peak, 1e-9);
      if (dd > maxDd) maxDd = dd;
    }

    const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
    const variance = rets.length > 1
      ? rets.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (rets.length - 1)
      : 0;
    const std = Math.sqrt(Math.max(variance, 1e-12));
    const sharpeProxy = rets.length > 1 ? (mean / std) * Math.sqrt(252) : 0;
    const latestSig = closed.length >= 30 ? strat.analyze(closed).type : 'HOLD';
    const utility = Math.max(-2, Math.min(4, sharpeProxy - maxDd * 4));

    rawScores.push({
      strategyId,
      sharpeProxy: Number(sharpeProxy.toFixed(3)),
      maxDrawdownPct: Number((maxDd * 100).toFixed(2)),
      signal: latestSig,
      utility
    });
  }

  const maxU = Math.max(...rawScores.map(s => s.utility), 0);
  const exps = rawScores.map(s => Math.exp(s.utility - maxU));
  const sumExp = exps.reduce((a, b) => a + b, 0) || 1;

  let buyWeight = 0;
  let sellWeight = 0;
  let holdWeight = 0;

  const weights: StrategyWeight[] = rawScores.map((item, idx) => {
    const w = Number((exps[idx] / sumExp).toFixed(4));
    if (item.signal === 'BUY') buyWeight += w;
    else if (item.signal === 'SELL') sellWeight += w;
    else holdWeight += w;
    return {
      strategyId: item.strategyId,
      sharpeProxy: item.sharpeProxy,
      maxDrawdownPct: item.maxDrawdownPct,
      signal: item.signal,
      weight: w
    };
  });

  const ensembleSignal: SignalType =
    buyWeight > sellWeight && buyWeight >= 0.4 ? 'BUY'
    : sellWeight > buyWeight && sellWeight >= 0.4 ? 'SELL'
    : 'HOLD';

  return {
    ensembleSignal,
    buyWeight: Number(buyWeight.toFixed(4)),
    sellWeight: Number(sellWeight.toFixed(4)),
    holdWeight: Number(holdWeight.toFixed(4)),
    weights: weights.sort((a, b) => b.weight - a.weight)
  };
}
