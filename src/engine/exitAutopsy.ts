/**
 * Exit autopsy: MFE/MAE tracking in R, aggregate capture statistics,
 * time-stop decision, let-winners-run exit-rule validation, and the two
 * top-tier guardrails (never average a loser, never widen a stop).
 *
 * Pure deterministic logic: no I/O. Paper trading only; nothing here places
 * or modifies a real order, and nothing here guarantees profit. Missing
 * data never counts as confirmation: unknown values are excluded from
 * averages (never treated as zero) and unverifiable adds are blocked.
 */

export type ExitDirection = 'LONG' | 'SHORT';

// ---------------------------------------------------------------------------
// MFE / MAE tracker
// ---------------------------------------------------------------------------

export interface MfeMaeSnapshot {
  entryPrice: number;
  direction: ExitDirection;
  stopLoss: number;
  riskDistance: number;
  /** Max favorable excursion in R, >= 0. */
  mfeR: number;
  /** Max adverse excursion in R, >= 0. */
  maeR: number;
  realizedR: number | null;
  /** realizedR / mfeR; null when realizedR unknown or mfeR is 0. Not clamped:
   *  negative for losers that first went favorable, >1 if exit beat the
   *  tracked high/low (e.g. intrabar exit) — autopsy should show it raw. */
  captureRatio: number | null;
  barsTracked: number;
}

export class MfeMaeTracker {
  readonly entryPrice: number;
  readonly direction: ExitDirection;
  readonly stopLoss: number;
  readonly riskDistance: number;
  private mfeR = 0;
  private maeR = 0;
  private barsTracked = 0;

  constructor(entryPrice: number, direction: ExitDirection, stopLoss: number) {
    if (!(Number.isFinite(entryPrice) && entryPrice > 0) ||
        !(Number.isFinite(stopLoss) && stopLoss > 0)) {
      throw new RangeError(`MfeMaeTracker: invalid entry/stop (${entryPrice}/${stopLoss})`);
    }
    if (direction !== 'LONG' && direction !== 'SHORT') {
      throw new RangeError(`MfeMaeTracker: invalid direction (${direction})`);
    }
    const risk = Math.abs(entryPrice - stopLoss);
    if (!(risk > 0)) {
      throw new RangeError('MfeMaeTracker: stop-loss equals entry, risk distance is zero');
    }
    if ((direction === 'LONG' && stopLoss > entryPrice) ||
        (direction === 'SHORT' && stopLoss < entryPrice)) {
      throw new RangeError(
        `MfeMaeTracker: stop-loss ${stopLoss} on wrong side of ${direction} entry ${entryPrice}`);
    }
    this.entryPrice = entryPrice;
    this.direction = direction;
    this.stopLoss = stopLoss;
    this.riskDistance = risk;
  }

  static init(entryPrice: number, direction: ExitDirection, stopLoss: number): MfeMaeTracker {
    return new MfeMaeTracker(entryPrice, direction, stopLoss);
  }

  /**
   * Feed one bar's high/low. Invalid/missing extremes are ignored (missing
   * data never counts as excursion). Returns the running {mfeR, maeR}.
   */
  update(high: number, low: number): { mfeR: number; maeR: number } {
    const long = this.direction === 'LONG';
    let counted = false;
    if (Number.isFinite(high) && high > 0) {
      // Long: high drives MFE. Short: high drives MAE.
      const excursionR = (high - this.entryPrice) / this.riskDistance;
      if (long) this.mfeR = Math.max(this.mfeR, excursionR, 0);
      else this.maeR = Math.max(this.maeR, excursionR, 0);
      counted = true;
    }
    if (Number.isFinite(low) && low > 0) {
      // Long: low drives MAE. Short: low drives MFE.
      const excursionR = (this.entryPrice - low) / this.riskDistance;
      if (long) this.maeR = Math.max(this.maeR, excursionR, 0);
      else this.mfeR = Math.max(this.mfeR, excursionR, 0);
      counted = true;
    }
    if (counted) this.barsTracked += 1;
    return { mfeR: this.mfeR, maeR: this.maeR };
  }

  updateBar(bar: { high: number; low: number }): { mfeR: number; maeR: number } {
    return this.update(bar?.high, bar?.low);
  }

