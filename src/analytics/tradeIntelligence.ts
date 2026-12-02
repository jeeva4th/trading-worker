import fs from 'fs';
import path from 'path';
import { CouncilAgentVote, TradeRecord } from '../types';
import { detectMarketSession } from '../intelligence/marketRegime';

export interface TradeLearningEntry {
  tradeId: string;
  timestamp: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyId: string;
  setupCategory: string;
  regime: string;
  session: string;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  rMultiple: number;
  exitReason: string;
  agentVotes: Array<{ agent: string; vote: string; confidence: number; veto?: boolean }>;
  outcome: 'WIN' | 'LOSS';
  postMortem: string;
}

export interface AgentAccuracyRow {
  agent: string;
  alignedTrades: number;
  alignedWins: number;
  accuracyPercent: number;
  avgPnlWhenAligned: number;
}

export interface IntelligenceBucketRow {
  key: string;
  trades: number;
  wins: number;
  winRate: number;
  netPnl: number;
  expectancy: number;
  profitFactor: number;
}

export interface TradeIntelligenceReport {
  totalRecorded: number;
  agentAccuracy: AgentAccuracyRow[];
  byRegime: IntelligenceBucketRow[];
  bySession: IntelligenceBucketRow[];
  bySetupCategory: IntelligenceBucketRow[];
  byExitReason: IntelligenceBucketRow[];
  bestStrategy: IntelligenceBucketRow | null;
  worstRegime: IntelligenceBucketRow | null;
  advisoryNotes: string[];
}

function summarizeBuckets(map: Map<string, TradeLearningEntry[]>): IntelligenceBucketRow[] {
  const rows: IntelligenceBucketRow[] = [];
  for (const [key, list] of map.entries()) {
    const wins = list.filter(t => t.pnl > 0);
    const losses = list.filter(t => t.pnl <= 0);
    const gp = wins.reduce((s, t) => s + t.pnl, 0);
    const gl = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const netPnl = list.reduce((s, t) => s + t.pnl, 0);
    rows.push({
      key,
      trades: list.length,
      wins: wins.length,
      winRate: list.length > 0 ? Number(((wins.length / list.length) * 100).toFixed(1)) : 0,
      netPnl: Number(netPnl.toFixed(2)),
      expectancy: list.length > 0 ? Number((netPnl / list.length).toFixed(2)) : 0,
      profitFactor: Number((gl > 0 ? gp / gl : gp > 0 ? 99.9 : 0).toFixed(2))
    });
  }
  return rows.sort((a, b) => b.netPnl - a.netPnl);
}

/**
 * Post-trade AI Learning & Performance Intelligence Engine.
 * Records every closed trade with its 6-agent votes, market regime, session, and post-mortem,
 * and computes agent accuracy & regime/session/exit attribution.
 * Strictly advisory: never auto-mutates live trading parameters without validation & approval.
 */
export class TradeIntelligenceEngine {
  private entries: TradeLearningEntry[] = [];
  private filePath: string | null;

