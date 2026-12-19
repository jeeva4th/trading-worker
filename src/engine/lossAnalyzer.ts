import { detectMarketSession } from '../intelligence/marketRegime';
import { TradeRecord } from '../types';

export type LossCauseCategory =
  | 'LATE_CHASING'
  | 'STOP_TOO_TIGHT_SWEPT'
  | 'COUNTER_TREND_CHOP'
  | 'COST_DRAG_ERODED'
  | 'UNCLASSIFIED';

export interface LossAttributionBucket {
  key: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  grossPnl: number;
  netPnl: number;
  feesPaid: number;
  slippageCost: number;
  spreadCost: number;
  avgMaePercent: number;
  avgMfePercent: number;
  avgRMultiple: number;
  lossSharePercent: number;
}

export interface LossAutopsyItem {
  id: string;
  symbol: string;
  timeframe: string;
  strategyId: string;
  session: string;
  regime: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  grossPnl: number;
  netPnl: number;
  totalCost: number;
  rMultiple: number;
  mfePercent: number;
  maePercent: number;
  cause: LossCauseCategory;
  diagnosis: string;
  exitReason: string;
  entryTime: number;
  exitTime: number;
}

export interface LossAuditReport {
  generatedAt: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  grossPnl: number;
  netPnl: number;
  totalFeesPaid: number;
  totalSlippageCost: number;
  totalSpreadCost: number;
  totalCostDrag: number;
  costDragPctOfGrossLoss: number;
  expectancyUsd: number;
  expectancyR: number;
  causeBreakdown: Record<LossCauseCategory, { count: number; netLoss: number; sharePercent: number }>;
  byStrategy: Record<string, LossAttributionBucket>;
  bySymbol: Record<string, LossAttributionBucket>;
  byTimeframe: Record<string, LossAttributionBucket>;
  bySession: Record<string, LossAttributionBucket>;
  byRegime: Record<string, LossAttributionBucket>;
  worstLosses: LossAutopsyItem[];
  recommendations: string[];
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function round4(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(4));
}

function computeRMultiple(t: TradeRecord): number {
  if (typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple)) {
    return t.rMultiple;
  }
  const initRisk = t.initialRisk && t.initialRisk > 0
    ? t.initialRisk
    : t.stopLoss && t.stopLoss > 0
      ? Math.abs(t.entryPrice - t.stopLoss)
      : 0;
  if (initRisk > 0 && t.amount > 0) {
    return t.pnl / (initRisk * t.amount);
  }
  return t.pnl >= 0 ? 1 : -1;
}

function classifyLossCause(t: TradeRecord, rMult: number): { cause: LossCauseCategory; diagnosis: string } {
  const gross = typeof t.grossPnl === 'number' ? t.grossPnl : t.pnl + (t.feesPaid ?? 0) + (t.slippageCost ?? 0) + (t.spreadCost ?? 0);
  const totalCost = (t.feesPaid ?? 0) + (t.slippageCost ?? 0) + (t.spreadCost ?? 0);
  const mfe = t.mfePercent != null ? Math.max(0, t.mfePercent) : 0;
  const mae = t.maePercent != null ? Math.abs(t.maePercent) : Math.abs(Math.min(0, t.pnlPercent ?? 0));
  const regime = (t.regime || 'UNKNOWN').toUpperCase();
  const reason = (t.exitReason || '').toUpperCase();

  // 1. Gross winner turned net loser due to fees/slippage/spread drag
  if (gross > 0 && t.pnl <= 0 && totalCost > 0) {
    return {
      cause: 'COST_DRAG_ERODED',
      diagnosis: `Gross +$${gross.toFixed(2)} erased by $${totalCost.toFixed(2)} fees/slippage`
    };
  }

  // 2. Chop / Low-Volume / Unfavorable / Counter-Trend regime trade
  if (
    regime.includes('CHOP') ||
    regime.includes('LOW_VOL') ||
    regime.includes('UNFAVORABLE') ||
    regime.includes('SIDEWAYS') ||
    (regime.includes('BEAR') && t.type === 'LONG') ||
    (regime.includes('BULL') && t.type === 'SHORT')
  ) {
    return {
      cause: 'COUNTER_TREND_CHOP',
      diagnosis: `Entered ${t.type} inside ${regime} regime`
    };
  }

  // 3. Stop too tight / swept before moving in favor (reached meaningful MFE >= 0.45% or >= 0.5R, or stopped out then reversed)
  const riskPct = t.initialRisk && t.entryPrice > 0 ? (t.initialRisk / t.entryPrice) * 100 : 0.6;
  if (mfe >= Math.max(0.35, riskPct * 0.55) && reason.includes('STOP')) {
    return {
      cause: 'STOP_TOO_TIGHT_SWEPT',
      diagnosis: `Reached +${mfe.toFixed(2)}% MFE before stop sweep (${mae.toFixed(2)}% MAE)`
    };
  }

  // 4. Late entry / chasing (minimal MFE, immediate adverse excursion)
  if (mfe < Math.max(0.18, riskPct * 0.25) && mae >= Math.max(0.25, riskPct * 0.6)) {
    return {
      cause: 'LATE_CHASING',
      diagnosis: `Immediate adverse move (${mae.toFixed(2)}% MAE vs ${mfe.toFixed(2)}% MFE) — chased late`
    };
  }

  if (rMult <= -0.9 && mfe < 0.25) {
    return {
      cause: 'LATE_CHASING',
      diagnosis: `Full stop (${rMult.toFixed(2)}R) with negligible favorable excursion`
    };
  }

  return {
    cause: 'UNCLASSIFIED',
    diagnosis: `Stop/exit in ${regime} (MFE ${mfe.toFixed(2)}%, MAE ${mae.toFixed(2)}%)`
  };
}

