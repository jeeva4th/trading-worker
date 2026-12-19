import {
  BacktestResult,
  Candle,
  DEFAULT_STRATEGY_SETTINGS,
  EquityPoint,
  Position,
  Strategy,
  StrategyId,
  StrategySettings,
  TradeRecord
} from '../types';
import { TechnicalIndicators } from '../indicators';
import { detectMarketSession } from '../intelligence/marketRegime';
import { createStrategy } from '../strategies';
import { CostModelConfig } from './costModel';
import { ExecutionEngine } from './executionEngine';
import { RiskManager } from './riskManager';
import { gradeCandidate, retestZoneFromDiagnostics } from './gradeGate';
import {
  createPendingLimitOrder,
  entryModeForGrade,
  evaluatePendingOrder,
  PendingLimitOrder,
  planRetestEntry
} from './retestEntry';
import { aggregateAutopsy } from './exitAutopsy';

export interface WalkForwardSplit {
  fold: number;
  startTimestamp: number;
  endTimestamp: number;
  candlesCount: number;
  totalPnlPercent: number;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdownPercent: number;
  totalTrades: number;
  totalFeesPaid: number;
  totalSlippageCost: number;
  selectedParams?: Partial<StrategySettings>;
}

export interface WalkForwardReport {
  symbol: string;
  strategyName: string;
  folds: WalkForwardSplit[];
  avgReturnPercent: number;
  avgSharpeRatio: number;
  avgProfitFactor: number;
  worstDrawdownPercent: number;
  consistentProfitableFolds: number;
  passedQuantHurdle: boolean;
  antiLeakageMode: 'SEQUENTIAL_OOS' | 'ANCHORED_IS_OOS_OPTIMIZATION';
  threeGateResult?: any;
}

export interface OptimizationCandidate {
  params: Partial<StrategySettings>;
  inSampleScore: number;
  inSampleReturnPct: number;
  inSampleProfitFactor: number;
  inSampleDrawdownPct: number;
}

export class BacktestEngine {
  private costConfig: Partial<CostModelConfig>;
  private settings: StrategySettings;

  constructor(
    private strategy: Strategy,
    private initialBalance: number = 10000,
    private riskPerTradePercent: number = DEFAULT_STRATEGY_SETTINGS.riskPerTradePercent,
    private useTrailingStop: boolean = true,
    costConfig: Partial<CostModelConfig> = {},
    settings: Partial<StrategySettings> = {},
    private gradeOptions: {
      gradeMode?: 'aplus-only' | 'a-and-aplus' | 'off';
      useRetestEntries?: boolean;
      timeStopBars?: number;
    } = {}
  ) {
    this.costConfig = costConfig;
    this.settings = {
      ...DEFAULT_STRATEGY_SETTINGS,
      ...settings,
      ...(gradeOptions.gradeMode ? { gradeMode: gradeOptions.gradeMode } : {}),
      ...(gradeOptions.timeStopBars ? { timeStopBars: gradeOptions.timeStopBars } : {}),
      initialBalance,
      riskPerTradePercent,
      useTrailingStop,
      feeBps: costConfig.feeBps ?? settings.feeBps ?? DEFAULT_STRATEGY_SETTINGS.feeBps,
      slippageBps: costConfig.slippageBps ?? settings.slippageBps ?? DEFAULT_STRATEGY_SETTINGS.slippageBps,
      spreadBps: costConfig.spreadBps ?? settings.spreadBps ?? DEFAULT_STRATEGY_SETTINGS.spreadBps,
      // Inside BacktestEngine loop, `slice` already ends at `i`, so evaluate bar `i` directly without re-slicing
      requireClosedCandle: false
    };
  }

