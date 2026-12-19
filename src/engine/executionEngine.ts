import { Candle, OrderRecord, Position, StrategySettings, TradeRecord, TradeSignal } from '../types';
import type { InstrumentConstraints } from '../connectors/exchange';
import { computeRoundTripCostFrac, ExecutionCostModel, resolveSymbolCostRates } from './costModel';
import { MlEntryGate, MlEntryPrediction, sharedMlEntryGate } from '../intelligence/mlEntryGate';
import { SetupFeatureVector } from './setupDatasetLogger';
import { sharedBrainTelemetry } from '../intelligence/brainTelemetry';
import { timeStopDecision } from './exitAutopsy';

/**
 * Quantizes a numeric value to an exchange step/tick size without floating-point drift.
 */
export function quantizeToStep(value: number, step: number, mode: 'floor' | 'round' | 'ceil' = 'floor'): number {
  if (!(step > 0) || !Number.isFinite(value)) return value;
  const inv = 1 / step;
  const scaled = value * inv;
  const snapped = mode === 'ceil'
    ? Math.ceil(scaled - 1e-12)
    : mode === 'round'
      ? Math.round(scaled)
      : Math.floor(scaled + 1e-12);
  const decimals = Math.max(0, Math.min(10, Math.ceil(-Math.log10(step))));
  return Number((snapped / inv).toFixed(decimals));
}

export interface ExecutionOpenRequest {
  symbol: string;
  side: 'LONG' | 'SHORT';
  rawPrice: number;
  quantity: number;
  availableCash: number;
  atr: number;
  stopLoss: number;
  takeProfit: number;
  reason: string;
  idempotencyKey?: string;
  strategyId?: Position['strategyId'];
  timeframe?: string;
  setupScore?: number;
  regime?: string;
  now?: number;
  instrument?: Partial<InstrumentConstraints>;
  dryRun?: boolean;
  mlGateDecision?: MlEntryPrediction;
}

export interface ExecutionOpenResult {
  executed: boolean;
  order: OrderRecord;
  position?: Position;
  cashDelta: number;
}

export interface ExecutionCloseRequest {
  position: Position;
  rawExitPrice: number;
  closeRatio?: number; // 1.0 = full close, 0.5 = 50% partial close
  atr?: number;
  exitReason: string;
  idempotencyKey?: string;
  now?: number;
}

export interface ExecutionCloseResult {
  executed: boolean;
  order: OrderRecord;
  trade?: TradeRecord;
  remainingPosition: Position | null;
  cashDelta: number;
}

export interface BarManagementDecision {
  action: 'NONE' | 'PARTIAL_TP' | 'CLOSE';
  exitReason?: string;
  exitPrice?: number;
  partialRatio?: number;
  updatedStopLoss?: number;
  stopMovedToBreakEven?: boolean;
  stopTrailed?: boolean;
}

/**
 * Manages order lifecycle (CREATED -> PENDING -> FILLED/PARTIAL/REJECTED),
 * duplicate-order idempotency, realistic fills, partial take-profits, break-even shifts,
 * and Chandelier trailing stops. Never assumes execution without explicit validation.
 */
export class ExecutionEngine {
  private recentOrderKeys = new Map<string, number>();
  private orderSeq = 0;

  constructor(private dedupWindowMs = 60_000, private mlGate: MlEntryGate = sharedMlEntryGate) {}

  async evaluateMlGate(features: SetupFeatureVector): Promise<MlEntryPrediction> {
    return this.mlGate.predictEntry(features);
  }

  private nextId(prefix: string, now: number): string {
    this.orderSeq = (this.orderSeq + 1) % 100000;
    return `${prefix}_${now}_${this.orderSeq}`;
  }

  private isDuplicateKey(key: string, now: number): boolean {
    // Prune expired keys
    for (const [k, ts] of this.recentOrderKeys.entries()) {
      if (now - ts > this.dedupWindowMs) {
        this.recentOrderKeys.delete(k);
      }
    }
    const existing = this.recentOrderKeys.get(key);
    return Boolean(existing && now - existing < this.dedupWindowMs);
  }