function buildBuckets(
  items: Array<{ key: string; trade: TradeRecord; gross: number; fees: number; slip: number; spread: number; rMult: number; mfe: number; mae: number }>,
  totalNetLossAbs: number
): Record<string, LossAttributionBucket> {
  const grouped = new Map<string, typeof items>();
  for (const it of items) {
    const k = it.key || 'UNKNOWN';
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k)!.push(it);
  }

  const out: Record<string, LossAttributionBucket> = {};
  for (const [key, list] of grouped.entries()) {
    const trades = list.length;
    const wins = list.filter(x => x.trade.pnl > 0).length;
    const losses = list.filter(x => x.trade.pnl <= 0).length;
    const grossPnl = list.reduce((s, x) => s + x.gross, 0);
    const netPnl = list.reduce((s, x) => s + x.trade.pnl, 0);
    const feesPaid = list.reduce((s, x) => s + x.fees, 0);
    const slippageCost = list.reduce((s, x) => s + x.slip, 0);
    const spreadCost = list.reduce((s, x) => s + x.spread, 0);
    const avgMae = trades > 0 ? list.reduce((s, x) => s + x.mae, 0) / trades : 0;
    const avgMfe = trades > 0 ? list.reduce((s, x) => s + x.mfe, 0) / trades : 0;
    const avgR = trades > 0 ? list.reduce((s, x) => s + x.rMult, 0) / trades : 0;
    const bucketLossAbs = list.filter(x => x.trade.pnl < 0).reduce((s, x) => s + Math.abs(x.trade.pnl), 0);

    out[key] = {
      key,
      trades,
      wins,
      losses,
      winRate: trades > 0 ? round2((wins / trades) * 100) : 0,
      grossPnl: round2(grossPnl),
      netPnl: round2(netPnl),
      feesPaid: round2(feesPaid),
      slippageCost: round2(slippageCost),
      spreadCost: round2(spreadCost),
      avgMaePercent: round2(avgMae),
      avgMfePercent: round2(avgMfe),
      avgRMultiple: round2(avgR),
      lossSharePercent: totalNetLossAbs > 0 ? round2((bucketLossAbs / totalNetLossAbs) * 100) : 0
    };
  }
  return out;
}

/**
 * Phase 1: Forensic Loss Attribution & Trade Telemetry Engine.
 * Audits historical & live trades by strategy, symbol, timeframe, session, regime,
 * fee/slippage drag, and MFE/MAE root-cause classification.
 */