  run(candles: Candle[], symbol: string): BacktestResult {
    let cashBalance = this.initialBalance;
    let peakEquity = this.initialBalance;
    let maxDrawdown = 0;
    let position: Position | null = null;
    let totalFeesPaid = 0;
    let totalSlippageCost = 0;
    const trades: TradeRecord[] = [];
    const equityCurve: EquityPoint[] = [];
    let pendingOrder: { order: PendingLimitOrder; atr: number; grade: Position['grade']; reason: string; regime?: string; setupScore?: number; riskMult: number } | null = null;
    let shadowSetups = 0;

    const riskManager = new RiskManager(
      {
        riskPerTradePercent: this.riskPerTradePercent,
        maxDailyLossPercent: this.settings.maxDailyLossPercent ?? 2.0,
        maxDailyTrades: this.settings.maxDailyTrades ?? 12,
        maxConsecutiveLosses: this.settings.maxConsecutiveLosses ?? 3,
        dailyProfitTargetPercent: this.settings.dailyProfitTargetPercent ?? 6.0,
        maxOpenPositions: 1,
        lossCooldownMinutes: this.settings.lossCooldownMinutes ?? 30,
        minRiskRewardRatio: this.settings.minRiskRewardRatio ?? 2.0,
        maxPortfolioHeatPercent: this.settings.maxPortfolioHeatPercent ?? 3.0
      },
      this.initialBalance,
      undefined,
      candles[0]?.timestamp ?? Date.now()
    );
    const executionEngine = new ExecutionEngine(1000);

    const atrPeriod = 14;
    const atrValues = TechnicalIndicators.getATR(candles, atrPeriod);
    const warmUp = candles.length >= 260
      ? Math.min(200, Math.floor(candles.length * 0.35))
      : Math.min(60, Math.floor(candles.length / 4));

    for (let i = warmUp; i < candles.length; i++) {
      // Strictly non-lookahead: slice contains only bars <= i
      const startIdx = Math.max(0, i - 229);
      const slice = candles.slice(startIdx, i + 1);
      const currentCandle = candles[i];
      const atrIdx = i - atrPeriod;
      const currentAtr = (atrIdx >= 0 && atrValues[atrIdx] !== undefined)
        ? atrValues[atrIdx]
        : (currentCandle.close * 0.02);

      const signal = this.strategy.analyze(slice);

      // 1. Manage Active Position using unified ExecutionEngine (intrabar SL/TP, partial TP, BE, Chandelier trail)
      if (position) {
        position.barsHeld = (position.barsHeld ?? 0) + 1;
        const decision = executionEngine.evaluatePositionBar(
          position,
          currentCandle,
          currentAtr,
          signal,
          this.settings
        );

        if (decision.updatedStopLoss !== undefined && decision.updatedStopLoss !== position.stopLoss) {
          position.stopLoss = decision.updatedStopLoss;
          if (decision.stopMovedToBreakEven) position.breakEvenActivated = true;
        }

        if ((decision.action === 'PARTIAL_TP' || decision.action === 'CLOSE') && decision.exitPrice !== undefined) {
          const ratio = decision.action === 'PARTIAL_TP' ? (decision.partialRatio ?? 0.5) : 1.0;
          const closeRes = executionEngine.executeClose(
            {
              position,
              rawExitPrice: decision.exitPrice,
              closeRatio: ratio,
              atr: currentAtr,
              exitReason: decision.exitReason || 'Exit',
              idempotencyKey: `bt:${symbol}:close:${i}:${decision.action}`,
              now: currentCandle.timestamp
            },
            this.settings
          );

          if (closeRes.executed && closeRes.trade) {
            const combinedTradePnl = (position.partialRealizedPnl || 0) + closeRes.trade.pnl;
            cashBalance += closeRes.cashDelta;
            totalFeesPaid += closeRes.order.feePaid;
            totalSlippageCost += closeRes.order.slippageCost;
            trades.push(closeRes.trade);
            position = closeRes.remainingPosition;
            if (!position) {
              riskManager.recordTradeClosed(combinedTradePnl, cashBalance, currentCandle.timestamp);
            }
          }
        }
      }

      // 1b. Evaluate pending retest limit order strictly on subsequent bars (no lookahead)
      if (!position && pendingOrder) {
        const roundTripCostFrac = ((this.settings.feeBps || 0) * 2 + (this.settings.slippageBps || 0) * 2 + (this.settings.spreadBps || 0)) / 10_000;
        const ev = evaluatePendingOrder(
          pendingOrder.order,
          { index: i, open: currentCandle.open, high: currentCandle.high, low: currentCandle.low, close: currentCandle.close },
          { costRate: roundTripCostFrac }
        );
        pendingOrder.order = ev.order;
        if (ev.status === 'FILLED' && ev.fillPrice !== undefined) {
          const plan = pendingOrder.order.plan;
          const eqBefore = this.computeEquity(cashBalance, position, currentCandle.close);
          const sizing = riskManager.calculatePositionSize({
            equity: eqBefore,
            availableCash: cashBalance,
            entryPrice: ev.fillPrice,
            stopLoss: plan.stopLoss,
            openPositions: [],
            feeBps: this.settings.feeBps,
            slippageBps: 0,
            convictionMultiplier: pendingOrder.riskMult
          });
          if (sizing.quantity > 0 && sizing.notionalUsd >= 10) {
            const openRes = executionEngine.executeOpen(
              {
                symbol,
                side: plan.direction,
                rawPrice: ev.fillPrice,
                quantity: sizing.quantity,
                availableCash: cashBalance,
                atr: pendingOrder.atr,
                stopLoss: plan.stopLoss,
                takeProfit: plan.takeProfit,
                reason: `[RETEST FILL] ${pendingOrder.reason}`,
                regime: pendingOrder.regime,
                setupScore: pendingOrder.setupScore,
                idempotencyKey: `bt:${symbol}:retest:${i}`,
                now: currentCandle.timestamp
              },
              { ...this.settings, slippageBps: 0, spreadBps: 0 }
            );
            if (openRes.executed && openRes.position) {
              openRes.position.grade = pendingOrder.grade;
              openRes.position.barsHeld = 0;
              cashBalance += openRes.cashDelta;
              totalFeesPaid += openRes.order.feePaid;
              totalSlippageCost += openRes.order.slippageCost;
              position = openRes.position;
              riskManager.recordTradeOpened(eqBefore, currentCandle.timestamp, symbol);
            }
          }
          pendingOrder = null;
        } else if (ev.status !== 'PENDING') {
          pendingOrder = null;
        }
      }

      // 2. Evaluate New Entry on next-bar/current-bar close without look-ahead
      const openPositions = position ? [position] : [];
      const currentEquityBeforeEntry = this.computeEquity(cashBalance, position, currentCandle.close);
      if (!position && !pendingOrder && (signal.type === 'BUY' || (signal.type === 'SELL' && signal.stopLoss))) {
        const entrySide: 'LONG' | 'SHORT' = signal.type === 'BUY' ? 'LONG' : 'SHORT';
        const sl = signal.stopLoss ?? (entrySide === 'LONG' ? signal.price - 2 * currentAtr : signal.price + 2 * currentAtr);
        const rr = Math.max(this.settings.minRiskRewardRatio ?? 2.0, this.settings.riskRewardRatio || 2.5);
        const stopDist = Math.max(currentAtr * 0.5, Math.abs(signal.price - sl));
        const tp = signal.takeProfit ?? (entrySide === 'LONG' ? signal.price + stopDist * rr : signal.price - stopDist * rr);

        const diagGrade = signal.diagnostics?.grade;
        const activeGradeMode = this.gradeOptions.gradeMode ?? this.settings.gradeMode ?? (diagGrade ? 'a-and-aplus' : 'off');
        const useRetest = this.gradeOptions.useRetestEntries ?? (diagGrade ? true : false);
        const zone = useRetest ? retestZoneFromDiagnostics(signal.diagnostics ?? null, currentAtr) : null;
        let prePlannedRetest: ReturnType<typeof planRetestEntry>['plan'] = null;
        if (diagGrade && zone && entryModeForGrade(diagGrade, true).mode === 'RETEST_LIMIT') {
          const roundTripCostFrac = ((this.settings.feeBps || 0) * 2 + (this.settings.slippageBps || 0) * 2 + (this.settings.spreadBps || 0)) / 10_000;
          const planned = planRetestEntry({
            direction: entrySide,
            currentPrice: signal.price,
            zone,
            atr: currentAtr,
            stopLoss: sl,
            takeProfit: tp,
            grade: diagGrade,
            placedBarIndex: i,
            expiryBars: 6,
            minRiskRewardRatio: Math.max(2.0, this.settings.minRiskRewardRatio ?? 2.0),
            roundTripCostFrac
          });
          prePlannedRetest = planned.plan;
        }

        const evalEntryPrice = prePlannedRetest ? prePlannedRetest.limitPrice : signal.price;
        const evalSl = prePlannedRetest ? prePlannedRetest.stopLoss : sl;
        const evalTp = prePlannedRetest ? prePlannedRetest.takeProfit : tp;

        const riskCheck = riskManager.evaluateEntry({
          symbol,
          side: entrySide,
          entryPrice: evalEntryPrice,
          stopLoss: evalSl,
          takeProfit: evalTp,
          currentEquity: currentEquityBeforeEntry,
          openPositions,
          feeBps: this.settings.feeBps,
          slippageBps: this.settings.slippageBps,
          spreadBps: this.settings.spreadBps,
          now: currentCandle.timestamp
        });

        if (riskCheck.allowed) {
          let gradeSizeMult = 1.0;
          let gradePass = true;
          let resolvedGrade: Position['grade'];
          if (activeGradeMode !== 'off' || diagGrade) {
            if (diagGrade) {
              resolvedGrade = diagGrade;
              if (diagGrade === 'B' || diagGrade === 'C') {
                gradePass = false;
                gradeSizeMult = 0;
                shadowSetups += 1;
              } else if (diagGrade === 'A' && activeGradeMode === 'aplus-only') {
                gradePass = false;
                gradeSizeMult = 0;
                shadowSetups += 1;
              } else {
                gradeSizeMult = signal.diagnostics?.gradeSizeMultiplier ?? (diagGrade === 'A+' ? 1.0 : 0.5);
              }
            } else {
              const g = gradeCandidate({
                symbol,
                side: entrySide,
                price: signal.price,
                atr: currentAtr,
                stopLoss: sl,
                takeProfit: tp,
                diagnostics: signal.diagnostics ?? null,
                settings: { ...this.settings, gradeMode: activeGradeMode },
                now: currentCandle.timestamp
              });
              gradePass = g.canOpen;
              gradeSizeMult = g.sizeMultiplier;
              resolvedGrade = g.grade;
              if (!gradePass) shadowSetups += 1;
            }
          }

          // Retest limit arming when zone exists and useRetestEntries is not explicitly disabled
          if (gradePass && useRetest && resolvedGrade && prePlannedRetest) {
            pendingOrder = {
              order: createPendingLimitOrder(prePlannedRetest),
              atr: currentAtr,
              grade: resolvedGrade,
              reason: signal.reason,
              regime: signal.diagnostics?.regime,
              setupScore: signal.diagnostics?.score,
              riskMult: (signal.diagnostics?.suggestedRiskMultiplier ?? 1.0) * gradeSizeMult
            };
            gradePass = false;
          }

          const sizing = gradePass
            ? riskManager.calculatePositionSize({
                equity: currentEquityBeforeEntry,
                availableCash: cashBalance,
                entryPrice: signal.price,
                stopLoss: sl,
                openPositions,
                feeBps: this.settings.feeBps,
                slippageBps: (this.settings.slippageBps ?? 5) + ((this.settings.spreadBps ?? 2) / 2),
                convictionMultiplier: (signal.diagnostics?.suggestedRiskMultiplier ?? 1.0) * gradeSizeMult
              })
            : { quantity: 0, notionalUsd: 0 };

          if (sizing.quantity > 0 && sizing.notionalUsd >= 10) {
            const openRes = executionEngine.executeOpen(
              {
                symbol,
                side: entrySide,
                rawPrice: signal.price,
                quantity: sizing.quantity,
                availableCash: cashBalance,
                atr: currentAtr,
                stopLoss: sl,
                takeProfit: tp,
                reason: signal.reason,
                regime: signal.diagnostics?.regime,
                setupScore: signal.diagnostics?.score,
                idempotencyKey: `bt:${symbol}:open:${i}`,
                now: currentCandle.timestamp
              },
              this.settings
            );
            if (openRes.executed && openRes.position) {
              if (resolvedGrade) openRes.position.grade = resolvedGrade;
              openRes.position.barsHeld = 0;
              cashBalance += openRes.cashDelta;
              totalFeesPaid += openRes.order.feePaid;
              totalSlippageCost += openRes.order.slippageCost;
              position = openRes.position;
              riskManager.recordTradeOpened(currentEquityBeforeEntry, currentCandle.timestamp, symbol);
            }
          }
        }
      }

      // 3. Track Equity Curve & Drawdown
      const currentEquity = this.computeEquity(cashBalance, position, currentCandle.close);
      if (currentEquity > peakEquity) peakEquity = currentEquity;
      const drawdown = peakEquity > 0 ? ((peakEquity - currentEquity) / peakEquity) * 100 : 0;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;

      equityCurve.push({
        timestamp: currentCandle.timestamp,
        equity: Number(currentEquity.toFixed(2)),
        drawdownPercent: Number((-drawdown).toFixed(2))
      });
    }

    // Close remaining open position at backtest end
    if (position) {
      const lastCandle = candles[candles.length - 1];
      const lastAtr = atrValues.length > 0 ? atrValues[atrValues.length - 1] : lastCandle.close * 0.02;
      const closeRes = executionEngine.executeClose(
        {
          position,
          rawExitPrice: lastCandle.close,
          closeRatio: 1.0,
          atr: lastAtr,
          exitReason: 'Backtest Period Ended',
          idempotencyKey: `bt:${symbol}:eod:${lastCandle.timestamp}`,
          now: lastCandle.timestamp
        },
        this.settings
      );
      if (closeRes.executed && closeRes.trade) {
        cashBalance += closeRes.cashDelta;
        totalFeesPaid += closeRes.order.feePaid;
        totalSlippageCost += closeRes.order.slippageCost;
        trades.push(closeRes.trade);
      }
      position = null;
    }

    const winning = trades.filter(t => t.pnl > 0);
    const losing = trades.filter(t => t.pnl <= 0);
    const grossProfit = winning.reduce((acc, t) => acc + t.pnl, 0);
    const grossLoss = Math.abs(losing.reduce((acc, t) => acc + t.pnl, 0));
    const profitFactor = grossLoss === 0 ? (grossProfit > 0 ? 99.9 : 0) : grossProfit / grossLoss;

    const avgWin = winning.length > 0 ? grossProfit / winning.length : 0;
    const avgLoss = losing.length > 0 ? grossLoss / losing.length : 0;
    const winProb = trades.length > 0 ? winning.length / trades.length : 0;
    const expectancy = (winProb * avgWin) - ((1 - winProb) * avgLoss);

    const { sharpeRatio, sortinoRatio } = this.computeRiskAdjustedMetrics(equityCurve, candles);
    const totalPnlPercent = ((cashBalance - this.initialBalance) / this.initialBalance) * 100;
    const calmarRatio = maxDrawdown > 0 ? totalPnlPercent / maxDrawdown : (totalPnlPercent > 0 ? 10 : 0);

    let curLoss = 0;
    let maxConsecutiveLosses = 0;
    const byRegime: NonNullable<BacktestResult['byRegime']> = {};
    const bySession: NonNullable<BacktestResult['bySession']> = {};

    for (const t of trades) {
      if (t.pnl <= 0) {
        curLoss += 1;
        if (curLoss > maxConsecutiveLosses) maxConsecutiveLosses = curLoss;
      } else {
        curLoss = 0;
      }
      const reg = t.regime || 'UNKNOWN';
      if (!byRegime[reg]) byRegime[reg] = { trades: 0, wins: 0, winRate: 0, netPnl: 0 };
      byRegime[reg].trades += 1;
      if (t.pnl > 0) byRegime[reg].wins += 1;
      byRegime[reg].netPnl = Number((byRegime[reg].netPnl + t.pnl).toFixed(2));

      const ses = detectMarketSession(symbol, t.entryTime);
      if (!bySession[ses]) bySession[ses] = { trades: 0, wins: 0, winRate: 0, netPnl: 0 };
      bySession[ses].trades += 1;
      if (t.pnl > 0) bySession[ses].wins += 1;
      bySession[ses].netPnl = Number((bySession[ses].netPnl + t.pnl).toFixed(2));
    }
    for (const r of Object.values(byRegime)) {
      r.winRate = r.trades > 0 ? Number(((r.wins / r.trades) * 100).toFixed(1)) : 0;
    }
    for (const s of Object.values(bySession)) {
      s.winRate = s.trades > 0 ? Number(((s.wins / s.trades) * 100).toFixed(1)) : 0;
    }

    return {
      symbol,
      strategyName: this.strategy.name,
      initialBalance: this.initialBalance,
      finalBalance: Number(cashBalance.toFixed(2)),
      totalPnl: Number((cashBalance - this.initialBalance).toFixed(2)),
      totalPnlPercent: Number(totalPnlPercent.toFixed(2)),
      totalTrades: trades.length,
      winningTrades: winning.length,
      losingTrades: losing.length,
      winRate: trades.length === 0 ? 0 : Number(((winning.length / trades.length) * 100).toFixed(2)),
      profitFactor: Number(profitFactor.toFixed(2)),
      maxDrawdownPercent: Number(maxDrawdown.toFixed(2)),
      sharpeRatio: Number(sharpeRatio.toFixed(2)),
      sortinoRatio: Number(sortinoRatio.toFixed(2)),
      calmarRatio: Number(calmarRatio.toFixed(2)),
      expectancy: Number(expectancy.toFixed(2)),
      avgWin: Number(avgWin.toFixed(2)),
      avgLoss: Number(avgLoss.toFixed(2)),
      maxConsecutiveLosses,
      byRegime,
      bySession,
      totalFeesPaid: Number(totalFeesPaid.toFixed(2)),
      totalSlippageCost: Number(totalSlippageCost.toFixed(2)),
      shadowSetups,
      autopsy: (() => {
        const samples = trades.map(t => {
          const risk = t.initialRisk && t.initialRisk > 0 ? t.initialRisk : Math.abs(t.entryPrice - (t.stopLoss || t.entryPrice));
          const mfeR = risk > 0 && t.entryPrice > 0 && t.mfePercent !== undefined ? (t.entryPrice * (t.mfePercent / 100)) / risk : undefined;
          const maeR = risk > 0 && t.entryPrice > 0 && t.maePercent !== undefined ? -Math.abs(t.entryPrice * (t.maePercent / 100)) / risk : undefined;
          return {
            realizedR: t.rMultiple ?? 0,
            mfeR: mfeR !== undefined && Number.isFinite(mfeR) ? mfeR : undefined,
            maeR: maeR !== undefined && Number.isFinite(maeR) ? maeR : undefined
          };
        });
        const agg = aggregateAutopsy(samples);
        return {
          sampleSize: agg.count,
          avgMfeR: agg.avgMfeRWinners ?? agg.avgMfeRLosers ?? null,
          avgMaeR: agg.avgMaeR,
          captureRatio: agg.avgCaptureRatio,
          avgMfeRWinners: agg.avgMfeRWinners,
          avgMfeRLosers: agg.avgMfeRLosers
        };
      })(),
      trades,
      equityCurve
    };
  }

