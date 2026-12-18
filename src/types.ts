export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type SignalType = 'BUY' | 'SELL' | 'HOLD';

export interface StrategySettings {
  fastEmaPeriod: number;
  slowEmaPeriod: number;
  macroEmaPeriod: number;
  liquidityLookback: number;
  minWickRatio: number;
  riskPerTradePercent: number;
  riskRewardRatio: number;
  useTrailingStop: boolean;
  trailingStopAtrMult: number;
  tpPercent?: number;
  slPercent?: number;
  rsiPeriod: number;
  adxPeriod: number;
  bbPeriod: number;
  bbStdDev: number;
  supertrendPeriod: number;
  supertrendMultiplier: number;
  initialBalance: number;
  feeBps: number;
  slippageBps: number;
  spreadBps?: number;
  // Advanced Risk & Execution controls
  maxDailyLossPercent?: number;
  maxDailyTrades?: number;
  maxConsecutiveLosses?: number;
  dailyProfitTargetPercent?: number;
  maxOpenPositions?: number;
  lossCooldownMinutes?: number;
  minRiskRewardRatio?: number;
  minSetupConfidence?: number;
  maxPortfolioHeatPercent?: number;
  partialTpEnabled?: boolean;
  partialTpRatio?: number;
  partialTpR?: number;
  breakEvenR?: number;
  requireClosedCandle?: boolean;
  // A+ setup grading (2026-12-19): only A+/A open, B/C shadow-only.
  gradeMode?: 'a-and-aplus' | 'aplus-only' | 'off';
  maxGradeTradesPerDay?: number; // top-tier daily cap for graded entries
  useRetestEntries?: boolean;    // limit-at-retest instead of market chase
  retestExpiryBars?: number;
  timeStopBars?: number;         // exit if < +0.5R after this many bars
}

export const DEFAULT_STRATEGY_SETTINGS: StrategySettings = {
  fastEmaPeriod: 9,
  slowEmaPeriod: 20,
  macroEmaPeriod: 200,
  liquidityLookback: 20,
  minWickRatio: 0.35,
  riskPerTradePercent: 0.5, // Conservative default: 0.5% equity risk per trade
  riskRewardRatio: 2.2,
  useTrailingStop: true,
  trailingStopAtrMult: 2.0,
  tpPercent: 0,
  slPercent: 0,
  rsiPeriod: 14,
  adxPeriod: 14,
  bbPeriod: 20,
  bbStdDev: 2,
  supertrendPeriod: 10,
  supertrendMultiplier: 3,
  initialBalance: 10000,
  feeBps: 4, // 0.04% futures / maker-taker blended fee
  slippageBps: 2, // 0.02% base slippage
  spreadBps: 1, // 0.01% simulated bid-ask spread
  maxDailyLossPercent: 2.0,
  maxDailyTrades: 12,
  maxConsecutiveLosses: 3,
  dailyProfitTargetPercent: 6.0,
  maxOpenPositions: 1,
  lossCooldownMinutes: 30,
  minRiskRewardRatio: 2.0,
  minSetupConfidence: 65,
  maxPortfolioHeatPercent: 2.0,
  partialTpEnabled: true,
  partialTpRatio: 0.4,
  partialTpR: 1.6,
  breakEvenR: 1.2,
  requireClosedCandle: true,
  gradeMode: 'a-and-aplus',
  maxGradeTradesPerDay: 3,
  useRetestEntries: true,
  retestExpiryBars: 6,
  timeStopBars: 16
};

export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  minScore: number;
  cooldownMinutes: number;
  pollingEnabled?: boolean;
  /** Extra authorized chat IDs (in addition to chatId). */
  allowedChatIds?: string[];
  /** Authorized Telegram user IDs; when set, sender must match. */
  allowedUserIds?: string[];
}

export interface FvgZone {
  type: 'BULLISH' | 'BEARISH';
  low: number;
  high: number;
  timestamp: number;
  mitigated: boolean;
}

