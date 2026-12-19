import { AgentLensPacket, buildAgentLensPacket } from '../intelligence/agentLens';
import { Candle, SignalType } from '../types';
import { sharedBrainTelemetry } from '../intelligence/brainTelemetry';

export interface PersonaDebateVote {
  persona: string;
  role: string;
  stance: 'BULL' | 'BEAR' | 'NEUTRAL';
  conviction: number; // 0-100
  argument: string;
}

export interface BullBearDebateResult {
  symbol: string;
  timeframe: string;
  verdict: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  recommendedAction: SignalType;
  netConviction: number; // -100 to +100
  bullScore: number;
  bearScore: number;
  bullCase: string[];
  bearCase: string[];
  personaVotes: PersonaDebateVote[];
  riskGatePassed: boolean;
  riskNotes: string[];
  synthesis: string;
  lensStateCode: string;
}

/**
 * Multi-Persona Bull vs Bear Debate Desk.
 * Combines `TradingAgents` (Bull vs Bear researcher debate + risk gate),
 * `ai-hedge-fund` (Buffett/Munger margin-of-safety & asymmetric R:R), and
 * `ai-trading-strategy-agents` (Momentum Hunter, Mean-Reversion Sniper,
 * Volatility Breakout, Fair-Value Arbitrageur).
 */
