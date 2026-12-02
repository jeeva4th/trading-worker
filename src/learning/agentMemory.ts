import path from 'path';
import { appendJsonl, readJsonWithBackup, writeJsonAtomic } from '../utils/logger';
import { CouncilAgentVote, StrategySettings } from '../types';

export type MistakeClassification =
  | 'NONE'
  | 'NORMAL_STATISTICAL_VARIANCE'
  | 'EARLY_ENTRY_AFTER_SWEEP'
  | 'SIDEWAYS_TECHNICAL_WHIPSAW'
  | 'SL_TOO_TIGHT_STOP_HUNT'
  | 'COUNTER_TREND_CONFLICT'
  | 'LOW_VOLUME_FAKEOUT'
  | 'PREMATURE_EXIT';

export interface AgentDecisionRecord {
  id: string;
  tradeId?: string;
  timestamp: number;
  symbol: string;
  regime: string;
  volatilityState: string;
  agent: string;
  vote: 'BUY' | 'SELL' | 'HOLD';
  tradeSide: 'LONG' | 'SHORT';
  confidence: number;
  evidence: string[];
  veto?: boolean;
  outcome: 'WIN' | 'LOSS';
  pnl: number;
  rMultiple: number;
  mistakeClass: MistakeClassification;
  patternTag?: string;
}

export interface RollingWindowMetrics {
  window: 20 | 50 | 100 | 200;
  decisions: number;
  alignedDecisions: number;
  directionalAccuracy: number; // % of aligned votes that ended in WIN
  netPnlContribution: number;
  avgRMultiple: number;
  expectancy: number;
}

export interface ConfidenceCalibrationBucket {
  bucket: '50-64' | '65-79' | '80-100';
  count: number;
  winRate: number;
  avgConfidence: number;
  calibrationGap: number; // avgConfidence - winRate
  netPnl: number;
}

export interface RegimePerfRow {
  regime: string;
  decisions: number;
  wins: number;
  accuracy: number;
  netPnl: number;
  avgR: number;
}

export interface AgentPerformanceProfile {
  agent: string;
  intelligenceScore: number; // 0-100 composite of expectancy, calibration & consistency
  totalDecisions: number;
  alignedDecisions: number;
  correctPredictions: number;
  incorrectPredictions: number;
  directionalAccuracy: number;
  netPnlContribution: number;
  avgRMultiple: number;
  rolling: {
    w20: RollingWindowMetrics | null;
    w50: RollingWindowMetrics | null;
    w100: RollingWindowMetrics | null;
    w200: RollingWindowMetrics | null;
  };
  calibration: ConfidenceCalibrationBucket[];
  byRegime: RegimePerfRow[];
  recentVsLongTermDelta: number; // w20 accuracy - all-time accuracy
  topMistakes: Array<{ mistake: MistakeClassification; count: number }>;
  successfulPatterns: Array<{ pattern: string; count: number; avgPnl: number }>;
  improvementHistory: string[];
}

export interface ModelVersionRecord {
  versionId: string;
  createdAt: number;
  label: string;
  status: 'CHAMPION' | 'CHALLENGER' | 'ARCHIVED' | 'ROLLED_BACK';
  settings: Partial<StrategySettings>;
  metrics?: {
    netPnl: number;
    profitFactor: number;
    maxDrawdownPercent: number;
    expectancy: number;
    sharpeRatio: number;
    sortinoRatio: number;
    winRate: number;
    totalTrades: number;
  };
  notes: string;
}

export interface LearningExperimentRecord {
  experimentId: string;
  timestamp: number;
  trigger: 'EVERY_20' | 'EVERY_50' | 'EVERY_100' | 'EVERY_200' | 'MANUAL' | 'SCHEDULED';
  symbol: string;
  championVersionId: string;
  challengerVersionId?: string;
  championMetrics?: ModelVersionRecord['metrics'];
  challengerMetrics?: ModelVersionRecord['metrics'];
  promoted: boolean;
  approvedBy?: 'MANUAL' | 'PENDING_APPROVAL' | 'REJECTED';
  summary: string;
  hypotheses: string[];
}

