import { CanonicalInstrument, resolveInstrument } from '../config/instruments';
import { Candle } from '../types';

export interface ReconciledCandle extends Candle {
  timeSec: number;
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
    case '1d': return 86400;
    default: return 3600;
  }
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

export class CandleSyncService {
  private lastFeedLatency = new Map<string, number>();
  private lastFeedUpdate = new Map<string, number>();
  private candlesBySeries = new Map<string, { candles: Candle[]; seededAt: number; lastWsAt: number }>();

  private seriesKey(symbol: string, timeframe: string): string {
    const inst = resolveInstrument(symbol);
    return `${inst.canonicalId}:${timeframe}`;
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
    this.lastFeedLatency.set(inst.canonicalId, Math.max(0, Math.round(latencyMs)));
    this.lastFeedUpdate.set(inst.canonicalId, updatedAt);
  }

  buildParityReport(params: {
    symbol: string;
    timeframe: string;
    candles: Candle[];
    fetchLatencyMs?: number;
    now?: number;
  }): ParityCheckReport {
    const now = params.now ?? Date.now();
    const inst = resolveInstrument(params.symbol);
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
