import { TechnicalIndicators } from '../indicators';
import {
  analyzeMarketStructure,
  computeVolumeProfile,
  detectFairValueGaps,
  detectLiquiditySweeps,
  detectOrderBlocks,
  detectSupportResistance
} from '../intelligence/marketStructure';
import { Candle } from '../types';
import { indianDataService } from './dataService';
import { IndianTechnicalAnalysisReport } from './types';

function computeStochastic(candles: Candle[], period = 14): { k: number | null; d: number | null } {
  if (candles.length < period + 3) return { k: null, d: null };
  const kValues: number[] = [];
  for (let i = period - 1; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const highest = Math.max(...slice.map(c => c.high));
    const lowest = Math.min(...slice.map(c => c.low));
    const denom = highest - lowest;
    kValues.push(denom > 0 ? ((candles[i].close - lowest) / denom) * 100 : 50);
  }
  const k = kValues[kValues.length - 1];
  const dSlice = kValues.slice(-3);
  const d = dSlice.reduce((s, v) => s + v, 0) / dSlice.length;
  return { k: Number(k.toFixed(1)), d: Number(d.toFixed(1)) };
}

function computeObv(candles: Candle[]): { obv: number; trend: 'RISING' | 'FALLING' | 'FLAT' } {
  if (candles.length < 2) return { obv: 0, trend: 'FLAT' };
  const series: number[] = [0];
  let obv = 0;
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].close > candles[i - 1].close) obv += candles[i].volume;
    else if (candles[i].close < candles[i - 1].close) obv -= candles[i].volume;
    series.push(obv);
  }
  const prev5 = series[Math.max(0, series.length - 6)];
  const trend = obv > prev5 * 1.01 ? 'RISING' : obv < prev5 * 0.99 ? 'FALLING' : 'FLAT';
  return { obv: Math.round(obv), trend };
}

