import { TechnicalIndicators } from '../indicators';
import { getNifty50Constituents } from './catalog';
import { indianDataService, mapWithConcurrency, resolveAccuratePrevClose } from './dataService';
import { isFeatureSetValid, mtfFeaturePipeline } from './mtfFeaturePipeline';
import { analyzeSectorRotation } from './sectorRotation';
import {
  BreadthRegime5,
  ConstituentMtfFeatureSet,
  EnhancedBreadthMetrics,
  MarketBreadthReport,
  SectorBreadthRow
} from './types';

export function classifyBreadthRegime5(score: number): BreadthRegime5 {
  if (score >= 75) return 'Strong Bullish Breadth';
  if (score >= 58) return 'Moderate Bullish Breadth';
  if (score >= 42) return 'Neutral/Mixed Breadth';
  if (score >= 25) return 'Moderate Bearish Breadth';
  return 'Strong Bearish Breadth';
}

export function computeEnhancedBreadth(features: ConstituentMtfFeatureSet[]): EnhancedBreadthMetrics {
  const valid = features.filter(isFeatureSetValid);
  const totalTracked = valid.length;

  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let aboveVwap = 0, totVwap = 0;
  let aboveEma9 = 0, totEma9 = 0;
  let aboveEma20 = 0, totEma20 = 0;
  let aboveEma50 = 0, totEma50 = 0;
  let aboveEma200 = 0, totEma200 = 0;
  let newIntradayHighs = 0;
  let newIntradayLows = 0;

  const sectorAgg = new Map<string, { adv: number; dec: number; unc: number; sumChg: number; count: number; weightSum: number }>();

  for (const f of valid) {
    if (f.changePercent > 0.05) advances++;
    else if (f.changePercent < -0.05) declines++;
    else unchanged++;

    const vwap = f.intradayVwap;
    if (vwap != null && vwap > 0) {
      totVwap++;
      if (f.lastPrice > vwap) aboveVwap++;
    }

    const d1 = f.timeframes['1d'];
    const intra = f.timeframes['5m'] || f.timeframes['15m'] || d1;
    const ema9 = intra?.ema9 ?? d1?.ema9 ?? null;
    const ema20 = d1?.ema20 ?? intra?.ema20 ?? null;
    const ema50 = d1?.ema50 ?? null;
    const ema200 = d1?.ema200 ?? null;

    if (ema9 != null) { totEma9++; if (f.lastPrice > ema9) aboveEma9++; }
    if (ema20 != null) { totEma20++; if (f.lastPrice > ema20) aboveEma20++; }
    if (ema50 != null) { totEma50++; if (f.lastPrice > ema50) aboveEma50++; }
    if (ema200 != null) { totEma200++; if (f.lastPrice > ema200) aboveEma200++; }

    if (f.dayHigh > 0 && f.lastPrice >= f.dayHigh * 0.9985 && f.changePercent > 0.1) newIntradayHighs++;
    if (f.dayLow > 0 && f.lastPrice <= f.dayLow * 1.0015 && f.changePercent < -0.1) newIntradayLows++;

    const sec = sectorAgg.get(f.sector) || { adv: 0, dec: 0, unc: 0, sumChg: 0, count: 0, weightSum: 0 };
    if (f.changePercent > 0.05) sec.adv++;
    else if (f.changePercent < -0.05) sec.dec++;
    else sec.unc++;
    sec.sumChg += f.changePercent;
    sec.count++;
    sec.weightSum += f.weight;
    sectorAgg.set(f.sector, sec);
  }

  const adRatio = declines > 0 ? Number((advances / declines).toFixed(2)) : advances > 0 ? advances : null;
  const advancePct = totalTracked > 0 ? Number(((advances / totalTracked) * 100).toFixed(1)) : 50;
  const pctAboveVwap = totVwap > 0 ? Number(((aboveVwap / totVwap) * 100).toFixed(1)) : null;
  const pctAboveEma9 = totEma9 > 0 ? Number(((aboveEma9 / totEma9) * 100).toFixed(1)) : null;
  const pctAboveEma20 = totEma20 > 0 ? Number(((aboveEma20 / totEma20) * 100).toFixed(1)) : null;
  const pctAboveEma50 = totEma50 > 0 ? Number(((aboveEma50 / totEma50) * 100).toFixed(1)) : null;
  const pctAboveEma200 = totEma200 > 0 ? Number(((aboveEma200 / totEma200) * 100).toFixed(1)) : null;

  const sectorBreadth: SectorBreadthRow[] = Array.from(sectorAgg.entries())
    .map(([sector, s]) => ({
      sector,
      advances: s.adv,
      declines: s.dec,
      unchanged: s.unc,
      adRatio: s.dec > 0 ? Number((s.adv / s.dec).toFixed(2)) : s.adv > 0 ? s.adv : null,
      avgChangePct: s.count > 0 ? Number((s.sumChg / s.count).toFixed(2)) : 0,
      weightSum: Number(s.weightSum.toFixed(2))
    }))
    .sort((a, b) => b.avgChangePct - a.avgChangePct);

  const bullishSecCount = sectorBreadth.filter(s => s.advances > s.declines).length;
  const secBullPct = sectorBreadth.length > 0 ? (bullishSecCount / sectorBreadth.length) * 100 : 50;

  const highLowTotal = newIntradayHighs + newIntradayLows;
  const highLowScore = highLowTotal > 0 ? (newIntradayHighs / highLowTotal) * 100 : 50;

  const emaScores = [pctAboveEma9, pctAboveEma20, pctAboveEma50, pctAboveEma200].filter(
    (v): v is number => v != null
  );
  const emaAvg = emaScores.length > 0 ? emaScores.reduce((a, b) => a + b, 0) / emaScores.length : advancePct;

  const rawBreadthScore =
    totalTracked === 0
      ? 50
      : advancePct * 0.3 +
        (pctAboveVwap ?? advancePct) * 0.25 +
        emaAvg * 0.25 +
        secBullPct * 0.1 +
        highLowScore * 0.1;
  const breadthStrengthScore = Math.max(0, Math.min(100, Math.round(rawBreadthScore)));

  const rvolLeaders = valid
    .filter(f => f.rvol != null)
    .sort((a, b) => (b.rvol ?? 0) - (a.rvol ?? 0))
    .slice(0, 5)
    .map(f => ({ symbol: f.symbol, rvol: f.rvol as number, changePercent: f.changePercent, sector: f.sector }));

  const sortedPerf = [...valid].sort((a, b) => b.changePercent - a.changePercent);
  const topPerformers = sortedPerf.slice(0, 5).map(f => ({
    symbol: f.symbol,
    changePercent: f.changePercent,
    sector: f.sector,
    weight: f.weight
  }));
  const bottomPerformers = sortedPerf
    .slice(-5)
    .reverse()
    .map(f => ({
      symbol: f.symbol,
      changePercent: f.changePercent,
      sector: f.sector,
      weight: f.weight
    }));

  return {
    updatedAt: Date.now(),
    totalTracked,
    advances,
    declines,
    unchanged,
    adRatio,
    advancePct,
    pctAboveVwap,
    pctAboveEma9,
    pctAboveEma20,
    pctAboveEma50,
    pctAboveEma200,
    newIntradayHighs,
    newIntradayLows,
    rvolLeaders,
    topPerformers,
    bottomPerformers,
    sectorBreadth,
    breadthStrengthScore,
    breadthRegime: classifyBreadthRegime5(breadthStrengthScore),
    is_stale: totalTracked === 0,
    source_type: valid.some(v => v.source_type === 'VERIFIED_EXCHANGE') ? 'VERIFIED_EXCHANGE' : 'DERIVED_ESTIMATE'
  };
}

