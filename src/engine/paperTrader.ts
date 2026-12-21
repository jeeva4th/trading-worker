import path from 'path';
import { ExchangeConnector } from '../connectors/exchange';
import { isIndianMarketSymbol } from '../connectors/indianMarket';
import { OrderFlowConnector, OrderFlowSnapshot } from '../connectors/orderFlowConnector';
import { TechnicalIndicators } from '../indicators';
import { createStrategy, sharedStrategyQuarantine } from '../strategies';
import {
  Candle,
  DEFAULT_STRATEGY_SETTINGS,
  OrderRecord,
  Position,
  RejectedSetupRecord,
  RiskStateSnapshot,
  StrategyId,
  StrategySettings,
  TradeRecord,
  TradeSignal
} from '../types';
import { normalizeSymbolPair } from '../utils/tradingviewParser';
import { appendJsonl, readJsonWithBackup, StructuredLogger, writeJsonAtomic } from '../utils/logger';
import { escapeTelegramHtml, TelegramNotifier } from '../notifications/telegram';
import {
  formatDailyTradingReportHtml,
  formatSystemAlertHtml,
  formatTradeClosedHtml,
  formatTradeOpenedHtml
} from '../notifications/telegramTemplates';
import { DexRiskScorer } from '../dex';
import { TradeIndicationEngine } from '../intelligence/tradeIndicationEngine';
import { EconomicNewsEngine, MacroIntelBridge, MacroNewsSnapshot } from '../news';
import { RiskConfig, RiskManager, RiskProfileName } from './riskManager';
import { resolveSymbolCostRates } from './costModel';
import { ExecutionEngine } from './executionEngine';
import { IncrementalPortfolioEngine } from './portfolioEngine';
import { runStrategyArena } from './strategyArena';
import { globalPerfMonitor } from '../monitoring/perfMonitor';
import { extractSetupFeatures, SetupDatasetLogger } from './setupDatasetLogger';
import { MlEntryPrediction, sharedMlEntryGate } from '../intelligence/mlEntryGate';
import { CouncilDecision, HtfBiasVetoEngine, MultiAgentTradingCouncil } from '../agents/tradingCouncil';
import { SuperBrainBridge } from '../intelligence/superBrainBridge';
import { TradeIntelligenceEngine } from '../analytics/tradeIntelligence';
import { ContinuousLearningCoordinator } from '../learning/learningCoordinator';
import { getMarketSessionStatus, MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { ConfluenceEntryEngine, MtfContext } from './confluenceEngine';
import { runBullBearDebate } from '../agents/bullBearDebate';
import { gradeCandidate, retestZoneFromDiagnostics, sessionLabelFor } from './gradeGate';
import {
  createPendingLimitOrder,
  entryModeForGrade,
  evaluatePendingOrder,
  PendingLimitOrder,
  planRetestEntry
} from './retestEntry';
import { ExpectancyTracker, TradeGrade, TradeTag } from './expectancyTracker';
import { validateNoAverageLoser, validateStopChange } from './exitAutopsy';

export interface WorkerLog {
  timestamp: number;
  level: 'INFO' | 'SIGNAL' | 'TRADE' | 'RISK' | 'WARN' | 'ERROR';
  message: string;
}

export const DEFAULT_WATCHLIST = [
  'XAU/USD',
  'BTC/USDT',
  'ETH/USDT',
  'SOL/USDT',
  'BNB/USDT',
  'XRP/USDT'
];

export const DEFAULT_SCAN_TIMEFRAMES = ['15m', '1h', '4h', '1d'] as const;

export interface PendingHitlProposal {
  proposalId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  timeframe: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  atr: number;
  convictionScore: number;
  macroCatalyst: string;
  debateSummary: string;
  reason: string;
  regime: string;
  convictionMultiplier?: number;
  idempotencyKey?: string;
  createdAtMs: number;
  expiresAtMs: number;
  status: 'PENDING' | 'EXECUTED_FULL' | 'EXECUTED_HALF' | 'SKIPPED' | 'EXPIRED';
}

export interface ArmedRetestOrder {
  id: string;
  symbol: string;
  timeframe: string;
  strategyId: StrategyId;
  order: PendingLimitOrder;
  atr: number;
  grade: TradeGrade;
  setupScore: number;
  regime: string;
  reason: string;
  placedAt: number;
  lastBarTimestamp: number;
  barSequence: number;
  bucketTag?: TradeTag;
}

export interface PaperWorkerState {
  running: boolean;
  paused?: boolean;
  pauseUntil?: number | null;
  approvalMode?: boolean;
  shadowMode?: boolean;
  dryRun?: boolean;
  disabledInstruments?: string[];
  pendingProposals?: PendingHitlProposal[];
  armedRetestOrders?: ArmedRetestOrder[];
  lastMlGateDecision?: MlEntryPrediction | null;
  autoRotateMarkets: boolean;
  newsTradingEnabled: boolean;
  autoSelectStrategy?: boolean;
  maxConcurrentPositions: number;
  targetEquity: number;
  watchlist: string[];
  symbol: string;
  timeframe: string;
  strategyId: StrategyId;
  strategyName: string;
  settings: StrategySettings;
  initialBalance: number;
  cashBalance: number;
  lastPrice: number;
  equity: number;
  realizedPnl: number;
  winRate: number;
  maxDailyLossPercent: number;
  circuitBreakerTriggered: boolean;
  riskState?: RiskStateSnapshot;
  riskConfig?: RiskConfig;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  position: Position | null;
  positions: Position[];
  priceBySymbol: Record<string, number>;
  lastMacroNews?: {
    overallRegime: string;
    gold: number;
    crypto: number;
    india: number;
    updatedAt: number;
  };
  lastMarketRegime?: MarketRegimeReport | null;
  lastCouncilDecision?: CouncilDecision | null;
  trades: TradeRecord[];
  orders?: OrderRecord[];
  rejectedSetups?: RejectedSetupRecord[];
  lastSignal: TradeSignal | null;
  lastTickAt: number | null;
  pollIntervalMs: number;
  logs: WorkerLog[];
}

function getHigherTimeframe(tf: string): string {
  switch (tf) {
    case '1m':
    case '3m':
    case '5m':
      return '15m';
    case '15m':
    case '30m':
      return '1h';
    case '1h':
      return '4h';
    case '4h':
      return '1d';
    default:
      return '1d';
  }
}

export class PaperTrader {
  private exchange: ExchangeConnector;
  private orderFlow = new OrderFlowConnector(6000);
  private state: PaperWorkerState;
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private stateMutex: Promise<void> = Promise.resolve();
  private stateDir: string;
  private stateFilePath: string;
  private journalPath: string;
  private dexRiskScorer = new DexRiskScorer();
  private shouldResumeOnBoot = true;
  private lastPortfolioScanAt = 0;
  private lastArenaSelectAt = new Map<string, number>();
  private riskManager: RiskManager;
  private executionEngine: ExecutionEngine;
  private logger: StructuredLogger;
  private tradeIntelligence: TradeIntelligenceEngine;
  private learningCoordinator: ContinuousLearningCoordinator;
  private portfolioEngine = new IncrementalPortfolioEngine();
  private lastDiskSaveAt = 0;
  private readonly bootedAt = Date.now();
  private lastHeartbeatAt = 0;
  private lastHourlyExperimentAt = 0;
  private macroIntelBridge: MacroIntelBridge;
  private superBrainBridge: SuperBrainBridge;
  private htfBiasEngine = new HtfBiasVetoEngine();
  private setupDatasetLogger: SetupDatasetLogger;
  private expectancyTracker: ExpectancyTracker;
  private lastPositionBarTs = new Map<string, number>();
  private lastMacroShadowLogAt = new Map<string, number>();
  private tgOutboundQueuePath: string;

  constructor(
    exchangeId = 'binance',
    stateDir = path.join(process.cwd(), 'data'),
    private notifier?: TelegramNotifier,
    private newsEngine: EconomicNewsEngine = new EconomicNewsEngine()
  ) {
    this.exchange = new ExchangeConnector(exchangeId);
    this.stateDir = stateDir;
    this.stateFilePath = path.join(stateDir, 'paper_state.json');
    this.journalPath = path.join(stateDir, 'trade_journal.jsonl');
    this.logger = new StructuredLogger('PaperTrader', stateDir);
    this.setupDatasetLogger = new SetupDatasetLogger(stateDir);
    this.expectancyTracker = new ExpectancyTracker(path.join(stateDir, 'expectancy.json'));
    this.executionEngine = new ExecutionEngine(60_000);
    this.tradeIntelligence = new TradeIntelligenceEngine(stateDir);
    this.macroIntelBridge = new MacroIntelBridge(stateDir);
    this.superBrainBridge = new SuperBrainBridge(stateDir);
    this.tgOutboundQueuePath = path.join(stateDir, 'tg_outbound_queue.jsonl');

    const defaultState = this.createDefaultState('XAU/USD', '5m', 'multi_agent_council', 10000, 8000);
    const loaded = this.loadState();
    this.state = loaded
      ? {
          ...defaultState,
          ...loaded,
          settings: { ...DEFAULT_STRATEGY_SETTINGS, ...(loaded.settings || {}) }
        }
      : defaultState;
    this.learningCoordinator = new ContinuousLearningCoordinator(stateDir, this.state.settings);

    if (!Number.isFinite(this.state.initialBalance) || this.state.initialBalance <= 0) {
      this.state.initialBalance = defaultState.initialBalance;
    }
    if (!Number.isFinite(this.state.cashBalance)) {
      this.state.cashBalance = this.state.initialBalance;
    }
    if (!Number.isFinite(this.state.equity)) {
      this.state.equity = this.state.cashBalance;
    }
    if (!Array.isArray(this.state.logs)) {
      this.state.logs = defaultState.logs;
    }

    if (this.state.autoRotateMarkets === undefined) this.state.autoRotateMarkets = true;
    if (this.state.newsTradingEnabled === undefined) this.state.newsTradingEnabled = true;
    if (!this.state.maxConcurrentPositions || this.state.maxConcurrentPositions < 1) {
      this.state.maxConcurrentPositions = this.state.settings.maxOpenPositions || 5;
    }
    if (!this.state.targetEquity || this.state.targetEquity < 1000) {
      this.state.targetEquity = 100000;
    }

    // A persisted watchlist is authoritative (including deliberately
    // empty): do NOT re-union/resurrect defaults on boot. Defaults apply
    // only when the field is missing entirely.
    this.state.watchlist = Array.isArray(this.state.watchlist)
      ? [...new Set(this.state.watchlist.filter(s => typeof s === 'string' && s.trim().length > 0))]
      : [...DEFAULT_WATCHLIST];

    if (!Array.isArray(this.state.positions)) {
      this.state.positions = this.state.position ? [{ ...this.state.position, side: this.state.position.side || 'LONG' }] : [];
    }
    if (!this.state.priceBySymbol) {
      this.state.priceBySymbol = {};
    }
    if (!Array.isArray(this.state.orders)) {
      this.state.orders = [];
    }
    if (!Array.isArray(this.state.rejectedSetups)) {
      this.state.rejectedSetups = [];
    }
    if (Array.isArray(this.state.trades)) {
      this.state.trades = this.state.trades.map(t => ({
        ...t,
        symbol: t.symbol || this.state.symbol || 'XAU/USD',
        type: t.type || 'LONG'
      }));
    } else {
      this.state.trades = [];
    }
    this.syncPrimaryPosition();

    if (this.state.realizedPnl === undefined) this.state.realizedPnl = 0;
    if (this.state.winRate === undefined) this.state.winRate = 0;
    if (this.state.maxDailyLossPercent === undefined) {
      this.state.maxDailyLossPercent = this.state.settings.maxDailyLossPercent ?? 2.0;
    }
    if (this.state.circuitBreakerTriggered === undefined) this.state.circuitBreakerTriggered = false;
    if (this.state.autoSelectStrategy === undefined) this.state.autoSelectStrategy = false;
    if (this.state.paused === undefined) this.state.paused = false;
    if (this.state.pauseUntil === undefined) this.state.pauseUntil = null;
    if (this.state.approvalMode === undefined) {
      this.state.approvalMode = String(process.env.DEFAULT_APPROVAL_MODE || '').toLowerCase() === 'true';
    }
    if (this.state.shadowMode === undefined) {
      this.state.shadowMode = this.macroIntelBridge.isShadowMode();
    }
    if (!Array.isArray(this.state.disabledInstruments)) {
      this.state.disabledInstruments = [];
    }
    if (!Array.isArray(this.state.pendingProposals)) {
      this.state.pendingProposals = [];
    }

    const riskCfg: Partial<RiskConfig> = {
      riskPerTradePercent: this.state.settings.riskPerTradePercent ?? 0.5,
      maxDailyLossPercent: this.state.maxDailyLossPercent ?? this.state.settings.maxDailyLossPercent ?? 2.0,
      maxDailyTrades: this.state.settings.maxDailyTrades ?? 12,
      maxConsecutiveLosses: this.state.settings.maxConsecutiveLosses ?? 3,
      dailyProfitTargetPercent: this.state.settings.dailyProfitTargetPercent ?? 6.0,
      maxOpenPositions: this.state.maxConcurrentPositions,
      lossCooldownMinutes: this.state.settings.lossCooldownMinutes ?? 30,
      minRiskRewardRatio: this.state.settings.minRiskRewardRatio ?? 2.0,
      maxPortfolioHeatPercent: this.state.settings.maxPortfolioHeatPercent ?? 3.0,
      maxPositionAllocationPercent: this.state.maxConcurrentPositions >= 8 ? 10.0 : 25.0,
      ...(this.state.riskConfig || {})
    };
    this.riskManager = new RiskManager(
      riskCfg,
      this.state.equity || this.state.initialBalance,
      this.state.riskState
    );
    this.recomputeEquity(this.state.lastPrice);
    this.shouldResumeOnBoot = loaded ? loaded.running !== false : true;
    this.state.running = false;
  }

  private createDefaultState(
    symbol: string,
    timeframe: string,
    strategyId: StrategyId,
    initialBalance: number,
    pollIntervalMs: number
  ): PaperWorkerState {
    const strategy = createStrategy(strategyId);
    return {
      running: false,
      paused: false,
      pauseUntil: null,
      approvalMode: String(process.env.DEFAULT_APPROVAL_MODE || '').toLowerCase() === 'true',
      shadowMode: true,
      dryRun: true,
      disabledInstruments: [],
      pendingProposals: [],
      autoRotateMarkets: true,
      newsTradingEnabled: true,
      maxConcurrentPositions: 5,
      targetEquity: 100000,
      watchlist: [...DEFAULT_WATCHLIST],
      symbol,
      timeframe,
      strategyId,
      strategyName: strategy.name,
      settings: { ...DEFAULT_STRATEGY_SETTINGS },
      initialBalance,
      cashBalance: initialBalance,
      lastPrice: 0,
      equity: initialBalance,
      realizedPnl: 0,
      winRate: 0,
      maxDailyLossPercent: DEFAULT_STRATEGY_SETTINGS.maxDailyLossPercent ?? 2.0,
      circuitBreakerTriggered: false,
      unrealizedPnl: 0,
      unrealizedPnlPercent: 0,
      position: null,
      positions: [],
      priceBySymbol: {},
      trades: [],
      orders: [],
      rejectedSetups: [],
      lastSignal: null,
      lastTickAt: null,
      pollIntervalMs,
      logs: [
        {
          timestamp: Date.now(),
          level: 'INFO',
          message: `Multi-Asset Paper Portfolio initialized (${DEFAULT_WATCHLIST.length} assets, $${initialBalance.toLocaleString()} virtual capital).`
        }
      ]
    };
  }

  private async runWithLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.stateMutex;
    this.stateMutex = new Promise<void>(resolve => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private syncPrimaryPosition(): void {
    const match = this.state.positions.find(p => p.symbol === this.state.symbol);
    this.state.position = match || this.state.positions[0] || null;
  }

  private loadState(): PaperWorkerState | null {
    return readJsonWithBackup<PaperWorkerState>(this.stateFilePath);
  }

  reloadFromDisk(): PaperWorkerState {
    const loaded = this.loadState();
    if (!loaded) return this.getState();

    const wasRunning = this.state.running;
    const defaultState = this.createDefaultState('XAU/USD', '5m', 'multi_agent_council', 10000, 8000);
    this.state = {
      ...defaultState,
      ...loaded,
      running: wasRunning,
      settings: { ...DEFAULT_STRATEGY_SETTINGS, ...(loaded.settings || {}) }
    };
    if (!Array.isArray(this.state.positions)) this.state.positions = [];
    if (!Array.isArray(this.state.trades)) this.state.trades = [];
    if (!Array.isArray(this.state.orders)) this.state.orders = [];
    if (!Array.isArray(this.state.rejectedSetups)) this.state.rejectedSetups = [];
    if (!Array.isArray(this.state.logs)) this.state.logs = defaultState.logs;
    if (!this.state.priceBySymbol) this.state.priceBySymbol = {};
    this.syncPrimaryPosition();
    this.riskManager = new RiskManager(
      {
        riskPerTradePercent: this.state.settings.riskPerTradePercent ?? 0.5,
        maxDailyLossPercent: this.state.maxDailyLossPercent ?? this.state.settings.maxDailyLossPercent ?? 2.0,
        maxDailyTrades: this.state.settings.maxDailyTrades ?? 12,
        maxConsecutiveLosses: this.state.settings.maxConsecutiveLosses ?? 3,
        dailyProfitTargetPercent: this.state.settings.dailyProfitTargetPercent ?? 6.0,
        maxOpenPositions: this.state.maxConcurrentPositions,
        lossCooldownMinutes: this.state.settings.lossCooldownMinutes ?? 30,
        minRiskRewardRatio: this.state.settings.minRiskRewardRatio ?? 2.0,
        maxPortfolioHeatPercent: this.state.settings.maxPortfolioHeatPercent ?? 3.0,
        ...(this.state.riskConfig || {})
      },
      this.state.equity || this.state.initialBalance,
      this.state.riskState
    );
    this.recomputeEquity(this.state.lastPrice);
    this.appendLog('INFO', 'Restored portfolio state from synced Device Database.');
    return this.getState();
  }

  private saveState(force = true): void {
    const now = Date.now();
    if (!force && now - this.lastDiskSaveAt < 4000) return;
    const t0 = performance.now();
    try {
      this.state.riskState = this.riskManager.getSnapshot(this.state.equity, this.state.positions);
      this.state.riskConfig = this.riskManager.getConfig();
      writeJsonAtomic(this.stateFilePath, this.state);
      this.lastDiskSaveAt = now;
    } catch (err: any) {
      this.logger.log('ERROR', `Atomic state persistence failed: ${err?.message || String(err)}`);
    } finally {
      globalPerfMonitor.record('dbPersistence', performance.now() - t0, 'PaperTrader.saveState');
    }
  }

  /**
   * O(1) incremental mark-price update for live ticks + periodic full reconciliation.
   */
  updateMarkPriceIncremental(symbol: string, markPrice: number): void {
    const t0 = performance.now();
    if (Number.isFinite(markPrice) && markPrice > 0) {
      this.state.priceBySymbol[symbol] = markPrice;
      if (symbol === this.state.symbol) this.state.lastPrice = markPrice;
      const snap = this.portfolioEngine.updateMarkPrice(symbol, markPrice);
      if (snap.openPositionCount === this.state.positions.length) {
        this.state.unrealizedPnl = snap.unrealizedPnl;
        this.state.unrealizedPnlPercent = snap.unrealizedPnlPercent;
        this.state.equity = snap.equity;
      } else {
        this.portfolioEngine.reconcile(this.state.cashBalance, this.state.positions, this.state.priceBySymbol);
      }
    }
    globalPerfMonitor.record('portfolioUpdate', performance.now() - t0, `IncrementalMark(${symbol})`);
  }

  private appendLog(level: WorkerLog['level'], message: string, meta?: Record<string, unknown>): void {
    this.state.logs.unshift({
      timestamp: Date.now(),
      level,
      message
    });
    if (this.state.logs.length > 150) {
      this.state.logs = this.state.logs.slice(0, 150);
    }
    this.logger.log(level, message, meta);
  }

  private recordOrder(order: OrderRecord): void {
    if (!this.state.orders) this.state.orders = [];
    this.state.orders.unshift(order);
    if (this.state.orders.length > 200) {
      this.state.orders = this.state.orders.slice(0, 200);
    }
    appendJsonl(this.journalPath, { kind: 'ORDER', ...order });
  }

  private recordRejection(rec: RejectedSetupRecord): void {
    if (!this.state.rejectedSetups) this.state.rejectedSetups = [];
    // Deduplicate consecutive identical rejections on same symbol within 60s
    const dup = this.state.rejectedSetups.find(
      r => r.symbol === rec.symbol && r.reasons[0] === rec.reasons[0] && rec.timestamp - r.timestamp < 60_000
    );
    if (dup) return;
    this.state.rejectedSetups.unshift(rec);
    if (this.state.rejectedSetups.length > 150) {
      this.state.rejectedSetups = this.state.rejectedSetups.slice(0, 150);
    }
    appendJsonl(this.journalPath, { kind: 'REJECTION', ...rec });
  }

  async sendDailyTelegramReport(): Promise<{ ok: boolean; error?: string; skipped?: boolean }> {
    if (!this.notifier) return { ok: false, skipped: true };
    const { PerformanceAnalyticsEngine } = await import('../analytics/performanceEngine');
    const report = PerformanceAnalyticsEngine.analyze(this.state.trades || [], this.state.initialBalance || 10000);
    const riskSnap = this.riskManager.getSnapshot(this.state.equity, this.state.positions);
    const html = formatDailyTradingReportHtml({
      dateLabel: riskSnap.dayKey,
      startingEquity: riskSnap.dailyStartEquity,
      closingEquity: this.state.equity,
      report,
      learning: this.learningCoordinator.getLearningCenterState()
    });
    return this.notifier.sendFormattedHtml(html, `DAILY:${riskSnap.dayKey}`, 3600_000);
  }

  getTradeIntelligence() {
    return this.tradeIntelligence.analyze();
  }

  getLearningCenterState() {
    return this.learningCoordinator.getLearningCenterState();
  }

  runLearningExperiment(candles: Candle[], symbol: string) {
    return this.learningCoordinator.runHourlyFailureAuditAndExperiment(candles, symbol, this.state.trades, this.state.settings);
  }

  approveChallengerModel(versionId: string) {
    const res = this.learningCoordinator.approveChallenger(versionId);
    if (res.ok && res.appliedSettings) {
      this.state.settings = { ...this.state.settings, ...res.appliedSettings };
      this.saveState(false);
      this.appendLog('INFO', `Deployed Champion ${versionId}: ${res.message}`);
    }
    return res;
  }

  rollbackModelVersion(versionId: string) {
    const res = this.learningCoordinator.rollbackToVersion(versionId);
    if (res.ok && res.appliedSettings) {
      this.state.settings = { ...this.state.settings, ...res.appliedSettings };
      this.saveState(false);
      this.appendLog('WARN', `Rolled back Champion to ${versionId}: ${res.message}`);
    }
    return res;
  }

  setRiskProfile(profile: RiskProfileName) {
    const cfg = this.riskManager.setRiskProfile(profile);
    this.state.settings.riskPerTradePercent = cfg.riskPerTradePercent;
    this.state.settings.maxDailyLossPercent = cfg.maxDailyLossPercent;
    this.state.settings.maxPortfolioHeatPercent = cfg.maxPortfolioHeatPercent;
    this.state.settings.minRiskRewardRatio = cfg.minRiskRewardRatio;
    this.state.maxDailyLossPercent = cfg.maxDailyLossPercent;
    this.state.riskConfig = cfg;
    this.saveState();
    this.appendLog('RISK', `Risk Profile switched to ${profile} (${cfg.riskPerTradePercent}% risk/trade)`);
    return cfg;
  }

  getState(): PaperWorkerState {
    const riskSnap = this.riskManager.getSnapshot(this.state.equity, this.state.positions);
    return {
      ...this.state,
      riskState: riskSnap,
      riskConfig: this.riskManager.getConfig(),
      positions: [...this.state.positions],
      priceBySymbol: { ...this.state.priceBySymbol }
    };
  }

  getRiskSnapshot(): RiskStateSnapshot {
    return this.riskManager.getSnapshot(this.state.equity, this.state.positions);
  }

  getRiskConfig(): RiskConfig {
    return this.riskManager.getConfig();
  }

  updateRiskConfig(partial: Partial<RiskConfig>): RiskConfig {
    const updated = this.riskManager.updateConfig(partial);
    this.state.maxDailyLossPercent = updated.maxDailyLossPercent;
    this.state.maxConcurrentPositions = updated.maxOpenPositions;
    this.state.settings.riskPerTradePercent = updated.riskPerTradePercent;
    this.state.settings.maxDailyLossPercent = updated.maxDailyLossPercent;
    this.state.settings.maxDailyTrades = updated.maxDailyTrades;
    this.state.settings.maxConsecutiveLosses = updated.maxConsecutiveLosses;
    this.state.settings.dailyProfitTargetPercent = updated.dailyProfitTargetPercent;
    this.state.settings.maxOpenPositions = updated.maxOpenPositions;
    this.state.settings.lossCooldownMinutes = updated.lossCooldownMinutes;
    this.state.settings.minRiskRewardRatio = updated.minRiskRewardRatio;
    this.state.settings.maxPortfolioHeatPercent = updated.maxPortfolioHeatPercent;
    this.appendLog('RISK', `Risk parameters updated: ${updated.riskPerTradePercent}%/trade, Max Daily Loss ${updated.maxDailyLossPercent}%, Min R:R 1:${updated.minRiskRewardRatio}`);
    this.saveState();
    return updated;
  }

  getOrders(limit = 50): OrderRecord[] {
    return (this.state.orders || []).slice(0, limit);
  }

  getRejectedSetups(limit = 50): RejectedSetupRecord[] {
    return (this.state.rejectedSetups || []).slice(0, limit);
  }

  getAuditLogs(limit = 100) {
    return this.logger.getRecent(limit);
  }

  configure(options: {
    symbol?: string;
    timeframe?: string;
    strategyId?: StrategyId;
    pollIntervalMs?: number;
    autoRotateMarkets?: boolean;
    newsTradingEnabled?: boolean;
    autoSelectStrategy?: boolean;
    maxConcurrentPositions?: number;
    settings?: Partial<StrategySettings>;
    riskConfig?: Partial<RiskConfig>;
  }): PaperWorkerState {
    if (options.symbol) this.state.symbol = normalizeSymbolPair(options.symbol);
    if (options.timeframe) this.state.timeframe = options.timeframe;
    if (typeof options.autoRotateMarkets === 'boolean') {
      this.state.autoRotateMarkets = options.autoRotateMarkets;
    }
    if (typeof options.newsTradingEnabled === 'boolean') {
      this.state.newsTradingEnabled = options.newsTradingEnabled;
    }
    if (typeof options.autoSelectStrategy === 'boolean') {
      this.state.autoSelectStrategy = options.autoSelectStrategy;
    }
    if (options.maxConcurrentPositions && options.maxConcurrentPositions >= 1) {
      this.state.maxConcurrentPositions = Math.min(15, Math.max(1, Number(options.maxConcurrentPositions)));
      this.riskManager.updateConfig({
        maxOpenPositions: this.state.maxConcurrentPositions,
        ...(this.state.maxConcurrentPositions >= 8 ? { maxPositionAllocationPercent: 10.0 } : {})
      });
    }
    if (options.settings) {
      this.state.settings = { ...this.state.settings, ...options.settings };
      this.riskManager.updateConfig({
        riskPerTradePercent: this.state.settings.riskPerTradePercent,
        maxDailyLossPercent: this.state.settings.maxDailyLossPercent,
        maxDailyTrades: this.state.settings.maxDailyTrades,
        maxConsecutiveLosses: this.state.settings.maxConsecutiveLosses,
        dailyProfitTargetPercent: this.state.settings.dailyProfitTargetPercent,
        lossCooldownMinutes: this.state.settings.lossCooldownMinutes,
        minRiskRewardRatio: this.state.settings.minRiskRewardRatio,
        maxPortfolioHeatPercent: this.state.settings.maxPortfolioHeatPercent
      });
    }
    if (options.riskConfig) {
      this.updateRiskConfig(options.riskConfig);
    }
    if (options.strategyId) {
      this.state.strategyId = options.strategyId;
      this.state.strategyName = createStrategy(options.strategyId, this.state.settings).name;
    }
    if (options.pollIntervalMs && options.pollIntervalMs >= 3000) {
      this.state.pollIntervalMs = options.pollIntervalMs;
    }
    this.syncPrimaryPosition();
    this.appendLog(
      'INFO',
      `Worker configured: ${this.state.symbol} (${this.state.timeframe}) using ${this.state.strategyName} | Max Positions: ${this.state.maxConcurrentPositions}`
    );
    this.saveState();
    return this.getState();
  }

  reset(initialBalance = 100000): PaperWorkerState {
    const wasRunning = this.state.running;
    if (wasRunning) this.stop();
    this.state = this.createDefaultState(
      this.state.symbol,
      this.state.timeframe,
      this.state.strategyId,
      initialBalance,
      this.state.pollIntervalMs
    );
    this.riskManager = new RiskManager(
      {
        riskPerTradePercent: this.state.settings.riskPerTradePercent ?? 0.5,
        maxDailyLossPercent: this.state.settings.maxDailyLossPercent ?? 2.0,
        maxDailyTrades: this.state.settings.maxDailyTrades ?? 12,
        maxConsecutiveLosses: this.state.settings.maxConsecutiveLosses ?? 3,
        dailyProfitTargetPercent: this.state.settings.dailyProfitTargetPercent ?? 6.0,
        maxOpenPositions: this.state.maxConcurrentPositions,
        lossCooldownMinutes: this.state.settings.lossCooldownMinutes ?? 30,
        minRiskRewardRatio: this.state.settings.minRiskRewardRatio ?? 2.0,
        maxPortfolioHeatPercent: this.state.settings.maxPortfolioHeatPercent ?? 3.0,
        maxPositionAllocationPercent: this.state.maxConcurrentPositions >= 8 ? 10.0 : 25.0
      },
      initialBalance
    );
    this.saveState();
    return this.getState();
  }

  private emitTgPriorityEvent(
    priority: 'CRITICAL' | 'INFO',
    kind: string,
    title: string,
    bodyHtml: string,
    payload: Record<string, any> = {}
  ): void {
    try {
      appendJsonl(this.tgOutboundQueuePath, {
        id: `tgq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestampMs: Date.now(),
        priority,
        kind,
        title,
        bodyHtml,
        payload
      });
    } catch {
      // Never block execution on notification queueing
    }
  }

  pause(reason = 'Paused by operator'): PaperWorkerState {
    this.state.paused = true;
    this.state.pauseUntil = null;
    this.appendLog('WARN', `Trading PAUSED: ${reason}`);
    this.emitTgPriorityEvent('INFO', 'PAUSED', 'Trading Paused', `⏸️ ${escapeTelegramHtml(reason)}`);
    this.saveState();
    return this.getState();
  }

  pauseForMinutes(minutes: number, reason = 'Timed pause via Telegram'): PaperWorkerState {
    const mins = Math.max(1, Math.min(1440, Math.round(minutes)));
    this.state.paused = true;
    this.state.pauseUntil = Date.now() + mins * 60_000;
    this.appendLog('WARN', `Trading PAUSED for ${mins}m: ${reason}`);
    this.emitTgPriorityEvent('INFO', 'PAUSED', 'Timed Pause', `⏸️ Paused for <b>${mins} min</b>: ${escapeTelegramHtml(reason)}`);
    this.saveState();
    return this.getState();
  }

  resume(): PaperWorkerState {
    this.state.paused = false;
    this.state.pauseUntil = null;
    this.appendLog('INFO', 'Trading RESUMED by operator.');
    this.emitTgPriorityEvent('INFO', 'RESUMED', 'Trading Resumed', '▶️ New trade entries re-enabled.');
    this.saveState();
    return this.getState();
  }

  triggerEmergencyShutdown(reason = 'Emergency shutdown triggered'): PaperWorkerState {
    this.riskManager.triggerEmergencyShutdown(reason);
    this.state.circuitBreakerTriggered = true;
    this.state.paused = true;
    this.state.pauseUntil = null;
    this.appendLog('RISK', `🚨 EMERGENCY SHUTDOWN: ${reason}`);
    void this.notifier?.notifyTradeEvent('EMERGENCY SHUTDOWN', `🛑 Trading halted: <b>${reason}</b>`);
    this.emitTgPriorityEvent(
      'CRITICAL',
      'KILL_SWITCH',
      'EMERGENCY KILL SWITCH',
      `🚨 <b>EMERGENCY SHUTDOWN:</b> ${escapeTelegramHtml(reason)}`
    );
    this.saveState();
    return this.getState();
  }

  setApprovalMode(enabled: boolean): PaperWorkerState {
    this.state.approvalMode = Boolean(enabled);
    this.appendLog('INFO', `🛡️ HITL Trade Approval Mode set to ${this.state.approvalMode ? 'ASK_ME_FIRST (ON)' : 'AUTO (OFF)'}`);
    this.saveState();
    return this.getState();
  }

  setShadowMode(enabled: boolean): PaperWorkerState {
    this.state.shadowMode = Boolean(enabled);
    process.env.SHADOW_MODE = this.state.shadowMode ? 'true' : 'false';
    this.appendLog('INFO', `⚙️ Execution Macro Gate switched to ${this.state.shadowMode ? 'SHADOW / PAPER GUARD' : 'LIVE CAPITAL MODE'}`);
    this.saveState();
    return this.getState();
  }

  toggleInstrument(symbol: string, enabled?: boolean): PaperWorkerState {
    const norm = normalizeSymbolPair(symbol);
    const disabled = new Set(this.state.disabledInstruments || []);
    const currentlyDisabled = disabled.has(norm);
    const nextEnabled = enabled !== undefined ? enabled : currentlyDisabled;
    if (nextEnabled) {
      disabled.delete(norm);
    } else {
      disabled.add(norm);
    }
    this.state.disabledInstruments = Array.from(disabled);
    this.appendLog('INFO', `Instrument ${norm} ${nextEnabled ? 'ENABLED' : 'PAUSED'} via control filter`);
    this.saveState();
    return this.getState();
  }

  closePositionInteractive(
    symbol: string,
    ratio = 1.0,
    reason = 'Closed via Telegram Control'
  ): { ok: boolean; error?: string; state: PaperWorkerState } {
    const norm = normalizeSymbolPair(symbol);
    const pos = this.state.positions.find(p => p.symbol === norm) || (symbol === 'PRIMARY' ? this.state.positions[0] : undefined);
    if (!pos) {
      return { ok: false, error: `No open position found for ${norm}`, state: this.getState() };
    }
    const clampedRatio = Math.max(0.1, Math.min(1.0, Number(ratio || 1.0)));
    const mark = this.state.priceBySymbol[pos.symbol] || this.state.lastPrice || pos.entryPrice;
    this.closePositionBySymbol(pos.symbol, mark, reason, clampedRatio);
    this.saveState();
    return { ok: true, state: this.getState() };
  }

  closeAllPositions(reason = 'Close All Positions via Telegram Control'): { ok: boolean; closedCount: number; state: PaperWorkerState } {
    const syms = this.state.positions.map(p => p.symbol);
    let closedCount = 0;
    for (const sym of syms) {
      const res = this.closePositionInteractive(sym, 1.0, reason);
      if (res.ok) closedCount += 1;
    }
    return { ok: true, closedCount, state: this.getState() };
  }

  private async closePositionManualInternal(
    symbol: string,
    reason: string,
    persist: boolean
  ): Promise<{ ok: boolean; text: string; pnl?: number }> {
    const raw = typeof symbol === 'string' ? symbol.trim() : '';
    if (!raw || !/[A-Za-z0-9]/.test(raw)) {
      return { ok: false, text: 'No symbol provided. Usage: close <symbol> (e.g. close BTC/USDT).' };
    }
    const normalized = normalizeSymbolPair(raw);
    const pos = this.state.positions.find(p => p.symbol === normalized)
      || this.state.positions.find(p => normalizeSymbolPair(p.symbol) === normalized);
    if (!pos) {
      const open = this.state.positions.map(p => p.symbol);
      return {
        ok: false,
        text: `No open position for ${normalized}.` + (open.length ? ` Open: ${open.join(', ')}.` : ' No positions are open.')
      };
    }

    let mark: number | null = null;
    try {
      const fetched = await this.exchange.fetchFastPrice(pos.symbol);
      if (fetched !== null && Number.isFinite(fetched) && fetched > 0) mark = fetched;
    } catch { /* fall through to stale-price fallback below */ }

    let staleNote = '';
    if (mark === null) {
      const lastKnown = this.state.priceBySymbol[pos.symbol];
      if (Number.isFinite(lastKnown) && lastKnown > 0) {
        mark = lastKnown;
        staleNote = ` ⚠️ Stale price: live mark unavailable, closed at last known price ${mark} — PnL may differ from the real market.`;
      } else {
        mark = pos.entryPrice;
        staleNote = ` ⚠️ Stale price: live mark and last known price unavailable, closed at entry price ${mark} — PnL is approximate (costs only).`;
      }
    } else {
      this.state.priceBySymbol[pos.symbol] = mark;
      if (pos.symbol === this.state.symbol) this.state.lastPrice = mark;
    }

    const tradesBefore = this.state.trades.length;
    const side = pos.side || 'LONG';
    this.closePositionBySymbol(pos.symbol, mark, reason, 1);
    this.syncPrimaryPosition();
    if (persist) this.saveState();

    const stillOpen = this.state.positions.some(p => p.symbol === pos.symbol);
    if (stillOpen) {
      return { ok: false, text: `Close rejected for ${side} ${pos.symbol} @ ${mark} — position is still open.${staleNote}` };
    }
    const trade = this.state.trades.length > tradesBefore ? this.state.trades[0] : undefined;
    if (trade && trade.symbol === pos.symbol) {
      const pnlText = `${trade.pnl >= 0 ? '+' : '-'}$${Math.abs(trade.pnl).toFixed(2)} (${trade.pnlPercent.toFixed(2)}%${trade.rMultiple !== undefined ? `, ${trade.rMultiple}R` : ''})`;
      return {
        ok: true,
        pnl: trade.pnl,
        text: `Closed ${side} ${pos.symbol} @ ${trade.exitPrice} | PnL: ${pnlText} — ${reason}.${staleNote}`
      };
    }
    return { ok: true, text: `Closed ${side} ${pos.symbol} @ ${mark} — ${reason}.${staleNote}` };
  }

  async closePositionManual(
    symbol: string,
    reason = 'Manual close via Telegram'
  ): Promise<{ ok: boolean; text: string }> {
    return this.runWithLock(async () => {
      const { ok, text } = await this.closePositionManualInternal(symbol, reason, true);
      return { ok, text };
    });
  }

  async flattenAll(reason = 'Manual flatten via Telegram'): Promise<{ ok: boolean; text: string }> {
    return this.runWithLock(async () => {
      const symbols = this.state.positions.map(p => p.symbol);
      const pendingCount = (this.state.armedRetestOrders || []).length;
      if (symbols.length === 0 && pendingCount === 0) {
        return { ok: true, text: 'Flatten: no positions open and no pending limit orders to cancel.' };
      }
      const lines: string[] = [];
      let closed = 0;
      let totalPnl = 0;
      let allOk = true;
      for (const symbol of symbols) {
        const res = await this.closePositionManualInternal(symbol, reason, false);
        lines.push(res.text);
        if (res.ok) {
          closed += 1;
          totalPnl += res.pnl ?? 0;
        } else {
          allOk = false;
        }
      }
      const cancelled = this.cancelPendingLimitOrdersInternal('all');
      this.syncPrimaryPosition();
      this.saveState();
      const summary = `Flattened ${closed}/${symbols.length} position(s), cancelled ${cancelled.cancelled} pending limit order(s).`
        + (symbols.length ? ` Total PnL: ${totalPnl >= 0 ? '+' : '-'}$${Math.abs(totalPnl).toFixed(2)}.` : '');
      return { ok: allOk, text: [summary, ...lines].join('\n') };
    });
  }

  private cancelPendingLimitOrdersInternal(
    idOrAll?: string
  ): { ok: boolean; text: string; cancelled: number } {
    const pending = this.state.armedRetestOrders || [];
    const describe = (o: ArmedRetestOrder, i: number) =>
      `${i + 1}. ${o.order.plan.direction} ${o.symbol} grade ${o.grade} limit ${o.order.plan.limitPrice}`;
    const listText = pending.length ? pending.map(describe).join('\n') : '(none)';
    const raw = idOrAll === undefined || idOrAll === null ? '' : String(idOrAll).trim();

    let targets: ArmedRetestOrder[];
    if (raw === '' || raw.toLowerCase() === 'all') {
      if (pending.length === 0) {
        return { ok: true, text: 'No pending limit orders to cancel.', cancelled: 0 };
      }
      targets = [...pending];
    } else if (/^\d+$/.test(raw)) {
      const idx = Number(raw) - 1;
      if (idx < 0 || idx >= pending.length) {
        return { ok: false, text: `No pending limit order #${raw}. Pending:\n${listText}`, cancelled: 0 };
      }
      targets = [pending[idx]];
    } else {
      const match = pending.filter(o => o.id === raw || o.symbol === normalizeSymbolPair(raw));
      if (match.length === 0) {
        return { ok: false, text: `No pending limit order matching "${raw}". Pending:\n${listText}`, cancelled: 0 };
      }
      targets = match;
    }

    const cancelSet = new Set(targets);
    this.state.armedRetestOrders = pending.filter(o => !cancelSet.has(o));
    return {
      ok: true,
      text: `Cancelled ${targets.length} pending limit order(s).`,
      cancelled: targets.length
    };
  }

  cancelPendingLimitOrders(idOrAll?: string): { ok: boolean; text: string; cancelled: number } {
    const result = this.cancelPendingLimitOrdersInternal(idOrAll);
    if (result.cancelled > 0) {
      this.appendLog('INFO', `Operator cancelled ${result.cancelled} pending limit order(s)${idOrAll ? ` (${idOrAll})` : ''}.`);
      this.saveState();
    }
    return result;
  }

  updateWatchlist(
    action: 'add' | 'remove',
    symbol: string
  ): { ok: boolean; text: string; watchlist: string[] } {
    const current = [...new Set(
      (this.state.watchlist || [])
        .filter(s => typeof s === 'string' && /[A-Za-z0-9]/.test(s))
        .map(s => normalizeSymbolPair(s))
    )];
    const raw = typeof symbol === 'string' ? symbol.trim() : '';
    if (!raw || !/[A-Za-z0-9]/.test(raw)) {
      return { ok: false, text: `No symbol provided. Watchlist: ${current.join(', ') || '(empty)'}.`, watchlist: [...current] };
    }
    const normalized = normalizeSymbolPair(raw);

    if (action === 'add') {
      if (current.includes(normalized)) {
        return { ok: true, text: `${normalized} is already on the watchlist. Watchlist: ${current.join(', ')}.`, watchlist: [...current] };
      }
      if (current.length >= 20) {
        return { ok: false, text: `Watchlist is full (20 symbols max) — remove one before adding ${normalized}.`, watchlist: [...current] };
      }
      current.push(normalized);
      this.state.watchlist = current;
      this.appendLog('INFO', `Watchlist: added ${normalized} (${current.length} symbols).`);
      this.saveState();
      return { ok: true, text: `Added ${normalized} to watchlist. Watchlist: ${current.join(', ')}.`, watchlist: [...current] };
    }

    if (!current.includes(normalized)) {
      return { ok: false, text: `${normalized} is not on the watchlist. Watchlist: ${current.join(', ') || '(empty)'}.`, watchlist: [...current] };
    }
    const next = current.filter(s => s !== normalized);
    this.state.watchlist = next;
    this.appendLog('INFO', `Watchlist: removed ${normalized} (${next.length} symbols).`);
    this.saveState();
    return { ok: true, text: `Removed ${normalized} from watchlist. Watchlist: ${next.join(', ') || '(empty)'}.`, watchlist: [...next] };
  }

  applySettingsPatch(patch: Partial<StrategySettings>): { settings: StrategySettings } {
    const next: StrategySettings = { ...this.state.settings };
    const applied: string[] = [];
    const src = (patch || {}) as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined;

    const numField = (key: keyof StrategySettings, min: number, max: number, int = false) => {
      if (!has(key)) return;
      const n = Number(src[key]);
      if (!Number.isFinite(n)) return;
      const clamped = Math.min(max, Math.max(min, int ? Math.round(n) : n));
      (next as unknown as Record<string, unknown>)[key] = clamped;
      applied.push(`${key}=${clamped}`);
    };

    if (has('gradeMode') && ['a-and-aplus', 'aplus-only', 'off'].includes(String(src.gradeMode))) {
      next.gradeMode = String(src.gradeMode) as StrategySettings['gradeMode'];
      applied.push(`gradeMode=${next.gradeMode}`);
    }
    numField('riskPerTradePercent', 0.05, 2);
    numField('maxGradeTradesPerDay', 1, 12, true);
    if (has('useRetestEntries')) {
      next.useRetestEntries = String(src.useRetestEntries) !== 'false' && src.useRetestEntries !== false;
      applied.push(`useRetestEntries=${next.useRetestEntries}`);
    }
    numField('retestExpiryBars', 1, 48, true);
    numField('timeStopBars', 2, 200, true);
    numField('maxDailyTrades', 1, 50, true);
    numField('maxDailyLossPercent', 0.5, 10);
    numField('maxOpenPositions', 1, 5, true);
    numField('minRiskRewardRatio', 1.5, 10);
    numField('lossCooldownMinutes', 0, 1440);
    numField('maxConsecutiveLosses', 1, 10);
    numField('maxPortfolioHeatPercent', 0.5, 10);
    numField('minSetupConfidence', 25, 95);

    this.state.settings = next;

    const riskKeys = [
      'riskPerTradePercent', 'maxDailyLossPercent', 'maxDailyTrades',
      'maxConsecutiveLosses', 'lossCooldownMinutes', 'minRiskRewardRatio',
      'maxPortfolioHeatPercent', 'maxOpenPositions'
    ] as const;
    const riskPatch: Partial<RiskConfig> = {};
    for (const key of riskKeys) {
      if (has(key) && Number.isFinite(Number(src[key]))) {
        riskPatch[key] = next[key];
      }
    }
    if (Object.keys(riskPatch).length > 0) {
      const cfg = this.riskManager.updateConfig(riskPatch);
      for (const key of riskKeys) {
        if (key in riskPatch) next[key] = cfg[key];
      }
      this.state.riskConfig = cfg;
    }
    if (next.maxDailyLossPercent !== undefined) this.state.maxDailyLossPercent = next.maxDailyLossPercent;
    if (next.maxOpenPositions !== undefined) this.state.maxConcurrentPositions = next.maxOpenPositions;

    this.appendLog('RISK', applied.length
      ? `Settings patched by operator: ${applied.join(', ')}`
      : 'Settings patch received with no valid whitelisted fields; nothing changed.');
    this.saveState();
    return { settings: { ...next } };
  }

  getOpenShadows(limit = 10) {
    const recordedAtMs = (v: string | number) => (typeof v === 'number' ? v : Date.parse(String(v)) || 0);
    const open = this.expectancyTracker.getShadows()
      .filter(s => !s.outcome || s.outcome.status === 'OPEN')
      .sort((a, b) => recordedAtMs(b.recordedAt) - recordedAtMs(a.recordedAt));
    const capped = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 10;
    return open.slice(0, capped);
  }

  moveStopToBreakeven(symbol: string): { ok: boolean; stopLoss?: number; error?: string; state: PaperWorkerState } {
    const norm = normalizeSymbolPair(symbol);
    const pos = this.state.positions.find(p => p.symbol === norm) || this.state.positions[0];
    if (!pos) {
      return { ok: false, error: `No open position for ${norm}`, state: this.getState() };
    }
    pos.stopLoss = Number(pos.entryPrice);
    pos.manualTargetsLocked = true;
    this.syncPrimaryPosition();
    this.appendLog('TRADE', `🛡️ Moved ${pos.symbol} SL to breakeven @ ${pos.entryPrice.toFixed(2)}`);
    this.saveState();
    return { ok: true, stopLoss: pos.stopLoss, state: this.getState() };
  }

  trailStopLoss(symbol: string, trailPct = 0.5): { ok: boolean; stopLoss?: number; error?: string; state: PaperWorkerState } {
    const norm = normalizeSymbolPair(symbol);
    const pos = this.state.positions.find(p => p.symbol === norm) || this.state.positions[0];
    if (!pos) {
      return { ok: false, error: `No open position for ${norm}`, state: this.getState() };
    }
    const mark = this.state.priceBySymbol[pos.symbol] || this.state.lastPrice || pos.entryPrice;
    const pct = Math.max(0.05, Math.min(10, Number(trailPct || 0.5)));
    const side = pos.side || 'LONG';
    const candidateSl = side === 'LONG' ? mark * (1 - pct / 100) : mark * (1 + pct / 100);
    const curSl = pos.stopLoss;
    const nextSl =
      curSl === undefined
        ? candidateSl
        : side === 'LONG'
          ? Math.max(curSl, candidateSl)
          : Math.min(curSl, candidateSl);
    pos.stopLoss = Number(nextSl.toFixed(4));
    this.state.settings.useTrailingStop = true;
    pos.manualTargetsLocked = false;
    this.syncPrimaryPosition();
    this.appendLog('TRADE', `📈 Trailed ${pos.symbol} SL to ${pos.stopLoss}`);
    this.saveState();
    return { ok: true, stopLoss: pos.stopLoss, state: this.getState() };
  }

  private expireStaleProposals(): void {
    const list = this.state.pendingProposals || [];
    const now = Date.now();
    let changed = false;
    for (const p of list) {
      if (p.status === 'PENDING' && now > p.expiresAtMs) {
        p.status = 'EXPIRED';
        changed = true;
      }
    }
    if (list.length > 40) {
      this.state.pendingProposals = list.slice(0, 40);
      changed = true;
    }
    if (changed) this.saveState(false);
  }

  getPendingHitlProposals(): PendingHitlProposal[] {
    this.expireStaleProposals();
    return (this.state.pendingProposals || []).filter(p => p.status === 'PENDING');
  }

  private queueHitlProposal(params: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    timeframe: string;
    entryPrice: number;
    stopLoss?: number;
    takeProfit?: number;
    atr: number;
    convictionScore: number;
    reason: string;
    regime: string;
    convictionMultiplier?: number;
    idempotencyKey?: string;
  }): PendingHitlProposal {
    this.expireStaleProposals();
    const list = this.state.pendingProposals || [];
    const existing = list.find(
      p => p.status === 'PENDING' && p.symbol === params.symbol && p.side === params.side
    );
    if (existing) return existing;

    const timeoutMs = Math.max(30, Number(process.env.HITL_APPROVAL_TIMEOUT_SEC || 90)) * 1000;
    const sl = params.stopLoss ?? (params.side === 'LONG' ? params.entryPrice - params.atr * 1.5 : params.entryPrice + params.atr * 1.5);
    const tp = params.takeProfit ?? (params.side === 'LONG' ? params.entryPrice + params.atr * 3.0 : params.entryPrice - params.atr * 3.0);

    const macro = this.macroIntelBridge.getCachedReport();
    const macroImpact = macro?.asset_impacts?.[params.symbol];
    const debate = macro?.debates?.[params.symbol];
    const proposal: PendingHitlProposal = {
      proposalId: `hitl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: params.symbol,
      side: params.side,
      timeframe: params.timeframe,
      entryPrice: params.entryPrice,
      stopLoss: sl,
      takeProfit: tp,
      atr: params.atr,
      convictionScore: params.convictionScore,
      macroCatalyst: macroImpact?.catalysts?.[0] || this.state.lastMacroNews?.overallRegime || 'Technical + OrderFlow Confluence',
      debateSummary: debate?.synthesis || 'Technical consensus aligned',
      reason: params.reason,
      regime: params.regime,
      convictionMultiplier: params.convictionMultiplier,
      idempotencyKey: params.idempotencyKey,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + timeoutMs,
      status: 'PENDING'
    };

    this.state.pendingProposals = [proposal, ...list].slice(0, 40);
    this.appendLog('SIGNAL', `🛡️ HITL Approval Pending: ${proposal.side} ${proposal.symbol} @ ${proposal.entryPrice.toFixed(2)} (expires ${Math.round(timeoutMs / 1000)}s)`);
    this.emitTgPriorityEvent(
      'CRITICAL',
      'HITL_PROPOSAL',
      `Approval Needed: ${proposal.side} ${proposal.symbol}`,
      `🛡️ <b>TRADE APPROVAL REQUEST</b>\n<b>${escapeTelegramHtml(proposal.symbol)}</b> (${proposal.side} · ${proposal.timeframe})\nScore: <b>${proposal.convictionScore}/100</b>`,
      { proposal }
    );
    this.saveState();
    return proposal;
  }

  resolveHitlProposal(
    proposalId: string,
    decision: 'FULL' | 'HALF' | 'SKIP'
  ): { ok: boolean; expired?: boolean; executed?: boolean; reason: string; proposal?: PendingHitlProposal } {
    this.expireStaleProposals();
    const proposal = (this.state.pendingProposals || []).find(p => p.proposalId === proposalId);
    if (!proposal) {
      return { ok: false, reason: 'Proposal not found or pruned.' };
    }
    if (proposal.status === 'EXPIRED' || Date.now() > proposal.expiresAtMs) {
      proposal.status = 'EXPIRED';
      this.saveState();
      return { ok: false, expired: true, executed: false, reason: '⏱️ Signal expired (stale-signal guard prevented late fill).', proposal };
    }
    if (proposal.status !== 'PENDING') {
      return { ok: false, executed: false, reason: `Proposal already resolved (${proposal.status}).`, proposal };
    }
    if (decision === 'SKIP') {
      proposal.status = 'SKIPPED';
      this.appendLog('INFO', `❌ HITL Skipped ${proposal.side} ${proposal.symbol}`);
      this.saveState();
      return { ok: true, executed: false, reason: `Skipped ${proposal.side} ${proposal.symbol}.`, proposal };
    }

    const sizeMult = decision === 'HALF'
      ? (proposal.convictionMultiplier ?? 1.0) * 0.5
      : (proposal.convictionMultiplier ?? 1.0);

    const opened = this.openPosition(
      proposal.symbol,
      proposal.side,
      this.state.priceBySymbol[proposal.symbol] || proposal.entryPrice,
      proposal.atr,
      proposal.stopLoss,
      proposal.takeProfit,
      `[HITL ${decision}] ${proposal.reason}`,
      {
        setupScore: proposal.convictionScore,
        regime: proposal.regime,
        convictionMultiplier: sizeMult,
        timeframe: proposal.timeframe,
        idempotencyKey: `hitl:${proposal.proposalId}`
      }
    );

    proposal.status = decision === 'HALF' ? 'EXECUTED_HALF' : 'EXECUTED_FULL';
    this.saveState();
    return {
      ok: opened,
      executed: opened,
      reason: opened
        ? `Executed ${decision} position for ${proposal.symbol} (${proposal.side}).`
        : 'Risk guard or existing position prevented execution.',
      proposal
    };
  }

  resetCircuitBreaker(): PaperWorkerState {
    this.riskManager.resetCircuitBreakers(this.state.equity);
    this.state.circuitBreakerTriggered = false;
    this.state.paused = false;
    this.appendLog('INFO', 'Risk circuit breakers cleared by operator.');
    this.saveState();
    return this.getState();
  }

  updatePositionTargets(opts: {
    symbol?: string;
    stopLoss?: number;
    takeProfit?: number;
    slPercent?: number;
    tpPercent?: number;
    riskRewardRatio?: number;
    useTrailingStop?: boolean;
  }): PaperWorkerState {
    if (typeof opts.useTrailingStop === 'boolean') {
      this.state.settings.useTrailingStop = opts.useTrailingStop;
    }
    const targetSym = opts.symbol ? normalizeSymbolPair(opts.symbol) : this.state.symbol;
    const pos = this.state.positions.find(p => p.symbol === targetSym) || this.state.positions[0];
    if (!pos) {
      throw new Error('No open position to update TP/SL targets.');
    }

    const side = pos.side || 'LONG';
    const refPrice = this.state.priceBySymbol[pos.symbol] || this.state.lastPrice || pos.entryPrice;

    if (opts.stopLoss !== undefined && Number(opts.stopLoss) > 0) {
      const nextSl = Number(opts.stopLoss);
      if (pos.stopLoss !== undefined && pos.stopLoss > 0) {
        const stopCheck = validateStopChange(pos.stopLoss, nextSl, side);
        if (!stopCheck.allowed) {
          throw new Error(stopCheck.reason);
        }
      }
      pos.stopLoss = nextSl;
      pos.manualTargetsLocked = opts.useTrailingStop === true ? false : true;
    } else if (opts.slPercent !== undefined && Number(opts.slPercent) > 0) {
      const nextSl = side === 'LONG'
        ? refPrice * (1 - Number(opts.slPercent) / 100)
        : refPrice * (1 + Number(opts.slPercent) / 100);
      if (pos.stopLoss !== undefined && pos.stopLoss > 0) {
        const stopCheck = validateStopChange(pos.stopLoss, nextSl, side);
        if (!stopCheck.allowed) {
          throw new Error(stopCheck.reason);
        }
      }
      pos.stopLoss = nextSl;
      pos.manualTargetsLocked = opts.useTrailingStop === true ? false : true;
    }

    if (opts.takeProfit !== undefined && Number(opts.takeProfit) > 0) {
      pos.takeProfit = Number(opts.takeProfit);
      pos.manualTargetsLocked = opts.useTrailingStop === true ? false : true;
    } else if (opts.tpPercent !== undefined && Number(opts.tpPercent) > 0) {
      pos.takeProfit = side === 'LONG'
        ? refPrice * (1 + Number(opts.tpPercent) / 100)
        : refPrice * (1 - Number(opts.tpPercent) / 100);
      pos.manualTargetsLocked = opts.useTrailingStop === true ? false : true;
    } else if (opts.riskRewardRatio !== undefined && Number(opts.riskRewardRatio) >= 1 && pos.stopLoss) {
      const risk = Math.max(1e-8, Math.abs(pos.entryPrice - pos.stopLoss));
      pos.takeProfit = side === 'LONG'
        ? pos.entryPrice + risk * Number(opts.riskRewardRatio)
        : pos.entryPrice - risk * Number(opts.riskRewardRatio);
      pos.manualTargetsLocked = opts.useTrailingStop === true ? false : true;
    }

    this.syncPrimaryPosition();
    this.appendLog(
      'TRADE',
      `Updated ${pos.symbol} (${side}) targets -> SL: ${pos.stopLoss?.toFixed(2) ?? 'N/A'} | TP: ${pos.takeProfit?.toFixed(2) ?? 'N/A'}`
    );
    this.saveState();
    return this.getState();
  }

  async autoStartIfEnabled(): Promise<PaperWorkerState> {
    if (process.env.AUTO_START_BOT === 'false' || (process.env.AUTO_START_BOT !== 'true' && !this.shouldResumeOnBoot)) {
      return this.getState();
    }
    if (!this.state.running) {
      this.appendLog('INFO', 'Auto-Bot resuming multi-asset autonomous trading loop on boot.');
      return this.start();
    }
    return this.getState();
  }

  async start(options?: {
    symbol?: string;
    timeframe?: string;
    strategyId?: StrategyId;
    pollIntervalMs?: number;
    autoRotateMarkets?: boolean;
    newsTradingEnabled?: boolean;
    autoSelectStrategy?: boolean;
    maxConcurrentPositions?: number;
    settings?: Partial<StrategySettings>;
  }): Promise<PaperWorkerState> {
    if (options) {
      this.configure(options);
    }
    if (this.state.running) {
      return this.getState();
    }

    this.state.running = true;
    this.state.paused = false;
    this.appendLog(
      'INFO',
      `Worker STARTED (${this.state.strategyName}, ${this.state.timeframe}, up to ${this.state.maxConcurrentPositions} concurrent assets)`
    );
    this.saveState();

    await this.tick();

    this.timer = setInterval(() => {
      void this.tick();
    }, this.state.pollIntervalMs);

    return this.getState();
  }

  stop(): PaperWorkerState {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.state.running) {
      this.state.running = false;
      this.appendLog('WARN', 'Worker STOPPED by user.');
      this.saveState(false);
    }
    return this.getState();
  }

  close(): void {
    this.stop();
    this.setupDatasetLogger.close();
  }

  private sendTradeTelegramAlert(title: string, details: string): void {
    if (!this.notifier) return;
    const cfg = this.notifier.getPublicConfig();
    if (!cfg.enabled || !cfg.configured) return;
    this.trackTelegramDelivery(title, this.notifier.notifyTradeEvent(title, details));
  }

  private trackTelegramDelivery(
    label: string,
    promise: Promise<{ ok?: boolean; sent?: boolean; error?: string; reason?: string; skipped?: boolean }>
  ): void {
    void promise
      .then(res => {
        if (!res || res.skipped) return;
        const ok = res.ok ?? res.sent ?? false;
        const err = res.error || (!ok ? res.reason : undefined);
        const isExpectedSkip =
          !res.error &&
          typeof err === 'string' &&
          /cooldown active|below threshold|alerts disabled/i.test(err);
        if (!ok && err && !isExpectedSkip) {
          this.appendLog('WARN', `Telegram alert failed (${label}): ${err}`);
        }
      })
      .catch((err: any) => {
        this.appendLog('WARN', `Telegram alert error (${label}): ${err?.message || String(err)}`);
      });
  }

  private openPosition(
    symbol: string,
    side: 'LONG' | 'SHORT',
    price: number,
    atr: number,
    stopLoss?: number,
    takeProfit?: number,
    reason?: string,
    meta?: {
      setupScore?: number;
      regime?: string;
      idempotencyKey?: string;
      convictionMultiplier?: number;
      timeframe?: string;
      instrument?: import('../connectors/exchange').InstrumentConstraints;
      candles?: Candle[];
      orderFlow?: OrderFlowSnapshot | null;
      macroNews?: MacroNewsSnapshot | null;
      mlGateDecision?: MlEntryPrediction | null;
      diagnostics?: TradeSignal['diagnostics'];
      regimeReport?: MarketRegimeReport | null;
      mtf?: MtfContext | null;
      isManual?: boolean;
      grade?: TradeGrade;
      bucketTag?: TradeTag;
      bypassRetestArm?: boolean;
    }
  ): boolean {
    if (this.state.paused) {
      this.appendLog('WARN', `Trading paused: blocked ${side} ${symbol}.`);
      return false;
    }
    if (!(price > 0) || !Number.isFinite(price)) {
      this.appendLog('WARN', `Invalid entry price (${price}) for ${side} ${symbol} — blocked.`);
      return false;
    }

    // Never average into an existing losing position in the same symbol + direction
    const avgCheck = validateNoAverageLoser(this.state.positions, { symbol, direction: side });
    if (!avgCheck.allowed) {
      this.appendLog('RISK', `Blocked ${side} ${symbol}: ${avgCheck.reason}`);
      this.recordRejection({
        timestamp: Date.now(),
        symbol,
        timeframe: meta?.timeframe || this.state.timeframe,
        strategyId: this.state.strategyId,
        side: side === 'LONG' ? 'BUY' : 'SELL',
        price,
        score: meta?.setupScore ?? 0,
        reasons: [avgCheck.reason],
        regime: meta?.regime,
        riskCheckPassed: false
      });
      return false;
    }

    const safeAtr = Number.isFinite(atr) && atr > 0 ? atr : price * 0.005;
    const rr = Math.max(this.riskManager.getConfig().minRiskRewardRatio, this.state.settings?.riskRewardRatio || 2.5);
    const sl = stopLoss ?? (side === 'LONG' ? price - 2.0 * safeAtr : price + 2.0 * safeAtr);
    const stopDistance = Math.max(price * 0.002, Math.abs(price - sl));
    const tp = takeProfit ?? (side === 'LONG' ? price + stopDistance * rr : price - stopDistance * rr);

    const costRates = resolveSymbolCostRates(symbol, this.state.settings);
    const riskCheck = this.riskManager.evaluateEntry({
      symbol,
      side,
      entryPrice: price,
      stopLoss: sl,
      takeProfit: tp,
      currentEquity: this.state.equity,
      openPositions: this.state.positions,
      feeBps: costRates.feeBps,
      slippageBps: costRates.slippageBps,
      spreadBps: costRates.spreadBps
    });

    if (!riskCheck.allowed) {
      const snap = this.riskManager.getSnapshot(this.state.equity, this.state.positions);
      if (snap.dailyLossLimitHit || snap.emergencyShutdown) {
        this.state.circuitBreakerTriggered = true;
        void this.notifier?.notifyTradeEvent('RISK LIMIT VIOLATION', `🛡️ ${riskCheck.reasons.join(' | ')}`);
      }
      this.appendLog('RISK', `Blocked ${side} ${symbol}: ${riskCheck.reasons.join('; ')}`);
      this.recordRejection({
        timestamp: Date.now(),
        symbol,
        timeframe: this.state.timeframe,
        strategyId: this.state.strategyId,
        side: side === 'LONG' ? 'BUY' : 'SELL',
        price,
        score: meta?.setupScore ?? 0,
        reasons: riskCheck.reasons,
        regime: meta?.regime,
        riskCheckPassed: false
      });
      return false;
    }

    if (sharedStrategyQuarantine.isQuarantined(this.state.strategyId)) {
      const qRec = sharedStrategyQuarantine.getRecord(this.state.strategyId);
      const qReason = qRec?.reason || `Strategy ${this.state.strategyId} is quarantined due to negative rolling expectancy`;
      this.appendLog('RISK', `Blocked ${side} ${symbol}: ${qReason}`);
      this.recordRejection({
        timestamp: Date.now(),
        symbol,
        timeframe: this.state.timeframe,
        strategyId: this.state.strategyId,
        side: side === 'LONG' ? 'BUY' : 'SELL',
        price,
        score: meta?.setupScore ?? 0,
        reasons: [qReason],
        regime: meta?.regime,
        riskCheckPassed: false
      });
      return false;
    }

    // Strict Signal Hierarchy: RiskGuardrails > HTF AI Bias/Veto > Regime Gate > Sniper Entry State Machine
    const htfTf = this.state.timeframe === '15m' ? '15m' : '1h';
    const cachedHtf = this.htfBiasEngine.getCachedContext(symbol, htfTf);
    if (!cachedHtf) {
      this.htfBiasEngine.refreshAsync({
        symbol,
        timeframe: htfTf,
        fetchCandles: () => this.exchange.fetchCandles(symbol, htfTf, 150)
      });
    } else {
      const htfCheck = HtfBiasVetoEngine.checkDirectionalAllowed(side, cachedHtf);
      if (!htfCheck.allowed) {
        const vetoMsg = htfCheck.reason || 'HTF AI Bias Veto';
        this.appendLog('RISK', `Blocked ${side} ${symbol}: ${vetoMsg}`);
        this.recordRejection({
          timestamp: Date.now(),
          symbol,
          timeframe: this.state.timeframe,
          strategyId: this.state.strategyId,
          side: side === 'LONG' ? 'BUY' : 'SELL',
          price,
          score: meta?.setupScore ?? 0,
          reasons: [vetoMsg],
          regime: meta?.regime,
          riskCheckPassed: true
        });
        return false;
      }
    }

    // Log point-in-time feature vector for Triple-Barrier Meta-Labeling & optional ML Entry Gate
    const setupCandles = meta?.candles && meta.candles.length >= 20 ? meta.candles : [];
    const setupVec = setupCandles.length >= 20
      ? extractSetupFeatures({
          symbol,
          timeframe: meta?.timeframe || this.state.timeframe,
          strategyId: this.state.strategyId,
          candles: setupCandles,
          signal: { type: side === 'LONG' ? 'BUY' : 'SELL', price, timestamp: Date.now(), reason: reason || '', stopLoss: sl, takeProfit: tp },
          orderFlow: meta?.orderFlow,
          macroNews: meta?.macroNews,
          executed: false
        })
      : null;
    let mlGateDecision: MlEntryPrediction | null | undefined = meta?.mlGateDecision ?? undefined;
    if (sharedMlEntryGate.isEnabled()) {
      if (!mlGateDecision && setupVec) {
        mlGateDecision = sharedMlEntryGate.getCachedDecision(symbol);
        if (!mlGateDecision) {
          void sharedMlEntryGate.predictEntry(setupVec);
          const mlReason = 'ML Entry Gate warming up / offline — defaulting to NO_TRADE';
          setupVec.skipReason = mlReason;
          this.setupDatasetLogger.log(setupVec);
          this.appendLog('RISK', `Blocked ${side} ${symbol}: ${mlReason}`);
          return false;
        }
      }
      if (mlGateDecision && !mlGateDecision.approve) {
        const mlReason = mlGateDecision.rejectionReason || `ML Gate Veto (prob=${mlGateDecision.winProbability}, regime=${mlGateDecision.regimeState})`;
        this.state.lastMlGateDecision = mlGateDecision;
        if (setupVec) {
          setupVec.skipReason = mlReason;
          this.setupDatasetLogger.log(setupVec);
        }
        try {
          this.expectancyTracker.recordShadow({
            id: `mlsh:${symbol}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
            recordedAt: Date.now(),
            setupFamily: String(this.state.strategyId || 'unknown'),
            grade: meta?.grade || 'A',
            session: sessionLabelFor(symbol, Date.now()),
            regime: mlGateDecision.regimeState || meta?.regime || 'UNKNOWN',
            symbol,
            direction: side,
            entry: price,
            stopLoss: sl,
            takeProfit: tp,
            reason: `ML_VETO: ${mlReason}`
          });
        } catch { /* non-blocking shadow log */ }
        this.appendLog('RISK', `Blocked ${side} ${symbol}: ${mlReason}`);
        this.recordRejection({
          timestamp: Date.now(),
          symbol,
          timeframe: meta?.timeframe || this.state.timeframe,
          strategyId: this.state.strategyId,
          side: side === 'LONG' ? 'BUY' : 'SELL',
          price,
          score: meta?.setupScore ?? 0,
          reasons: [mlReason],
          regime: mlGateDecision.regimeState,
          riskCheckPassed: true
        });
        return false;
      }
      if (setupVec) setupVec.executed = true;
    } else if (setupVec) {
      setupVec.executed = true;
    }
    if (setupVec) {
      this.setupDatasetLogger.log(setupVec);
    }

    if (mlGateDecision) {
      this.state.lastMlGateDecision = mlGateDecision;
    }

    // 6-pillar Setup Grading Gate (A+ / A / B / C) + Expectancy Bucket Auto-Disable
    let gradeSizeMult = 1.0;
    let resolvedGrade: TradeGrade | undefined = meta?.grade;
    let resolvedTag: TradeTag | undefined = meta?.bucketTag;
    if (!meta?.isManual && (this.state.settings.gradeMode ?? 'off') !== 'off') {
      const gradeRes = gradeCandidate({
        symbol,
        side,
        price,
        atr: safeAtr,
        stopLoss: sl,
        takeProfit: tp,
        diagnostics: meta?.diagnostics ?? null,
        regime: meta?.regimeReport ?? null,
        mtf: meta?.mtf ?? null,
        orderFlow: meta?.orderFlow ?? null,
        settings: this.state.settings,
        highImpactEventInMinutes: meta?.macroNews ? null : null
      });
      resolvedGrade = gradeRes.grade;
      resolvedTag = {
        setupFamily: String(this.state.strategyId || 'unknown'),
        grade: gradeRes.grade,
        session: sessionLabelFor(symbol, Date.now()),
        regime: meta?.regime || meta?.regimeReport?.regime || 'UNKNOWN',
        symbol,
        pillarsPassed: Object.entries(gradeRes.pillars).filter(([, p]) => p.pass).map(([k]) => k)
      };

      const recordShadowSkip = (skipReason: string) => {
        try {
          this.expectancyTracker.recordShadow({
            ...resolvedTag!,
            id: `sh:${symbol}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
            recordedAt: Date.now(),
            direction: side,
            entry: price,
            stopLoss: sl,
            takeProfit: tp,
            reason: skipReason
          });
        } catch { /* non-blocking shadow log */ }
      };

      if (!gradeRes.canOpen) {
        const gReason = `[Grade ${gradeRes.grade}] ${gradeRes.reasons.join(' | ') || 'Below configured grade threshold'}`;
        recordShadowSkip(gReason);
        this.appendLog('RISK', `Shadowed ${side} ${symbol}: ${gReason}`);
        this.recordRejection({
          timestamp: Date.now(),
          symbol,
          timeframe: meta?.timeframe || this.state.timeframe,
          strategyId: this.state.strategyId,
          side: side === 'LONG' ? 'BUY' : 'SELL',
          price,
          score: meta?.setupScore ?? 0,
          reasons: [gReason],
          regime: meta?.regime,
          riskCheckPassed: true
        });
        return false;
      }

      if (this.expectancyTracker.isDisabled(resolvedTag)) {
        const expReason = this.expectancyTracker.explain(resolvedTag).reason;
        recordShadowSkip(expReason);
        this.appendLog('RISK', `Bucket disabled — shadowed ${side} ${symbol}: ${expReason}`);
        return false;
      }
      gradeSizeMult = gradeRes.sizeMultiplier;
    } else if (!meta?.isManual && mlGateDecision === null && !resolvedTag) {
      resolvedTag = {
        setupFamily: String(this.state.strategyId || 'unknown'),
        grade: 'B',
        session: sessionLabelFor(symbol, Date.now()),
        regime: meta?.regime || 'UNKNOWN',
        symbol
      };
    }

    // Optional Retest Limit Planning (arms limit order on FVG/VWAP zone instead of chasing)
    if (
      !meta?.isManual &&
      !meta?.bypassRetestArm &&
      this.state.settings.useRetestLimit &&
      resolvedGrade &&
      meta?.candles &&
      meta.candles.length >= 20
    ) {
      const zone = retestZoneFromDiagnostics(meta?.diagnostics ?? null, safeAtr);
      if (entryModeForGrade(resolvedGrade, Boolean(zone)).mode === 'RETEST_LIMIT' && zone) {
        const roundTripCostFrac = (costRates.feeBps * 2 + costRates.slippageBps * 2 + costRates.spreadBps) / 10_000;
        const barIdx = meta.candles.length - 1;
        const planned = planRetestEntry({
          direction: side,
          currentPrice: price,
          zone,
          atr: safeAtr,
          stopLoss: sl,
          takeProfit: tp,
          grade: resolvedGrade,
          placedBarIndex: barIdx,
          expiryBars: 6,
          minRiskRewardRatio: Math.max(2.0, this.state.settings.minRiskRewardRatio ?? 2.2),
          roundTripCostFrac
        });
        if (planned.plan) {
          this.state.armedRetestOrders = this.state.armedRetestOrders || [];
          if (!this.state.armedRetestOrders.some(o => o.symbol === symbol && o.order.status === 'PENDING')) {
            const lastBar = meta.candles[barIdx];
            this.state.armedRetestOrders.push({
              id: `ret:${symbol}:${Date.now()}`,
              symbol,
              timeframe: meta?.timeframe || this.state.timeframe,
              strategyId: this.state.strategyId,
              order: createPendingLimitOrder(planned.plan),
              atr: safeAtr,
              grade: resolvedGrade,
              setupScore: meta?.setupScore ?? 0,
              regime: meta?.regime || 'UNKNOWN',
              reason: reason || 'Retest limit',
              placedAt: Date.now(),
              lastBarTimestamp: lastBar.timestamp,
              barSequence: barIdx,
              bucketTag: resolvedTag
            });
            this.appendLog(
              'SIGNAL',
              `[RETEST ARMED] ${side} ${symbol} Grade ${resolvedGrade} limit @ ${planned.plan.limitPrice.toFixed(4)} | Inv ${planned.plan.invalidation.toFixed(4)} | SL ${planned.plan.stopLoss.toFixed(4)} | TP ${planned.plan.takeProfit.toFixed(4)} (${planned.plan.riskRewardRatio.toFixed(2)}R)`
            );
            this.saveState(false);
            return false;
          }
        }
      }
    }

    const sizing = this.riskManager.calculatePositionSize({
      equity: this.state.equity,
      availableCash: this.state.cashBalance,
      entryPrice: price,
      stopLoss: sl,
      openPositions: this.state.positions,
      feeBps: costRates.feeBps,
      slippageBps: costRates.slippageBps + (costRates.spreadBps / 2),
      convictionMultiplier: (meta?.convictionMultiplier ?? 1.0) * (mlGateDecision?.recommendedSizeMultiplier ?? 1.0) * gradeSizeMult
    });

    if (sizing.quantity <= 0 || sizing.notionalUsd < 20) {
      this.appendLog('RISK', `Position size too small ($${sizing.notionalUsd.toFixed(2)}) for ${symbol} — skipped.`);
      return false;
    }

    const execResult = this.executionEngine.executeOpen(
      {
        symbol,
        side,
        rawPrice: price,
        quantity: sizing.quantity,
        availableCash: this.state.cashBalance,
        atr: safeAtr,
        stopLoss: sl,
        takeProfit: tp,
        mlGateDecision: mlGateDecision ?? undefined,
        reason: reason || 'Signal',
        idempotencyKey: meta?.idempotencyKey,
        strategyId: this.state.strategyId,
        timeframe: meta?.timeframe || this.state.timeframe,
        setupScore: meta?.setupScore,
        regime: meta?.regime,
        instrument: meta?.instrument,
        dryRun: this.state.dryRun !== false
      },
      this.state.settings
    );

    this.recordOrder(execResult.order);

    if (!execResult.executed || !execResult.position) {
      const rejReason = execResult.order.rejectionReason || 'Execution failed';
      this.appendLog('WARN', `Order rejected for ${side} ${symbol}: ${rejReason}`);
      this.recordRejection({
        timestamp: Date.now(),
        symbol,
        timeframe: meta?.timeframe || this.state.timeframe,
        strategyId: this.state.strategyId,
        side: side === 'LONG' ? 'BUY' : 'SELL',
        price,
        score: meta?.setupScore ?? 0,
        reasons: [rejReason],
        regime: meta?.regime,
        riskCheckPassed: false
      });
      return false;
    }

    if (resolvedGrade) execResult.position.grade = resolvedGrade;
    if (resolvedTag) execResult.position.setupBucketTag = resolvedTag;
    execResult.position.barsHeld = 0;

    this.state.cashBalance += execResult.cashDelta;
    this.state.priceBySymbol[symbol] = execResult.position.entryPrice;
    this.state.positions.push(execResult.position);
    this.riskManager.recordTradeOpened(this.state.equity, Date.now(), symbol);
    this.syncPrimaryPosition();
    appendJsonl(this.journalPath, { kind: 'OPEN', position: execResult.position });

    const rrCalc = Math.abs(tp - execResult.position.entryPrice) / Math.max(1e-8, Math.abs(execResult.position.entryPrice - sl));
    const partialR = this.state.settings.partialTpR ?? 1.6;
    const riskUnit = Math.abs(execResult.position.entryPrice - sl);
    const tp1Price = side === 'LONG'
      ? execResult.position.entryPrice + riskUnit * partialR
      : execResult.position.entryPrice - riskUnit * partialR;
    const marginUsed = this.state.positions.reduce((s, p) => s + (p.amount * p.entryPrice) + (p.entryFeePaid || 0), 0);
    const councilSnap = this.state.lastCouncilDecision?.symbol === symbol ? this.state.lastCouncilDecision : null;

    this.appendLog(
      'TRADE',
      `PAIR: ${symbol} | TF: ${meta?.timeframe || this.state.timeframe} | DIRECTION: ${side} | ENTRY: ${execResult.position.entryPrice.toFixed(2)} | SL: ${sl.toFixed(2)} | TP: ${tp.toFixed(2)} | R:R 1:${rrCalc.toFixed(2)} | RISK: $${sizing.riskUsd.toFixed(2)} | CONFIRMATION: ${reason || 'Chart Confluence'} | COUNCIL DECISION: ${side} EXECUTED`
    );
    if (this.notifier) {
      const openHtml = formatTradeOpenedHtml({
        position: execResult.position,
        exchange: this.exchange.getExchangeName(),
        timeframe: meta?.timeframe || this.state.timeframe,
        strategyName: this.state.strategyName,
        expectedRiskUsd: sizing.riskUsd,
        tp1Price,
        equity: this.state.equity,
        availableBalance: this.state.cashBalance,
        marginUsed,
        reason,
        council: councilSnap
      });
      this.trackTelegramDelivery(`OPEN ${symbol}`, this.notifier.sendFormattedHtml(openHtml, `OPEN:${execResult.position.id || symbol}:${execResult.position.entryTime}`));
    }
    return true;
  }

  private closePositionBySymbol(
    symbol: string,
    exitPrice: number,
    exitReason: string,
    closeRatio = 1.0,
    atr?: number
  ): void {
    const idx = this.state.positions.findIndex(p => p.symbol === symbol);
    if (idx === -1) return;
    const pos = this.state.positions[idx];
    const side = pos.side || 'LONG';

    const closeRes = this.executionEngine.executeClose(
      {
        position: pos,
        rawExitPrice: exitPrice,
        closeRatio,
        atr,
        exitReason
      },
      this.state.settings
    );
    this.recordOrder(closeRes.order);

    if (!closeRes.executed || !closeRes.trade) {
      this.appendLog('WARN', `Close rejected for ${symbol}: ${closeRes.order.rejectionReason || 'Execution error'}`);
      return;
    }

    this.state.cashBalance += closeRes.cashDelta;
    this.state.trades.unshift(closeRes.trade);
    appendJsonl(this.journalPath, { kind: 'TRADE', ...closeRes.trade });
    const councilVotes = this.state.lastCouncilDecision?.symbol === pos.symbol ? this.state.lastCouncilDecision.votes : [];
    this.tradeIntelligence.recordTrade(
      closeRes.trade,
      councilVotes,
      this.state.lastCouncilDecision?.strategyProfile || 'MULTI_AGENT_CONFLUENCE'
    );
    const learningAnalysis = this.learningCoordinator.onTradeClosed(
      closeRes.trade,
      councilVotes,
      this.state.lastMarketRegime?.atrPercentile && this.state.lastMarketRegime.atrPercentile >= 80 ? 'EXPANSION' : 'NORMAL',
      undefined,
      this.state.settings
    );

    const combinedTradePnl = (pos.partialRealizedPnl || 0) + closeRes.trade.pnl;
    if (closeRes.remainingPosition) {
      this.state.positions[idx] = closeRes.remainingPosition;
      this.syncPrimaryPosition();
      this.recomputeEquity(exitPrice);
    } else {
      this.state.positions.splice(idx, 1);
      this.syncPrimaryPosition();
      const postClosePort = this.portfolioEngine.reconcile(
        this.state.cashBalance,
        this.state.positions,
        this.state.priceBySymbol
      );
      this.riskManager.recordTradeClosed(combinedTradePnl, postClosePort.equity);
      this.recomputeEquity(exitPrice);
      const qCheck = sharedStrategyQuarantine.evaluateRollingExpectancy(
        closeRes.trade.strategyId || this.state.strategyId,
        this.state.trades,
        20
      );
      if (qCheck.newlyTriggered && qCheck.record) {
        this.appendLog('RISK', `⚠️ Strategy Quarantined: ${qCheck.record.strategyId} — ${qCheck.record.reason}`);
        void this.notifier?.notifyTradeEvent(
          'STRATEGY QUARANTINED',
          `⚠️ <b>${escapeTelegramHtml(qCheck.record.strategyId)} Auto-Disabled</b>\n${escapeTelegramHtml(qCheck.record.reason)}`
        );
      }
      // Record closed trade into ExpectancyTracker for bucket auto-disable & MFE/MAE autopsy
      try {
        const tag = pos.setupBucketTag || {
          setupFamily: String(pos.strategyId || this.state.strategyId || 'unknown'),
          grade: pos.grade || 'B',
          session: sessionLabelFor(pos.symbol, pos.entryTime || Date.now()),
          regime: pos.regime || 'UNKNOWN',
          symbol: pos.symbol
        };
        const initRisk = pos.initialRisk || Math.abs(pos.entryPrice - (pos.stopLoss || pos.entryPrice));
        const mfeR = (pos.mfePrice !== undefined && initRisk > 0)
          ? (side === 'LONG' ? (pos.mfePrice - pos.entryPrice) / initRisk : (pos.entryPrice - pos.mfePrice) / initRisk)
          : undefined;
        const maeR = (pos.maePrice !== undefined && initRisk > 0)
          ? (side === 'LONG' ? (pos.maePrice - pos.entryPrice) / initRisk : (pos.entryPrice - pos.maePrice) / initRisk)
          : undefined;
        this.expectancyTracker.recordClosed({
          ...tag,
          id: closeRes.trade.id || `${pos.symbol}:${closeRes.trade.exitTime}`,
          closedAt: closeRes.trade.exitTime || Date.now(),
          realizedR: Number(closeRes.trade.rMultiple ?? 0),
          pnl: combinedTradePnl,
          won: combinedTradePnl > 0,
          mfeR: Number.isFinite(mfeR) ? Number((mfeR as number).toFixed(3)) : undefined,
          maeR: Number.isFinite(maeR) ? Number((maeR as number).toFixed(3)) : undefined
        });
      } catch { /* non-blocking expectancy tracking */ }
    }

    const pnl = closeRes.trade.pnl;
    const pnlPercent = closeRes.trade.pnlPercent;
    const tag = closeRatio < 0.999 ? 'PARTIAL CLOSE' : 'CLOSED';

    this.appendLog(
      'TRADE',
      `${tag} ${side} ${pos.symbol} @ ${closeRes.trade.exitPrice.toFixed(2)} | Net PnL: ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} (${pnlPercent.toFixed(2)}%) [${closeRes.trade.rMultiple ?? 0}R] — ${exitReason}`
    );
    if (learningAnalysis && learningAnalysis.mistakeClass !== 'NONE' && learningAnalysis.mistakeClass !== 'NORMAL_STATISTICAL_VARIANCE') {
      this.appendLog(
        'INFO',
        `🧠 [AI LEARNED: ${learningAnalysis.mistakeClass}] ${learningAnalysis.diagnosis}${learningAnalysis.hypothesis ? ` → Solution: ${learningAnalysis.hypothesis}` : ''}`
      );
    }
    if (this.notifier) {
      const closedHtml = formatTradeClosedHtml({
        trade: closeRes.trade,
        strategyName: this.state.strategyName,
        equityAfter: this.state.equity,
        council: this.state.lastCouncilDecision?.symbol === pos.symbol ? this.state.lastCouncilDecision : null,
        classification: learningAnalysis?.mistakeClass
      });
      this.trackTelegramDelivery(`CLOSE ${pos.symbol}`, this.notifier.sendFormattedHtml(closedHtml, `CLOSE:${closeRes.trade.id || pos.symbol}:${closeRes.trade.exitTime}`));
    }
  }

  private recomputeEquity(fallbackPrice?: number): void {
    const marks: Record<string, number> = { ...this.state.priceBySymbol };
    for (const pos of this.state.positions) {
      if (!(marks[pos.symbol] > 0)) {
        marks[pos.symbol] = (pos.symbol === this.state.symbol && fallbackPrice && fallbackPrice > 0)
          ? fallbackPrice
          : pos.entryPrice;
      }
    }
    const portSnap = this.portfolioEngine.reconcile(this.state.cashBalance, this.state.positions, marks);
    this.state.unrealizedPnl = portSnap.unrealizedPnl;
    this.state.unrealizedPnlPercent = portSnap.unrealizedPnlPercent;
    this.state.equity = portSnap.equity;

    const totalTrades = this.state.trades.length;
    const wins = this.state.trades.filter(t => t.pnl > 0).length;
    this.state.realizedPnl = this.state.trades.reduce((sum, t) => sum + t.pnl, 0);
    this.state.winRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;

    const wasCircuitBreaker = this.state.circuitBreakerTriggered;
    this.riskManager.evaluateDailyLimits(this.state.equity);
    const riskSnap = this.riskManager.getSnapshot(this.state.equity, this.state.positions);
    this.state.riskState = riskSnap;
    if (riskSnap.dailyLossLimitHit || riskSnap.emergencyShutdown) {
      this.state.circuitBreakerTriggered = true;
      if (!wasCircuitBreaker) {
        const reason = riskSnap.emergencyShutdown
          ? (riskSnap.killSwitchReason || 'Emergency shutdown active')
          : `Daily loss limit hit (${riskSnap.dailyPnlPercent.toFixed(2)}%)`;
        this.appendLog('RISK', `🛡️ Circuit breaker triggered: ${reason}`);
        if (riskSnap.dailyLossLimitHit && this.state.positions.length > 0) {
          this.closeAllPositions(`Auto-Flatten: ${reason}`);
        }
        void this.notifier?.notifyTradeEvent('CIRCUIT BREAKER TRIGGERED', `🛡️ <b>Trading Halted</b>\n${escapeTelegramHtml(reason)}`);
      }
    } else if (wasCircuitBreaker) {
      this.state.circuitBreakerTriggered = false;
      this.appendLog('INFO', `New trading day (${riskSnap.dayKey}): daily circuit breaker automatically cleared.`);
      void this.notifier?.notifyTradeEvent('CIRCUIT BREAKER CLEARED', `✅ <b>New Trading Day (${escapeTelegramHtml(riskSnap.dayKey)})</b>\nDaily circuit breaker auto-cleared. Trading resumed.`);
    }
  }

  private async fetchMtfContext(symbol: string): Promise<MtfContext | null> {
    const tf = this.state.timeframe;
    const htfPair =
      tf === '1h' ? ['4h', '1d'] : tf === '4h' ? ['1d'] : ['1h', '4h'];
    const biases: Array<'BULLISH' | 'BEARISH' | 'NEUTRAL'> = [];

    for (const htf of htfPair) {
      if (htf === tf) continue;
      try {
        const candles = await this.exchange.fetchCandles(symbol, htf, 120);
        if (candles.length < 30) continue;
        const closed = candles.slice(0, -1);
        const ema9 = TechnicalIndicators.getEMA(closed, 9);
        const ema21 = TechnicalIndicators.getEMA(closed, 21);
        const vwap = TechnicalIndicators.getSessionVWAP(closed);
        const last = closed[closed.length - 1];
        const f = ema9[ema9.length - 1] ?? last.close;
        const s = ema21[ema21.length - 1] ?? last.close;
        const v = vwap[vwap.length - 1]?.vwap ?? last.close;
        if (f > s && last.close >= v) biases.push('BULLISH');
        else if (f < s && last.close < v) biases.push('BEARISH');
        else biases.push('NEUTRAL');
      } catch {
        // skip unavailable timeframe
      }
    }

    if (biases.length === 0) return null;
    const hasBull = biases.includes('BULLISH');
    const hasBear = biases.includes('BEARISH');
    const bias: MtfContext['bias'] =
      hasBull && !hasBear ? 'BULLISH' : hasBear && !hasBull ? 'BEARISH' : 'NEUTRAL';
    return { higherTimeframe: htfPair.join('+'), bias };
  }

  async executeTradingViewSignal(payload: {
    symbol: string;
    action: 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE';
    timeframe?: string;
    source?: string;
    stopLoss?: number;
    takeProfit?: number;
    slPercent?: number;
    tpPercent?: number;
    riskRewardRatio?: number;
    useTrailingStop?: boolean;
  }): Promise<PaperWorkerState> {
    return this.runWithLock(async () => {
      const normalizedSymbol = normalizeSymbolPair(payload.symbol);
      const timeframe = payload.timeframe || this.state.timeframe;
      const source = payload.source || 'TradingView';

      if (typeof payload.useTrailingStop === 'boolean') {
        this.state.settings.useTrailingStop = payload.useTrailingStop;
      }

      this.state.symbol = normalizedSymbol;
      this.state.timeframe = timeframe;

      const candles = (await this.exchange.fetchFastKlines(normalizedSymbol, timeframe, 260))
        || (await this.exchange.fetchCandles(normalizedSymbol, timeframe, 260));
      const latest = candles[candles.length - 1];
      const livePrice = (await this.exchange.fetchFastPrice(normalizedSymbol)) ?? latest.close;
      const atrValues = TechnicalIndicators.getATR(candles, 14);
      const currentAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : livePrice * 0.02;

      const strategy = createStrategy(this.state.strategyId, this.state.settings);
      const quantSignal = strategy.analyze(candles);

      this.state.lastPrice = livePrice;
      this.state.priceBySymbol[normalizedSymbol] = livePrice;
      this.state.lastSignal = quantSignal;
      this.state.lastTickAt = Date.now();

      const action = payload.action.toUpperCase() as 'BUY' | 'SELL' | 'CLOSE' | 'ANALYZE';
      const existingPos = this.state.positions.find(p => p.symbol === normalizedSymbol);

      if (action === 'BUY') {
        const guard = await this.dexRiskScorer.evaluateTradeGuard(payload.symbol);
        if (!guard.allowed) {
          this.appendLog('WARN', `DEX Risk Guard BLOCKED BUY on ${payload.symbol}: ${guard.reason}`);
          this.saveState(false);
          return this.getState();
        }
        if (existingPos && existingPos.side === 'SHORT') {
          this.closePositionBySymbol(normalizedSymbol, livePrice, `${source} BUY closed SHORT`, 1, currentAtr);
        } else if (existingPos) {
          if (payload.stopLoss || payload.takeProfit || payload.slPercent || payload.tpPercent || payload.riskRewardRatio) {
            this.updatePositionTargets({ ...payload, symbol: normalizedSymbol });
          } else {
            this.appendLog('WARN', `${source} BUY ignored: already holding LONG ${normalizedSymbol}.`);
          }
        } else {
          const customSl = (payload.stopLoss && Number(payload.stopLoss) > 0)
            ? Number(payload.stopLoss)
            : (payload.slPercent && Number(payload.slPercent) > 0)
              ? livePrice * (1 - Number(payload.slPercent) / 100)
              : quantSignal.stopLoss;
          const slRef = customSl ?? (livePrice - 2 * currentAtr);
          const customTp = (payload.takeProfit && Number(payload.takeProfit) > 0)
            ? Number(payload.takeProfit)
            : (payload.tpPercent && Number(payload.tpPercent) > 0)
              ? livePrice * (1 + Number(payload.tpPercent) / 100)
              : (payload.riskRewardRatio && Number(payload.riskRewardRatio) >= 1)
                ? livePrice + Math.abs(livePrice - slRef) * Number(payload.riskRewardRatio)
                : quantSignal.takeProfit;

          this.openPosition(
            normalizedSymbol,
            'LONG',
            livePrice,
            currentAtr,
            customSl,
            customTp,
            `${source} Alert (Quant: ${quantSignal.reason})`,
            { setupScore: quantSignal.diagnostics?.score, regime: quantSignal.diagnostics?.regime, timeframe, candles }
          );
        }
      } else if (action === 'CLOSE') {
        if (existingPos) {
          this.closePositionBySymbol(normalizedSymbol, livePrice, `${source} CLOSE Alert`, 1, currentAtr);
        } else {
          this.appendLog('SIGNAL', `${source} CLOSE received on ${normalizedSymbol} (No open position).`);
        }
      } else if (action === 'SELL') {
        if (existingPos && (existingPos.side || 'LONG') === 'LONG') {
          this.closePositionBySymbol(normalizedSymbol, livePrice, `${source} SELL Alert`, 1, currentAtr);
        } else if (!existingPos) {
          const customSl = (payload.stopLoss && Number(payload.stopLoss) > 0)
            ? Number(payload.stopLoss)
            : (payload.slPercent && Number(payload.slPercent) > 0)
              ? livePrice * (1 + Number(payload.slPercent) / 100)
              : (livePrice + 2 * currentAtr);
          const customTp = (payload.takeProfit && Number(payload.takeProfit) > 0)
            ? Number(payload.takeProfit)
            : (payload.tpPercent && Number(payload.tpPercent) > 0)
              ? livePrice * (1 - Number(payload.tpPercent) / 100)
              : (livePrice - Math.abs(customSl - livePrice) * (payload.riskRewardRatio || this.state.settings.riskRewardRatio || 2.5));
          this.openPosition(
            normalizedSymbol,
            'SHORT',
            livePrice,
            currentAtr,
            customSl,
            customTp,
            `${source} SHORT Alert`,
            { setupScore: quantSignal.diagnostics?.score, regime: quantSignal.diagnostics?.regime, timeframe, candles }
          );
        }
      } else {
        this.appendLog('SIGNAL', `${source} Analysis on ${normalizedSymbol} @ ${livePrice.toFixed(2)}: ${quantSignal.type} — ${quantSignal.reason}`);
        if (!existingPos && quantSignal.type === 'BUY') {
          this.openPosition(normalizedSymbol, 'LONG', livePrice, currentAtr, quantSignal.stopLoss, quantSignal.takeProfit, quantSignal.reason, {
            setupScore: quantSignal.diagnostics?.score,
            regime: quantSignal.diagnostics?.regime,
            timeframe,
            candles
          });
        } else if (!existingPos && quantSignal.type === 'SELL' && quantSignal.stopLoss) {
          this.openPosition(normalizedSymbol, 'SHORT', livePrice, currentAtr, quantSignal.stopLoss, quantSignal.takeProfit, quantSignal.reason, {
            setupScore: quantSignal.diagnostics?.score,
            regime: quantSignal.diagnostics?.regime,
            timeframe,
            candles
          });
        } else if (existingPos && ((existingPos.side === 'LONG' && quantSignal.type === 'SELL') || (existingPos.side === 'SHORT' && quantSignal.type === 'BUY'))) {
          this.closePositionBySymbol(normalizedSymbol, livePrice, quantSignal.reason, 1, currentAtr);
        }
      }

      this.syncPrimaryPosition();
      this.recomputeEquity(livePrice);
      this.saveState(false);
      return this.getState();
    });
  }

  private evaluateOpenPositionBar(
    pos: Position,
    latestBar: Pick<Candle, 'open' | 'high' | 'low' | 'close'>,
    currentAtr: number,
    signal: TradeSignal
  ): void {
    const decision = this.executionEngine.evaluatePositionBar(
      pos,
      latestBar,
      currentAtr,
      signal,
      this.state.settings
    );

    if (decision.updatedStopLoss !== undefined && decision.updatedStopLoss !== pos.stopLoss) {
      pos.stopLoss = decision.updatedStopLoss;
      if (decision.stopMovedToBreakEven) {
        pos.breakEvenActivated = true;
        this.appendLog('TRADE', `Break-Even SL activated on ${pos.symbol} @ ${pos.stopLoss.toFixed(2)}`);
        this.sendTradeTelegramAlert(
          `BREAK-EVEN SL ${pos.side || 'LONG'} ${pos.symbol}`,
          `🛡️ Stop Loss moved to break-even: <code>${pos.stopLoss.toFixed(2)}</code>`
        );
      }
    }

    if (decision.action === 'PARTIAL_TP' && decision.exitPrice !== undefined) {
      this.closePositionBySymbol(
        pos.symbol,
        decision.exitPrice,
        decision.exitReason || 'Partial Take-Profit',
        decision.partialRatio ?? 0.5,
        currentAtr
      );
    } else if (decision.action === 'CLOSE' && decision.exitPrice !== undefined) {
      this.closePositionBySymbol(
        pos.symbol,
        decision.exitPrice,
        decision.exitReason || 'Exit Triggered',
        1.0,
        currentAtr
      );
    }
  }

  private async evaluateNewsFusion(
    symbol: string,
    signal: TradeSignal,
    candles: Candle[],
    atr: number,
    regime: MarketRegimeReport
  ): Promise<{ action: 'BUY' | 'SELL' | 'HOLD'; score: number; stopLoss?: number; takeProfit?: number; reason: string; blocked?: boolean }> {
    const baseScore = signal.diagnostics?.score ?? ((signal.type === 'BUY' || signal.type === 'SELL') ? 70 : 0);

    if (!regime.tradeable) {
      return {
        action: 'HOLD',
        score: Math.min(baseScore, 45),
        reason: `[Market Guard] ${regime.blockReasons[0] || regime.regime}`,
        blocked: true
      };
    }

    if (this.state.newsTradingEnabled === false) {
      return {
        action: signal.type,
        score: baseScore,
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: signal.reason
      };
    }

    const news = await this.newsEngine.getAssetNewsSignal(symbol).catch(() => null);
    if (!news) {
      return {
        action: signal.type,
        score: baseScore,
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: signal.reason
      };
    }

    if (signal.type === 'BUY' && news.score <= -35 && news.confidence >= 55) {
      return {
        action: 'HOLD',
        score: Math.max(0, baseScore - 30),
        reason: `[News Guard] Blocked counter-macro BUY (${news.score} ${news.bucket} sentiment)`,
        blocked: true
      };
    }
    if (signal.type === 'SELL' && news.score >= 35 && news.confidence >= 55) {
      return {
        action: 'HOLD',
        score: Math.max(0, baseScore - 30),
        reason: `[News Guard] Blocked counter-macro SHORT (+${news.score} ${news.bucket} sentiment)`,
        blocked: true
      };
    }

    if (this.state.running && process.env.MACRO_INTEL_AUTOSPAWN !== 'false') {
      this.macroIntelBridge.scheduleBackgroundRefresh(this.state.watchlist, this.state.priceBySymbol);
    }

    let finalResult: {
      action: 'BUY' | 'SELL' | 'HOLD';
      score: number;
      stopLoss?: number;
      takeProfit?: number;
      reason: string;
      blocked?: boolean;
    };

    if (signal.type === 'BUY') {
      const aligned = news.score >= 15;
      finalResult = {
        action: 'BUY',
        score: Math.min(100, baseScore + (aligned ? 10 : 0)),
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: aligned ? `${signal.reason} | 🌐 News +${news.score} (${news.bucket})` : signal.reason
      };
    } else if (signal.type === 'SELL') {
      const aligned = news.score <= -15;
      finalResult = {
        action: 'SELL',
        score: Math.min(100, baseScore + (aligned ? 10 : 0)),
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: aligned ? `${signal.reason} | 🌐 News ${news.score} (${news.bucket})` : signal.reason
      };
    } else {
      finalResult = {
        action: 'HOLD',
        score: baseScore,
        reason: signal.reason
      };
    }

    const macroEval = this.macroIntelBridge.evaluateCachedSignal(
      symbol,
      finalResult.action,
      finalResult.score
    );
    if (macroEval.shadowNote) {
      const lastLogged = this.lastMacroShadowLogAt.get(symbol) || 0;
      if (Date.now() - lastLogged > 5 * 60 * 1000) {
        this.lastMacroShadowLogAt.set(symbol, Date.now());
        this.appendLog('INFO', `🧠 ${macroEval.shadowNote}`);
      }
      if (!macroEval.shadowMode) {
        finalResult = {
          ...finalResult,
          action: macroEval.action,
          score: macroEval.score,
          blocked: macroEval.blocked,
          reason: macroEval.blocked
            ? macroEval.shadowNote
            : `${finalResult.reason} | ${macroEval.shadowNote}`
        };
      }
    }

    return finalResult;
  }

  getMacroIntelBridge(): MacroIntelBridge {
    return this.macroIntelBridge;
  }

  getSuperBrainBridge(): SuperBrainBridge {
    return this.superBrainBridge;
  }

  async analyzeAndTradeNewsHeadline(headline: string, autoTrade = false): Promise<{
    headlineItem: ReturnType<EconomicNewsEngine['injectCustomHeadline']>['item'];
    snapshot: MacroNewsSnapshot;
    state: PaperWorkerState;
  }> {
    const { item, snapshotPromise } = this.newsEngine.injectCustomHeadline(headline);
    const snapshot = await snapshotPromise;
    this.state.lastMacroNews = {
      overallRegime: snapshot.overallRegime,
      gold: snapshot.buckets.gold.score,
      crypto: snapshot.buckets.crypto.score,
      india: snapshot.buckets.india.score,
      updatedAt: snapshot.updatedAt
    };
    this.appendLog(
      'INFO',
      `📰 Macro News [${item.catalyst}]: Gold ${item.goldScore >= 0 ? '+' : ''}${item.goldScore} | Crypto ${item.cryptoScore >= 0 ? '+' : ''}${item.cryptoScore} | India ${item.indiaScore >= 0 ? '+' : ''}${item.indiaScore}`
    );

    await this.macroIntelBridge
      .fetchReport({
        trackedAssets: this.state.watchlist,
        currentPrices: this.state.priceBySymbol,
        injectedArticles: [
          {
            title: headline,
            summary: headline,
            source: 'Operator Breaking Headline',
            provider: 'manual_trigger',
            url: 'local://headline'
          }
        ],
        forceRefresh: true,
        includeLiveFeeds: false
      })
      .catch(() => null);

    if (autoTrade) {
      await this.tick();
    } else {
      this.saveState(false);
    }
    return { headlineItem: item, snapshot, state: this.getState() };
  }

  private maybeNotifySetupAndWarnings(
    evalRes: NonNullable<Awaited<ReturnType<PaperTrader['evaluateCandidateEntry']>>>,
    opened: boolean
  ): void {
    if (!this.notifier) return;
    const d = evalRes.signal.diagnostics;

    const is80PlusEntry =
      evalRes.score >= 80 &&
      (evalRes.fused.action === 'BUY' || evalRes.fused.action === 'SELL' || evalRes.signal.type !== 'HOLD');

    // Automatic unified Trade Indication alert to Telegram for actionable signals
    if (evalRes.closedCandles && evalRes.closedCandles.length >= 30 && (is80PlusEntry || opened || evalRes.score >= 72)) {
      try {
        const riskSnap = this.getRiskSnapshot();
        const indication = TradeIndicationEngine.build({
          symbol: evalRes.sym,
          timeframe: evalRes.timeframe || this.state.timeframe,
          candles: evalRes.closedCandles,
          mtf: evalRes.mtf ?? null,
          accountEquity: this.state.equity || 10000,
          dailyPnlPercent: riskSnap.dailyPnlPercent || 0,
          consecutiveLosses: riskSnap.consecutiveLosses || 0,
          openPositions: this.state.positions || [],
          settings: this.state.settings
        });
        if (indication.indication !== 'WAIT') {
          this.trackTelegramDelivery(
            `INDICATION ${evalRes.sym} ${indication.indication}`,
            this.notifier.notifyTradeIndication(indication, false)
          );
        }
      } catch {
        // Non-blocking indication alert
      }
    }

    if ((opened && d?.isGreatEntry) || is80PlusEntry) {
      this.trackTelegramDelivery(
        `SETUP ${evalRes.sym}`,
        this.notifier.notifyEntrySetup({
          symbol: evalRes.sym,
          timeframe: this.state.timeframe,
          price: evalRes.latest.close,
          stopLoss: evalRes.signal.stopLoss ?? evalRes.latest.close - 2 * evalRes.atr,
          takeProfit: evalRes.signal.takeProfit ?? evalRes.latest.close + 4 * evalRes.atr,
          reason: evalRes.signal.reason || evalRes.fused.reason,
          candleTimestamp: evalRes.latest.timestamp,
          diagnostics: d
        })
      );
      if (opened) return;
    }

    if (!opened && evalRes.fused.action === 'HOLD' && d) {
      const hasWarmingConfluence =
        evalRes.score >= 62 &&
        evalRes.score < 85 &&
        (d.emaAligned || d.liquiditySwept || d.vwapReaction) &&
        (d.entryQuality === 'WATCH' || d.entryQuality === 'HIGH');

      if (hasWarmingConfluence) {
        const dir: 'LONG' | 'SHORT' | 'NEUTRAL' =
          d.structureState === 'SWEEP_RECLAIM' || d.structureState === 'BULLISH_BOS'
            ? 'LONG'
            : d.structureState === 'BEARISH_BOS'
              ? 'SHORT'
              : 'NEUTRAL';
        void this.notifier.notifyWarningSignal({
          kind: 'SETUP_WARMING',
          symbol: evalRes.sym,
          timeframe: this.state.timeframe,
          direction: dir,
          price: evalRes.latest.close,
          score: evalRes.score,
          summary: evalRes.fused.reason || evalRes.signal.reason,
          entry: d.suggestedEntry ?? evalRes.latest.close,
          stopLoss: d.suggestedStopLoss,
          takeProfit: d.suggestedTakeProfit,
          diagnostics: d,
          cooldownMinutes: 15
        });
      }
    }

    if (evalRes.regime.newsVolatilityRisk || evalRes.regime.atrPercentile >= 94) {
      const warnMsg = evalRes.regime.newsVolatilityRisk
        ? `High-impact macro news volatility risk (${evalRes.regime.summary})`
        : `Extreme volatility spike (ATR ${evalRes.regime.atrPercentile}th pct · ${evalRes.regime.summary})`;
      void this.notifier.notifyWarningSignal({
        kind: 'TRAP_WARNING',
        symbol: evalRes.sym,
        timeframe: this.state.timeframe,
        price: evalRes.latest.close,
        summary: warnMsg,
        cooldownMinutes: 20
      });
    }
  }

  private async evaluateCandidateEntry(
    sym: string,
    strategy: ReturnType<typeof createStrategy>,
    macroSnap: MacroNewsSnapshot | null,
    timeframe: string = this.state.timeframe
  ) {
    const candles = await this.exchange.fetchCandles(sym, timeframe, 260);
    if (candles.length < 40) return null;

    const latest = candles[candles.length - 1];
    this.state.priceBySymbol[sym] = latest.close;

    const closedCandles = this.state.settings.requireClosedCandle !== false && candles.length > 45
      ? candles.slice(0, -1)
      : candles;
    const closedBar = closedCandles[closedCandles.length - 1];

    const atrValues = TechnicalIndicators.getATR(closedCandles, 14);
    const currentAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : latest.close * 0.02;

    const regime = MarketIntelligenceEngine.analyze(closedCandles, sym, {
      adxPeriod: this.state.settings.adxPeriod,
      macroEmaPeriod: this.state.settings.macroEmaPeriod,
      minRvol: 0.25,
      enforceSessionHours: true,
      newsSnapshot: macroSnap
    });

    const mtf = await this.fetchMtfContext(sym);
    const orderFlowSnap =
      (await this.orderFlow.fetchSnapshot(sym).catch(() => null)) ||
      this.orderFlow.getCachedOrRefresh(sym) ||
      this.orderFlow.buildFromCandles(sym, closedCandles);
    const riskSnap = this.getRiskSnapshot();
    this.superBrainBridge.scheduleRefresh(sym, timeframe, closedCandles, {
      openPositionsCount: this.state.positions.length,
      currentDailyLossPct: Math.max(0, -(riskSnap?.dailyPnlPercent || 0)),
      currentHeatPct: riskSnap?.portfolioHeatPercent || 0
    });
    const superBrainSnap = this.superBrainBridge.getCachedDecision(sym, timeframe);
    const hyperliquidCoin = this.superBrainBridge.getCachedHyperliquidCoin(sym);
    const alphalensIc = this.superBrainBridge.getCachedAlphalens(sym, timeframe);
    const backtestPy = this.superBrainBridge.getCachedBacktestPy(sym, timeframe);
    const edgarFilings = this.superBrainBridge.getCachedEdgar(sym);

    const council = new MultiAgentTradingCouncil(this.state.settings);
    const councilDecision = council.evaluate(candles, sym, mtf, macroSnap, true, {
      equity: this.state.equity,
      availableCash: this.state.cashBalance,
      openPositions: this.state.positions,
      riskManager: this.riskManager,
      learningState: this.learningCoordinator.getLearningCenterState(),
      orderFlow: orderFlowSnap,
      superBrain: superBrainSnap,
      hyperliquidCoin,
      alphalensIc,
      backtestPy,
      edgarFilings
    });
    if (sym === this.state.symbol) {
      this.state.lastCouncilDecision = councilDecision;
    }

    const confluence = ConfluenceEntryEngine.evaluate(candles, sym, this.state.settings, mtf, regime);
    const stratSig = this.state.strategyId === 'multi_agent_council'
      ? councilDecision.signal
      : strategy.analyze(candles);

    // Combine chosen strategy signal with unified Confluence Verdict Engine (never enter on a single indicator or capped/danger setup)
    const minScore = this.state.settings.minSetupConfidence ?? 65;
    let combinedSignal: TradeSignal = stratSig;
    const allowConfluenceAssist =
      this.state.autoSelectStrategy ||
      this.state.strategyId === 'ensemble' ||
      this.state.strategyId === 'ema_vwap_liquidity';

    if (this.state.strategyId === 'multi_agent_council') {
      if (councilDecision.action === 'HOLD' && councilDecision.vetoReasons.length > 0) {
        this.recordRejection({
          timestamp: Date.now(),
          symbol: sym,
          timeframe: this.state.timeframe,
          strategyId: this.state.strategyId,
          side: 'HOLD',
          price: latest.close,
          score: councilDecision.consensusScore,
          reasons: councilDecision.vetoReasons,
          regime: councilDecision.regime.regime,
          riskCheckPassed: true
        });
      }
    } else if (stratSig.type === 'HOLD' && allowConfluenceAssist && confluence.passed && (confluence.verdict === 'CLEAN' || confluence.confidenceScore >= minScore + 5)) {
      combinedSignal = confluence.signal;
    } else if (stratSig.type !== 'HOLD' && !confluence.passed) {
      const reasons = confluence.rejectionReasons.length > 0
        ? confluence.rejectionReasons
        : [`[${confluence.verdict} ${confluence.confidenceScore}/100] Below threshold ${minScore}`];
      this.recordRejection({
        timestamp: Date.now(),
        symbol: sym,
        timeframe: this.state.timeframe,
        strategyId: this.state.strategyId,
        side: stratSig.type,
        price: latest.close,
        score: confluence.confidenceScore,
        reasons,
        regime: regime.regime,
        riskCheckPassed: true
      });
      combinedSignal = {
        type: 'HOLD',
        price: latest.close,
        timestamp: closedBar.timestamp,
        reason: `Rejected ${stratSig.type}: ${reasons[0]}`,
        diagnostics: confluence.signal.diagnostics
      };
    } else if (stratSig.type !== 'HOLD' && confluence.signal.diagnostics) {
      combinedSignal = {
        ...stratSig,
        diagnostics: {
          ...confluence.signal.diagnostics,
          ...(stratSig.diagnostics || {}),
          verdict: confluence.verdict,
          redFlags: confluence.redFlags,
          caps: confluence.caps,
          pillarScores: confluence.pillarScores
        }
      };
    }

    // Hard Multi-Timeframe (1h+4h) & Bull/Bear Debate Gate: block counter-trend or vetoed entries
    if (combinedSignal.type === 'BUY' || combinedSignal.type === 'SELL') {
      const mtfOpposes =
        (combinedSignal.type === 'BUY' && mtf?.bias === 'BEARISH') ||
        (combinedSignal.type === 'SELL' && mtf?.bias === 'BULLISH');
      if (mtfOpposes) {
        const reason = `MTF (${mtf?.higherTimeframe}) is ${mtf?.bias}, blocking counter-trend ${combinedSignal.type}`;
        this.recordRejection({
          timestamp: Date.now(),
          symbol: sym,
          timeframe: this.state.timeframe,
          strategyId: this.state.strategyId,
          side: combinedSignal.type,
          price: latest.close,
          score: confluence.confidenceScore,
          reasons: [reason],
          regime: regime.regime,
          riskCheckPassed: true
        });
        combinedSignal = {
          type: 'HOLD',
          price: latest.close,
          timestamp: closedBar.timestamp,
          reason,
          diagnostics: combinedSignal.diagnostics
        };
      } else if (closedCandles.length >= 30) {
        const debate = runBullBearDebate(closedCandles, sym, this.state.timeframe);
        const debateOpposes =
          !debate.riskGatePassed ||
          (combinedSignal.type === 'BUY' && debate.verdict === 'BEARISH') ||
          (combinedSignal.type === 'SELL' && debate.verdict === 'BULLISH');
        if (debateOpposes) {
          const reason = `Bull/Bear Debate (${debate.verdict}, net ${debate.netConviction}) blocked ${combinedSignal.type}: ${debate.synthesis}`;
          this.recordRejection({
            timestamp: Date.now(),
            symbol: sym,
            timeframe: this.state.timeframe,
            strategyId: this.state.strategyId,
            side: combinedSignal.type,
            price: latest.close,
            score: confluence.confidenceScore,
            reasons: [reason],
            regime: regime.regime,
            riskCheckPassed: debate.riskGatePassed
          });
          combinedSignal = {
            type: 'HOLD',
            price: latest.close,
            timestamp: closedBar.timestamp,
            reason,
            diagnostics: combinedSignal.diagnostics
          };
        }
      }
    }

    const fused = await this.evaluateNewsFusion(sym, combinedSignal, closedCandles, currentAtr, regime);
    if (fused.blocked) {
      this.recordRejection({
        timestamp: Date.now(),
        symbol: sym,
        timeframe: this.state.timeframe,
        strategyId: this.state.strategyId,
        side: combinedSignal.type,
        price: latest.close,
        score: fused.score,
        reasons: [fused.reason],
        regime: regime.regime,
        riskCheckPassed: true
      });
    }

    const tfBonus = timeframe === '1h' || timeframe === '4h' ? 4 : timeframe === '1d' ? 3 : 0;
    const finalScore = Math.min(100, fused.score + tfBonus);
    const instrument = await this.exchange.getInstrumentConstraints(sym).catch(() => undefined);

    const pillars = confluence.pillarScores;
    const rejText = fused.blocked ? fused.reason : (combinedSignal.type === 'HOLD' ? combinedSignal.reason : 'NONE');
    this.appendLog(
      'SIGNAL',
      `[${new Date(closedBar.timestamp).toISOString()}] ${sym} (${timeframe}) | Regime: ${regime.regime} | Score: ${finalScore}/100 (T:${pillars.trendMacro} V:${pillars.valueVwap} L:${pillars.liquidityStructure} R:${pillars.volumeRvol} M:${pillars.mtfMomentum}) | Action: ${fused.action} | Reason: ${rejText}`
    );

    let mlGateDecision: MlEntryPrediction | null = null;
    if ((fused.action === 'BUY' || fused.action === 'SELL') && sharedMlEntryGate.isEnabled()) {
      const side: 'LONG' | 'SHORT' = fused.action === 'BUY' ? 'LONG' : 'SHORT';
      const candVec = extractSetupFeatures({
        symbol: sym,
        timeframe,
        strategyId: this.state.strategyId,
        candles: closedCandles,
        signal: {
          type: fused.action,
          price: latest.close,
          timestamp: closedBar.timestamp,
          reason: fused.reason,
          stopLoss: fused.stopLoss ?? (side === 'LONG' ? latest.close - 2 * currentAtr : latest.close + 2 * currentAtr),
          takeProfit: fused.takeProfit ?? (side === 'LONG' ? latest.close + 4 * currentAtr : latest.close - 4 * currentAtr)
        },
        orderFlow: orderFlowSnap,
        macroNews: macroSnap,
        executed: false
      });
      if (candVec) {
        mlGateDecision = await sharedMlEntryGate.predictEntry(candVec);
      }
    }

    return {
      sym,
      timeframe,
      candles,
      closedCandles,
      orderFlowSnap,
      macroSnap,
      mlGateDecision,
      latest,
      closedBar,
      mtf,
      atr: currentAtr,
      regime,
      signal: combinedSignal,
      fused,
      instrument,
      score: finalScore
    };
  }

  async tick(): Promise<PaperWorkerState> {
    if (this.isTicking) return this.getState();
    return this.runWithLock(async () => {
      if (this.isTicking) return this.getState();
      this.isTicking = true;

      try {
        // Optional Strategy Arena Auto-Selector (throttled to at most once every 5 minutes per symbol:tf)
        if (this.state.autoSelectStrategy) {
          const arenaKey = `${this.state.symbol}:${this.state.timeframe}`;
          const lastArenaAt = this.lastArenaSelectAt.get(arenaKey) ?? 0;
          if (Date.now() - lastArenaAt >= 300_000) {
            this.lastArenaSelectAt.set(arenaKey, Date.now());
            try {
              const arenaCandles = await this.exchange.fetchCandles(this.state.symbol, this.state.timeframe, 300);
              if (arenaCandles.length >= 120) {
                const arena = runStrategyArena(arenaCandles, this.state.symbol, this.state.timeframe, this.state.settings);
                const currentRank = arena.rankings.find(r => r.strategyId === this.state.strategyId);
                const winner = arena.rankings[0];
                if (
                  winner &&
                  winner.strategyId !== this.state.strategyId &&
                  (!currentRank || winner.arenaScore >= currentRank.arenaScore + 5)
                ) {
                  this.state.strategyId = winner.strategyId;
                  this.state.strategyName = winner.strategyName;
                  this.appendLog(
                    'SIGNAL',
                    `[Arena Auto-Select] Switched to ${winner.strategyName} (Score ${winner.arenaScore} | Regime: ${arena.regime})`
                  );
                }
              }
            } catch {
              // Keep active strategy if arena evaluation fails
            }
          }
        }

        const strategy = createStrategy(this.state.strategyId, this.state.settings);
        this.state.lastTickAt = Date.now();
        this.expireStaleProposals();
        if (this.state.paused && this.state.pauseUntil && Date.now() >= this.state.pauseUntil) {
          this.state.paused = false;
          this.state.pauseUntil = null;
          this.appendLog('INFO', '▶️ Timed pause expired — trading resumed automatically.');
        }

        let macroSnap: MacroNewsSnapshot | null = null;
        if (this.state.newsTradingEnabled !== false) {
          macroSnap = await this.newsEngine.getMacroSnapshot().catch(() => null);
          if (macroSnap) {
            this.state.lastMacroNews = {
              overallRegime: macroSnap.overallRegime,
              gold: macroSnap.buckets.gold.score,
              crypto: macroSnap.buckets.crypto.score,
              india: macroSnap.buckets.india.score,
              updatedAt: macroSnap.updatedAt
            };
          }
        }

        // 1. Evaluate all open portfolio positions in parallel (feed fetch) then manage synchronously
        const openPositionsSnapshot = [...this.state.positions];
        const positionFeeds = await Promise.all(
          openPositionsSnapshot.map(async pos => {
            try {
              const posTf = pos.timeframe || this.state.timeframe;
              const candles = await this.exchange.fetchCandles(pos.symbol, posTf, 260);
              return { pos, candles };
            } catch {
              return { pos, candles: null };
            }
          })
        );

        for (const { pos, candles } of positionFeeds) {
          if (!candles || candles.length < 30) {
            const fallbackPx = await this.exchange.fetchFastPrice(pos.symbol).catch(() => null);
            if (fallbackPx && fallbackPx > 0) {
              this.state.priceBySymbol[pos.symbol] = fallbackPx;
              if (pos.symbol === this.state.symbol) this.state.lastPrice = fallbackPx;
              const estAtr = pos.initialRisk && pos.initialRisk > 0 ? pos.initialRisk : fallbackPx * 0.01;
              this.evaluateOpenPositionBar(
                pos,
                { open: fallbackPx, high: fallbackPx, low: fallbackPx, close: fallbackPx },
                estAtr,
                { type: 'HOLD', price: fallbackPx, timestamp: Date.now(), reason: 'Tick SL/TP supervision' }
              );
            }
            continue;
          }
          const latest = candles[candles.length - 1];
          const atrValues = TechnicalIndicators.getATR(candles, 14);
          const currentAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : latest.close * 0.02;
          const posStrat = pos.strategyId && pos.strategyId !== this.state.strategyId
            ? createStrategy(pos.strategyId, this.state.settings)
            : strategy;
          const sig = posStrat.analyze(candles);
          this.state.priceBySymbol[pos.symbol] = latest.close;
          if (pos.symbol === this.state.symbol) {
            this.state.lastPrice = latest.close;
            this.state.lastSignal = sig;
          }
          const prevBarTs = this.lastPositionBarTs.get(pos.id || pos.symbol);
          if (prevBarTs === undefined || latest.timestamp > prevBarTs) {
            this.lastPositionBarTs.set(pos.id || pos.symbol, latest.timestamp);
            pos.barsHeld = (pos.barsHeld ?? 0) + 1;
          }
          this.evaluateOpenPositionBar(pos, latest, currentAtr, sig);
        }

        // 1b. Evaluate armed retest limit orders & resolve open shadow counterfactuals
        await this.evaluateArmedRetestOrders();

        // 2. Evaluate primary viewed symbol if not holding and not paused
        const primaryDisabled = (this.state.disabledInstruments || []).includes(this.state.symbol);
        if (!this.state.paused && !primaryDisabled && !this.state.positions.some(p => p.symbol === this.state.symbol)) {
          try {
            const evalRes = await this.evaluateCandidateEntry(this.state.symbol, strategy, macroSnap);
            if (evalRes) {
              this.state.lastPrice = evalRes.latest.close;
              this.state.lastSignal = evalRes.signal;
              this.state.lastMarketRegime = evalRes.regime;

              if (!this.state.circuitBreakerTriggered) {
                if (evalRes.fused.action === 'BUY' || evalRes.fused.action === 'SELL') {
                  const side: 'LONG' | 'SHORT' = evalRes.fused.action === 'BUY' ? 'LONG' : 'SHORT';
                  if (this.state.approvalMode) {
                    this.queueHitlProposal({
                      symbol: this.state.symbol,
                      side,
                      timeframe: this.state.timeframe,
                      entryPrice: evalRes.latest.close,
                      stopLoss: evalRes.fused.stopLoss,
                      takeProfit: evalRes.fused.takeProfit,
                      atr: evalRes.atr,
                      convictionScore: evalRes.score,
                      reason: evalRes.fused.reason,
                      regime: evalRes.regime.regime,
                      convictionMultiplier: evalRes.signal.diagnostics?.suggestedRiskMultiplier,
                      idempotencyKey: `${this.state.symbol}:${side}:${evalRes.closedBar.timestamp}`
                    });
                  } else {
                    const opened = this.openPosition(
                      this.state.symbol,
                      side,
                      evalRes.latest.close,
                      evalRes.atr,
                      evalRes.fused.stopLoss,
                      evalRes.fused.takeProfit,
                      evalRes.fused.reason,
                      {
                        setupScore: evalRes.score,
                        regime: evalRes.regime.regime,
                        convictionMultiplier: evalRes.signal.diagnostics?.suggestedRiskMultiplier,
                        instrument: evalRes.instrument,
                        candles: evalRes.closedCandles,
                        orderFlow: evalRes.orderFlowSnap,
                        macroNews: evalRes.macroSnap,
                        mlGateDecision: evalRes.mlGateDecision,
                        diagnostics: evalRes.signal.diagnostics,
                        regimeReport: evalRes.regime,
                        mtf: evalRes.mtf,
                        idempotencyKey: `${this.state.symbol}:${side}:${evalRes.closedBar.timestamp}`
                      }
                    );
                    this.maybeNotifySetupAndWarnings(evalRes, opened);
                  }
                } else {
                  if (evalRes.fused.blocked) {
                    this.appendLog('WARN', evalRes.fused.reason);
                  }
                  this.maybeNotifySetupAndWarnings(evalRes, false);
                }
              }
            }
          } catch {
            // Non-fatal
          }
        }

        // 3. Autonomous Multi-Asset Portfolio Scanner (does NOT hijack user's active chart symbol!)
        const openSlots = this.state.maxConcurrentPositions - this.state.positions.length;
        if (!this.state.paused && openSlots > 0 && this.state.autoRotateMarkets !== false && !this.state.circuitBreakerTriggered) {
          if (Date.now() - this.lastPortfolioScanAt >= 10000) {
            this.lastPortfolioScanAt = Date.now();
            const activeSet = new Set(this.state.positions.map(p => p.symbol));
            const nowMs = Date.now();
            const disabledSet = new Set(this.state.disabledInstruments || []);
            const candidates = (this.state.watchlist || DEFAULT_WATCHLIST).filter(
              s => !activeSet.has(s) && !disabledSet.has(s) && (!isIndianMarketSymbol(s) || getMarketSessionStatus(s, nowMs).isOpen)
            );

            // Multi-timeframe scan across 15m, 1h, 4h, 1d for every candidate symbol
            const scanned = await Promise.all(
              candidates.map(async sym => {
                const tfResults = await Promise.all(
                  DEFAULT_SCAN_TIMEFRAMES.map(tf =>
                    this.evaluateCandidateEntry(sym, strategy, macroSnap, tf).catch(() => null)
                  )
                );
                const validTf = tfResults.filter((r): r is NonNullable<typeof r> => Boolean(r));
                const bestActionable = validTf
                  .filter(r => r.fused.action === 'BUY' || r.fused.action === 'SELL')
                  .sort((a, b) => b.score - a.score)[0];
                return bestActionable || validTf.find(r => r.timeframe === this.state.timeframe) || validTf[0] || null;
              })
            );

            const actionable = scanned
              .filter((r): r is NonNullable<typeof r> => Boolean(r && (r.fused.action === 'BUY' || r.fused.action === 'SELL')))
              .sort((a, b) => b.score - a.score)
              .slice(0, openSlots);

            for (const opp of actionable) {
              const side: 'LONG' | 'SHORT' = opp.fused.action === 'BUY' ? 'LONG' : 'SHORT';
              if (this.state.approvalMode) {
                this.queueHitlProposal({
                  symbol: opp.sym,
                  side,
                  timeframe: opp.timeframe,
                  entryPrice: opp.latest.close,
                  stopLoss: opp.fused.stopLoss,
                  takeProfit: opp.fused.takeProfit,
                  atr: opp.atr,
                  convictionScore: opp.score,
                  reason: `[${opp.timeframe}] ${opp.fused.reason}`,
                  regime: opp.regime.regime,
                  convictionMultiplier: opp.signal.diagnostics?.suggestedRiskMultiplier,
                  idempotencyKey: `${opp.sym}:${opp.timeframe}:${side}:${opp.closedBar.timestamp}`
                });
              } else {
                const opened = this.openPosition(
                  opp.sym,
                  side,
                  opp.latest.close,
                  opp.atr,
                  opp.fused.stopLoss,
                  opp.fused.takeProfit,
                  `[${opp.timeframe}] ${opp.fused.reason}`,
                  {
                    setupScore: opp.score,
                    regime: opp.regime.regime,
                    convictionMultiplier: opp.signal.diagnostics?.suggestedRiskMultiplier,
                    timeframe: opp.timeframe,
                    instrument: opp.instrument,
                    candles: opp.closedCandles,
                    orderFlow: opp.orderFlowSnap,
                    macroNews: opp.macroSnap,
                    mlGateDecision: opp.mlGateDecision,
                    diagnostics: opp.signal.diagnostics,
                    regimeReport: opp.regime,
                    mtf: opp.mtf,
                    idempotencyKey: `${opp.sym}:${opp.timeframe}:${side}:${opp.closedBar.timestamp}`
                  }
                );

                this.maybeNotifySetupAndWarnings(opp, opened);
              }
            }

            for (const cand of scanned) {
              if (cand && cand.fused.action === 'HOLD') {
                this.maybeNotifySetupAndWarnings(cand, false);
              }
            }

            if (actionable.length === 0 && this.state.lastSignal) {
              this.appendLog('SIGNAL', `Portfolio Scan (${this.state.positions.length}/${this.state.maxConcurrentPositions} active): ${this.state.symbol} ${this.state.lastSignal.type} — ${this.state.lastSignal.reason}`);
            }
          }
        }

        this.syncPrimaryPosition();
        this.recomputeEquity(this.state.lastPrice);
        if (openSlots <= 0 && Date.now() - this.lastPortfolioScanAt >= 45000) {
          this.lastPortfolioScanAt = Date.now();
          this.appendLog(
            'SIGNAL',
            `📊 Monitoring ${this.state.positions.length}/${this.state.maxConcurrentPositions} active positions | Unrealized: ${this.state.unrealizedPnl >= 0 ? '+' : ''}$${this.state.unrealizedPnl.toFixed(2)} | Equity: $${this.state.equity.toFixed(2)}`
          );
        }
        const nowMs = Date.now();
        if (nowMs - this.lastHourlyExperimentAt >= 3600_000) {
          this.lastHourlyExperimentAt = nowMs;
          const expSym = isIndianMarketSymbol(this.state.symbol) && !getMarketSessionStatus(this.state.symbol, nowMs).isOpen
            ? 'BTC/USDT'
            : this.state.symbol;
          void this.exchange.fetchCandles(expSym, this.state.timeframe, 260).then(expCandles => {
            if (expCandles.length < 180) return;
            const audit = this.learningCoordinator.runHourlyFailureAuditAndExperiment(
              expCandles,
              expSym,
              this.state.trades,
              this.state.settings
            );
            this.appendLog('INFO', `🧪 [1H EXPERIMENT] ${audit.experiment.summary}`);
            if (this.notifier) {
              const failLines = audit.failingAgents.length > 0
                ? audit.failingAgents.slice(0, 4).map(f => `• <b>${escapeTelegramHtml(f.agent)}</b>: ${f.accuracy}% in ${escapeTelegramHtml(f.worstRegime)} (${escapeTelegramHtml(f.topMistake)})`).join('\n')
                : '• ✅ All tracked agents ≥ 52% accuracy';
              this.trackTelegramDelivery(
                '1H AI EXPERIMENT & FAILURE AUDIT',
                this.notifier.notifyTradeEvent(
                  '1H AI EXPERIMENT & FAILURE AUDIT',
                  `🧪 <b>Symbol:</b> ${escapeTelegramHtml(expSym)} | <b>Failed Trades:</b> ${audit.failedTradesCount}\n` +
                  `<b>Top Mistake:</b> ${escapeTelegramHtml(audit.topMistake)}\n` +
                  `<b>Agent Failure Check:</b>\n${failLines}\n` +
                  `📊 <i>${escapeTelegramHtml(audit.reason)}</i>`
                )
              );
            }
          }).catch(() => {});
        }
        const lastTelegramAt = Math.max(
          this.bootedAt,
          this.lastHeartbeatAt,
          this.notifier?.getLastSentAt() ?? 0
        );
        if (this.notifier && nowMs - lastTelegramAt >= 4 * 3600_000) {
          this.lastHeartbeatAt = nowMs;
          const cbLabel = this.state.circuitBreakerTriggered ? '🛑 CIRCUIT BREAKER' : (this.state.paused ? '⏸️ PAUSED' : '✅ ACTIVE');
          const dayPnl = this.state.riskState?.dailyPnl ?? 0;
          const dayPct = this.state.riskState?.dailyPnlPercent ?? 0;
          this.trackTelegramDelivery(
            'WORKER HEARTBEAT',
            this.notifier.notifyTradeEvent(
              'WORKER HEARTBEAT',
              `🤖 <b>Status:</b> ${cbLabel}\n` +
              `💰 <b>Equity:</b> $${this.state.equity.toFixed(2)} | <b>Daily:</b> ${dayPnl >= 0 ? '+' : ''}$${dayPnl.toFixed(2)} (${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%)\n` +
              `📊 <b>Open Positions:</b> ${this.state.positions.length}/${this.state.maxConcurrentPositions}`
            )
          );
        }
        this.saveState(false);
      } catch (error: any) {
        const msg = error?.message || String(error);
        this.appendLog('ERROR', `Tick failed: ${msg}`);
        this.sendTradeTelegramAlert('SYSTEM ERROR', `⚠️ Tick loop error: <code>${escapeTelegramHtml(msg)}</code>`);
      } finally {
        this.isTicking = false;
      }

      return this.getState();
    });
  }

  getExpectancyStats() {
    const st = this.expectancyTracker.stats();
    const sh = this.expectancyTracker.shadowStats();
    return {
      gradeMode: this.state.settings.gradeMode || 'a-and-aplus',
      buckets: st.buckets,
      disabledBuckets: st.disabledBuckets,
      totals: st.totals,
      autopsy: st.autopsy,
      pendingLimitOrders: (this.state.armedRetestOrders || []).filter(o => o.order.status === 'PENDING'),
      shadows: sh
    };
  }

  getExpectancyAutopsy() {
    return {
      stats: this.expectancyTracker.stats(),
      shadows: this.expectancyTracker.shadowStats(),
      armedRetestOrders: (this.state.armedRetestOrders || []).filter(o => o.order.status === 'PENDING'),
      lastMlGateDecision: this.state.lastMlGateDecision || null
    };
  }

  reEnableExpectancyBucket(key: string): boolean {
    const rec = this.expectancyTracker.reEnableBucket(key);
    if (rec) {
      this.appendLog('INFO', `Re-enabled expectancy bucket: ${key}`);
      this.saveState(false);
      return true;
    }
    return false;
  }

  cancelArmedRetestOrder(orderId: string): boolean {
    const list = this.state.armedRetestOrders || [];
    const target = list.find(o => o.id === orderId && o.order.status === 'PENDING');
    if (!target) return false;
    target.order = { ...target.order, status: 'INVALIDATED', reason: 'Cancelled manually' };
    this.state.armedRetestOrders = list.filter(o => o.order.status === 'PENDING');
    this.saveState(false);
    return true;
  }

  private async evaluateArmedRetestOrders(): Promise<void> {
    const armed = (this.state.armedRetestOrders || []).filter(o => o.order.status === 'PENDING');
    const openShadows = this.expectancyTracker.getShadows().filter(s => !s.outcome || s.outcome.status === 'OPEN');
    const openShadowSyms = new Set(
      openShadows.length > 0 ? openShadows.map(s => s.symbol) : []
    );
    const symbolsToFetch = new Set<string>([...armed.map(a => a.symbol), ...openShadowSyms]);
    if (symbolsToFetch.size === 0) return;

    const candlesBySym = new Map<string, Candle[]>();
    for (const sym of symbolsToFetch) {
      const tf = armed.find(a => a.symbol === sym)?.timeframe || this.state.timeframe;
      const c = await this.exchange.fetchCandles(sym, tf, 80).catch(() => []);
      if (c.length >= 2) candlesBySym.set(sym, c);
    }

    // 1. Evaluate pending armed retest orders strictly against new bars
    if (armed.length > 0) {
      const remaining: ArmedRetestOrder[] = [];
      for (const item of armed) {
        const candles = candlesBySym.get(item.symbol);
        if (!candles || candles.length < 2) {
          remaining.push(item);
          continue;
        }
        const newBars = candles.filter(b => b.timestamp > item.lastBarTimestamp).sort((a, b) => a.timestamp - b.timestamp);
        if (newBars.length === 0) {
          remaining.push(item);
          continue;
        }
        let curOrder = item.order;
        let seq = item.barSequence;
        let lastTs = item.lastBarTimestamp;
        let filled = false;
        const costRates = resolveSymbolCostRates(item.symbol, this.state.settings);
        const roundTripCostFrac = (costRates.feeBps * 2 + costRates.slippageBps * 2 + costRates.spreadBps) / 10_000;

        for (const bar of newBars) {
          seq += 1;
          lastTs = bar.timestamp;
          const ev = evaluatePendingOrder(
            curOrder,
            { index: seq, open: bar.open, high: bar.high, low: bar.low, close: bar.close },
            { costRate: roundTripCostFrac }
          );
          curOrder = ev.order;
          if (ev.status === 'FILLED' && ev.fillPrice !== undefined) {
            filled = true;
            const opened = this.openPosition(
              item.symbol,
              item.order.plan.direction,
              ev.fillPrice,
              item.atr,
              item.order.plan.stopLoss,
              item.order.plan.takeProfit,
              `[RETEST FILL ${item.grade}] ${item.reason}`,
              {
                setupScore: item.setupScore,
                regime: item.regime,
                timeframe: item.timeframe,
                grade: item.grade,
                bucketTag: item.bucketTag,
                bypassRetestArm: true,
                isManual: false,
                idempotencyKey: `retest:${item.id}`
              }
            );
            this.appendLog(
              opened ? 'TRADE' : 'WARN',
              `[RETEST ${opened ? 'FILLED' : 'BLOCKED'}] ${item.order.plan.direction} ${item.symbol} @ ${ev.fillPrice.toFixed(4)} (${ev.reason})`
            );
            break;
          }
          if (ev.status !== 'PENDING') {
            this.appendLog('SIGNAL', `[RETEST ${ev.status}] ${item.symbol}: ${ev.reason}`);
            break;
          }
        }
        if (!filled && curOrder.status === 'PENDING') {
          remaining.push({ ...item, order: curOrder, barSequence: seq, lastBarTimestamp: lastTs });
        }
      }
      this.state.armedRetestOrders = remaining;
    }

    // 2. Resolve open shadow counterfactual trades (Triple-Barrier style against post-signal bars)
    try {
      if (openShadows.length > 0) {
        for (const rec of openShadows) {
          const candles = candlesBySym.get(rec.symbol);
          if (!candles || candles.length === 0) continue;
          const recAt = typeof rec.recordedAt === 'number' ? rec.recordedAt : Date.parse(String(rec.recordedAt));
          const postBars = candles.filter(b => Number.isFinite(recAt) && b.timestamp > recAt);
          if (postBars.length === 0) continue;
          const outcome = this.expectancyTracker.scoreShadow(rec, postBars, { maxBars: 24 });
          if (outcome.status !== 'OPEN') {
            this.expectancyTracker.resolveShadow(rec.id, outcome);
          }
        }
      }
    } catch { /* non-blocking shadow scoring */ }
  }
}
