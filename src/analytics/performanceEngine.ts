import { TradeRecord } from '../types';

export interface StrategyPerformanceRow {
  strategyId: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
  profitFactor: number;
  avgRMultiple: number;
}

export interface TimeOfDayRow {
  hourUtc: number;
  label: string;
  trades: number;
  wins: number;
  winRate: number;
  netPnl: number;
}

export interface PerformanceReport {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  profitFactor: number;
  netPnl: number;
  netPnlPercent: number;
  grossProfit: number;
  grossLoss: number;
  maxDrawdownUsd: number;
  maxDrawdownPercent: number;
  avgWinningTrade: number;
  avgLosingTrade: number;
  expectancy: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  realizedRiskReward: number;
  avgRMultiple: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  currentStreak: { type: 'WIN' | 'LOSS' | 'NONE'; count: number };
  totalFeesPaid: number;
  totalSlippageCost: number;
  totalSpreadCost: number;
  byStrategy: StrategyPerformanceRow[];
  byAsset: Record<string, { trades: number; wins: number; winRate: number; pnl: number }>;
  byHourUtc: TimeOfDayRow[];
}

/**
 * Computes institutional-grade trade attribution, streaks, time-of-day,
 * strategy breakdown, and risk-adjusted return metrics.
 */
export class PerformanceAnalyticsEngine {
  static analyze(trades: TradeRecord[], initialBalance = 10000): PerformanceReport {
    // Chronological order (oldest -> newest) for accurate drawdown & streak tracking
    const chronological = [...trades].sort((a, b) => a.exitTime - b.exitTime);

    const wins = chronological.filter(t => t.pnl > 0);
    const losses = chronological.filter(t => t.pnl <= 0);
    const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const netPnl = chronological.reduce((s, t) => s + t.pnl, 0);
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99.9 : 0);

    const avgWinningTrade = wins.length > 0 ? grossProfit / wins.length : 0;
    const avgLosingTrade = losses.length > 0 ? grossLoss / losses.length : 0;
    const winProb = chronological.length > 0 ? wins.length / chronological.length : 0;
    const expectancy = (winProb * avgWinningTrade) - ((1 - winProb) * avgLosingTrade);
    const realizedRiskReward = avgLosingTrade > 0 ? avgWinningTrade / avgLosingTrade : (avgWinningTrade > 0 ? 9.9 : 0);

    const rValues = chronological.map(t => t.rMultiple).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const avgRMultiple = rValues.length > 0 ? rValues.reduce((s, r) => s + r, 0) / rValues.length : 0;

    // Equity curve, Drawdown, Streaks, and per-trade returns
    let equity = initialBalance;
    let peak = initialBalance;
    let maxDrawdownUsd = 0;
    let maxDrawdownPercent = 0;

    let curWin = 0;
    let curLoss = 0;
    let maxConsecutiveWins = 0;
    let maxConsecutiveLosses = 0;
    const returns: number[] = [];

    for (const t of chronological) {
      const prevEq = Math.max(1, equity);
      equity += t.pnl;
      returns.push(t.pnl / prevEq);

      if (equity > peak) peak = equity;
      const ddUsd = Math.max(0, peak - equity);
      const ddPct = peak > 0 ? (ddUsd / peak) * 100 : 0;
      if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
      if (ddPct > maxDrawdownPercent) maxDrawdownPercent = ddPct;

      if (t.pnl > 0) {
        curWin += 1;
        curLoss = 0;
        if (curWin > maxConsecutiveWins) maxConsecutiveWins = curWin;
      } else {
        curLoss += 1;
        curWin = 0;
        if (curLoss > maxConsecutiveLosses) maxConsecutiveLosses = curLoss;
      }
    }

    const currentStreak: PerformanceReport['currentStreak'] = curWin > 0
      ? { type: 'WIN', count: curWin }
      : curLoss > 0
        ? { type: 'LOSS', count: curLoss }
        : { type: 'NONE', count: 0 };

    // Trade-return Sharpe & Sortino (annualized assuming ~252 trading periods/yr if sparse)
    let sharpeRatio = 0;
    let sortinoRatio = 0;
    if (returns.length >= 2) {
      const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
      const variance = returns.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / (returns.length - 1);
      const stdDev = Math.sqrt(Math.max(0, variance));
      const downsideSq = returns.reduce((s, r) => s + (r < 0 ? r * r : 0), 0) / returns.length;
      const downsideDev = Math.sqrt(downsideSq);

      const spanDays = chronological.length > 1
        ? Math.max(1, (chronological[chronological.length - 1].exitTime - chronological[0].exitTime) / 86_400_000)
        : 1;
      const tradesPerYear = Math.min(3650, Math.max(12, (chronological.length / spanDays) * 365));
      const ann = Math.sqrt(tradesPerYear);

      sharpeRatio = stdDev > 1e-10 ? Math.max(-10, Math.min(15, (mean / stdDev) * ann)) : 0;
      sortinoRatio = downsideDev > 1e-10 ? Math.max(-10, Math.min(20, (mean / downsideDev) * ann)) : (mean > 0 ? 10 : 0);
    }

