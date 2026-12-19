import path from 'path';
import { readJsonWithBackup, writeJsonAtomic } from '../utils/logger';

export interface IntelligenceTimelineEvent {
  id: string;
  timestamp: number;
  category: 'REGIME_SHIFT' | 'NEWS_CATALYST' | 'CORRELATION_BREAKDOWN' | 'TRADE_SETUP' | 'FALSE_BREAKOUT' | 'SECTOR_ROTATION';
  title: string;
  detail: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  agentConclusionChange?: string;
}

export interface RememberedSetupRecord {
  id: string;
  timestamp: number;
  symbol: string;
  direction: 'BUY' | 'SELL' | 'NO_TRADE';
  grade: 'A+' | 'A' | 'B' | 'WEAK' | 'NO_TRADE';
  score: number;
  regime: string;
  entryPrice: number;
  stopLoss: number;
  target1: number;
  outcome?: 'WIN' | 'LOSS' | 'FALSE_BREAKOUT' | 'OPEN';
  pnlR?: number;
}

export interface IvObservation {
  timestamp: number;
  symbol: string;
  atmIv: number;
}

export interface IntelligenceMemoryState {
  updatedAt: number;
  regimeHistory: Array<{ timestamp: number; regime: string; confidence: number; vix: number | null }>;
  newsReactions: Array<{ timestamp: number; headline: string; bias: string; impactScore: number; asset: string }>;
  setupHistory: RememberedSetupRecord[];
  sectorSnapshots: Array<{ timestamp: number; leader: string; laggard: string; leaderPct: number }>;
  ivObservations: IvObservation[];
  timeline: IntelligenceTimelineEvent[];
}

const DEFAULT_MEMORY_STATE: IntelligenceMemoryState = {
  updatedAt: 0,
  regimeHistory: [],
  newsReactions: [],
  setupHistory: [],
  sectorSnapshots: [],
  ivObservations: [],
  timeline: []
};

/**
 * Persistent, time-aware Intelligence Memory.
 * Enforces strict as-of timestamp filtering (record.timestamp <= asOfTs) to prevent future data leakage.
 */
