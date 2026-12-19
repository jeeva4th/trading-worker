import {
  DivergenceAlert,
  EnhancedBreadthMetrics,
  EnhancedContributionReport
} from './types';

export interface DivergenceEngineInput {
  timestamp?: number;
  niftyChangePct: number | null;
  niftyAtIntradayHigh?: boolean;
  niftyAtIntradayLow?: boolean;
  niftyBreakout?: 'UP' | 'DOWN' | 'NONE';
  niftyRvol?: number | null;
  breadth: EnhancedBreadthMetrics;
  contribution: EnhancedContributionReport;
  sectorLeaders?: Array<{ sector: string; changePct: number | null; rsVsNifty: number | null; momentumScore: number }>;
}

/**
 * Evaluates all 8 NIFTY vs. Constituents Divergence Rules (A-H):
 * A: NIFTY rising while majority of constituents decline.
 * B: NIFTY falling while majority of constituents advance.
 * C: Heavyweights lifting index while broad participation weakens.
 * D: Broad constituent strength despite temporary heavyweight drag.
 * E: Breakout accompanied by expanding breadth.
 * F: Breakout accompanied by contracting breadth (bull/bear trap warning).
 * G: Early sector rotation occurring prior to index reaction.
 * H: Index making a new intraday/swing high with fewer participating stocks.
 */