    const netPnlPercent = initialBalance > 0 ? (netPnl / initialBalance) * 100 : 0;
    const calmarRatio = maxDrawdownPercent > 0 ? netPnlPercent / maxDrawdownPercent : (netPnlPercent > 0 ? 10 : 0);

    // Breakdown by strategy
    const stratMap = new Map<string, TradeRecord[]>();
    for (const t of chronological) {
      const sid = t.strategyId || 'default';
      if (!stratMap.has(sid)) stratMap.set(sid, []);
      stratMap.get(sid)!.push(t);
    }
    const byStrategy: StrategyPerformanceRow[] = [];
    for (const [strategyId, list] of stratMap.entries()) {
      const sw = list.filter(t => t.pnl > 0);
      const sl = list.filter(t => t.pnl <= 0);
      const gp = sw.reduce((s, t) => s + t.pnl, 0);
      const gl = Math.abs(sl.reduce((s, t) => s + t.pnl, 0));
      const rs = list.map(t => t.rMultiple).filter((v): v is number => typeof v === 'number');
      byStrategy.push({
        strategyId,
        trades: list.length,
        wins: sw.length,
        losses: sl.length,
        winRate: list.length > 0 ? Number(((sw.length / list.length) * 100).toFixed(2)) : 0,
        netPnl: Number(list.reduce((s, t) => s + t.pnl, 0).toFixed(2)),
        profitFactor: Number((gl > 0 ? gp / gl : (gp > 0 ? 99.9 : 0)).toFixed(2)),
        avgRMultiple: rs.length > 0 ? Number((rs.reduce((s, r) => s + r, 0) / rs.length).toFixed(2)) : 0
      });
    }
    byStrategy.sort((a, b) => b.netPnl - a.netPnl);

    // Breakdown by asset
    const byAsset: PerformanceReport['byAsset'] = {};
    for (const t of chronological) {
      const sym = t.symbol || 'UNKNOWN';
      if (!byAsset[sym]) byAsset[sym] = { trades: 0, wins: 0, winRate: 0, pnl: 0 };
      byAsset[sym].trades += 1;
      if (t.pnl > 0) byAsset[sym].wins += 1;
      byAsset[sym].pnl += t.pnl;
    }
    for (const sym of Object.keys(byAsset)) {
      const row = byAsset[sym];
      row.winRate = row.trades > 0 ? Number(((row.wins / row.trades) * 100).toFixed(1)) : 0;
      row.pnl = Number(row.pnl.toFixed(2));
    }

    // Breakdown by UTC Hour
    const hourMap = new Map<number, TradeRecord[]>();
    for (const t of chronological) {
      const hr = new Date(t.entryTime).getUTCHours();
      if (!hourMap.has(hr)) hourMap.set(hr, []);
      hourMap.get(hr)!.push(t);
    }
    const byHourUtc: TimeOfDayRow[] = [...hourMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([hourUtc, list]) => {
        const hw = list.filter(t => t.pnl > 0).length;
        return {
          hourUtc,
          label: `${String(hourUtc).padStart(2, '0')}:00 UTC`,
          trades: list.length,
          wins: hw,
          winRate: list.length > 0 ? Number(((hw / list.length) * 100).toFixed(1)) : 0,
          netPnl: Number(list.reduce((s, t) => s + t.pnl, 0).toFixed(2))
        };
      });

    return {
      totalTrades: chronological.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRate: chronological.length > 0 ? Number(((wins.length / chronological.length) * 100).toFixed(2)) : 0,
      profitFactor: Number(profitFactor.toFixed(2)),
      netPnl: Number(netPnl.toFixed(2)),
      netPnlPercent: Number(netPnlPercent.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      maxDrawdownUsd: Number(maxDrawdownUsd.toFixed(2)),
      maxDrawdownPercent: Number(maxDrawdownPercent.toFixed(2)),
      avgWinningTrade: Number(avgWinningTrade.toFixed(2)),
      avgLosingTrade: Number(avgLosingTrade.toFixed(2)),
      expectancy: Number(expectancy.toFixed(2)),
      sharpeRatio: Number(sharpeRatio.toFixed(2)),
      sortinoRatio: Number(sortinoRatio.toFixed(2)),
      calmarRatio: Number(calmarRatio.toFixed(2)),
      realizedRiskReward: Number(realizedRiskReward.toFixed(2)),
      avgRMultiple: Number(avgRMultiple.toFixed(2)),
      maxConsecutiveWins,
      maxConsecutiveLosses,
      currentStreak,
      totalFeesPaid: Number(chronological.reduce((s, t) => s + (t.feesPaid || 0), 0).toFixed(2)),
      totalSlippageCost: Number(chronological.reduce((s, t) => s + (t.slippageCost || 0), 0).toFixed(2)),
      totalSpreadCost: Number(chronological.reduce((s, t) => s + (t.spreadCost || 0), 0).toFixed(2)),
      byStrategy,
      byAsset,
      byHourUtc
    };
  }
}
