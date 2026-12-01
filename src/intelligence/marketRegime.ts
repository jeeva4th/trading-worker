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

export type MarketSessionName =
  | 'ASIA'
  | 'LONDON'
  | 'LDN_NY_OVERLAP'
  | 'NEW_YORK'
  | 'US_AFTER_HOURS'
  | 'NSE_OPEN_VOL'
  | 'NSE_ACTIVE'
  | 'NSE_CLOSED';

export interface MarketRegimeReport {
  regime: MarketRegimeType;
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

/**
 * Classifies current trading session from candle timestamp (UTC for global/crypto, IST for NSE/BSE).
 */
export function detectMarketSession(symbol: string, timestampMs: number): MarketSessionName {
  const d = new Date(timestampMs);
  if (isIndianMarketSymbol(symbol)) {
    const istMinutes = ((d.getUTCHours() * 60 + d.getUTCMinutes()) + 330) % 1440;
    const istDay = new Date(timestampMs + 330 * 60000).getUTCDay();
    if (istDay === 0 || istDay === 6) return 'NSE_CLOSED';
    // NSE cash/F&O: 09:15 (555) to 15:30 (930) IST
    if (istMinutes < 555 || istMinutes > 930) return 'NSE_CLOSED';
    if (istMinutes < 575) return 'NSE_OPEN_VOL'; // First 20m opening volatility
    return 'NSE_ACTIVE';
  }

  const utcHour = d.getUTCHours();
  if (utcHour >= 12 && utcHour < 16) return 'LDN_NY_OVERLAP';
  if (utcHour >= 7 && utcHour < 12) return 'LONDON';
  if (utcHour >= 16 && utcHour < 21) return 'NEW_YORK';
  if (utcHour >= 0 && utcHour < 7) return 'ASIA';
  return 'US_AFTER_HOURS';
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
    } = {}
  ): MarketRegimeReport {
    const latest = candles[candles.length - 1];
    const ts = latest ? latest.timestamp : Date.now();
    const session = detectMarketSession(symbol, ts);

    if (candles.length < 30) {
      return {
        regime: 'UNFAVORABLE',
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
    const volSma = TechnicalIndicators.getVolumeSMA(candles, 20);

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

    const avgVol = volSma.length > 0 ? volSma[volSma.length - 1] : latest.volume;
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

    if (options.enforceSessionHours && session === 'NSE_CLOSED') {
      blockReasons.push('Indian market session is closed');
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

    const tradeable = blockReasons.length === 0;
    const summary = `${regime} · Session ${session} · ADX ${adx.toFixed(1)} · ATR% ${atrPercent.toFixed(2)}% · RVOL ${rvol.toFixed(2)}x`;

    return {
      regime,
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
