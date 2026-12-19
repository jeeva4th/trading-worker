import { TechnicalIndicators } from '../indicators';
import { Candle, DEFAULT_STRATEGY_SETTINGS, SetupDiagnostics, StrategySettings, TradeSignal } from '../types';

export interface QuantContextSnapshot {
  evalCandles: Candle[];
  current: Candle;
  prev: Candle;
  atr: number;
  adx: number;
  rsi14: number;
  ema20: number;
  ema50: number;
  ema200: number | null;
  vwap: number;
  vwapUpper: number;
  vwapLower: number;
  rvol: number;
  macdHist: number;
  prevMacdHist: number;
  rr: number;
}

export function getClosedEvalCandles(candles: Candle[], settings: StrategySettings, minForTrim = 48): Candle[] {
  return settings.requireClosedCandle !== false && candles.length > minForTrim
    ? candles.slice(0, -1)
    : candles;
}

export function holdSignal(candles: Candle[], reason: string, diagnostics?: SetupDiagnostics): TradeSignal {
  const last = candles[candles.length - 1];
  return {
    type: 'HOLD',
    price: last?.close ?? 0,
    timestamp: last?.timestamp ?? Date.now(),
    reason,
    diagnostics
  };
}

export function buildQuantSnapshot(
  candles: Candle[],
  settings: StrategySettings,
  minCandles = 45
): QuantContextSnapshot | null {
  const evalCandles = getClosedEvalCandles(candles, settings, minCandles + 5);
  if (evalCandles.length < minCandles) return null;

  const current = evalCandles[evalCandles.length - 1];
  const prev = evalCandles[evalCandles.length - 2];
  const atr = TechnicalIndicators.getATR(evalCandles, 14).pop() || current.close * 0.012;
  const adx = TechnicalIndicators.getADX(evalCandles, 14).pop()?.adx ?? 20;
  const rsi14 = TechnicalIndicators.getRSI(evalCandles, 14).pop() ?? 50;
  const ema20 = TechnicalIndicators.getEMA(evalCandles, 20).pop() ?? current.close;
  const ema50 = TechnicalIndicators.getEMA(evalCandles, 50).pop() ?? ema20;
  const ema200List = TechnicalIndicators.getEMA(evalCandles, settings.macroEmaPeriod || 200);
  const ema200 = ema200List.length > 0 ? ema200List[ema200List.length - 1] : null;
  const vwapPoint = TechnicalIndicators.getSessionVWAP(evalCandles).pop();
  const vwap = vwapPoint?.vwap ?? current.close;
  const vwapUpper = vwapPoint?.upper ?? current.close + atr;
  const vwapLower = vwapPoint?.lower ?? current.close - atr;
  const volSma = TechnicalIndicators.getVolumeSMA(evalCandles, 20).pop() ?? current.volume;
  const rvol = volSma > 0 ? current.volume / volSma : 1;
  const macdList = TechnicalIndicators.getMACD(evalCandles, 12, 26, 9);
  const macdHist = macdList.length > 0 ? (macdList[macdList.length - 1].histogram ?? 0) : 0;
  const prevMacdHist = macdList.length > 1 ? (macdList[macdList.length - 2].histogram ?? 0) : 0;
  const rr = Math.max(settings.minRiskRewardRatio ?? 2.0, settings.riskRewardRatio || 2.2);

  return {
    evalCandles,
    current,
    prev,
    atr,
    adx,
    rsi14,
    ema20,
    ema50,
    ema200,
    vwap,
    vwapUpper,
    vwapLower,
    rvol,
    macdHist,
    prevMacdHist,
    rr
  };
}

export function computeDonchian(candles: Candle[], period: number): { high: number; low: number } {
  const window = candles.slice(-period);
  return {
    high: Math.max(...window.map(c => c.high)),
    low: Math.min(...window.map(c => c.low))
  };
}

export function buildDirectionalSignal(params: {
  side: 'BUY' | 'SELL';
  setupName: string;
  snap: QuantContextSnapshot;
  stopLoss: number;
  rr?: number;
  score: number;
  reason: string;
  regime: string;
  wickConfirmed?: boolean;
}): TradeSignal {
  const { side, setupName, snap, stopLoss, score, reason, regime, wickConfirmed = false } = params;
  const { current, atr, vwap, vwapUpper, vwapLower, rvol, ema20, ema50, evalCandles } = snap;
  const minRisk = Math.max(atr * 0.8, current.close * 0.002);
  const rawRisk = side === 'BUY' ? current.close - stopLoss : stopLoss - current.close;
  const risk = Math.max(minRisk, rawRisk);
  const normalizedSl = side === 'BUY' ? current.close - risk : current.close + risk;
  const effectiveRr = Math.max(snap.rr, params.rr ?? snap.rr);
  const takeProfit = side === 'BUY' ? current.close + risk * effectiveRr : current.close - risk * effectiveRr;

  const recentWindow = evalCandles.slice(-20);
  const ssl = Math.min(...recentWindow.map(c => c.low));
  const bsl = Math.max(...recentWindow.map(c => c.high));

  const diagnostics: SetupDiagnostics = {
    setupName,
    score: Math.max(0, Math.min(100, Math.round(score))),
    confidenceCalibrated: false,
    entryQuality: score >= 82 ? 'A+ ENTRY' : score >= 70 ? 'HIGH' : 'WATCH',
    isGreatEntry: score >= 75,
    structureState: side === 'BUY' ? 'BULLISH_BOS' : 'BEARISH_BOS',
    vwap,
    vwapUpper,
    vwapLower,
    sellSideLiquidity: ssl,
    buySideLiquidity: bsl,
    sweepType: 'NONE',
    emaAligned: side === 'BUY' ? ema20 >= ema50 : ema20 <= ema50,
    vwapReaction: side === 'BUY' ? current.close >= vwap : current.close <= vwap,
    liquiditySwept: false,
    wickConfirmed,
    rvolConfirmed: rvol >= 1.15,
    rvolRatio: Number(rvol.toFixed(2)),
    regime,
    verdict: score >= 75 ? 'CLEAN' : 'OK',
    suggestedEntry: current.close,
    suggestedStopLoss: normalizedSl,
    suggestedTakeProfit: takeProfit
  };

  return {
    type: side,
    price: current.close,
    timestamp: current.timestamp,
    stopLoss: normalizedSl,
    takeProfit,
    reason,
    diagnostics
  };
}

export function mergeSettings(settings: Partial<StrategySettings> = {}): StrategySettings {
  return { ...DEFAULT_STRATEGY_SETTINGS, ...settings };
}
