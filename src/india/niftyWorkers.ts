import { computeEnhancedBreadth } from './breadthEngine';
import { computeEnhancedContribution } from './contributionEngine';
import { indianDataService } from './dataService';
import { indiaStore } from './db';
import { analyzeDerivatives } from './derivativesEngine';
import { detectNiftyDivergences } from './divergenceEngine';
import { fetchInstitutionalActivity } from './institutionalEngine';
import { isFeatureSetValid, mtfFeaturePipeline } from './mtfFeaturePipeline';
import { analyzeSectorRotation } from './sectorRotation';
import {
  ConstituentMtfFeatureSet,
  DivergenceAlert,
  EnhancedBreadthMetrics,
  EnhancedContributionReport,
  NiftyIntelligenceSnapshot,
  NiftyTimeframe,
  resolveSourceType
} from './types';
import { niftyUniverseManager } from './universeManager';

export class ConstituentsScannerWorker {
  async run(timeframes: NiftyTimeframe[] = ['5m', '15m', '1d']): Promise<ConstituentMtfFeatureSet[]> {
    await niftyUniverseManager.syncFromLiveFeed(false).catch(() => null);
    return mtfFeaturePipeline.buildNifty50FeatureMatrix(timeframes);
  }
}

export class MarketBreadthWorker {
  run(features: ConstituentMtfFeatureSet[]): EnhancedBreadthMetrics {
    return computeEnhancedBreadth(features);
  }
}

export class IndexContributionWorker {
  run(
    features: ConstituentMtfFeatureSet[],
    niftyLevel: number | null,
    niftyChangePct: number | null
  ): EnhancedContributionReport {
    return computeEnhancedContribution(features, niftyLevel, niftyChangePct);
  }
}

export class SectorRotationWorker {
  async run() {
    const report = await analyzeSectorRotation().catch(() => null);
    if (!report) return [];
    return report.sectors.map(s => ({
      sector: s.sectorName,
      changePct: s.dayChangePct,
      rsVsNifty: s.rsVsNifty1d,
      momentumScore: s.momentumScore
    }));
  }
}

export class RelativeStrengthWorker {
  run(features: ConstituentMtfFeatureSet[], niftyChangePct: number | null) {
    const base = niftyChangePct ?? 0;
    const valid = features
      .filter(isFeatureSetValid)
      .map(f => ({
        symbol: f.symbol,
        rsVsNifty: Number((f.changePercent - base).toFixed(2)),
        changePercent: f.changePercent,
        rvol: f.rvol
      }))
      .sort((a, b) => b.rsVsNifty - a.rsVsNifty);

    return {
      leaders: valid.slice(0, 6),
      laggards: valid.slice(-6).reverse()
    };
  }
}

