import { Candle, CouncilAgentVote, StrategySettings, TradeRecord } from '../types';
import {
  AgentMemoryStore,
  AgentPerformanceProfile,
  LearningExperimentRecord,
  ModelVersionRecord,
  PersistedLearningState
} from './agentMemory';
import { ChampionChallengerOptimizer } from './optimizer';
import { PostTradeAnalyzer } from './postTradeAnalyzer';

export interface LearningCenterPayload {
  totalTradesObserved: number;
  loopStage: string;
  agentProfiles: AgentPerformanceProfile[];
  recentMistakes: PersistedLearningState['recentMistakes'];
  discoveredPatterns: PersistedLearningState['discoveredPatterns'];
  champion: ModelVersionRecord;
  latestChallenger: ModelVersionRecord | null;
  modelVersions: ModelVersionRecord[];
  experiments: LearningExperimentRecord[];
  auditLog: PersistedLearningState['auditLog'];
  schedule: {
    nextReview20: number;
    nextDeepAnalysis50: number;
    nextOptimization100: number;
    nextWalkForward200: number;
  };
}

/**
 * Coordinates the Continuous Learning Loop:
 * OBSERVE -> ANALYZE -> EVALUATE -> LEARN -> TEST -> VALIDATE -> DEPLOY (manual approval gated).
 */
export class ContinuousLearningCoordinator {
  private memory: AgentMemoryStore;

  constructor(stateDir?: string, initialSettings: Partial<StrategySettings> = {}) {
    this.memory = new AgentMemoryStore(stateDir, initialSettings);
  }

  onTradeClosed(
    trade: TradeRecord,
    votes: CouncilAgentVote[],
    volatilityState = 'NORMAL',
    historicalCandles?: Candle[],
    currentSettings?: StrategySettings
  ) {
    const analysis = PostTradeAnalyzer.analyzeAndRecord(this.memory, trade, votes, volatilityState);
    const st = this.memory.getState();
    const count = st.totalTradesObserved;

    // Automated Learning Schedule (evaluation triggers, never auto-mutates production risk)
    if (count > 0 && count % 20 === 0 && count !== st.lastReviewAtTrade) {
      st.lastReviewAtTrade = count;
      const profiles = this.memory.computeAgentProfiles();
      const top = [...profiles].sort((a, b) => b.intelligenceScore - a.intelligenceScore)[0];
      this.memory.appendAudit('SCHEDULE_20', `20-Trade Review @ #${count}: Top Agent ${top?.agent} (Score ${top?.intelligenceScore})`);
    }

    if (count > 0 && count % 50 === 0 && count !== st.lastDeepAnalysisAtTrade) {
      st.lastDeepAnalysisAtTrade = count;
      const mistakes = st.recentMistakes.slice(0, 20);
      const counts = new Map<string, number>();
      for (const m of mistakes) counts.set(m.mistakeClass, (counts.get(m.mistakeClass) || 0) + 1);
      const topMistake = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      this.memory.appendAudit(
        'SCHEDULE_50',
        `50-Trade Deep Error Analysis @ #${count}: Top issue ${topMistake ? `${topMistake[0]} (${topMistake[1]}x)` : 'None'}`
      );
    }

    if (count > 0 && count % 100 === 0 && count !== st.lastOptimizationAtTrade && historicalCandles && currentSettings) {
      st.lastOptimizationAtTrade = count;
      ChampionChallengerOptimizer.runExperiment(this.memory, historicalCandles, trade.symbol || 'ASSET', currentSettings, 'EVERY_100');
    }

    if (count > 0 && count % 200 === 0 && count !== st.lastWalkForwardAtTrade && historicalCandles && currentSettings) {
      st.lastWalkForwardAtTrade = count;
      ChampionChallengerOptimizer.runExperiment(this.memory, historicalCandles, trade.symbol || 'ASSET', currentSettings, 'EVERY_200');
    }

    this.memory.save();
    return analysis;
  }

  runExperiment(candles: Candle[], symbol: string, baseSettings: StrategySettings, trigger: LearningExperimentRecord['trigger'] = 'MANUAL') {
    return ChampionChallengerOptimizer.runExperiment(this.memory, candles, symbol, baseSettings, trigger);
  }

  approveChallenger(versionId: string): { ok: boolean; champion: ModelVersionRecord; appliedSettings?: Partial<StrategySettings>; message: string } {
    const st = this.memory.getState();
    const target = st.modelVersions.find(v => v.versionId === versionId);
    if (!target) {
      return { ok: false, champion: this.memory.getChampion(), message: `Version ${versionId} not found` };
    }
    const prevChamp = this.memory.getChampion();
    if (prevChamp && prevChamp.versionId !== target.versionId) {
      prevChamp.status = 'ARCHIVED';
    }
    target.status = 'CHAMPION';
    st.championVersionId = target.versionId;

    const exp = st.experiments.find(e => e.challengerVersionId === versionId);
    if (exp) {
      exp.promoted = true;
      exp.approvedBy = 'MANUAL';
    }

    this.memory.appendAudit('DEPLOY_CHAMPION', `Manually approved & promoted ${target.versionId} (${target.label})`);
    return {
      ok: true,
      champion: target,
      appliedSettings: target.settings,
      message: `Promoted ${target.versionId} to Production Champion`
    };
  }

  rollbackToVersion(versionId: string): { ok: boolean; champion: ModelVersionRecord; appliedSettings?: Partial<StrategySettings>; message: string } {
    const st = this.memory.getState();
    const target = st.modelVersions.find(v => v.versionId === versionId);
    if (!target) {
      return { ok: false, champion: this.memory.getChampion(), message: `Version ${versionId} not found` };
    }
    const prevChamp = this.memory.getChampion();
    if (prevChamp && prevChamp.versionId !== target.versionId) {
      prevChamp.status = 'ROLLED_BACK';
    }
    target.status = 'CHAMPION';
    st.championVersionId = target.versionId;
    this.memory.appendAudit('ROLLBACK', `Rolled back Champion to ${target.versionId} (${target.label})`);
    return {
      ok: true,
      champion: target,
      appliedSettings: target.settings,
      message: `Rolled back to ${target.versionId}`
    };
  }

  getLearningCenterState(): LearningCenterPayload {
    const st = this.memory.getState();
    const n = st.totalTradesObserved;
    const nextIn = (step: number) => step - (n % step);
    const latestChallenger = st.modelVersions.find(v => v.status === 'CHALLENGER') || null;

    return {
      totalTradesObserved: n,
      loopStage: st.experiments.length > 0 ? 'VALIDATE & DEPLOY (GATED)' : n > 0 ? 'OBSERVE -> ANALYZE -> LEARN' : 'OBSERVING',
      agentProfiles: this.memory.computeAgentProfiles(),
      recentMistakes: st.recentMistakes.slice(0, 15),
      discoveredPatterns: st.discoveredPatterns.slice(0, 15),
      champion: this.memory.getChampion(),
      latestChallenger,
      modelVersions: st.modelVersions,
      experiments: st.experiments.slice(0, 15),
      auditLog: st.auditLog.slice(0, 25),
      schedule: {
        nextReview20: nextIn(20),
        nextDeepAnalysis50: nextIn(50),
        nextOptimization100: nextIn(100),
        nextWalkForward200: nextIn(200)
      }
    };
  }
}