export async function analyzeEnhancedMarketBreadth(): Promise<EnhancedBreadthMetrics> {
  const features = await mtfFeaturePipeline.buildNifty50FeatureMatrix(['5m', '1d']);
  return computeEnhancedBreadth(features);
}

export async function analyzeMarketBreadth(): Promise<MarketBreadthReport> {
  const [niftyQuote, sectorReport] = await Promise.all([
    indianDataService.fetchNormalizedQuote('NIFTY50'),
    analyzeSectorRotation().catch(() => null)
  ]);

  const universe = getNifty50Constituents();
  const rows = await mapWithConcurrency(universe, 16, async def => {
    try {
      const { candles, meta } = await indianDataService.fetchCandles(def.nseTicker, '1d', 260);
      const latest = candles[candles.length - 1];
      const price = Number(meta?.regularMarketPrice ?? latest.close);
      const prevClose = resolveAccuratePrevClose(candles, meta) ?? latest.close;
      const changePct = prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0;
      const gapPct = prevClose > 0 ? ((latest.open - prevClose) / prevClose) * 100 : 0;

      const ema20 = TechnicalIndicators.getEMA(candles, 20).pop() ?? null;
      const ema50 = TechnicalIndicators.getEMA(candles, 50).pop() ?? null;
      const ema200 = TechnicalIndicators.getEMA(candles, 200).pop() ?? null;

      return {
        ok: true,
        changePct,
        gapPct,
        above20: ema20 != null ? price > ema20 : null,
        above50: ema50 != null ? price > ema50 : null,
        above200: ema200 != null ? price > ema200 : null,
        new52High: meta?.fiftyTwoWeekHigh != null && latest.high >= Number(meta.fiftyTwoWeekHigh) * 0.999,
        new52Low: meta?.fiftyTwoWeekLow != null && latest.low <= Number(meta.fiftyTwoWeekLow) * 1.001
      };
    } catch {
      return { ok: false, changePct: 0, gapPct: 0, above20: null, above50: null, above200: null, new52High: false, new52Low: false };
    }
  });

  const valid = rows.filter(r => r.ok);
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let new52WeekHighs = 0;
  let new52WeekLows = 0;
  let gapUpCount = 0;
  let gapDownCount = 0;
  let cnt20 = 0, tot20 = 0;
  let cnt50 = 0, tot50 = 0;
  let cnt200 = 0, tot200 = 0;

  for (const r of valid) {
    if (r.changePct > 0.05) advances++;
    else if (r.changePct < -0.05) declines++;
    else unchanged++;

    if (r.new52High) new52WeekHighs++;
    if (r.new52Low) new52WeekLows++;
    if (r.gapPct >= 0.35) gapUpCount++;
    if (r.gapPct <= -0.35) gapDownCount++;

    if (r.above20 != null) { tot20++; if (r.above20) cnt20++; }
    if (r.above50 != null) { tot50++; if (r.above50) cnt50++; }
    if (r.above200 != null) { tot200++; if (r.above200) cnt200++; }
  }

  const totalTracked = valid.length;
  const advanceDeclineRatio = declines > 0 ? Number((advances / declines).toFixed(2)) : advances > 0 ? advances : null;
  const advancePct = totalTracked > 0 ? Number(((advances / totalTracked) * 100).toFixed(1)) : 0;

  let bullishSectors = 0;
  let bearishSectors = 0;
  let neutralSectors = 0;
  if (sectorReport) {
    for (const s of sectorReport.sectors) {
      if (s.classification === 'STRONG_BULLISH' || s.classification === 'BULLISH') bullishSectors++;
      else if (s.classification === 'STRONG_BEARISH' || s.classification === 'BEARISH') bearishSectors++;
      else neutralSectors++;
    }
  }

  const niftyPct = niftyQuote.changePercent;
  let divergenceDetected = false;
  let divergenceType: MarketBreadthReport['divergenceType'] = 'NONE';
  let divergenceExplanation = 'Index price action is aligned with underlying stock breadth.';

  if (niftyPct != null && totalTracked >= 20) {
    if (niftyPct >= 0.25 && advancePct < 42) {
      divergenceDetected = true;
      divergenceType = 'BEARISH_BREADTH_DIVERGENCE';
      divergenceExplanation = `NIFTY 50 is up +${niftyPct.toFixed(2)}% while only ${advancePct}% of constituents are advancing (${advances} adv vs ${declines} dec) — narrow heavyweight-driven rally.`;
    } else if (niftyPct <= -0.25 && advancePct > 58) {
      divergenceDetected = true;
      divergenceType = 'BULLISH_BREADTH_DIVERGENCE';
      divergenceExplanation = `NIFTY 50 is down ${niftyPct.toFixed(2)}% while ${advancePct}% of constituents are advancing (${advances} adv vs ${declines} dec) — heavyweight drag masking broader strength.`;
    }
  }

  return {
    updatedAt: Date.now(),
    universeName: 'NIFTY 50 Constituents',
    totalTracked,
    advances,
    declines,
    unchanged,
    advanceDeclineRatio,
    advancePct,
    pctAboveEma20: tot20 > 0 ? Number(((cnt20 / tot20) * 100).toFixed(1)) : null,
    pctAboveEma50: tot50 > 0 ? Number(((cnt50 / tot50) * 100).toFixed(1)) : null,
    pctAboveEma200: tot200 > 0 ? Number(((cnt200 / tot200) * 100).toFixed(1)) : null,
    new52WeekHighs,
    new52WeekLows,
    gapUpCount,
    gapDownCount,
    bullishSectors,
    bearishSectors,
    neutralSectors,
    niftyChangePct: niftyPct,
    divergenceDetected,
    divergenceType,
    divergenceExplanation,
    attribution: indianDataService.buildAttribution('COMPUTED', totalTracked > 0 ? 'DELAYED' : 'UNAVAILABLE', Date.now(), totalTracked > 0 ? 88 : 0)
  };
}