  executeOpen(req: ExecutionOpenRequest, settings: Partial<StrategySettings>): ExecutionOpenResult {
    const now = req.now ?? Date.now();
    const idempotencyKey = req.idempotencyKey || `${req.symbol}:OPEN:${req.side}:${Math.floor(now / 15000)}`;
    const order: OrderRecord = {
      id: this.nextId('ord', now),
      idempotencyKey,
      symbol: req.symbol,
      side: req.side,
      action: 'OPEN',
      status: 'CREATED',
      requestedPrice: req.rawPrice,
      requestedQty: req.quantity,
      filledQty: 0,
      feePaid: 0,
      slippageCost: 0,
      spreadCost: 0,
      createdAt: now,
      updatedAt: now,
      reason: req.reason
    };

    if (req.mlGateDecision && !req.mlGateDecision.approve) {
      order.status = 'REJECTED';
      order.rejectionReason = `ML Entry Gate Veto: ${req.mlGateDecision.rejectionReason || `prob=${req.mlGateDecision.winProbability}, regime=${req.mlGateDecision.regimeState}`}`;
      order.updatedAt = Date.now();
      try {
        sharedBrainTelemetry.emitPulse({
          cycleId: sharedBrainTelemetry.nextCycleId(req.symbol),
          sourceNode: 'ML_GATE',
          targetNode: 'RISK_SHIELD',
          signalType: 'RISK_VETO',
          weight: 1,
          confidence: Math.round((req.mlGateDecision.winProbability || 0) * 100),
          latencyMs: req.mlGateDecision.latencyMs || 1,
          symbol: req.symbol,
          reason: order.rejectionReason
        });
      } catch {}
      return { executed: false, order, cashDelta: 0 };
    }

    if (this.isDuplicateKey(idempotencyKey, now)) {
      order.status = 'REJECTED';
      order.rejectionReason = `Duplicate order prevented (${idempotencyKey})`;
      order.updatedAt = Date.now();
      return { executed: false, order, cashDelta: 0 };
    }

    const levelsValid = Number.isFinite(req.stopLoss) && Number.isFinite(req.takeProfit) &&
      (req.side === 'LONG'
        ? req.stopLoss < req.rawPrice && req.takeProfit > req.rawPrice
        : req.stopLoss > req.rawPrice && req.takeProfit < req.rawPrice);
    if (!(req.rawPrice > 0) || !(req.quantity > 0) || !Number.isFinite(req.rawPrice) ||
        !Number.isFinite(req.quantity) || !Number.isFinite(req.availableCash) || !levelsValid) {
      order.status = 'REJECTED';
      order.rejectionReason = !levelsValid ? 'Invalid SL/TP placement for side' : 'Invalid price, quantity or cash';
      order.updatedAt = Date.now();
      return { executed: false, order, cashDelta: 0 };
    }

    const tickSize = req.instrument?.tickSize ?? 0;
    const stepSize = req.instrument?.stepSize ?? 0;
    const minQty = req.instrument?.minQty ?? 0;
    const minNotional = req.instrument?.minNotional ?? 10;

    const quantizedPrice = tickSize > 0 ? quantizeToStep(req.rawPrice, tickSize, 'round') : req.rawPrice;
    const quantizedQty = stepSize > 0 ? quantizeToStep(req.quantity, stepSize, 'floor') : req.quantity;
    if (!(quantizedQty > 0) || (minQty > 0 && quantizedQty < minQty)) {
      order.status = 'REJECTED';
      order.rejectionReason = `Quantized quantity ${quantizedQty} below instrument minQty ${minQty || stepSize}`;
      order.updatedAt = Date.now();
      return { executed: false, order, cashDelta: 0 };
    }
    if (quantizedQty * quantizedPrice < minNotional) {
      order.status = 'REJECTED';
      order.rejectionReason = `Order notional $${(quantizedQty * quantizedPrice).toFixed(2)} below minNotional $${minNotional.toFixed(2)}`;
      order.updatedAt = Date.now();
      return { executed: false, order, cashDelta: 0 };
    }

    order.requestedPrice = quantizedPrice;
    order.requestedQty = quantizedQty;
    order.status = 'PENDING';
    const rates = resolveSymbolCostRates(req.symbol, settings);
    const costModel = new ExecutionCostModel(rates);

    const fillSide = req.side === 'LONG' ? 'BUY' : 'SELL';
    const fill = costModel.applyFill(fillSide, quantizedPrice, quantizedQty, req.atr);
    const totalOutlay = (fill.effectivePrice * quantizedQty) + fill.feeAmount;

    if (totalOutlay > req.availableCash) {
      // Scale quantity cleanly to affordable limit and re-quantize to stepSize
      const unitOutlay = fill.effectivePrice * (1 + rates.feeBps / 10000);
      const rawAffordable = unitOutlay > 0 ? (req.availableCash * 0.98) / unitOutlay : 0;
      const affordableQty = stepSize > 0 ? quantizeToStep(rawAffordable, stepSize, 'floor') : rawAffordable;
      if (!(affordableQty > 0) || (minQty > 0 && affordableQty < minQty) || affordableQty * fill.effectivePrice < minNotional) {
        order.status = 'REJECTED';
        order.rejectionReason = `Insufficient cash ($${req.availableCash.toFixed(2)} < $${totalOutlay.toFixed(2)}) or below minNotional $${minNotional.toFixed(2)}`;
        order.updatedAt = Date.now();
        return { executed: false, order, cashDelta: 0 };
      }
      const scaledFill = costModel.applyFill(fillSide, quantizedPrice, affordableQty, req.atr);
      const scaledOutlay = (scaledFill.effectivePrice * affordableQty) + scaledFill.feeAmount;
      if (scaledOutlay > req.availableCash) {
        order.status = 'REJECTED';
        order.rejectionReason = 'Insufficient cash after cost adjustment';
        order.updatedAt = Date.now();
        return { executed: false, order, cashDelta: 0 };
      }
      return this.finalizeOpen(order, req, affordableQty, scaledFill, scaledOutlay, now);
    }

    return this.finalizeOpen(order, req, quantizedQty, fill, totalOutlay, now);
  }

