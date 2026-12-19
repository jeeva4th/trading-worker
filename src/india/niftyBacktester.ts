import { indiaStore } from './db';
import { DivergenceCode } from './types';

export interface HistoricalNiftyBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  breadthScore: number; // 0..100
  advancePct: number;
  top3ConcentrationPct: number;
  sectorAligned: boolean;
  divergences: DivergenceCode[];
  regime: string;
}

export interface IndianCostModelConfig {
  brokerageBps: number;      // e.g. 3 bps per side
  sttBps: number;            // e.g. 2.5 bps sell-side
  exchangeAndSebiBps: number; // e.g. 0.35 bps
  stampDutyBps: number;      // e.g. 0.3 bps buy-side
  gstPctOnCharges: number;   // 18%
  slippageBps: number;       // e.g. 3 bps per side
}

export const DEFAULT_INDIAN_COST_MODEL: IndianCostModelConfig = {
  brokerageBps: 3.0,
  sttBps: 2.5,
  exchangeAndSebiBps: 0.35,
  stampDutyBps: 0.3,
  gstPctOnCharges: 18,
  slippageBps: 3.0
};

export function computeIndianRoundTripCostPct(costs: IndianCostModelConfig = DEFAULT_INDIAN_COST_MODEL): number {
  const brokerageRoundTrip = costs.brokerageBps * 2;
  const exchangeRoundTrip = costs.exchangeAndSebiBps * 2;
  const gst = (brokerageRoundTrip + exchangeRoundTrip) * (costs.gstPctOnCharges / 100);
  const totalBps =
    brokerageRoundTrip +
    costs.sttBps +
    exchangeRoundTrip +
    costs.stampDutyBps +
    gst +
    costs.slippageBps * 2;
  return Number((totalBps / 100).toFixed(4)); // % return deduction per round-trip trade
}

export interface StrategyMetricsSummary {
  trades: number;
  winRatePct: number;
  profitFactor: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  totalCostPct: number;
  avgTradeNetPct: number;
}

export interface NiftyResearchBacktestReport {
  available: boolean;
  reason?: string;
  barsEvaluated: number;
  inSampleBars: number;
  outOfSampleBars: number;
  optimalBreadthThreshold: number;
  roundTripCostPct: number;
  divergencePredictivePower: Record<string, { occurrences: number; reversalHitRatePct: number }>;
  concentrationBreakoutImpact: {
    concentratedBreakouts: number;
    concentratedFailureRatePct: number;
    broadBreakouts: number;
    broadFailureRatePct: number;
  };
  walkForwardComparison: {
    baseline: StrategyMetricsSummary;
    niftyIntelligenceEnhanced: StrategyMetricsSummary;
    winRateDeltaPct: number;
    profitFactorDelta: number;
    drawdownReductionPct: number;
  };
}

function simulateTrades(
  bars: HistoricalNiftyBar[],
  useIntelligenceFilter: boolean,
  breadthThreshold: number,
  costPct: number
): StrategyMetricsSummary {
  let equity = 100;
  let peak = 100;
  let maxDd = 0;
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let trades = 0;
  let totalCostPct = 0;

  for (let i = 2; i < bars.length - 1; i++) {
    const prev = bars[i - 1];
    const curr = bars[i];
    const next = bars[i + 1];

    // Baseline breakout/momentum signal: close breaks above/below prior bar
    const longSignal = curr.close > prev.high;
    const shortSignal = curr.close < prev.low;
    if (!longSignal && !shortSignal) continue;

    if (useIntelligenceFilter) {
      if (longSignal) {
        if (curr.breadthScore < breadthThreshold) continue;
        if (!curr.sectorAligned && curr.top3ConcentrationPct >= 65) continue;
        if (curr.divergences.includes('F') || curr.divergences.includes('A')) continue;
      } else if (shortSignal) {
        if (curr.breadthScore > 100 - breadthThreshold) continue;
        if (!curr.sectorAligned && curr.top3ConcentrationPct >= 65) continue;
        if (curr.divergences.includes('F') || curr.divergences.includes('B')) continue;
      }
    }

    const rawRetPct = longSignal
      ? ((next.close - curr.close) / curr.close) * 100
      : ((curr.close - next.close) / curr.close) * 100;

    const netRetPct = rawRetPct - costPct;
    trades++;
    totalCostPct += costPct;

    if (netRetPct > 0) {
      wins++;
      grossWin += netRetPct;
    } else {
      grossLoss += Math.abs(netRetPct);
    }

    equity *= 1 + netRetPct / 100;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }

  const netReturnPct = Number((equity - 100).toFixed(2));
  const winRatePct = trades > 0 ? Number(((wins / trades) * 100).toFixed(1)) : 0;
  const profitFactor =
    grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 99 : 0;

  return {
    trades,
    winRatePct,
    profitFactor,
    netReturnPct,
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    totalCostPct: Number(totalCostPct.toFixed(2)),
    avgTradeNetPct: trades > 0 ? Number(((grossWin - grossLoss) / trades).toFixed(3)) : 0
  };
}

