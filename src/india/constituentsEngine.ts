import { TechnicalIndicators } from '../indicators';
import { detectSupportResistance } from '../intelligence/marketStructure';
import { getNifty50Constituents } from './catalog';
import { indianDataService, mapWithConcurrency, resolveAccuratePrevClose } from './dataService';
import { ConstituentDefinition, ConstituentSnapshot, ConstituentTechnicals } from './types';

export interface ConstituentsExplorerReport {
  updatedAt: number;
  indexId: string;
  indexPrice: number | null;
  weightsSyncedFromNse: boolean;
  constituents: ConstituentSnapshot[];
  rankings: {
    byWeight: ConstituentSnapshot[];
    topPositiveContributors: ConstituentSnapshot[];
    topNegativeContributors: ConstituentSnapshot[];
    topGainers: ConstituentSnapshot[];
    topLosers: ConstituentSnapshot[];
    highestVolume: ConstituentSnapshot[];
    highestRelativeVolume: ConstituentSnapshot[];
  };
}

function deriveTrend(price: number, ema20: number | null, ema50: number | null): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  if (ema20 == null || ema50 == null) return 'NEUTRAL';
  if (price > ema20 && ema20 > ema50) return 'BULLISH';
  if (price < ema20 && ema20 < ema50) return 'BEARISH';
  return 'NEUTRAL';
}

export async function analyzeConstituent(
  def: ConstituentDefinition,
  indexId: 'NIFTY50' | 'BANKNIFTY' | 'FINNIFTY' | 'SENSEX' = 'NIFTY50',
  indexPrice: number | null = null,
  includeIntraday = false
): Promise<ConstituentSnapshot> {
  const weight =
    indexId === 'BANKNIFTY'
      ? def.bankNiftyWeight ?? 0
      : indexId === 'FINNIFTY'
        ? def.finniftyWeight ?? 0
        : indexId === 'SENSEX'
          ? def.sensexWeight ?? 0
          : def.niftyWeight;

  try {
    const [{ candles: dailyCandles, meta }, intradayCandles] = await Promise.all([
      indianDataService.fetchCandles(def.nseTicker, '1d', 260),
      includeIntraday ? indianDataService.fetchCandles(def.nseTicker, '15m', 80).catch(() => ({ candles: [] })) : Promise.resolve({ candles: [] })
    ]);

    const latest = dailyCandles[dailyCandles.length - 1];
    const price = Number(meta?.regularMarketPrice ?? latest.close);
    const prevClose = resolveAccuratePrevClose(dailyCandles, meta) ?? latest.close;
    const change = price - prevClose;
    const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;
    const volume = Number(meta?.regularMarketVolume ?? latest.volume ?? 0);

    const volSma = TechnicalIndicators.getVolumeSMA(dailyCandles, 20);
    const avgVol20d = volSma[volSma.length - 1] ?? null;
    const relativeVolume = avgVol20d && avgVol20d > 0 ? Number((volume / avgVol20d).toFixed(2)) : null;

    const ema9List = TechnicalIndicators.getEMA(dailyCandles, 9);
    const ema20List = TechnicalIndicators.getEMA(dailyCandles, 20);
    const ema50List = TechnicalIndicators.getEMA(dailyCandles, 50);
    const ema200List = TechnicalIndicators.getEMA(dailyCandles, 200);
    const rsiList = TechnicalIndicators.getRSI(dailyCandles, 14);
    const macdList = TechnicalIndicators.getMACD(dailyCandles, 12, 26, 9);
    const atrList = TechnicalIndicators.getATR(dailyCandles, 14);
    const adxList = TechnicalIndicators.getADX(dailyCandles, 14);

    const ema9 = ema9List[ema9List.length - 1] ?? null;
    const ema20 = ema20List[ema20List.length - 1] ?? null;
    const ema50 = ema50List[ema50List.length - 1] ?? null;
    const ema200 = ema200List[ema200List.length - 1] ?? null;
    const rsi14 = rsiList[rsiList.length - 1] ?? null;
    const macdObj = macdList[macdList.length - 1] ?? null;
    const atr14 = atrList[atrList.length - 1] ?? price * 0.015;
    const adxObj = adxList[adxList.length - 1] ?? null;
    const adx14 = adxObj?.adx ?? null;

    const vwapSource = intradayCandles.candles.length >= 10 ? intradayCandles.candles : dailyCandles.slice(-20);
    const vwapList = TechnicalIndicators.getSessionVWAP(vwapSource);
    const vwap = vwapList[vwapList.length - 1]?.vwap ?? null;

    const sr = detectSupportResistance(dailyCandles, atr14);
    const support = sr.supportLevels.length > 0 ? Number(sr.supportLevels[0].toFixed(2)) : null;
    const resistance = sr.resistanceLevels.length > 0 ? Number(sr.resistanceLevels[0].toFixed(2)) : null;

    const dailyTrend = deriveTrend(price, ema20, ema50);
    const weeklyTrend = deriveTrend(price, ema50, ema200);
    const intradayTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      vwap != null
        ? price > vwap * 1.001 && changePercent > 0
          ? 'BULLISH'
          : price < vwap * 0.999 && changePercent < 0
            ? 'BEARISH'
            : 'NEUTRAL'
        : changePercent > 0.25
          ? 'BULLISH'
          : changePercent < -0.25
            ? 'BEARISH'
            : 'NEUTRAL';

    const dailyContributionPct = Number(((weight / 100) * changePercent).toFixed(4));
    const dailyContributionPts =
      indexPrice != null ? Number(((dailyContributionPct / 100) * indexPrice).toFixed(2)) : null;

    const technicals: ConstituentTechnicals = {
      vwap: vwap != null ? Number(vwap.toFixed(2)) : null,
      rsi14: rsi14 != null ? Number(rsi14.toFixed(1)) : null,
      macd: macdObj?.MACD != null ? Number(macdObj.MACD.toFixed(2)) : null,
      macdSignal: macdObj?.signal != null ? Number(macdObj.signal.toFixed(2)) : null,
      macdHistogram: macdObj?.histogram != null ? Number(macdObj.histogram.toFixed(2)) : null,
      ema9: ema9 != null ? Number(ema9.toFixed(2)) : null,
      ema20: ema20 != null ? Number(ema20.toFixed(2)) : null,
      ema50: ema50 != null ? Number(ema50.toFixed(2)) : null,
      ema200: ema200 != null ? Number(ema200.toFixed(2)) : null,
      adx14: adx14 != null ? Number(adx14.toFixed(1)) : null,
      atr14: Number(atr14.toFixed(2)),
      support,
      resistance,
      intradayTrend,
      dailyTrend,
      weeklyTrend
    };

    const marketTs = meta?.regularMarketTime ? Number(meta.regularMarketTime) * 1000 : latest.timestamp;
    return {
      symbol: def.symbol,
      name: def.name,
      sector: def.sector,
      exchange: 'NSE',
      price: Number(price.toFixed(2)),
      change: Number(change.toFixed(2)),
      changePercent: Number(changePercent.toFixed(2)),
      open: Number(latest.open.toFixed(2)),
      previousClose: Number(prevClose.toFixed(2)),
      dayHigh: Number((meta?.regularMarketDayHigh ?? latest.high).toFixed(2)),
      dayLow: Number((meta?.regularMarketDayLow ?? latest.low).toFixed(2)),
      week52High: meta?.fiftyTwoWeekHigh != null ? Number(Number(meta.fiftyTwoWeekHigh).toFixed(2)) : null,
      week52Low: meta?.fiftyTwoWeekLow != null ? Number(Number(meta.fiftyTwoWeekLow).toFixed(2)) : null,
      volume,
      avgVolume20d: avgVol20d != null ? Math.round(avgVol20d) : null,
      relativeVolume,
      marketCapCr: null,
      freeFloatMarketCapCr: null,
      indexWeight: weight,
      dailyContributionPct,
      dailyContributionPts,
      institutionalOwnershipPct: null,
      latestResultsSummary: null,
      technicals,
      attribution: indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', marketTs, 88)
    };
  } catch (err) {
    return {
      symbol: def.symbol,
      name: def.name,
      sector: def.sector,
      exchange: 'NSE',
      price: null,
      change: null,
      changePercent: null,
      open: null,
      previousClose: null,
      dayHigh: null,
      dayLow: null,
      week52High: null,
      week52Low: null,
      volume: null,
      avgVolume20d: null,
      relativeVolume: null,
      marketCapCr: null,
      freeFloatMarketCapCr: null,
      indexWeight: weight,
      dailyContributionPct: 0,
      dailyContributionPts: null,
      institutionalOwnershipPct: null,
      latestResultsSummary: null,
      technicals: {
        vwap: null,
        rsi14: null,
        macd: null,
        macdSignal: null,
        macdHistogram: null,
        ema9: null,
        ema20: null,
        ema50: null,
        ema200: null,
        adx14: null,
        atr14: null,
        support: null,
        resistance: null,
        intradayTrend: 'NEUTRAL',
        dailyTrend: 'NEUTRAL',
        weeklyTrend: 'NEUTRAL'
      },
      attribution: {
        source: 'UNAVAILABLE',
        freshness: 'UNAVAILABLE',
        fetchedAt: Date.now(),
        confidence: 0,
        isStale: true,
        staleReason: err instanceof Error ? err.message : 'Feed unavailable'
      }
    };
  }
}