export function runBullBearDebate(
  candles: Candle[],
  symbol: string,
  timeframe = '1h',
  existingLens?: AgentLensPacket
): BullBearDebateResult {
  const lens = existingLens ?? buildAgentLensPacket(candles, symbol, timeframe);
  const votes: PersonaDebateVote[] = [];
  const bullCase: string[] = [];
  const bearCase: string[] = [];
  const riskNotes: string[] = [];

  // 1. Momentum Hunter (Bull/Bear Trend Researcher)
  const momStance: PersonaDebateVote['stance'] =
    lens.trend.stack === 'BULLISH' && lens.momentum.macd_hist_rising
      ? 'BULL'
      : lens.trend.stack === 'BEARISH' && !lens.momentum.macd_hist_rising
        ? 'BEAR'
        : 'NEUTRAL';
  const momConviction = momStance === 'NEUTRAL' ? 40 : Math.min(95, 55 + Math.round(lens.strength.adx));
  const momArg =
    momStance === 'BULL'
      ? `EMA stack is BULLISH with rising MACD histogram (${lens.momentum.macd_hist}) and ADX ${lens.strength.adx}.`
      : momStance === 'BEAR'
        ? `EMA stack is BEARISH with falling MACD histogram (${lens.momentum.macd_hist}) and ADX ${lens.strength.adx}.`
        : `EMA stack (${lens.trend.stack}) lacks clear trend alignment for momentum follow-through.`;
  votes.push({ persona: 'Momentum Hunter', role: 'Trend Researcher', stance: momStance, conviction: momConviction, argument: momArg });
  if (momStance === 'BULL') bullCase.push(momArg);
  if (momStance === 'BEAR') bearCase.push(momArg);

  // 2. Mean-Reversion Sniper (Overextension Skeptic)
  const mrStance: PersonaDebateVote['stance'] =
    lens.momentum.rsi >= 68 ? 'BEAR' : lens.momentum.rsi <= 32 ? 'BULL' : 'NEUTRAL';
  const mrConviction =
    mrStance === 'NEUTRAL' ? 35 : Math.min(90, Math.round(50 + Math.abs(lens.momentum.rsi - 50) * 1.4));
  const mrArg =
    mrStance === 'BEAR'
      ? `RSI is stretched at ${lens.momentum.rsi} (>= 68), raising snap-back pullback risk.`
      : mrStance === 'BULL'
        ? `RSI is oversold at ${lens.momentum.rsi} (<= 32), favoring mean-reversion bounce.`
        : `RSI at ${lens.momentum.rsi} is inside neutral equilibrium (32-68).`;
  votes.push({ persona: 'Mean-Reversion Sniper', role: 'Contrarian Researcher', stance: mrStance, conviction: mrConviction, argument: mrArg });
  if (mrStance === 'BULL') bullCase.push(mrArg);
  if (mrStance === 'BEAR') bearCase.push(mrArg);

  // 3. Fair-Value Arbitrageur (VWAP Gap)
  const vwapDiffPct = lens.levels.vwap > 0 ? ((lens.candle.close - lens.levels.vwap) / lens.levels.vwap) * 100 : 0;
  const fvStance: PersonaDebateVote['stance'] =
    vwapDiffPct > 0.15 && lens.structure.bias === 'BULLISH'
      ? 'BULL'
      : vwapDiffPct < -0.15 && lens.structure.bias === 'BEARISH'
        ? 'BEAR'
        : 'NEUTRAL';
  const fvConviction = fvStance === 'NEUTRAL' ? 40 : Math.min(85, 55 + Math.round(Math.abs(vwapDiffPct) * 20));
  const fvArg = `Price (${lens.candle.close}) is ${vwapDiffPct >= 0 ? '+' : ''}${vwapDiffPct.toFixed(2)}% vs Session VWAP (${lens.levels.vwap}) with ${lens.structure.bias} structure.`;
  votes.push({ persona: 'Fair-Value Arbitrageur', role: 'VWAP Valuation', stance: fvStance, conviction: fvConviction, argument: fvArg });
  if (fvStance === 'BULL') bullCase.push(fvArg);
  if (fvStance === 'BEAR') bearCase.push(fvArg);

  // 4. Volatility Breakout Specialist
  const volStance: PersonaDebateVote['stance'] =
    lens.volume.relative >= 1.2 && lens.candle.direction === 'bull' && lens.candle.closed_above_prev_high
      ? 'BULL'
      : lens.volume.relative >= 1.2 && lens.candle.direction === 'bear' && lens.candle.closed_below_prev_low
        ? 'BEAR'
        : 'NEUTRAL';
  const volConviction = volStance === 'NEUTRAL' ? 35 : Math.min(92, Math.round(60 + lens.volume.relative * 12));
  const volArg =
    volStance !== 'NEUTRAL'
      ? `Volume expansion (${lens.volume.relative}x avg) with ${lens.candle.pattern} breakout (${lens.candle.range_atr}x ATR).`
      : `Relative volume (${lens.volume.relative}x) and ATR percentile (${lens.volatility.atr_percentile}%) show no breakout confirmation.`;
  votes.push({ persona: 'Volatility Breakout', role: 'Expansion Specialist', stance: volStance, conviction: volConviction, argument: volArg });
  if (volStance === 'BULL') bullCase.push(volArg);
  if (volStance === 'BEAR') bearCase.push(volArg);

  // 5. Value & Risk Steward (Buffett/Munger Margin-of-Safety Gate)
  let riskGatePassed = true;
  if (lens.volatility.atr_percentile >= 92) {
    riskGatePassed = false;
    riskNotes.push(`Extreme volatility regime (ATR percentile ${lens.volatility.atr_percentile}% >= 92%).`);
  }
  if (Math.abs(lens.scores.long - lens.scores.short) < 15) {
    riskGatePassed = false;
    riskNotes.push(`Insufficient edge spread between Long (${lens.scores.long}) and Short (${lens.scores.short}) scores.`);
  }
  if (lens.regime === 'RANGE' && lens.strength.adx < 16) {
    riskNotes.push(`Low trend strength (ADX ${lens.strength.adx} < 16); reduce size or wait for breakout.`);
  }
  votes.push({
    persona: 'Value & Risk Steward',
    role: 'Margin-of-Safety Gate',
    stance: 'NEUTRAL',
    conviction: riskGatePassed ? 75 : 90,
    argument: riskGatePassed
      ? `Risk gate PASSED: clear directional edge (${lens.scores.long} vs ${lens.scores.short}) within normal volatility.`
      : `Risk gate VETOED: ${riskNotes.join(' ')}`
  });

  // Aggregate Bull vs Bear scores
  let bullWeight = 0;
  let bearWeight = 0;
  for (const v of votes) {
    if (v.stance === 'BULL') bullWeight += v.conviction;
    if (v.stance === 'BEAR') bearWeight += v.conviction;
  }

  const totalDirectional = Math.max(bullWeight + bearWeight, 1);
  const netConviction = Math.round(((bullWeight - bearWeight) / totalDirectional) * 100);
  const bullScore = Math.round((bullWeight / 360) * 100);
  const bearScore = Math.round((bearWeight / 360) * 100);

  let verdict: BullBearDebateResult['verdict'] = 'NEUTRAL';
  let recommendedAction: SignalType = 'HOLD';
  if (riskGatePassed && netConviction >= 25) {
    verdict = 'BULLISH';
    recommendedAction = 'BUY';
  } else if (riskGatePassed && netConviction <= -25) {
    verdict = 'BEARISH';
    recommendedAction = 'SELL';
  }

  const synthesis =
    verdict === 'NEUTRAL'
      ? `Debate concluded NEUTRAL (net conviction ${netConviction}). ${riskGatePassed ? 'Wait for stronger directional consensus.' : riskNotes.join(' ')}`
      : `Debate concluded ${verdict} (net conviction ${netConviction}, action ${recommendedAction}) supported by ${verdict === 'BULLISH' ? bullCase.length : bearCase.length} specialist desks.`;

  try {
    sharedBrainTelemetry.emitPulse({
      cycleId: sharedBrainTelemetry.nextCycleId(symbol),
      sourceNode: 'COUNCIL_DEBATE',
      targetNode: 'RISK_SHIELD',
      signalType: 'DEBATE_CLASH',
      weight: Math.min(1, netConviction / 100),
      confidence: Math.round(netConviction),
      latencyMs: 1,
      symbol,
      reason: `Bull ${bullScore.toFixed(0)} vs Bear ${bearScore.toFixed(0)} -> ${verdict}`
    });
  } catch {}

  return {
    symbol,
    timeframe,
    verdict,
    recommendedAction,
    netConviction,
    bullScore,
    bearScore,
    bullCase,
    bearCase,
    personaVotes: votes,
    riskGatePassed,
    riskNotes,
    synthesis,
    lensStateCode: lens.state_code
  };
}
