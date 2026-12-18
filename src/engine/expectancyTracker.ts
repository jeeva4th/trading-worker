/**
 * Expectancy tracker + shadow journal (A+ overhaul slice).
 *
 * Purpose: measure whether each setup bucket actually makes money in R terms
 * before trusting it, and journal the setups we *didn't* take (shadow trades)
 * so false negatives are measurable instead of guessed at.
 *
 * Bucket = setupFamily | grade | session. A bucket auto-disables only with a
 * real sample: >= 30 closed trades AND (expectancyR < 0 OR profitFactor < 1).
 * Small samples never disable — 29 losing trades is noise, not evidence.
 *
 * Paper-first: this module only records and measures. It places no orders,
 * enables no live trading, and promises no profit. See TRADING_RULES.md.
 */
import * as fs from 'fs';
import * as path from 'path';

export type TradeGrade = 'A+' | 'A' | 'B' | 'C';
export type ShadowDirection = 'LONG' | 'SHORT';
export type ShadowStatus = 'OPEN' | 'TP' | 'SL' | 'EXPIRED';

export interface TradeTag {
  setupFamily: string;
  grade: TradeGrade;
  session: string;
  regime: string;
  symbol: string;
  pillarsPassed?: string[];
}

export interface ClosedTradeRecord extends TradeTag {
  id: string;
  /** ISO string or epoch ms. */
  closedAt: string | number;
  /** Realized result in R multiples (net of costs, as recorded by caller). */
  realizedR: number;
  pnl?: number;
  won: boolean;
  /** Max favorable excursion in R, if tracked. */
  mfeR?: number;
  /** Max adverse excursion in R (convention: <= 0), if tracked. */
  maeR?: number;
}

export interface ShadowOutcome {
  status: ShadowStatus;
  realizedR?: number;
  resolvedAt?: string | number;
}

export interface ShadowRecord extends TradeTag {
  id: string;
  recordedAt: string | number;
  direction: ShadowDirection;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  /** Why this was shadowed instead of taken: e.g. 'B grade', 'disabled bucket', 'rejected: news gate'. */
  reason: string;
  outcome?: ShadowOutcome;
}

