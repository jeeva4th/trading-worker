import { Candle, Position, RiskStateSnapshot, StrategyId, TradeRecord } from '../types';
import { RiskConfig } from '../engine/riskManager';
import { PendingHitlProposal } from '../engine/paperTrader';
import { TokenRiskReport } from '../dex';

export type NotificationTier = 'CRITICAL' | 'ACTIONABLE' | 'INFO' | 'DEBUG';

export type DestructiveActionType =
  | 'KILL_SWITCH'
  | 'CLOSE_ALL'
  | 'EMERGENCY_STOP'
  | 'TOGGLE_LIVE_MODE'
  | 'RESET_CIRCUIT_BREAKER'
  | 'RUN_SHELL'
  | 'CLOSE_POSITION'
  | 'MANUAL_TRADE'
  | 'PROMOTE_MODEL'
  | 'ROLLBACK_MODEL';

export interface TelegramAuditEntry {
  timestamp: number;
  isoTime: string;
  userId: string;
  username?: string;
  chatId: string;
  action: string;
  result: 'ALLOWED' | 'BLOCKED' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED' | 'ERROR';
  detail?: string;
}

export interface CommandCenterDeps {
  getState: () => {
    running: boolean;
    paused?: boolean;
    pauseUntil?: number | null;
    approvalMode?: boolean;
    shadowMode?: boolean;
    symbol: string;
    timeframe: string;
    strategyId: StrategyId;
    strategyName: string;
    cashBalance: number;
    initialBalance: number;
    equity: number;
    realizedPnl: number;
    unrealizedPnl: number;
    winRate: number;
    lastPrice: number;
    positions: Position[];
    trades: TradeRecord[];
    watchlist: string[];
    disabledInstruments?: string[];
    pendingProposals?: PendingHitlProposal[];
    circuitBreakerTriggered: boolean;
    riskState?: RiskStateSnapshot;
    riskConfig?: RiskConfig;
    priceBySymbol?: Record<string, number>;
    lastTickAt?: number | null;
    lastMarketRegime?: { summary: string; regime: string; tradeable: boolean } | null;
    lastCouncilDecision?: { action: string; consensusScore: number; summary?: string } | null;
    lastSignal?: { type: string; reason: string; price: number } | null;
  };
  startBot: () => Promise<unknown>;
  stopBot: () => unknown;
  pauseBot: (minutes?: number) => unknown;
  resumeBot: () => unknown;
  resetCircuitBreakers: () => unknown;
  emergencyStop: (reason: string) => unknown;
  closeAllPositions: (reason: string) => { ok: boolean; closedCount: number };
  closePosition: (symbol: string, ratio?: number, reason?: string) => unknown;
  moveSlToBreakeven: (symbol: string) => unknown;
  enableTrailingStop: (symbol: string) => unknown;
  updatePositionTpSl: (symbol: string, sl?: number, tp?: number) => unknown;
  toggleInstrument: (symbol: string, enabled?: boolean) => unknown;
  setStrategy: (strategyId: StrategyId) => unknown;
  updateRiskConfig: (patch: Partial<RiskConfig>) => RiskConfig;
  setApprovalMode: (enabled: boolean) => unknown;
  executeManualTrade: (symbol: string, action: 'BUY' | 'SELL', timeframe?: string) => Promise<unknown>;
  resolveHitlProposal: (proposalId: string, decision: 'APPROVE_FULL' | 'APPROVE_HALF' | 'SKIP') => Promise<unknown>;
  fetchCandles: (symbol: string, timeframe: string, limit?: number) => Promise<Candle[]>;
  scanSetups: (timeframe?: string) => Promise<Array<{ symbol: string; signal: string; price: number; score: number; regime: string }>>;
  analyzeDexMint: (mint: string) => Promise<TokenRiskReport>;
  getMacroSummary: () => Promise<string>;
  getIndiaSummary: () => Promise<string>;
  runBacktest: (symbol: string, timeframe: string, strategyId: StrategyId) => Promise<{
    totalPnlPercent: number;
    winRate: number;
    profitFactor: number;
    maxDrawdownPercent: number;
    totalTrades: number;
    equityCurve: Array<{ timestamp: number; equity: number }>;
  }>;
  getLearningState?: () => { champion?: any; latestChallenger?: any };
  approveChallenger?: () => unknown;
  rollbackChampion?: () => unknown;
  askChatAgent?: (message: string, chatId: string) => Promise<{ reply: string }>;
  getFeedLatencyMs?: () => number;
}
