/**
 * Retest (limit) entry planning and pending-order state machine.
 *
 * Pure deterministic logic: no I/O, no clock, no randomness. Paper trading
 * only — this module places nothing and enables no live execution. It makes
 * no profit guarantee; it only refuses entries whose geometry is broken.
 *
 * Core rules:
 *  - Missing/invalid data never counts as confirmation: bad inputs produce
 *    `{ plan: null, reason }` / a non-fill status, never a silent pass.
 *  - NO LOOKAHEAD: a pending order can only fill on a bar whose index is
 *    strictly greater than `placedBarIndex`. Same-bar (or earlier) bars
 *    return PENDING with an explicit reason; they never fill.
 *  - Minimum R:R at the limit price is 2.0 and cannot be configured lower.
 *  - Cost gate reuses entryValidation: round-trip cost must be <= 15% of
 *    the stop distance (MAX_COST_TO_RISK) when a cost rate is supplied.
 *    `costRate` here is a round-trip cost fraction of price, exactly like
 *    `roundTripCostFrac` in entryValidation / computeRoundTripCostFrac in
 *    costModel (e.g. 0.0013 = 13bps round trip).
 *
 * Intra-bar event ordering in evaluatePendingOrder (documented, conservative):
 *  1. Bar opens beyond invalidation  -> INVALIDATED (gap through the zone;
 *     we do not assume a fill on the way through).
 *  2. Bar range trades into the limit -> FILLED at exactly limitPrice, even
 *     if the same bar later closes beyond invalidation (the fill happened
 *     first; the position is then managed by its stop-loss). A gap through
 *     the limit that opens above invalidation also fills at limitPrice,
 *     not at the better open — conservative.
 *  3. Close beyond invalidation (unfilled) -> INVALIDATED.
 *  4. Close beyond chaseCap away from the zone -> CHASE_CANCELLED
 *     (close-based: a wick beyond the cap that closes back does not cancel).
 *  5. Last live bar reached unfilled -> EXPIRED. The order is live for
 *     bars placedBarIndex+1 .. placedBarIndex+expiryBars inclusive, and a
 *     fill on that final bar counts. A bar arriving after that window
 *     expires the order without filling, even if its range crosses the
 *     limit (the caller skipped bars; we do not backfill).
 */

import { validateEntryLevels, MAX_COST_TO_RISK } from './entryValidation';

export type RetestDirection = 'LONG' | 'SHORT';
export type RetestZoneKind = 'FVG' | 'OB' | 'VWAP' | 'SR';

export interface RetestZone {
  low: number;
  high: number;
  kind: RetestZoneKind;
  midpoint: number;
}

export interface RetestPlan {
  direction: RetestDirection;
  limitPrice: number;
  zone: RetestZone;
  /** Close/open beyond this level means the retest thesis is dead. */
  invalidation: number;
  stopLoss: number;
  takeProfit: number;
  placedBarIndex: number;
  expiryBars: number;
  /** Price running beyond this (away from the zone) cancels the plan. */
  chaseCapPrice: number;
  grade?: string;
  riskRewardRatio: number;
  /** Round-trip cost as a fraction of stop distance; null if no costRate given. */
  costToRisk: number | null;
}

export interface PlanRetestInput {
  direction: RetestDirection;
  currentPrice: number;
  zone: { low: number; high: number; kind?: RetestZoneKind };
  atr?: number;
  stopLoss?: number;
  takeProfit?: number;
  /** Structure level alternatives to stopLoss/takeProfit. */
  structureStop?: number;
  structureTarget?: number;
  grade?: string;
  /** Required: bar index at which the plan is placed (no-lookahead anchor). */
  placedBarIndex: number;
  expiryBars?: number; // default 6
  /** EDGE (default): long buys zone high, short sells zone low. */
  limitAt?: 'EDGE' | 'MIDPOINT';
  /** Invalidation buffer beyond the zone far edge, in ATRs. Default 0.25. */
  invalidationBufferAtr?: number;
  chaseCapPrice?: number;
  /** Default chase cap distance from limit, in ATRs. Default 2.0. */
  chaseCapAtr?: number;
  /** May raise the minimum above 2.0; values below 2.0 are clamped to 2.0. */
  minRiskRewardRatio?: number;
  /** Round-trip cost fraction of price (see header). */
  costRate?: number;
  roundTripCostFrac?: number; // alias for costRate
  maxCostToRisk?: number;
}

