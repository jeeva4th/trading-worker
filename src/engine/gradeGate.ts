/**
 * Grade gate integration: builds setupGrading evidence from live engine
 * diagnostics (confluence/council), regime, order-flow snapshot and the
 * instrument registry. Missing evidence stays missing — pillars fail with
 * reasons, never pass on absent data. No profit is promised by a grade;
 * it is a selectivity filter measured later by the expectancy tracker.
 */
import { resolveInstrument } from '../config/instruments';
import type { OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import type { MarketRegimeReport } from '../intelligence/marketRegime';
import type { SetupDiagnostics, StrategySettings } from '../types';
import { computeRoundTripCostFrac, resolveSymbolCostRates } from './costModel';
import { gradeSetup, GradeResult } from './setupGrading';
import type { MtfContext } from './confluenceEngine';

export interface GradeGateInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  price: number;
  atr: number;
  stopLoss?: number;
  takeProfit?: number;
  diagnostics?: SetupDiagnostics | null;
  regime?: MarketRegimeReport | null;
  mtf?: MtfContext | null;
  orderFlow?: OrderFlowSnapshot | null;
  settings: StrategySettings;
  now?: number;
  /** Signed minutes to high-impact event; null = no calendar (never faked). */
  highImpactEventInMinutes?: number | null;
}

export function sessionLabelFor(symbol: string, now: number): string {
  const inst = resolveInstrument(symbol);
  const tz = inst?.timezone || 'UTC';
  try {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date(now)));
    if (tz === 'Asia/Kolkata') return hour < 11 ? 'NSE_OPEN' : hour < 14 ? 'NSE_MID' : 'NSE_CLOSE';
    if (hour >= 7 && hour < 11) return 'LONDON';
    if (hour >= 13 && hour < 17) return 'NY_OVERLAP';
    if (hour >= 17 && hour < 21) return 'NY';
    return 'OFF_HOURS';
  } catch {
    return 'UNKNOWN';
  }
}

export function gradeCandidate(input: GradeGateInput): GradeResult {
  const now = input.now ?? Date.now();
  const d = input.diagnostics || undefined;
  const inst = resolveInstrument(input.symbol);
  const atr = input.atr > 0 ? input.atr : input.price * 0.01;
  const long = input.side === 'LONG';

  // Location: nearest of VWAP / FVG zone / S-R, in ATR. Extension = chase gauge.
  let distanceToZoneAtr: number | undefined;
  let insideZone = false;
  let zoneType: string | undefined;
  const candidates: Array<{ dist: number; type: string }> = [];
  if (d?.vwap) candidates.push({ dist: Math.abs(input.price - d.vwap) / atr, type: 'VWAP' });
  if (d?.fvgZone) {
    const z = d.fvgZone;
    insideZone = input.price >= z.low && input.price <= z.high;
    const dist = insideZone ? 0 : Math.min(Math.abs(input.price - z.low), Math.abs(input.price - z.high)) / atr;
    candidates.push({ dist, type: 'FVG' });
  }
  const srLevels = [...(d?.supportLevels || []), ...(d?.resistanceLevels || [])];
  for (const lvl of srLevels) candidates.push({ dist: Math.abs(input.price - lvl) / atr, type: 'SUPPORT_RESISTANCE' });
  if (d?.volumeProfile?.poc) candidates.push({ dist: Math.abs(input.price - d.volumeProfile.poc) / atr, type: 'VOLUME_PROFILE' });
  if (candidates.length) {
    candidates.sort((a, b) => a.dist - b.dist);
    distanceToZoneAtr = candidates[0].dist;
    zoneType = candidates[0].type;
  }
  const extensionAtr = d?.vwap ? ((long ? input.price - d.vwap : d.vwap - input.price) / atr) : undefined;

  const sweep = d ? (long ? d.sweepType === 'BULLISH_SWEEP' : d.sweepType === 'BEARISH_SWEEP') || d.liquiditySwept : undefined;
  const displacement = d
    ? (long
        ? d.structureEvent === 'BOS_BULL' || d.structureEvent === 'CHOCH_BULL'
        : d.structureEvent === 'BOS_BEAR' || d.structureEvent === 'CHOCH_BEAR') ||
      Boolean(d.liquiditySwept && d.wickConfirmed && d.rvolConfirmed)
    : undefined;

  const of = input.orderFlow || undefined;
  const costRates = resolveSymbolCostRates(input.symbol, input.settings);

  return gradeSetup({
    direction: input.side,
    symbol: input.symbol,
    canonicalId: inst?.canonicalId,
    now,
    location: { distanceToZoneAtr, insideZone, zoneType, extensionAtr },
    htfBias: {
      htfBias: input.mtf?.bias,
      regime: input.regime?.regime,
      mtfAligned: d?.mtfAligned
    },
    trigger: {
      sweep,
      displacement,
      bos: d ? (long ? d.structureEvent === 'BOS_BULL' : d.structureEvent === 'BOS_BEAR') : undefined,
      choch: d ? (long ? d.structureEvent === 'CHOCH_BULL' : d.structureEvent === 'CHOCH_BEAR') : undefined,
      structureEvent: d?.structureEvent,
      sweepType: d?.sweepType
    },
    orderFlow: of
      ? {
          available: true,
          timestampMs: of.timestamp,
          nowMs: now,
          cvdUsd: of.cvdUsd,
          whaleBuyCount: of.whaleBuyCount,
          whaleSellCount: of.whaleSellCount,
          fundingRatePct: of.fundingRatePct ?? undefined
          // OI change / absorption / CVD divergence are not measured by the
          // current connector — omitted, not invented.
        }
      : { available: false },
    sessionVolatility: {
      instrument: inst ? { marketType: inst.marketType, timezone: inst.timezone, canonicalId: inst.canonicalId } : undefined,
      symbol: input.symbol,
      now,
      atrPercentile: input.regime?.atrPercentile,
      extensionAtr,
      highImpactEventInMinutes: input.highImpactEventInMinutes ?? null
    },
    rrCost: {
      entry: input.price,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      roundTripCostFrac: computeRoundTripCostFrac(costRates)
    },
    atrPercentile: input.regime?.atrPercentile,
    config: { gradeMode: input.settings.gradeMode ?? 'a-and-aplus' }
  });
}

/** Retest zone from diagnostics: FVG first, else VWAP band. Null = no zone. */
export function retestZoneFromDiagnostics(
  diagnostics: SetupDiagnostics | null | undefined,
  atr: number
): { low: number; high: number; kind: 'FVG' | 'VWAP'; midpoint: number } | null {
  const d = diagnostics || undefined;
  if (d?.fvgZone && d.fvgZone.high > d.fvgZone.low) {
    return { low: d.fvgZone.low, high: d.fvgZone.high, kind: 'FVG', midpoint: (d.fvgZone.low + d.fvgZone.high) / 2 };
  }
  if (d?.vwap && atr > 0) {
    const half = atr * 0.25;
    return { low: d.vwap - half, high: d.vwap + half, kind: 'VWAP', midpoint: d.vwap };
  }
  return null;
}