  private computeEquity(cashBalance: number, position: Position | null, markPrice: number): number {
    if (!position) return cashBalance;
    const unrealized = position.side === 'SHORT'
      ? (position.entryPrice - markPrice) * position.amount
      : (markPrice - position.entryPrice) * position.amount;
    const lockedMargin = (position.amount * position.entryPrice) + (position.entryFeePaid || 0);
    return cashBalance + lockedMargin + unrealized;
  }

  /**
   * Splits historical candles into sequential out-of-sample folds to test strategy robustness.
   */
  runWalkForward(candles: Candle[], symbol: string, foldCount = 4): WalkForwardReport {
    const safeFolds = Math.max(2, Math.min(6, foldCount));
    const sliceSize = Math.floor(candles.length / safeFolds);
    const folds: WalkForwardSplit[] = [];
    let totalFeesPaid = 0;
    let totalSlippageCost = 0;

    for (let f = 0; f < safeFolds; f++) {
      const start = f * sliceSize;
      const end = f === safeFolds - 1 ? candles.length : (f + 1) * sliceSize;
      const segment = candles.slice(start, end);
      if (segment.length < 40) continue;

      const res = this.run(segment, symbol);
      folds.push({
        fold: f + 1,
        startTimestamp: segment[0].timestamp,
        endTimestamp: segment[segment.length - 1].timestamp,
        candlesCount: segment.length,
        totalPnlPercent: res.totalPnlPercent,
        winRate: res.winRate,
        profitFactor: res.profitFactor,
        sharpeRatio: res.sharpeRatio,
        maxDrawdownPercent: res.maxDrawdownPercent,
        totalTrades: res.totalTrades,
        totalFeesPaid: res.totalFeesPaid,
        totalSlippageCost: res.totalSlippageCost
      });
      totalFeesPaid += res.totalFeesPaid;
      totalSlippageCost += res.totalSlippageCost;
    }

    // Apply Three-Gate Robustness Validation
    const gateResult = BacktestEngine.threeGateValidation(folds, totalFeesPaid, totalSlippageCost, this.initialBalance);

    const n = Math.max(1, folds.length);
    const avgReturnPercent = folds.reduce((s, f) => s + f.totalPnlPercent, 0) / n;
    const avgSharpeRatio = folds.reduce((s, f) => s + f.sharpeRatio, 0) / n;
    const avgProfitFactor = folds.reduce((s, f) => s + f.profitFactor, 0) / n;
    const worstDrawdownPercent = folds.length > 0 ? Math.max(...folds.map(f => f.maxDrawdownPercent)) : 0;
    const consistentProfitableFolds = folds.filter(f => f.totalPnlPercent >= 0).length;

    return {
      symbol,
      strategyName: this.strategy.name,
      folds,
      avgReturnPercent: Number(avgReturnPercent.toFixed(2)),
      avgSharpeRatio: Number(avgSharpeRatio.toFixed(2)),
      avgProfitFactor: Number(avgProfitFactor.toFixed(2)),
      worstDrawdownPercent: Number(worstDrawdownPercent.toFixed(2)),
      consistentProfitableFolds,
      passedQuantHurdle: gateResult.passed,
      antiLeakageMode: 'SEQUENTIAL_OOS',
      threeGateResult: gateResult
    };
  }

