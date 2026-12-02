import { Position } from '../types';

export interface PositionValuation {
  symbol: string;
  side: 'LONG' | 'SHORT';
  amount: number;
  entryPrice: number;
  markPrice: number;
  lockedMargin: number;
  unrealizedPnl: number;
  notionalValue: number;
}

export interface PortfolioSnapshot {
  cashBalance: number;
  usedMargin: number;
  unrealizedPnl: number;
  equity: number;
  unrealizedPnlPercent: number;
  totalNotionalExposure: number;
  openPositionCount: number;
  valuations: Record<string, PositionValuation>;
  lastReconciledAt: number;
}

/**
 * Event-Driven Incremental Portfolio Calculation Engine.
 * Updates only the affected symbol on price ticks in O(1) time while supporting
 * periodic full reconciliation against authoritative cash & position state.
 */
export class IncrementalPortfolioEngine {
  private cashBalance = 0;
  private valuations = new Map<string, PositionValuation>();
  private totalUsedMargin = 0;
  private totalUnrealizedPnl = 0;
  private totalNotional = 0;
  private lastReconciledAt = 0;

  reconcile(cashBalance: number, positions: Position[], priceBySymbol: Record<string, number> = {}): PortfolioSnapshot {
    this.cashBalance = Number.isFinite(cashBalance) ? cashBalance : 0;
    this.valuations.clear();
    let usedMargin = 0;
    let unrealized = 0;
    let notional = 0;

    for (const p of positions) {
      const side = p.side || 'LONG';
      const mark = Number.isFinite(priceBySymbol[p.symbol]) && priceBySymbol[p.symbol] > 0
        ? priceBySymbol[p.symbol]
        : p.entryPrice;
      const posMargin = (p.amount * p.entryPrice) + (p.entryFeePaid || 0);
      const posUnrealized = side === 'SHORT'
        ? (p.entryPrice - mark) * p.amount
        : (mark - p.entryPrice) * p.amount;
      const posNotional = p.amount * mark;

      this.valuations.set(p.symbol, {
        symbol: p.symbol,
        side,
        amount: p.amount,
        entryPrice: p.entryPrice,
        markPrice: mark,
        lockedMargin: posMargin,
        unrealizedPnl: posUnrealized,
        notionalValue: posNotional
      });

      usedMargin += posMargin;
      unrealized += posUnrealized;
      notional += posNotional;
    }

    this.totalUsedMargin = usedMargin;
    this.totalUnrealizedPnl = unrealized;
    this.totalNotional = notional;
    this.lastReconciledAt = Date.now();
    return this.getSnapshot();
  }

  /**
   * O(1) incremental mark-price update for a single symbol without iterating all positions.
   */
  updateMarkPrice(symbol: string, markPrice: number): PortfolioSnapshot {
    if (!Number.isFinite(markPrice) || markPrice <= 0) return this.getSnapshot();
    const cur = this.valuations.get(symbol);
    if (!cur) return this.getSnapshot();

    const newUnrealized = cur.side === 'SHORT'
      ? (cur.entryPrice - markPrice) * cur.amount
      : (markPrice - cur.entryPrice) * cur.amount;
    const newNotional = cur.amount * markPrice;

    this.totalUnrealizedPnl += (newUnrealized - cur.unrealizedPnl);
    this.totalNotional += (newNotional - cur.notionalValue);

    cur.markPrice = markPrice;
    cur.unrealizedPnl = newUnrealized;
    cur.notionalValue = newNotional;

    return this.getSnapshot();
  }

  getSnapshot(): PortfolioSnapshot {
    const equity = this.cashBalance + this.totalUsedMargin + this.totalUnrealizedPnl;
    const base = this.cashBalance + this.totalUsedMargin;
    const unrealizedPnlPercent = base > 0 ? (this.totalUnrealizedPnl / base) * 100 : 0;
    const vals: Record<string, PositionValuation> = {};
    for (const [k, v] of this.valuations.entries()) {
      vals[k] = { ...v };
    }
    return {
      cashBalance: this.cashBalance,
      usedMargin: this.totalUsedMargin,
      unrealizedPnl: this.totalUnrealizedPnl,
      equity,
      unrealizedPnlPercent,
      totalNotionalExposure: this.totalNotional,
      openPositionCount: this.valuations.size,
      valuations: vals,
      lastReconciledAt: this.lastReconciledAt
    };
  }
}