export function detectNiftyDivergences(input: DivergenceEngineInput): DivergenceAlert[] {
  const alerts: DivergenceAlert[] = [];
  const ts = input.timestamp ?? Date.now();
  const niftyChg = input.niftyChangePct;
  const { breadth, contribution } = input;

  if (breadth.is_stale || breadth.totalTracked < 10 || niftyChg == null) {
    return alerts;
  }

  // Rule A: NIFTY rising while majority of constituents decline
  if (niftyChg >= 0.2 && breadth.advancePct < 45 && breadth.declines > breadth.advances) {
    const gap = Math.round(50 - breadth.advancePct);
    alerts.push({
      id: `DIV_A_${ts}`,
      type: 'A',
      name: 'Index Rising vs Majority Declining',
      severity: niftyChg >= 0.5 && breadth.advancePct < 35 ? 'CRITICAL' : 'HIGH',
      direction: 'BEARISH',
      confidence: Math.min(95, 62 + gap),
      evidence: [
        `NIFTY +${niftyChg.toFixed(2)}% while only ${breadth.advancePct}% (${breadth.advances}/${breadth.totalTracked}) constituents advance`,
        `Declining stocks: ${breadth.declines} (A/D ${breadth.adRatio ?? 'N/A'})`
      ],
      timestamp: ts
    });
  }

  // Rule B: NIFTY falling while majority of constituents advance
  if (niftyChg <= -0.2 && breadth.advancePct > 55 && breadth.advances > breadth.declines) {
    const gap = Math.round(breadth.advancePct - 50);
    alerts.push({
      id: `DIV_B_${ts}`,
      type: 'B',
      name: 'Index Falling vs Majority Advancing',
      severity: niftyChg <= -0.5 && breadth.advancePct > 65 ? 'CRITICAL' : 'HIGH',
      direction: 'BULLISH',
      confidence: Math.min(95, 62 + gap),
      evidence: [
        `NIFTY ${niftyChg.toFixed(2)}% while ${breadth.advancePct}% (${breadth.advances}/${breadth.totalTracked}) constituents advance`,
        `Broader market accumulation despite index weakness`
      ],
      timestamp: ts
    });
  }

  // Rule C: Heavyweights lifting the index while broad participation weakens
  const top3PosPts = contribution.top5Positive.slice(0, 3).reduce((s, c) => s + c.estimated_index_points, 0);
  const posShare = contribution.positivePoints > 0 ? (top3PosPts / contribution.positivePoints) * 100 : 0;
  if (
    niftyChg > 0.1 &&
    (contribution.heavyweightConcentrationRisk.detected || posShare >= 55) &&
    ((breadth.pctAboveVwap != null && breadth.pctAboveVwap < 45) || breadth.advancePct < 48)
  ) {
    alerts.push({
      id: `DIV_C_${ts}`,
      type: 'C',
      name: 'Heavyweights Lifting Weak Breadth',
      severity: 'HIGH',
      direction: 'BEARISH',
      confidence: 78,
      evidence: [
        `Top 3 positive heavyweights (${contribution.top5Positive.slice(0, 3).map(c => c.symbol).join(', ')}) drive ${posShare.toFixed(0)}% of gains`,
        `Broad participation weak: ${breadth.advancePct}% advancing, ${breadth.pctAboveVwap ?? 'N/A'}% above VWAP`
      ],
      timestamp: ts
    });
  }

  // Rule D: Broad constituent strength despite temporary heavyweight drag
  const top3NegPts = contribution.top5Negative.slice(0, 3).reduce((s, c) => s + Math.abs(c.estimated_index_points), 0);
  const negShare = Math.abs(contribution.negativePoints) > 0 ? (top3NegPts / Math.abs(contribution.negativePoints)) * 100 : 0;
  if (
    niftyChg <= 0.1 &&
    breadth.advancePct >= 58 &&
    (breadth.pctAboveVwap == null || breadth.pctAboveVwap >= 55) &&
    negShare >= 50
  ) {
    alerts.push({
      id: `DIV_D_${ts}`,
      type: 'D',
      name: 'Broad Strength Under Heavyweight Drag',
      severity: 'MEDIUM',
      direction: 'BULLISH',
      confidence: 74,
      evidence: [
        `${breadth.advancePct}% constituents advancing (${breadth.pctAboveVwap ?? 'N/A'}% > VWAP) while NIFTY is at ${niftyChg.toFixed(2)}%`,
        `Top 3 drags (${contribution.top5Negative.slice(0, 3).map(c => c.symbol).join(', ')}) account for ${negShare.toFixed(0)}% of index drag`
      ],
      timestamp: ts
    });
  }

  // Rule E & Rule F: Breakout with expanding vs contracting breadth
  if (input.niftyBreakout === 'UP') {
    if (breadth.breadthStrengthScore >= 62 && (input.niftyRvol == null || input.niftyRvol >= 1.1)) {
      alerts.push({
        id: `DIV_E_${ts}`,
        type: 'E',
        name: 'Confirmed Bullish Breakout (Expanding Breadth)',
        severity: 'MEDIUM',
        direction: 'BULLISH',
        confidence: Math.min(92, 65 + Math.round((breadth.breadthStrengthScore - 60) * 0.6)),
        evidence: [
          `Upside index breakout confirmed by Breadth Score ${breadth.breadthStrengthScore}/100 (${breadth.breadthRegime})`,
          `${breadth.advancePct}% advancing, ${breadth.newIntradayHighs} at intraday highs`
        ],
        timestamp: ts
      });
    } else if (breadth.breadthStrengthScore < 50 || breadth.advancePct < 50) {
      alerts.push({
        id: `DIV_F_${ts}`,
        type: 'F',
        name: 'Bull Trap Warning (Contracting Breadth Breakout)',
        severity: 'CRITICAL',
        direction: 'BEARISH',
        confidence: 82,
        evidence: [
          `NIFTY upside breakout lacks broad confirmation: Breadth Score ${breadth.breadthStrengthScore}/100`,
          `Only ${breadth.advancePct}% advancing (${breadth.advances} vs ${breadth.declines})`
        ],
        timestamp: ts
      });
    }
  } else if (input.niftyBreakout === 'DOWN') {
    if (breadth.breadthStrengthScore <= 38 && (input.niftyRvol == null || input.niftyRvol >= 1.1)) {
      alerts.push({
        id: `DIV_E_${ts}`,
        type: 'E',
        name: 'Confirmed Bearish Breakdown (Expanding Sell Breadth)',
        severity: 'MEDIUM',
        direction: 'BEARISH',
        confidence: Math.min(92, 65 + Math.round((40 - breadth.breadthStrengthScore) * 0.6)),
        evidence: [
          `Downside index breakdown confirmed by weak Breadth Score ${breadth.breadthStrengthScore}/100`,
          `${breadth.declines}/${breadth.totalTracked} constituents declining`
        ],
        timestamp: ts
      });
    } else if (breadth.breadthStrengthScore > 50 || breadth.advancePct > 50) {
      alerts.push({
        id: `DIV_F_${ts}`,
        type: 'F',
        name: 'Bear Trap Warning (Contracting Sell Breadth)',
        severity: 'CRITICAL',
        direction: 'BULLISH',
        confidence: 80,
        evidence: [
          `NIFTY downside breakdown not confirmed by constituents: Breadth Score ${breadth.breadthStrengthScore}/100`,
          `${breadth.advancePct}% constituents still advancing`
        ],
        timestamp: ts
      });
    }
  }

  // Rule G: Early sector rotation occurring prior to index reaction
  const sectors = input.sectorLeaders || [];
  if (Math.abs(niftyChg) < 0.25 && sectors.length >= 2) {
    const validSecs = sectors.filter(s => s.changePct != null).sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0));
    if (validSecs.length >= 2) {
      const topSec = validSecs[0];
      const botSec = validSecs[validSecs.length - 1];
      const spread = (topSec.changePct ?? 0) - (botSec.changePct ?? 0);
      if (spread >= 1.5) {
        alerts.push({
          id: `DIV_G_${ts}`,
          type: 'G',
          name: 'Early Sector Rotation Ahead of Index',
          severity: spread >= 2.5 ? 'HIGH' : 'MEDIUM',
          direction: (topSec.changePct ?? 0) > Math.abs(botSec.changePct ?? 0) ? 'BULLISH' : 'BEARISH',
          confidence: Math.min(88, 60 + Math.round(spread * 8)),
          evidence: [
            `NIFTY flat (${niftyChg.toFixed(2)}%) while ${topSec.sector} (${topSec.changePct?.toFixed(2)}%) vs ${botSec.sector} (${botSec.changePct?.toFixed(2)}%) shows ${spread.toFixed(2)}% spread`,
            `Capital rotating before headline index expansion`
          ],
          timestamp: ts
        });
      }
    }
  }

  // Rule H: Index making a new intraday/swing high with fewer participating stocks
  if (
    input.niftyAtIntradayHigh &&
    (breadth.advancePct < 52 || breadth.newIntradayHighs < Math.max(8, Math.round(breadth.totalTracked * 0.2)))
  ) {
    alerts.push({
      id: `DIV_H_${ts}`,
      type: 'H',
      name: 'New Index High on Narrowing Participation',
      severity: 'HIGH',
      direction: 'BEARISH',
      confidence: 79,
      evidence: [
        `NIFTY near intraday high with only ${breadth.newIntradayHighs} stocks at intraday highs`,
        `Advance participation: ${breadth.advancePct}% (Breadth Score ${breadth.breadthStrengthScore}/100)`
      ],
      timestamp: ts
    });
  }

  return alerts;
}
