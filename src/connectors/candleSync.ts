import { CanonicalInstrument, resolveInstrument } from '../config/instruments';
import { Candle } from '../types';

export interface ReconciledCandle extends Candle {
  timeSec: number;
}

export interface SyncedCandle extends Candle {
  time: number;
  closed: boolean;
}

export interface GapRange {
  fromMs: number;
  toMs: number;
  missingBars: number;
}

export interface IngestResult {
  accepted: boolean;
  reason?: 'out-of-order' | 'invalid';
  updatedForming: boolean;
  gap: GapRange | null;
}

export interface FeedHealth {
  stale: boolean;
  ageMs: number | null;
  staleAfterMs: number;
  lastTickAt: number | null;
}

export interface ParityCheckReport {
  canonicalId: string;
  displaySymbol: string;
  marketType: CanonicalInstrument['marketType'];
  ccxtSymbol: string;
  tvSymbol: string;
  tvBasisNote: string | null;
  pricePrecision: number;
  tickSize: number;
  timezone: 'UTC' | 'Asia/Kolkata';
  sessionHours: CanonicalInstrument['sessionHours'];
  timeframe: string;
  latestCandle: ReconciledCandle | null;
  candleCount: number;
  gapCount: number;
  feedLatencyMs: number;
  ageMs: number;
  stalenessThresholdMs: number;
  stale: boolean;
  parityStatus: 'OK' | 'STALE' | 'GAP_DETECTED' | 'UNAVAILABLE';
  checkedAt: number;
}

export interface LegacyParityReport {
  ok: boolean;
  symbol: string;
  timeframe: string;
  tvSymbol: string;
  candle: SyncedCandle | null;
  lastPrice: number | null;
  spreadBps: number | null;
  latencyMs: number;
  stale: boolean;
  health: FeedHealth;
  sessionOpen: boolean;
  source: string;
  warnings: string[];
}

export function timeframeToSeconds(tf: string): number {
  switch ((tf || '1h').toLowerCase()) {
    case '1m': return 60;
    case '3m': return 180;
    case '5m': return 300;
    case '15m': return 900;
    case '30m': return 1800;
    case '1h': return 3600;
    case '2h': return 7200;
    case '4h': return 14400;
    case '6h': return 21600;
    case '12h': return 43200;
    case '1d': return 86400;
    case '1w': return 604800;
    default: return 3600;
  }
}

export function timeframeToMs(tf: string): number {
  return timeframeToSeconds(tf) * 1000;
}

function toSynced(c: Candle, closed: boolean): SyncedCandle {
  return { ...c, time: Math.floor(c.timestamp / 1000), closed };
}

/** Detect missing bars between consecutive candles. Pure. */
export function detectGaps(candles: Candle[], timeframeMs: number): GapRange[] {
  const gaps: GapRange[] = [];
  if (timeframeMs <= 0) return gaps;
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 1; i < sorted.length; i++) {
    const diff = sorted[i].timestamp - sorted[i - 1].timestamp;
    if (diff > timeframeMs) {
      gaps.push({
        fromMs: sorted[i - 1].timestamp + timeframeMs,
        toMs: sorted[i].timestamp - timeframeMs,
        missingBars: Math.round(diff / timeframeMs) - 1
      });
    }
  }
  return gaps;
}

/**
 * Merge incoming candles into an existing series: dedupe by open timestamp
 * (incoming wins for the forming/last bar), enforce monotonic order, cap size.
 */
export function mergeCandles(existing: Candle[], incoming: Candle[], cap = 1500): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of existing) {
    if (Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0) {
      byTime.set(c.timestamp, c);
    }
  }
  for (const c of incoming) {
    if (Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0) {
      byTime.set(c.timestamp, c);
    }
  }
  const merged = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export function feedHealth(lastTickAt: number | null, staleAfterMs: number, now = Date.now()): FeedHealth {
  if (!lastTickAt) return { stale: true, ageMs: null, staleAfterMs, lastTickAt: null };
  const ageMs = Math.max(0, now - lastTickAt);
  return { stale: ageMs > staleAfterMs, ageMs, staleAfterMs, lastTickAt };
}

