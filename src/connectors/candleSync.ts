/**
 * CandleSync — official-exchange kline stream with strict candle hygiene.
 *
 * Sits alongside the existing BinanceWsStreamManager (which stays untouched as
 * the price cache) and adds what it lacked:
 * - strict monotonic UTC timestamps (epoch ms internally, seconds exposed),
 * - deduplication of out-of-order ticks (older-than-last-closed dropped,
 *   same-open updates the forming candle in place),
 * - gap detection with automatic REST backfill on reconnect / gap,
 * - feed-health / staleness reporting for the parity endpoint.
 *
 * Pure logic (ingest/merge/gaps/health) is unit-tested with synthetic ticks;
 * the WebSocket transport is a thin shell over it and degrades to REST-only
 * when WebSocket is unavailable or the network is down.
 */
import { Candle } from '../types';
import { Instrument, resolveBinanceTarget } from '../config/instruments';

export interface SyncedCandle extends Candle {
  /** Candle open, epoch seconds (Lightweight Charts / TV convention). */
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

export function timeframeToMs(tf: string): number {
  const map: Record<string, number> = {
    '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
    '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000,
    '6h': 21_600_000, '12h': 43_200_000, '1d': 86_400_000, '1w': 604_800_000
  };
  return map[tf] ?? 3_600_000;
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
 * Pure — returns a new array.
 */
export function mergeCandles(existing: Candle[], incoming: Candle[], cap = 1500): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of existing) byTime.set(c.timestamp, c);
  for (const c of incoming) {
    if (Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0) {
      byTime.set(c.timestamp, c);
    }
  }
  const merged = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export interface FeedHealth {
  stale: boolean;
  ageMs: number | null;
  staleAfterMs: number;
  lastTickAt: number | null;
}

export function feedHealth(lastTickAt: number | null, staleAfterMs: number, now = Date.now()): FeedHealth {
  if (!lastTickAt) return { stale: true, ageMs: null, staleAfterMs, lastTickAt: null };
  const ageMs = Math.max(0, now - lastTickAt);
  return { stale: ageMs > staleAfterMs, ageMs, staleAfterMs, lastTickAt };
}

interface SeriesState {
  candles: Candle[];
  lastTickAt: number | null;
  droppedOutOfOrder: number;
  gapsDetected: number;
}

export type BackfillFetcher = (symbol: string, timeframe: string, limit: number) => Promise<Candle[] | null>;

export class CandleSync {
  private series = new Map<string, SeriesState>();
  private streams = new Map<string, { ws: WebSocket | null; timer: NodeJS.Timeout | null; closed: boolean }>();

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

