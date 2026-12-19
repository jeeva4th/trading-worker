import {
  ConfirmationAssessment,
  ConfirmationSignalType,
  NiftyIntelligenceSnapshot
} from './types';

export interface SignalConfirmationRequest {
  signalType: ConfirmationSignalType;
  direction: 'LONG' | 'SHORT';
  sector?: string;
  independentlyConfirmed?: boolean; // e.g. confirmed by liquidity sweep + BOS/CHoCH structure
}

/**
 * Pure deterministic entry-confirmation evaluator consuming NiftyIntelligenceSnapshot.
 * Strictly read-only: never places or modifies trades.
 * Never hard-blocks countertrend setups; scores regime headwind transparently.
 */
export function evaluateNiftySignalConfirmation(
  snapshot: NiftyIntelligenceSnapshot,
  request: SignalConfirmationRequest
): ConfirmationAssessment {
  const { signalType, direction, sector, independentlyConfirmed = false } = request;
  const ts = snapshot.timestamp || Date.now();

  if (snapshot.is_stale || snapshot.breadth.is_stale || snapshot.breadth.totalTracked === 0) {
    return {
      signalType,
      direction,
      bullish_score: 0,
      bearish_score: 0,
      market_regime: snapshot.breadth.breadthRegime,
      breadth_score: 0,
      supporting_stocks: [],
      opposing_stocks: [],
      confidence: 0,
      counter_regime: false,
      headwind_penalty: 0,
      allowed: false,
      evidence: ['Stale or missing NIFTY constituent data — signal confirmation blocked for safety.'],
      timestamp: ts,
      is_stale: true
    };
  }

  const { breadth, contribution, divergences, sectorLeaders } = snapshot;
  const evidence: string[] = [];

  // 1. Base Bullish / Bearish scores from Breadth (0..100)
  let bullishScore = breadth.breadthStrengthScore;
  let bearishScore = 100 - breadth.breadthStrengthScore;

  // 2. Heavyweight alignment (Top 5 positive vs negative points)
  const netHeavyweightPts = contribution.positivePoints + contribution.negativePoints;
  if (netHeavyweightPts > 15) {
    bullishScore = Math.min(100, bullishScore + 8);
    evidence.push(`Heavyweights net positive (+${netHeavyweightPts.toFixed(1)} pts)`);
  } else if (netHeavyweightPts < -15) {
    bearishScore = Math.min(100, bearishScore + 8);
    evidence.push(`Heavyweights net negative (${netHeavyweightPts.toFixed(1)} pts)`);
  }

  // 3. Sector alignment (if caller specified a sector)
  if (sector) {
    const secRow = sectorLeaders.find(s => s.sector.toLowerCase().includes(sector.toLowerCase()));
    if (secRow && secRow.changePct != null) {
      if (secRow.changePct > 0.35) {
        bullishScore = Math.min(100, bullishScore + 7);
        evidence.push(`Sector ${secRow.sector} aligned bullish (+${secRow.changePct.toFixed(2)}%)`);
      } else if (secRow.changePct < -0.35) {
        bearishScore = Math.min(100, bearishScore + 7);
        evidence.push(`Sector ${secRow.sector} aligned bearish (${secRow.changePct.toFixed(2)}%)`);
      }
    }
  }

  // 4. RVOL & Constituent momentum check
  const highRvolCount = breadth.rvolLeaders.filter(r => r.rvol >= 1.4).length;
  if (highRvolCount >= 3) {
    evidence.push(`${highRvolCount} NIFTY constituents showing RVOL >= 1.4x expansion`);
    if (direction === 'LONG' && breadth.advancePct >= 55) bullishScore = Math.min(100, bullishScore + 5);
    if (direction === 'SHORT' && breadth.advancePct <= 45) bearishScore = Math.min(100, bearishScore + 5);
  }

  // 5. Active Divergences impact
  for (const div of divergences) {
    if (div.direction === 'BEARISH') {
      bearishScore = Math.min(100, bearishScore + 8);
      if (direction === 'LONG') bullishScore = Math.max(0, bullishScore - 10);
      evidence.push(`Divergence [${div.type}] ${div.name} (bearish caution)`);
    } else if (div.direction === 'BULLISH') {
      bullishScore = Math.min(100, bullishScore + 8);
      if (direction === 'SHORT') bearishScore = Math.max(0, bearishScore - 10);
      evidence.push(`Divergence [${div.type}] ${div.name} (bullish caution)`);
    }
  }

  // Breakout-specific concentration check
  if (signalType === 'BREAKOUT' && contribution.heavyweightConcentrationRisk.detected) {
    evidence.push(`Concentration warning: ${contribution.heavyweightConcentrationRisk.explanation}`);
  }

  // 6. Supporting & Opposing stocks
  const posStocks = contribution.top5Positive.map(c => c.symbol);
  const negStocks = contribution.top5Negative.map(c => c.symbol);
  const supporting_stocks = direction === 'LONG' ? posStocks : negStocks;
  const opposing_stocks = direction === 'LONG' ? negStocks : posStocks;

  // 7. Counter-regime nuance (score headwind transparently, do NOT hard-block countertrend setups)
  const isBullRegime = breadth.breadthStrengthScore >= 58;
  const isBearRegime = breadth.breadthStrengthScore <= 42;
  const counter_regime =
    (direction === 'LONG' && isBearRegime) || (direction === 'SHORT' && isBullRegime);

  let headwind_penalty = 0;
  if (counter_regime) {
    headwind_penalty = direction === 'LONG'
      ? Math.round((50 - breadth.breadthStrengthScore) * 0.5)
      : Math.round((breadth.breadthStrengthScore - 50) * 0.5);
    headwind_penalty = Math.max(5, Math.min(30, headwind_penalty));
    evidence.push(
      `Counter-regime ${direction} setup against ${breadth.breadthRegime} (headwind penalty -${headwind_penalty} pts; ${independentlyConfirmed ? 'permitted via independent structure/liquidity confirmation' : 'requires high-conviction structure/liquidity confirmation'})`
    );
  } else {
    evidence.push(`Aligned with ${breadth.breadthRegime} (Breadth Score ${breadth.breadthStrengthScore}/100)`);
  }

  const directionalScore = direction === 'LONG' ? bullishScore : bearishScore;
  const rawConfidence = Math.max(10, Math.min(98, directionalScore - headwind_penalty));

  // Nuance rule: never hard-block countertrend setups when independently confirmed or above minimal threshold
  const allowed = !counter_regime || independentlyConfirmed || rawConfidence >= 35;

  return {
    signalType,
    direction,
    bullish_score: Math.round(bullishScore),
    bearish_score: Math.round(bearishScore),
    market_regime: breadth.breadthRegime,
    breadth_score: breadth.breadthStrengthScore,
    supporting_stocks,
    opposing_stocks,
    confidence: rawConfidence,
    counter_regime,
    headwind_penalty,
    allowed,
    evidence,
    timestamp: ts,
    is_stale: false
  };
}