export function buildParityReport(
  inst: CanonicalInstrument,
  symbol: string,
  timeframe: string,
  opts: {
    candle: SyncedCandle | null;
    lastPrice: number | null;
    spreadBps: number | null;
    latencyMs: number;
    health: FeedHealth;
    sessionOpen: boolean;
    source: string;
  }
): LegacyParityReport {
  const warnings: string[] = [];
  if (!opts.candle) warnings.push(`No live candle available for ${symbol} (${timeframe})`);
  if (opts.health.stale) warnings.push(`Feed stale for ${symbol} (limit ${opts.health.staleAfterMs}ms)`);
  if (opts.source === 'unavailable') warnings.push(`Primary data source unavailable for ${symbol}`);
  const ok = Boolean(opts.candle) && !opts.health.stale && opts.source !== 'unavailable';
  return {
    ok,
    symbol,
    timeframe,
    tvSymbol: inst.tvSymbol,
    candle: opts.candle,
    lastPrice: opts.lastPrice,
    spreadBps: opts.spreadBps,
    latencyMs: opts.latencyMs,
    stale: opts.health.stale,
    health: opts.health,
    sessionOpen: opts.sessionOpen,
    source: opts.source,
    warnings
  };
}

/**
 * Reconciles OHLCV candles into strictly monotonic, deduplicated UTC-second bars
 * and detects missing interval gaps.
 */
export function reconcileCandles(
  rawCandles: Candle[],
  timeframe: string
): { candles: ReconciledCandle[]; gapCount: number } {
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) {
    return { candles: [], gapCount: 0 };
  }

  const dedup = new Map<number, ReconciledCandle>();
  for (const c of rawCandles) {
    if (!c || !Number.isFinite(c.timestamp) || !Number.isFinite(c.close)) continue;
    const timeSec = Math.floor(c.timestamp / 1000);
    dedup.set(timeSec, {
      timestamp: timeSec * 1000,
      timeSec,
      open: c.open,
      high: Math.max(c.high, c.open, c.close),
      low: Math.min(c.low, c.open, c.close),
      close: c.close,
      volume: Math.max(0, c.volume || 0)
    });
  }

  const sorted = Array.from(dedup.values()).sort((a, b) => a.timeSec - b.timeSec);
  const stepSec = timeframeToSeconds(timeframe);
  let gapCount = 0;

  // Count contiguous intra-session gaps (skip overnight/weekend breaks > 6h)
  for (let i = 1; i < sorted.length; i++) {
    const diff = sorted[i].timeSec - sorted[i - 1].timeSec;
    if (diff > stepSec * 1.5 && diff < 21600) {
      gapCount += Math.max(0, Math.round(diff / stepSec) - 1);
    }
  }

  return { candles: sorted, gapCount };
}

interface SeriesState {
  candles: Candle[];
  lastTickAt: number | null;
  droppedOutOfOrder: number;
  gapsDetected: number;
}

export type BackfillFetcher = (symbol: string, timeframe: string, limit: number) => Promise<Candle[] | null>;

/**
 * Pure monotonic kline ingest & gap-detection tracker (used by parity checks & tests).
 */
export class CandleSync {
  private series = new Map<string, SeriesState>();

  constructor(private backfill?: BackfillFetcher, private cap = 1500) {}

  private key(symbol: string, timeframe: string): string {
    return `${symbol.trim().toUpperCase()}:${timeframe}`;
  }

  private state(symbol: string, timeframe: string): SeriesState {
    const k = this.key(symbol, timeframe);
    let s = this.series.get(k);
    if (!s) {
      s = { candles: [], lastTickAt: null, droppedOutOfOrder: 0, gapsDetected: 0 };
      this.series.set(k, s);
    }
    return s;
  }