export function runNiftyIntelligenceResearchBacktest(options?: {
  bars?: HistoricalNiftyBar[];
  costs?: Partial<IndianCostModelConfig>;
  inSampleRatio?: number;
}): NiftyResearchBacktestReport {
  const costs: IndianCostModelConfig = { ...DEFAULT_INDIAN_COST_MODEL, ...(options?.costs || {}) };
  const costPct = computeIndianRoundTripCostPct(costs);

  let bars: HistoricalNiftyBar[] = Array.isArray(options?.bars) ? options!.bars : [];

  // If no explicit bars supplied, convert persisted NIFTY intelligence snapshots
  if (bars.length === 0) {
    const snaps = indiaStore.getNiftySnapshots(500).reverse();
    bars = snaps
      .filter(s => s.niftyLevel != null && s.niftyLevel > 0)
      .map(s => ({
        timestamp: s.timestamp,
        open: s.niftyLevel as number,
        high: s.niftyLevel as number,
        low: s.niftyLevel as number,
        close: s.niftyLevel as number,
        breadthScore: s.breadth.breadthStrengthScore,
        advancePct: s.breadth.advancePct,
        top3ConcentrationPct: s.contribution.heavyweightConcentrationRisk.top3SharePct,
        sectorAligned: (s.sectorLeaders[0]?.momentumScore ?? 0) > 10,
        divergences: s.divergences.map(d => d.type),
        regime: s.breadth.breadthRegime
      }));
  }

  if (bars.length < 12) {
    return {
      available: false,
      reason: `Insufficient historical NIFTY breadth bars (${bars.length} available, minimum 12 required). Keep the engine running or pass historical bars.`,
      barsEvaluated: bars.length,
      inSampleBars: 0,
      outOfSampleBars: 0,
      optimalBreadthThreshold: 55,
      roundTripCostPct: costPct,
      divergencePredictivePower: {},
      concentrationBreakoutImpact: {
        concentratedBreakouts: 0,
        concentratedFailureRatePct: 0,
        broadBreakouts: 0,
        broadFailureRatePct: 0
      },
      walkForwardComparison: {
        baseline: simulateTrades([], false, 55, costPct),
        niftyIntelligenceEnhanced: simulateTrades([], true, 55, costPct),
        winRateDeltaPct: 0,
        profitFactorDelta: 0,
        drawdownReductionPct: 0
      }
    };
  }

  // 1. Walk-forward split (strictly no look-ahead)
  const ratio = Math.min(0.8, Math.max(0.5, options?.inSampleRatio ?? 0.65));
  const splitIdx = Math.floor(bars.length * ratio);
  const inSample = bars.slice(0, splitIdx);
  const outOfSample = bars.slice(splitIdx);

  // 2. In-sample optimization of breadth score threshold
  const thresholds = [45, 50, 55, 60, 65];
  let optimalThreshold = 55;
  let bestScore = -Infinity;
  for (const th of thresholds) {
    const res = simulateTrades(inSample, true, th, costPct);
    const objective = res.netReturnPct - res.maxDrawdownPct * 0.5;
    if (res.trades >= 2 && objective > bestScore) {
      bestScore = objective;
      optimalThreshold = th;
    }
  }

  // 3. Out-of-sample side-by-side benchmark
  const baseline = simulateTrades(outOfSample, false, optimalThreshold, costPct);
  const enhanced = simulateTrades(outOfSample, true, optimalThreshold, costPct);

  // 4. Divergence predictive power prior to reversals
  const divStats: Record<string, { occurrences: number; hits: number }> = {};
  for (let i = 0; i < bars.length - 3; i++) {
    const b = bars[i];
    const fwdMove = ((bars[i + 3].close - b.close) / b.close) * 100;
    for (const d of b.divergences) {
      if (!divStats[d]) divStats[d] = { occurrences: 0, hits: 0 };
      divStats[d].occurrences++;
      const bearishDiv = d === 'A' || d === 'C' || d === 'F' || d === 'H';
      const bullishDiv = d === 'B' || d === 'D' || d === 'E';
      if ((bearishDiv && fwdMove < 0) || (bullishDiv && fwdMove > 0) || (d === 'G' && Math.abs(fwdMove) > 0.2)) {
        divStats[d].hits++;
      }
    }
  }
  const divergencePredictivePower: Record<string, { occurrences: number; reversalHitRatePct: number }> = {};
  for (const [k, v] of Object.entries(divStats)) {
    divergencePredictivePower[k] = {
      occurrences: v.occurrences,
      reversalHitRatePct: v.occurrences > 0 ? Number(((v.hits / v.occurrences) * 100).toFixed(1)) : 0
    };
  }

  // 5. Heavyweight concentration impact on breakout failure rate
  let concBreakouts = 0, concFailures = 0;
  let broadBreakouts = 0, broadFailures = 0;
  for (let i = 1; i < bars.length - 1; i++) {
    const isBreakout = bars[i].close > bars[i - 1].high;
    if (!isBreakout) continue;
    const failed = bars[i + 1].close < bars[i].close;
    if (bars[i].top3ConcentrationPct >= 55) {
      concBreakouts++;
      if (failed) concFailures++;
    } else {
      broadBreakouts++;
      if (failed) broadFailures++;
    }
  }

  return {
    available: true,
    barsEvaluated: bars.length,
    inSampleBars: inSample.length,
    outOfSampleBars: outOfSample.length,
    optimalBreadthThreshold: optimalThreshold,
    roundTripCostPct: costPct,
    divergencePredictivePower,
    concentrationBreakoutImpact: {
      concentratedBreakouts: concBreakouts,
      concentratedFailureRatePct: concBreakouts > 0 ? Number(((concFailures / concBreakouts) * 100).toFixed(1)) : 0,
      broadBreakouts,
      broadFailureRatePct: broadBreakouts > 0 ? Number(((broadFailures / broadBreakouts) * 100).toFixed(1)) : 0
    },
    walkForwardComparison: {
      baseline,
      niftyIntelligenceEnhanced: enhanced,
      winRateDeltaPct: Number((enhanced.winRatePct - baseline.winRatePct).toFixed(1)),
      profitFactorDelta: Number((enhanced.profitFactor - baseline.profitFactor).toFixed(2)),
      drawdownReductionPct: Number((baseline.maxDrawdownPct - enhanced.maxDrawdownPct).toFixed(2))
    }
  };
}
