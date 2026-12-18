import { isIndianMarketSymbol } from '../connectors/indianMarket';
import { TechnicalIndicators } from '../indicators';
import { MacroNewsSnapshot } from '../news';
import { Candle } from '../types';

export type MarketRegimeType =
  | 'TRENDING_BULL'
  | 'TRENDING_BEAR'
  | 'RANGING'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLUME'
  | 'CHOP'
  | 'UNFAVORABLE';

export type DetailedMarketRegime =
  | 'STRONG_BULL_TREND'
  | 'STRONG_BEAR_TREND'
  | 'SIDEWAYS'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'BREAKOUT'
  | 'REVERSAL';

export type RegimeStrategyProfile =
  | 'TREND_PULLBACK'
  | 'MEAN_REVERSION'
  | 'BREAKOUT_RETEST'
  | 'LIQUIDITY_REVERSAL'
  | 'CAPITAL_PRESERVATION';

export type MarketSessionName =
  | 'ASIA'
  | 'LONDON'
  | 'LDN_NY_OVERLAP'
  | 'NEW_YORK'
  | 'US_AFTER_HOURS'
  | 'NSE_OPEN_VOL'
  | 'NSE_ACTIVE'
  | 'BSE_ACTIVE'
  | 'MARKET_CLOSED';

export interface MarketSessionStatus {
  symbol: string;
  exchange: 'NSE' | 'BSE' | 'GLOBAL';
  session: MarketSessionName;
  isOpen: boolean;
  isHoliday: boolean;
  isWeekend: boolean;
  istDate: string;
  istTime: string;
  istTimestamp: string;
  reason: string;
}

// Official NSE/BSE equity trading holidays (YYYY-MM-DD in Asia/Kolkata)
export const INDIAN_MARKET_HOLIDAYS = new Set<string>([
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14',
  '2025-04-18', '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02',
  '2025-10-21', '2025-10-22', '2025-11-05', '2025-12-25',
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25'
]);

const IST_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

export function getIstClockParts(timestampMs: number) {
  const parts = IST_FORMATTER.formatToParts(new Date(timestampMs));
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute || '0');
  const second = Number(map.second || '0');
  const istDate = `${map.year}-${map.month}-${map.day}`;
  const istTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  return {
    istDate,
    istTime,
    istTimestamp: `${istDate} ${istTime} IST`,
    weekday: map.weekday || '',
    hour,
    minute,
    second,
    istMinutes: hour * 60 + minute
  };
}

function isBseMarketSymbol(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  return upper === 'SENSEX' || upper === '^BSESN' || upper.endsWith('.BO') || upper.startsWith('BSE:');
}

export interface MarketRegimeReport {
  regime: MarketRegimeType;
  detailedRegime: DetailedMarketRegime;
  recommendedStrategy: RegimeStrategyProfile;
  regimeConfidence: number;
  session: MarketSessionName;
  tradeable: boolean;
  adx: number;
  atr: number;
  atrPercent: number;
  atrPercentile: number;
  bbWidthPercent: number;
  rvol: number;
  newsVolatilityRisk: boolean;
  blockReasons: string[];
  summary: string;
}

