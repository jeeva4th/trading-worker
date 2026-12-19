import { TechnicalIndicators } from '../indicators';
import { Candle } from '../types';
import { indianDataService, mapWithConcurrency } from './dataService';
import { niftyUniverseManager } from './universeManager';
import {
  ConstituentDefinition,
  ConstituentMtfFeatureSet,
  NiftyTimeframe,
  resolveSourceType,
  TimeframeFeatures
} from './types';

export const NIFTY_TIMEFRAMES: NiftyTimeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h', '1d'];

export function computeTimeframeFeaturesFromCandles(
  candles: Candle[],
  timeframe: NiftyTimeframe,
  isStale = false
): TimeframeFeatures | null {
  if (!Array.isArray(candles) || candles.length === 0) return null;
  const latest = candles[candles.length - 1];
  if (!Number.isFinite(latest.close) || latest.close <= 0) return null;

  const ema9 = TechnicalIndicators.getEMA(candles, 9).pop() ?? null;
  const ema20 = TechnicalIndicators.getEMA(candles, 20).pop() ?? null;
  const ema50 = TechnicalIndicators.getEMA(candles, 50).pop() ?? null;
  const ema200 = TechnicalIndicators.getEMA(candles, 200).pop() ?? null;
  const rsi14 = TechnicalIndicators.getRSI(candles, 14).pop() ?? null;
  const atr14 = TechnicalIndicators.getATR(candles, 14).pop() ?? null;
  const adxObj = TechnicalIndicators.getADX(candles, 14).pop() ?? null;
  const vwapObj = TechnicalIndicators.getSessionVWAP(candles).pop() ?? null;
  const volSma20 = TechnicalIndicators.getVolumeSMA(candles, 20).pop() ?? null;
  const rvol = volSma20 && volSma20 > 0 ? Number((latest.volume / volSma20).toFixed(2)) : null;

  return {
    timeframe,
    open: Number(latest.open.toFixed(2)),
    high: Number(latest.high.toFixed(2)),
    low: Number(latest.low.toFixed(2)),
    close: Number(latest.close.toFixed(2)),
    volume: latest.volume,
    vwap: vwapObj?.vwap != null ? Number(vwapObj.vwap.toFixed(2)) : null,
    atr14: atr14 != null ? Number(atr14.toFixed(2)) : null,
    rsi14: rsi14 != null ? Number(rsi14.toFixed(1)) : null,
    adx14: adxObj?.adx != null ? Number(adxObj.adx.toFixed(1)) : null,
    rvol,
    ema9: ema9 != null ? Number(ema9.toFixed(2)) : null,
    ema20: ema20 != null ? Number(ema20.toFixed(2)) : null,
    ema50: ema50 != null ? Number(ema50.toFixed(2)) : null,
    ema200: ema200 != null ? Number(ema200.toFixed(2)) : null,
    timestamp: latest.timestamp,
    is_stale: isStale
  };
}

export function isFeatureSetValid(feat: ConstituentMtfFeatureSet | null | undefined): boolean {
  if (!feat) return false;
  if (feat.is_stale) return false;
  if (!Number.isFinite(feat.lastPrice) || feat.lastPrice <= 0) return false;
  if (!Number.isFinite(feat.timestamp) || feat.timestamp <= 0) return false;
  return true;
}

export class MtfFeaturePipeline {
  private cache = new Map<string, { expiresAt: number; data: ConstituentMtfFeatureSet[] }>();

  async buildNifty50FeatureMatrix(
    timeframes: NiftyTimeframe[] = ['5m', '15m', '1d'],
    concurrency = 12
  ): Promise<ConstituentMtfFeatureSet[]> {
    const cacheKey = timeframes.slice().sort().join(',');
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const universe = niftyUniverseManager.getActiveUniverse();
    const bulkQuotes = await indianDataService.fetchBulkNifty50Quotes(universe.map(u => u.symbol));

    const results = await mapWithConcurrency(universe, concurrency, async (def: ConstituentDefinition) => {
      const quote = bulkQuotes.get(def.symbol.toUpperCase());
      const tfMap: Partial<Record<NiftyTimeframe, TimeframeFeatures>> = {};

      await Promise.all(
        timeframes.map(async tf => {
          try {
            const limit = tf === '1d' ? 260 : 120;
            const { candles } = await indianDataService.fetchCandles(def.nseTicker, tf, limit);
            const feat = computeTimeframeFeaturesFromCandles(candles, tf, Boolean(quote?.attribution.isStale));
            if (feat) tfMap[tf] = feat;
          } catch {
            // Leave timeframe absent if feed fails
          }
        })
      );

      const d1 = tfMap['1d'];
      const intradayTf = tfMap['5m'] || tfMap['15m'] || tfMap['3m'] || tfMap['1m'] || tfMap['30m'] || tfMap['1h'];
      const lastPrice = quote?.price ?? intradayTf?.close ?? d1?.close ?? 0;
      const prevClose = quote?.previousClose ?? d1?.open ?? lastPrice;
      const changePercent =
        quote?.changePercent ?? (prevClose > 0 && lastPrice > 0 ? Number((((lastPrice - prevClose) / prevClose) * 100).toFixed(2)) : 0);

      const isStale =
        Boolean(quote?.attribution.isStale) ||
        lastPrice <= 0 ||
        Object.keys(tfMap).length === 0;

      const sourceType = quote
        ? resolveSourceType(quote.attribution.source, quote.attribution.freshness)
        : 'DELAYED_PUBLIC';

      return {
        symbol: def.symbol,
        name: def.name,
        sector: def.sector,
        weight: def.niftyWeight,
        lastPrice,
        prevClose,
        changePercent,
        dayHigh: quote?.dayHigh ?? intradayTf?.high ?? d1?.high ?? lastPrice,
        dayLow: quote?.dayLow ?? intradayTf?.low ?? d1?.low ?? lastPrice,
        volume: quote?.volume ?? d1?.volume ?? 0,
        rvol: intradayTf?.rvol ?? d1?.rvol ?? null,
        intradayVwap: intradayTf?.vwap ?? d1?.vwap ?? null,
        timeframes: tfMap,
        timestamp: quote?.attribution.marketTimestamp ?? intradayTf?.timestamp ?? d1?.timestamp ?? Date.now(),
        is_stale: isStale,
        staleReason: isStale ? (quote?.attribution.staleReason || 'Missing or stale constituent feed') : undefined,
        source_type: sourceType
      } satisfies ConstituentMtfFeatureSet;
    });

    this.cache.set(cacheKey, { expiresAt: Date.now() + 8_000, data: results });
    return results;
  }
}

export const mtfFeaturePipeline = new MtfFeaturePipeline();