export interface PersistedLearningState {
  version: number;
  totalTradesObserved: number;
  lastReviewAtTrade: number;
  lastDeepAnalysisAtTrade: number;
  lastOptimizationAtTrade: number;
  lastWalkForwardAtTrade: number;
  decisions: AgentDecisionRecord[];
  recentMistakes: Array<{
    timestamp: number;
    tradeId: string;
    symbol: string;
    regime: string;
    mistakeClass: MistakeClassification;
    diagnosis: string;
    hypothesis: string;
  }>;
  discoveredPatterns: Array<{
    pattern: string;
    regime: string;
    occurrences: number;
    wins: number;
    avgR: number;
    netPnl: number;
    lastSeenAt: number;
  }>;
  agentNotes: Record<string, string[]>;
  championVersionId: string;
  modelVersions: ModelVersionRecord[];
  experiments: LearningExperimentRecord[];
  auditLog: Array<{ timestamp: number; event: string; detail: string }>;
}

const DEFAULT_AGENT_NAMES = [
  'Market Structure Analyst',
  'Liquidity Intelligence',
  'Technical Analyst',
  'Price Action Specialist',
  'Risk Management Specialist',
  'Strategy Director'
];

export class AgentMemoryStore {
  private filePath: string | null;
  private experimentLogPath: string | null;
  private state: PersistedLearningState;

  constructor(stateDir?: string, initialSettings: Partial<StrategySettings> = {}) {
    this.filePath = stateDir ? path.join(stateDir, 'learning_memory.json') : null;
    this.experimentLogPath = stateDir ? path.join(stateDir, 'learning_experiments.jsonl') : null;

    const defaultChampion: ModelVersionRecord = {
      versionId: 'v1.0.0-champion',
      createdAt: Date.now(),
      label: 'Initial Validated Production Champion',
      status: 'CHAMPION',
      settings: { ...initialSettings },
      notes: 'Baseline 6-agent architecture with 0.5% risk, 1:2+ R:R, and max 1 position'
    };

    const fallback: PersistedLearningState = {
      version: 1,
      totalTradesObserved: 0,
      lastReviewAtTrade: 0,
      lastDeepAnalysisAtTrade: 0,
      lastOptimizationAtTrade: 0,
      lastWalkForwardAtTrade: 0,
      decisions: [],
      recentMistakes: [],
      discoveredPatterns: [],
      agentNotes: {},
      championVersionId: defaultChampion.versionId,
      modelVersions: [defaultChampion],
      experiments: [],
      auditLog: [{ timestamp: Date.now(), event: 'INIT', detail: 'Continuous Learning Memory initialized' }]
    };

    if (this.filePath) {
      const loaded = readJsonWithBackup<PersistedLearningState>(this.filePath);
      this.state = loaded ? { ...fallback, ...loaded } : fallback;
      if (!Array.isArray(this.state.modelVersions) || this.state.modelVersions.length === 0) {
        this.state.modelVersions = [defaultChampion];
        this.state.championVersionId = defaultChampion.versionId;
      }
    } else {
      this.state = fallback;
    }
  }

  save(): void {
    if (!this.filePath) return;
    writeJsonAtomic(this.filePath, this.state);
  }

  getState(): PersistedLearningState {
    return this.state;
  }

  appendAudit(event: string, detail: string): void {
    this.state.auditLog.unshift({ timestamp: Date.now(), event, detail });
    if (this.state.auditLog.length > 200) this.state.auditLog.length = 200;
    if (this.experimentLogPath) {
      appendJsonl(this.experimentLogPath, { timestamp: Date.now(), event, detail });
    }
    this.save();
  }

  recordAgentVotesForTrade(params: {
    tradeId: string;
    timestamp: number;
    symbol: string;
    regime: string;
    volatilityState: string;
    tradeSide: 'LONG' | 'SHORT';
    votes: CouncilAgentVote[];
    outcome: 'WIN' | 'LOSS';
    pnl: number;
    rMultiple: number;
    mistakeClass: MistakeClassification;
    patternTag?: string;
  }): void {
    this.state.totalTradesObserved += 1;
    for (const v of params.votes) {
      this.state.decisions.push({
        id: `${params.tradeId}:${v.agent}`,
        tradeId: params.tradeId,
        timestamp: params.timestamp,
        symbol: params.symbol,
        regime: params.regime,
        volatilityState: params.volatilityState,
        agent: v.agent,
        vote: v.vote,
        tradeSide: params.tradeSide,
        confidence: v.confidence,
        evidence: [v.reason],
        veto: v.veto,
        outcome: params.outcome,
        pnl: params.pnl,
        rMultiple: params.rMultiple,
        mistakeClass: params.mistakeClass,
        patternTag: params.patternTag
      });
    }
    if (this.state.decisions.length > 12000) {
      this.state.decisions = this.state.decisions.slice(-12000);
    }
    this.save();
  }

  recordMistake(entry: PersistedLearningState['recentMistakes'][number]): void {
    this.state.recentMistakes.unshift(entry);
    if (this.state.recentMistakes.length > 100) this.state.recentMistakes.length = 100;
    this.save();
  }

