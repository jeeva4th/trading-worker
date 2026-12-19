import { TechnicalIndicators } from '../indicators';
import { Candle, SignalType } from '../types';
import { analyzeMarketStructure } from './marketStructure';

export type CandlePattern =
  | 'BULLISH_ENGULFING'
  | 'BEARISH_ENGULFING'
  | 'INSIDE_BAR'
  | 'PIN_BAR_BULL'
  | 'PIN_BAR_BEAR'
  | 'DOJI'
  | 'NONE';

export interface AgentLensCandleSummary {
  bars_ago: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  dir: 'bull' | 'bear';
  body_pct: number;
  range_atr: number;
  pattern: CandlePattern;
}

export interface AgentLensPacket {
  schema: 'ai-agent-lens/v1';
  event: 'LONG_SETUP' | 'SHORT_SETUP' | 'NEUTRAL';
  symbol: string;
  timeframe: string;
  time: string;
  state_code: string;
  candle: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    direction: 'bull' | 'bear';
    body_pct: number;
    upper_wick_pct: number;
    lower_wick_pct: number;
    range_atr: number;
    close_position_pct: number;
    gap_pct: number;
    closed_above_prev_high: boolean;
    closed_below_prev_low: boolean;
    pattern: CandlePattern;
  };
  recent_candles: AgentLensCandleSummary[];
  regime: 'TREND_UP' | 'TREND_DOWN' | 'RANGE' | 'VOLATILE';
  trend: {
    ema_fast: number;
    ema_mid: number;
    ema_slow: number;
    stack: 'BULLISH' | 'BEARISH' | 'MIXED';
    slow_slope: 'RISING' | 'FALLING' | 'FLAT';
    htf_bias: 'UP' | 'DOWN' | 'NEUTRAL';
  };
  momentum: {
    rsi: number;
    macd_hist: number;
    macd_hist_rising: boolean;
  };
  strength: {
    adx: number;
    di_plus: number;
    di_minus: number;
  };
  volatility: {
    atr: number;
    atr_percentile: number;
  };
  volume: {
    relative: number;
  };
  structure: {
    bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    event: string;
    last_swing_high: number;
    last_swing_low: number;
  };
  levels: {
    prev_day_high: number;
    prev_day_low: number;
    vwap: number;
  };
  scores: {
    long: number;
    short: number;
    threshold: number;
    long_factors: { trend: number; momentum: number; strength: number; volume: number; structure: number };
    short_factors: { trend: number; momentum: number; strength: number; volume: number; structure: number };
  };
  trade: {
    side: 'LONG' | 'SHORT' | 'NONE';
    status: 'ACTIVE' | 'WATCH' | 'NONE';
    entry: number;
    stop: number;
    target_1: number;
    target_2: number;
  };
}

export interface ParsedAgentLensWebhook {
  symbol: string;
  timeframe?: string;
  action: 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE';
  stopLoss?: number;
  takeProfit?: number;
  stateCode?: string;
  longScore?: number;
  shortScore?: number;
  source: string;
}

function round(val: number, decimals = 4): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function detectCandlePattern(curr: Candle, prev?: Candle): CandlePattern {
  const range = Math.max(curr.high - curr.low, 1e-9);
  const body = Math.abs(curr.close - curr.open);
  const bodyPct = (body / range) * 100;
  const upperWick = curr.high - Math.max(curr.open, curr.close);
  const lowerWick = Math.min(curr.open, curr.close) - curr.low;

  if (prev) {
    const prevBull = prev.close >= prev.open;
    const currBull = curr.close >= curr.open;
    if (!prevBull && currBull && curr.close >= prev.open && curr.open <= prev.close) {
      return 'BULLISH_ENGULFING';
    }
    if (prevBull && !currBull && curr.close <= prev.open && curr.open >= prev.close) {
      return 'BEARISH_ENGULFING';
    }
    if (curr.high <= prev.high && curr.low >= prev.low) {
      return 'INSIDE_BAR';
    }
  }
  if (lowerWick > body * 2 && upperWick < body * 0.8) return 'PIN_BAR_BULL';
  if (upperWick > body * 2 && lowerWick < body * 0.8) return 'PIN_BAR_BEAR';
  if (bodyPct < 12) return 'DOJI';
  return 'NONE';
}