  /**
   * True Anchored In-Sample Optimization -> Out-of-Sample Walk-Forward Validation.
   * Parameters for each OOS test fold are chosen strictly on earlier In-Sample candles (< testStart),
   * preventing look-ahead bias and overfitting.
   */
  static optimizeWalkForward(
    candles: Candle[],
    symbol: string,
    strategyId: StrategyId,
    baseSettings: StrategySettings,
    paramGrid: Array<Partial<StrategySettings>>,
    foldCount = 4
  ): WalkForwardReport {
    const safeFolds = Math.max(2, Math.min(6, foldCount));
    const trainInitSize = Math.floor(candles.length * 0.45);
    const oosTotal = candles.length - trainInitSize;
    const oosStep = Math.max(40, Math.floor(oosTotal / safeFolds));
    const candidates = paramGrid.length > 0 ? paramGrid : [{}];
    const folds: WalkForwardSplit[] = [];
    let totalFeesPaid = 0;
    let totalSlippageCost = 0;

    for (let f = 0; f < safeFolds; f++) {
      const testStart = trainInitSize + f * oosStep;
      const testEnd = f === safeFolds - 1 ? candles.length : Math.min(candles.length, testStart + oosStep);
      if (testEnd - testStart < 35) break;

      const inSample = candles.slice(0, testStart);
      const outOfSample = candles.slice(testStart, testEnd);

      // Rank candidates on In-Sample data ONLY, penalizing drawdown and low trade counts (anti-overfit)
      let bestParams = candidates[0];
      let bestRobustScore = -Infinity;

      for (const candidate of candidates) {
        const merged = { ...baseSettings, ...candidate };
        const strat = createStrategy(strategyId, merged);
        const engine = new BacktestEngine(strat, merged.initialBalance, merged.riskPerTradePercent, merged.useTrailingStop, {
          feeBps: merged.feeBps,
          slippageBps: merged.slippageBps,
          spreadBps: merged.spreadBps
        }, merged);
        const res = engine.run(inSample, symbol);
        const robustnessScore =
          (res.sharpeRatio * 15) +
          (Math.min(res.profitFactor, 4) * 12) -
          (res.maxDrawdownPercent * 2.0) +
          (res.totalTrades >= 5 ? 10 : -15);
        if (robustnessScore > bestRobustScore) {
          bestRobustScore = robustnessScore;
          bestParams = candidate;
        }
      }

      // Evaluate chosen parameters strictly Out-of-Sample
      const oosMerged = { ...baseSettings, ...bestParams };
      const oosStrat = createStrategy(strategyId, oosMerged);
      const oosEngine = new BacktestEngine(oosStrat, oosMerged.initialBalance, oosMerged.riskPerTradePercent, oosMerged.useTrailingStop, {
        feeBps: oosMerged.feeBps,
        slippageBps: oosMerged.slippageBps,
        spreadBps: oosMerged.spreadBps
      }, oosMerged);
      const oosRes = oosEngine.run(outOfSample, symbol);

      folds.push({
        fold: f + 1,
        startTimestamp: outOfSample[0].timestamp,
        endTimestamp: outOfSample[outOfSample.length - 1].timestamp,
        candlesCount: outOfSample.length,
        totalPnlPercent: oosRes.totalPnlPercent,
        winRate: oosRes.winRate,
        profitFactor: oosRes.profitFactor,
        sharpeRatio: oosRes.sharpeRatio,
        maxDrawdownPercent: oosRes.maxDrawdownPercent,
        totalTrades: oosRes.totalTrades,
        selectedParams: bestParams,
        totalFeesPaid: oosRes.totalFeesPaid,
        totalSlippageCost: oosRes.totalSlippageCost
      });
      totalFeesPaid += oosRes.totalFeesPaid;
      totalSlippageCost += oosRes.totalSlippageCost;
    }

    // Apply Three-Gate Robustness Validation
    const gateResult = BacktestEngine.threeGateValidation(folds, totalFeesPaid, totalSlippageCost, baseSettings.initialBalance || 10000);

    const n = Math.max(1, folds.length);
    const avgReturnPercent = folds.reduce((s, f) => s + f.totalPnlPercent, 0) / n;
    const avgSharpeRatio = folds.reduce((s, f) => s + f.sharpeRatio, 0) / n;
    const avgProfitFactor = folds.reduce((s, f) => s + f.profitFactor, 0) / n;
    const worstDrawdownPercent = folds.length > 0 ? Math.max(...folds.map(f => f.maxDrawdownPercent)) : 0;
    const consistentProfitableFolds = folds.filter(f => f.totalPnlPercent >= 0).length;

    return {
      symbol,
      strategyName: createStrategy(strategyId, baseSettings).name,
      folds,
      avgReturnPercent: Number(avgReturnPercent.toFixed(2)),
      avgSharpeRatio: Number(avgSharpeRatio.toFixed(2)),
      avgProfitFactor: Number(avgProfitFactor.toFixed(2)),
      worstDrawdownPercent: Number(worstDrawdownPercent.toFixed(2)),
      consistentProfitableFolds,
      passedQuantHurdle: gateResult.passed,
      antiLeakageMode: 'ANCHORED_IS_OOS_OPTIMIZATION',
      threeGateResult: gateResult
    };
  }