/** Minimal OHLC bar; structurally compatible with Candle in ../types. */
export interface OhlcBar {
  timestamp?: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ExpectancyConfig {
  minTradesForDisable: number;
  maxTradesPerDay: number;
  cooldownAfterLosses: number;
  cooldownMinutes: number;
  /** New trades after a manual re-enable before the bucket can auto-disable again. */
  reEnableProbationTrades: number;
}

export const DEFAULT_EXPECTANCY_CONFIG: ExpectancyConfig = {
  minTradesForDisable: 30,
  maxTradesPerDay: 3,
  cooldownAfterLosses: 2,
  cooldownMinutes: 60,
  reEnableProbationTrades: 10,
};

export interface BucketStats {
  key: string;
  family: string;
  grade: string;
  session: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgR: number;
  /** Expectancy per trade in R. Identical to avgR by definition. */
  expectancyR: number;
  totalR: number;
  grossWinR: number;
  /** Positive magnitude of summed losing R (so PF = grossWinR / grossLossR). */
  grossLossR: number;
  /** null when there are no losses — never Infinity, so JSON stays honest. */
  profitFactor: number | null;
  disabled: boolean;
  disableReason: string | null;
}

export interface ReEnableRecord {
  reEnabledAt: string;
  tradeCountAtReEnable: number;
}

export type ReEnableMap = Record<string, ReEnableRecord>;

export function bucketKey(tag: Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>): string {
  return `${String(tag.setupFamily).trim()}|${String(tag.grade).trim()}|${String(tag.session).trim()}`;
}

function finiteOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

interface Aggregate {
  trades: number;
  wins: number;
  totalR: number;
  grossWinR: number;
  grossLossR: number;
}

function aggregate(records: ClosedTradeRecord[]): Aggregate {
  const agg: Aggregate = { trades: 0, wins: 0, totalR: 0, grossWinR: 0, grossLossR: 0 };
  for (const r of records) {
    const realizedR = Number(r.realizedR);
    if (!Number.isFinite(realizedR)) continue;
    agg.trades += 1;
    if (r.won) agg.wins += 1;
    agg.totalR += realizedR;
    if (realizedR > 0) agg.grossWinR += realizedR;
    else if (realizedR < 0) agg.grossLossR += -realizedR;
  }
  return agg;
}

function profitFactorOf(agg: Aggregate): number | null {
  return agg.grossLossR > 0 ? agg.grossWinR / agg.grossLossR : null;
}

/** The raw auto-disable rule, before any manual re-enable override. */
function autoDisableReason(agg: Aggregate, config: ExpectancyConfig): string | null {
  if (agg.trades < config.minTradesForDisable) return null;
  const expectancyR = agg.trades > 0 ? agg.totalR / agg.trades : 0;
  const pf = profitFactorOf(agg);
  if (expectancyR < 0 || (pf !== null && pf < 1)) {
    return (
      `auto-disabled: ${agg.trades} trades, expectancy ${expectancyR.toFixed(3)}R, ` +
      `profit factor ${pf === null ? 'n/a (no losses)' : pf.toFixed(3)} ` +
      `(rule: >=${config.minTradesForDisable} trades and expectancy<0 or PF<1)`
    );
  }
  return null;
}

export interface BucketStatsOptions {
  config?: Partial<ExpectancyConfig>;
  reEnabled?: ReEnableMap;
}

/**
 * Per-bucket stats for a set of closed trades, sorted by bucket key.
 *
 * Manual re-enable semantics (when `reEnabled` is supplied): a bucket that
 * the auto-disable rule would disable stays enabled during probation — until
 * `reEnableProbationTrades` (default 10) new trades have closed since the
 * re-enable. After probation, the bucket re-disables iff the post-re-enable
 * trades alone are still negative (expectancy<0 or PF<1). If the post-re-enable
 * slice is non-negative, or the bucket as a whole recovers, it stays enabled.
 * Records are sliced in insertion order, so keep records append-ordered.
 */
export function bucketStats(records: ClosedTradeRecord[], options: BucketStatsOptions = {}): BucketStats[] {
  const config: ExpectancyConfig = { ...DEFAULT_EXPECTANCY_CONFIG, ...(options.config || {}) };
  const groups = new Map<string, ClosedTradeRecord[]>();
  for (const r of records || []) {
    if (!r || !Number.isFinite(Number(r.realizedR))) continue;
    const key = bucketKey(r);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }

  const out: BucketStats[] = [];
  for (const [key, list] of groups) {
    const agg = aggregate(list);
    const avgR = agg.trades > 0 ? agg.totalR / agg.trades : 0;
    let disabled = false;
    let disableReason: string | null = null;

    const autoReason = autoDisableReason(agg, config);
    if (autoReason) {
      const reEnable = options.reEnabled ? options.reEnabled[key] : undefined;
      if (!reEnable) {
        disabled = true;
        disableReason = autoReason;
      } else {
        const sinceReEnable = list.slice(Math.max(0, reEnable.tradeCountAtReEnable));
        if (sinceReEnable.length < config.reEnableProbationTrades) {
          disabled = false;
          disableReason =
            `manually re-enabled at ${reEnable.reEnabledAt}; probation ` +
            `${sinceReEnable.length}/${config.reEnableProbationTrades} new trades`;
        } else {
          const sliceAgg = aggregate(sinceReEnable);
          const sliceExpectancy = sliceAgg.trades > 0 ? sliceAgg.totalR / sliceAgg.trades : 0;
          const slicePf = profitFactorOf(sliceAgg);
          if (sliceExpectancy < 0 || (slicePf !== null && slicePf < 1)) {
            disabled = true;
            disableReason =
              `re-disabled after manual re-enable: ${sinceReEnable.length} new trades, ` +
              `expectancy ${sliceExpectancy.toFixed(3)}R, profit factor ` +
              `${slicePf === null ? 'n/a (no losses)' : slicePf.toFixed(3)}`;
          } else {
            disabled = false;
            disableReason =
              `manually re-enabled at ${reEnable.reEnabledAt}; post-re-enable expectancy ` +
              `${sliceExpectancy.toFixed(3)}R over ${sinceReEnable.length} trades`;
          }
        }
      }
    }

    out.push({
      key,
      family: list[0].setupFamily,
      grade: list[0].grade,
      session: list[0].session,
      trades: agg.trades,
      wins: agg.wins,
      losses: agg.trades - agg.wins,
      winRate: agg.trades > 0 ? agg.wins / agg.trades : 0,
      avgR,
      expectancyR: avgR,
      totalR: agg.totalR,
      grossWinR: agg.grossWinR,
      grossLossR: agg.grossLossR,
      profitFactor: profitFactorOf(agg),
      disabled,
      disableReason,
    });
  }
  out.sort((a, b) => a.key.localeCompare(b.key));
  return out;
}

export interface BucketExplanation {
  key: string;
  disabled: boolean;
  reason: string;
  bucket: BucketStats | null;
}

function isStatsArray(input: ClosedTradeRecord[] | BucketStats[]): input is BucketStats[] {
  return (
    Array.isArray(input) &&
    input.length > 0 &&
    typeof (input[0] as BucketStats).key === 'string' &&
    typeof (input[0] as BucketStats).expectancyR === 'number' &&
    !('realizedR' in (input[0] as object))
  );
}

/**
 * Explain whether the bucket for `tag` is disabled. Accepts either raw closed
 * records (stats computed here; pass options.reEnabled to honor manual
 * re-enables) or a precomputed BucketStats[] (e.g. from tracker.stats(),
 * which already reflects re-enables). Unknown bucket => not disabled.
 */
export function explainBucket(
  recordsOrStats: ClosedTradeRecord[] | BucketStats[],
  tag: Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>,
  options: BucketStatsOptions = {}
): BucketExplanation {
  const key = bucketKey(tag);
  const stats = isStatsArray(recordsOrStats) ? recordsOrStats : bucketStats(recordsOrStats || [], options);
  const bucket = stats.find((s) => s.key === key) || null;
  if (!bucket) {
    return { key, disabled: false, reason: `no closed trades recorded for bucket ${key} yet`, bucket: null };
  }
  const config: ExpectancyConfig = { ...DEFAULT_EXPECTANCY_CONFIG, ...(options.config || {}) };
  if (bucket.disabled) {
    return { key, disabled: true, reason: bucket.disableReason || 'bucket disabled', bucket };
  }
  if (bucket.disableReason) {
    return { key, disabled: false, reason: bucket.disableReason, bucket };
  }
  const reason =
    bucket.trades < config.minTradesForDisable
      ? `enabled: only ${bucket.trades}/${config.minTradesForDisable} trades — sample too small to auto-disable`
      : `enabled: ${bucket.trades} trades, expectancy ${bucket.expectancyR.toFixed(3)}R, ` +
        `profit factor ${bucket.profitFactor === null ? 'n/a (no losses)' : bucket.profitFactor.toFixed(3)}`;
  return { key, disabled: false, reason, bucket };
}

export function isBucketDisabled(
  recordsOrStats: ClosedTradeRecord[] | BucketStats[],
  tag: Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>,
  options: BucketStatsOptions = {}
): boolean {
  return explainBucket(recordsOrStats, tag, options).disabled;
}

// ---------------------------------------------------------------------------
// Shadow scoring (pure)
// ---------------------------------------------------------------------------

export interface ShadowScore extends ShadowOutcome {
  barsHeld: number;
  exitPrice?: number;
}

export interface ScoreShadowOptions {
  /**
   * Expiry horizon in bars. If set and fewer bars are supplied with no touch,
   * the shadow is still OPEN. If unset, the supplied bars are the whole
   * window: no touch => EXPIRED marked to the last close.
   */
  maxBars?: number;
}

/**
 * Score a shadow trade against subsequent OHLC bars, first touch wins.
 * Conservative intrabar assumption: if one bar touches both TP and SL, the
 * SL is assumed hit first. Expiry marks to the close of the last bar in the
 * window. Throws on non-finite levels or zero/negative risk distance.
 */
export function scoreShadow(
  shadow: Pick<ShadowRecord, 'direction' | 'entry' | 'stopLoss' | 'takeProfit'>,
  bars: OhlcBar[],
  options: ScoreShadowOptions = {}
): ShadowScore {
  const entry = Number(shadow.entry);
  const stopLoss = Number(shadow.stopLoss);
  const takeProfit = Number(shadow.takeProfit);
  const risk = Math.abs(entry - stopLoss);
  if (![entry, stopLoss, takeProfit].every(Number.isFinite) || risk <= 0) {
    throw new Error(
      `scoreShadow: invalid levels entry=${shadow.entry} stopLoss=${shadow.stopLoss} takeProfit=${shadow.takeProfit}`
    );
  }
  const dir = String(shadow.direction).toUpperCase();
  const sign = dir === 'SHORT' || dir === 'SELL' ? -1 : 1;
  const list = Array.isArray(bars) ? bars : [];
  const maxBars = options.maxBars !== undefined ? Math.max(0, Math.floor(options.maxBars)) : undefined;
  const window = maxBars !== undefined ? list.slice(0, maxBars) : list;

  const rAt = (price: number) => (sign * (price - entry)) / risk;
  const resolvedAtOf = (bar: OhlcBar) =>
    bar && Number.isFinite(Number(bar.timestamp)) ? new Date(Number(bar.timestamp)).toISOString() : undefined;

  for (let i = 0; i < window.length; i++) {
    const bar = window[i];
    const high = Number(bar.high);
    const low = Number(bar.low);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
    const tpTouched = sign > 0 ? high >= takeProfit : low <= takeProfit;
    const slTouched = sign > 0 ? low <= stopLoss : high >= stopLoss;
    if (slTouched) {
      // Checked first: same-bar both-touch resolves as SL (conservative).
      return { status: 'SL', realizedR: rAt(stopLoss), resolvedAt: resolvedAtOf(bar), barsHeld: i + 1, exitPrice: stopLoss };
    }
    if (tpTouched) {
      return { status: 'TP', realizedR: rAt(takeProfit), resolvedAt: resolvedAtOf(bar), barsHeld: i + 1, exitPrice: takeProfit };
    }
  }

  if (window.length === 0) {
    return { status: 'OPEN', barsHeld: 0 };
  }
  if (maxBars !== undefined && list.length < maxBars) {
    return { status: 'OPEN', barsHeld: list.length };
  }
  const last = window[window.length - 1];
  const close = Number(last.close);
  return {
    status: 'EXPIRED',
    realizedR: Number.isFinite(close) ? rAt(close) : 0,
    resolvedAt: resolvedAtOf(last),
    barsHeld: window.length,
    exitPrice: Number.isFinite(close) ? close : undefined,
  };
}

// ---------------------------------------------------------------------------
// Autopsy aggregates (MFE/MAE), inline — no dependency on other new modules
// ---------------------------------------------------------------------------

export interface AutopsyStats {
  /** Records carrying mfeR and/or maeR. */
  sampleSize: number;
  avgMfeR: number | null;
  avgMaeR: number | null;
  avgMfeWinners: number | null;
  avgMfeLosers: number | null;
  avgMaeWinners: number | null;
  avgMaeLosers: number | null;
  /**
   * How much of the winners' favorable excursion was actually captured:
   * sum(winner realizedR) / sum(winner mfeR). null without winner MFE data.
   */
  captureRatio: number | null;
}

function mean(values: number[]): number | null {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export function autopsyStats(records: ClosedTradeRecord[]): AutopsyStats {
  const withExcursion = (records || []).filter(
    (r) => r && (Number.isFinite(Number(r.mfeR)) && r.mfeR !== undefined || (Number.isFinite(Number(r.maeR)) && r.maeR !== undefined))
  );
  const pick = (list: ClosedTradeRecord[], field: 'mfeR' | 'maeR') =>
    list.filter((r) => r[field] !== undefined && Number.isFinite(Number(r[field]))).map((r) => Number(r[field]));
  const winners = withExcursion.filter((r) => r.won);
  const losers = withExcursion.filter((r) => !r.won);
  const winnerMfeSum = pick(winners, 'mfeR').reduce((a, b) => a + b, 0);
  const winnerRealizedSum = winners
    .filter((r) => r.mfeR !== undefined && Number.isFinite(Number(r.mfeR)))
    .reduce((a, r) => a + finiteOr(r.realizedR, 0), 0);
  return {
    sampleSize: withExcursion.length,
    avgMfeR: mean(pick(withExcursion, 'mfeR')),
    avgMaeR: mean(pick(withExcursion, 'maeR')),
    avgMfeWinners: mean(pick(winners, 'mfeR')),
    avgMfeLosers: mean(pick(losers, 'mfeR')),
    avgMaeWinners: mean(pick(winners, 'maeR')),
    avgMaeLosers: mean(pick(losers, 'maeR')),
    captureRatio: winnerMfeSum > 0 ? winnerRealizedSum / winnerMfeSum : null,
  };
}

// ---------------------------------------------------------------------------
// Daily cap / revenge cooldown / drawdown size guards (pure)
// ---------------------------------------------------------------------------

export interface DailyCapInput {
  tradesToday: number;
  maxPerDay?: number;
  consecutiveLosses?: number;
  cooldownAfterLosses?: number;
  /** Minutes since the most recent loss. Omit/null = unknown (treated as still cooling down). */
  minutesSinceLastLoss?: number | null;
  cooldownMinutes?: number;
}

export interface DailyCapDecision {
  allowed: boolean;
  reason: string;
  remainingTrades: number;
  cooldownRemainingMinutes: number;
}

/**
 * Top-tier discipline gate: hard daily trade cap (default 3) plus a revenge
 * cooldown after consecutive losses (default: 2 losses => 60 min pause).
 * Unknown time-since-last-loss fails closed while in a loss streak.
 */
export function dailyTradeCapCheck(input: DailyCapInput): DailyCapDecision {
  const maxPerDay = Math.max(0, Math.floor(finiteOr(input.maxPerDay, DEFAULT_EXPECTANCY_CONFIG.maxTradesPerDay)));
  const cooldownAfterLosses = Math.max(
    1,
    Math.floor(finiteOr(input.cooldownAfterLosses, DEFAULT_EXPECTANCY_CONFIG.cooldownAfterLosses))
  );
  const cooldownMinutes = Math.max(0, finiteOr(input.cooldownMinutes, DEFAULT_EXPECTANCY_CONFIG.cooldownMinutes));
  const tradesToday = Math.max(0, Math.floor(finiteOr(input.tradesToday, 0)));
  const consecutiveLosses = Math.max(0, Math.floor(finiteOr(input.consecutiveLosses, 0)));
  const remainingTrades = Math.max(0, maxPerDay - tradesToday);

  if (tradesToday >= maxPerDay) {
    return {
      allowed: false,
      reason: `daily cap reached: ${tradesToday}/${maxPerDay} trades today — done for the day`,
      remainingTrades: 0,
      cooldownRemainingMinutes: 0,
    };
  }
  if (consecutiveLosses >= cooldownAfterLosses && cooldownMinutes > 0) {
    const since = input.minutesSinceLastLoss;
    if (since === undefined || since === null || !Number.isFinite(Number(since))) {
      return {
        allowed: false,
        reason:
          `revenge cooldown: ${consecutiveLosses} consecutive losses and time since last loss ` +
          `unknown — wait ${cooldownMinutes} min from the last loss`,
        remainingTrades,
        cooldownRemainingMinutes: cooldownMinutes,
      };
    }
    const elapsed = Math.max(0, Number(since));
    if (elapsed < cooldownMinutes) {
      const remaining = Math.ceil(cooldownMinutes - elapsed);
      return {
        allowed: false,
        reason:
          `revenge cooldown: ${consecutiveLosses} consecutive losses, ` +
          `${remaining} min left of ${cooldownMinutes} min cooldown`,
        remainingTrades,
        cooldownRemainingMinutes: remaining,
      };
    }
  }
  return {
    allowed: true,
    reason: `allowed: ${tradesToday}/${maxPerDay} trades today, ${remainingTrades} remaining`,
    remainingTrades,
    cooldownRemainingMinutes: 0,
  };
}

/**
 * Weekly-drawdown size multiplier. weeklyPnlPct is in percent units
 * (-3 means -3%). Tiers: > -3% => 1, (-6%, -3%] => 0.5, <= -6% => 0.25.
 * Never above 1; non-finite input fails safe to the smallest size (0.25).
 * Half size after a -3% week stays until the week recovers above -3%.
 */
export function drawdownSizeMultiplier(weeklyPnlPct: number): number {
  const pct = Number(weeklyPnlPct);
  if (!Number.isFinite(pct)) return 0.25;
  if (pct > -3) return 1;
  if (pct > -6) return 0.5;
  return 0.25;
}

// ---------------------------------------------------------------------------
// Tracker with optional JSON persistence
// ---------------------------------------------------------------------------

export interface ShadowGroupStats {
  count: number;
  resolved: number;
  open: number;
  wins: number;
  winRate: number;
  avgR: number;
  /** Shadow expectancy per resolved shadow — positive means missed edge (false negatives). */
  expectancyR: number;
  totalR: number;
}

export interface ShadowStats {
  total: number;
  open: number;
  resolved: number;
  overall: ShadowGroupStats;
  byGrade: Record<string, ShadowGroupStats>;
  byReason: Record<string, ShadowGroupStats>;
}

export interface TrackerStats {
  buckets: BucketStats[];
  disabledBuckets: string[];
  totals: {
    trades: number;
    wins: number;
    losses: number;
    winRate: number;
    avgR: number;
    expectancyR: number;
    totalR: number;
    grossWinR: number;
    grossLossR: number;
    profitFactor: number | null;
  };
  autopsy: AutopsyStats;
  config: ExpectancyConfig;
}

function shadowGroup(list: ShadowRecord[]): ShadowGroupStats {
  const resolvedList = list.filter(
    (s) => s.outcome && s.outcome.status !== 'OPEN' && Number.isFinite(Number(s.outcome.realizedR))
  );
  const totalR = resolvedList.reduce((a, s) => a + Number(s.outcome!.realizedR), 0);
  const wins = resolvedList.filter((s) => Number(s.outcome!.realizedR) > 0).length;
  const avgR = resolvedList.length > 0 ? totalR / resolvedList.length : 0;
  return {
    count: list.length,
    resolved: resolvedList.length,
    open: list.length - resolvedList.length,
    wins,
    winRate: resolvedList.length > 0 ? wins / resolvedList.length : 0,
    avgR,
    expectancyR: avgR,
    totalR,
  };
}

interface PersistedState {
  version: 1;
  savedAt: string;
  closed: ClosedTradeRecord[];
  shadows: ShadowRecord[];
  reEnabled: ReEnableMap;
}

export class ExpectancyTracker {
  readonly config: ExpectancyConfig;
  /** Set when load() found a missing/corrupt file and started empty. */
  loadWarning: string | null = null;
  loadedFromDisk = false;

  private closed: ClosedTradeRecord[] = [];
  private shadows: ShadowRecord[] = [];
  private reEnabled: ReEnableMap = {};
  private readonly filePath?: string;
  private readonly autoSave: boolean;

  /**
   * @param filePath Optional JSON persistence file (e.g. path.join(DATA_DIR, 'expectancy.json')).
   *                 Loaded immediately if given; mutations auto-save unless autoSave=false.
   */
  constructor(filePath?: string, config: Partial<ExpectancyConfig> = {}, autoSave = true) {
    this.filePath = filePath;
    this.config = { ...DEFAULT_EXPECTANCY_CONFIG, ...config };
    this.autoSave = autoSave;
    if (this.filePath) this.load();
  }

  /** Never throws: missing/corrupt file => empty state + loadWarning. */
  load(): boolean {
    this.closed = [];
    this.shadows = [];
    this.reEnabled = {};
    this.loadedFromDisk = false;
    if (!this.filePath) {
      this.loadWarning = 'no persistence file configured; in-memory only';
      return false;
    }
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      this.loadWarning = `expectancy file not found (${this.filePath}); starting empty`;
      return false;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
      this.closed = (Array.isArray(parsed.closed) ? parsed.closed : []).filter(
        (r) => r && Number.isFinite(Number((r as ClosedTradeRecord).realizedR))
      ) as ClosedTradeRecord[];
      this.shadows = (Array.isArray(parsed.shadows) ? parsed.shadows : []).filter(
        (s) => s && typeof (s as ShadowRecord).id === 'string'
      ) as ShadowRecord[];
      this.reEnabled =
        parsed.reEnabled && typeof parsed.reEnabled === 'object' && !Array.isArray(parsed.reEnabled)
          ? (parsed.reEnabled as ReEnableMap)
          : {};
      this.loadWarning = null;
      this.loadedFromDisk = true;
      return true;
    } catch (err) {
      this.closed = [];
      this.shadows = [];
      this.reEnabled = {};
      this.loadWarning = `expectancy file corrupt (${this.filePath}): ${(err as Error).message}; starting empty`;
      return false;
    }
  }

  /** Atomic-ish write: tmp file in same directory + rename. No-op without filePath. */
  save(): boolean {
    if (!this.filePath) return false;
    const state: PersistedState = {
      version: 1,
      savedAt: new Date().toISOString(),
      closed: this.closed,
      shadows: this.shadows,
      reEnabled: this.reEnabled,
    };
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(this.filePath)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
    return true;
  }

  private maybeSave(): void {
    if (this.filePath && this.autoSave) this.save();
  }

  recordClosed(trade: ClosedTradeRecord): ClosedTradeRecord {
    if (!trade || !Number.isFinite(Number(trade.realizedR))) {
      throw new Error('recordClosed: realizedR must be a finite number');
    }
    const record: ClosedTradeRecord = {
      ...trade,
      realizedR: Number(trade.realizedR),
      won: trade.won !== undefined ? Boolean(trade.won) : Number(trade.realizedR) > 0,
    };
    this.closed.push(record);
    this.maybeSave();
    return record;
  }

  recordShadow(shadow: ShadowRecord): ShadowRecord {
    if (!shadow || typeof shadow.id !== 'string' || shadow.id.length === 0) {
      throw new Error('recordShadow: id is required');
    }
    const record: ShadowRecord = { ...shadow, outcome: shadow.outcome || { status: 'OPEN' } };
    this.shadows.push(record);
    this.maybeSave();
    return record;
  }

  resolveShadow(id: string, outcome: ShadowOutcome): ShadowRecord | null {
    const shadow = this.shadows.find((s) => s.id === id);
    if (!shadow) return null;
    shadow.outcome = { ...(shadow.outcome || { status: 'OPEN' as ShadowStatus }), ...outcome };
    this.maybeSave();
    return shadow;
  }

  /** Pure scorer; does not mutate the journal. Use resolveShadow to persist a score. */
  scoreShadow(shadow: ShadowRecord, bars: OhlcBar[], options: ScoreShadowOptions = {}): ShadowScore {
    return scoreShadow(shadow, bars, options);
  }

  /**
   * Manually re-enable a bucket (by key string or tag). Records the bucket's
   * current trade count; see bucketStats() for probation semantics.
   */
  reEnableBucket(keyOrTag: string | Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>): ReEnableRecord {
    const key = typeof keyOrTag === 'string' ? keyOrTag : bucketKey(keyOrTag);
    const tradeCount = this.closed.filter((r) => bucketKey(r) === key).length;
    const record: ReEnableRecord = { reEnabledAt: new Date().toISOString(), tradeCountAtReEnable: tradeCount };
    this.reEnabled[key] = record;
    this.maybeSave();
    return record;
  }

  getReEnabled(): ReEnableMap {
    return { ...this.reEnabled };
  }

  getClosed(): ClosedTradeRecord[] {
    return [...this.closed];
  }

  getShadows(): ShadowRecord[] {
    return [...this.shadows];
  }

  explain(tag: Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>): BucketExplanation {
    return explainBucket(this.closed, tag, { config: this.config, reEnabled: this.reEnabled });
  }

  isDisabled(tag: Pick<TradeTag, 'setupFamily' | 'grade' | 'session'>): boolean {
    return this.explain(tag).disabled;
  }

  stats(): TrackerStats {
    const buckets = bucketStats(this.closed, { config: this.config, reEnabled: this.reEnabled });
    const agg = aggregate(this.closed);
    const avgR = agg.trades > 0 ? agg.totalR / agg.trades : 0;
    return {
      buckets,
      disabledBuckets: buckets.filter((b) => b.disabled).map((b) => b.key),
      totals: {
        trades: agg.trades,
        wins: agg.wins,
        losses: agg.trades - agg.wins,
        winRate: agg.trades > 0 ? agg.wins / agg.trades : 0,
        avgR,
        expectancyR: avgR,
        totalR: agg.totalR,
        grossWinR: agg.grossWinR,
        grossLossR: agg.grossLossR,
        profitFactor: profitFactorOf(agg),
      },
      autopsy: autopsyStats(this.closed),
      config: { ...this.config },
    };
  }

  /** False-negative measure: what the setups we skipped would have done. */
  shadowStats(): ShadowStats {
    const byGrade: Record<string, ShadowGroupStats> = {};
    const byReason: Record<string, ShadowGroupStats> = {};
    const gradeGroups = new Map<string, ShadowRecord[]>();
    const reasonGroups = new Map<string, ShadowRecord[]>();
    for (const s of this.shadows) {
      const g = gradeGroups.get(s.grade);
      if (g) g.push(s);
      else gradeGroups.set(s.grade, [s]);
      const r = reasonGroups.get(s.reason);
      if (r) r.push(s);
      else reasonGroups.set(s.reason, [s]);
    }
    for (const [grade, list] of gradeGroups) byGrade[grade] = shadowGroup(list);
    for (const [reason, list] of reasonGroups) byReason[reason] = shadowGroup(list);
    const overall = shadowGroup(this.shadows);
    return {
      total: this.shadows.length,
      open: overall.open,
      resolved: overall.resolved,
      overall,
      byGrade,
      byReason,
    };
  }
}
