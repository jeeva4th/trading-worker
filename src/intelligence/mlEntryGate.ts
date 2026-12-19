import { SetupFeatureVector } from '../engine/setupDatasetLogger';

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
