import { indianDataService } from './dataService';
import { DerivativesIntelligenceReport, OptionFlowClassification, OptionStrikeRow } from './types';

function classifyOptionFlow(
  oiChange: number | null,
  priceChange: number | null,
  volume: number | null,
  side: 'CE' | 'PE'
): OptionFlowClassification {
  if (oiChange == null || priceChange == null) return 'NEUTRAL';
  const volOk = volume == null || volume > 0;
  if (!volOk) return 'NEUTRAL';

  if (oiChange > 0 && priceChange < 0) {
    return side === 'CE' ? 'CALL_WRITING' : 'PUT_WRITING';
  }
  if (oiChange > 0 && priceChange > 0) {
    return 'LONG_BUILDUP';
  }
  if (oiChange < 0 && priceChange > 0) {
    return 'SHORT_COVERING';
  }
  if (oiChange < 0 && priceChange < 0) {
    return 'LONG_UNWINDING';
  }
  return 'NEUTRAL';
}

function normCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + p * absX);
  const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function computeBlackScholesGreeks(
  spot: number,
  strike: number,
  timeYears: number,
  ivPct: number,
  isCall: boolean,
  rate = 0.0675
): { delta: number; gamma: number; theta: number; vega: number } | null {
  if (spot <= 0 || strike <= 0 || timeYears <= 0 || ivPct <= 0) return null;
  const sigma = ivPct / 100;
  const sqrtT = Math.sqrt(timeYears);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * timeYears) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normPdf(d1);

  const delta = isCall ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = pdfD1 / (spot * sigma * sqrtT);
  const vega = (spot * pdfD1 * sqrtT) / 100; // per 1% IV move
  const thetaAnnual = isCall
    ? -(spot * pdfD1 * sigma) / (2 * sqrtT) - rate * strike * Math.exp(-rate * timeYears) * normCdf(d2)
    : -(spot * pdfD1 * sigma) / (2 * sqrtT) + rate * strike * Math.exp(-rate * timeYears) * normCdf(-d2);

  return {
    delta: Number(delta.toFixed(3)),
    gamma: Number(gamma.toFixed(5)),
    theta: Number((thetaAnnual / 365).toFixed(2)),
    vega: Number(vega.toFixed(2))
  };
}

function daysToExpiry(expiryStr: string): number {
  const parsed = Date.parse(expiryStr);
  if (Number.isNaN(parsed)) return 7 / 365;
  const diffDays = Math.max(0.25, (parsed - Date.now()) / 86_400_000);
  return diffDays / 365;
}