  private finalizeOpen(
    order: OrderRecord,
    req: ExecutionOpenRequest,
    filledQty: number,
    fill: ReturnType<ExecutionCostModel['applyFill']>,
    totalOutlay: number,
    now: number
  ): ExecutionOpenResult {
    this.recentOrderKeys.set(order.idempotencyKey, now);
    try {
      sharedBrainTelemetry.emitPulse({
        cycleId: sharedBrainTelemetry.nextCycleId(req.symbol),
        sourceNode: 'RISK_SHIELD',
        targetNode: 'EXECUTION_CORE',
        signalType: 'ORDER_FIRED',
        weight: 1,
        confidence: req.setupScore ?? 85,
        latencyMs: 0.5,
        symbol: req.symbol,
        reason: `${req.side} ${filledQty} @ ${fill.effectivePrice.toFixed(2)}`
      });
    } catch {}
    order.status = 'FILLED';
    order.effectivePrice = fill.effectivePrice;
    order.filledQty = filledQty;
    order.feePaid = Number(fill.feeAmount.toFixed(4));
    order.slippageCost = Number(fill.slippageCost.toFixed(4));
    order.spreadCost = Number(fill.spreadCost.toFixed(4));
    order.updatedAt = now;

    const tickSize = req.instrument?.tickSize ?? 0;
    const quantizedSl = tickSize > 0 ? quantizeToStep(req.stopLoss, tickSize, req.side === 'LONG' ? 'floor' : 'ceil') : req.stopLoss;
    const quantizedTp = tickSize > 0 ? quantizeToStep(req.takeProfit, tickSize, req.side === 'LONG' ? 'ceil' : 'floor') : req.takeProfit;

    const initialRisk = Math.max(
      req.rawPrice * 0.001,
      Math.abs(fill.effectivePrice - quantizedSl)
    );

    const position: Position = {
      id: this.nextId('pos', now),
      orderId: order.id,
      symbol: req.symbol,
      side: req.side,
      entryPrice: fill.effectivePrice,
      amount: filledQty,
      initialAmount: filledQty,
      entryTime: now,
      stopLoss: quantizedSl,
      takeProfit: quantizedTp,
      initialRisk,
      highestSinceEntry: fill.effectivePrice,
      lowestSinceEntry: fill.effectivePrice,
      maePrice: fill.effectivePrice,
      mfePrice: fill.effectivePrice,
      entryFeePaid: fill.feeAmount,
      entrySlippageCost: fill.slippageCost,
      entrySpreadCost: fill.spreadCost,
      partialTpTaken: false,
      partialRealizedPnl: 0,
      breakEvenActivated: false,
      strategyId: req.strategyId,
      timeframe: req.timeframe,
      setupScore: req.setupScore,
      regime: req.regime
    };

    return {
      executed: true,
      order,
      position,
      cashDelta: -totalOutlay
    };
  }