  recordPattern(pattern: string, regime: string, won: boolean, rMultiple: number, pnl: number): void {
    const existing = this.state.discoveredPatterns.find(p => p.pattern === pattern && p.regime === regime);
    if (existing) {
      const n = existing.occurrences + 1;
      existing.avgR = Number(((existing.avgR * existing.occurrences + rMultiple) / n).toFixed(2));
      existing.netPnl = Number((existing.netPnl + pnl).toFixed(2));
      existing.occurrences = n;
      if (won) existing.wins += 1;
      existing.lastSeenAt = Date.now();
    } else {
      this.state.discoveredPatterns.push({
        pattern,
        regime,
        occurrences: 1,
        wins: won ? 1 : 0,
        avgR: Number(rMultiple.toFixed(2)),
        netPnl: Number(pnl.toFixed(2)),
        lastSeenAt: Date.now()
      });
    }
    this.state.discoveredPatterns.sort((a, b) => b.netPnl - a.netPnl);
    if (this.state.discoveredPatterns.length > 80) this.state.discoveredPatterns.length = 80;
    this.save();
  }

  addAgentImprovementNote(agent: string, note: string): void {
    if (!this.state.agentNotes[agent]) this.state.agentNotes[agent] = [];
    if (!this.state.agentNotes[agent].includes(note)) {
      this.state.agentNotes[agent].unshift(note);
      if (this.state.agentNotes[agent].length > 25) this.state.agentNotes[agent].length = 25;
      this.save();
    }
  }

  addExperiment(exp: LearningExperimentRecord): void {
    this.state.experiments.unshift(exp);
    if (this.state.experiments.length > 50) this.state.experiments.length = 50;
    this.appendAudit('EXPERIMENT', `${exp.trigger}: ${exp.summary}`);
  }

  addModelVersion(ver: ModelVersionRecord): void {
    this.state.modelVersions.unshift(ver);
    if (this.state.modelVersions.length > 30) this.state.modelVersions.length = 30;
    this.save();
  }

  getChampion(): ModelVersionRecord {
    return (
      this.state.modelVersions.find(v => v.versionId === this.state.championVersionId) ||
      this.state.modelVersions[0]
    );
  }

