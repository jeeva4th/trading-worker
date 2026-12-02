import { TechnicalIndicators } from '../indicators';
import { Candle, DEFAULT_STRATEGY_SETTINGS, FvgZone, StrategySettings, VolumeProfileLevels } from '../types';
import {
  analyzeMarketStructure,
  CandlestickPatternResult,
  computeVolumeProfile,
  detectCandlestickPattern,
  detectFairValueGaps,
  detectLiquiditySweeps,
  detectOrderBlocks,
  detectSupportResistance,
  LiquiditySweepAnalysis,
  MarketStructureAnalysis,
  OrderBlockZone,
  SupportResistanceZones
} from './marketStructure';
import { MarketIntelligenceEngine, MarketRegimeReport } from './marketRegime';
import { MacroNewsSnapshot } from '../news';

export interface SharedMarketContext {
  evalCandles: Candle[];
  current: Candle;
  prev: Candle;
  ema9: number;
  ema20: number;
  ema50: number;
  ema200: number | null;
  prevEma9: number;
  prevEma20: number;
  vwap: number;
  vwapUpper: number;
  vwapLower: number;
  prevVwap: number;
  rsi: number;
  prevRsi: number;
  macd: { MACD?: number; signal?: number; histogram?: number } | null;
  prevMacd: { MACD?: number; signal?: number; histogram?: number } | null;
  atr: number;
  adx: number;
  avgVol: number;
  rvol: number;
  hasVolFeed: boolean;
  structure: MarketStructureAnalysis;
  sweeps: LiquiditySweepAnalysis;
  sr: SupportResistanceZones;
  fvgs: FvgZone[];
  activeBullFvg: FvgZone | null;
  activeBearFvg: FvgZone | null;
  volumeProfile: VolumeProfileLevels | null;
  orderBlocks: OrderBlockZone[];
  candlestick: CandlestickPatternResult;
  regime: MarketRegimeReport;
}

/**
 * Computes all indicators, market structure, liquidity pools, VWAP, FVG, and Volume Profile
 * in a single pass to eliminate duplicate calculations across agents.
 */
export function buildSharedMarketContext(
  candles: Candle[],
  symbol = 'ASSET',
  settings: Partial<StrategySettings> = {},
  newsSnapshot?: MacroNewsSnapshot | null,
  enforceSessionHours = false
): SharedMarketContext | null {
  const cfg = { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
  const evalCandles = cfg.requireClosedCandle !== false && candles.length > 48
    ? candles.slice(0, -1)
    : candles;

  if (evalCandles.length < 30) return null;

  const current = evalCandles[evalCandles.length - 1];
  const prev = evalCandles[evalCandles.length - 2] || current;

  const ema9List = TechnicalIndicators.getEMA(evalCandles, cfg.fastEmaPeriod || 9);
  const ema20List = TechnicalIndicators.getEMA(evalCandles, cfg.slowEmaPeriod || 20);
  const ema50List = TechnicalIndicators.getEMA(evalCandles, 50);
  const ema200List = TechnicalIndicators.getEMA(evalCandles, cfg.macroEmaPeriod || 200);
  const vwapList = TechnicalIndicators.getSessionVWAP(evalCandles);
  const rsiList = TechnicalIndicators.getRSI(evalCandles, cfg.rsiPeriod || 14);
  const macdList = TechnicalIndicators.getMACD(evalCandles, 12, 26, 9);
  const atrList = TechnicalIndicators.getATR(evalCandles, 14);
  const volSmaList = TechnicalIndicators.getVolumeSMA(evalCandles, 20);

  const ema9 = ema9List[ema9List.length - 1] ?? current.close;
  const prevEma9 = ema9List[ema9List.length - 2] ?? ema9;
  const ema20 = ema20List[ema20List.length - 1] ?? current.close;
  const prevEma20 = ema20List[ema20List.length - 2] ?? ema20;
  const ema50 = ema50List[ema50List.length - 1] ?? ema20;
  const ema200 = ema200List.length > 0 ? ema200List[ema200List.length - 1] : null;

  const vwapObj = vwapList[vwapList.length - 1] ?? { vwap: current.close, upper: current.close, lower: current.close };
  const prevVwapObj = vwapList[vwapList.length - 2] ?? vwapObj;
  const rsi = rsiList[rsiList.length - 1] ?? 50;
  const prevRsi = rsiList[rsiList.length - 2] ?? rsi;
  const macd = macdList.length > 0 ? macdList[macdList.length - 1] : null;
  const prevMacd = macdList.length > 1 ? macdList[macdList.length - 2] : null;
  const atr = atrList[atrList.length - 1] ?? current.close * 0.015;
  const avgVol = volSmaList[volSmaList.length - 1] ?? current.volume;
  const hasVolFeed = avgVol > 0;
  const rvol = hasVolFeed ? current.volume / avgVol : 1;

  const regime = MarketIntelligenceEngine.analyze(evalCandles, symbol, {
    adxPeriod: cfg.adxPeriod,
    macroEmaPeriod: cfg.macroEmaPeriod,
    minRvol: 0.25,
    enforceSessionHours,
    newsSnapshot
  });

  const structure = analyzeMarketStructure(evalCandles);
  const sweeps = detectLiquiditySweeps(evalCandles, cfg.liquidityLookback || 20);
  const sr = detectSupportResistance(evalCandles, atr);
  const fvgs = detectFairValueGaps(evalCandles, 40);
  const unmitigatedBull = fvgs.filter(z => z.type === 'BULLISH' && !z.mitigated);
  const unmitigatedBear = fvgs.filter(z => z.type === 'BEARISH' && !z.mitigated);
  const activeBullFvg =
    unmitigatedBull.find(z => current.low <= z.high * 1.003 && current.close >= z.low * 0.997) ||
    unmitigatedBull[unmitigatedBull.length - 1] ||
    null;
  const activeBearFvg =
    unmitigatedBear.find(z => current.high >= z.low * 0.997 && current.close <= z.high * 1.003) ||
    unmitigatedBear[unmitigatedBear.length - 1] ||
    null;
  const volumeProfile = computeVolumeProfile(evalCandles.slice(-60));
  const orderBlocks = detectOrderBlocks(evalCandles, 40);
  const candlestick = detectCandlestickPattern(evalCandles);

  return {
    evalCandles,
    current,
    prev,
    ema9,
    ema20,
    ema50,
    ema200,
    prevEma9,
    prevEma20,
    vwap: vwapObj.vwap,
    vwapUpper: vwapObj.upper,
    vwapLower: vwapObj.lower,
    prevVwap: prevVwapObj.vwap,
    rsi,
    prevRsi,
    macd,
    prevMacd,
    atr,
    adx: regime.adx,
    avgVol,
    rvol,
    hasVolFeed,
    structure,
    sweeps,
    sr,
    fvgs,
    activeBullFvg,
    activeBearFvg,
    volumeProfile,
    orderBlocks,
    candlestick,
    regime
  };
}