export function getMarketSessionStatus(symbol: string, timestampMs = Date.now()): MarketSessionStatus {
  const ist = getIstClockParts(timestampMs);
  if (isIndianMarketSymbol(symbol)) {
    const exchange: 'NSE' | 'BSE' = isBseMarketSymbol(symbol) ? 'BSE' : 'NSE';
    const isWeekend = ist.weekday === 'Sat' || ist.weekday === 'Sun';
    const isHoliday = INDIAN_MARKET_HOLIDAYS.has(ist.istDate);

    if (isWeekend) {
      return {
        symbol,
        exchange,
        session: 'MARKET_CLOSED',
        isOpen: false,
        isHoliday: false,
        isWeekend: true,
        istDate: ist.istDate,
        istTime: ist.istTime,
        istTimestamp: ist.istTimestamp,
        reason: `${exchange} closed (Weekend)`
      };
    }
    if (isHoliday) {
      return {
        symbol,
        exchange,
        session: 'MARKET_CLOSED',
        isOpen: false,
        isHoliday: true,
        isWeekend: false,
        istDate: ist.istDate,
        istTime: ist.istTime,
        istTimestamp: ist.istTimestamp,
        reason: `${exchange} closed (Official Holiday)`
      };
    }
    // Regular Indian equity session: 09:15 (555m) inclusive to 15:30 (930m) exclusive IST
    if (ist.istMinutes < 555 || ist.istMinutes >= 930) {
      return {
        symbol,
        exchange,
        session: 'MARKET_CLOSED',
        isOpen: false,
        isHoliday: false,
        isWeekend: false,
        istDate: ist.istDate,
        istTime: ist.istTime,
        istTimestamp: ist.istTimestamp,
        reason: `${exchange} regular trading hours 09:15–15:30 IST`
      };
    }
    if (ist.istMinutes < 575) {
      return {
        symbol,
        exchange,
        session: 'NSE_OPEN_VOL',
        isOpen: true,
        isHoliday: false,
        isWeekend: false,
        istDate: ist.istDate,
        istTime: ist.istTime,
        istTimestamp: ist.istTimestamp,
        reason: `${exchange} opening 20m volatility window`
      };
    }
    const activeSession: MarketSessionName = exchange === 'BSE' ? 'BSE_ACTIVE' : 'NSE_ACTIVE';
    return {
      symbol,
      exchange,
      session: activeSession,
      isOpen: true,
      isHoliday: false,
      isWeekend: false,
      istDate: ist.istDate,
      istTime: ist.istTime,
      istTimestamp: ist.istTimestamp,
      reason: `${exchange} regular trading active`
    };
  }

  const d = new Date(timestampMs);
  const utcHour = d.getUTCHours();
  let session: MarketSessionName = 'US_AFTER_HOURS';
  if (utcHour >= 12 && utcHour < 16) session = 'LDN_NY_OVERLAP';
  else if (utcHour >= 7 && utcHour < 12) session = 'LONDON';
  else if (utcHour >= 16 && utcHour < 21) session = 'NEW_YORK';
  else if (utcHour >= 0 && utcHour < 7) session = 'ASIA';

  return {
    symbol,
    exchange: 'GLOBAL',
    session,
    isOpen: true,
    isHoliday: false,
    isWeekend: false,
    istDate: ist.istDate,
    istTime: ist.istTime,
    istTimestamp: ist.istTimestamp,
    reason: `Global 24/7 session (${session})`
  };
}

/**
 * Classifies current trading session from timestamp (explicitly Asia/Kolkata for NSE/BSE, UTC for global/crypto).
 */
export function detectMarketSession(symbol: string, timestampMs: number): MarketSessionName {
  return getMarketSessionStatus(symbol, timestampMs).session;
}

/**
 * Analyzes market regime, volatility percentile, volume participation, session behavior,
 * and macro news risk to block trades during unfavorable conditions.
 */