  computeAgentProfiles(): AgentPerformanceProfile[] {
    const legacyMap: Record<string, string> = {
      'Regime Sentinel': 'Strategy Director',
      'Structure & Liquidity': 'Market Structure Analyst',
      'Multi-Model Alpha': 'Technical Analyst',
      'Kalman & Flow': 'Price Action Specialist',
      'Risk Critic': 'Risk Management Specialist'
    };
    const normalizeAgent = (name: string) => legacyMap[name] || name;
    const profiles: AgentPerformanceProfile[] = [];

    for (const agent of DEFAULT_AGENT_NAMES) {
      const all = this.state.decisions.filter(d => normalizeAgent(d.agent) === agent);
      const isAligned = (d: AgentDecisionRecord) =>
        (d.tradeSide === 'LONG' && d.vote === 'BUY') || (d.tradeSide === 'SHORT' && d.vote === 'SELL');
      const aligned = all.filter(isAligned);
      const correct = aligned.filter(d => d.outcome === 'WIN');
      const incorrect = aligned.filter(d => d.outcome === 'LOSS');

      const directionalAccuracy = aligned.length > 0 ? Number(((correct.length / aligned.length) * 100).toFixed(1)) : 0;
      const netPnlContribution = Number(aligned.reduce((s, d) => s + d.pnl, 0).toFixed(2));
      const avgRMultiple = aligned.length > 0
        ? Number((aligned.reduce((s, d) => s + d.rMultiple, 0) / aligned.length).toFixed(2))
        : 0;

      const calcWindow = (w: 20 | 50 | 100 | 200): RollingWindowMetrics | null => {
        if (all.length < w) return null;
        const slice = all.slice(-w);
        const al = slice.filter(isAligned);
        const wins = al.filter(d => d.outcome === 'WIN').length;
        const pnl = al.reduce((s, d) => s + d.pnl, 0);
        const avgR = al.length > 0 ? al.reduce((s, d) => s + d.rMultiple, 0) / al.length : 0;
        return {
          window: w,
          decisions: slice.length,
          alignedDecisions: al.length,
          directionalAccuracy: al.length > 0 ? Number(((wins / al.length) * 100).toFixed(1)) : 0,
          netPnlContribution: Number(pnl.toFixed(2)),
          avgRMultiple: Number(avgR.toFixed(2)),
          expectancy: al.length > 0 ? Number((pnl / al.length).toFixed(2)) : 0
        };
      };

      const w20 = calcWindow(20);
      const w50 = calcWindow(50);
      const w100 = calcWindow(100);
      const w200 = calcWindow(200);

      // Confidence calibration
      const buckets: Array<{ label: ConfidenceCalibrationBucket['bucket']; min: number; max: number }> = [
        { label: '50-64', min: 0, max: 64.99 },
        { label: '65-79', min: 65, max: 79.99 },
        { label: '80-100', min: 80, max: 100 }
      ];
      const calibration: ConfidenceCalibrationBucket[] = buckets.map(b => {
        const sub = aligned.filter(d => d.confidence >= b.min && d.confidence <= b.max);
        const wins = sub.filter(d => d.outcome === 'WIN').length;
        const wr = sub.length > 0 ? (wins / sub.length) * 100 : 0;
        const avgC = sub.length > 0 ? sub.reduce((s, d) => s + d.confidence, 0) / sub.length : 0;
        return {
          bucket: b.label,
          count: sub.length,
          winRate: Number(wr.toFixed(1)),
          avgConfidence: Number(avgC.toFixed(1)),
          calibrationGap: Number((avgC - wr).toFixed(1)),
          netPnl: Number(sub.reduce((s, d) => s + d.pnl, 0).toFixed(2))
        };
      });

      // Regime breakdown
      const regMap = new Map<string, AgentDecisionRecord[]>();
      for (const d of aligned) {
        if (!regMap.has(d.regime)) regMap.set(d.regime, []);
        regMap.get(d.regime)!.push(d);
      }
      const byRegime: RegimePerfRow[] = [...regMap.entries()].map(([regime, list]) => {
        const wins = list.filter(d => d.outcome === 'WIN').length;
        return {
          regime,
          decisions: list.length,
          wins,
          accuracy: list.length > 0 ? Number(((wins / list.length) * 100).toFixed(1)) : 0,
          netPnl: Number(list.reduce((s, d) => s + d.pnl, 0).toFixed(2)),
          avgR: list.length > 0 ? Number((list.reduce((s, d) => s + d.rMultiple, 0) / list.length).toFixed(2)) : 0
        };
      });

      // Top mistakes
      const mMap = new Map<MistakeClassification, number>();
      for (const d of incorrect) {
        if (d.mistakeClass !== 'NONE') {
          mMap.set(d.mistakeClass, (mMap.get(d.mistakeClass) || 0) + 1);
        }
      }
      const topMistakes = [...mMap.entries()]
        .map(([mistake, count]) => ({ mistake, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 4);

      // Successful patterns
      const pMap = new Map<string, { count: number; pnl: number }>();
      for (const d of correct) {
        if (!d.patternTag) continue;
        const cur = pMap.get(d.patternTag) || { count: 0, pnl: 0 };
        cur.count += 1;
        cur.pnl += d.pnl;
        pMap.set(d.patternTag, cur);
      }
      const successfulPatterns = [...pMap.entries()]
        .map(([pattern, st]) => ({ pattern, count: st.count, avgPnl: Number((st.pnl / st.count).toFixed(2)) }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 4);

      // Intelligence Score (0-100): emphasizes expectancy/R-multiple & calibration, not win rate alone
      const rComponent = Math.max(-25, Math.min(35, avgRMultiple * 18));
      const accComponent = aligned.length >= 3 ? Math.max(0, Math.min(35, directionalAccuracy * 0.45)) : 20;
      const calGap = calibration.reduce((s, c) => s + (c.count > 0 ? Math.abs(c.calibrationGap) : 0), 0) / 3;
      const calPenalty = Math.min(15, calGap * 0.25);
      const intelligenceScore = Math.max(20, Math.min(98, Math.round(45 + rComponent + accComponent * 0.5 - calPenalty)));

      profiles.push({
        agent,
        intelligenceScore,
        totalDecisions: all.length,
        alignedDecisions: aligned.length,
        correctPredictions: correct.length,
        incorrectPredictions: incorrect.length,
        directionalAccuracy,
        netPnlContribution,
        avgRMultiple,
        rolling: { w20, w50, w100, w200 },
        calibration,
        byRegime,
        recentVsLongTermDelta: w20 ? Number((w20.directionalAccuracy - directionalAccuracy).toFixed(1)) : 0,
        topMistakes,
        successfulPatterns,
        improvementHistory: this.state.agentNotes[agent] || []
      });
    }

    return profiles;
  }
}
