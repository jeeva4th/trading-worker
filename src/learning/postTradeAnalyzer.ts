import { CouncilAgentVote, TradeRecord } from '../types';
import { AgentMemoryStore, MistakeClassification } from './agentMemory';

export interface PostTradeAnalysisResult {
  outcome: 'WIN' | 'LOSS';
  mistakeClass: MistakeClassification;
  patternTag: string;
  diagnosis: string;
  hypothesis: string | null;
  collaborativeFindings: string[];
}

/**
 * Analyzes completed winning and losing trades, classifies mistakes vs. normal variance,
 * extracts generalizable patterns, and detects cross-agent coordination issues.
 */
export class PostTradeAnalyzer {
  static analyzeAndRecord(
    memory: AgentMemoryStore,
    trade: TradeRecord,
    votes: CouncilAgentVote[],
    volatilityState = 'NORMAL'
  ): PostTradeAnalysisResult {
    const won = trade.pnl > 0;
    const outcome: 'WIN' | 'LOSS' = won ? 'WIN' : 'LOSS';
    const regime = trade.regime || 'UNKNOWN';
    const r = trade.rMultiple ?? 0;
    const mfe = trade.mfePercent ?? 0;
    const mae = Math.abs(trade.maePercent ?? 0);
    const reason = trade.exitReason || '';
    const tradeId = trade.id || `trd_${trade.exitTime}`;
    const expectedVote = trade.type === 'LONG' ? 'BUY' : 'SELL';

    const liqVote = votes.find(v => v.agent.includes('Liquidity'));
    const paVote = votes.find(v => v.agent.includes('Price Action'));
    const techVote = votes.find(v => v.agent.includes('Technical'));
    const structVote = votes.find(v => v.agent.includes('Structure'));

    const collaborativeFindings: string[] = [];
    let mistakeClass: MistakeClassification = 'NONE';
    let patternTag = `${regime}:${trade.type}`;
    let diagnosis = '';
    let hypothesis: string | null = null;

    if (!won) {
      // 1. Distinguish genuine failure vs normal statistical variance
      if (reason.includes('Trailing/BE') && mfe > 0.5 && r <= 0) {
        mistakeClass = 'PREMATURE_EXIT';
        diagnosis = `Trade reached +${mfe.toFixed(2)}% MFE before trailing/BE stop exited at ${r.toFixed(2)}R after fees.`;
        hypothesis = 'Test raising breakEvenR (e.g., 1.2 -> 1.4) or widening trailingStopAtrMult (2.0 -> 2.2) in Walk-Forward.';
        memory.addAgentImprovementNote('Risk Management Specialist', 'Observed BE/Trailing stop closing profitable MFE below fee breakeven.');
      } else if (regime.includes('SIDEWAYS') && techVote?.vote === expectedVote) {
        mistakeClass = 'SIDEWAYS_TECHNICAL_WHIPSAW';
        diagnosis = `Technical Analyst voted ${expectedVote} in ${regime} regime, causing a range whipsaw loss (${r.toFixed(2)}R).`;
        hypothesis = 'Test reducing Technical Analyst weight in SIDEWAYS regime and requiring Liquidity sweep confirmation.';
        collaborativeFindings.push('Technical Analyst misled Strategy Director during SIDEWAYS consolidation.');
        memory.addAgentImprovementNote('Technical Analyst', 'Repeated whipsaw risk in SIDEWAYS regime — favor VWAP/Liquidity over EMA stack.');
      } else if (liqVote?.vote === expectedVote && paVote?.vote !== expectedVote) {
        mistakeClass = 'EARLY_ENTRY_AFTER_SWEEP';
        diagnosis = `Liquidity Intelligence spotted sweep, but Price Action Specialist was ${paVote?.vote || 'HOLD'} (early entry).`;
        hypothesis = 'Require Price Action Specialist candle confirmation after Liquidity sweep before entry.';
        collaborativeFindings.push('Coordination gap: Liquidity sweep detected without Price Action entry confirmation.');
        memory.addAgentImprovementNote('Price Action Specialist', 'Wait for closed rejection/displacement candle after Liquidity sweep.');
      } else if (reason.includes('Stop Loss') && mfe >= 0.8 && mae > 0.4) {
        mistakeClass = 'SL_TOO_TIGHT_STOP_HUNT';
        diagnosis = `Price moved +${mfe.toFixed(2)}% favorably before hitting SL (${r.toFixed(2)}R).`;
        hypothesis = 'Test slightly wider structural SL buffer (ATR 1.8x -> 2.1x) with preserved 1:2+ R:R.';
        memory.addAgentImprovementNote('Price Action Specialist', 'Tight SL swept before continuation — evaluate 2.1x ATR floor.');
      } else if (structVote && structVote.vote !== expectedVote && structVote.vote !== 'HOLD') {
        mistakeClass = 'COUNTER_TREND_CONFLICT';
        diagnosis = `Entered ${trade.type} against Market Structure Analyst (${structVote.vote}).`;
        hypothesis = 'Boost Market Structure Analyst weight so counter-structure setups require stronger consensus.';
        collaborativeFindings.push('Structure vs Entry conflict detected on losing trade.');
        memory.addAgentImprovementNote('Market Structure Analyst', 'Enforce stricter alignment when structure opposes trade direction.');
      } else if (volatilityState === 'LOW_VOL' || (reason.includes('Stop Loss') && mfe < 0.15 && r <= -0.9)) {
        mistakeClass = 'LOW_VOLUME_FAKEOUT';
        diagnosis = `Immediate stop-out (${r.toFixed(2)}R, MFE +${mfe.toFixed(2)}%) — low-momentum fakeout.`;
        hypothesis = 'Shift weight toward Liquidity & Price Action confirmation on low-momentum breakouts.';
        memory.addAgentImprovementNote('Liquidity Intelligence', 'Filter weak-momentum fakeouts with wick/sweep confirmation.');
      } else {
        mistakeClass = 'NORMAL_STATISTICAL_VARIANCE';
        diagnosis = `Valid setup in ${regime} (${r.toFixed(2)}R) — classified as normal statistical variance within 0.5% risk budget.`;
      }

      memory.recordMistake({
        timestamp: trade.exitTime,
        tradeId,
        symbol: trade.symbol || 'ASSET',
        regime,
        mistakeClass,
        diagnosis,
        hypothesis: hypothesis || 'No parameter change warranted (normal variance).'
      });
    } else {
      // Winning trade analysis
      const strongAgents = votes
        .filter(v => v.vote === expectedVote && v.confidence >= 70)
        .map(v => v.agent.split(' ')[0]);
      patternTag = `${regime}:${trade.type}:${strongAgents.join('+') || 'COUNCIL'}`;
      diagnosis = `Captured +${r.toFixed(2)}R ($${trade.pnl.toFixed(2)}) in ${regime}. Strongest contributors: ${strongAgents.join(', ') || 'Consensus'}.`;

      if (mfe > 0 && trade.pnlPercent > 0 && trade.pnlPercent < mfe * 0.45) {
        collaborativeFindings.push(`Exit captured ${((trade.pnlPercent / mfe) * 100).toFixed(0)}% of MFE (${mfe.toFixed(2)}%) — evaluate trailing distance.`);
      }

      memory.recordPattern(patternTag, regime, true, r, trade.pnl);
      for (const v of votes) {
        if (v.vote === expectedVote && v.confidence >= 75) {
          memory.addAgentImprovementNote(v.agent, `Validated high-expectancy ${regime} pattern (${patternTag}, +${r.toFixed(2)}R).`);
        }
      }
    }

    memory.recordAgentVotesForTrade({
      tradeId,
      timestamp: trade.exitTime,
      symbol: trade.symbol || 'ASSET',
      regime,
      volatilityState,
      tradeSide: trade.type,
      votes,
      outcome,
      pnl: trade.pnl,
      rMultiple: r,
      mistakeClass,
      patternTag
    });

    return {
      outcome,
      mistakeClass,
      patternTag,
      diagnosis,
      hypothesis,
      collaborativeFindings
    };
  }
}