export class IntelligenceMemoryStore {
  private filePath: string;
  private state: IntelligenceMemoryState;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    this.filePath = path.join(dataDir, 'intelligence_memory.json');
    const loaded = readJsonWithBackup<IntelligenceMemoryState>(this.filePath);
    this.state = loaded
      ? { ...DEFAULT_MEMORY_STATE, ...loaded }
      : { ...DEFAULT_MEMORY_STATE, updatedAt: Date.now() };
  }

  private save() {
    this.state.updatedAt = Date.now();
    writeJsonAtomic(this.filePath, this.state);
  }

  recordRegime(regime: string, confidence: number, vix: number | null, timestamp = Date.now()) {
    const prev = this.state.regimeHistory[this.state.regimeHistory.length - 1];
    if (prev && prev.regime === regime && timestamp - prev.timestamp < 15 * 60_000) {
      return;
    }
    this.state.regimeHistory.push({ timestamp, regime, confidence, vix });
    if (this.state.regimeHistory.length > 400) {
      this.state.regimeHistory = this.state.regimeHistory.slice(-400);
    }
    if (!prev || prev.regime !== regime) {
      this.addTimelineEvent({
        timestamp,
        category: 'REGIME_SHIFT',
        title: `Market Regime → ${regime}`,
        detail: `Shifted from ${prev?.regime ?? 'INIT'} to ${regime} (${confidence}% confidence, VIX ${vix ?? 'N/A'})`,
        impact: 'HIGH',
        agentConclusionChange: `Strategy router switched active profile to match ${regime}.`
      });
    } else {
      this.save();
    }
  }

  recordIvObservation(symbol: string, atmIv: number | null, timestamp = Date.now()) {
    if (atmIv == null || !Number.isFinite(atmIv) || atmIv <= 0) return;
    const recent = this.state.ivObservations.filter(o => o.symbol === symbol);
    const last = recent[recent.length - 1];
    if (last && timestamp - last.timestamp < 10 * 60_000) return;
    this.state.ivObservations.push({ timestamp, symbol, atmIv });
    if (this.state.ivObservations.length > 500) {
      this.state.ivObservations = this.state.ivObservations.slice(-500);
    }
    this.save();
  }

  computeIvPercentileAsOf(symbol: string, currentIv: number | null, asOfTs = Date.now()): number | null {
    if (currentIv == null || !Number.isFinite(currentIv)) return null;
    const obs = this.state.ivObservations.filter(o => o.symbol === symbol && o.timestamp <= asOfTs);
    if (obs.length < 5) return null; // Never fabricate percentile from insufficient history
    const belowOrEqual = obs.filter(o => o.atmIv <= currentIv).length;
    return Number(((belowOrEqual / obs.length) * 100).toFixed(1));
  }

  recordSectorSnapshot(leader: string, laggard: string, leaderPct: number, timestamp = Date.now()) {
    const prev = this.state.sectorSnapshots[this.state.sectorSnapshots.length - 1];
    if (prev && prev.leader === leader && timestamp - prev.timestamp < 20 * 60_000) return;
    this.state.sectorSnapshots.push({ timestamp, leader, laggard, leaderPct });
    if (this.state.sectorSnapshots.length > 250) {
      this.state.sectorSnapshots = this.state.sectorSnapshots.slice(-250);
    }
    if (!prev || prev.leader !== leader) {
      this.addTimelineEvent({
        timestamp,
        category: 'SECTOR_ROTATION',
        title: `Sector Rotation: ${leader} Leading`,
        detail: `Capital rotated into ${leader} (${leaderPct >= 0 ? '+' : ''}${leaderPct}%), lagging ${laggard}.`,
        impact: 'MEDIUM'
      });
    } else {
      this.save();
    }
  }

  recordNewsEvent(headline: string, bias: string, impactScore: number, asset: string, timestamp = Date.now()) {
    if (impactScore < 20) return;
    const exists = this.state.newsReactions.some(
      n => n.headline === headline && Math.abs(n.timestamp - timestamp) < 6 * 3600_000
    );
    if (exists) return;
    this.state.newsReactions.push({ timestamp, headline, bias, impactScore, asset });
    if (this.state.newsReactions.length > 250) {
      this.state.newsReactions = this.state.newsReactions.slice(-250);
    }
    this.addTimelineEvent({
      timestamp,
      category: 'NEWS_CATALYST',
      title: `High-Impact News (${bias} · ${impactScore}/100)`,
      detail: headline,
      impact: impactScore >= 50 ? 'HIGH' : 'MEDIUM',
      agentConclusionChange: `News Analyst updated ${asset} sentiment weight.`
    });
  }

  recordSetup(setup: RememberedSetupRecord) {
    const recentDup = this.state.setupHistory.find(
      s => s.symbol === setup.symbol && s.direction === setup.direction && Math.abs(s.timestamp - setup.timestamp) < 15 * 60_000
    );
    if (recentDup) return;
    this.state.setupHistory.push(setup);
    if (this.state.setupHistory.length > 300) {
      this.state.setupHistory = this.state.setupHistory.slice(-300);
    }
    if (setup.grade === 'A+' || setup.grade === 'A') {
      this.addTimelineEvent({
        timestamp: setup.timestamp,
        category: 'TRADE_SETUP',
        title: `${setup.grade} ${setup.direction} Setup: ${setup.symbol}`,
        detail: `Score ${setup.score}/100 in ${setup.regime} | Entry ${setup.entryPrice} | SL ${setup.stopLoss} | T1 ${setup.target1}`,
        impact: 'HIGH'
      });
    } else {
      this.save();
    }
  }

  addTimelineEvent(event: Omit<IntelligenceTimelineEvent, 'id'>) {
    const id = `evt_${event.timestamp}_${Math.random().toString(36).slice(2, 7)}`;
    this.state.timeline.unshift({ id, ...event });
    if (this.state.timeline.length > 200) {
      this.state.timeline = this.state.timeline.slice(0, 200);
    }
    this.save();
  }

  /**
   * Anti-leakage query: returns only observations timestamped <= asOfTs.
   */
  queryAsOf(asOfTs = Date.now()): IntelligenceMemoryState {
    return {
      updatedAt: this.state.updatedAt,
      regimeHistory: this.state.regimeHistory.filter(r => r.timestamp <= asOfTs),
      newsReactions: this.state.newsReactions.filter(n => n.timestamp <= asOfTs),
      setupHistory: this.state.setupHistory.filter(s => s.timestamp <= asOfTs),
      sectorSnapshots: this.state.sectorSnapshots.filter(s => s.timestamp <= asOfTs),
      ivObservations: this.state.ivObservations.filter(o => o.timestamp <= asOfTs),
      timeline: this.state.timeline.filter(t => t.timestamp <= asOfTs)
    };
  }

  getSummary() {
    const setups = this.state.setupHistory;
    const closed = setups.filter(s => s.outcome === 'WIN' || s.outcome === 'LOSS' || s.outcome === 'FALSE_BREAKOUT');
    const wins = closed.filter(s => s.outcome === 'WIN').length;
    const falseBreakouts = setups.filter(s => s.outcome === 'FALSE_BREAKOUT').length;
    return {
      totalRegimesLogged: this.state.regimeHistory.length,
      totalNewsLogged: this.state.newsReactions.length,
      totalSetupsLogged: setups.length,
      closedSetupsCount: closed.length,
      setupWinRate: closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
      falseBreakoutsLogged: falseBreakouts,
      ivObservationsCount: this.state.ivObservations.length,
      recentTimeline: this.state.timeline.slice(0, 35)
    };
  }
}

export const sharedIntelligenceMemory = new IntelligenceMemoryStore();
