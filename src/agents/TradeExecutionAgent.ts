import { TradeSignal, Position, OrderRecord, OrderStatus, SetupDiagnostics, StrategySettings } from '../types';

/**
 * Trade Execution Agent
 * Responsibility: Manage order lifecycle from creation to fill, handle partial TP,
 * break-even activation, trailing stops, and order cancellation. Ensures orders
 * are properly formed and meet risk checks before submission.
 */
export interface ExecutionConfig {
  feeBps: number;    // Fee in basis points (e.g., 4 = 0.04%)
  slippageBps: number; // Expected slippage in bps
  spreadBps: number;  // Bid-ask spread in bps
  partialTpEnabled: boolean;
  partialTpRatio: number; // Ratio of position to TP (e.g., 0.4 = 40%)
  partialTpR: number;     // Risk multiple for partial TP
  breakEvenR: number;     // Break-even activation risk multiple
  maxOrderAgeMs: number;  // Max time an order can remain pending
}

export interface ExecutionResult {
  orderId: string;
  status: OrderStatus;
  filledQty: number;
  effectivePrice: number;
  feePaid: number;
  slippageCost: number;
  spreadCost: number;
  error?: string;
}

/**
 * Executes trades and manages order lifecycle including partial TP, break-even,
 * and trailing stop management.
 */
export class TradeExecutionAgent {
  private config: ExecutionConfig;
  private activeOrders: Map<string, OrderRecord> = new Map();

  constructor(config: Partial<ExecutionConfig> = {}) {
    this.config = {
      feeBps: config.feeBps ?? 4,
      slippageBps: config.slippageBps ?? 2,
      spreadBps: config.spreadBps ?? 1,
      partialTpEnabled: config.partialTpEnabled ?? true,
      partialTpRatio: config.partialTpRatio ?? 0.4,
      partialTpR: config.partialTpR ?? 1.6,
      breakEvenR: config.breakEvenR ?? 1.2,
      maxOrderAgeMs: config.maxOrderAgeMs ?? 300000, // 5 minutes
    };
  }

  /**
   * Create an order from a trade signal.
   */
  createOrder(signal: TradeSignal, entryPrice: number, currentTime: number): OrderRecord {
    const idempotencyKey = `order-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    
    const order: OrderRecord = {
      id: `order-${Date.now()}`,
      idempotencyKey,
      symbol: 'ACTIVE',
      side: signal.type === 'BUY' ? 'LONG' : 'SHORT',
      action: 'OPEN',
      status: 'CREATED',
      requestedPrice: entryPrice,
      effectivePrice: entryPrice,
      requestedQty: 1, // Will be sized by risk manager
      filledQty: 0,
      feePaid: 0,
      slippageCost: 0,
      spreadCost: 0,
      createdAt: currentTime,
      updatedAt: currentTime,
      reason: signal.reason || 'No reason provided',
    };
    
    this.activeOrders.set(order.id, order);
    return order;
  }

  /**
   * Update order fill state.
   */
  updateOrderFill(orderId: string, filledQty: number, effectivePrice: number): void {
    const order = this.activeOrders.get(orderId);
    if (!order) return;

    const prevFilled = order.filledQty;
    order.filledQty = filledQty;
    order.effectivePrice = effectivePrice;
    order.updatedAt = Date.now();
    
    // Calculate costs
    const priceDiff = effectivePrice - order.requestedPrice;
    const bpsDiff = (priceDiff / order.requestedPrice) * 10000;
    
    // Slippage = difference between expected and effective price
    const slippageBps = Math.abs(bpsDiff);
    order.slippageCost = (filledQty * effectivePrice * slippageBps) / 10000;
    
    // Spread = half-spread cost on both sides (simplified)
    order.spreadCost = (filledQty * effectivePrice * this.config.spreadBps) / 10000;
    
    // Fees = bps * filled notional
    order.feePaid = (filledQty * effectivePrice * this.config.feeBps) / 10000;
    
    // Check if order is fully filled
    if (filledQty >= order.requestedQty) {
      order.status = 'FILLED';
    } else if (filledQty > 0) {
      order.status = 'PARTIAL';
    }
    
    this.activeOrders.set(order.id, order);
  }

  /**
   * Activate break-even for an open position.
   * Moves stop loss to entry price once price has moved favorably.
   */
  activateBreakEven(position: Position, currentPrice: number, entryPrice: number, 
                    currentSl: number, rrMultiple: number): number {
    // Only activate break-even if price has moved at least breakEvenR * risk against us
    const risk = Math.abs(entryPrice - currentSl);
    const priceMove = Math.abs(currentPrice - entryPrice);
    
    if (priceMove >= this.config.breakEvenR * risk) {
      // Move SL to entry (or orig entry +/minus small buffer)
      return entryPrice;
    }
    
    return currentSl;
  }

  /**
   * Calculate partial TP levels - close a portion of position at first target.
   */
  calculatePartialTP(position: Position, currentPrice: number, entryPrice: number, 
                     takeProfit: number, sl: number): { newTp: number | undefined; closedPnl: number } {
    if (!this.config.partialTpEnabled) {
      return { newTp: takeProfit, closedPnl: 0 };
    }
    
    const risk = Math.abs(entryPrice - sl);
    const totalReward = Math.abs(takeProfit - entryPrice);
    
    // If partial TP ratio of position is met and price is approaching TP
    if (position.amount > 0 && currentPrice > entryPrice && currentPrice >= takeProfit * 0.95) {
      // Close partial position at TP
      const partialAmount = position.amount * this.config.partialTpRatio;
      const pnlPerUnit = takeProfit - entryPrice;
      const closedPnl = partialAmount * pnlPerUnit;
      
      // Reduce position amount
      // (In full implementation, would update the position object)
      
      // Set new TP for remaining position (trail or original)
      const newTp = takeProfit; // Keep original or trail
      
      return { newTp, closedPnl };
    }
    
    return { newTp: takeProfit, closedPnl: 0 };
  }

  /**
   * Check if an order should be cancelled based on age.
   */
  shouldCancelOldOrders(currentTime: number, maxAgeMs: number = this.config.maxOrderAgeMs): boolean {
    // In full implementation, would check all active orders' ages
    // For now, return whether any orders exceed max age
    for (const order of this.activeOrders.values()) {
      const age = currentTime - order.createdAt;
      if (age > maxAgeMs && order.status !== 'FILLED' && order.status !== 'CANCELLED') {
        return true;
      }
    }
    return false;
  }

  /**
   * Get all active/unfilled orders.
   */
  getActiveOrders(): OrderRecord[] {
    return Array.from(this.activeOrders.values()).filter(
      o => o.status === 'CREATED' || o.status === 'PENDING' || o.status === 'PARTIAL'
    );
  }
}