/**
 * Generates an `ai-agent-lens/v1` structured JSON packet from OHLCV candles.
 * Mirrors `roan-maverick/tradingview-indicator-for-ai-agents` so any LLM or agent
 * can inspect candle anatomy, factor scores, regime, and trade levels in one call.
 */
export function buildAgentLensPacket(
  candles: Candle[],
  symbol: string,
  timeframe = '1h',
  threshold = 65
): AgentLensPacket {
  if (candles.length < 30) {
    throw new Error(`Insufficient candles for Agent Lens (${candles.length} < 30)`);
  }

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];

  const emaFastArr = TechnicalIndicators.getEMA(candles, 9);
  const emaMidArr = TechnicalIndicators.getEMA(candles, 21);
  const emaSlowArr = TechnicalIndicators.getEMA(candles, 50);
  const rsiArr = TechnicalIndicators.getRSI(candles, 14);
  const atrArr = TechnicalIndicators.getATR(candles, 14);
  const adxArr = TechnicalIndicators.getADX(candles, 14);
  const macdArr = TechnicalIndicators.getMACD(candles);
  const volSmaArr = TechnicalIndicators.getVolumeSMA(candles, 20);
  const vwapArr = TechnicalIndicators.getSessionVWAP(candles);
  const structure = analyzeMarketStructure(candles);

  const emaFast = emaFastArr[emaFastArr.length - 1] ?? last.close;
  const emaMid = emaMidArr[emaMidArr.length - 1] ?? last.close;
  const emaSlow = emaSlowArr[emaSlowArr.length - 1] ?? last.close;
  const emaSlowPrev = emaSlowArr[Math.max(0, emaSlowArr.length - 6)] ?? emaSlow;

  const rsi = rsiArr[rsiArr.length - 1] ?? 50;
  const atr = Math.max(atrArr[atrArr.length - 1] ?? last.close * 0.005, 1e-9);
  const adxObj = adxArr[adxArr.length - 1] ?? { adx: 20, pdi: 20, mdi: 20 };
  const macdCurr = macdArr[macdArr.length - 1]?.histogram ?? 0;
  const macdPrev = macdArr[Math.max(0, macdArr.length - 2)]?.histogram ?? 0;
  const volSma = Math.max(volSmaArr[volSmaArr.length - 1] ?? last.volume, 1e-9);
  const vwap = vwapArr[vwapArr.length - 1]?.vwap ?? last.close;

  // ATR percentile over available ATR history
  const sortedAtr = [...atrArr].sort((a, b) => a - b);
  const atrRank = sortedAtr.findIndex(v => v >= atr);
  const atrPercentile = sortedAtr.length > 0 ? Math.round(((atrRank >= 0 ? atrRank : sortedAtr.length - 1) / sortedAtr.length) * 100) : 50;

  const stack: 'BULLISH' | 'BEARISH' | 'MIXED' =
    emaFast > emaMid && emaMid > emaSlow ? 'BULLISH' : emaFast < emaMid && emaMid < emaSlow ? 'BEARISH' : 'MIXED';
  const slopePct = emaSlowPrev > 0 ? ((emaSlow - emaSlowPrev) / emaSlowPrev) * 100 : 0;
  const slowSlope: 'RISING' | 'FALLING' | 'FLAT' = slopePct > 0.08 ? 'RISING' : slopePct < -0.08 ? 'FALLING' : 'FLAT';

  const regime: AgentLensPacket['regime'] =
    atrPercentile >= 88
      ? 'VOLATILE'
      : adxObj.adx >= 20 && stack === 'BULLISH'
        ? 'TREND_UP'
        : adxObj.adx >= 20 && stack === 'BEARISH'
          ? 'TREND_DOWN'
          : 'RANGE';

  // Factor scoring (0-100 across 5 buckets of 20 pts each)
  const relVol = last.volume / volSma;
  const longFactors = {
    trend: stack === 'BULLISH' ? 20 : emaFast > emaMid ? 12 : 0,
    momentum: (rsi > 50 && rsi < 75 ? 12 : 0) + (macdCurr > macdPrev ? 8 : 0),
    strength: adxObj.adx >= 20 && adxObj.pdi > adxObj.mdi ? 20 : adxObj.pdi > adxObj.mdi ? 10 : 0,
    volume: relVol >= 1.2 ? 20 : relVol >= 0.9 ? 10 : 0,
    structure: structure.bias === 'BULLISH' ? 20 : structure.bias === 'NEUTRAL' ? 8 : 0
  };
  const shortFactors = {
    trend: stack === 'BEARISH' ? 20 : emaFast < emaMid ? 12 : 0,
    momentum: (rsi < 50 && rsi > 25 ? 12 : 0) + (macdCurr < macdPrev ? 8 : 0),
    strength: adxObj.adx >= 20 && adxObj.mdi > adxObj.pdi ? 20 : adxObj.mdi > adxObj.pdi ? 10 : 0,
    volume: relVol >= 1.2 ? 20 : relVol >= 0.9 ? 10 : 0,
    structure: structure.bias === 'BEARISH' ? 20 : structure.bias === 'NEUTRAL' ? 8 : 0
  };

  const longScore = Object.values(longFactors).reduce((a, b) => a + b, 0);
  const shortScore = Object.values(shortFactors).reduce((a, b) => a + b, 0);

  const event: AgentLensPacket['event'] =
    longScore >= threshold && longScore > shortScore
      ? 'LONG_SETUP'
      : shortScore >= threshold && shortScore > longScore
        ? 'SHORT_SETUP'
        : 'NEUTRAL';

  const side: 'LONG' | 'SHORT' | 'NONE' = event === 'LONG_SETUP' ? 'LONG' : event === 'SHORT_SETUP' ? 'SHORT' : 'NONE';
  const stopDist = atr * 1.5;
  const entry = last.close;
  const stop = side === 'LONG' ? entry - stopDist : side === 'SHORT' ? entry + stopDist : 0;
  const target1 = side === 'LONG' ? entry + stopDist * 1.5 : side === 'SHORT' ? entry - stopDist * 1.5 : 0;
  const target2 = side === 'LONG' ? entry + stopDist * 2.5 : side === 'SHORT' ? entry - stopDist * 2.5 : 0;

  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;

  const recentSlice = candles.slice(-5);
  const recentCandles: AgentLensCandleSummary[] = recentSlice.map((c, idx) => {
    const r = Math.max(c.high - c.low, 1e-9);
    const prevBar = idx > 0 ? recentSlice[idx - 1] : candles[candles.length - recentSlice.length - 1];
    return {
      bars_ago: recentSlice.length - 1 - idx,
      o: round(c.open),
      h: round(c.high),
      l: round(c.low),
      c: round(c.close),
      v: round(c.volume, 2),
      dir: c.close >= c.open ? 'bull' : 'bear',
      body_pct: round((Math.abs(c.close - c.open) / r) * 100, 1),
      range_atr: round(r / atr, 2),
      pattern: detectCandlePattern(c, prevBar)
    };
  });

  // Previous day / lookback high & low
  const lookback = candles.slice(-24);
  const pdh = Math.max(...lookback.map(c => c.high));
  const pdl = Math.min(...lookback.map(c => c.low));

  const stateCode = `LENS|${symbol}|${timeframe}|${regime}|L${longScore}|S${shortScore}|${side}:${side === 'NONE' ? 'WATCH' : 'ACTIVE'}`;

  return {
    schema: 'ai-agent-lens/v1',
    event,
    symbol,
    timeframe,
    time: new Date(last.timestamp).toISOString(),
    state_code: stateCode,
    candle: {
      open: round(last.open),
      high: round(last.high),
      low: round(last.low),
      close: round(last.close),
      volume: round(last.volume, 2),
      direction: last.close >= last.open ? 'bull' : 'bear',
      body_pct: round((body / range) * 100, 1),
      upper_wick_pct: round((upperWick / range) * 100, 1),
      lower_wick_pct: round((lowerWick / range) * 100, 1),
      range_atr: round(range / atr, 2),
      close_position_pct: round(((last.close - last.low) / range) * 100, 1),
      gap_pct: prev.close > 0 ? round(((last.open - prev.close) / prev.close) * 100, 3) : 0,
      closed_above_prev_high: last.close > prev.high,
      closed_below_prev_low: last.close < prev.low,
      pattern: detectCandlePattern(last, prev)
    },
    recent_candles: recentCandles,
    regime,
    trend: {
      ema_fast: round(emaFast),
      ema_mid: round(emaMid),
      ema_slow: round(emaSlow),
      stack,
      slow_slope: slowSlope,
      htf_bias: stack === 'BULLISH' ? 'UP' : stack === 'BEARISH' ? 'DOWN' : 'NEUTRAL'
    },
    momentum: {
      rsi: round(rsi, 2),
      macd_hist: round(macdCurr, 5),
      macd_hist_rising: macdCurr > macdPrev
    },
    strength: {
      adx: round(adxObj.adx, 2),
      di_plus: round(adxObj.pdi, 2),
      di_minus: round(adxObj.mdi, 2)
    },
    volatility: {
      atr: round(atr),
      atr_percentile: atrPercentile
    },
    volume: {
      relative: round(relVol, 2)
    },
    structure: {
      bias: structure.bias,
      event: structure.event || 'NONE',
      last_swing_high: round(structure.lastSwingHigh ?? pdh),
      last_swing_low: round(structure.lastSwingLow ?? pdl)
    },
    levels: {
      prev_day_high: round(pdh),
      prev_day_low: round(pdl),
      vwap: round(vwap)
    },
    scores: {
      long: longScore,
      short: shortScore,
      threshold,
      long_factors: longFactors,
      short_factors: shortFactors
    },
    trade: {
      side,
      status: side === 'NONE' ? 'WATCH' : 'ACTIVE',
      entry: round(entry),
      stop: round(stop),
      target_1: round(target1),
      target_2: round(target2)
    }
  };
}

