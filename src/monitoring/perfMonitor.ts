import os from 'os';

export type PerfMetricCategory =
  | 'marketData'
  | 'calculation'
  | 'portfolioUpdate'
  | 'agentEvaluation'
  | 'strategyDecision'
  | 'orderExecution'
  | 'dbPersistence'
  | 'httpApi';

export interface LatencyStats {
  count: number;
  avgMs: number;
  medianMs: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  lastMs: number;
}

export interface SlowOperationRecord {
  category: PerfMetricCategory;
  label: string;
  durationMs: number;
  timestamp: number;
}

export interface PerformanceTelemetryReport {
  uptimeSec: number;
  memoryMb: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
  cpuCount: number;
  loadAvg1m: number;
  metrics: Record<PerfMetricCategory, LatencyStats>;
  slowestOperations: SlowOperationRecord[];
}

const CATEGORIES: PerfMetricCategory[] = [
  'marketData',
  'calculation',
  'portfolioUpdate',
  'agentEvaluation',
  'strategyDecision',
  'orderExecution',
  'dbPersistence',
  'httpApi'
];

/**
 * Low-overhead rolling performance telemetry monitor.
 * Tracks avg, median, P95, P99 latencies across all trading subsystems.
 */
export class PerformanceMonitor {
  private samples = new Map<PerfMetricCategory, number[]>();
  private slowest: SlowOperationRecord[] = [];
  private maxSamples = 250;
  private startedAt = Date.now();

  constructor() {
    for (const c of CATEGORIES) {
      this.samples.set(c, []);
    }
  }

  record(category: PerfMetricCategory, durationMs: number, label: string = category): void {
    const safeMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    const arr = this.samples.get(category) || [];
    arr.push(safeMs);
    if (arr.length > this.maxSamples) arr.shift();
    this.samples.set(category, arr);

    if (safeMs >= 15) {
      this.slowest.push({
        category,
        label,
        durationMs: Number(safeMs.toFixed(2)),
        timestamp: Date.now()
      });
      this.slowest.sort((a, b) => b.durationMs - a.durationMs);
      if (this.slowest.length > 15) this.slowest.length = 15;
    }
  }

  measureSync<T>(category: PerfMetricCategory, label: string, fn: () => T): T {
    const t0 = performance.now();
    try {
      return fn();
    } finally {
      this.record(category, performance.now() - t0, label);
    }
  }

  async measureAsync<T>(category: PerfMetricCategory, label: string, fn: () => Promise<T>): Promise<T> {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      this.record(category, performance.now() - t0, label);
    }
  }

  private summarize(arr: number[]): LatencyStats {
    if (arr.length === 0) {
      return { count: 0, avgMs: 0, medianMs: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, lastMs: 0 };
    }
    const sorted = [...arr].sort((a, b) => a - b);
    const sum = arr.reduce((a, b) => a + b, 0);
    const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
    return {
      count: arr.length,
      avgMs: Number((sum / arr.length).toFixed(3)),
      medianMs: Number(pick(0.5).toFixed(3)),
      p95Ms: Number(pick(0.95).toFixed(3)),
      p99Ms: Number(pick(0.99).toFixed(3)),
      maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
      lastMs: Number(arr[arr.length - 1].toFixed(3))
    };
  }

  getReport(): PerformanceTelemetryReport {
    const mem = process.memoryUsage();
    const metrics = {} as Record<PerfMetricCategory, LatencyStats>;
    for (const c of CATEGORIES) {
      metrics[c] = this.summarize(this.samples.get(c) || []);
    }
    return {
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      memoryMb: {
        rss: Number((mem.rss / 1048576).toFixed(1)),
        heapUsed: Number((mem.heapUsed / 1048576).toFixed(1)),
        heapTotal: Number((mem.heapTotal / 1048576).toFixed(1))
      },
      cpuCount: os.cpus().length,
      loadAvg1m: Number((os.loadavg()[0] || 0).toFixed(2)),
      metrics,
      slowestOperations: [...this.slowest]
    };
  }
}

export const globalPerfMonitor = new PerformanceMonitor();