  snapshot(realizedR?: number): MfeMaeSnapshot {
    const realized = Number.isFinite(realizedR) ? (realizedR as number) : null;
    return {
      entryPrice: this.entryPrice,
      direction: this.direction,
      stopLoss: this.stopLoss,
      riskDistance: this.riskDistance,
      mfeR: this.mfeR,
      maeR: this.maeR,
      realizedR: realized,
      captureRatio: realized !== null && this.mfeR > 0 ? realized / this.mfeR : null,
      barsTracked: this.barsTracked
    };
  }
}

export function createMfeMaeTracker(
  entryPrice: number, direction: ExitDirection, stopLoss: number
): MfeMaeTracker {
  return new MfeMaeTracker(entryPrice, direction, stopLoss);
}

// ---------------------------------------------------------------------------
// Aggregate autopsy
// ---------------------------------------------------------------------------

export interface AutopsyTrade {
  realizedR: number;
  mfeR?: number;
  maeR?: number;
  won?: boolean;
}

export interface AutopsyAggregate {
  count: number;
  wins: number;
  losses: number;
  breakevens: number;
  /** Trades skipped for non-finite realizedR (never counted as zero). */
  skipped: number;
  winRate: number | null;
  avgRealizedR: number | null;
  avgMfeRWinners: number | null;
  avgMfeRLosers: number | null;
  avgMaeR: number | null;
  avgMaeRWinners: number | null;
  avgMaeRLosers: number | null;
  /** Mean realizedR/mfeR over all trades with mfeR > 0 (losers included,
   *  so this can be negative — that is the point of the autopsy). */
  avgCaptureRatio: number | null;
  avgCaptureRatioWinners: number | null;
}

