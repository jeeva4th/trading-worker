import { TechnicalIndicators } from '../indicators';
import { getIndexCatalog } from './catalog';
import { indianDataService, mapWithConcurrency } from './dataService';
import { SectorClassification, SectorRotationItem, SectorRotationReport } from './types';

function classifyMomentum(score: number): SectorClassification {
  if (score >= 35) return 'STRONG_BULLISH';
  if (score >= 12) return 'BULLISH';
  if (score <= -35) return 'STRONG_BEARISH';
  if (score <= -12) return 'BEARISH';
  return 'NEUTRAL';
}

function pctReturnFromCandles(closes: number[], lookback: number): number | null {
  if (closes.length <= lookback) return null;
  const now = closes[closes.length - 1];
  const prev = closes[closes.length - 1 - lookback];
  if (!prev || prev <= 0) return null;
  return Number((((now - prev) / prev) * 100).toFixed(2));
}

export async function analyzeSectorRotation(): Promise<SectorRotationReport> {
  const sectorDefs = getIndexCatalog().filter(i => i.category === 'SECTORAL');

  // Fetch NIFTY 50 daily candles for relative strength baseline
  const niftySeries = await indianDataService.fetchCandles('NIFTY50', '1d', 90).catch(() => ({ candles: [] as any[], meta: {} }));
  const niftyCloses = niftySeries.candles.map(c => c.close);
  const nifty1d = pctReturnFromCandles(niftyCloses, 1) ?? 0;
  const nifty1w = pctReturnFromCandles(niftyCloses, 5) ?? 0;
  const nifty1m = pctReturnFromCandles(niftyCloses, 21) ?? 0;

  const sectors: SectorRotationItem[] = await mapWithConcurrency(sectorDefs, 6, async def => {
    try {
      const { candles, meta } = await indianDataService.fetchCandles(def.id, '1d', 90);
      const closes = candles.map(c => c.close);
      const latest = candles[candles.length - 1];
      const price = Number(meta?.regularMarketPrice ?? latest.close);
      const dayChangePct = pctReturnFromCandles(closes, 1);
      const weekChangePct = pctReturnFromCandles(closes, 5);
      const monthChangePct = pctReturnFromCandles(closes, 21);

      const rsVsNifty1d = dayChangePct != null ? Number((dayChangePct - nifty1d).toFixed(2)) : null;
      const rsVsNifty1w = weekChangePct != null ? Number((weekChangePct - nifty1w).toFixed(2)) : null;
      const rsVsNifty1m = monthChangePct != null ? Number((monthChangePct - nifty1m).toFixed(2)) : null;

      const volSma = TechnicalIndicators.getVolumeSMA(candles, 20);
      const avgVol = volSma[volSma.length - 1] ?? 0;
      const relativeVolume = avgVol > 0 ? Number((latest.volume / avgVol).toFixed(2)) : null;

      const recentHigh20 = Math.max(...candles.slice(-21, -1).map(c => c.high));
      const recentLow20 = Math.min(...candles.slice(-21, -1).map(c => c.low));
      const breakoutState: SectorRotationItem['breakoutState'] =
        price > recentHigh20
          ? 'BREAKOUT'
          : price < recentLow20
            ? 'BREAKDOWN'
            : Math.abs((dayChangePct ?? 0)) < 0.35
              ? 'CONSOLIDATION'
              : 'NONE';

      const accumulationSignal: SectorRotationItem['accumulationSignal'] =
        (dayChangePct ?? 0) > 0.4 && (relativeVolume ?? 1) >= 1.25
          ? 'ACCUMULATION'
          : (dayChangePct ?? 0) < -0.4 && (relativeVolume ?? 1) >= 1.25
            ? 'DISTRIBUTION'
            : 'NEUTRAL';

      const rawScore =
        (dayChangePct ?? 0) * 14 +
        (weekChangePct ?? 0) * 6 +
        (monthChangePct ?? 0) * 2.5 +
        (rsVsNifty1w ?? 0) * 5;
      const momentumScore = Math.max(-100, Math.min(100, Math.round(rawScore)));

      return {
        indexId: def.id,
        sectorName: def.sectorKey || def.name,
        value: Number(price.toFixed(2)),
        dayChangePct,
        weekChangePct,
        monthChangePct,
        rsVsNifty1d,
        rsVsNifty1w,
        rsVsNifty1m,
        relativeVolume,
        momentumScore,
        classification: classifyMomentum(momentumScore),
        breakoutState,
        accumulationSignal,
        attribution: indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', latest.timestamp, 85)
      };
    } catch {
      return {
        indexId: def.id,
        sectorName: def.sectorKey || def.name,
        value: null,
        dayChangePct: null,
        weekChangePct: null,
        monthChangePct: null,
        rsVsNifty1d: null,
        rsVsNifty1w: null,
        rsVsNifty1m: null,
        relativeVolume: null,
        momentumScore: 0,
        classification: 'NEUTRAL',
        breakoutState: 'NONE',
        accumulationSignal: 'NEUTRAL',
        attribution: indianDataService.buildAttribution('UNAVAILABLE', 'UNAVAILABLE', undefined, 0)
      };
    }
  });

  const valid = sectors.filter(s => s.dayChangePct != null);
  const byDayDesc = [...valid].sort((a, b) => (b.dayChangePct ?? 0) - (a.dayChangePct ?? 0));
  const byWeekDesc = [...valid].sort((a, b) => (b.weekChangePct ?? -999) - (a.weekChangePct ?? -999));
  const byMonthDesc = [...valid].sort((a, b) => (b.monthChangePct ?? -999) - (a.monthChangePct ?? -999));

  const rotationFlows: SectorRotationReport['rotationFlows'] = [];
  if (byDayDesc.length >= 2) {
    const leaders = byDayDesc.slice(0, 2);
    const laggards = byDayDesc.slice(-2).reverse();
    for (let i = 0; i < Math.min(leaders.length, laggards.length); i++) {
      const spread = Number(((leaders[i].dayChangePct ?? 0) - (laggards[i].dayChangePct ?? 0)).toFixed(2));
      if (spread >= 0.75) {
        rotationFlows.push({
          fromSector: laggards[i].sectorName,
          toSector: leaders[i].sectorName,
          strengthSpreadPct: spread,
          rationale: `${leaders[i].sectorName} outperforming ${laggards[i].sectorName} by ${spread}% today (1W RS vs NIFTY: ${leaders[i].rsVsNifty1w ?? 0}% vs ${laggards[i].rsVsNifty1w ?? 0}%).`
        });
      }
    }
  }

  return {
    updatedAt: Date.now(),
    strongestToday: byDayDesc[0] || null,
    weakestToday: byDayDesc[byDayDesc.length - 1] || null,
    strongestWeek: byWeekDesc[0] || null,
    strongestMonth: byMonthDesc[0] || null,
    sectors: byDayDesc.length > 0 ? byDayDesc : sectors,
    rotationFlows,
    attribution: indianDataService.buildAttribution('COMPUTED', valid.length > 0 ? 'DELAYED' : 'UNAVAILABLE', Date.now(), valid.length > 0 ? 86 : 0)
  };
}
