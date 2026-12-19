import { analyzeBreadthSafe, analyzeGlobalSafe, analyzeSectorSafe } from './regimeHelpers';
import { indianDataService } from './dataService';
import { analyzeIndianTechnicals } from './technicalEngine';
import { IndianMarketRegimeLabel, IndianMarketRegimeReport } from './types';

export async function detectIndianMarketRegime(): Promise<IndianMarketRegimeReport> {
  const [niftyTech, bnTech, vixQuote, breadth, sectors, global] = await Promise.all([
    analyzeIndianTechnicals('NIFTY50', '1d'),
    analyzeIndianTechnicals('BANKNIFTY', '1d'),
    indianDataService.fetchNormalizedQuote('INDIAVIX'),
    analyzeBreadthSafe(),
    analyzeSectorSafe(),
    analyzeGlobalSafe()
  ]);

  const reasons: string[] = [];
  const secondaryFlags: IndianMarketRegimeLabel[] = [];

  const niftyAlign = niftyTech.trend.alignment;
  const bnAlign = bnTech.trend.alignment;
  const adx = niftyTech.momentum.adx14 ?? 20;
  const rsi = niftyTech.momentum.rsi14 ?? 50;
  const vix = vixQuote.price;
  const advPct = breadth?.advancePct ?? 50;
  const leadingSector = sectors?.strongestToday?.sectorName ?? null;
  const globalScore = global?.globalSentimentScore ?? null;

  // Volatility flags
  if (vix != null) {
    if (vix >= 20) {
      secondaryFlags.push('HIGH_VOLATILITY_ENVIRONMENT');
      reasons.push(`INDIA VIX elevated at ${vix.toFixed(2)} (>= 20).`);
    } else if (vix <= 13) {
      secondaryFlags.push('LOW_VOLATILITY_ENVIRONMENT');
      reasons.push(`INDIA VIX compressed at ${vix.toFixed(2)} (<= 13).`);
    } else {
      reasons.push(`INDIA VIX in normal band at ${vix.toFixed(2)}.`);
    }
  }

  // Breakout / Reversal flags
  if (niftyTech.priceAction.breakoutState === 'BREAKOUT' && advPct >= 55) {
    secondaryFlags.push('BREAKOUT_ENVIRONMENT');
    reasons.push(`NIFTY 50 breaking above 20-day high with ${advPct}% advancing breadth.`);
  } else if (niftyTech.priceAction.lastEvent === 'CHOCH_BULLISH' || niftyTech.priceAction.lastEvent === 'CHOCH_BEARISH') {
    secondaryFlags.push('REVERSAL_ENVIRONMENT');
    reasons.push(`Market structure Change of Character (${niftyTech.priceAction.lastEvent}) detected on NIFTY 50.`);
  }

  // Primary directional regime
  let primaryRegime: IndianMarketRegimeLabel = 'SIDEWAYS_CONSOLIDATION';
  let confidence = 62;

  const bullAligned = niftyAlign === 'BULLISH_STACK';
  const bearAligned = niftyAlign === 'BEARISH_STACK';

  if (bullAligned && bnAlign === 'BULLISH_STACK' && adx >= 22 && advPct >= 55 && rsi >= 55) {
    primaryRegime = 'STRONG_BULLISH_TREND';
    confidence = 86;
    reasons.push(`Both NIFTY 50 and BANK NIFTY show bullish EMA stacks (ADX ${adx}, RSI ${rsi}, Breadth ${advPct}%).`);
  } else if (bullAligned || (rsi >= 53 && advPct >= 52)) {
    primaryRegime = 'WEAK_BULLISH_TREND';
    confidence = 72;
    reasons.push(`NIFTY 50 leans bullish (EMA alignment: ${niftyAlign}, RSI: ${rsi}, Breadth: ${advPct}%), though full multi-index confirmation is partial.`);
  } else if (bearAligned && bnAlign === 'BEARISH_STACK' && adx >= 22 && advPct <= 45 && rsi <= 45) {
    primaryRegime = 'STRONG_BEARISH_TREND';
    confidence = 86;
    reasons.push(`Both NIFTY 50 and BANK NIFTY show bearish EMA stacks (ADX ${adx}, RSI ${rsi}, Breadth ${advPct}%).`);
  } else if (bearAligned || (rsi <= 47 && advPct <= 48)) {
    primaryRegime = 'WEAK_BEARISH_TREND';
    confidence = 72;
    reasons.push(`NIFTY 50 leans bearish (EMA alignment: ${niftyAlign}, RSI: ${rsi}, Breadth: ${advPct}%).`);
  } else if (vix != null && vix >= 22) {
    primaryRegime = 'HIGH_VOLATILITY_ENVIRONMENT';
    confidence = 75;
  } else {
    primaryRegime = 'SIDEWAYS_CONSOLIDATION';
    confidence = 70;
    reasons.push(`ADX (${adx}) and mixed EMA alignment (${niftyAlign}) indicate range-bound consolidation.`);
  }

  if (leadingSector) {
    reasons.push(`Leading sector today: ${leadingSector} (${sectors?.strongestToday?.dayChangePct ?? 0}%).`);
  }
  if (globalScore != null) {
    reasons.push(`Global sentiment score: ${globalScore} (${global?.overnightRiskLevel} overnight risk).`);
  }

  return {
    updatedAt: Date.now(),
    primaryRegime,
    secondaryFlags,
    confidence,
    niftyTrend: `${niftyAlign} (RSI ${rsi}, ADX ${adx})`,
    bankNiftyTrend: `${bnAlign} (RSI ${bnTech.momentum.rsi14 ?? 'N/A'})`,
    indiaVix: vix,
    breadthAdvancePct: breadth?.advancePct ?? null,
    leadingSector,
    globalSentimentScore: globalScore,
    reasons,
    attribution: indianDataService.buildAttribution('COMPUTED', 'DELAYED', Date.now(), confidence)
  };
}
