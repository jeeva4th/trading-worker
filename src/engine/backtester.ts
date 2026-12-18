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
import { computeRoundTripCostFrac, CostModelConfig, resolveSymbolCostRates } from './costModel';
import { createPendingLimitOrder, entryModeForGrade, evaluatePendingOrder, PendingLimitOrder, planRetestEntry } from './retestEntry';
import { retestZoneFromDiagnostics } from './gradeGate';
import { aggregateAutopsy, timeStopDecision } from './exitAutopsy';
import { ExecutionEngine } from './executionEngine';
import { RiskManager } from './riskManager';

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
    settings: Partial<StrategySettings> = {}
  ) {
    this.costConfig = costConfig;
    this.settings = {
      ...DEFAULT_STRATEGY_SETTINGS,
      ...settings,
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
    let shadowSetups = 0;
    let pending: { order: PendingLimitOrder; side: 'LONG' | 'SHORT'; grade?: 'A+' | 'A' | 'B' | 'C'; sizeMultiplier?: number } | null = null;
    const equityCurve: EquityPoint[] = [];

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
      const startIdx = Math.max(0, i - 399);
      const slice = candles.slice(startIdx, i + 1);
      const currentCandle = candles[i];
      const atrIdx = i - atrPeriod;
      const currentAtr = (atrIdx >= 0 && atrValues[atrIdx] !== undefined)
        ? atrValues[atrIdx]
        : (currentCandle.close * 0.02);

      const signal = this.strategy.analyze(slice);

      // 1. Manage Active Position using unified ExecutionEngine (intrabar SL/TP, partial TP, BE, Chandelier trail)
      if (position) {
        const riskDist = position.stopLoss !== undefined ? Math.abs(position.entryPrice - position.stopLoss) : 0;
        if (riskDist > 0) {
          const longPos = (position.side || 'LONG') === 'LONG';
          position.mfeR = Math.max(position.mfeR ?? 0, (longPos ? currentCandle.high - position.entryPrice : position.entryPrice - currentCandle.low) / riskDist, 0);
          position.maeR = Math.max(position.maeR ?? 0, (longPos ? position.entryPrice - currentCandle.low : currentCandle.high - position.entryPrice) / riskDist, 0);
        }
        position.barsHeld = (position.barsHeld ?? 0) + 1;
        const tsDecision = timeStopDecision({
          barsHeld: position.barsHeld,
          maxBars: this.settings.timeStopBars ?? 16,
          bestR: position.mfeR
        });
        if (tsDecision.exit) {
          const tsClose = executionEngine.executeClose({
            position, rawExitPrice: currentCandle.close, closeRatio: 1.0,
            atr: currentAtr, exitReason: `TIME_STOP ${tsDecision.reason}`,
            idempotencyKey: `bt:${symbol}:timestop:${i}`, now: currentCandle.timestamp
          }, this.settings);
          if (tsClose.executed && tsClose.trade) {
            cashBalance += tsClose.cashDelta;
            totalFeesPaid += tsClose.order.feePaid;
            totalSlippageCost += tsClose.order.slippageCost;
            tsClose.trade.mfeR = position.mfeR;
            tsClose.trade.maeR = position.maeR;
            tsClose.trade.grade = position.grade;
            trades.push(tsClose.trade);
            riskManager.recordTradeClosed((position.partialRealizedPnl || 0) + tsClose.trade.pnl, cashBalance, currentCandle.timestamp);
            position = null;
          }
        }
      }
      if (position) {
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
            cashBalance += closeRes.cashDelta;
            totalFeesPaid += closeRes.order.feePaid;
            totalSlippageCost += closeRes.order.slippageCost;
            closeRes.trade.mfeR = position.mfeR;
            closeRes.trade.maeR = position.maeR;
            closeRes.trade.grade = position.grade;
            closeRes.trade.captureRatio = position.mfeR && position.mfeR > 0
              ? (closeRes.trade.rMultiple ?? 0) / position.mfeR : null;
            trades.push(closeRes.trade);
            const priorPartialPnl = position.partialRealizedPnl || 0;
            position = closeRes.remainingPosition;
            if (!position) {
              // Consecutive-loss/daily-PnL accounting uses the whole trade,
              // including any earlier partial-TP tranche.
              riskManager.recordTradeClosed(priorPartialPnl + closeRes.trade.pnl, cashBalance, currentCandle.timestamp);
            }
          }
        }
      }

      // 2. Pending retest limit: fills only on bars AFTER placement (no lookahead)
      if (!position && pending) {
        const costRate = computeRoundTripCostFrac(resolveSymbolCostRates(symbol, this.settings));
        const res = evaluatePendingOrder(pending.order, {
          index: i, open: currentCandle.open, high: currentCandle.high,
          low: currentCandle.low, close: currentCandle.close
        }, { costRate });
        pending.order = res.order;
        if (res.status === 'FILLED' && res.fillPrice !== undefined) {
          const plan = pending.order.plan;
          const equityNow = this.computeEquity(cashBalance, null, currentCandle.close);
          const riskCheck = riskManager.evaluateEntry({
            symbol, side: pending.side, entryPrice: res.fillPrice,
            stopLoss: plan.stopLoss, takeProfit: plan.takeProfit,
            currentEquity: equityNow, openPositions: [],
            ...resolveSymbolCostRates(symbol, this.settings),
            now: currentCandle.timestamp
          });
          if (riskCheck.allowed) {
            const sizing = riskManager.calculatePositionSize({
              equity: equityNow, availableCash: cashBalance, entryPrice: res.fillPrice,
              stopLoss: plan.stopLoss, openPositions: [],
              feeBps: this.settings.feeBps,
              slippageBps: (this.settings.slippageBps ?? 5) + ((this.settings.spreadBps ?? 2) / 2),
              sizeMultiplier: pending.sizeMultiplier
            });
            if (sizing.quantity > 0 && sizing.notionalUsd >= 10) {
              const openRes = executionEngine.executeOpen({
                symbol, side: pending.side, rawPrice: res.fillPrice,
                quantity: sizing.quantity, availableCash: cashBalance, atr: currentAtr,
                stopLoss: plan.stopLoss, takeProfit: plan.takeProfit,
                reason: `Retest limit fill grade ${pending.grade || 'n/a'}`,
                idempotencyKey: `bt:${symbol}:retest:${i}`, now: currentCandle.timestamp
              }, this.settings);
              if (openRes.executed && openRes.position) {
                cashBalance += openRes.cashDelta;
                totalFeesPaid += openRes.order.feePaid;
                totalSlippageCost += openRes.order.slippageCost;
                position = openRes.position;
                position.grade = pending.grade;
                position.mfeR = 0; position.maeR = 0; position.barsHeld = 0;
                riskManager.recordTradeOpened(equityNow, currentCandle.timestamp);
              }
            }
          }
          pending = null;
        } else if (res.status !== 'PENDING') {
          shadowSetups++;
          pending = null;
        }
      }

      // 3. Evaluate New Entry on next-bar/current-bar close without look-ahead
      const openPositions = position ? [position] : [];
      const currentEquityBeforeEntry = this.computeEquity(cashBalance, position, currentCandle.close);
      // Symmetric entry rule: ENTRY intent + explicit SL/TP on both sides.
      // EXIT signals and level-less signals never open a backtest position,
      // and no SL/TP is invented for either side.
      const diagGrade = signal.diagnostics?.grade;
      if (!position && !pending && diagGrade && (diagGrade === 'B' || diagGrade === 'C') &&
          signal.intent !== 'EXIT' && (signal.type === 'BUY' || signal.type === 'SELL')) {
        shadowSetups++; // B/C shadow-only in backtest too
      } else if (!position && !pending && diagGrade && this.settings.useRetestEntries !== false &&
          signal.intent !== 'EXIT' && (signal.type === 'BUY' || signal.type === 'SELL') &&
          signal.stopLoss !== undefined && signal.takeProfit !== undefined &&
          entryModeForGrade(diagGrade, Boolean(retestZoneFromDiagnostics(signal.diagnostics, currentAtr))).mode === 'RETEST_LIMIT') {
        const zone = retestZoneFromDiagnostics(signal.diagnostics, currentAtr)!;
        const planned = planRetestEntry({
          direction: signal.type === 'BUY' ? 'LONG' : 'SHORT',
          currentPrice: currentCandle.close, zone, atr: currentAtr,
          stopLoss: signal.stopLoss, takeProfit: signal.takeProfit,
          placedBarIndex: i, expiryBars: this.settings.retestExpiryBars ?? 6,
          grade: diagGrade,
          costRate: computeRoundTripCostFrac(resolveSymbolCostRates(symbol, this.settings))
        });
        if (planned.plan) {
          pending = {
            order: createPendingLimitOrder(planned.plan),
            side: signal.type === 'BUY' ? 'LONG' : 'SHORT',
            grade: diagGrade,
            sizeMultiplier: signal.diagnostics?.gradeSizeMultiplier
          };
        } else if (diagGrade === 'A') {
          shadowSetups++;
        }
        // A+ with invalid retest plan falls through to market entry below only
        // when no pending was placed and grade is A+.
        if (!pending && diagGrade === 'A+') {
          // handled by market branch via fallthrough flag
          (signal as any).__aplusMarketFallback = true;
        }
      }
      if (!position && !pending && signal.intent !== 'EXIT' &&
          (signal.type === 'BUY' || signal.type === 'SELL') &&
          signal.stopLoss !== undefined && signal.takeProfit !== undefined &&
          (!diagGrade || diagGrade === 'A+' && (this.settings.useRetestEntries === false || (signal as any).__aplusMarketFallback || !retestZoneFromDiagnostics(signal.diagnostics, currentAtr)))) {
        const entrySide: 'LONG' | 'SHORT' = signal.type === 'BUY' ? 'LONG' : 'SHORT';
        const sl = signal.stopLoss;
        const tp = signal.takeProfit;
        // Fill at this bar's close, not the signal bar's close: with
        // requireClosedCandle the signal is computed on bar i-1, so booking
        // signal.price at bar i would be a stale, favourable fill.
        const entryPrice = currentCandle.close;

        const riskCheck = riskManager.evaluateEntry({
          symbol,
          side: entrySide,
          entryPrice,
          stopLoss: sl,
          takeProfit: tp,
          currentEquity: currentEquityBeforeEntry,
          openPositions,
          ...resolveSymbolCostRates(symbol, this.settings),
          now: currentCandle.timestamp
        });

        if (riskCheck.allowed) {
          const sizing = riskManager.calculatePositionSize({
            equity: currentEquityBeforeEntry,
            availableCash: cashBalance,
            entryPrice,
            stopLoss: sl,
            openPositions,
            feeBps: this.settings.feeBps,
            slippageBps: (this.settings.slippageBps ?? 5) + ((this.settings.spreadBps ?? 2) / 2),
            convictionMultiplier: signal.diagnostics?.suggestedRiskMultiplier,
            sizeMultiplier: signal.diagnostics?.gradeSizeMultiplier
          });

          if (sizing.quantity > 0 && sizing.notionalUsd >= 10) {
            const openRes = executionEngine.executeOpen(
              {
                symbol,
                side: entrySide,
                rawPrice: entryPrice,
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
              cashBalance += openRes.cashDelta;
              totalFeesPaid += openRes.order.feePaid;
              totalSlippageCost += openRes.order.slippageCost;
              position = openRes.position;
              position.grade = diagGrade;
              position.mfeR = 0; position.maeR = 0; position.barsHeld = 0;
              riskManager.recordTradeOpened(currentEquityBeforeEntry, currentCandle.timestamp);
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
      shadowSetups,
      autopsy: (() => { const a = aggregateAutopsy(trades.map(t => ({ realizedR: t.rMultiple ?? 0, mfeR: t.mfeR, maeR: t.maeR }))); return { avgMfeRWinners: a.avgMfeRWinners, avgMfeRLosers: a.avgMfeRLosers, avgMaeR: a.avgMaeR, avgCaptureRatioWinners: a.avgCaptureRatioWinners }; })(),
      totalFeesPaid: Number(totalFeesPaid.toFixed(2)),
      totalSlippageCost: Number(totalSlippageCost.toFixed(2)),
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
        totalTrades: res.totalTrades
      });
    }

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
      passedQuantHurdle: avgProfitFactor >= 1.2 && worstDrawdownPercent < 15 && consistentProfitableFolds >= Math.ceil(n / 2),
      antiLeakageMode: 'SEQUENTIAL_OOS'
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
        selectedParams: bestParams
      });
    }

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
      passedQuantHurdle: avgProfitFactor >= 1.2 && worstDrawdownPercent < 15 && consistentProfitableFolds >= Math.ceil(n / 2),
      antiLeakageMode: 'ANCHORED_IS_OOS_OPTIMIZATION'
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
}