export async function buildNifty50Explorer(): Promise<ConstituentsExplorerReport> {
  const [weightsSynced, niftyQuote] = await Promise.all([
    indianDataService.syncConstituentWeightsFromNse('NIFTY50'),
    indianDataService.fetchNormalizedQuote('NIFTY50')
  ]);

  const defs = getNifty50Constituents();
  const constituents = await mapWithConcurrency(defs, 16, d =>
    analyzeConstituent(d, 'NIFTY50', niftyQuote.price, false)
  );

  const valid = constituents.filter(c => c.price != null);

  return {
    updatedAt: Date.now(),
    indexId: 'NIFTY50',
    indexPrice: niftyQuote.price,
    weightsSyncedFromNse: weightsSynced,
    constituents,
    rankings: {
      byWeight: [...valid].sort((a, b) => b.indexWeight - a.indexWeight).slice(0, 15),
      topPositiveContributors: [...valid].sort((a, b) => b.dailyContributionPct - a.dailyContributionPct).slice(0, 10),
      topNegativeContributors: [...valid].sort((a, b) => a.dailyContributionPct - b.dailyContributionPct).slice(0, 10),
      topGainers: [...valid].sort((a, b) => (b.changePercent ?? 0) - (a.changePercent ?? 0)).slice(0, 10),
      topLosers: [...valid].sort((a, b) => (a.changePercent ?? 0) - (b.changePercent ?? 0)).slice(0, 10),
      highestVolume: [...valid].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, 10),
      highestRelativeVolume: [...valid].sort((a, b) => (b.relativeVolume ?? 0) - (a.relativeVolume ?? 0)).slice(0, 10)
    }
  };
}