  ingest(symbol: string, timeframe: string, candle: Candle, closed = false): IngestResult {
    if (!Number.isFinite(candle.timestamp) || !Number.isFinite(candle.close) || candle.close <= 0) {
      return { accepted: false, reason: 'invalid', updatedForming: false, gap: null };
    }
    const s = this.state(symbol, timeframe);
    const tfMs = timeframeToMs(timeframe);
    const last = s.candles[s.candles.length - 1];
    s.lastTickAt = Date.now();

    if (last && candle.timestamp < last.timestamp) {
      s.droppedOutOfOrder += 1;
      return { accepted: false, reason: 'out-of-order', updatedForming: false, gap: null };
    }
    if (last && candle.timestamp === last.timestamp) {
      s.candles[s.candles.length - 1] = candle;
      return { accepted: true, updatedForming: true, gap: null };
    }
    let gap: GapRange | null = null;
    if (last && candle.timestamp - last.timestamp > tfMs) {
      gap = {
        fromMs: last.timestamp + tfMs,
        toMs: candle.timestamp - tfMs,
        missingBars: Math.round((candle.timestamp - last.timestamp) / tfMs) - 1
      };
      s.gapsDetected += 1;
      if (this.backfill) {
        void this.backfill(symbol, timeframe, Math.min(1000, gap.missingBars + 2))
          .then(fetched => {
            if (fetched && fetched.length) {
              s.candles = mergeCandles(
                s.candles,
                fetched.filter(c => c.timestamp >= gap!.fromMs && c.timestamp <= gap!.toMs),
                this.cap
              );
            }
          })
          .catch(() => null);
      }
    }
    s.candles.push(candle);
    if (s.candles.length > this.cap) s.candles = s.candles.slice(s.candles.length - this.cap);
    void closed;
    return { accepted: true, updatedForming: false, gap };
  }

  seed(symbol: string, timeframe: string, candles: Candle[]): void {
    const s = this.state(symbol, timeframe);
    s.candles = mergeCandles(s.candles, candles, this.cap);
    if (candles.length) s.lastTickAt = Date.now();
  }

  getCandles(symbol: string, timeframe: string): SyncedCandle[] {
    const s = this.series.get(this.key(symbol, timeframe));
    if (!s) return [];
    return s.candles.map((c, i) => toSynced(c, i < s.candles.length - 1));
  }

  getLatest(symbol: string, timeframe: string): SyncedCandle | null {
    const all = this.getCandles(symbol, timeframe);
    return all.length ? all[all.length - 1] : null;
  }

  stats(symbol: string, timeframe: string) {
    const s = this.series.get(this.key(symbol, timeframe));
    return {
      bars: s?.candles.length ?? 0,
      lastTickAt: s?.lastTickAt ?? null,
      droppedOutOfOrder: s?.droppedOutOfOrder ?? 0,
      gapsDetected: s?.gapsDetected ?? 0,
      openGaps: s ? detectGaps(s.candles, timeframeToMs(timeframe)).length : 0
    };
  }

  health(inst: CanonicalInstrument, symbol: string, timeframe: string, now = Date.now()): FeedHealth {
    const s = this.series.get(this.key(symbol, timeframe));
    return feedHealth(s?.lastTickAt ?? null, inst.staleAfterMs, now);
  }
}

export class CandleSyncService {
  private lastFeedLatency = new Map<string, number>();
  private lastFeedUpdate = new Map<string, number>();
  private candlesBySeries = new Map<string, { candles: Candle[]; seededAt: number; lastWsAt: number }>();

  private seriesKey(symbol: string, timeframe: string): string {
    const inst = resolveInstrument(symbol);
    return `${inst ? inst.canonicalId : symbol.trim().toUpperCase()}:${timeframe}`;
  }

  seedCandles(symbol: string, timeframe: string, candles: Candle[], maxBars = 1500): Candle[] {
    if (!Array.isArray(candles) || candles.length === 0) return [];
    const key = this.seriesKey(symbol, timeframe);
    const { candles: clean } = reconcileCandles(candles, timeframe);
    const sliced = clean.slice(-maxBars);
    const now = Date.now();
    this.candlesBySeries.set(key, { candles: sliced, seededAt: now, lastWsAt: now });
    this.recordFeedSample(symbol, 0, now);
    return sliced;
  }

