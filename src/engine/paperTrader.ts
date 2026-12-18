import path from 'path';
import { ExchangeConnector } from '../connectors/exchange';
import { isIndianMarketSymbol } from '../connectors/indianMarket';
import { OrderFlowConnector } from '../connectors/orderFlowConnector';
import { TechnicalIndicators } from '../indicators';
import { createStrategy } from '../strategies';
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
import { EconomicNewsEngine, MacroNewsSnapshot } from '../news';
import { RiskConfig, RiskManager, RiskProfileName } from './riskManager';
import { resolveSymbolCostRates } from './costModel';
import { ExecutionEngine } from './executionEngine';
import { IncrementalPortfolioEngine } from './portfolioEngine';
import { runStrategyArena } from './strategyArena';
import { globalPerfMonitor } from '../monitoring/perfMonitor';
import { CouncilDecision, MultiAgentTradingCouncil } from '../agents/tradingCouncil';
import { TradeIntelligenceEngine } from '../analytics/tradeIntelligence';
import { ContinuousLearningCoordinator } from '../learning/learningCoordinator';
import { getMarketSessionStatus, MarketIntelligenceEngine, MarketRegimeReport } from '../intelligence/marketRegime';
import { ConfluenceEntryEngine, MtfContext } from './confluenceEngine';
import { gradeCandidate, retestZoneFromDiagnostics, sessionLabelFor } from './gradeGate';
import { correlatedConflict, evaluateRelativeStrength, GradeResult } from './setupGrading';
import { createPendingLimitOrder, entryModeForGrade, evaluatePendingOrder, PendingLimitOrder, planRetestEntry, RetestPlan } from './retestEntry';
import { timeStopDecision, validateNoAverageLoser, validateStopChange } from './exitAutopsy';
import { dailyTradeCapCheck, drawdownSizeMultiplier, ExpectancyTracker } from './expectancyTracker';
import { computeRoundTripCostFrac } from './costModel';

export interface PendingEntry {
  symbol: string;
  side: 'LONG' | 'SHORT';
  plan: RetestPlan;
  order: PendingLimitOrder;
  barCounter: number;
  lastBarTimestamp: number;
  grade: 'A+' | 'A' | 'B' | 'C';
  sizeMultiplier: number;
  setupFamily: string;
  sessionLabel: string;
  pillarsPassed: string[];
  atr: number;
  reason: string;
  setupScore: number;
  regime: string;
}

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
  'XRP/USDT',
  'NIFTY50',
  'BANKNIFTY',
  'SENSEX',
  'FINNIFTY'
];