function avg(values: number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Aggregate closed trades. Empty input returns explicit zeros/nulls.
 * A trade is a winner when `won` is true, else by realizedR sign;
 * realizedR exactly 0 is a breakeven bucket of its own. Missing mfeR/maeR
 * excludes the trade from that average only.
 */
export function aggregateAutopsy(closedTrades: AutopsyTrade[]): AutopsyAggregate {
  const trades = Array.isArray(closedTrades) ? closedTrades : [];
  let skipped = 0;
  const usable = trades.filter(t => {
    const ok = t && Number.isFinite(t.realizedR);
    if (!ok) skipped += 1;
    return ok;
  });
  const isWin = (t: AutopsyTrade) =>
    t.realizedR !== 0 && (typeof t.won === 'boolean' ? t.won : t.realizedR > 0);
  const winners = usable.filter(isWin);
  const losers = usable.filter(t => t.realizedR !== 0 && !isWin(t));
  const breakevens = usable.filter(t => t.realizedR === 0);
  const pick = (list: AutopsyTrade[], key: 'mfeR' | 'maeR') =>
    list.map(t => t[key]).filter((v): v is number => Number.isFinite(v));
  const capture = (list: AutopsyTrade[]) =>
    list.filter(t => Number.isFinite(t.mfeR) && (t.mfeR as number) > 0)
        .map(t => t.realizedR / (t.mfeR as number));

  return {
    count: usable.length,
    wins: winners.length,
    losses: losers.length,
    breakevens: breakevens.length,
    skipped,
    winRate: usable.length === 0 ? null : winners.length / usable.length,
    avgRealizedR: avg(usable.map(t => t.realizedR)),
    avgMfeRWinners: avg(pick(winners, 'mfeR')),
    avgMfeRLosers: avg(pick(losers, 'mfeR')),
    avgMaeR: avg(pick(usable, 'maeR')),
    avgMaeRWinners: avg(pick(winners, 'maeR')),
    avgMaeRLosers: avg(pick(losers, 'maeR')),
    avgCaptureRatio: avg(capture(usable)),
    avgCaptureRatioWinners: avg(capture(winners))
  };
}

// ---------------------------------------------------------------------------
// Time stop
// ---------------------------------------------------------------------------

export interface TimeStopInput {
  barsHeld: number;
  maxBars: number;
  /** Best excursion so far in R (MFE). Alias: mfeR. */
  bestR?: number;
  mfeR?: number;
  thresholdR?: number; // default 0.5
}

export interface TimeStopDecision {
  exit: boolean;
  reason: string;
  barsHeld: number;
  maxBars: number;
  bestR: number | null;
  thresholdR: number;
}

/**
 * Exit a trade that has had its time and shown nothing: barsHeld >= maxBars
 * AND bestR < thresholdR. Never triggers once bestR >= thresholdR (the trade
 * proved itself; structure/ATR trailing owns it from there). Unknown bestR
 * never triggers — missing data is not evidence the trade failed.
 */
export function timeStopDecision(input: TimeStopInput): TimeStopDecision {
  const thresholdR = Number.isFinite(input?.thresholdR) ? (input.thresholdR as number) : 0.5;
  const bestRaw = input?.bestR ?? input?.mfeR;
  const bestR = Number.isFinite(bestRaw) ? (bestRaw as number) : null;
  const base = { barsHeld: input?.barsHeld, maxBars: input?.maxBars, bestR, thresholdR };
  if (!Number.isFinite(input?.barsHeld) || !Number.isFinite(input?.maxBars) ||
      (input?.maxBars as number) < 1) {
    return { ...base, exit: false,
      reason: 'Invalid time-stop config (barsHeld/maxBars): no exit on missing data' };
  }
  if (bestR !== null && bestR >= thresholdR) {
    return { ...base, exit: false,
      reason: `Best excursion ${bestR.toFixed(2)}R >= threshold ${thresholdR}R: time stop never triggers, let it run` };
  }
  if ((input.barsHeld as number) < (input.maxBars as number)) {
    return { ...base, exit: false,
      reason: `Held ${input.barsHeld}/${input.maxBars} bars: time stop not reached` };
  }
  if (bestR === null) {
    return { ...base, exit: false,
      reason: 'Time reached but bestR unknown: missing data never counts as failure evidence' };
  }
  return { ...base, exit: true,
    reason: `Time stop: held ${input.barsHeld} bars with best excursion ${bestR.toFixed(2)}R < ${thresholdR}R` };
}

// ---------------------------------------------------------------------------
// Let-winners-run exit-rule validation
// ---------------------------------------------------------------------------

export const MIN_PARTIAL_TP_R = 1.4;
export const MIN_BREAK_EVEN_R = 1.0;
export const MIN_TRAILING_START_R = 2.0;

export interface ExitRules {
  partialTpR?: number;
  breakEvenR?: number;
  trailingStartR?: number;
}

export interface ExitRuleValidation {
  valid: boolean;
  violations: string[];
  warnings: string[];
}

/**
 * Winners must be allowed to run: no partial take-profit before 1.4R, no
 * break-even move before 1.0R, no trailing stop before 2R (trailing is by
 * structure/ATR after 2R). Unconfigured rules are warnings, not violations
 * (e.g. deliberately taking no partial is let-winners-run friendly);
 * configured-but-invalid values are violations.
 */
export function validateExitRules(rules: ExitRules): ExitRuleValidation {
  const violations: string[] = [];
  const warnings: string[] = [];
  const check = (
    value: number | undefined, min: number, label: string, why: string
  ) => {
    if (value === undefined) {
      warnings.push(`${label} not configured`);
    } else if (!Number.isFinite(value) || value <= 0) {
      violations.push(`${label} invalid (${value})`);
    } else if (value + 1e-9 < min) {
      violations.push(`${label} at ${value}R is before ${min}R: ${why}`);
    }
  };
  check(rules?.partialTpR, MIN_PARTIAL_TP_R, 'Partial TP',
    'partial before 1.4R caps winners below the payoff the entry RR promised');
  check(rules?.breakEvenR, MIN_BREAK_EVEN_R, 'Break-even move',
    'moving to break-even before 1.0R gets shaken out by normal noise');
  check(rules?.trailingStartR, MIN_TRAILING_START_R, 'Trailing stop',
    'trailing starts only after 2R, by structure/ATR');
  return { valid: violations.length === 0, violations, warnings };
}

// ---------------------------------------------------------------------------
// Top-tier guardrails
// ---------------------------------------------------------------------------

export interface OpenPositionLike {
  symbol: string;
  direction?: string;
  side?: string;
  type?: string;
  entryPrice?: number;
  currentPrice?: number;
  markPrice?: number;
  unrealizedR?: number;
  unrealizedPnl?: number;
  pnl?: number;
}

export interface CandidateLike {
  symbol: string;
  direction?: string;
  side?: string;
  type?: string;
}

export interface GuardrailDecision {
  allowed: boolean;
  reason: string;
}

function normalizeDirection(raw?: string): ExitDirection | null {
  const d = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (d === 'LONG' || d === 'BUY') return 'LONG';
  if (d === 'SHORT' || d === 'SELL') return 'SHORT';
  return null;
}

/**
 * Never average a loser: adding to the same symbol+direction is blocked
 * while the open position is losing. With `strict: true`, any same
 * symbol+direction add is blocked regardless of P&L. If P&L cannot be
 * determined from unrealizedR / pnl / current-vs-entry price, the add is
 * blocked — missing data never counts as "not losing". Different symbol or
 * opposite direction is not averaging (other risk gates still apply).
 */
export function validateNoAverageLoser(
  openPosition: OpenPositionLike | OpenPositionLike[] | null | undefined,
  candidate: CandidateLike,
  opts?: { strict?: boolean }
): GuardrailDecision {
  const positions = (Array.isArray(openPosition)
    ? openPosition
    : openPosition ? [openPosition] : []);
  if (positions.length === 0) {
    return { allowed: true, reason: 'No open position: not an add' };
  }
  const candDir = normalizeDirection(candidate?.direction ?? candidate?.side ?? candidate?.type);
  const candSymbol = typeof candidate?.symbol === 'string'
    ? candidate.symbol.trim().toUpperCase() : '';
  if (!candDir || !candSymbol) {
    return { allowed: false,
      reason: 'Candidate symbol/direction missing: missing data never counts as confirmation' };
  }
  for (const pos of positions) {
    const posDir = normalizeDirection(pos?.direction ?? pos?.side ?? pos?.type);
    const posSymbol = typeof pos?.symbol === 'string' ? pos.symbol.trim().toUpperCase() : '';
    if (!posDir || posSymbol !== candSymbol || posDir !== candDir) continue;
    if (opts?.strict) {
      return { allowed: false,
        reason: `Strict mode: adding to open ${posDir} ${posSymbol} is blocked regardless of P&L` };
    }
    let losing: boolean | null = null;
    if (Number.isFinite(pos.unrealizedR)) losing = (pos.unrealizedR as number) < 0;
    else if (Number.isFinite(pos.unrealizedPnl)) losing = (pos.unrealizedPnl as number) < 0;
    else if (Number.isFinite(pos.pnl)) losing = (pos.pnl as number) < 0;
    else {
      const mark = pos.currentPrice ?? pos.markPrice;
      if (Number.isFinite(mark) && Number.isFinite(pos.entryPrice)) {
        losing = posDir === 'LONG'
          ? (mark as number) < (pos.entryPrice as number)
          : (mark as number) > (pos.entryPrice as number);
      }
    }
    if (losing === null) {
      return { allowed: false,
        reason: `Cannot verify open ${posDir} ${posSymbol} is not losing (no P&L/mark data): add blocked` };
    }
    if (losing) {
      return { allowed: false,
        reason: `Averaging a loser blocked: open ${posDir} ${posSymbol} is losing; never add to a losing position` };
    }
    return { allowed: true,
      reason: `Open ${posDir} ${posSymbol} is not losing: add is not averaging a loser (other risk gates still apply)` };
  }
  return { allowed: true, reason: 'No open position in same symbol+direction: not averaging' };
}

/**
 * Stops only tighten, never widen. Long: newSL >= oldSL allowed (raise
 * toward/above entry), newSL < oldSL blocked. Short mirrored. Equal is
 * allowed (no-op). Invalid values are blocked.
 */
export function validateStopChange(
  oldSL: number,
  newSL: number,
  direction: ExitDirection | string
): GuardrailDecision & { tightening: boolean } {
  const dir = normalizeDirection(direction);
  if (!dir) {
    return { allowed: false, tightening: false, reason: `Invalid direction (${direction})` };
  }
  if (!(Number.isFinite(oldSL) && oldSL > 0) || !(Number.isFinite(newSL) && newSL > 0)) {
    return { allowed: false, tightening: false,
      reason: `Invalid stop values (old ${oldSL}, new ${newSL}): blocked` };
  }
  if (newSL === oldSL) {
    return { allowed: true, tightening: false, reason: 'Stop unchanged' };
  }
  const tightening = dir === 'LONG' ? newSL > oldSL : newSL < oldSL;
  return tightening
    ? { allowed: true, tightening: true,
        reason: `${dir} stop tightened ${oldSL} -> ${newSL}` }
    : { allowed: false, tightening: false,
        reason: `Widening a stop is blocked: ${dir} stop ${oldSL} -> ${newSL} increases risk after entry` };
}
