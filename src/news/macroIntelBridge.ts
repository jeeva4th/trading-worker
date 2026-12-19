/**
 * TypeScript Bridge for the Python Multi-Agent Global News & Macroeconomic
 * Intelligence Layer (`python/brain/intelligence_synthesizer.py`).
 *
 * Designed as a non-blocking, gracefully degrading intelligence layer that:
 *  - Batches periodic macro intelligence runs via `python/quant_bridge.py`
 *  - Supports breaking-news event triggers and shadow-mode validation (`SHADOW_MODE=true`)
 *  - Never blocks or crashes PaperTrader's synchronous tick loop on Python/LLM/API failure
 */

import fs from 'fs';
import path from 'path';
import { runPythonQuantBridge } from '../engine/pythonQuantBridge';

export interface MacroRegimeSummary {
  regime: 'RISK_ON' | 'RISK_OFF' | 'HIGH_VOLATILITY' | 'TRANSITIONAL';
  confidence: number;
  central_bank_stance: 'DOVISH' | 'HAWKISH' | 'NEUTRAL' | 'MIXED';
  inflation_trajectory: 'COOLING' | 'REACCELERATING' | 'STICKY' | 'UNCERTAIN';
  geopolitical_risk_score: number;
  benefiting_assets: string[];
  suffering_assets: string[];
  key_drivers: string[];
  used_llm: boolean;
  summary: string;
}

export interface MacroAssetImpactSummary {
  symbol: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  conviction: number;
  time_horizon: 'SCALP_INTRADAY' | 'SWING_DAYS' | 'MACRO_WEEKS';
  catalysts: string[];
  indirect_macro_links: string[];
  news_sentiment_score: number;
  macro_alignment: 'ALIGNED' | 'HEADWIND' | 'NEUTRAL';
  used_llm: boolean;
  rationale: string;
}

export interface MacroDebateSummary {
  symbol: string;
  initial_direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  initial_conviction: number;
  bull_researcher_case: string[];
  bear_researcher_case: string[];
  bull_score: number;
  bear_score: number;
  priced_in_risk: 'LOW' | 'MODERATE' | 'HIGH';
  adjusted_direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  adjusted_conviction: number;
  conviction_delta: number;
  used_llm: boolean;
  synthesis: string;
}

export interface MacroFusedSignalSummary {
  symbol: string;
  technical_action: 'BUY' | 'SELL' | 'HOLD';
  technical_confidence: number;
  macro_direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  macro_conviction: number;
  time_horizon: 'SCALP_INTRADAY' | 'SWING_DAYS' | 'MACRO_WEEKS';
  fused_action: 'BUY' | 'SELL' | 'HOLD';
  fused_confidence: number;
  position_size_multiplier: number;
  alignment: 'FULL_ALIGNMENT' | 'MACRO_VETO' | 'MACRO_CAUTION' | 'TECHNICAL_ONLY' | 'NEUTRAL';
  shadow_mode: boolean;
  hypothetical_adjustment: string;
  reasoning: string;
}

export interface MarketIntelligenceReport {
  schema_version: string;
  report_id: string;
  generated_at_utc: string;
  shadow_mode: boolean;
  degraded_fallback: boolean;
  degraded_reasons: string[];
  batch_interval_minutes: number;
  event_driven_triggered: boolean;
  served_from_cache: boolean;
  ingestion_stats?: Record<string, any>;
  macro_regime: MacroRegimeSummary;
  asset_impacts: Record<string, MacroAssetImpactSummary>;
  debates: Record<string, MacroDebateSummary>;
  fused_signals: Record<string, MacroFusedSignalSummary>;
  memory_context?: Record<string, any>;
}

export interface MacroSignalEvaluation {
  action: 'BUY' | 'SELL' | 'HOLD';
  score: number;
  sizeMultiplier: number;
  blocked: boolean;
  shadowMode: boolean;
  shadowNote?: string;
  macroDirection?: string;
  macroConviction?: number;
  regime?: string;
}