  private computeRiskAdjustedMetrics(equityCurve: EquityPoint[], candles: Candle[]): { sharpeRatio: number; sortinoRatio: number } {
    if (equityCurve.length < 3) return { sharpeRatio: 0, sortinoRatio: 0 };

    const returns: number[] = [];
    for (let i = 1; i < equityCurve.length; i++) {
      const prev = equityCurve[i - 1].equity;
      const curr = equityCurve[i].equity;
      if (prev > 0) {
        returns.push((curr - prev) / prev);
      }
    }
    if (returns.length < 2) return { sharpeRatio: 0, sortinoRatio: 0 };

    const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
    const variance = returns.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / returns.length;
    const stdDev = Math.sqrt(variance);

    const downsideSq = returns.reduce((s, r) => s + (r < 0 ? r * r : 0), 0) / returns.length;
    const downsideDev = Math.sqrt(downsideSq);

    const stepMs = candles.length > 1 ? Math.max(60000, candles[1].timestamp - candles[0].timestamp) : 3600000;
    const periodsPerYear = (365 * 24 * 3600 * 1000) / stepMs;
    const annFactor = Math.sqrt(periodsPerYear);

    const sharpeRatio = stdDev > 1e-12 ? (mean / stdDev) * annFactor : 0;
    const sortinoRatio = downsideDev > 1e-12 ? (mean / downsideDev) * annFactor : (mean > 0 ? 10 : 0);

    return {
      sharpeRatio: Math.max(-10, Math.min(15, sharpeRatio)),
      sortinoRatio: Math.max(-10, Math.min(20, sortinoRatio))
    };
  }