export interface VolumeProfileLevels {
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
}

export interface CouncilAgentVote {
  agent: string;
  role: string;
  vote: SignalType;
  confidence: number; // 0-100
  weight: number;     // 0-1
  reason: string;
  veto?: boolean;
}

export interface SetupDiagnostics {
  setupName: string;
  score: number;
  confidenceCalibrated?: boolean;
  entryQuality: 'A+ ENTRY' | 'HIGH' | 'WATCH' | 'WAIT';
  isGreatEntry: boolean;
  structureState: 'BULLISH_BOS' | 'SWEEP_RECLAIM' | 'ACCUMULATION' | 'BEARISH_BOS' | 'RANGING';
  structureEvent?: 'BOS_BULL' | 'BOS_BEAR' | 'CHOCH_BULL' | 'CHOCH_BEAR' | 'NONE';
  vwap: number;
  vwapUpper: number;
  vwapLower: number;
  sellSideLiquidity: number;
  buySideLiquidity: number;
  sweepType: 'NONE' | 'BULLISH_SWEEP' | 'BEARISH_SWEEP';
  emaAligned: boolean;
  vwapReaction: boolean;
  liquiditySwept: boolean;
  wickConfirmed: boolean;
  rvolConfirmed?: boolean;
  rvolRatio?: number;
  fvgDetected?: boolean;
  fvgZone?: FvgZone | null;
  volumeProfile?: VolumeProfileLevels | null;
  supportLevels?: number[];
  resistanceLevels?: number[];
  mtfAligned?: boolean;
  mtfSummary?: string;
  regime?: string;
  rejectionReasons?: string[];
  verdict?: 'CLEAN' | 'OK' | 'RISKY' | 'DANGER';
  redFlags?: string[];
  caps?: string[];
  pillarScores?: {
    trendMacro: number;
    valueVwap: number;
    liquidityStructure: number;
    volumeRvol: number;
    mtfMomentum: number;
  };
  councilVotes?: CouncilAgentVote[];
  suggestedRiskMultiplier?: number;
  grade?: 'A+' | 'A' | 'B' | 'C';
  gradePillars?: Array<{ name: string; pass: boolean; reasons: string[] }>;
  gradeSizeMultiplier?: number;
  setupFamily?: string;
  sessionLabel?: string;
  suggestedEntry: number;
  suggestedStopLoss: number;
  suggestedTakeProfit: number;
}

export interface TradeSignal {
  type: SignalType;
  /**
   * ENTRY signals may open a position and must carry stopLoss+takeProfit.
   * EXIT signals only close/reduce an existing position and must never be
   * treated as an opposite-side entry. Undefined = legacy ENTRY.
   */
  intent?: 'ENTRY' | 'EXIT';
  price: number;
  timestamp: number;
  reason: string;
  stopLoss?: number;
  takeProfit?: number;
  diagnostics?: SetupDiagnostics;
}

export interface Position {
  id?: string;
  symbol: string;
  side?: 'LONG' | 'SHORT';
  entryPrice: number;
  amount: number;
  initialAmount?: number;
  entryTime: number;
  stopLoss?: number;
  takeProfit?: number;
  initialRisk?: number;
  highestSinceEntry?: number;
  lowestSinceEntry?: number;
  entryFeePaid?: number;
  entrySlippageCost?: number;
  entrySpreadCost?: number;
  manualTargetsLocked?: boolean;
  partialTpTaken?: boolean;
  partialRealizedPnl?: number;
  breakEvenActivated?: boolean;
  strategyId?: StrategyId;
  timeframe?: string;
  setupScore?: number;
  regime?: string;
  orderId?: string;
  maePrice?: number;
  mfePrice?: number;
  grade?: 'A+' | 'A' | 'B' | 'C';
  setupFamily?: string;
  sessionLabel?: string;
  pillarsPassed?: string[];
  mfeR?: number;
  maeR?: number;
  barsHeld?: number;
  lastBarTimestamp?: number;
}