export class MacroIntelBridge {
  private cachedReport: MarketIntelligenceReport | null = null;
  private lastFetchAt = 0;
  private inflight: Promise<MarketIntelligenceReport | null> | null = null;
  private readonly batchIntervalMs: number;
  private readonly dataDir: string;
  private readonly latestPath: string;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    const intervalMin = Math.max(1, Number(process.env.MACRO_BATCH_INTERVAL_MIN || 30));
    this.batchIntervalMs = intervalMin * 60 * 1000;
    this.dataDir = dataDir;
    this.latestPath = path.join(dataDir, 'macro_intel_latest.json');
    this.loadDiskCache();
  }

  public isShadowMode(): boolean {
    const raw = process.env.SHADOW_MODE;
    if (raw === undefined || raw.trim() === '') return true;
    return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
  }

  private loadDiskCache(): void {
    try {
      if (fs.existsSync(this.latestPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.latestPath, 'utf-8'));
        if (parsed && parsed.macro_regime && parsed.report_id) {
          this.cachedReport = parsed as MarketIntelligenceReport;
          const ts = Date.parse(parsed.generated_at_utc || '');
          if (Number.isFinite(ts)) {
            this.lastFetchAt = ts;
          }
        }
      }
    } catch {
      // Ignore corrupt disk cache; fallback will refresh cleanly.
    }
  }

  public getCachedReport(): MarketIntelligenceReport | null {
    if (!this.cachedReport) {
      this.loadDiskCache();
    }
    return this.cachedReport;
  }

  public scheduleBackgroundRefresh(
    trackedAssets?: string[],
    currentPrices?: Record<string, number>
  ): void {
    if (this.inflight) return;
    if (Date.now() - this.lastFetchAt < this.batchIntervalMs) return;

    this.inflight = this.fetchReport({
      trackedAssets,
      currentPrices,
      forceRefresh: false,
      includeLiveFeeds: true
    })
      .catch(() => null)
      .finally(() => {
        this.inflight = null;
      });
  }

  public async fetchReport(options: {
    trackedAssets?: string[];
    technicalSignals?: Array<{
      symbol: string;
      action: 'BUY' | 'SELL' | 'HOLD';
      confidence: number;
      current_price?: number;
      regime?: string;
    }>;
    currentPrices?: Record<string, number>;
    injectedArticles?: Array<Record<string, any>>;
    injectedCalendar?: Array<Record<string, any>>;
    forceRefresh?: boolean;
    disableLlm?: boolean;
    includeLiveFeeds?: boolean;
    shadowMode?: boolean;
    simulateFailure?: boolean;
  } = {}): Promise<MarketIntelligenceReport | null> {
    if (
      !options.forceRefresh &&
      !options.injectedArticles?.length &&
      !options.injectedCalendar?.length &&
      this.cachedReport &&
      Date.now() - this.lastFetchAt < this.batchIntervalMs
    ) {
      return this.cachedReport;
    }

    const res = await runPythonQuantBridge<{ ok: boolean; report?: MarketIntelligenceReport; error?: string }>(
      'macro_news_intel',
      {
        dataDir: this.dataDir,
        trackedAssets: options.trackedAssets,
        technicalSignals: options.technicalSignals,
        currentPrices: options.currentPrices,
        injectedArticles: options.injectedArticles,
        injectedCalendar: options.injectedCalendar,
        forceRefresh: Boolean(options.forceRefresh),
        disableLlm: Boolean(options.disableLlm),
        includeLiveFeeds: options.includeLiveFeeds !== false,
        shadowMode: options.shadowMode !== undefined ? options.shadowMode : this.isShadowMode(),
        simulateFailure: Boolean(options.simulateFailure)
      },
      25000
    );

    if (res.ok && res.report) {
      this.cachedReport = res.report as MarketIntelligenceReport;
      this.lastFetchAt = Date.now();
      return this.cachedReport;
    }

    return this.cachedReport;
  }

  public evaluateCachedSignal(
    symbol: string,
    action: 'BUY' | 'SELL' | 'HOLD',
    baseScore: number
  ): MacroSignalEvaluation {
    const shadowMode = this.isShadowMode();
    const report = this.getCachedReport();

    if (!report || report.degraded_fallback || action === 'HOLD') {
      return {
        action,
        score: baseScore,
        sizeMultiplier: 1.0,
        blocked: false,
        shadowMode
      };
    }

    const debate = report.debates?.[symbol];
    const impact = report.asset_impacts?.[symbol];
    if (!debate || !impact) {
      return {
        action,
        score: baseScore,
        sizeMultiplier: 1.0,
        blocked: false,
        shadowMode,
        regime: report.macro_regime?.regime
      };
    }

    const dir = debate.adjusted_direction;
    const conv = Number(debate.adjusted_conviction || 0);
    const regime = report.macro_regime?.regime || 'TRANSITIONAL';
    const aligned =
      (action === 'BUY' && dir === 'BULLISH') || (action === 'SELL' && dir === 'BEARISH');
    const opposed =
      (action === 'BUY' && dir === 'BEARISH') || (action === 'SELL' && dir === 'BULLISH');

    let hypotheticalAction: 'BUY' | 'SELL' | 'HOLD' = action;
    let hypotheticalScore = baseScore;
    let hypotheticalMult = 1.0;
    let blocked = false;
    let note = `[MacroIntel ${regime}] ${symbol} ${dir} (${(conv * 100).toFixed(0)}% ${impact.time_horizon})`;

    if (aligned) {
      hypotheticalScore = Math.min(100, Math.round(baseScore + conv * 12));
      hypotheticalMult = Math.min(1.35, Number((1 + conv * 0.3).toFixed(2)));
      note += ` aligns (+${Math.round(conv * 12)} score, ${hypotheticalMult}x size)`;
    } else if (opposed && conv >= 0.68) {
      hypotheticalAction = 'HOLD';
      hypotheticalScore = Math.max(0, Math.round(baseScore - 28));
      hypotheticalMult = 0;
      blocked = true;
      note += ` OPPOSES -> would VETO ${action}`;
    } else if (opposed && conv >= 0.35) {
      hypotheticalScore = Math.max(0, Math.round(baseScore - conv * 18));
      hypotheticalMult = Number(Math.max(0.4, 1 - conv * 0.55).toFixed(2));
      note += ` caution (${hypotheticalMult}x size)`;
    }

    if (shadowMode) {
      return {
        action,
        score: baseScore,
        sizeMultiplier: 1.0,
        blocked: false,
        shadowMode: true,
        shadowNote: `SHADOW ${note}`,
        macroDirection: dir,
        macroConviction: conv,
        regime
      };
    }

    return {
      action: hypotheticalAction,
      score: hypotheticalScore,
      sizeMultiplier: hypotheticalMult,
      blocked,
      shadowMode: false,
      shadowNote: note,
      macroDirection: dir,
      macroConviction: conv,
      regime
    };
  }
}

export const sharedMacroIntelBridge = new MacroIntelBridge();