export async function analyzeIndianTechnicals(
  symbol = 'NIFTY50',
  timeframe = '1h'
): Promise<IndianTechnicalAnalysisReport> {
  const { candles, meta } = await indianDataService.fetchCandles(symbol, timeframe, 260);
  const latest = candles[candles.length - 1];
  const lastPrice = Number(meta?.regularMarketPrice ?? latest.close);

  const ema9 = TechnicalIndicators.getEMA(candles, 9).pop() ?? null;
  const ema20 = TechnicalIndicators.getEMA(candles, 20).pop() ?? null;
  const ema50 = TechnicalIndicators.getEMA(candles, 50).pop() ?? null;
  const ema100 = TechnicalIndicators.getEMA(candles, 100).pop() ?? null;
  const ema200 = TechnicalIndicators.getEMA(candles, 200).pop() ?? null;

  const sma20Slice = candles.slice(-20);
  const sma20 =
    sma20Slice.length === 20
      ? Number((sma20Slice.reduce((s, c) => s + c.close, 0) / 20).toFixed(2))
      : null;

  const vwapObj = TechnicalIndicators.getSessionVWAP(candles).pop();
  const vwap = vwapObj ? Number(vwapObj.vwap.toFixed(2)) : null;

  const alignment: IndianTechnicalAnalysisReport['trend']['alignment'] =
    ema9 != null && ema20 != null && ema50 != null && ema9 > ema20 && ema20 > ema50
      ? 'BULLISH_STACK'
      : ema9 != null && ema20 != null && ema50 != null && ema9 < ema20 && ema20 < ema50
        ? 'BEARISH_STACK'
        : 'MIXED';

  const rsi14 = TechnicalIndicators.getRSI(candles, 14).pop() ?? null;
  const macdObj = TechnicalIndicators.getMACD(candles, 12, 26, 9).pop() ?? null;
  const adx14 = TechnicalIndicators.getADX(candles, 14).pop()?.adx ?? null;
  const atr14 = TechnicalIndicators.getATR(candles, 14).pop() ?? lastPrice * 0.015;
  const stoch = computeStochastic(candles, 14);
  const roc12 =
    candles.length > 13 && candles[candles.length - 13].close > 0
      ? Number((((lastPrice - candles[candles.length - 13].close) / candles[candles.length - 13].close) * 100).toFixed(2))
      : null;

  const volSma = TechnicalIndicators.getVolumeSMA(candles, 20).pop() ?? 0;
  const relativeVolume = volSma > 0 ? Number((latest.volume / volSma).toFixed(2)) : null;
  const obvRes = computeObv(candles);
  const vp = computeVolumeProfile(candles, 60, 20);

  const structure = analyzeMarketStructure(candles);
  const sr = detectSupportResistance(candles, atr14);
  const sweeps = detectLiquiditySweeps(candles, 20);
  const fvgs = detectFairValueGaps(candles, 40).filter(z => !z.mitigated);
  const obs = detectOrderBlocks(candles, 40);

  const high20 = Math.max(...candles.slice(-21, -1).map(c => c.high));
  const low20 = Math.min(...candles.slice(-21, -1).map(c => c.low));
  const breakoutState: 'BREAKOUT' | 'BREAKDOWN' | 'NONE' =
    lastPrice > high20 ? 'BREAKOUT' : lastPrice < low20 ? 'BREAKDOWN' : 'NONE';

  const marketStructure: IndianTechnicalAnalysisReport['priceAction']['marketStructure'] =
    structure.bias === 'BULLISH'
      ? 'UPTREND_HH_HL'
      : structure.bias === 'BEARISH'
        ? 'DOWNTREND_LH_LL'
        : 'RANGING';

  const lastEvent: IndianTechnicalAnalysisReport['priceAction']['lastEvent'] =
    structure.event === 'CHOCH_BULL'
      ? 'CHOCH_BULLISH'
      : structure.event === 'CHOCH_BEAR'
        ? 'CHOCH_BEARISH'
        : structure.event === 'BOS_BULL'
          ? 'BOS_BULLISH'
          : structure.event === 'BOS_BEAR'
            ? 'BOS_BEARISH'
            : 'NONE';

  const liquiditySweep: IndianTechnicalAnalysisReport['priceAction']['liquiditySweep'] =
    sweeps.bullishSweep ? 'SSL_SWEPT' : sweeps.bearishSweep ? 'BSL_SWEPT' : 'NONE';

  return {
    symbol: symbol.toUpperCase(),
    timeframe,
    candleCount: candles.length,
    lastPrice: Number(lastPrice.toFixed(2)),
    trend: {
      ema9: ema9 != null ? Number(ema9.toFixed(2)) : null,
      ema20: ema20 != null ? Number(ema20.toFixed(2)) : null,
      ema50: ema50 != null ? Number(ema50.toFixed(2)) : null,
      ema100: ema100 != null ? Number(ema100.toFixed(2)) : null,
      ema200: ema200 != null ? Number(ema200.toFixed(2)) : null,
      sma20,
      vwap,
      alignment
    },
    momentum: {
      rsi14: rsi14 != null ? Number(rsi14.toFixed(1)) : null,
      macd: macdObj?.MACD != null ? Number(macdObj.MACD.toFixed(2)) : null,
      macdSignal: macdObj?.signal != null ? Number(macdObj.signal.toFixed(2)) : null,
      macdHistogram: macdObj?.histogram != null ? Number(macdObj.histogram.toFixed(2)) : null,
      stochK: stoch.k,
      stochD: stoch.d,
      adx14: adx14 != null ? Number(adx14.toFixed(1)) : null,
      roc12
    },
    volume: {
      currentVolume: latest.volume,
      relativeVolume,
      obv: obvRes.obv,
      obvTrend: obvRes.trend,
      poc: vp?.poc ?? null,
      vah: vp?.vah ?? null,
      val: vp?.val ?? null
    },
    priceAction: {
      supportLevels: sr.supportLevels.slice(0, 3).map(s => Number(s.toFixed(2))),
      resistanceLevels: sr.resistanceLevels.slice(0, 3).map(r => Number(r.toFixed(2))),
      marketStructure,
      lastEvent,
      breakoutState,
      liquiditySweep,
      activeFvgCount: fvgs.length,
      activeOrderBlockCount: obs.length
    },
    candles: candles.slice(-160),
    attribution: indianDataService.buildAttribution('YAHOO_FINANCE', 'DELAYED', latest.timestamp, 88)
  };
}