  executeClose(req: ExecutionCloseRequest, settings: Partial<StrategySettings>): ExecutionCloseResult {
    const now = req.now ?? Date.now();
    const pos = req.position;
    const ratio = Math.min(1, Math.max(0.05, req.closeRatio ?? 1));
    const isPartial = ratio < 0.999;
    const closeQty = isPartial ? pos.amount * ratio : pos.amount;
    const side = pos.side || 'LONG';
    const action: OrderRecord['action'] = isPartial ? 'PARTIAL_CLOSE' : 'CLOSE';
    const idempotencyKey = req.idempotencyKey || `${pos.id || pos.symbol}:${action}:${ratio}:${Math.floor(now / 5000)}`;

    const order: OrderRecord = {
      id: this.nextId('ord', now),
      idempotencyKey,
      symbol: pos.symbol,
      side,
      action,
      status: 'CREATED',
      requestedPrice: req.rawExitPrice,
      requestedQty: closeQty,
      filledQty: 0,
      feePaid: 0,
      slippageCost: 0,
      spreadCost: 0,
      createdAt: now,
      updatedAt: now,
      reason: req.exitReason
    };

    if (this.isDuplicateKey(idempotencyKey, now)) {
      order.status = 'REJECTED';
      order.rejectionReason = `Duplicate close prevented (${idempotencyKey})`;
      return { executed: false, order, remainingPosition: pos, cashDelta: 0 };
    }

    if (!(req.rawExitPrice > 0) || !Number.isFinite(req.rawExitPrice) || !(closeQty > 0)) {
      order.status = 'REJECTED';
      order.rejectionReason = 'Invalid exit price or quantity';
      return { executed: false, order, remainingPosition: pos, cashDelta: 0 };
    }

    order.status = 'PENDING';
    const costModel = new ExecutionCostModel(resolveSymbolCostRates(pos.symbol, settings));
    const closeSide = side === 'LONG' ? 'SELL' : 'BUY';
    const exitFill = costModel.applyFill(closeSide, req.rawExitPrice, closeQty, req.atr);

    const proportion = pos.amount > 0 ? closeQty / pos.amount : 1;
    const allocatedEntryFee = (pos.entryFeePaid || 0) * proportion;
    const allocatedEntrySlippage = (pos.entrySlippageCost || 0) * proportion;
    const allocatedEntrySpread = (pos.entrySpreadCost || 0) * proportion;

    const totalFees = allocatedEntryFee + exitFill.feeAmount;
    const totalSlippage = allocatedEntrySlippage + exitFill.slippageCost;
    const totalSpread = allocatedEntrySpread + exitFill.spreadCost;

    const grossPnl = side === 'LONG'
      ? (req.rawExitPrice - pos.entryPrice) * closeQty
      : (pos.entryPrice - req.rawExitPrice) * closeQty;
    const entryCost = (closeQty * pos.entryPrice) + allocatedEntryFee;
    const netPnl = side === 'LONG'
      ? ((exitFill.effectivePrice * closeQty) - exitFill.feeAmount) - entryCost
      : ((pos.entryPrice - exitFill.effectivePrice) * closeQty) - totalFees;
    const pnlPercent = entryCost > 0 ? (netPnl / entryCost) * 100 : 0;

    const initialRisk = pos.initialRisk || Math.max(pos.entryPrice * 0.01, Math.abs(pos.entryPrice - (pos.stopLoss || pos.entryPrice * 0.98)));
    const perUnitNetPnl = closeQty > 0 ? netPnl / closeQty : 0;
    const rMultiple = initialRisk > 0 ? perUnitNetPnl / initialRisk : 0;

    const maePrice = pos.maePrice ?? pos.entryPrice;
    const mfePrice = pos.mfePrice ?? pos.entryPrice;
    const maePercent = pos.entryPrice > 0
      ? Math.max(0, side === 'LONG' ? ((pos.entryPrice - maePrice) / pos.entryPrice) * 100 : ((maePrice - pos.entryPrice) / pos.entryPrice) * 100)
      : 0;
    const mfePercent = pos.entryPrice > 0
      ? Math.max(0, side === 'LONG' ? ((mfePrice - pos.entryPrice) / pos.entryPrice) * 100 : ((pos.entryPrice - mfePrice) / pos.entryPrice) * 100)
      : 0;

    this.recentOrderKeys.set(idempotencyKey, now);
    order.status = isPartial ? 'PARTIAL' : 'FILLED';
    order.effectivePrice = exitFill.effectivePrice;
    order.filledQty = closeQty;
    order.feePaid = Number(exitFill.feeAmount.toFixed(4));
    order.slippageCost = Number(exitFill.slippageCost.toFixed(4));
    order.spreadCost = Number(exitFill.spreadCost.toFixed(4));
    order.updatedAt = now;

    const trade: TradeRecord = {
      id: this.nextId('trd', now),
      entryTime: pos.entryTime,
      exitTime: now,
      symbol: pos.symbol,
      entryPrice: pos.entryPrice,
      exitPrice: exitFill.effectivePrice,
      amount: closeQty,
      pnl: netPnl,
      pnlPercent,
      grossPnl,
      feesPaid: Number(totalFees.toFixed(4)),
      slippageCost: Number(totalSlippage.toFixed(4)),
      spreadCost: Number(totalSpread.toFixed(4)),
      type: side,
      exitReason: req.exitReason,
      strategyId: pos.strategyId,
      timeframe: pos.timeframe,
      setupScore: pos.setupScore,
      regime: pos.regime,
      stopLoss: pos.stopLoss,
      takeProfit: pos.takeProfit,
      initialRisk,
      rMultiple: Number(rMultiple.toFixed(2)),
      partialExit: isPartial,
      positionId: pos.id,
      maePercent: Number(maePercent.toFixed(2)),
      mfePercent: Number(mfePercent.toFixed(2)),
      ...(pos.grade ? { grade: pos.grade } : {})
    };

    const cashDelta = entryCost + netPnl;
    let remainingPosition: Position | null = null;
    if (isPartial && pos.amount - closeQty > 1e-10) {
      remainingPosition = {
        ...pos,
        amount: pos.amount - closeQty,
        entryFeePaid: Math.max(0, (pos.entryFeePaid || 0) - allocatedEntryFee),
        entrySlippageCost: Math.max(0, (pos.entrySlippageCost || 0) - allocatedEntrySlippage),
        entrySpreadCost: Math.max(0, (pos.entrySpreadCost || 0) - allocatedEntrySpread),
        partialTpTaken: true,
        partialRealizedPnl: (pos.partialRealizedPnl || 0) + netPnl
      };
    }

    return {
      executed: true,
      order,
      trade,
      remainingPosition,
      cashDelta
    };
  }