  /**
   * Ingest one candle tick. Monotonic rule: a tick older than the latest
   * candle open is out-of-order and dropped (counted); a tick with the same
   * open updates the forming candle; a newer open appends and reports any gap.
   */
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
      if (this.backfill) void this.backfillGap(symbol, timeframe, gap);
    }
    s.candles.push(candle);
    if (s.candles.length > this.cap) s.candles = s.candles.slice(s.candles.length - this.cap);
    void closed;
    return { accepted: true, updatedForming: false, gap };
  }

  /** Seed/replace history (REST load), merged + deduped + monotonic. */
  seed(symbol: string, timeframe: string, candles: Candle[]): void {
    const s = this.state(symbol, timeframe);
    s.candles = mergeCandles(s.candles, candles, this.cap);
    if (candles.length) s.lastTickAt = Date.now();
  }

  private async backfillGap(symbol: string, timeframe: string, gap: GapRange): Promise<void> {
    if (!this.backfill) return;
    try {
      const fetched = await this.backfill(symbol, timeframe, Math.min(1000, gap.missingBars + 2));
      if (fetched && fetched.length) {
        const s = this.state(symbol, timeframe);
        s.candles = mergeCandles(
          s.candles,
          fetched.filter(c => c.timestamp >= gap.fromMs && c.timestamp <= gap.toMs),
          this.cap
        );
      }
    } catch {
      // Backfill is best-effort; gap remains visible in stats/parity.
    }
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

  health(inst: Instrument, symbol: string, timeframe: string, now = Date.now()): FeedHealth {
    const s = this.series.get(this.key(symbol, timeframe));
    return feedHealth(s?.lastTickAt ?? null, inst.staleAfterMs, now);
  }

  /**
   * Ensure an official Binance kline WebSocket for this instrument/timeframe.
   * Spot: stream.binance.com, futures: fstream.binance.com — venue always
   * matches the registry (gold = futures). Reconnects with backoff and
   * triggers a REST backfill of the last bars on every reconnect.
   */
  ensureStream(symbol: string, timeframe: string): boolean {
    if (typeof WebSocket !== 'function') return false;
    const target = resolveBinanceTarget(symbol);
    const k = this.key(symbol, timeframe);
    if (this.streams.has(k)) return true;
    const base = target.isFuture ? 'wss://fstream.binance.com/ws' : 'wss://stream.binance.com:9443/ws';
    const url = `${base}/${target.restSymbol.toLowerCase()}@kline_${timeframe}`;
    const entry: { ws: WebSocket | null; timer: NodeJS.Timeout | null; closed: boolean } = {
      ws: null, timer: null, closed: false
    };
    this.streams.set(k, entry);
    let attempts = 0;
    const connect = () => {
      if (entry.closed) return;
      try {
        const ws = new WebSocket(url);
        entry.ws = ws;
        ws.onopen = () => {
          attempts = 0;
          if (this.backfill) {
            void this.backfill(symbol, timeframe, 5)
              .then(c => { if (c && c.length) this.seed(symbol, timeframe, c); })
              .catch(() => null);
          }
        };
        ws.onmessage = (ev: MessageEvent) => {
          try {
            const data = JSON.parse(String(ev.data));
            const kline = data?.k;
            if (!kline) return;
            this.ingest(symbol, timeframe, {
              timestamp: Number(kline.t),
              open: Number(kline.o),
              high: Number(kline.h),
              low: Number(kline.l),
              close: Number(kline.c),
              volume: Number(kline.v)
            }, Boolean(kline.x));
          } catch { /* malformed frame: ignore */ }
        };
        ws.onclose = () => {
          if (entry.closed) return;
          attempts += 1;
          const delay = Math.min(30_000, 1000 * Math.pow(2, Math.min(5, attempts)));
          entry.timer = setTimeout(connect, delay);
          entry.timer.unref?.();
        };
        ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
      } catch {
        entry.timer = setTimeout(connect, 5000);
        entry.timer.unref?.();
      }
    };
    connect();
    return true;
  }

  closeAll(): void {
    for (const entry of this.streams.values()) {
      entry.closed = true;
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.ws?.close(); } catch { /* noop */ }
    }
    this.streams.clear();
  }
}

export interface ParityInput {
  candle: SyncedCandle | null;
  lastPrice: number | null;
  spreadBps: number | null;
  latencyMs: number | null;
  health: FeedHealth;
  sessionOpen: boolean;
  source: string;
}

/** Build the parity-check payload. Pure; never fabricates numbers. */
export function buildParityReport(inst: Instrument, symbol: string, timeframe: string, input: ParityInput) {
  const warnings: string[] = [];
  if (!input.candle) warnings.push('No live candle available (feed unreachable or warming up).');
  if (input.health.stale) {
    warnings.push(
      input.health.ageMs === null
        ? 'No tick received yet for this symbol/timeframe.'
        : `Feed stale: last tick ${input.health.ageMs}ms ago (limit ${input.health.staleAfterMs}ms).`
    );
  }
  if (!input.sessionOpen) warnings.push(`Session closed (${inst.sessionHours.open}–${inst.sessionHours.close} ${inst.timezone}); prices are last-session values.`);
  if (inst.basisBadge) warnings.push(`Basis badge: ${inst.basisNote || 'chart feed differs from execution venue.'}`);
  if (inst.precisionSource === 'fallback') warnings.push('Precision/tick are fallback defaults; CCXT hydration has not completed.');
  if (input.spreadBps === null) warnings.push('Spread unavailable (no order-book snapshot).');

  return {
    symbol,
    canonicalId: inst.canonicalId,
    timeframe,
    venue: { exchange: inst.exchange, marketType: inst.marketType, ccxtSymbol: inst.ccxtSymbol, restSymbol: inst.restSymbol },
    tvSymbol: inst.tvSymbol,
    basisBadge: inst.basisBadge,
    basisNote: inst.basisNote ?? null,
    tickSize: inst.tickSize,
    pricePrecision: inst.pricePrecision,
    precisionSource: inst.precisionSource,
    timezone: inst.timezone,
    sessionHours: inst.sessionHours,
    sessionOpen: input.sessionOpen,
    candle: input.candle
      ? {
          time: input.candle.time,
          open: input.candle.open,
          high: input.candle.high,
          low: input.candle.low,
          close: input.candle.close,
          volume: input.candle.volume,
          closed: input.candle.closed
        }
      : null,
    lastPrice: input.lastPrice,
    spreadBps: input.spreadBps,
    feedLatencyMs: input.latencyMs,
    stale: input.health.stale,
    tickAgeMs: input.health.ageMs,
    staleAfterMs: input.health.staleAfterMs,
    source: input.source,
    ok: warnings.length === 0,
    warnings
  };
}