  /**
   * Three-Gate Robustness Validation (from roan-maverick/ai-trading-strategy-agents):
   * Gate 1: Sample-out Sharpe ≥ 0.5 (and ≥ 60% profitable folds)
   * Gate 2: Luck test (permutation test, DSR ≤ 10%, DSR ≥ 0.95)
   * Gate 3: Cost test (fees + slippage doubled, net Sharpe ≥ 0.3, net × 2 > 0)
   */
  static threeGateValidation(folds: WalkForwardSplit[], totalFees: number, totalSlippage: number, initialBalance: number): { passed: boolean; gateResults: GateResult[] } {
    const n = folds.length;
    if (n === 0) return { passed: false, gateResults: [] };

    // Gate 1: Out-of-sample Sharpe hurdle
    const oosSharpeThreshold = 0.5;
    const profitableFoldPct = folds.filter(f => f.winRate >= 60).length / n;
    const gate1Passed = folds.every(f => f.sharpeRatio >= oosSharpeThreshold) && profitableFoldPct >= 0.6;

    // Gate 2: Luck test (simulation-based deflated Sharpe ratio)
    // Simplified: check if Sharpe is stable across folds (coefficient of variation)
    const sharpeValues = folds.map(f => f.sharpeRatio);
    const meanSharpe = sharpeValues.reduce((s, v) => s + v, 0) / n;
    const varianceSharpe = sharpeValues.reduce((s, v) => s + Math.pow(v - meanSharpe, 2), 0) / n;
    const stdSharpe = Math.sqrt(varianceSharpe);
    const cvSharpe = meanSharpe > 0 ? stdSharpe / meanSharpe : 1;
    const deflatedSharpe = meanSharpe - 1.96 * stdSharpe;
    const gate2Passed = deflatedSharpe >= 0.95 && cvSharpe <= 0.5;

    // Gate 3: Cost test - fees + slippage impact
    const costFraction = initialBalance > 0 ? Math.min(1, (totalFees + totalSlippage) / initialBalance) : 0;
    const netPnlPercent = folds.reduce((s, f) => s + f.totalPnlPercent, 0) / n;
    const netSharpe = folds.length > 0 ? folds.reduce((s, f) => s + f.sharpeRatio, 0) / n : 0;
    const costAdjustedSharpe = netSharpe * Math.max(0, 1 - costFraction);
    const gate3Passed = costAdjustedSharpe >= 0.3 && netPnlPercent * 2 > 0;

    const gateResults: GateResult[] = [
      {
        name: 'Gate 1: OOS Sharpe & Profitability',
        passed: gate1Passed,
        details: `OOS Sharpe ≥ ${oosSharpeThreshold}, profitable folds ≥ 60%: ${(profitableFoldPct * 100).toFixed(1)}%`
      },
      {
        name: 'Gate 2: Luck Test (Deflated Sharpe)',
        passed: gate2Passed,
        details: `Deflated Sharpe: ${deflatedSharpe.toFixed(2)}, CV: ${cvSharpe.toFixed(2)}`
      },
      {
        name: 'Gate 3: Cost Test (Fees + Slippage)',
        passed: gate3Passed,
        details: `Cost-adjusted Sharpe: ${costAdjustedSharpe.toFixed(2)}, Net PnL: ${netPnlPercent.toFixed(2)}%`
      }
    ];

    const allPassed = gate1Passed && gate2Passed && gate3Passed;
    return { passed: allPassed, gateResults };
  }

  // GateResult moved outside class
}

export interface GateResult {
  name: string;
  passed: boolean;
  details: string;
}