  /**
   * Evaluates an open position against a bar's OHLC, managing:
   * - Intrabar SL/TP triggers (conservative SL-first if both touched in same bar)
   * - Partial Take-Profit + automatic Break-Even shift
   * - Chandelier trailing stop
   * - Fee-aware profit lock reversal (requires >= 0.6R profit so reversals don't bleed fees)
   */
  evaluatePositionBar(
    pos: Position,
    bar: Pick<Candle, 'open' | 'high' | 'low' | 'close'>,
    atr: number,
    signal: TradeSignal,
    settings: Partial<StrategySettings>
  ): BarManagementDecision {
    const side = pos.side || 'LONG';
    const initRisk = pos.initialRisk || Math.max(atr * 1.5, Math.abs(pos.entryPrice - (pos.stopLoss || pos.entryPrice - 2 * atr)));
    const useTrailing = settings.useTrailingStop !== false && !pos.manualTargetsLocked;
    const partialEnabled = settings.partialTpEnabled !== false;
    const partialTpR = Math.max(1.4, settings.partialTpR ?? 1.6);
    const partialRatio = Math.min(0.5, Math.max(0.2, settings.partialTpRatio ?? 0.4));
    const breakEvenR = Math.max(1.0, settings.breakEvenR ?? 1.2);
    const atrMult = settings.trailingStopAtrMult || 1.8;
    const roundTripCostFrac = computeRoundTripCostFrac(resolveSymbolCostRates(pos.symbol, settings));
    const roundTripCostPerUnit = pos.entryPrice * roundTripCostFrac;

    let updatedStopLoss = pos.stopLoss;
    let stopMovedToBreakEven = false;
    let stopTrailed = false;

    if (side === 'LONG') {
      if (!pos.highestSinceEntry || bar.high > pos.highestSinceEntry) pos.highestSinceEntry = bar.high;
      if (!pos.mfePrice || bar.high > pos.mfePrice) pos.mfePrice = bar.high;
      if (!pos.maePrice || bar.low < pos.maePrice) pos.maePrice = bar.low;

      // 1. Check SL first (conservative intrabar priority)
      if (updatedStopLoss !== undefined && bar.low <= updatedStopLoss) {
        const exitPrice = Math.min(bar.open, updatedStopLoss);
        return {
          action: 'CLOSE',
          exitReason: updatedStopLoss >= pos.entryPrice
            ? `Trailing/BE Stop Hit (${updatedStopLoss.toFixed(2)})`
            : `Stop Loss Hit (${updatedStopLoss.toFixed(2)})`,
          exitPrice
        };
      }

      // 2. Check full Take-Profit
      if (pos.takeProfit !== undefined && bar.high >= pos.takeProfit) {
        return {
          action: 'CLOSE',
          exitReason: `Take Profit Hit (${pos.takeProfit.toFixed(2)})`,
          exitPrice: Math.max(bar.open, pos.takeProfit)
        };
      }

      // 3. Check Partial Take-Profit (at +partialTpR)
      const partialPrice = pos.entryPrice + initRisk * partialTpR;
      if (partialEnabled && !pos.partialTpTaken && bar.high >= partialPrice && (pos.takeProfit === undefined || partialPrice < pos.takeProfit)) {
        const beStop = pos.entryPrice * (1 + Math.max(0.002, roundTripCostFrac * 1.1));
        if (updatedStopLoss === undefined || beStop > updatedStopLoss) {
          updatedStopLoss = beStop;
          stopMovedToBreakEven = true;
        }
        return {
          action: 'PARTIAL_TP',
          exitReason: `Partial TP (${(partialRatio * 100).toFixed(0)}% @ +${partialTpR}R)`,
          exitPrice: Math.max(bar.open, partialPrice),
          partialRatio,
          updatedStopLoss,
          stopMovedToBreakEven
        };
      }

      // 4. Break-Even & Chandelier Trailing Stop
      const profitDist = (pos.highestSinceEntry ?? bar.high) - pos.entryPrice;
      if (useTrailing) {
        if (profitDist >= initRisk * Math.max(1.25, breakEvenR + 0.25)) {
          const beFloor = pos.entryPrice * (1 + Math.max(0.002, roundTripCostFrac * 1.1));
          const trail = Math.max(beFloor, (pos.highestSinceEntry ?? bar.high) - atrMult * atr);
          if (updatedStopLoss === undefined || trail > updatedStopLoss) {
            updatedStopLoss = trail;
            stopTrailed = true;
          }
        } else if (profitDist >= initRisk * breakEvenR) {
          const beStop = pos.entryPrice * (1 + Math.max(0.002, roundTripCostFrac * 1.1));
          if (updatedStopLoss === undefined || beStop > updatedStopLoss) {
            updatedStopLoss = beStop;
            stopMovedToBreakEven = true;
          }
        }
      }

      // 4b. A stop raised on this bar must survive this bar (conservative path)
      if (updatedStopLoss !== undefined && updatedStopLoss !== pos.stopLoss && bar.low <= updatedStopLoss) {
        return {
          action: 'CLOSE',
          exitReason: `Trailing/BE Stop Hit (${updatedStopLoss.toFixed(2)})`,
          exitPrice: updatedStopLoss,
          updatedStopLoss
        };
      }

      // 5. Net-profit-aware reversal exit (>= 1.25R net; earlier locks choked winners)
      const netMovePerUnit = (bar.close - pos.entryPrice) - roundTripCostPerUnit;
      if (signal.type === 'SELL' && netMovePerUnit >= Math.max(initRisk * 1.25, roundTripCostPerUnit * 2.5)) {
        return {
          action: 'CLOSE',
          exitReason: `Profit Lock Reversal: ${signal.reason}`,
          exitPrice: bar.close,
          updatedStopLoss
        };
      }

      // 6. Optional Time-Stop Exit (only if bestR < 0.5R after maxBars)
      if (settings.timeStopBars && settings.timeStopBars > 0 && Number.isFinite(pos.barsHeld)) {
        const bestR = pos.mfePrice !== undefined && initRisk > 0 ? (pos.mfePrice - pos.entryPrice) / initRisk : undefined;
        const ts = timeStopDecision({ barsHeld: pos.barsHeld as number, maxBars: settings.timeStopBars, bestR });
        if (ts.exit) {
          return { action: 'CLOSE', exitReason: `TIME_STOP: ${ts.reason}`, exitPrice: bar.close, updatedStopLoss };
        }
      }
    } else {
      if (!pos.lowestSinceEntry || bar.low < pos.lowestSinceEntry) pos.lowestSinceEntry = bar.low;
      if (!pos.mfePrice || bar.low < pos.mfePrice) pos.mfePrice = bar.low;
      if (!pos.maePrice || bar.high > pos.maePrice) pos.maePrice = bar.high;

      // 1. Check SL first
      if (updatedStopLoss !== undefined && bar.high >= updatedStopLoss) {
        const exitPrice = Math.max(bar.open, updatedStopLoss);
        return {
          action: 'CLOSE',
          exitReason: updatedStopLoss <= pos.entryPrice
            ? `Trailing/BE Stop Hit (${updatedStopLoss.toFixed(2)})`
            : `Stop Loss Hit (${updatedStopLoss.toFixed(2)})`,
          exitPrice
        };
      }

      // 2. Check full Take-Profit
      if (pos.takeProfit !== undefined && bar.low <= pos.takeProfit) {
        return {
          action: 'CLOSE',
          exitReason: `Take Profit Hit (${pos.takeProfit.toFixed(2)})`,
          exitPrice: Math.min(bar.open, pos.takeProfit)
        };
      }

      // 3. Partial Take-Profit
      const partialPrice = pos.entryPrice - initRisk * partialTpR;
      if (partialEnabled && !pos.partialTpTaken && bar.low <= partialPrice && (pos.takeProfit === undefined || partialPrice > pos.takeProfit)) {
        const beStop = pos.entryPrice * (1 - Math.max(0.002, roundTripCostFrac * 1.1));
        if (updatedStopLoss === undefined || beStop < updatedStopLoss) {
          updatedStopLoss = beStop;
          stopMovedToBreakEven = true;
        }
        return {
          action: 'PARTIAL_TP',
          exitReason: `Partial TP (${(partialRatio * 100).toFixed(0)}% @ +${partialTpR}R)`,
          exitPrice: Math.min(bar.open, partialPrice),
          partialRatio,
          updatedStopLoss,
          stopMovedToBreakEven
        };
      }

      // 4. Break-Even & Chandelier Trailing Stop
      const profitDist = pos.entryPrice - (pos.lowestSinceEntry ?? bar.low);
      if (useTrailing) {
        if (profitDist >= initRisk * Math.max(1.25, breakEvenR + 0.25)) {
          const beCeiling = pos.entryPrice * (1 - Math.max(0.002, roundTripCostFrac * 1.1));
          const trail = Math.min(beCeiling, (pos.lowestSinceEntry ?? bar.low) + atrMult * atr);
          if (updatedStopLoss === undefined || trail < updatedStopLoss) {
            updatedStopLoss = trail;
            stopTrailed = true;
          }
        } else if (profitDist >= initRisk * breakEvenR) {
          const beStop = pos.entryPrice * (1 - Math.max(0.002, roundTripCostFrac * 1.1));
          if (updatedStopLoss === undefined || beStop < updatedStopLoss) {
            updatedStopLoss = beStop;
            stopMovedToBreakEven = true;
          }
        }
      }

      if (updatedStopLoss !== undefined && updatedStopLoss !== pos.stopLoss && bar.high >= updatedStopLoss) {
        return {
          action: 'CLOSE',
          exitReason: `Trailing/BE Stop Hit (${updatedStopLoss.toFixed(2)})`,
          exitPrice: updatedStopLoss,
          updatedStopLoss
        };
      }

      // 5. Net-profit-aware reversal exit
      const netMovePerUnit = (pos.entryPrice - bar.close) - roundTripCostPerUnit;
      if (signal.type === 'BUY' && netMovePerUnit >= Math.max(initRisk * 1.25, roundTripCostPerUnit * 2.5)) {
        return {
          action: 'CLOSE',
          exitReason: `Profit Lock Reversal: ${signal.reason}`,
          exitPrice: bar.close,
          updatedStopLoss
        };
      }

      // 6. Optional Time-Stop Exit (only if bestR < 0.5R after maxBars)
      if (settings.timeStopBars && settings.timeStopBars > 0 && Number.isFinite(pos.barsHeld)) {
        const bestR = pos.mfePrice !== undefined && initRisk > 0 ? (pos.entryPrice - pos.mfePrice) / initRisk : undefined;
        const ts = timeStopDecision({ barsHeld: pos.barsHeld as number, maxBars: settings.timeStopBars, bestR });
        if (ts.exit) {
          return { action: 'CLOSE', exitReason: `TIME_STOP: ${ts.reason}`, exitPrice: bar.close, updatedStopLoss };
        }
      }
    }

    return {
      action: 'NONE',
      updatedStopLoss,
      stopMovedToBreakEven,
      stopTrailed
    };
  }
}