/**
 * Parses an incoming `ai-agent-lens/v1` or `mathematical-indicator` webhook JSON payload
 * into a normalized `trading-worker` paper-trade / analysis action.
 */
export function parseAgentLensWebhook(payload: Record<string, any>): ParsedAgentLensWebhook {
  const symbol = String(payload.symbol || payload.ticker || 'XAU/USD').trim();
  const timeframe = payload.timeframe ? String(payload.timeframe) : undefined;
  const event = String(payload.event || '').toUpperCase();
  const tradeSide = String(payload.trade?.side || '').toUpperCase();

  let action: ParsedAgentLensWebhook['action'] = 'ANALYZE';
  if (event.includes('LONG') || tradeSide === 'LONG' || event === 'BUY') {
    action = 'BUY';
  } else if (event.includes('SHORT') || tradeSide === 'SHORT' || event === 'SELL') {
    action = 'SELL';
  } else if (event.includes('EXIT') || event.includes('CLOSE')) {
    action = 'CLOSE';
  }

  return {
    symbol,
    timeframe,
    action,
    stopLoss: payload.trade?.stop ? Number(payload.trade.stop) : undefined,
    takeProfit: payload.trade?.target_2 ? Number(payload.trade.target_2) : payload.trade?.target_1 ? Number(payload.trade.target_1) : undefined,
    stateCode: payload.state_code ? String(payload.state_code) : undefined,
    longScore: payload.scores?.long !== undefined ? Number(payload.scores.long) : undefined,
    shortScore: payload.scores?.short !== undefined ? Number(payload.scores.short) : undefined,
    source: String(payload.schema || 'ai-agent-lens/v1')
  };
}