  constructor(stateDir?: string) {
    this.filePath = stateDir ? path.join(stateDir, 'trade_intelligence.jsonl') : null;
    if (this.filePath) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const lines = fs.readFileSync(this.filePath, 'utf8').split(/\r?\n/).filter(Boolean);
      this.entries = lines.map(l => JSON.parse(l) as TradeLearningEntry);
    } catch {
      this.entries = [];
    }
  }

  recordTrade(
    trade: TradeRecord,
    agentVotes: CouncilAgentVote[] = [],
    setupCategory = 'MULTI_AGENT_CONFLUENCE'
  ): TradeLearningEntry {
    const session = detectMarketSession(trade.symbol || 'ASSET', trade.entryTime);
    const outcome: 'WIN' | 'LOSS' = trade.pnl > 0 ? 'WIN' : 'LOSS';
    const r = trade.rMultiple ?? 0;
    const reason = trade.exitReason || 'Unknown';

    let postMortem = '';
    if (outcome === 'WIN') {
      postMortem = r >= 1.8
        ? `Strong ${trade.regime || 'market'} capture (+${r.toFixed(2)}R via ${reason})`
        : `Profitable exit (+${r.toFixed(2)}R) — check if trailing stop exited early`;
    } else {
      if (reason.includes('Stop Loss')) {
        postMortem = `Stopped out in ${trade.regime || 'unknown'} (${session}) — review entry timing/structure`;
      } else if (reason.includes('Trailing/BE')) {
        postMortem = `Exited on trailing/BE stop with negative net after fees (${r.toFixed(2)}R) — widen BE trigger`;
      } else {
        postMortem = `Loss (${r.toFixed(2)}R) on ${reason} during ${session}`;
      }
    }

    const entry: TradeLearningEntry = {
      tradeId: trade.id || `trd_${trade.exitTime}`,
      timestamp: trade.exitTime,
      symbol: trade.symbol || 'ASSET',
      side: trade.type,
      strategyId: trade.strategyId || 'multi_agent_council',
      setupCategory,
      regime: trade.regime || 'UNKNOWN',
      session,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      pnl: Number(trade.pnl.toFixed(2)),
      rMultiple: Number(r.toFixed(2)),
      exitReason: reason,
      agentVotes: agentVotes.map(v => ({
        agent: v.agent,
        vote: v.vote,
        confidence: v.confidence,
        veto: v.veto
      })),
      outcome,
      postMortem
    };

    this.entries.push(entry);
    if (this.entries.length > 1000) this.entries.shift();

    if (this.filePath) {
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.appendFileSync(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
      } catch {
        // Non-fatal persistence error
      }
    }

    return entry;
  }

  getEntries(): TradeLearningEntry[] {
    return [...this.entries];
  }

  analyze(): TradeIntelligenceReport {
    const byRegimeMap = new Map<string, TradeLearningEntry[]>();
    const bySessionMap = new Map<string, TradeLearningEntry[]>();
    const bySetupMap = new Map<string, TradeLearningEntry[]>();
    const byExitMap = new Map<string, TradeLearningEntry[]>();
    const agentStats = new Map<string, { aligned: number; wins: number; pnl: number }>();

    for (const e of this.entries) {
      const add = (m: Map<string, TradeLearningEntry[]>, k: string) => {
        if (!m.has(k)) m.set(k, []);
        m.get(k)!.push(e);
      };
      add(byRegimeMap, e.regime);
      add(bySessionMap, e.session);
      add(bySetupMap, e.setupCategory);
      const exitBucket = e.exitReason.replace(/\([^)]*\)/g, '').trim() || e.exitReason;
      add(byExitMap, exitBucket);

      const expectedVote = e.side === 'LONG' ? 'BUY' : 'SELL';
      for (const v of e.agentVotes) {
        if (v.vote === expectedVote) {
          const cur = agentStats.get(v.agent) || { aligned: 0, wins: 0, pnl: 0 };
          cur.aligned += 1;
          if (e.pnl > 0) cur.wins += 1;
          cur.pnl += e.pnl;
          agentStats.set(v.agent, cur);
        }
      }
    }

    const agentAccuracy: AgentAccuracyRow[] = [...agentStats.entries()].map(([agent, st]) => ({
      agent,
      alignedTrades: st.aligned,
      alignedWins: st.wins,
      accuracyPercent: st.aligned > 0 ? Number(((st.wins / st.aligned) * 100).toFixed(1)) : 0,
      avgPnlWhenAligned: st.aligned > 0 ? Number((st.pnl / st.aligned).toFixed(2)) : 0
    })).sort((a, b) => b.accuracyPercent - a.accuracyPercent);

    const byRegime = summarizeBuckets(byRegimeMap);
    const bySession = summarizeBuckets(bySessionMap);
    const bySetupCategory = summarizeBuckets(bySetupMap);
    const byExitReason = summarizeBuckets(byExitMap);

    const worstRegime = byRegime.length > 0 ? [...byRegime].sort((a, b) => a.netPnl - b.netPnl)[0] : null;
    const bestStrategy = bySetupCategory.length > 0 ? bySetupCategory[0] : null;

    const advisoryNotes: string[] = [];
    if (worstRegime && worstRegime.netPnl < 0 && worstRegime.trades >= 3) {
      advisoryNotes.push(`Regime '${worstRegime.key}' has negative expectancy ($${worstRegime.expectancy}/trade across ${worstRegime.trades} trades)`);
    }
    const lowAccAgent = agentAccuracy.find(a => a.alignedTrades >= 5 && a.accuracyPercent < 40);
    if (lowAccAgent) {
      advisoryNotes.push(`Agent '${lowAccAgent.agent}' accuracy is ${lowAccAgent.accuracyPercent}% — review weight via walk-forward validation`);
    }

    return {
      totalRecorded: this.entries.length,
      agentAccuracy,
      byRegime,
      bySession,
      bySetupCategory,
      byExitReason,
      bestStrategy,
      worstRegime,
      advisoryNotes
    };
  }
}