export class InstitutionalFlowWorker {
  async run(): Promise<NiftyIntelligenceSnapshot['institutionalContext']> {
    const [inst, derivs, vixQuote] = await Promise.all([
      fetchInstitutionalActivity().catch(() => null),
      analyzeDerivatives('NIFTY').catch(() => null),
      indianDataService.fetchNormalizedQuote('INDIAVIX').catch(() => null)
    ]);

    const fiiAttr = inst?.fiiDiiCash.attribution;
    const vixAttr = vixQuote?.attribution;
    const derivAttr = derivs?.attribution;

    return {
      fiiNetCr: {
        value: inst?.fiiDiiCash.available ? inst.fiiDiiCash.fiiNetCr : null,
        source_type: fiiAttr ? resolveSourceType(fiiAttr.source, fiiAttr.freshness) : 'DELAYED_PUBLIC',
        as_of_timestamp: fiiAttr?.fetchedAt ?? Date.now(),
        is_stale: !inst?.fiiDiiCash.available,
        note: inst?.fiiDiiCash.available ? `As of ${inst.fiiDiiCash.date}` : 'NSE FII/DII EOD unavailable'
      },
      diiNetCr: {
        value: inst?.fiiDiiCash.available ? inst.fiiDiiCash.diiNetCr : null,
        source_type: fiiAttr ? resolveSourceType(fiiAttr.source, fiiAttr.freshness) : 'DELAYED_PUBLIC',
        as_of_timestamp: fiiAttr?.fetchedAt ?? Date.now(),
        is_stale: !inst?.fiiDiiCash.available
      },
      pcrOi: {
        value: derivs?.available ? derivs.pcrOi : null,
        source_type: derivAttr ? resolveSourceType(derivAttr.source, derivAttr.freshness) : 'DELAYED_PUBLIC',
        as_of_timestamp: derivAttr?.fetchedAt ?? Date.now(),
        is_stale: !derivs?.available
      },
      indiaVix: {
        value: vixQuote?.price ?? null,
        source_type: vixAttr ? resolveSourceType(vixAttr.source, vixAttr.freshness) : 'DELAYED_PUBLIC',
        as_of_timestamp: vixAttr?.marketTimestamp ?? Date.now(),
        is_stale: Boolean(vixQuote?.attribution.isStale ?? true)
      },
      futuresBuildup: {
        value: derivs?.available ? derivs.futures.buildupState : 'UNAVAILABLE',
        source_type: derivAttr ? resolveSourceType(derivAttr.source, derivAttr.freshness) : 'DELAYED_PUBLIC',
        as_of_timestamp: derivAttr?.fetchedAt ?? Date.now(),
        is_stale: !derivs?.available
      },
      largeDealsCount: inst?.largeDeals.length ?? 0
    };
  }
}

export class DivergenceDetectionWorker {
  run(params: {
    niftyChangePct: number | null;
    niftyAtIntradayHigh: boolean;
    niftyBreakout: 'UP' | 'DOWN' | 'NONE';
    breadth: EnhancedBreadthMetrics;
    contribution: EnhancedContributionReport;
    sectorLeaders: Array<{ sector: string; changePct: number | null; rsVsNifty: number | null; momentumScore: number }>;
  }): DivergenceAlert[] {
    return detectNiftyDivergences(params);
  }
}

export class IntelligenceSynthesizer {
  private scanner = new ConstituentsScannerWorker();
  private breadthWorker = new MarketBreadthWorker();
  private contribWorker = new IndexContributionWorker();
  private sectorWorker = new SectorRotationWorker();
  private rsWorker = new RelativeStrengthWorker();
  private instWorker = new InstitutionalFlowWorker();
  private divWorker = new DivergenceDetectionWorker();

  private cachedSnapshot: { expiresAt: number; data: NiftyIntelligenceSnapshot } | null = null;
  private lastPersistedAt = 0;