export type PlanRetestResult =
  | { plan: RetestPlan; reason: string }
  | { plan: null; reason: string };

export const DEFAULT_EXPIRY_BARS = 6;
export const MIN_RETEST_RR = 2.0;

function isPosFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

export function planRetestEntry(input: PlanRetestInput): PlanRetestResult {
  const fail = (reason: string): PlanRetestResult => ({ plan: null, reason });
  if (!input || (input.direction !== 'LONG' && input.direction !== 'SHORT')) {
    return fail('Invalid direction: expected LONG or SHORT');
  }
  const long = input.direction === 'LONG';
  if (!isPosFinite(input.currentPrice)) {
    return fail(`Invalid current price (${input.currentPrice}): missing data never counts as confirmation`);
  }
  if (!input.zone || !isPosFinite(input.zone.low) || !isPosFinite(input.zone.high)) {
    return fail('Invalid retest zone bounds: a zone with finite positive low/high is required');
  }
  if (input.zone.low > input.zone.high) {
    return fail(`Invalid retest zone: low (${input.zone.low}) above high (${input.zone.high})`);
  }
  if (!Number.isInteger(input.placedBarIndex) || input.placedBarIndex < 0) {
    return fail(`Invalid placedBarIndex (${input.placedBarIndex}): required for no-lookahead fill evaluation`);
  }
  const expiryBars = input.expiryBars ?? DEFAULT_EXPIRY_BARS;
  if (!Number.isInteger(expiryBars) || expiryBars < 1) {
    return fail(`Invalid expiryBars (${input.expiryBars}): must be a positive integer`);
  }
  const atr = isPosFinite(input.atr) ? input.atr : 0;
  const zone: RetestZone = {
    low: input.zone.low,
    high: input.zone.high,
    kind: input.zone.kind ?? 'SR',
    midpoint: (input.zone.low + input.zone.high) / 2
  };

  // Price already through the zone: the retest thesis is already dead.
  if (long && input.currentPrice <= zone.low) {
    return fail(`Price ${input.currentPrice} already at/below zone low ${zone.low}: zone invalidated, no retest plan`);
  }
  if (!long && input.currentPrice >= zone.high) {
    return fail(`Price ${input.currentPrice} already at/above zone high ${zone.high}: zone invalidated, no retest plan`);
  }

  // Limit price: zone edge nearest incoming price, or midpoint.
  let limitPrice = input.limitAt === 'MIDPOINT'
    ? zone.midpoint
    : (long ? zone.high : zone.low);
  // Price already inside the zone: an edge limit would be marketable
  // (buy limit above market). Fall back to the midpoint if it is still on
  // the correct side of price; otherwise there is no retest edge to buy.
  if (long && input.currentPrice <= limitPrice) {
    if (zone.midpoint < input.currentPrice) limitPrice = zone.midpoint;
    else return fail(`Price ${input.currentPrice} already inside zone at/below midpoint ${zone.midpoint}: no retest edge below price`);
  }
  if (!long && input.currentPrice >= limitPrice) {
    if (zone.midpoint > input.currentPrice) limitPrice = zone.midpoint;
    else return fail(`Price ${input.currentPrice} already inside zone at/above midpoint ${zone.midpoint}: no retest edge above price`);
  }

  const bufferAtr = Number.isFinite(input.invalidationBufferAtr)
    ? Math.max(0, input.invalidationBufferAtr as number)
    : 0.25;
  const buffer = bufferAtr * atr;
  const invalidation = long ? zone.low - buffer : zone.high + buffer;

  const stopLoss = input.stopLoss ?? input.structureStop ?? invalidation;
  const takeProfit = input.takeProfit ?? input.structureTarget;
  if (!isPosFinite(stopLoss)) return fail(`Invalid stop-loss (${stopLoss})`);
  if (!isPosFinite(takeProfit)) {
    return fail('Take-profit / structure target is required: targets are never invented');
  }
  if (long && !(stopLoss < limitPrice && takeProfit > limitPrice)) {
    return fail(`Invalid SL/TP placement for LONG limit ${limitPrice}: SL ${stopLoss}, TP ${takeProfit}`);
  }
  if (!long && !(stopLoss > limitPrice && takeProfit < limitPrice)) {
    return fail(`Invalid SL/TP placement for SHORT limit ${limitPrice}: SL ${stopLoss}, TP ${takeProfit}`);
  }

  // Chase cap: beyond this, price has run away from the zone (extension).
  let chaseCapPrice: number;
  if (input.chaseCapPrice !== undefined) {
    if (!isPosFinite(input.chaseCapPrice)) return fail(`Invalid chaseCapPrice (${input.chaseCapPrice})`);
    chaseCapPrice = input.chaseCapPrice;
    if (long && chaseCapPrice <= limitPrice) return fail(`Chase cap ${chaseCapPrice} must be above LONG limit ${limitPrice}`);
    if (!long && chaseCapPrice >= limitPrice) return fail(`Chase cap ${chaseCapPrice} must be below SHORT limit ${limitPrice}`);
  } else {
    const capAtr = Number.isFinite(input.chaseCapAtr)
      ? Math.max(0, input.chaseCapAtr as number)
      : 2.0;
    const zoneHeight = zone.high - zone.low;
    const distance = atr > 0 ? capAtr * atr : (zoneHeight > 0 ? zoneHeight : limitPrice * 0.005);
    chaseCapPrice = long ? limitPrice + distance : limitPrice - distance;
  }
  if (long && input.currentPrice > chaseCapPrice) {
    return fail(`Price ${input.currentPrice} beyond chase cap ${chaseCapPrice}: extended away from zone, do not chase`);
  }
  if (!long && input.currentPrice < chaseCapPrice) {
    return fail(`Price ${input.currentPrice} beyond chase cap ${chaseCapPrice}: extended away from zone, do not chase`);
  }

  const minRr = Math.max(MIN_RETEST_RR, input.minRiskRewardRatio ?? MIN_RETEST_RR);
  const costRate = input.costRate ?? input.roundTripCostFrac;
  if (costRate !== undefined && !(Number.isFinite(costRate) && costRate >= 0)) {
    return fail(`Invalid costRate (${costRate})`);
  }
  const check = validateEntryLevels({
    side: long ? 'BUY' : 'SELL',
    entryPrice: limitPrice,
    stopLoss,
    takeProfit,
    minRiskRewardRatio: minRr,
    roundTripCostFrac: costRate ?? 0,
    maxCostToRisk: input.maxCostToRisk ?? MAX_COST_TO_RISK
  });
  if (!check.valid) {
    return fail(`Retest plan rejected at limit ${limitPrice}: ${check.reasons.join('; ')}`);
  }

  const plan: RetestPlan = {
    direction: input.direction,
    limitPrice,
    zone,
    invalidation,
    stopLoss,
    takeProfit,
    placedBarIndex: input.placedBarIndex,
    expiryBars,
    chaseCapPrice,
    grade: input.grade,
    riskRewardRatio: check.riskRewardRatio,
    costToRisk: costRate === undefined ? null : check.costToRisk
  };
  return {
    plan,
    reason: `${input.direction} retest limit ${limitPrice} at ${zone.kind} zone [${zone.low}, ${zone.high}], ` +
      `invalidation ${invalidation}, RR 1:${check.riskRewardRatio.toFixed(2)}, expires after ${expiryBars} bars`
  };
}