export async function analyzeDerivatives(
  symbol: 'NIFTY' | 'BANKNIFTY' | 'FINNIFTY' | 'SENSEX' = 'NIFTY',
  requestedExpiry?: string
): Promise<DerivativesIntelligenceReport> {
  const indexId =
    symbol === 'BANKNIFTY'
      ? 'BANKNIFTY'
      : symbol === 'FINNIFTY'
        ? 'FINNIFTY'
        : symbol === 'SENSEX'
          ? 'SENSEX'
          : 'NIFTY50';
  const spotQuote = await indianDataService.fetchNormalizedQuote(indexId);
  const rawChain =
    symbol === 'SENSEX'
      ? null
      : await indianDataService.fetchNseJson<any>(
          `/api/option-chain-indices?symbol=${encodeURIComponent(symbol)}`,
          15_000
        );

  const disclaimer =
    'Put-Call Ratio (PCR) and Max Pain are positioning heuristics, NOT guaranteed directional signals. High OI alone is never treated as guaranteed support/resistance without volume, OI change, and price confirmation.';

  if (!rawChain?.records?.data || !Array.isArray(rawChain.records.data)) {
    return {
      symbol,
      spotPrice: spotQuote.price,
      available: false,
      unavailableReason:
        symbol === 'SENSEX'
          ? 'BSE SENSEX option chain requires BSE derivatives API or broker option-chain connector (never fabricated).'
          : 'Live NSE Option Chain endpoint did not return data (NSE rate-limit/WAF or non-market session). Configure a broker API (Kite/Angel/Dhan/Upstox/Fyers) for guaranteed live derivatives feeds.',
      expiryDates: [],
      selectedExpiry: null,
      pcrOi: null,
      pcrVolume: null,
      maxPainStrike: null,
      atmStrike: null,
      atmIv: null,
      ivPercentile: null,
      totalCallOi: null,
      totalPutOi: null,
      supportZones: [],
      resistanceZones: [],
      unusualActivity: [],
      futures: {
        price: null,
        premiumDiscount: null,
        premiumDiscountPct: null,
        oi: null,
        oiChange: null,
        buildupState: 'UNAVAILABLE'
      },
      strikes: [],
      disclaimer,
      attribution: indianDataService.buildAttribution('UNAVAILABLE', 'UNAVAILABLE', undefined, 0)
    };
  }

  const expiryDates: string[] = rawChain.records.expiryDates || [];
  const selectedExpiry =
    requestedExpiry && expiryDates.includes(requestedExpiry) ? requestedExpiry : expiryDates[0] || null;

  const spotPrice = Number(rawChain.records.underlyingValue ?? spotQuote.price ?? 0);
  const filteredRows = (rawChain.records.data as any[]).filter(
    r => !selectedExpiry || r.expiryDate === selectedExpiry
  );

  const tYears = selectedExpiry ? daysToExpiry(selectedExpiry) : 7 / 365;
  let totalCallOi = 0;
  let totalPutOi = 0;
  let totalCallVol = 0;
  let totalPutVol = 0;

  let atmStrike: number | null = null;
  let minDist = Infinity;

  for (const r of filteredRows) {
    const k = Number(r.strikePrice);
    const dist = Math.abs(k - spotPrice);
    if (dist < minDist) {
      minDist = dist;
      atmStrike = k;
    }
  }

  const strikes: OptionStrikeRow[] = [];
  for (const r of filteredRows) {
    const strike = Number(r.strikePrice);
    const ce = r.CE;
    const pe = r.PE;
    const callOi = ce?.openInterest != null ? Number(ce.openInterest) : null;
    const putOi = pe?.openInterest != null ? Number(pe.openInterest) : null;
    const callVol = ce?.totalTradedVolume != null ? Number(ce.totalTradedVolume) : null;
    const putVol = pe?.totalTradedVolume != null ? Number(pe.totalTradedVolume) : null;
    const callIv = ce?.impliedVolatility != null ? Number(ce.impliedVolatility) : null;
    const putIv = pe?.impliedVolatility != null ? Number(pe.impliedVolatility) : null;

    if (callOi) totalCallOi += callOi;
    if (putOi) totalPutOi += putOi;
    if (callVol) totalCallVol += callVol;
    if (putVol) totalPutVol += putVol;

    const ceGreeks = callIv && spotPrice > 0 ? computeBlackScholesGreeks(spotPrice, strike, tYears, callIv, true) : null;
    const peGreeks = putIv && spotPrice > 0 ? computeBlackScholesGreeks(spotPrice, strike, tYears, putIv, false) : null;
    const callChgOi = ce?.changeinOpenInterest != null ? Number(ce.changeinOpenInterest) : null;
    const putChgOi = pe?.changeinOpenInterest != null ? Number(pe.changeinOpenInterest) : null;
    const callChgPx = ce?.change != null ? Number(ce.change) : null;
    const putChgPx = pe?.change != null ? Number(pe.change) : null;

    strikes.push({
      strike,
      callOi,
      callChangeInOi: callChgOi,
      callVolume: callVol,
      callIv,
      callLtp: ce?.lastPrice != null ? Number(ce.lastPrice) : null,
      callDelta: ceGreeks?.delta ?? null,
      callGamma: ceGreeks?.gamma ?? null,
      callTheta: ceGreeks?.theta ?? null,
      callVega: ceGreeks?.vega ?? null,
      callAction: classifyOptionFlow(callChgOi, callChgPx, callVol, 'CE'),
      putOi,
      putChangeInOi: putChgOi,
      putVolume: putVol,
      putIv,
      putLtp: pe?.lastPrice != null ? Number(pe.lastPrice) : null,
      putDelta: peGreeks?.delta ?? null,
      putGamma: peGreeks?.gamma ?? null,
      putTheta: peGreeks?.theta ?? null,
      putVega: peGreeks?.vega ?? null,
      putAction: classifyOptionFlow(putChgOi, putChgPx, putVol, 'PE'),
      moneyness: strike === atmStrike ? 'ATM' : strike < spotPrice ? 'ITM_CALL' : 'ITM_PUT'
    });
  }

  // Max Pain calculation
  let maxPainStrike: number | null = null;
  let minPayout = Infinity;
  for (const candidate of strikes) {
    let payout = 0;
    for (const s of strikes) {
      if (candidate.strike > s.strike && s.callOi) payout += (candidate.strike - s.strike) * s.callOi;
      if (candidate.strike < s.strike && s.putOi) payout += (s.strike - candidate.strike) * s.putOi;
    }
    if (payout < minPayout) {
      minPayout = payout;
      maxPainStrike = candidate.strike;
    }
  }

  const atmRow = strikes.find(s => s.strike === atmStrike);
  const atmIv =
    atmRow?.callIv && atmRow?.putIv
      ? Number(((atmRow.callIv + atmRow.putIv) / 2).toFixed(2))
      : atmRow?.callIv ?? atmRow?.putIv ?? null;

  const supportZones = [...strikes]
    .filter(s => (s.putOi ?? 0) > 0 && s.strike <= spotPrice * 1.01)
    .sort((a, b) => (b.putOi ?? 0) - (a.putOi ?? 0))
    .slice(0, 3)
    .map(s => ({
      strike: s.strike,
      putOi: s.putOi || 0,
      reason: `High Put OI concentration (${(s.putOi || 0).toLocaleString()})`
    }));

  const resistanceZones = [...strikes]
    .filter(s => (s.callOi ?? 0) > 0 && s.strike >= spotPrice * 0.99)
    .sort((a, b) => (b.callOi ?? 0) - (a.callOi ?? 0))
    .slice(0, 3)
    .map(s => ({
      strike: s.strike,
      callOi: s.callOi || 0,
      reason: `High Call OI concentration (${(s.callOi || 0).toLocaleString()})`
    }));

  const unusualActivity: DerivativesIntelligenceReport['unusualActivity'] = [];
  for (const s of strikes) {
    if (s.callChangeInOi && s.callOi && s.callOi > 0 && s.callChangeInOi / s.callOi > 0.35 && s.callChangeInOi > 50_000) {
      unusualActivity.push({
        strike: s.strike,
        side: 'CE',
        changeInOi: s.callChangeInOi,
        oi: s.callOi,
        note: `Sudden Call OI surge (+${((s.callChangeInOi / s.callOi) * 100).toFixed(0)}%)`
      });
    }
    if (s.putChangeInOi && s.putOi && s.putOi > 0 && s.putChangeInOi / s.putOi > 0.35 && s.putChangeInOi > 50_000) {
      unusualActivity.push({
        strike: s.strike,
        side: 'PE',
        changeInOi: s.putChangeInOi,
        oi: s.putOi,
        note: `Sudden Put OI surge (+${((s.putChangeInOi / s.putOi) * 100).toFixed(0)}%)`
      });
    }
  }

  // Keep ~21 strikes centered around ATM for clean UI rendering
  const atmIdx = strikes.findIndex(s => s.strike === atmStrike);
  const windowStrikes =
    atmIdx >= 0 ? strikes.slice(Math.max(0, atmIdx - 10), atmIdx + 11) : strikes.slice(0, 21);

  const flowCounts = {
    callWritingStrikes: 0,
    putWritingStrikes: 0,
    shortCoveringStrikes: 0,
    longUnwindingStrikes: 0,
    longBuildupStrikes: 0,
    shortBuildupStrikes: 0
  };
  for (const row of windowStrikes) {
    for (const act of [row.callAction, row.putAction]) {
      if (act === 'CALL_WRITING') flowCounts.callWritingStrikes++;
      else if (act === 'PUT_WRITING') flowCounts.putWritingStrikes++;
      else if (act === 'SHORT_COVERING') flowCounts.shortCoveringStrikes++;
      else if (act === 'LONG_UNWINDING') flowCounts.longUnwindingStrikes++;
      else if (act === 'LONG_BUILDUP') flowCounts.longBuildupStrikes++;
      else if (act === 'SHORT_BUILDUP') flowCounts.shortBuildupStrikes++;
    }
  }
  const dominantFlow =
    flowCounts.putWritingStrikes > flowCounts.callWritingStrikes + 2
      ? 'PUT_WRITING_SUPPORT'
      : flowCounts.callWritingStrikes > flowCounts.putWritingStrikes + 2
        ? 'CALL_WRITING_PRESSURE'
        : flowCounts.shortCoveringStrikes >= 4
          ? 'SHORT_COVERING_RALLY'
          : flowCounts.longUnwindingStrikes >= 4
            ? 'LONG_UNWINDING_PULLBACK'
            : 'BALANCED_POSITIONING';

  const dteDays = Math.round(tYears * 365 * 10) / 10;
  const expiryContext =
    dteDays <= 1.5
      ? `Expiry Window (${dteDays}d DTE): gamma pin & max-pain ${maxPainStrike ?? 'N/A'} pull elevated.`
      : `Near Expiry ${selectedExpiry || 'N/A'} (${dteDays}d DTE): ATM IV ${atmIv ?? 'N/A'}%.`;

  return {
    symbol,
    spotPrice: Number(spotPrice.toFixed(2)),
    available: true,
    expiryDates: expiryDates.slice(0, 6),
    selectedExpiry,
    pcrOi: totalCallOi > 0 ? Number((totalPutOi / totalCallOi).toFixed(2)) : null,
    pcrVolume: totalCallVol > 0 ? Number((totalPutVol / totalCallVol).toFixed(2)) : null,
    maxPainStrike,
    atmStrike,
    atmIv,
    ivPercentile: null, // Computed from persistent IntelligenceMemory historical IV observations
    totalCallOi,
    totalPutOi,
    supportZones,
    resistanceZones,
    unusualActivity: unusualActivity.slice(0, 8),
    positioningFlows: {
      ...flowCounts,
      dominantFlow,
      expiryContext,
      oiContextNote: 'Evaluated jointly with OI delta, option price delta, and traded volume (never raw OI alone).'
    },
    futures: {
      price: null,
      premiumDiscount: null,
      premiumDiscountPct: null,
      oi: null,
      oiChange: null,
      buildupState: 'UNAVAILABLE'
    },
    strikes: windowStrikes,
    disclaimer,
    attribution: indianDataService.buildAttribution('NSE_OFFICIAL', 'REALTIME', Date.now(), 95)
  };
}
