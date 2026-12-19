import { analyzeMarketBreadth } from './breadthEngine';
import { analyzeGlobalMarkets } from './globalMarkets';
import { analyzeSectorRotation } from './sectorRotation';
import { GlobalMarketsReport, MarketBreadthReport, SectorRotationReport } from './types';

export async function analyzeBreadthSafe(): Promise<MarketBreadthReport | null> {
  try {
    return await analyzeMarketBreadth();
  } catch {
    return null;
  }
}

export async function analyzeSectorSafe(): Promise<SectorRotationReport | null> {
  try {
    return await analyzeSectorRotation();
  } catch {
    return null;
  }
}

export async function analyzeGlobalSafe(): Promise<GlobalMarketsReport | null> {
  try {
    return await analyzeGlobalMarkets();
  } catch {
    return null;
  }
}