// ---------------------------------------------------------------------------
// Pending limit order state machine
// ---------------------------------------------------------------------------

export type PendingOrderStatus =
  | 'PENDING' | 'FILLED' | 'EXPIRED' | 'INVALIDATED' | 'CHASE_CANCELLED';

export interface PendingLimitOrder {
  plan: RetestPlan;
  status: PendingOrderStatus;
  fillPrice?: number;
  fillBarIndex?: number;
  reason?: string;
  barsWaited: number;
}

export interface RetestBar {
  index: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface PendingOrderEvaluation {
  status: PendingOrderStatus;
  fillPrice?: number;
  reason: string;
  barsWaited: number;
  /** Next state; assign this back (input order is never mutated). */
  order: PendingLimitOrder;
}

export function createPendingLimitOrder(plan: RetestPlan): PendingLimitOrder {
  return { plan, status: 'PENDING', barsWaited: 0 };
}

export function evaluatePendingOrder(
  order: PendingLimitOrder | RetestPlan,
  bar: RetestBar,
  opts?: { costRate?: number; maxCostToRisk?: number }
): PendingOrderEvaluation {
  const state: PendingLimitOrder = 'plan' in order
    ? order
    : createPendingLimitOrder(order);
  const plan = state.plan;
  const long = plan.direction === 'LONG';
  const done = (
    status: PendingOrderStatus,
    reason: string,
    barsWaited: number,
    fillPrice?: number
  ): PendingOrderEvaluation => {
    const next: PendingLimitOrder = {
      plan, status, reason, barsWaited,
      ...(fillPrice !== undefined ? { fillPrice, fillBarIndex: bar?.index } : {})
    };
    return { status, reason, barsWaited, order: next, ...(fillPrice !== undefined ? { fillPrice } : {}) };
  };

  if (state.status !== 'PENDING') {
    return {
      status: state.status,
      reason: `Order already terminal (${state.status}); no further transitions`,
      barsWaited: state.barsWaited,
      order: state,
      ...(state.fillPrice !== undefined ? { fillPrice: state.fillPrice } : {})
    };
  }
  if (!bar || !Number.isInteger(bar.index) ||
      ![bar.open, bar.high, bar.low, bar.close].every(isPosFinite) ||
      bar.high < bar.low) {
    return done('PENDING',
      'Invalid/missing bar data: missing data never counts as confirmation, order stays pending',
      state.barsWaited);
  }
  // NO LOOKAHEAD: the placement bar itself can never fill the order.
  if (bar.index <= plan.placedBarIndex) {
    return done('PENDING',
      `No-lookahead: bar index ${bar.index} <= placedBarIndex ${plan.placedBarIndex}; same-bar fills are forbidden`,
      0);
  }
  const barsWaited = bar.index - plan.placedBarIndex;
  if (barsWaited > plan.expiryBars) {
    return done('EXPIRED',
      `Expired: bar ${bar.index} is beyond the ${plan.expiryBars}-bar live window; late bars never backfill`,
      barsWaited);
  }

  // 1. Gap open beyond invalidation: invalidated before any assumed fill.
  if ((long && bar.open <= plan.invalidation) || (!long && bar.open >= plan.invalidation)) {
    return done('INVALIDATED',
      `Bar opened ${bar.open} beyond invalidation ${plan.invalidation}: zone thesis dead before fill`,
      barsWaited);
  }
  // 2. Range trades into the limit: fill at exactly the limit price.
  const tradesIntoLimit = long ? bar.low <= plan.limitPrice : bar.high >= plan.limitPrice;
  if (tradesIntoLimit) {
    if (opts?.costRate !== undefined) {
      const reval = revalidateAtFill(plan, plan.limitPrice, opts.costRate, opts.maxCostToRisk);
      if (!reval.valid) {
        return done('INVALIDATED',
          `Fill revalidation failed at ${plan.limitPrice}: ${reval.reasons.join('; ')}`,
          barsWaited);
      }
    }
    return done('FILLED',
      `Filled at limit ${plan.limitPrice} on bar ${bar.index} (${barsWaited} bar(s) after placement)`,
      barsWaited, plan.limitPrice);
  }
  // 3. Close beyond invalidation without a fill.
  if ((long && bar.close <= plan.invalidation) || (!long && bar.close >= plan.invalidation)) {
    return done('INVALIDATED',
      `Close ${bar.close} beyond invalidation ${plan.invalidation} before fill`,
      barsWaited);
  }
  // 4. Close beyond chase cap away from the zone: price ran, do not chase.
  if ((long && bar.close > plan.chaseCapPrice) || (!long && bar.close < plan.chaseCapPrice)) {
    return done('CHASE_CANCELLED',
      `Close ${bar.close} beyond chase cap ${plan.chaseCapPrice}: price ran away from zone, order cancelled`,
      barsWaited);
  }
  // 5. Final live bar reached unfilled.
  if (barsWaited >= plan.expiryBars) {
    return done('EXPIRED',
      `Expired after ${plan.expiryBars} bars without a retest fill`,
      barsWaited);
  }
  return done('PENDING',
    `Pending: bar ${bar.index} did not trade into limit ${plan.limitPrice} (${barsWaited}/${plan.expiryBars} bars waited)`,
    barsWaited);
}

// ---------------------------------------------------------------------------
// Fill revalidation + grade fallback policy
// ---------------------------------------------------------------------------

export interface FillRevalidation {
  valid: boolean;
  reasons: string[];
  riskRewardRatio: number;
  costToRisk: number;
  riskDistance: number;
  rewardDistance: number;
}

/**
 * Recompute RR/cost at the actual fill price. Rejects RR < 2, round-trip
 * cost > 15% of stop distance, fills beyond invalidation, and fills beyond
 * the chase cap (a worse-than-planned marketable fill is not the plan).
 */
export function revalidateAtFill(
  plan: RetestPlan,
  fillPrice: number,
  costRate?: number,
  maxCostToRisk?: number
): FillRevalidation {
  const long = plan.direction === 'LONG';
  const reasons: string[] = [];
  if (!isPosFinite(fillPrice)) {
    return { valid: false, reasons: [`Invalid fill price (${fillPrice})`],
      riskRewardRatio: 0, costToRisk: 0, riskDistance: 0, rewardDistance: 0 };
  }
  if ((long && fillPrice <= plan.invalidation) || (!long && fillPrice >= plan.invalidation)) {
    reasons.push(`Fill ${fillPrice} beyond invalidation ${plan.invalidation}`);
  }
  if ((long && fillPrice > plan.chaseCapPrice) || (!long && fillPrice < plan.chaseCapPrice)) {
    reasons.push(`Fill ${fillPrice} beyond chase cap ${plan.chaseCapPrice}: not the planned retest`);
  }
  if (costRate !== undefined && !(Number.isFinite(costRate) && costRate >= 0)) {
    reasons.push(`Invalid costRate (${costRate})`);
  }
  const check = validateEntryLevels({
    side: long ? 'BUY' : 'SELL',
    entryPrice: fillPrice,
    stopLoss: plan.stopLoss,
    takeProfit: plan.takeProfit,
    minRiskRewardRatio: MIN_RETEST_RR,
    roundTripCostFrac: Number.isFinite(costRate) ? (costRate as number) : 0,
    maxCostToRisk: maxCostToRisk ?? MAX_COST_TO_RISK
  });
  reasons.push(...check.reasons);
  return {
    valid: reasons.length === 0,
    reasons,
    riskRewardRatio: check.riskRewardRatio,
    costToRisk: check.costToRisk,
    riskDistance: check.riskDistance,
    rewardDistance: check.rewardDistance
  };
}

export type EntryMode =
  | 'MARKET_ALLOWED' | 'RETEST_LIMIT' | 'RETEST_REQUIRED' | 'SHADOW_ONLY' | 'NO_TRADE';

export interface EntryModeDecision {
  mode: EntryMode;
  reason: string;
  canTrade: boolean;
  shadowOnly: boolean;
}

/**
 * Fallback policy by setup grade:
 *  - A+ with a zone: retest limit (preferred even for A+).
 *  - A+ without a zone: market entry allowed (only grade that may).
 *  - A with a zone: retest limit. A without a zone: RETEST_REQUIRED, no trade.
 *  - B/C: shadow only (record the would-be trade, never execute).
 *  - Unknown/missing grade: NO_TRADE (missing data never counts as confirmation).
 */
export function entryModeForGrade(
  grade: string | undefined | null,
  hasZone: boolean
): EntryModeDecision {
  const g = typeof grade === 'string' ? grade.trim().toUpperCase() : '';
  if (g === 'A+') {
    return hasZone
      ? { mode: 'RETEST_LIMIT', canTrade: true, shadowOnly: false,
          reason: 'A+ setup with a retest zone: use the retest limit, do not chase market' }
      : { mode: 'MARKET_ALLOWED', canTrade: true, shadowOnly: false,
          reason: 'A+ setup without a retest zone: market entry allowed for A+ only' };
  }
  if (g === 'A') {
    return hasZone
      ? { mode: 'RETEST_LIMIT', canTrade: true, shadowOnly: false,
          reason: 'A setup with a retest zone: retest limit entry' }
      : { mode: 'RETEST_REQUIRED', canTrade: false, shadowOnly: false,
          reason: 'A setup without a retest zone: no trade until a zone forms; market fallback is A+ only' };
  }
  if (g === 'B' || g === 'C') {
    return { mode: 'SHADOW_ONLY', canTrade: false, shadowOnly: true,
      reason: `${g} setup: shadow only, record for autopsy but never execute` };
  }
  return { mode: 'NO_TRADE', canTrade: false, shadowOnly: false,
    reason: `Unknown/missing grade (${grade ?? 'none'}): missing data never counts as confirmation` };
}