export interface PaperWorkerState {
  running: boolean;
  paused?: boolean;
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
  pendingLimitOrders?: PendingEntry[];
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
  private enteredBarKeys = new Set<string>();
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
  private expectancy: ExpectancyTracker;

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
    this.executionEngine = new ExecutionEngine(900_000);
    this.tradeIntelligence = new TradeIntelligenceEngine(stateDir);
    this.expectancy = new ExpectancyTracker(path.join(stateDir, 'expectancy.json'));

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
      this.state.maxConcurrentPositions = this.state.settings.maxOpenPositions || DEFAULT_STRATEGY_SETTINGS.maxOpenPositions || 1;
    }
    if (!this.state.targetEquity || this.state.targetEquity < 1000) {
      this.state.targetEquity = 100000;
    }

    // A persisted non-empty watchlist is authoritative: do NOT re-union it
    // with DEFAULT_WATCHLIST, or symbols removed via updateWatchlist would
    // resurrect on every boot. Defaults apply only when empty/missing.
    const existingWl = Array.isArray(this.state.watchlist)
      ? this.state.watchlist.filter(s => typeof s === 'string' && s.trim().length > 0)
      : [];
    this.state.watchlist = existingWl.length > 0 ? [...new Set(existingWl)] : [...DEFAULT_WATCHLIST];

    if (!Array.isArray(this.state.positions)) {
      this.state.positions = this.state.position ? [{ ...this.state.position, side: this.state.position.side || 'LONG' }] : [];
    }
    if (!this.state.priceBySymbol) {
      this.state.priceBySymbol = {};
    }
    if (!Array.isArray(this.state.orders)) {
      this.state.orders = [];
    }
    if (!Array.isArray(this.state.pendingLimitOrders)) this.state.pendingLimitOrders = [];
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

    const riskCfg: Partial<RiskConfig> = {
      riskPerTradePercent: this.state.settings.riskPerTradePercent ?? 0.5,
      maxDailyLossPercent: this.state.maxDailyLossPercent ?? this.state.settings.maxDailyLossPercent ?? 2.0,
      maxDailyTrades: this.state.settings.maxDailyTrades ?? DEFAULT_STRATEGY_SETTINGS.maxDailyTrades,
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
      autoRotateMarkets: true,
      newsTradingEnabled: true,
      maxConcurrentPositions: DEFAULT_STRATEGY_SETTINGS.maxOpenPositions ?? 1,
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
        maxDailyTrades: this.state.settings.maxDailyTrades ?? DEFAULT_STRATEGY_SETTINGS.maxDailyTrades,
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

  getExpectancyStats() {
    return {
      generatedAt: new Date().toISOString(),
      gradeMode: this.state.settings.gradeMode ?? 'a-and-aplus',
      pendingLimitOrders: (this.state.pendingLimitOrders || []).map(o => ({
        symbol: o.symbol, side: o.side, grade: o.grade,
        limitPrice: o.plan.limitPrice, stopLoss: o.plan.stopLoss,
        takeProfit: o.plan.takeProfit, expiryBars: o.plan.expiryBars,
        barsWaited: o.barCounter
      })),
      ...this.expectancy.stats(),
      shadows: this.expectancy.shadowStats(),
      loadWarning: this.expectancy.loadWarning
    };
  }

  // ── Operator controls (Telegram): manual close / flatten / pending /
  //    watchlist / settings patch / open shadows. Paper only: these reuse
  //    closePositionBySymbol + riskManager, never bypass risk or A+ gates.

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
      const pendingCount = (this.state.pendingLimitOrders || []).length;
      if (symbols.length === 0 && pendingCount === 0) {
        return { ok: true, text: 'Flatten: no positions open and no pending limit orders to cancel.' };
      }
      // Sequential closes without per-close saves; one save at the end so a
      // mid-flatten write cannot persist a half-flattened book as final.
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
  ): { ok: boolean; text: string; cancelled: number; cancelledEntries: PendingEntry[] } {
    const pending = this.state.pendingLimitOrders || [];
    const describe = (o: PendingEntry, i: number) =>
      `${i + 1}. ${o.side} ${o.symbol} grade ${o.grade} limit ${o.plan.limitPrice}`;
    const listText = pending.length ? pending.map(describe).join('\n') : '(none)';
    const raw = idOrAll === undefined || idOrAll === null ? '' : String(idOrAll).trim();

    let targets: PendingEntry[];
    if (raw === '' || raw.toLowerCase() === 'all') {
      if (pending.length === 0) {
        return { ok: true, text: 'No pending limit orders to cancel.', cancelled: 0, cancelledEntries: [] };
      }
      targets = [...pending];
    } else if (/^\d+$/.test(raw)) {
      // 1-based index in the same order getExpectancyStats lists them.
      const idx = Number(raw) - 1;
      if (idx < 0 || idx >= pending.length) {
        return {
          ok: false,
          text: `No pending limit order #${raw}. Pending:\n${listText}`,
          cancelled: 0,
          cancelledEntries: []
        };
      }
      targets = [pending[idx]];
    } else {
      const normalized = normalizeSymbolPair(raw);
      targets = pending.filter(o => o.symbol === normalized || normalizeSymbolPair(o.symbol) === normalized);
      if (targets.length === 0) {
        return {
          ok: false,
          text: `No pending limit order for ${normalized}. Pending:\n${listText}`,
          cancelled: 0,
          cancelledEntries: []
        };
      }
    }

    const targetSet = new Set(targets);
    this.state.pendingLimitOrders = pending.filter(o => !targetSet.has(o));
    const cancelledText = targets
      .map(o => `${o.side} ${o.symbol} grade ${o.grade} limit ${o.plan.limitPrice}`)
      .join('; ');
    const remaining = this.state.pendingLimitOrders;
    return {
      ok: true,
      text: `Cancelled ${targets.length} pending limit order(s): ${cancelledText}.`
        + (remaining.length ? `\nStill pending:\n${remaining.map(describe).join('\n')}` : ' None remaining.'),
      cancelled: targets.length,
      cancelledEntries: targets
    };
  }

  cancelPendingLimitOrders(idOrAll?: string): { ok: boolean; text: string; cancelled: number } {
    const { ok, text, cancelled } = this.cancelPendingLimitOrdersInternal(idOrAll);
    if (cancelled > 0) {
      this.appendLog('INFO', `Operator cancelled ${cancelled} pending limit order(s)${idOrAll ? ` (${idOrAll})` : ''}.`);
      this.saveState();
    }
    return { ok, text, cancelled };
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
        return { ok: false, text: `Watchlist is full (20 symbols max) — remove one before adding ${normalized}. Watchlist: ${current.join(', ')}.`, watchlist: [...current] };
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
    // Whitelist + clamps mirror server parseSettings, but merged over the
    // CURRENT settings (not defaults); unknown/invalid keys are ignored so
    // a partial Telegram patch can never silently reset a protection.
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

    // Sync only the patched risk-relevant fields into the risk manager,
    // then write its sanitized values back so settings and risk agree.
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
    const open = this.expectancy.getShadows()
      .filter(s => !s.outcome || s.outcome.status === 'OPEN')
      .sort((a, b) => recordedAtMs(b.recordedAt) - recordedAtMs(a.recordedAt));
    const capped = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 10;
    return open.slice(0, capped);
  }

  private recordShadowSetup(args: {
    symbol: string; side: 'LONG' | 'SHORT'; entry: number;
    stopLoss?: number; takeProfit?: number; grade: 'A+' | 'A' | 'B' | 'C';
    setupFamily: string; sessionLabel: string; regime: string;
    pillarsPassed: string[]; reason: string;
  }): void {
    if (!args.stopLoss || !args.takeProfit) return;
    try {
      this.expectancy.recordShadow({
        id: `shadow:${args.symbol}:${args.side}:${Date.now()}`,
        recordedAt: Date.now(),
        direction: args.side,
        entry: args.entry,
        stopLoss: args.stopLoss,
        takeProfit: args.takeProfit,
        reason: args.reason,
        setupFamily: args.setupFamily,
        grade: args.grade,
        session: args.sessionLabel,
        regime: args.regime,
        symbol: args.symbol,
        pillarsPassed: args.pillarsPassed
      });
    } catch { /* shadow journal must never break trading */ }
  }

  /** Score open shadows for a symbol against bars after they were recorded. */
  private resolveShadowsForSymbol(symbol: string, candles: Candle[]): void {
    try {
      for (const shadow of this.expectancy.getShadows()) {
        if (shadow.symbol !== symbol || (shadow.outcome && shadow.outcome.status !== 'OPEN')) continue;
        const recordedAt = typeof shadow.recordedAt === 'number' ? shadow.recordedAt : Date.parse(String(shadow.recordedAt));
        const bars = candles.filter(c => c.timestamp > recordedAt);
        if (bars.length === 0) continue;
        const score = this.expectancy.scoreShadow(shadow, bars, { maxBars: 48 });
        if (score.status !== 'OPEN') {
          this.expectancy.resolveShadow(shadow.id, {
            status: score.status,
            realizedR: score.realizedR,
            resolvedAt: score.resolvedAt ?? Date.now()
          });
        }
      }
    } catch { /* non-fatal */ }
  }

  /** Advance pending retest limit orders by one new closed bar each. */
  private async processPendingLimitOrders(): Promise<void> {
    const pending = this.state.pendingLimitOrders || [];
    if (pending.length === 0 || this.state.paused || this.state.circuitBreakerTriggered) return;
    const remaining: PendingEntry[] = [];
    for (const entry of pending) {
      try {
        const candles = await this.exchange.fetchCandles(entry.symbol, this.state.timeframe, 60);
        const closed = candles.length > 1 ? candles.slice(0, -1) : candles;
        const bar = closed[closed.length - 1];
        if (!bar || bar.timestamp <= entry.lastBarTimestamp) { remaining.push(entry); continue; }
        entry.lastBarTimestamp = bar.timestamp;
        entry.barCounter += 1;
        const costRate = computeRoundTripCostFrac(resolveSymbolCostRates(entry.symbol, this.state.settings));
        const result = evaluatePendingOrder(entry.order, {
          index: entry.barCounter, open: bar.open, high: bar.high, low: bar.low, close: bar.close
        }, { costRate });
        entry.order = result.order;
        if (result.status === 'PENDING') { remaining.push(entry); continue; }
        if (result.status === 'FILLED' && result.fillPrice !== undefined) {
          const opened = this.openPosition(
            entry.symbol, entry.side, result.fillPrice, entry.atr,
            entry.plan.stopLoss, entry.plan.takeProfit,
            `[Grade ${entry.grade} retest fill] ${entry.reason}`,
            {
              setupScore: entry.setupScore, regime: entry.regime,
              grade: entry.grade, sizeMultiplier: entry.sizeMultiplier,
              setupFamily: entry.setupFamily, sessionLabel: entry.sessionLabel,
              pillarsPassed: entry.pillarsPassed,
              idempotencyKey: `${entry.symbol}:${entry.side}:retest:${bar.timestamp}`
            }
          );
          this.appendLog('TRADE', `Retest limit ${entry.side} ${entry.symbol} filled @ ${result.fillPrice} — ${opened ? 'opened' : 'blocked by risk/guards'}.`);
        } else {
          this.appendLog('SIGNAL', `Retest limit ${entry.side} ${entry.symbol} ${result.status}: ${result.reason}`);
          this.recordShadowSetup({
            symbol: entry.symbol, side: entry.side, entry: entry.plan.limitPrice,
            stopLoss: entry.plan.stopLoss, takeProfit: entry.plan.takeProfit,
            grade: entry.grade, setupFamily: entry.setupFamily,
            sessionLabel: entry.sessionLabel, regime: entry.regime,
            pillarsPassed: entry.pillarsPassed,
            reason: `retest ${result.status}: ${result.reason}`
          });
        }
      } catch {
        remaining.push(entry);
      }
    }
    this.state.pendingLimitOrders = remaining;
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
      this.state.maxConcurrentPositions = Math.min(5, Math.max(1, Number(options.maxConcurrentPositions)));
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
        maxDailyTrades: this.state.settings.maxDailyTrades ?? DEFAULT_STRATEGY_SETTINGS.maxDailyTrades,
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

  pause(reason = 'Paused by operator'): PaperWorkerState {
    this.state.paused = true;
    this.appendLog('WARN', `Trading PAUSED: ${reason}`);
    this.saveState();
    return this.getState();
  }

  resume(): PaperWorkerState {
    this.state.paused = false;
    this.appendLog('INFO', 'Trading RESUMED by operator.');
    this.saveState();
    return this.getState();
  }

  triggerEmergencyShutdown(reason = 'Emergency shutdown triggered'): PaperWorkerState {
    this.riskManager.triggerEmergencyShutdown(reason);
    this.state.circuitBreakerTriggered = true;
    this.state.paused = true;
    this.appendLog('RISK', `🚨 EMERGENCY SHUTDOWN: ${reason}`);
    void this.notifier?.notifyTradeEvent('EMERGENCY SHUTDOWN', `🛑 Trading halted: <b>${reason}</b>`);
    this.saveState();
    return this.getState();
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
    const pos = this.state.positions.find(p => p.symbol === targetSym);
    if (!pos) {
      throw new Error(`No open position for ${targetSym} to update TP/SL targets.`);
    }

    const side = pos.side || 'LONG';
    const refPrice = this.state.priceBySymbol[pos.symbol] || this.state.lastPrice || pos.entryPrice;
    let nextSl = pos.stopLoss;
    let nextTp = pos.takeProfit;
    let targetsChanged = false;

    if (opts.stopLoss !== undefined && Number(opts.stopLoss) > 0) {
      nextSl = Number(opts.stopLoss); targetsChanged = true;
    } else if (opts.slPercent !== undefined && Number(opts.slPercent) > 0) {
      nextSl = side === 'LONG'
        ? refPrice * (1 - Number(opts.slPercent) / 100)
        : refPrice * (1 + Number(opts.slPercent) / 100);
      targetsChanged = true;
    }
    if (opts.takeProfit !== undefined && Number(opts.takeProfit) > 0) {
      nextTp = Number(opts.takeProfit); targetsChanged = true;
    } else if (opts.tpPercent !== undefined && Number(opts.tpPercent) > 0) {
      nextTp = side === 'LONG'
        ? refPrice * (1 + Number(opts.tpPercent) / 100)
        : refPrice * (1 - Number(opts.tpPercent) / 100);
      targetsChanged = true;
    } else if (opts.riskRewardRatio !== undefined && Number(opts.riskRewardRatio) >= 1 && nextSl) {
      const risk = Math.max(1e-8, Math.abs(pos.entryPrice - nextSl));
      nextTp = side === 'LONG'
        ? pos.entryPrice + risk * Number(opts.riskRewardRatio)
        : pos.entryPrice - risk * Number(opts.riskRewardRatio);
      targetsChanged = true;
    }
    if (targetsChanged && pos.stopLoss !== undefined && nextSl !== undefined && nextSl !== pos.stopLoss) {
      const stopCheck = validateStopChange(pos.stopLoss, nextSl, side);
      if (!stopCheck.allowed) {
        throw new Error(`Target update rejected: ${stopCheck.reason} (never widen a stop)`);
      }
    }
    if (targetsChanged) {
      const directionOk = nextSl !== undefined && nextTp !== undefined &&
        (side === 'LONG'
          ? nextTp > pos.entryPrice && nextSl < nextTp
          : nextTp < pos.entryPrice && nextSl > nextTp);
      const riskDist = nextSl !== undefined ? Math.abs(pos.entryPrice - nextSl) : 0;
      const rewardDist = nextTp !== undefined ? Math.abs(nextTp - pos.entryPrice) : 0;
      const minRr = this.state.settings.minRiskRewardRatio ?? 2.0;
      // A stop already locked at/above entry (LONG) has no residual risk;
      // otherwise the updated targets must still pay the minimum R:R.
      const riskLocked = side === 'LONG' ? (nextSl ?? 0) >= pos.entryPrice : (nextSl ?? Infinity) <= pos.entryPrice;
      if (!directionOk || (!riskLocked && (riskDist <= 0 || rewardDist / riskDist < minRr))) {
        throw new Error(`Target update rejected: SL/TP must keep >= 1:${minRr} R:R vs entry ${pos.entryPrice}`);
      }
      pos.stopLoss = nextSl;
      pos.takeProfit = nextTp;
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

  private sendTradeTelegramAlert(title: string, details: string): void {
    if (!this.notifier) return;
    const cfg = this.notifier.getPublicConfig();
    if (!cfg.enabled || !cfg.configured) return;
    void this.notifier.notifyTradeEvent(title, details).then(res => {
      if (res && !res.ok && res.error) {
        this.appendLog('WARN', `Telegram alert failed (${title}): ${res.error}`);
      }
    }).catch(() => {
      // Ignore unexpected rejection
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
      setupScore?: number; regime?: string; idempotencyKey?: string; convictionMultiplier?: number;
      grade?: 'A+' | 'A' | 'B' | 'C'; sizeMultiplier?: number;
      setupFamily?: string; sessionLabel?: string; pillarsPassed?: string[];
    }
  ): boolean {
    if (this.state.paused) {
      this.appendLog('WARN', `Trading paused: blocked ${side} ${symbol}.`);
      return false;
    }
    if (meta?.idempotencyKey && this.enteredBarKeys.has(meta.idempotencyKey)) {
      this.appendLog('WARN', `Blocked ${side} ${symbol}: already entered on this signal bar (${meta.idempotencyKey}).`);
      return false;
    }

    if (stopLoss === undefined || takeProfit === undefined ||
        !Number.isFinite(stopLoss) || !Number.isFinite(takeProfit)) {
      this.appendLog('RISK', `Blocked ${side} ${symbol}: entry signal has no explicit SL/TP (exit signals never open positions).`);
      return false;
    }
    const sl = stopLoss;
    const tp = takeProfit;

    // Top-tier guards (strengthen only; manual/webhook entries without a
    // grade still pass through RiskManager below).
    let gradeSizeScale = meta?.sizeMultiplier ?? 1;
    if (meta?.grade === 'B' || meta?.grade === 'C') {
      this.appendLog('RISK', `Blocked ${side} ${symbol}: grade ${meta.grade} is shadow-only.`);
      return false;
    }
    const avgCheck = validateNoAverageLoser(this.state.positions, { symbol, direction: side }, { strict: false });
    if (!avgCheck.allowed) {
      this.appendLog('RISK', `Blocked ${side} ${symbol}: ${avgCheck.reason}`);
      return false;
    }
    const corr = correlatedConflict(this.state.positions, { symbol, direction: side });
    if (corr.conflict) {
      if (meta?.grade !== 'A+') {
        this.appendLog('RISK', `Blocked ${side} ${symbol}: correlation cap — ${corr.reason}`);
        return false;
      }
      gradeSizeScale *= 0.5;
      this.appendLog('RISK', `Correlation cap: A+ ${side} ${symbol} sized at half (${corr.reason}).`);
    }
    if (meta?.grade) {
      const nowMs = Date.now();
      const dayStart = new Date(nowMs); dayStart.setUTCHours(0, 0, 0, 0);
      const tradesToday = this.state.trades.filter(t => t.exitTime >= dayStart.getTime()).length +
        this.state.positions.filter(pos => pos.entryTime >= dayStart.getTime()).length;
      let consecutiveLosses = 0;
      for (const t of this.state.trades) { if (t.pnl < 0) consecutiveLosses++; else break; }
      const lastLoss = this.state.trades.find(t => t.pnl < 0);
      const cap = dailyTradeCapCheck({
        tradesToday,
        maxPerDay: this.state.settings.maxGradeTradesPerDay ?? 3,
        consecutiveLosses,
        minutesSinceLastLoss: lastLoss ? (nowMs - lastLoss.exitTime) / 60000 : undefined
      });
      if (!cap.allowed) {
        this.appendLog('RISK', `Blocked ${side} ${symbol}: ${cap.reason}`);
        return false;
      }
      const weekAgo = nowMs - 7 * 24 * 3600_000;
      const weeklyPnl = this.state.trades.filter(t => t.exitTime >= weekAgo).reduce((a, t) => a + t.pnl, 0);
      const weeklyPct = this.state.initialBalance > 0 ? (weeklyPnl / this.state.initialBalance) * 100 : 0;
      gradeSizeScale *= drawdownSizeMultiplier(weeklyPct);
    }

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

    const sizing = this.riskManager.calculatePositionSize({
      equity: this.state.equity,
      availableCash: this.state.cashBalance,
      entryPrice: price,
      stopLoss: sl,
      openPositions: this.state.positions,
      feeBps: costRates.feeBps,
      slippageBps: costRates.slippageBps + (costRates.spreadBps / 2),
      convictionMultiplier: meta?.convictionMultiplier,
      sizeMultiplier: gradeSizeScale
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
        atr,
        stopLoss: sl,
        takeProfit: tp,
        reason: reason || 'Signal',
        idempotencyKey: meta?.idempotencyKey,
        strategyId: this.state.strategyId,
        timeframe: this.state.timeframe,
        setupScore: meta?.setupScore,
        regime: meta?.regime
      },
      this.state.settings
    );

    this.recordOrder(execResult.order);

    if (!execResult.executed || !execResult.position) {
      this.appendLog('WARN', `Order rejected for ${side} ${symbol}: ${execResult.order.rejectionReason || 'Execution failed'}`);
      return false;
    }

    if (meta?.idempotencyKey) {
      this.enteredBarKeys.add(meta.idempotencyKey);
      if (this.enteredBarKeys.size > 500) {
        const oldest = this.enteredBarKeys.values().next().value;
        if (oldest) this.enteredBarKeys.delete(oldest);
      }
    }
    this.state.cashBalance += execResult.cashDelta;
    this.state.priceBySymbol[symbol] = execResult.position.entryPrice;
    if (meta?.grade) {
      execResult.position.grade = meta.grade;
      execResult.position.setupFamily = meta.setupFamily;
      execResult.position.sessionLabel = meta.sessionLabel;
      execResult.position.pillarsPassed = meta.pillarsPassed;
      execResult.position.mfeR = 0;
      execResult.position.maeR = 0;
      execResult.position.barsHeld = 0;
    }
    this.state.positions.push(execResult.position);
    this.riskManager.recordTradeOpened(this.state.equity);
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
      `PAIR: ${symbol} | TF: ${this.state.timeframe} | DIRECTION: ${side} | ENTRY: ${execResult.position.entryPrice.toFixed(2)} | SL: ${sl.toFixed(2)} | TP: ${tp.toFixed(2)} | R:R 1:${rrCalc.toFixed(2)} | RISK: $${sizing.riskUsd.toFixed(2)} | CONFIRMATION: ${reason || 'Chart Confluence'} | COUNCIL DECISION: ${side} EXECUTED`
    );
    if (this.notifier) {
      const openHtml = formatTradeOpenedHtml({
        position: execResult.position,
        exchange: this.exchange.getExchangeName(),
        timeframe: this.state.timeframe,
        strategyName: this.state.strategyName,
        expectedRiskUsd: sizing.riskUsd,
        tp1Price,
        equity: this.state.equity,
        availableBalance: this.state.cashBalance,
        marginUsed,
        reason,
        council: councilSnap
      });
      void this.notifier.sendFormattedHtml(openHtml, `OPEN:${execResult.position.id || symbol}:${execResult.position.entryTime}`);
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
    if (pos.grade) {
      closeRes.trade.grade = pos.grade;
      closeRes.trade.setupFamily = pos.setupFamily;
      closeRes.trade.sessionLabel = pos.sessionLabel;
      closeRes.trade.pillarsPassed = pos.pillarsPassed;
      closeRes.trade.mfeR = pos.mfeR;
      closeRes.trade.maeR = pos.maeR;
      const realizedR = closeRes.trade.rMultiple ?? 0;
      closeRes.trade.captureRatio = pos.mfeR && pos.mfeR > 0 ? realizedR / pos.mfeR : null;
    }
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

    if (closeRes.remainingPosition) {
      this.state.positions[idx] = closeRes.remainingPosition;
    } else {
      this.state.positions.splice(idx, 1);
      this.recomputeEquity(exitPrice);
      this.riskManager.recordTradeClosed(closeRes.trade.pnl, this.state.equity);
      if (pos.grade && pos.setupFamily && pos.sessionLabel) {
        try {
          this.expectancy.recordClosed({
            id: closeRes.trade.id || `${pos.symbol}:${closeRes.trade.exitTime}`,
            closedAt: closeRes.trade.exitTime,
            setupFamily: pos.setupFamily,
            grade: pos.grade,
            session: pos.sessionLabel,
            regime: pos.regime || 'UNKNOWN',
            symbol: pos.symbol,
            pillarsPassed: pos.pillarsPassed,
            realizedR: closeRes.trade.rMultiple ?? 0,
            pnl: closeRes.trade.pnl + (pos.partialRealizedPnl || 0),
            won: closeRes.trade.pnl + (pos.partialRealizedPnl || 0) > 0,
            mfeR: pos.mfeR,
            maeR: pos.maeR
          });
        } catch { /* expectancy journal must never break trading */ }
      }
    }

    this.syncPrimaryPosition();
    this.recomputeEquity(exitPrice);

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
      void this.notifier.sendFormattedHtml(closedHtml, `CLOSE:${closeRes.trade.id || pos.symbol}:${closeRes.trade.exitTime}`);
    }
  }

  private recomputeEquity(fallbackPrice?: number): void {
    let totalLockedAndUnrealized = 0;
    let totalUnrealized = 0;
    let totalCostBasis = 0;

    for (const pos of this.state.positions) {
      const mark = this.state.priceBySymbol[pos.symbol] ?? (pos.symbol === this.state.symbol ? fallbackPrice : undefined) ?? pos.entryPrice;
      const side = pos.side || 'LONG';
      const costBasis = pos.amount * pos.entryPrice;
      const entryFee = pos.entryFeePaid || 0;
      const unrealized = side === 'LONG'
        ? (mark - pos.entryPrice) * pos.amount
        : (pos.entryPrice - mark) * pos.amount;
      totalCostBasis += costBasis;
      totalUnrealized += unrealized;
      totalLockedAndUnrealized += costBasis + entryFee + unrealized;
    }

    this.state.unrealizedPnl = totalUnrealized;
    this.state.unrealizedPnlPercent = totalCostBasis > 0 ? (totalUnrealized / totalCostBasis) * 100 : 0;
    this.state.equity = this.state.cashBalance + totalLockedAndUnrealized;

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
        void this.notifier?.notifyTradeEvent('CIRCUIT BREAKER TRIGGERED', `🛡️ <b>Trading Halted</b>\n${escapeTelegramHtml(reason)}`);
      }
    } else if (wasCircuitBreaker) {
      this.state.circuitBreakerTriggered = false;
      this.appendLog('INFO', `New trading day (${riskSnap.dayKey}): daily circuit breaker automatically cleared.`);
      void this.notifier?.notifyTradeEvent('CIRCUIT BREAKER CLEARED', `✅ <b>New Trading Day (${escapeTelegramHtml(riskSnap.dayKey)})</b>\nDaily circuit breaker auto-cleared. Trading resumed.`);
    }
  }

  private async fetchMtfContext(symbol: string): Promise<MtfContext | null> {
    const htf = getHigherTimeframe(this.state.timeframe);
    if (htf === this.state.timeframe) return null;
    try {
      const candles = await this.exchange.fetchCandles(symbol, htf, 120);
      if (candles.length < 30) return null;
      const closed = candles.slice(0, -1);
      const ema9 = TechnicalIndicators.getEMA(closed, 9);
      const ema21 = TechnicalIndicators.getEMA(closed, 21);
      const vwap = TechnicalIndicators.getSessionVWAP(closed);
      const last = closed[closed.length - 1];
      const f = ema9[ema9.length - 1] ?? last.close;
      const s = ema21[ema21.length - 1] ?? last.close;
      const v = vwap[vwap.length - 1]?.vwap ?? last.close;
      let bias: MtfContext['bias'] = 'NEUTRAL';
      if (f > s && last.close >= v) bias = 'BULLISH';
      else if (f < s && last.close < v) bias = 'BEARISH';
      return { higherTimeframe: htf, bias };
    } catch {
      return null;
    }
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
              void this.notifier.notifyTradeEvent(
                '1H AI EXPERIMENT & FAILURE AUDIT',
                `🧪 <b>Symbol:</b> ${escapeTelegramHtml(expSym)} | <b>Failed Trades:</b> ${audit.failedTradesCount}\n` +
                `<b>Top Mistake:</b> ${escapeTelegramHtml(audit.topMistake)}\n` +
                `<b>Agent Failure Check:</b>\n${failLines}\n` +
                `📊 <i>${escapeTelegramHtml(audit.reason)}</i>`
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
          void this.notifier.notifyTradeEvent(
            'WORKER HEARTBEAT',
            `🤖 <b>Status:</b> ${cbLabel}\n` +
            `💰 <b>Equity:</b> $${this.state.equity.toFixed(2)} | <b>Daily:</b> ${dayPnl >= 0 ? '+' : ''}$${dayPnl.toFixed(2)} (${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%)\n` +
            `📊 <b>Open Positions:</b> ${this.state.positions.length}/${this.state.maxConcurrentPositions}`
          );
        }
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
              : (quantSignal.stopLoss ?? (livePrice - 2 * currentAtr));
          const slRef = customSl;
          const customTp = (payload.takeProfit && Number(payload.takeProfit) > 0)
            ? Number(payload.takeProfit)
            : (payload.tpPercent && Number(payload.tpPercent) > 0)
              ? livePrice * (1 + Number(payload.tpPercent) / 100)
              : (payload.riskRewardRatio && Number(payload.riskRewardRatio) >= 1)
                ? livePrice + Math.abs(livePrice - slRef) * Number(payload.riskRewardRatio)
                : (quantSignal.takeProfit ?? (livePrice + Math.abs(livePrice - slRef) * Math.max(this.state.settings.minRiskRewardRatio ?? 2.0, this.state.settings.riskRewardRatio || 2.2)));

          this.openPosition(
            normalizedSymbol,
            'LONG',
            livePrice,
            currentAtr,
            customSl,
            customTp,
            `${source} Alert (Quant: ${quantSignal.reason})`,
            { setupScore: quantSignal.diagnostics?.score, regime: quantSignal.diagnostics?.regime }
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
            { setupScore: quantSignal.diagnostics?.score, regime: quantSignal.diagnostics?.regime }
          );
        }
      } else {
        this.appendLog('SIGNAL', `${source} Analysis on ${normalizedSymbol} @ ${livePrice.toFixed(2)}: ${quantSignal.type} — ${quantSignal.reason}`);
        if (!existingPos && quantSignal.type === 'BUY' && quantSignal.intent !== 'EXIT' && quantSignal.stopLoss && quantSignal.takeProfit) {
          this.openPosition(normalizedSymbol, 'LONG', livePrice, currentAtr, quantSignal.stopLoss, quantSignal.takeProfit, quantSignal.reason, {
            setupScore: quantSignal.diagnostics?.score,
            regime: quantSignal.diagnostics?.regime
          });
        } else if (!existingPos && quantSignal.type === 'SELL' && quantSignal.intent !== 'EXIT' && quantSignal.stopLoss && quantSignal.takeProfit) {
          this.openPosition(normalizedSymbol, 'SHORT', livePrice, currentAtr, quantSignal.stopLoss, quantSignal.takeProfit, quantSignal.reason, {
            setupScore: quantSignal.diagnostics?.score,
            regime: quantSignal.diagnostics?.regime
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
    latestBar: Pick<Candle, 'open' | 'high' | 'low' | 'close'> & { timestamp?: number },
    currentAtr: number,
    signal: TradeSignal
  ): void {
    // Exit autopsy tracking (MFE/MAE in R) + bars held, once per new bar.
    const riskDist = pos.stopLoss !== undefined ? Math.abs(pos.entryPrice - pos.stopLoss) : 0;
    if (riskDist > 0) {
      const longPos = (pos.side || 'LONG') === 'LONG';
      const favR = (longPos ? latestBar.high - pos.entryPrice : pos.entryPrice - latestBar.low) / riskDist;
      const advR = (longPos ? pos.entryPrice - latestBar.low : latestBar.high - pos.entryPrice) / riskDist;
      pos.mfeR = Math.max(pos.mfeR ?? 0, favR, 0);
      pos.maeR = Math.max(pos.maeR ?? 0, advR, 0);
    }
    if (latestBar.timestamp !== undefined && latestBar.timestamp !== pos.lastBarTimestamp) {
      pos.lastBarTimestamp = latestBar.timestamp;
      pos.barsHeld = (pos.barsHeld ?? 0) + 1;
      const ts = timeStopDecision({
        barsHeld: pos.barsHeld,
        maxBars: this.state.settings.timeStopBars ?? 16,
        bestR: pos.mfeR
      });
      if (ts.exit) {
        this.appendLog('TRADE', `Time stop ${pos.symbol}: ${ts.reason}`);
        this.closePositionBySymbol(pos.symbol, latestBar.close, `TIME_STOP ${ts.reason}`, 1.0, currentAtr);
        return;
      }
    }
    const decision = this.executionEngine.evaluatePositionBar(
      pos,
      latestBar,
      currentAtr,
      signal,
      this.state.settings
    );

    if (decision.updatedStopLoss !== undefined && decision.updatedStopLoss !== pos.stopLoss) {
      if (pos.stopLoss !== undefined) {
        const stopCheck = validateStopChange(pos.stopLoss, decision.updatedStopLoss, pos.side || 'LONG');
        if (!stopCheck.allowed) {
          this.appendLog('RISK', `Ignored stop widening on ${pos.symbol}: ${stopCheck.reason}`);
          decision.updatedStopLoss = undefined;
        }
      }
    }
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

    if (signal.type === 'BUY') {
      const aligned = news.score >= 15;
      return {
        action: 'BUY',
        score: Math.min(100, baseScore + (aligned ? 10 : 0)),
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: aligned ? `${signal.reason} | 🌐 News +${news.score} (${news.bucket})` : signal.reason
      };
    }
    if (signal.type === 'SELL') {
      const aligned = news.score <= -15;
      return {
        action: 'SELL',
        score: Math.min(100, baseScore + (aligned ? 10 : 0)),
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        reason: aligned ? `${signal.reason} | 🌐 News ${news.score} (${news.bucket})` : signal.reason
      };
    }

    return {
      action: 'HOLD',
      score: baseScore,
      reason: signal.reason
    };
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

    if ((opened && d?.isGreatEntry) || is80PlusEntry) {
      void this.notifier.notifyEntrySetup({
        symbol: evalRes.sym,
        timeframe: this.state.timeframe,
        price: evalRes.latest.close,
        stopLoss: evalRes.signal.stopLoss ?? evalRes.latest.close - 2 * evalRes.atr,
        takeProfit: evalRes.signal.takeProfit ?? evalRes.latest.close + 4 * evalRes.atr,
        reason: evalRes.signal.reason || evalRes.fused.reason,
        candleTimestamp: evalRes.latest.timestamp,
        diagnostics: d
      });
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
    macroSnap: MacroNewsSnapshot | null
  ) {
    const candles = await this.exchange.fetchCandles(sym, this.state.timeframe, 260);
    if (candles.length < 40) return null;

    const latest = candles[candles.length - 1];
    this.state.priceBySymbol[sym] = latest.close;

    const closedCandles = this.state.settings.requireClosedCandle !== false && candles.length > 1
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
    const orderFlowSnap = this.orderFlow.getCachedOrRefresh(sym);
    const council = new MultiAgentTradingCouncil(this.state.settings);
    const councilDecision = council.evaluate(candles, sym, mtf, macroSnap, true, {
      equity: this.state.equity,
      availableCash: this.state.cashBalance,
      openPositions: this.state.positions,
      riskManager: this.riskManager,
      learningState: this.learningCoordinator.getLearningCenterState(),
      orderFlow: orderFlowSnap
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
    } else if (stratSig.type !== 'HOLD' && stratSig.intent === 'EXIT') {
      combinedSignal = {
        type: 'HOLD',
        intent: 'ENTRY',
        price: latest.close,
        timestamp: closedBar.timestamp,
        reason: `Exit-only ${stratSig.type} signal cannot open a position`,
        diagnostics: stratSig.diagnostics
      };
    } else if (stratSig.type !== 'HOLD' && (!confluence.passed || confluence.dominantSide !== stratSig.type)) {
      const reasons = confluence.passed && confluence.dominantSide !== stratSig.type
        ? [`Confluence direction ${confluence.dominantSide} conflicts with strategy ${stratSig.type}`]
        : confluence.rejectionReasons.length > 0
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

    let fused = await this.evaluateNewsFusion(sym, combinedSignal, closedCandles, currentAtr, regime);
    let gradeResult: GradeResult | null = null;
    let pendingEntry: PendingEntry | null = null;
    const return20 = closedCandles.length > 21 && closedCandles[closedCandles.length - 21].close > 0
      ? ((closedBar.close / closedCandles[closedCandles.length - 21].close) - 1) * 100
      : 0;
    this.resolveShadowsForSymbol(sym, closedCandles);
    if (fused.action === 'BUY' || fused.action === 'SELL') {
      const side: 'LONG' | 'SHORT' = fused.action === 'BUY' ? 'LONG' : 'SHORT';
      const diagnostics = combinedSignal.diagnostics || confluence.signal.diagnostics;
      gradeResult = gradeCandidate({
        symbol: sym, side, price: latest.close, atr: currentAtr,
        stopLoss: fused.stopLoss, takeProfit: fused.takeProfit,
        diagnostics, regime, mtf, orderFlow: orderFlowSnap,
        settings: this.state.settings
      });
      const setupFamily = diagnostics?.setupName || this.state.strategyId;
      const sessionLabel = sessionLabelFor(sym, Date.now());
      const pillarsPassed = gradeResult.pillars.filter(p => p.pass).map(p => p.name);
      if (combinedSignal.diagnostics) {
        combinedSignal.diagnostics.grade = gradeResult.grade;
        combinedSignal.diagnostics.gradePillars = gradeResult.pillars.map(p => ({ name: p.name, pass: p.pass, reasons: p.reasons }));
        combinedSignal.diagnostics.gradeSizeMultiplier = gradeResult.sizeMultiplier;
        combinedSignal.diagnostics.setupFamily = setupFamily;
        combinedSignal.diagnostics.sessionLabel = sessionLabel;
      }
      const tag = { setupFamily, grade: gradeResult.grade, session: sessionLabel };
      const gradeMode = this.state.settings.gradeMode ?? 'a-and-aplus';
      if (gradeMode !== 'off' && !gradeResult.canOpen) {
        const reason = `Grade ${gradeResult.grade} (${gradeResult.passed}/6) shadow-only: ${gradeResult.reasons.join('; ')}`;
        this.recordShadowSetup({ symbol: sym, side, entry: latest.close, stopLoss: fused.stopLoss, takeProfit: fused.takeProfit, grade: gradeResult.grade, setupFamily, sessionLabel, regime: regime.regime, pillarsPassed, reason });
        this.recordRejection({ timestamp: Date.now(), symbol: sym, timeframe: this.state.timeframe, strategyId: this.state.strategyId, side: fused.action, price: latest.close, score: fused.score, reasons: [reason], regime: regime.regime, riskCheckPassed: true });
        fused = { action: 'HOLD', score: fused.score, reason, blocked: true };
      } else if (gradeMode !== 'off' && this.expectancy.isDisabled(tag)) {
        const reason = `Expectancy auto-disable: bucket ${setupFamily}|${gradeResult.grade}|${sessionLabel} negative over >=30 trades — shadow only`;
        this.recordShadowSetup({ symbol: sym, side, entry: latest.close, stopLoss: fused.stopLoss, takeProfit: fused.takeProfit, grade: gradeResult.grade, setupFamily, sessionLabel, regime: regime.regime, pillarsPassed, reason });
        fused = { action: 'HOLD', score: fused.score, reason, blocked: true };
      } else if (gradeMode !== 'off' && this.state.settings.useRetestEntries !== false) {
        const zone = retestZoneFromDiagnostics(diagnostics, currentAtr);
        const mode = entryModeForGrade(gradeResult.grade, Boolean(zone));
        if (mode.mode === 'RETEST_LIMIT' && zone) {
          const planned = planRetestEntry({
            direction: side, currentPrice: latest.close, zone, atr: currentAtr,
            stopLoss: fused.stopLoss, takeProfit: fused.takeProfit,
            placedBarIndex: 0, expiryBars: this.state.settings.retestExpiryBars ?? 6,
            grade: gradeResult.grade,
            costRate: computeRoundTripCostFrac(resolveSymbolCostRates(sym, this.state.settings))
          });
          if (planned.plan) {
            pendingEntry = {
              symbol: sym, side, plan: planned.plan,
              order: createPendingLimitOrder(planned.plan),
              barCounter: 0, lastBarTimestamp: closedBar.timestamp,
              grade: gradeResult.grade, sizeMultiplier: gradeResult.sizeMultiplier,
              setupFamily, sessionLabel, pillarsPassed,
              atr: currentAtr, reason: fused.reason, setupScore: fused.score,
              regime: regime.regime
            };
          } else if (gradeResult.grade === 'A') {
            const reason = `Grade A retest plan rejected: ${planned.reason}`;
            this.recordShadowSetup({ symbol: sym, side, entry: latest.close, stopLoss: fused.stopLoss, takeProfit: fused.takeProfit, grade: gradeResult.grade, setupFamily, sessionLabel, regime: regime.regime, pillarsPassed, reason });
            fused = { action: 'HOLD', score: fused.score, reason, blocked: true };
          }
          // A+ with no valid retest plan may still market-enter (documented).
        } else if (mode.mode === 'RETEST_REQUIRED' || mode.mode === 'SHADOW_ONLY' || mode.mode === 'NO_TRADE') {
          const reason = `Grade ${gradeResult.grade}: ${mode.reason}`;
          this.recordShadowSetup({ symbol: sym, side, entry: latest.close, stopLoss: fused.stopLoss, takeProfit: fused.takeProfit, grade: gradeResult.grade, setupFamily, sessionLabel, regime: regime.regime, pillarsPassed, reason });
          fused = { action: 'HOLD', score: fused.score, reason, blocked: true };
        }
      }
      if (fused.action === 'BUY' || fused.action === 'SELL') {
        fused = { ...fused, reason: `[Grade ${gradeResult.grade} ${gradeResult.passed}/6] ${fused.reason}` };
      }
    }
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

    return {
      sym,
      candles,
      latest,
      closedBar,
      atr: currentAtr,
      regime,
      signal: combinedSignal,
      fused,
      score: fused.score,
      grade: gradeResult,
      pendingEntry,
      return20
    };
  }

  private registerPendingEntry(entry: PendingEntry): boolean {
    const pending = this.state.pendingLimitOrders || (this.state.pendingLimitOrders = []);
    if (pending.some(o => o.symbol === entry.symbol)) return false;
    if (this.state.positions.some(pos => pos.symbol === entry.symbol)) return false;
    pending.push(entry);
    this.appendLog('SIGNAL',
      `Retest limit pending: ${entry.side} ${entry.symbol} grade ${entry.grade} limit ${entry.plan.limitPrice.toFixed(4)} ` +
      `SL ${entry.plan.stopLoss.toFixed(4)} TP ${entry.plan.takeProfit.toFixed(4)} expiry ${entry.plan.expiryBars} bars.`);
    return true;
  }

  async tick(): Promise<PaperWorkerState> {
    if (this.isTicking) return this.getState();
    return this.runWithLock(async () => {
      if (this.isTicking) return this.getState();
      this.isTicking = true;

      try {
        await this.processPendingLimitOrders();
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
              const candles = await this.exchange.fetchCandles(pos.symbol, this.state.timeframe, 260);
              return { pos, candles };
            } catch {
              return { pos, candles: null };
            }
          })
        );

        for (const { pos, candles } of positionFeeds) {
          if (!candles || candles.length < 30) continue;
          const latest = candles[candles.length - 1];
          const atrValues = TechnicalIndicators.getATR(candles, 14);
          const currentAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : latest.close * 0.02;
          const sig = strategy.analyze(candles);
          this.state.priceBySymbol[pos.symbol] = latest.close;
          if (pos.symbol === this.state.symbol) {
            this.state.lastPrice = latest.close;
            this.state.lastSignal = sig;
          }
          this.evaluateOpenPositionBar(pos, latest, currentAtr, sig);
        }

        // 2. Evaluate primary viewed symbol if not holding and not paused
        if (!this.state.paused && !this.state.positions.some(p => p.symbol === this.state.symbol)) {
          try {
            const evalRes = await this.evaluateCandidateEntry(this.state.symbol, strategy, macroSnap);
            if (evalRes) {
              this.state.lastPrice = evalRes.latest.close;
              this.state.lastSignal = evalRes.signal;
              this.state.lastMarketRegime = evalRes.regime;

              if (!this.state.circuitBreakerTriggered) {
                if (evalRes.pendingEntry && (evalRes.fused.action === 'BUY' || evalRes.fused.action === 'SELL')) {
                  this.registerPendingEntry(evalRes.pendingEntry);
                } else if (evalRes.fused.action === 'BUY') {
                  const opened = this.openPosition(
                    this.state.symbol,
                    'LONG',
                    evalRes.latest.close,
                    evalRes.atr,
                    evalRes.fused.stopLoss,
                    evalRes.fused.takeProfit,
                    evalRes.fused.reason,
                    {
                      setupScore: evalRes.score,
                      regime: evalRes.regime.regime,
                      convictionMultiplier: evalRes.signal.diagnostics?.suggestedRiskMultiplier,
                      grade: evalRes.grade?.grade,
                      sizeMultiplier: evalRes.grade?.sizeMultiplier,
                      setupFamily: evalRes.signal.diagnostics?.setupFamily,
                      sessionLabel: evalRes.signal.diagnostics?.sessionLabel,
                      pillarsPassed: evalRes.grade?.pillars.filter(p => p.pass).map(p => p.name),
                      idempotencyKey: `${this.state.symbol}:LONG:${evalRes.closedBar.timestamp}`
                    }
                  );
                  this.maybeNotifySetupAndWarnings(evalRes, opened);
                } else if (evalRes.fused.action === 'SELL') {
                  const opened = this.openPosition(
                    this.state.symbol,
                    'SHORT',
                    evalRes.latest.close,
                    evalRes.atr,
                    evalRes.fused.stopLoss,
                    evalRes.fused.takeProfit,
                    evalRes.fused.reason,
                    {
                      setupScore: evalRes.score,
                      regime: evalRes.regime.regime,
                      convictionMultiplier: evalRes.signal.diagnostics?.suggestedRiskMultiplier,
                      grade: evalRes.grade?.grade,
                      sizeMultiplier: evalRes.grade?.sizeMultiplier,
                      setupFamily: evalRes.signal.diagnostics?.setupFamily,
                      sessionLabel: evalRes.signal.diagnostics?.sessionLabel,
                      pillarsPassed: evalRes.grade?.pillars.filter(p => p.pass).map(p => p.name),
                      idempotencyKey: `${this.state.symbol}:SHORT:${evalRes.closedBar.timestamp}`
                    }
                  );
                  this.maybeNotifySetupAndWarnings(evalRes, opened);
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
            const candidates = (this.state.watchlist || DEFAULT_WATCHLIST).filter(
              s => !activeSet.has(s) && (!isIndianMarketSymbol(s) || getMarketSessionStatus(s, nowMs).isOpen)
            );

            const scanned = await Promise.all(
              candidates.map(sym => this.evaluateCandidateEntry(sym, strategy, macroSnap).catch(() => null))
            );

            const scannedOk = scanned.filter((r): r is NonNullable<typeof r> => Boolean(r));
            const sortedReturns = scannedOk.map(r => r.return20).sort((a, b) => a - b);
            const medianReturn = sortedReturns.length
              ? sortedReturns[Math.floor(sortedReturns.length / 2)]
              : 0;
            const actionable = scannedOk
              .filter(r => r.fused.action === 'BUY' || r.fused.action === 'SELL')
              .filter(r => {
                // Relative strength: weakest longs / strongest shorts vs the
                // scanned universe median are downgraded to shadow (A+ exempt).
                if (!r.grade || r.grade.grade === 'A+' || scannedOk.length < 4) return true;
                const rs = evaluateRelativeStrength(r.fused.action === 'BUY' ? 'LONG' : 'SHORT', r.return20, medianReturn);
                if (rs.pass) return true;
                this.appendLog('SIGNAL', `RS filter shadowed ${r.sym}: ${rs.reasons.join('; ')}`);
                return false;
              })
              .sort((a, b) => b.score - a.score)
              .slice(0, openSlots);

            for (const opp of actionable) {
              const side: 'LONG' | 'SHORT' = opp.fused.action === 'BUY' ? 'LONG' : 'SHORT';
              if (opp.pendingEntry) {
                this.registerPendingEntry(opp.pendingEntry);
                continue;
              }
              const opened = this.openPosition(
                opp.sym,
                side,
                opp.latest.close,
                opp.atr,
                opp.fused.stopLoss,
                opp.fused.takeProfit,
                opp.fused.reason,
                {
                  setupScore: opp.score,
                  regime: opp.regime.regime,
                  convictionMultiplier: opp.signal.diagnostics?.suggestedRiskMultiplier,
                  grade: opp.grade?.grade,
                  sizeMultiplier: opp.grade?.sizeMultiplier,
                  setupFamily: opp.signal.diagnostics?.setupFamily,
                  sessionLabel: opp.signal.diagnostics?.sessionLabel,
                  pillarsPassed: opp.grade?.pillars.filter(p => p.pass).map(p => p.name),
                  idempotencyKey: `${opp.sym}:${side}:${opp.closedBar.timestamp}`
                }
              );

              this.maybeNotifySetupAndWarnings(opp, opened);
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
              void this.notifier.notifyTradeEvent(
                '1H AI EXPERIMENT & FAILURE AUDIT',
                `🧪 <b>Symbol:</b> ${escapeTelegramHtml(expSym)} | <b>Failed Trades:</b> ${audit.failedTradesCount}\n` +
                `<b>Top Mistake:</b> ${escapeTelegramHtml(audit.topMistake)}\n` +
                `<b>Agent Failure Check:</b>\n${failLines}\n` +
                `📊 <i>${escapeTelegramHtml(audit.reason)}</i>`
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
          void this.notifier.notifyTradeEvent(
            'WORKER HEARTBEAT',
            `🤖 <b>Status:</b> ${cbLabel}\n` +
            `💰 <b>Equity:</b> $${this.state.equity.toFixed(2)} | <b>Daily:</b> ${dayPnl >= 0 ? '+' : ''}$${dayPnl.toFixed(2)} (${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%)\n` +
            `📊 <b>Open Positions:</b> ${this.state.positions.length}/${this.state.maxConcurrentPositions}`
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
}