export interface TradeRecord {
  id?: string;
  entryTime: number;
  exitTime: number;
  symbol?: string;
  entryPrice: number;
  exitPrice: number;
  amount: number;
  pnl: number;
  pnlPercent: number;
  grossPnl?: number;
  feesPaid?: number;
  slippageCost?: number;
  spreadCost?: number;
  type: 'LONG' | 'SHORT';
  exitReason: string;
  strategyId?: StrategyId;
  timeframe?: string;
  setupScore?: number;
  regime?: string;
  stopLoss?: number;
  takeProfit?: number;
  initialRisk?: number;
  rMultiple?: number;
  partialExit?: boolean;
  positionId?: string;
  maePercent?: number;
  mfePercent?: number;
  grade?: 'A+' | 'A' | 'B' | 'C';
  setupFamily?: string;
  sessionLabel?: string;
  pillarsPassed?: string[];
  mfeR?: number;
  maeR?: number;
  captureRatio?: number | null;
}

export type OrderStatus = 'CREATED' | 'PENDING' | 'PARTIAL' | 'FILLED' | 'REJECTED' | 'CANCELLED';

export interface OrderRecord {
  id: string;
  idempotencyKey: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  action: 'OPEN' | 'CLOSE' | 'PARTIAL_CLOSE';
  status: OrderStatus;
  requestedPrice: number;
  effectivePrice?: number;
  requestedQty: number;
  filledQty: number;
  feePaid: number;
  slippageCost: number;
  spreadCost: number;
  createdAt: number;
  updatedAt: number;
  reason: string;
  rejectionReason?: string;
}

export interface RejectedSetupRecord {
  timestamp: number;
  symbol: string;
  timeframe: string;
  strategyId: StrategyId;
  side: 'BUY' | 'SELL' | 'HOLD';
  price: number;
  score: number;
  reasons: string[];
  regime?: string;
  riskCheckPassed: boolean;
}

export interface RiskStateSnapshot {
  dayKey: string;
  dailyStartEquity: number;
  dailyPnl: number;
  dailyPnlPercent: number;
  dailyTradesCount: number;
  consecutiveLosses: number;
  lastLossAt: number | null;
  cooldownUntil: number | null;
  dailyProfitTargetHit: boolean;
  dailyLossLimitHit: boolean;
  weekKey?: string;
  weeklyStartEquity?: number;
  weeklyLossLimitHit?: boolean;
  emergencyShutdown: boolean;
  killSwitchReason: string | null;
  portfolioHeatPercent: number;
}

export interface EquityPoint {
  timestamp: number;
  equity: number;
  drawdownPercent?: number;
}

export interface BacktestResult {
  symbol: string;
  strategyName: string;
  initialBalance: number;
  finalBalance: number;
  totalPnl: number;
  totalPnlPercent: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  expectancy: number;
  avgWin: number;
  avgLoss: number;
  maxConsecutiveLosses?: number;
  byRegime?: Record<string, { trades: number; wins: number; winRate: number; netPnl: number }>;
  bySession?: Record<string, { trades: number; wins: number; winRate: number; netPnl: number }>;
  totalFeesPaid: number;
  totalSlippageCost: number;
  shadowSetups?: number;
  autopsy?: {
    avgMfeRWinners: number | null;
    avgMfeRLosers: number | null;
    avgMaeR: number | null;
    avgCaptureRatioWinners: number | null;
  };
  trades: TradeRecord[];
  equityCurve: EquityPoint[];
}

export interface Strategy {
  name: string;
  analyze(candles: Candle[]): TradeSignal;
}

export type StrategyId =
  | 'multi_agent_council'
  | 'alpha_quant'
  | 'ema_vwap_liquidity'
  | 'ensemble'
  | 'adaptive'
  | 'trend'
  | 'reversion';
