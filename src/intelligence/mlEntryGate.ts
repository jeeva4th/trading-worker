import { SetupFeatureVector } from '../engine/setupDatasetLogger';
import { ChildProcess, spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

export interface MlPredictionDriver {
  feature: string;
  shapValue: number;
  direction: string;
}

export interface MlEntryPrediction {
  approve: boolean;
  winProbability: number;
  conformalUncertainty: number;
  regimeState: 'TREND' | 'CHOP' | 'WHIPLASH';
  recommendedSizeMultiplier: number;
  topDrivers: MlPredictionDriver[];
  latencyMs: number;
  fallbackUsed?: boolean;
  rejectionReason?: string;
}

export interface MlGateConfig {
  enabled: boolean;
  serviceUrl: string;
  timeoutMs: number;
  minWinProbability: number;
  maxConformalUncertainty: number;
  failClosedInLiveMode: boolean;
}

export const DEFAULT_ML_GATE_CONFIG: MlGateConfig = {
  enabled: process.env.ML_GATE_ENABLED === 'true',
  serviceUrl: process.env.ML_GATE_URL || 'http://127.0.0.1:4570',
  timeoutMs: 50,
  minWinProbability: 0.62,
  maxConformalUncertainty: 0.75,
  failClosedInLiveMode: true
};

/**
 * Low-latency TypeScript bridge to the local Python FastAPI ML Entry Filter (`quant-ml/server.py`).
 * Enforces hard gating: rejects if winProbability < threshold, conformalUncertainty > adaptiveThreshold,
 * regimeState === 'WHIPLASH', or service times out (> 50ms) / is offline in live mode.
 */
export class MlEntryGate {
  private config: MlGateConfig;
  private cache = new Map<string, { decision: MlEntryPrediction; expiresAt: number }>();

  constructor(config: Partial<MlGateConfig> = {}) {
    this.config = { ...DEFAULT_ML_GATE_CONFIG, ...config };
  }

  getCachedDecision(symbol: string, now = Date.now()): MlEntryPrediction | null {
    const entry = this.cache.get(symbol.toUpperCase());
    if (!entry || now > entry.expiresAt) return null;
    return entry.decision;
  }

  isEnabled(): boolean {
    return this.config.enabled;
  }

  getConfig(): MlGateConfig {
    return { ...this.config };
  }

  /**
   * Pure deterministic gate evaluation on a prediction response.
   */
  evaluatePrediction(pred: MlEntryPrediction): MlEntryPrediction {
    const reasons: string[] = [];
    if (!pred.approve) {
      reasons.push('ML model rejected setup');
    }
    if (pred.winProbability < this.config.minWinProbability) {
      reasons.push(`winProbability ${pred.winProbability.toFixed(3)} < ${this.config.minWinProbability}`);
    }
    if (pred.conformalUncertainty > this.config.maxConformalUncertainty) {
      reasons.push(`conformalUncertainty ${pred.conformalUncertainty.toFixed(3)} > ${this.config.maxConformalUncertainty}`);
    }
    if (pred.regimeState === 'WHIPLASH') {
      reasons.push('HMM regimeState === WHIPLASH');
    }

    if (reasons.length > 0) {
      return {
        ...pred,
        approve: false,
        recommendedSizeMultiplier: 0,
        rejectionReason: reasons.join('; ')
      };
    }

    return {
      ...pred,
      approve: true,
      recommendedSizeMultiplier: Math.max(0.5, Math.min(1.25, pred.recommendedSizeMultiplier || 1.0))
    };
  }

  /**
   * Queries `POST /predict-entry` with strict 50ms timeout.
   * If offline or > 50ms, defaults to NO_TRADE (`approve: false`) when `failClosedInLiveMode` is true.
   */
  async predictEntry(features: SetupFeatureVector): Promise<MlEntryPrediction> {
    const t0 = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(`${this.config.serviceUrl}/predict-entry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(features),
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = (await res.json()) as MlEntryPrediction;
      const evaluated = this.evaluatePrediction(raw);
      this.cache.set(features.symbol.toUpperCase(), { decision: evaluated, expiresAt: Date.now() + 15_000 });
      return evaluated;
    } catch (err: any) {
      const latencyMs = Number((performance.now() - t0).toFixed(2));
      const reason = err?.name === 'AbortError'
        ? `ML Entry Gate timeout (> ${this.config.timeoutMs}ms) — defaulting to NO_TRADE`
        : `ML Entry Gate offline (${err?.message || 'unreachable'}) — defaulting to NO_TRADE`;
      return {
        approve: !this.config.failClosedInLiveMode,
        winProbability: 0,
        conformalUncertainty: 1.0,
        regimeState: 'WHIPLASH',
        recommendedSizeMultiplier: this.config.failClosedInLiveMode ? 0 : 1.0,
        topDrivers: [{ feature: 'ml_service_health', shapValue: -1, direction: 'OFFLINE_OR_TIMEOUT' }],
        latencyMs,
        fallbackUsed: true,
        rejectionReason: reason
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export const sharedMlEntryGate = new MlEntryGate();

export interface MlSupervisorStatus {
  enabled: boolean;
  running: boolean;
  managedPid: number | null;
  serviceUrl: string;
  healthy: boolean;
  lastError: string | null;
  lastCheckAt: number;
  cachedSymbols: number;
  minWinProbability: number;
  maxConformalUncertainty: number;
}

/**
 * Optional local process supervisor for `quant-ml/server.py`.
 * Only spawns when `ML_GATE_ENABLED=true` and target URL is localhost.
 */
export class MlProcessSupervisor {
  private child: ChildProcess | null = null;
  private lastError: string | null = null;
  private lastHealthy = false;
  private lastCheckAt = 0;

  constructor(private gate: MlEntryGate = sharedMlEntryGate) {}

  private isLocalUrl(urlStr: string): boolean {
    try {
      const u = new URL(urlStr);
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    } catch {
      return false;
    }
  }

  startIfEnabled(): boolean {
    const cfg = this.gate.getConfig();
    if (!cfg.enabled || !this.isLocalUrl(cfg.serviceUrl) || this.child) return false;
    const serverScript = path.join(process.cwd(), 'quant-ml', 'server.py');
    if (!fs.existsSync(serverScript)) {
      this.lastError = `Missing ${serverScript}`;
      return false;
    }
    const venvPy = path.join(process.cwd(), 'quant-ml', '.venv', 'Scripts', 'python.exe');
    const pythonBin = fs.existsSync(venvPy) ? venvPy : (process.env.PYTHON_BIN || 'python');
    try {
      const u = new URL(cfg.serviceUrl);
      const port = u.port || '4570';
      const proc = spawn(pythonBin, [serverScript], {
        cwd: path.join(process.cwd(), 'quant-ml'),
        env: { ...process.env, ML_PORT: port, PORT: port },
        stdio: 'ignore',
        detached: false
      });
      this.child = proc;
      proc.on('exit', code => {
        this.child = null;
        if (code !== 0 && code !== null) this.lastError = `quant-ml exited with code ${code}`;
      });
      proc.on('error', err => {
        this.child = null;
        this.lastError = err.message;
      });
      return true;
    } catch (err: any) {
      this.lastError = err?.message || String(err);
      return false;
    }
  }

  async checkHealth(): Promise<MlSupervisorStatus> {
    const cfg = this.gate.getConfig();
    this.lastCheckAt = Date.now();
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch(`${cfg.serviceUrl}/health`, { signal: ctrl.signal });
      clearTimeout(t);
      this.lastHealthy = res.ok;
      if (res.ok) this.lastError = null;
    } catch (err: any) {
      this.lastHealthy = false;
      this.lastError = cfg.enabled ? (err?.message || 'unreachable') : null;
    }
    return {
      enabled: cfg.enabled,
      running: Boolean(this.child && !this.child.killed),
      managedPid: this.child?.pid ?? null,
      serviceUrl: cfg.serviceUrl,
      healthy: this.lastHealthy,
      lastError: this.lastError,
      lastCheckAt: this.lastCheckAt,
      cachedSymbols: 0,
      minWinProbability: cfg.minWinProbability,
      maxConformalUncertainty: cfg.maxConformalUncertainty
    };
  }

  stop(): void {
    if (this.child && !this.child.killed) {
      try { this.child.kill(); } catch { /* ignore */ }
    }
    this.child = null;
  }
}

export const sharedMlSupervisor = new MlProcessSupervisor(sharedMlEntryGate);