export class LossAnalyzer {
  static audit(
    trades: TradeRecord[],
    filter?: { symbol?: string; strategyId?: string; timeframe?: string }
  ): LossAuditReport {
    const filtered = (trades || []).filter(t => {
      if (filter?.symbol && (t.symbol || '').toUpperCase() !== filter.symbol.toUpperCase()) return false;
      if (filter?.strategyId && t.strategyId !== filter.strategyId) return false;
      if (filter?.timeframe && t.timeframe !== filter.timeframe) return false;
      return true;
    });

    const enriched = filtered.map((t, idx) => {
      const symbol = t.symbol || 'UNKNOWN';
      const fees = t.feesPaid ?? 0;
      const slip = t.slippageCost ?? 0;
      const spread = t.spreadCost ?? 0;
      const gross = typeof t.grossPnl === 'number' ? t.grossPnl : t.pnl + fees + slip + spread;
      const rMult = computeRMultiple(t);
      const mfe = Math.max(0, t.mfePercent ?? (t.pnlPercent > 0 ? t.pnlPercent : 0));
      const mae = t.maePercent != null ? Math.abs(t.maePercent) : (t.pnlPercent < 0 ? Math.abs(t.pnlPercent) : 0);
      const session = detectMarketSession(symbol, t.entryTime || t.exitTime || Date.now());
      const regime = t.regime || 'UNKNOWN';
      return {
        idx,
        trade: t,
        symbol,
        strategyId: t.strategyId || 'unknown',
        timeframe: t.timeframe || '1h',
        session,
        regime,
        gross,
        fees,
        slip,
        spread,
        rMult,
        mfe,
        mae
      };
    });

    const totalTrades = enriched.length;
    const winners = enriched.filter(x => x.trade.pnl > 0);
    const losers = enriched.filter(x => x.trade.pnl <= 0);
    const grossPnl = enriched.reduce((s, x) => s + x.gross, 0);
    const netPnl = enriched.reduce((s, x) => s + x.trade.pnl, 0);
    const totalFeesPaid = enriched.reduce((s, x) => s + x.fees, 0);
    const totalSlippageCost = enriched.reduce((s, x) => s + x.slip, 0);
    const totalSpreadCost = enriched.reduce((s, x) => s + x.spread, 0);
    const totalCostDrag = totalFeesPaid + totalSlippageCost + totalSpreadCost;
    const grossLossAbs = losers.reduce((s, x) => s + Math.abs(Math.min(0, x.gross)), 0);
    const totalNetLossAbs = losers.reduce((s, x) => s + Math.abs(Math.min(0, x.trade.pnl)), 0);
    const avgR = totalTrades > 0 ? enriched.reduce((s, x) => s + x.rMult, 0) / totalTrades : 0;

    const causeBreakdown: LossAuditReport['causeBreakdown'] = {
      LATE_CHASING: { count: 0, netLoss: 0, sharePercent: 0 },
      STOP_TOO_TIGHT_SWEPT: { count: 0, netLoss: 0, sharePercent: 0 },
      COUNTER_TREND_CHOP: { count: 0, netLoss: 0, sharePercent: 0 },
      COST_DRAG_ERODED: { count: 0, netLoss: 0, sharePercent: 0 },
      UNCLASSIFIED: { count: 0, netLoss: 0, sharePercent: 0 }
    };

    const autopsies: LossAutopsyItem[] = [];
    for (const item of losers) {
      const { cause, diagnosis } = classifyLossCause(item.trade, item.rMult);
      const lossAbs = Math.abs(Math.min(0, item.trade.pnl));
      causeBreakdown[cause].count += 1;
      causeBreakdown[cause].netLoss = round2(causeBreakdown[cause].netLoss + lossAbs);

      autopsies.push({
        id: item.trade.id || `loss_${item.idx}_${item.trade.exitTime}`,
        symbol: item.symbol,
        timeframe: item.timeframe,
        strategyId: item.strategyId,
        session: item.session,
        regime: item.regime,
        side: item.trade.type,
        entryPrice: item.trade.entryPrice,
        exitPrice: item.trade.exitPrice,
        grossPnl: round2(item.gross),
        netPnl: round2(item.trade.pnl),
        totalCost: round2(item.fees + item.slip + item.spread),
        rMultiple: round2(item.rMult),
        mfePercent: round2(item.mfe),
        maePercent: round2(item.mae),
        cause,
        diagnosis,
        exitReason: item.trade.exitReason,
        entryTime: item.trade.entryTime,
        exitTime: item.trade.exitTime
      });
    }

    for (const k of Object.keys(causeBreakdown) as LossCauseCategory[]) {
      causeBreakdown[k].sharePercent = totalNetLossAbs > 0
        ? round2((causeBreakdown[k].netLoss / totalNetLossAbs) * 100)
        : 0;
    }

    autopsies.sort((a, b) => a.netPnl - b.netPnl);

    const byStrategy = buildBuckets(enriched.map(x => ({ ...x, key: x.strategyId })), totalNetLossAbs);
    const bySymbol = buildBuckets(enriched.map(x => ({ ...x, key: x.symbol })), totalNetLossAbs);
    const byTimeframe = buildBuckets(enriched.map(x => ({ ...x, key: x.timeframe })), totalNetLossAbs);
    const bySession = buildBuckets(enriched.map(x => ({ ...x, key: x.session })), totalNetLossAbs);
    const byRegime = buildBuckets(enriched.map(x => ({ ...x, key: x.regime })), totalNetLossAbs);

    const recommendations: string[] = [];
    if (losers.length > 0) {
      const topCause = (Object.entries(causeBreakdown) as Array<[LossCauseCategory, { count: number; netLoss: number; sharePercent: number }]>)
        .sort((a, b) => b[1].netLoss - a[1].netLoss)[0];
      if (topCause && topCause[1].count > 0) {
        if (topCause[0] === 'LATE_CHASING') {
          recommendations.push(`Primary leak (${topCause[1].sharePercent}% of losses): Late chasing entries. Enforce Sniper Limit Retest (FVG 50% / OTE) instead of market chasing.`);
        } else if (topCause[0] === 'STOP_TOO_TIGHT_SWEPT') {
          recommendations.push(`Primary leak (${topCause[1].sharePercent}% of losses): Stops swept before move. Place SL beyond liquidity sweep wick + ATR buffer.`);
        } else if (topCause[0] === 'COUNTER_TREND_CHOP') {
          recommendations.push(`Primary leak (${topCause[1].sharePercent}% of losses): Trading in chop/counter-trend. Enforce HTF AI Bias veto + ATR percentile >= 25% gate.`);
        } else if (topCause[0] === 'COST_DRAG_ERODED') {
          recommendations.push(`Primary leak (${topCause[1].sharePercent}% of losses): Fees & slippage eroding edge. Enforce >= 2.2R net-of-cost pre-trade gate.`);
        }
      }

      const worstSession = Object.values(bySession).sort((a, b) => a.netPnl - b.netPnl)[0];
      if (worstSession && worstSession.netPnl < 0 && worstSession.losses >= 2) {
        recommendations.push(`Worst session: ${worstSession.key} (${worstSession.netPnl >= 0 ? '+' : ''}$${worstSession.netPnl}, ${worstSession.winRate}% WR). Consider restricting entries in ${worstSession.key}.`);
      }
      if (totalCostDrag > 0 && grossLossAbs > 0 && totalCostDrag / Math.max(1, grossLossAbs + totalCostDrag) > 0.2) {
        recommendations.push(`Execution cost drag is $${round2(totalCostDrag)} (${round2((totalCostDrag / Math.max(1, grossLossAbs)) * 100)}% of gross losses) — reduce trade frequency.`);
      }
    } else if (totalTrades === 0) {
      recommendations.push('No closed trades recorded yet. Run a backtest or paper session to populate forensic loss telemetry.');
    }

    return {
      generatedAt: Date.now(),
      totalTrades,
      winningTrades: winners.length,
      losingTrades: losers.length,
      winRate: totalTrades > 0 ? round2((winners.length / totalTrades) * 100) : 0,
      grossPnl: round2(grossPnl),
      netPnl: round2(netPnl),
      totalFeesPaid: round2(totalFeesPaid),
      totalSlippageCost: round2(totalSlippageCost),
      totalSpreadCost: round2(totalSpreadCost),
      totalCostDrag: round2(totalCostDrag),
      costDragPctOfGrossLoss: grossLossAbs > 0 ? round2((totalCostDrag / grossLossAbs) * 100) : 0,
      expectancyUsd: totalTrades > 0 ? round2(netPnl / totalTrades) : 0,
      expectancyR: round4(avgR),
      causeBreakdown,
      byStrategy,
      bySymbol,
      byTimeframe,
      bySession,
      byRegime,
      worstLosses: autopsies.slice(0, 15),
      recommendations
    };
  }
}