  upsertLiveCandle(symbol: string, timeframe: string, bar: Candle, maxBars = 1500): void {
    if (!bar || !Number.isFinite(bar.timestamp) || !Number.isFinite(bar.close) || bar.close <= 0) return;
    const key = this.seriesKey(symbol, timeframe);
    const series = this.candlesBySeries.get(key);
    const now = Date.now();
    if (!series || series.candles.length === 0) {
      this.candlesBySeries.set(key, { candles: [bar], seededAt: 0, lastWsAt: now });
      this.recordFeedSample(symbol, 0, now);
      return;
    }
    const list = series.candles;
    const last = list[list.length - 1];
    if (bar.timestamp === last.timestamp) {
      list[list.length - 1] = bar;
    } else if (bar.timestamp > last.timestamp) {
      list.push(bar);
      if (list.length > maxBars) list.splice(0, list.length - maxBars);
    } else {
      const idx = list.findIndex(c => c.timestamp === bar.timestamp);
      if (idx >= 0) list[idx] = bar;
    }
    series.lastWsAt = now;
    this.recordFeedSample(symbol, Math.max(0, now - series.lastWsAt), now);
  }

  getCandles(symbol: string, timeframe: string, limit: number, maxSeedAgeMs = 15 * 60_000): Candle[] | null {
    const key = this.seriesKey(symbol, timeframe);
    const series = this.candlesBySeries.get(key);
    if (!series || series.seededAt === 0 || series.candles.length < Math.min(limit, 30)) return null;
    const now = Date.now();
    if (now - series.lastWsAt > maxSeedAgeMs && now - series.seededAt > maxSeedAgeMs) return null;
    return series.candles.slice(-limit);
  }

  recordFeedSample(symbol: string, latencyMs: number, updatedAt = Date.now()): void {
    const inst = resolveInstrument(symbol);
    const id = inst ? inst.canonicalId : symbol.trim().toUpperCase();
    this.lastFeedLatency.set(id, Math.max(0, Math.round(latencyMs)));
    this.lastFeedUpdate.set(id, updatedAt);
  }

  buildParityReport(params: {
    symbol: string;
    timeframe: string;
    candles: Candle[];
    fetchLatencyMs?: number;
    now?: number;
  }): ParityCheckReport {
    const now = params.now ?? Date.now();
    const inst = resolveInstrument(params.symbol) ?? {
      canonicalId: params.symbol.trim().toUpperCase(),
      displaySymbol: params.symbol,
      marketType: 'binance_spot' as const,
      ccxtSymbol: params.symbol,
      tvSymbol: params.symbol,
      tvBasisNote: undefined,
      pricePrecision: 2,
      tickSize: 0.01,
      timezone: 'UTC' as const,
      sessionHours: { open: '00:00', close: '23:59', is24x7: true },
      stalenessThresholdMs: 3000
    };
    const { candles, gapCount } = reconcileCandles(params.candles, params.timeframe);
    const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
    const lastUpdate = this.lastFeedUpdate.get(inst.canonicalId) ?? (latestCandle ? latestCandle.timestamp : 0);
    const feedLatencyMs = params.fetchLatencyMs ?? this.lastFeedLatency.get(inst.canonicalId) ?? 0;
    const ageMs = lastUpdate > 0 ? Math.max(0, now - lastUpdate) : Number.MAX_SAFE_INTEGER;
    const stale = !latestCandle || (inst.sessionHours.is24x7 && ageMs > inst.stalenessThresholdMs && feedLatencyMs > inst.stalenessThresholdMs);

    let parityStatus: ParityCheckReport['parityStatus'] = 'OK';
    if (!latestCandle) parityStatus = 'UNAVAILABLE';
    else if (stale) parityStatus = 'STALE';
    else if (gapCount > 0) parityStatus = 'GAP_DETECTED';

    return {
      canonicalId: inst.canonicalId,
      displaySymbol: inst.displaySymbol,
      marketType: inst.marketType,
      ccxtSymbol: inst.ccxtSymbol,
      tvSymbol: inst.tvSymbol,
      tvBasisNote: inst.tvBasisNote ?? null,
      pricePrecision: inst.pricePrecision,
      tickSize: inst.tickSize,
      timezone: inst.timezone,
      sessionHours: inst.sessionHours,
      timeframe: params.timeframe,
      latestCandle,
      candleCount: candles.length,
      gapCount,
      feedLatencyMs,
      ageMs: Number.isFinite(ageMs) ? ageMs : -1,
      stalenessThresholdMs: inst.stalenessThresholdMs,
      stale,
      parityStatus,
      checkedAt: now
    };
  }
}

export const sharedCandleSync = new CandleSyncService();