  async synthesize(forceRefresh = false, persist = true): Promise<NiftyIntelligenceSnapshot> {
    if (!forceRefresh && this.cachedSnapshot && this.cachedSnapshot.expiresAt > Date.now()) {
      return this.cachedSnapshot.data;
    }

    const timings: Record<string, number> = {};
    const tStart = performance.now();

    const tScan0 = performance.now();
    const [niftyQuote, features, sectorLeaders, institutionalContext] = await Promise.all([
      indianDataService.fetchNormalizedQuote('NIFTY50'),
      this.scanner.run(['5m', '15m', '1d']),
      this.sectorWorker.run(),
      this.instWorker.run()
    ]);
    timings.ConstituentsScanner = Math.round(performance.now() - tScan0);

    const tBreadth0 = performance.now();
    const breadth = this.breadthWorker.run(features);
    timings.MarketBreadthAgent = Math.round(performance.now() - tBreadth0);

    const tContrib0 = performance.now();
    const contribution = this.contribWorker.run(features, niftyQuote.price, niftyQuote.changePercent);
    timings.IndexContributionAgent = Math.round(performance.now() - tContrib0);

    const tRs0 = performance.now();
    const rs = this.rsWorker.run(features, niftyQuote.changePercent);
    timings.RelativeStrengthAgent = Math.round(performance.now() - tRs0);

    const niftyAtIntradayHigh =
      niftyQuote.price != null &&
      niftyQuote.dayHigh != null &&
      niftyQuote.dayHigh > 0 &&
      niftyQuote.price >= niftyQuote.dayHigh * 0.9985;

    const niftyBreakout: 'UP' | 'DOWN' | 'NONE' =
      (niftyQuote.changePercent ?? 0) >= 0.65 && niftyAtIntradayHigh
        ? 'UP'
        : (niftyQuote.changePercent ?? 0) <= -0.65 &&
            niftyQuote.price != null &&
            niftyQuote.dayLow != null &&
            niftyQuote.price <= niftyQuote.dayLow * 1.0015
          ? 'DOWN'
          : 'NONE';

    const tDiv0 = performance.now();
    const divergences = this.divWorker.run({
      niftyChangePct: niftyQuote.changePercent,
      niftyAtIntradayHigh,
      niftyBreakout,
      breadth,
      contribution,
      sectorLeaders
    });
    timings.DivergenceDetectionAgent = Math.round(performance.now() - tDiv0);

    const isStale = Boolean(niftyQuote.attribution.isStale) || breadth.is_stale;
    const topPosStr = contribution.top5Positive
      .slice(0, 3)
      .map(c => `${c.symbol} (${c.estimated_index_points >= 0 ? '+' : ''}${c.estimated_index_points}pt)`)
      .join(', ');
    const topNegStr = contribution.top5Negative
      .slice(0, 3)
      .map(c => `${c.symbol} (${c.estimated_index_points}pt)`)
      .join(', ');

    const divSummary =
      divergences.length > 0
        ? `Active divergences: ${divergences.map(d => `[${d.type}] ${d.name}`).join('; ')}.`
        : 'No major index-vs-constituent divergences active.';

    const narrativeSummary =
      `NIFTY 50 at ${niftyQuote.price ?? 'N/A'} (${niftyQuote.changePercent != null ? `${niftyQuote.changePercent >= 0 ? '+' : ''}${niftyQuote.changePercent}%` : 'N/A'}) | ` +
      `Regime: ${breadth.breadthRegime} (Score ${breadth.breadthStrengthScore}/100, ${breadth.advances} Adv / ${breadth.declines} Dec). ` +
      `Top lift: ${topPosStr || 'None'}. Top drag: ${topNegStr || 'None'}. ` +
      `${contribution.heavyweightConcentrationRisk.explanation} ${divSummary}`;

    timings.TotalSynthesis = Math.round(performance.now() - tStart);

    const snapshot: NiftyIntelligenceSnapshot = {
      snapshotId: `NIFTY_SNAP_${Date.now()}`,
      timestamp: Date.now(),
      is_stale: isStale,
      staleReason: isStale ? (niftyQuote.attribution.staleReason || 'Stale NIFTY or constituent feed') : undefined,
      niftyLevel: niftyQuote.price,
      niftyChangePct: niftyQuote.changePercent,
      indiaVix: institutionalContext.indiaVix.value,
      breadth,
      contribution,
      divergences,
      sectorLeaders: sectorLeaders.slice(0, 8),
      relativeStrengthLeaders: rs.leaders,
      relativeStrengthLaggards: rs.laggards,
      institutionalContext,
      narrativeSummary,
      workerTimingsMs: timings
    };

    this.cachedSnapshot = { expiresAt: Date.now() + 15_000, data: snapshot };

    if (persist && !isStale && Date.now() - this.lastPersistedAt >= 60_000) {
      indiaStore.appendNiftySnapshot(snapshot);
      this.lastPersistedAt = Date.now();
    }

    return snapshot;
  }
}

export const niftyIntelligenceSynthesizer = new IntelligenceSynthesizer();