export class MarketIntelligenceEngine {
  static analyze(
    candles: Candle[],
    symbol: string,
    options: {
      adxPeriod?: number;
      macroEmaPeriod?: number;
      minRvol?: number;
      maxAtrPercentile?: number;
      newsSnapshot?: MacroNewsSnapshot | null;
      enforceSessionHours?: boolean;
      sessionTimestampMs?: number;
    } = {}
  ): MarketRegimeReport {
    const latest = candles[candles.length - 1];
    const barTs = latest ? latest.timestamp : Date.now();
    const ts = options.sessionTimestampMs ?? (options.enforceSessionHours ? Math.max(barTs, Date.now()) : barTs);
    const session = detectMarketSession(symbol, ts);

    if (candles.length < 30) {
      return {
        regime: 'UNFAVORABLE',
        detailedRegime: 'LOW_VOLATILITY',
        recommendedStrategy: 'CAPITAL_PRESERVATION',
        regimeConfidence: 20,
        session,
        tradeable: false,
        adx: 0,
        atr: 0,
        atrPercent: 0,
        atrPercentile: 50,
        bbWidthPercent: 0,
        rvol: 1,
        newsVolatilityRisk: false,
        blockReasons: ['Insufficient candle history (< 30 bars)'],
        summary: 'Warming up market intelligence'
      };
    }

    const adxList = TechnicalIndicators.getADX(candles, options.adxPeriod || 14);
    const atrList = TechnicalIndicators.getATR(candles, 14);
    const emaMacro = TechnicalIndicators.getEMA(candles, options.macroEmaPeriod || 200);
    const bbList = TechnicalIndicators.getBollingerBands(candles, 20, 2);

    const adx = adxList.length > 0 ? adxList[adxList.length - 1].adx : 20;
    const atr = atrList.length > 0 ? atrList[atrList.length - 1] : latest.close * 0.01;
    const atrPercent = latest.close > 0 ? (atr / latest.close) * 100 : 0;
    const macro = emaMacro.length > 0 ? emaMacro[emaMacro.length - 1] : null;
    const bb = bbList.length > 0 ? bbList[bbList.length - 1] : null;
    const bbWidthPercent = bb && bb.middle > 0 ? ((bb.upper - bb.lower) / bb.middle) * 100 : 0;

    // ATR percentile against up to last 100 bars
    const recentAtr = atrList.slice(-100);
    let atrPercentile = 50;
    if (recentAtr.length >= 10) {
      const below = recentAtr.filter(v => v <= atr).length;
      atrPercentile = (below / recentAtr.length) * 100;
    }

    const avgVol = TechnicalIndicators.getPriorVolumeAverage(candles, 20);
    const recentVols = candles.slice(-21, -1).map(c => c.volume).filter(v => v > 0).sort((a, b) => a - b);
    const medianVol = recentVols.length > 0 ? recentVols[Math.floor(recentVols.length / 2)] : avgVol;
    const baselineVol = medianVol > 0 && avgVol > 0 ? Math.min(avgVol, medianVol * 1.4) : avgVol;
    const hasVolumeFeed = baselineVol > 0;
    const rvol = hasVolumeFeed ? latest.volume / baselineVol : 1;

    const minRvol = options.minRvol ?? 0.25;
    const maxAtrPctile = options.maxAtrPercentile ?? 95;
    const blockReasons: string[] = [];

    // News volatility / shock check
    let newsVolatilityRisk = false;
    if (options.newsSnapshot) {
      const highImpactNews = options.newsSnapshot.headlines.filter(h => {
        const ageHrs = (Date.now() - h.publishedAt) / 3600000;
        const extreme = Math.abs(h.goldScore) >= 65 || Math.abs(h.cryptoScore) >= 65 || Math.abs(h.indiaScore) >= 65;
        return ageHrs <= 1.5 && extreme;
      });
      if (highImpactNews.length >= 2 && atrPercentile >= 85) {
        newsVolatilityRisk = true;
        blockReasons.push('High-impact news volatility spike active');
      }
    }

    if (options.enforceSessionHours && session === 'MARKET_CLOSED') {
      blockReasons.push('Indian market session is closed (MARKET_CLOSED)');
    }
    if (options.enforceSessionHours && session === 'NSE_OPEN_VOL') {
      blockReasons.push('NSE opening 20m volatility window — awaiting stabilization');
    }

    if (hasVolumeFeed && rvol < minRvol) {
      blockReasons.push(`Low volume liquidity filter (RVOL ${rvol.toFixed(2)}x < ${minRvol}x)`);
    }

    const medianAtr = recentAtr.length > 0
      ? [...recentAtr].sort((a, b) => a - b)[Math.floor(recentAtr.length / 2)]
      : atr;
    const extremeVolSpike = atrPercentile >= maxAtrPctile && medianAtr > 0 && atr >= medianAtr * 2.2;
    if (extremeVolSpike) {
      blockReasons.push(`Extreme volatility spike (ATR ${atrPercentile.toFixed(0)}th pct, ${(atr / medianAtr).toFixed(1)}x median)`);
    }

    let regime: MarketRegimeType;
    if (extremeVolSpike || newsVolatilityRisk) {
      regime = 'HIGH_VOLATILITY';
    } else if (hasVolumeFeed && rvol < minRvol) {
      regime = 'LOW_VOLUME';
    } else if (adx > 22) {
      regime = macro !== null && latest.close < macro ? 'TRENDING_BEAR' : 'TRENDING_BULL';
    } else if (adx < 18) {
      regime = 'RANGING';
    } else {
      regime = 'CHOP';
      if (bbWidthPercent < 0.25 && atrPercentile < 25) {
        blockReasons.push(`Dead chop compression (ADX ${adx.toFixed(1)}, BB width ${bbWidthPercent.toFixed(2)}%)`);
      }
    }

    // 7-Class Intelligent Market Regime Classification
    const ema20List = TechnicalIndicators.getEMA(candles, 20);
    const ema50List = TechnicalIndicators.getEMA(candles, 50);
    const ema20 = ema20List.length > 0 ? ema20List[ema20List.length - 1] : latest.close;
    const prevEma20 = ema20List.length > 1 ? ema20List[ema20List.length - 2] : ema20;
    const ema50 = ema50List.length > 0 ? ema50List[ema50List.length - 1] : ema20;

    // Detect recent range breakout or reversal
    const lookback20 = candles.slice(-21, -1);
    const hi20 = lookback20.length > 0 ? Math.max(...lookback20.map(c => c.high)) : latest.high;
    const lo20 = lookback20.length > 0 ? Math.min(...lookback20.map(c => c.low)) : latest.low;
    const prevBb = bbList.length > 2 ? bbList[bbList.length - 3] : bb;
    const prevBbWidthPct = prevBb && prevBb.middle > 0 ? ((prevBb.upper - prevBb.lower) / prevBb.middle) * 100 : bbWidthPercent;
    const bbExpanding = bbWidthPercent > prevBbWidthPct * 1.08;
    const isBreakout = (latest.close > hi20 || latest.close < lo20) && rvol >= 1.2 && bbExpanding && adx < 28;

    const prevCandle = candles[candles.length - 2] || latest;
    const rsiList = TechnicalIndicators.getRSI(candles, 14);
    const rsi = rsiList.length > 0 ? rsiList[rsiList.length - 1] : 50;
    const isReversal =
      ((macro !== null && latest.close > ema20 && prevCandle.close < prevEma20 && rsi > 45 && rsi < 62 && adx >= 18) ||
       (macro !== null && latest.close < ema20 && prevCandle.close > prevEma20 && rsi < 55 && rsi > 38 && adx >= 18)) &&
      ((latest.low < lo20 && latest.close > lo20) || (latest.high > hi20 && latest.close < hi20));

    let detailedRegime: DetailedMarketRegime;
    let recommendedStrategy: RegimeStrategyProfile;
    let regimeConfidence = 60;

    if (extremeVolSpike || newsVolatilityRisk || (atrPercentile >= 88 && medianAtr > 0 && atr >= medianAtr * 1.45)) {
      detailedRegime = 'HIGH_VOLATILITY';
      recommendedStrategy = blockReasons.length > 0 ? 'CAPITAL_PRESERVATION' : 'LIQUIDITY_REVERSAL';
      regimeConfidence = Math.min(95, Math.round(65 + (atrPercentile - 70)));
    } else if (isBreakout) {
      detailedRegime = 'BREAKOUT';
      recommendedStrategy = 'BREAKOUT_RETEST';
      regimeConfidence = Math.min(92, Math.round(62 + rvol * 10));
    } else if (isReversal) {
      detailedRegime = 'REVERSAL';
      recommendedStrategy = 'LIQUIDITY_REVERSAL';
      regimeConfidence = 74;
    } else if (adx >= 22 && latest.close > ema20 && ema20 > ema50 && (macro === null || latest.close >= macro)) {
      detailedRegime = 'STRONG_BULL_TREND';
      recommendedStrategy = 'TREND_PULLBACK';
      regimeConfidence = Math.min(95, Math.round(60 + (adx - 20) * 1.4));
    } else if (adx >= 22 && latest.close < ema20 && ema20 < ema50 && (macro === null || latest.close <= macro)) {
      detailedRegime = 'STRONG_BEAR_TREND';
      recommendedStrategy = 'TREND_PULLBACK';
      regimeConfidence = Math.min(95, Math.round(60 + (adx - 20) * 1.4));
    } else if (bbWidthPercent < 0.35 || (atrPercentile <= 25 && bbWidthPercent < 0.75)) {
      detailedRegime = 'LOW_VOLATILITY';
      recommendedStrategy = 'CAPITAL_PRESERVATION';
      regimeConfidence = 70;
    } else {
      detailedRegime = 'SIDEWAYS';
      recommendedStrategy = adx < 18 ? 'MEAN_REVERSION' : 'LIQUIDITY_REVERSAL';
      regimeConfidence = Math.min(85, Math.round(55 + Math.max(0, 22 - adx) * 1.5));
    }

    if (recommendedStrategy === 'CAPITAL_PRESERVATION' &&
        !blockReasons.some(r => r.includes('Capital Preservation'))) {
      blockReasons.push(`Regime ${detailedRegime} requires Capital Preservation (WAIT)`);
    }
    const tradeable = blockReasons.length === 0;
    const summary = `${detailedRegime} (${regime}) · Session ${session} · ADX ${adx.toFixed(1)} · ATR% ${atrPercent.toFixed(2)}% · RVOL ${rvol.toFixed(2)}x`;

    return {
      regime,
      detailedRegime,
      recommendedStrategy,
      regimeConfidence,
      session,
      tradeable,
      adx: Number(adx.toFixed(2)),
      atr: Number(atr.toFixed(4)),
      atrPercent: Number(atrPercent.toFixed(3)),
      atrPercentile: Number(atrPercentile.toFixed(1)),
      bbWidthPercent: Number(bbWidthPercent.toFixed(2)),
      rvol: Number(rvol.toFixed(2)),
      newsVolatilityRisk,
      blockReasons,
      summary
    };
  }
}
